# 062 React Compiler の lint の警告を直す

**フェーズ:** Phase 0〜6
**ステータス:** 完了（2026-11-04・lint 全体 380 → 0 件。5つの規則はすべてエラー＝`eslint.config.js` の warn は空）
**要ネイティブ再ビルド:** 不要（JS だけ）
**DB 変更:** なし
**依存:** 060（eslint-config-expo 58 で規則が入った）

---

## 背景

Expo SDK 58 の eslint-config-expo から、React Compiler の診断の規則が**エラー**で入った。060 の移行中は、差分を SDK 対応だけに保つため（不具合が出たときに SDK 起因か書き換え起因かを切り分けるため）、`eslint.config.js` で5つの規則を **warn** に落とした（2026-10-26 ユーザー合意＝「060 を main へ入れた後に専用のチケットで1規則ずつ直す」）。

- **急ぐ理由は無い**：React Compiler（`app.json` の `reactCompiler: true`）は、規則に合わないコンポーネントを見つけると**そのコンポーネントの最適化をあきらめて元のまま動かす**。警告の箇所は最適化されていないだけで、不具合ではない。直してもユーザーから見て変わるところは無い（速くなる可能性はある）。
- **壊し方が気づきにくい**：大半の `refs` は、キーボードショートカットのハンドラ（`useKeyCommands`）やジェスチャーが**最新の値を読むための意図した書き方**で、CLAUDE.md に理由が書いてある設計を含む。直し方を誤ると「キーが効かない」「古い値で動く」になり、エラーは出ない。
- **ほかの作業と同時に進めない**：中核の画面（学習・カード編集・統計・カード一覧）に散らばっているので、画面の作り替え（061 など）と重ねると原因を切り分けられない。

---

## 内訳（2026-10-30・`npx eslint .`）

lint 全体の警告は **381 件**（060 の移行前の基準は 358 件・060 Phase 4 の時点で 386 件）。うち warn に落とした5規則が **330 件**。

| 規則 | 件数 | ファイル数 | 多いファイル |
|---|---|---|---|
| `react-hooks/purity` | 5 | 4 | `useSwipeGesture`(2)・`settings/notifications`・`useStudySession`・`useStudyTimer` |
| `react-hooks/preserve-manual-memoization` | 13 | 6 | `CodeRunnerView`(4)・`stats`(3)・`study`(2)・`session`(2) |
| `react-hooks/immutability` | 14 | 8 | ホーム(3)・`session`(3)・`study`(2)・`StudyTimer`(2) |
| `react-hooks/set-state-in-effect` | 70 | 36 | `CodeBlockItem`(8)・`BlockEditor`(6)・`session`(5)・`ExecutionOutput`(4) |
| `react-hooks/refs` | 228 | 42 | カード一覧(28)・`BlockEditor`(22)・`stats`(17)・`CodeBlockItem`(15) |

ほか（この5規則の外・最後に扱う）：`exhaustive-deps` 37・未使用の `eslint-disable` 6・`import/first` 4（`TextBlockItem`）・未使用の変数 2・`import/no-named-as-default-member` 1。

---

## 進め方の決まり

- **1規則ずつ・1規則＝1コミット以上**。直し終えた規則は `eslint.config.js` の `'warn'` 行を消してエラーに戻す（以後は増えない）。
- **件数の少ない規則から**（直し方の型を小さいところで決めてから、大きい規則へ広げる）。`refs` は最後。
- **機械的に直さない**：1件ずつ「なぜその書き方なのか」をコメント・CLAUDE.md・git log で確かめる。意図した書き方で、規則に合う別の書き方が無いものは、その行だけ `eslint-disable-next-line` ＋理由のコメントで残してよい（ただし件数を記録する）。
- **確かめ方**：`npx tsc --noEmit`・`npm run lint`・`npm run verify:db`／`verify:speech`／`verify:timer`／`verify:i18n` に加え、**触った画面を実機（Metro）で操作する**。特にキーボードショートカット（J/K・Return・Esc・数字キー）とジェスチャー（カード送り・スワイプ・ドラッグ）。
- **リリースの区切り**：規則ごと、または数規則ごとに TestFlight を挟む（まとめて出さない）。

---

## Phase 0：準備

- [x] 規則ごとに「何を禁じているか」と「このアプリで当たっている型」を整理する → 下の「Phase 0 で分かったこと」（2026-11-03）
- [x] `refs` の「ハンドラが最新の値を読む」型に、React 19.2 以降の **`useEffectEvent`** が使えるか確かめる → `useEffect` の中なら使える／**`useFocusEffect` の中では使えない**（下）

