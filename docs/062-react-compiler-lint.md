# 062 React Compiler の lint の警告を直す

**フェーズ:** Phase 0〜6
**ステータス:** 未着手（2026-10-30 チケット作成）。061（iPhone Duo のレイアウト）の後に始める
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

- [ ] 規則ごとに「何を禁じているか」と「このアプリで当たっている型」を整理する（`refs` は型ごとに件数を出す：キーハンドラの最新値／ジェスチャーの最新値／レンダー中の ref 読み書き など）
- [ ] `refs` の「ハンドラが最新の値を読む」型に、React 19.2 以降の **`useEffectEvent`** が使えるか確かめる（使えれば ref を経由しない形にできる。`useKeyCommands` の作りとの相性を見る）

## Phase 1：`purity`（5件）

- [ ] レンダー中の `Date.now()`・`Math.random()` などを、effect・イベント・初期化関数へ移す

## Phase 2：`preserve-manual-memoization`（13件）

- [ ] 手書きの `useMemo`/`useCallback` の依存が、コンパイラの推論と食い違うもの。依存を正すか、手書きのメモ化をやめてコンパイラに任せる

## Phase 3：`immutability`（14件）

- [ ] props・state・フックの戻り値を直接書き換えている箇所

## Phase 4：`set-state-in-effect`（70件）

- [ ] effect の中で同期的に `setState` している箇所。「前の props と比べて state を直す」型はレンダー中の比較（React の推奨形）へ、外部の値を写すだけのものは導出へ
- ⚠️ 意図して effect で遅らせているもの（例：フォーカス・スクロール・アニメーションの順番待ち）は残す候補

## Phase 5：`refs`（228件）

- [ ] Phase 0 の型ごとに直す。件数が多いので、画面ごと（カード一覧 → `BlockEditor` → 統計 → …）にコミットを分ける

## Phase 6：その他（任意）

- [ ] `exhaustive-deps`（37件）・未使用の `eslint-disable`・`import/first`・未使用の変数など

---

## 関連

- `eslint.config.js`（warn に落とした5規則）
- CLAUDE.md「主要な設定」の「lint の React Compiler の5規則は警告に落としてある」
- `docs/060-expo-sdk-58-ios27.md`