### Phase 0 で分かったこと（2026-11-03）

**コンパイラの誤検知の型**：コンパイラは「レンダー中に呼ぶ**普通の関数**に渡した関数」を、その場で呼ばれうると見なす（フックの引数・JSX の props に渡した関数は呼ばれないと分かっている）。仮のファイルで確かめた：

- `useKeyCommands([{ input, handler: h }])` の `h` の中の `Date.now()`・ref の読み書き → 警告なし
- 同じ `h` を `[0, 1].map(...)` の中で spec にする・`deleteKeySpecs(h)` のようなヘルパーに渡す → 警告になる
- `Gesture.Pan().onEnd(...)`（レンダー中のメソッドの連なり）に渡した関数の中 → 警告になる

→ ハンドラの中身が正しくても、**作り方（map・ヘルパー・ジェスチャーの組み立て）だけで警告になる**。

**方針（2026-11-03 合意）：誤検知でも、書き方を変えて消せるものは消す**（抑えるのは書き方を変えられないものだけ）。キーの spec は、ヘルパーや `map` を通さず `useKeyCommands` へ渡す配列に直接書けば警告にならないので、**広げる処理をフックの中へ移す**（Esc の代替キーを `useKeyCommands` が広げているのと同じ形）。Phase 1 で数字キー（`DigitKeySpec`＝`{ digits, onDigit }`）を入れた。Phase 5 で同じ形に広げる候補：削除（`deleteKeySpecs` 2件）・アーカイブ（`archiveKeySpecs` 1件）・スクロール（`scrollKeySpecs` 5件＝ref を渡すので `useScrollKeyCommands` のようなフックにする）・`BlockEditor` の装飾キー（2件）＝約10件。

**`useEffectEvent`**（React 19.3 にある・lint も知っている）：
- `useEffect` の中から呼ぶ → 警告なし
- **`useFocusEffect(useCallback(…))` の中から呼ぶ → `rules-of-hooks` のエラー**（「Effect の中からしか呼べない」）。`useKeyCommands` は画面のフォーカスで登録するので `useFocusEffect` を使っている＝そのままでは使えない。`useIsFocused()`＋`useEffect` に替える案は、iPadOS 26 のポップ遷移で `isFocused` が誤って揺れる（`useSafeScrollsToTop` を作った理由）ので採らない。
- → `useKeyCommands` の `specsRef.current = …`（レンダー中の代入）は、**`useLayoutEffect` の中で代入する**形が候補（キーが届くのはコミットの後なので、ハンドラが古くなることは無い）。Phase 5 で確かめる。

**前回の内容を残す型**（`lastInfoModalRef` など＝閉じるフェードの間の中身）：`const [last, setLast] = useState(x); if (x !== null && x !== last) setLast(x);`（React の推奨する「レンダー中に前の値と比べて state を直す」形）は警告なし。Phase 4/5 で使う。

**`refs` 228件の大まかな内訳**（行の書き方での機械的な分類・目安）：
| 型 | 件数 |
|---|---|
| レンダー中に `.current` を読む（前回の内容を残す ref の表示・最新値の写しの読み出しなど） | 124 |
| レンダー中に `xxxRef.current = 値`（最新値の写し・前回の内容を残す） | 64 |
| その他（ref やハンドラをヘルパー・map に渡す＝上の誤検知の型 約11／フックが返した ref を JSX の `ref=` に渡す 約16／JSX の `map` の中で ref を使う・タッチの判定 約13） | 40 |

**警告を直すと動きが変わりうる**：コンパイラは警告のある関数（コンポーネント・フック）を**最適化せずに元のまま動かしている**。関数の中の警告が**全部**消えると、その関数から最適化（自動のメモ化）が始まる＝そこで初めて動きが変わりうる。実機で確かめるのはこのとき。抑えた行（`eslint-disable`）も、同じ関数にほかの警告が残っている間は今と同じ動き。

## Phase 1：`purity`（5件）

- [x] レンダー中の `Date.now()`・`Math.random()` などを、effect・イベント・初期化関数へ移す → 2026-11-03。`eslint.config.js` の `purity` の行を消してエラーに戻した（lint 全体 380 → 374 件。数字キーの書き換えで `refs` も1件減った）
  - 直した（2件）：
    - `hooks/useStudySession.ts` の `useRef(Date.now())` → `useRef(0)`（最初のカードを出す前に `loadSession` が必ず入れるので初期値は使われない）
    - `app/settings/notifications.tsx`：数字キーのハンドラから呼ぶ関数の中。数字の spec を `[0..9].map(...)` で作っていたための誤検知 → `useKeyCommands` に数字キーの spec（`DigitKeySpec`＝`{ digits: [0..9], onDigit }`・フックの中で数字ごとに広げる）を足して書き換えた。同じ形の `components/settings/SettingsDetail.tsx`（1〜9）もそろえた
  - **理由つきで抑えた（3件）**：
    - `hooks/useSwipeGesture.ts`（2件）：スワイプの終わりに `runOnJS` で呼ぶ関数の中。`Gesture.Pan()` の組み立てに渡しているので誤検知（上の型）。ジェスチャーはレンダー中に組み立てる API なので書き方を変えられない
    - `hooks/useStudyTimer.ts`（1件）：休憩の残り時間を**レンダー中に壁時計から導出する**のが目的そのもの（コメントに理由）。マウント時の時刻を控える形は、学習画面の上に編集を重ねて戻ったとき（再マウントされない）に古い時刻で導出し、パイがずれる不具合が戻る
  - 触った関数はどれも同じ関数にほかの規則（`refs`・`set-state-in-effect`）の警告が残っているので、最適化の有無は今と同じ（`useKeyCommands` も `specsRef` の代入が残る）
  - 数字キーの書き換えは動きが変わりうるので実機で確かめる：通知の編集シートで 時・分の数字入力（`0730`）と曜日の 1〜7、設定の詳細画面の 1〜n（直接選択）

## Phase 2：`preserve-manual-memoization`（13件）

- [x] 手書きの `useMemo`/`useCallback` の依存が、コンパイラの推論と食い違うもの → 2026-11-03。13件すべて直し、`eslint.config.js` の行を消してエラーに戻した（lint 全体 374 → 357 件）。**抑えた行は無し**。手書きのメモ化をやめる直し方は採らなかった＝どのコンポーネントもほかの警告でまだ最適化されていないので、外すとメモ化が無くなり動きが変わる
  - **宣言より前で参照している（5件）**＝「This value was memoized in source but not in compilation output」。メモ化した値を、それより前の行で作った関数・effect が参照している（実行時には初期化済みなので動きは正しいが、コンパイラは前から参照される値のメモ化を保てない）。宣言を参照より前へ移した：統計の `pushChild`（`useShortcutsHeader` より前へ）・学習タブの `sortedDecks`〜`visibleTags`（state の宣言の直後へ）・カード一覧の `deckCards`（`useCardStore` の直後へ）。`CodeRunnerView` の `handleRun` は大きく依存も多いので、宣言は動かさず、先に参照していた2つの effect（`runTrigger`・`runKeepEditTrigger`）が元からある `handleRunRef` を通して呼ぶ形にした（effect を後ろへ移すと、間にある `editTrigger`・`exitEditTrigger` などの effect との実行順が変わるため）。⚠️ 副産物で Phase 3 の `immutability` の「Cannot access variable before it is declared」4件も消えた（14 → 10件）
  - **`useState` のセッターを依存に数えられる（7件）**：統計の `openRecordSheet`・`openMonthSheet`、学習画面の `handleFlip`・`handleToggleTagSheet`、`CodeRunnerView` の `handleEditEnd`・`handleEditToggle`・`handleCodeCopy`。普通の `useState` のセッターなのにコンパイラが依存として推論する（理由は追えていない。宣言より前の参照を直した後も残った）。**セッターを依存に足した**＝セッターは常に同じ関数なので動きは変わらない（React も依存に入れてよいとしている）
  - **依存が後で書き換えられうる（1件）**：`BlockEditor` の `previewSpeechText` の依存 `activeBlocks` を、その場で作るオブジェクト `blocksByTab[activeTab]` から取り出していた（同じ配列が `currentBlocksRef` にも入る）。state から直接選ぶ形（`activeTab === "front" ? frontBlocks : …`）にした
  - 触った6ファイルはどれもほかの規則（`refs`・`set-state-in-effect`）の警告が残っており、最適化されないまま＝実行時の動きは変わらない（宣言の位置・依存の追加・同じ値の選び方の変更だけ）

## Phase 3：`immutability`（14件）

- [x] props・state・フックの戻り値を直接書き換えている箇所 → 2026-11-03。10件すべて直し、`eslint.config.js` の行を消してエラーに戻した（lint 全体 357 → 347 件）。**抑えた行は無し**。実際は「書き換え」よりも**宣言・書き換えの位置**の問題がほとんどだった
  - **宣言より前から参照（3件）**：ホームのフォーカスの effect（`useFocusEffect`）が、後ろで宣言する `setFocusDeckId`・`listRef`（`useListNavigation` の戻り値）を使っていた → effect を宣言の後ろへ移した（`useListNavigation` に effect は無いので順番の影響なし）。学習画面の `statusBarHidden` の `useState` を、使うフォーカスの effect の前へ移した
    - ⚠️ ホームは移したら隠れていた `purity`（フォーカスの effect の中の `Date.now()`）がエラーで出た。`useCallback` の依存が `[]` で、中で呼ぶ `setFocusDeckId` が入っていなかったのが引き金（外すと消える・仮のファイルでは再現しない）。`setFocusDeckId` は `useListNavigation` の中で `useCallback(…, [])` で作った常に同じ関数なので、**依存に足した**（effect が余計に走り直すことはない）
  - **effect・フックに渡した後で ref を書き換え（5件）**：先に effect や `useCallback` が読む ref を、それより後ろで書き換えていた → 書き換えを前へ移した。カード一覧の `listIsDraggableRef`（`renderItem` が読む）は、元になる deferred 値（`useDeferredValue`）ごと `renderItem` の前へ。`StudyTimer` の `remainingRef`・`totalRef` は開始ヒントの effect の前へ。`BlockEditor` の `scrollPosRef` は `onScroll` の中で中身を書き換えていたので、書き換えを `recordScrollPos()` にまとめ、`scrollPosRef` の宣言の直後（読む effect より前）で定義した（⚠️ オブジェクトを作り直して `current` ごと入れ替える形でも警告は消えなかった＝問題は書き換え方ではなく位置）
  - **フックの戻り値の書き換え（2件）**：学習画面の effect が `swipe.currentIndexSV.value = currentIndex`（`useSwipeGesture` が返した共有値）と書いていた → 写す effect を `useSwipeGesture` の中へ移し、`currentIndexSV` は戻り値から外した（使っていたのは学習画面のこの1行だけ）
  - 触った6ファイルはどれもほかの規則（`refs`・`set-state-in-effect`）の警告が残っており、最適化されないまま＝実行時の動きは変わらない（宣言・effect の位置の入れ替えだけ。effect の実行順が変わったのはホームのフォーカスの effect と学習画面の `currentIndexSV` の写しで、どちらも互いに依存しない）

## Phase 4：`set-state-in-effect`（70件）

- [x] effect の中で同期的に `setState` している箇所（70件）→ 2026-11-03 完了。A 18・B 14・D の移せるもの 14＝46件を直し、24件を理由つきで抑えた（下）。`eslint.config.js` の行を消してエラーに戻した（lint 全体 347 → 264 件）。「前の props と比べて state を直す」型はレンダー中の比較（React の推奨形）へ、外部の値を写すだけのものは導出へ
- ⚠️ 意図して effect で遅らせているもの（例：フォーカス・スクロール・アニメーションの順番待ち）は残す候補
- 型の内訳（2026-11-03）：A＝開いた/閉じたとき（`visible` の変化）に state を初期値へ戻す 約18／B＝読み込みの前に結果を空にする・読み込みを始める 約12／C＝トリガー（番号）が変わったら編集を始める・終える 約20（カード編集・学習画面の入力欄＝最後に慎重に）／D＝そのほか 約20。型ごとにコミットを分ける
- [x] A（18件）→ 2026-11-03（928da4a）。`const [prevVisible, setPrevVisible] = useState(false); if (visible !== prevVisible) { setPrevVisible(visible); if (visible) …リセット }` の形へ（前の値の初期値を `false` にすると、開いた状態でマウントされたときもリセットが走る＝effect と同じ）。副作用（`Keyboard.dismiss()`・非同期の読み込み）は effect に残し、state のリセットだけ移した。リセットが描画の前に入るので、開いた瞬間に前回のフォーカスが1コマ見えることも無くなった。対象＝確認ダイアログ2つ・リンク一覧・タグのシート・複数選択のシート（`useMultiSelectKeys`）・一覧の選択（`usePickerKeys`・表示言語・アイコン・統計の期間）・デッキの選択・学習の記録・ページを見る画面・全画面プレビュー・通知の編集シート・設定のフォーカス（ショートカット OFF で青枠を消す）・デッキの読み上げの詳細設定。lint 全体 347 → 329 件
- [x] B（14件）→ 2026-11-03。①**読み込みの関数**（統計の `loadStats`・学習タブの `loadData`・カード一覧の `loadCards`）：`async`/`await` の関数を effect から呼ぶと、`setState` が `await` の後にあっても「effect の中で同期的に setState」と誤検知される（仮のファイルで確認。`.then(setV)` の形は警告にならない）→ 中身はそのまま `Promise.all(...).then(...)` の形へ（統計の2つ目の読み込みも `.then` でつなぎ、完了を待つ呼び出し元が最後まで待てるように）。⚠️ **effect から呼ぶ読み込みの関数を新しく書くときも async/await にしない** ②**読み込みの前に空にする部分**：effect の先頭で同期的に空にしていた部分だけを「レンダー中に前の値と比べて直す」形へ移し、非同期の読み込みは effect に残した＝画像の解決（ページを見る画面・全画面プレビュー・インラインの実行前プレビュー）・読み上げの言語と声の一覧・カード統計のシート（描画の開始と読み込み中）・検索で文字を消したとき・タグ編集・カード編集（複製の後）・統計のフォーカスの片付け。lint 全体 329 → 311 件
- [x] D のうち移せるもの（14件）→ 2026-11-03。前の値と比べてレンダー中に直す形へ（ネイティブの呼び出し・設定の保存・読み込みは effect に残す）＝カード編集の末尾の青枠と並べ替えの目印の片付け・学習画面（集計画面に入ったとき・カードが無いときの前回の評価とタグ・表へ戻したときのメモとタグのシート）・実行結果のソースの片付け・`CodeRunnerView` の「編集中も結果を出す」の片付け・`useLockedTopInset` の追従（伸びたら／追従中に縮んだらこのレンダーで合わせる＝描き直し1回ぶんの遅れも消えた）・同期の競合のダイアログ・学習の記録の段階の案内（案内はレンダー中・既読の保存は effect）。lint 全体 311 → 288 件
- C と D の残り（24件）は理由をつけて抑える（2026-11-03 合意）。**抑えてよい形は「親から渡されたトリガー（番号）や、アニメーション・ネイティブの focus()/blur()・スクロールと順番を守りながら state を変える」場合だけ**。state だけをレンダー中へ移すと順番が逆になる（例：入力欄が ref の更新より先に作られてカーソルが一瞬違う所に出る／blur の前に入力欄が消えて onBlur が来ない）。⚠️ 作り替える（トリガーの番号をやめ、親がブロックの関数を直接呼ぶ＝state の変更がイベントの中へ移る）のは、カード編集の入力欄を作り直す（uncontrolled 化＝Cmd+Z の不安定の根本）ときに一緒に行う＝同じブロックと親のやり取りを触るので、それがいちばん安上がり
- [x] 抑えた24件（2026-11-03）：C＝カード編集のテキスト/コード/画像ブロックと学習画面のコードブロックの編集の開始と終了 16／トリガー（番号）で動くキー＝プレビュー枠の V/⇧F/⇧R・Python のページを開く 2／アニメーション＝タイマーの表示・同期の知らせのフェード 2／カード送り（スライドイン・裏返しのリセット・スクロール）1／`BlockEditor` のタブ切替・ブロック数の変化（フォーカスの関数が ref も書く）2／アラートの表示（`alertFocus`）1。どれも `eslint-disable-next-line react-hooks/set-state-in-effect -- 理由` の形

## Phase 5：`refs`（228件）

- [x] 215件 → 2026-11-03 完了。画面ごとではなく**型ごと**にコミットを分けた（同じ型なら直し方も同じ）。抑えた行＝15（下）。lint 全体 264 → 49 件
  - **A**（58件・448ab84）：`useRef(new Animated.Value(0)).current` → `useState(() => new Animated.Value(0))`
  - **C**（37件・ae5f86c）：閉じるフェードの間に前回の内容を残す `lastXxxRef` → 共通のフック `hooks/useLastNonNull.ts`（前の値を state に持つ）
  - **F**（58d6407）：キーのヘルパー（deleteKeySpecs・archiveKeySpecs・scrollKeySpecs）をやめ、`useKeyCommands` の中で広げる形（`{ input: KEY_DELETE_ANY }`・`alsoShift: true`・`{ scroll: {...} }`）
  - **B**（09663ae）：「ref を使う関数を作る関数」（`rowLayout(i)` など）をレンダー中に呼ばせない＝`(i, e)` を受ける1つの関数に。フックが返したオブジェクトから ref を取り出す（`keys.scrollRef`）のも警告になる＝分割代入で受ける。画面の中の描画関数（`renderRow`）はコンポーネントへ
  - **E**（7606dec）：ⓘ の中身の控えを ref から state へ
  - **D**（7606dec・27b70d1・この回）：ハンドラ・effect・タイマーからしか読まない「最新値の ref」を `hooks/useLatestRef.ts`（書き写しは `useLayoutEffect`）へ。宣言と書き写しが離れている画面（カード編集）は宣言はそのまま、書き写しだけ `useLayoutEffect` にまとめる。ref を依存に入れるよう求める exhaustive-deps は依存に足す（ref は常に同じなので動きは変わらない）
  - **抑えた15行**：カード一覧の行の描画（renderItem）がレンダー中に読む7つ（描画の後に写すと行が1つ前の値で描かれる＝renderItem を固定して変化は listExtraData で伝える軽さのための作り）・カード一覧の行のスワイプの関数3つ（早期 return より後ろで定義＝フックで写せない）・設定の青枠の位置の計算（行の位置の登録簿をレンダー中に読む）・ジェスチャーの組み立てに渡す関数4つ（誤検知）
  - **新しく最適化された関数の確かめ方**：コンパイラの Babel プラグインに `logger` を渡すと関数ごとに CompileSuccess／CompileError が届く（@babel/core＋@babel/preset-typescript＋babel-plugin-react-compiler で transformSync）。062 の前（64e4418）と比べ、新しく最適化された関数は24個・最適化されなくなった関数は0個。新しく最適化された部品は実機で確かめた（キー操作全般・テキストブロック・設定の青枠・ステータスバーのタップ・統計・読み上げの一覧など）。疑わしい動きは関数の先頭に一時的に `"use no memo"` を書いて切り分ける（テキストブロックのカーソルの位置は最適化と無関係と確認）

## Phase 6：その他（任意）

- [x] `exhaustive-deps`（34件）・未使用の `eslint-disable`（5件）・`import/first`（4件）・未使用の変数（2件）・`import/no-named-as-default-member`（1件）→ 2026-11-04 完了。lint 全体 49 → 0 件
  - **依存に足した**：変わらない値（`db`・ストアのセッター・`useSharedValue`・`useState` の `Animated.Value`・`listRef`）と、`currentCard?.id` を変数に出した学習画面の読み込み
  - **`useEffectEvent` にした**：トリガーの effect・作られたときの1回だけの effect（`autoFocus`）・親へ知らせる effect。effect の動く条件は変わらず、中で読む値は「その effect が動いた描画の値」のまま（同じ描画なので今までの書き方と同じ値）。⚠️ `set-state-in-effect` は `useEffectEvent` の中まで追うので、抑えのコメントは呼ぶ側の行へ移した（6行・増えていない）
  - **足してはいけなかった依存**：学習画面の `screenWidth`（Duo の開閉や iPad の窓幅の変更で裏返しが戻る）・カード一覧のフォーカスの処理の `deck`（デッキが変わるたびに再読み込み＋スクロール復元。今の値を読む形にすると、編集モーダルで削除したときに1画面多く戻る＝開いた時点の値を `deckMissingAtOpen` に持つ）
  - `BlockEditor` の `useImperativeHandle` は依存の配列を外した（`handleSave` が毎回変わるので、もともと毎回作り直していた）
  - 新しく最適化された関数は1個（`TagsScreen`）・最適化されなくなった関数は0個（Phase 5 の確かめ方）
- [x] 残っていた `eslint-disable react-hooks/exhaustive-deps`（約24行）→ 2026-11-04 すべて撤去（0行）。**この抑えの行があると、警告が出ていなくてもその関数ごとコンパイラの最適化から外れていた**（24件）
  - 同じく `useEffectEvent`／依存に足す で直した。`HorizontalSafeArea` だけは、帯の側と幅が変わったときだけ state を差し替える形（Context の値を変えない）
  - ⚠️ `useFocusEffect` の中の値は `useEffectEvent` が使えない＝今回は依存に足して済んだ（ホーム・学習タブ）
  - 新しく最適化された関数は7個（学習タブ・表示設定・`ExecutionOutput`・`PyPagesList`・`BlockEditor`・`CodeBlockItem`・`StudyTimer`）・最適化されなくなった関数は0個

---

## 関連

- `eslint.config.js`（warn に落とした5規則）
- CLAUDE.md「主要な設定」の「lint の React Compiler の規則は5つともエラー」
- `docs/060-expo-sdk-58-ios27.md`
