# 064 設定の iCloud 同期（項目ごとに同期する/しないを選べる）

**フェーズ:** Phase 0〜5
**ステータス:** 未着手（2026-11-11 起票）
**要ネイティブ再ビルド:** 不要（JS だけ＝DB のテーブル追加と画面）
**DB 変更:** あり（設定を入れるテーブルを追加し、同期のトリガーの対象にする）
**依存:** 014（iCloud 同期）・021（JSON エクスポート/インポート＝`lib/settings-keys.ts`）

---

## 背景

設定はすべて端末ごとの AsyncStorage にあり、iCloud 同期（DB ファイル `codeflash.db` を丸ごと運ぶ）には乗らない。端末間で設定が移るのは JSON のエクスポート/インポートだけ。

これで困るのは、**同期される学習記録の意味を変える設定**が端末ごとに違うとき：

- **FSRS の目標保持率**：次回の日付は、評価した瞬間にその端末の `fsrsDesiredRetention` で計算され（`lib/fsrs.ts`）、結果の日付だけが `reviews` に入って同期される。端末 A＝90%・端末 B＝99% だと、**同じカードでも最後に評価した端末で間隔の基準が入れ替わる**（A で評価すると長く、B で評価すると短い）。FSRS の記憶の強さの推定は保持率に依らないので記録は壊れないが、間隔が揺れる。
- **1日の目標（046）**：草グラフの「目標達成」は、同期される学習記録をその端末の今の目標枚数で判定する＝**同じ日が端末によって達成/未達成で食い違う**。

一方、文字サイズ（iPad と iPhone で変えたい）など、端末ごとに違ってよい設定もある。そこで**項目ごとに同期する/しないを選べる**ようにする。

### 調べていて見つけた既存の問題（通知）

通知のスケジュールは AsyncStorage ではなく **DB の `notification_schedules` テーブル**にある（大元の ON/OFF＝`notificationEnabled` は AsyncStorage）。このテーブルは同期のトリガー（`lib/database/schema.ts` の `SYNC_TRACKED_TABLES`）の**対象外**なので、

- 通知を変えただけでは同期が始まらない
- それでも、ほかの変更で DB ファイルごと入れ替わると、**相手の端末の通知スケジュールが一緒に入ってくる**（`app/_layout.tsx` が `dataRevision` の変化で `scheduleFromDb` を呼び直すので、実際に鳴る通知も変わる）

＝今は「同期されないはずなのに、ときどき同期される」。本チケットで「ON なら常に同期・OFF なら自分の端末のスケジュールを保つ」に整理する。

---

## 決めたこと（2026-11-11）

### 1. 同期の単位と対象

iCloud 同期の画面（`app/settings/sync.tsx`）に「設定の同期」の一覧を設け、項目ごとにトグルで選ぶ。

| 項目（一覧の行） | トグル | 含む設定 |
|---|---|---|
| 画面表示 | ON/OFF | テーマ・文字サイズ・カードテーマ・表示言語・初期フィルター（キーボードショートカット・Liquid Glass は含めない＝決めたこと 4） |
| 通知 | ON/OFF | `notificationEnabled`＋`notification_schedules`（スケジュール一覧） |
| 学習タイマー | ON/OFF | `studyTimer*` の設定（有効・分数・休憩・回数・表示・終了時の動き） |
| 全画面表示 | ON/OFF | `studyStartFullscreen` |
| カード読み上げ | ON/OFF | ON/OFF・速度・文字体系ごとの言語・混在文で声を分けない・自動読み上げ |
| FSRS | **常に同期**（トグルなし） | `fsrsDesiredRetention` |
| 目標枚数 | **常に同期**（トグルなし） | `studyGoalEnabled`・`studyGoalCount`・`studyGoalReachedBehavior` |

- **FSRS と目標枚数はトグルにしない**＝同期される学習記録の意味を決める設定で、端末ごとに違うと上の食い違いが起きる。OFF を選べると、その状態をユーザーが自分で作れてしまう。端末ごとに変えたい場面はほぼ無い。一覧には「常に同期」と表示して出す（何が同期されているかを画面から読めるように）。
- **読み上げの声（`speechVoices`）は同期しない**＝identifier は端末固有で、別の端末では見つからない（見つからなくても `filterKnownVoices` が落とすので無音にはならないが、意味が無い）。
- **同期しないもの**：画面の記憶（並び順・ロック・フィルターの記憶・折りたたみ・検索の面・評価別ランキングの絞り込み・学習の記録/草グラフの表示モードなど）、学習タイマーの**動作中の状態**（`store/studyTimer.ts`）、Pro・体験・同期そのものの状態。
- iCloud 同期が OFF（または非 Pro で同期できない）のときは、一覧は淡く（`opacity: 0.55`）して「iCloud 同期が OFF のため動作しません」と出す（CLAUDE.md の「オンに見えるのに効いていない状態を作らない」）。

### 2. トグルは端末ごと

「この端末はこの項目を同期しない」を表すので、**トグル自体は同期しない**（AsyncStorage に置く）。既定は全部 ON。

- **OFF → ON に戻したとき**：**iCloud 側（DB）の値を採る**＝この端末の値は上書きされる。トグルの ⓘ に書く。⚠️ 逆（この端末の値で上書き）にすると、うっかり ON にしただけで他の全端末の設定が変わる。
- **ON → OFF にしたとき**：今の値をこの端末の値として保ち、以後は DB の値を読まない・書かない。
- **アップデート直後の最初の同期**：2台とも既に設定を持っているので、**先に同期した端末の値が全体に広がる**。リリースノートで知らせる（初回の案内ダイアログは出さない＝決めたこと 6）。

### 3. 保存の形

- 同期する設定の値は **DB の新しいテーブル**（例：`app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`＝値は JSON）に入れ、`SYNC_TRACKED_TABLES` に足す＝今の iCloud 同期・自動バックアップ・復元にそのまま乗る。
- AsyncStorage の値は残す（**読み取りの正は AsyncStorage のまま**＝起動時に DB を待たずに描画できる・既存の `DEFS` の hydrate を壊さない）。DB は「同期のための写し」：
  - 設定を変えたとき：その項目のトグルが ON なら DB にも書く
  - 同期で DB が入れ替わったとき（`dataRevision` が進んだとき）：トグルが ON の項目だけ DB から読んで AsyncStorage とストアへ反映する（`onApply` も通す）
- ⚠️ 同期は DB ファイル単位の後勝ちなので、「A で設定を変えた後、同期される前に B で学習した」場合はどちらかが負ける。カードの編集などほかのデータと同じ性質で、許容する。
- ⚠️ 値が同じなら書かない（並べ替えの `isSameSortOrder` と同じ理由＝書くだけでトリガーが `localVersion` を進め、同期と相手端末の自動バックアップが走る）。

---

## 決めたこと（2026-11-18・旧「未決」）

### 4. キーボードショートカット・Liquid Glass は同期しない

どちらも端末で決まる設定（ハードキーボードの有無・iOS 26 以上か）で、同期すると片方で変えたときに他の端末まで変わる（iPhone で OFF にすると iPad のショートカットが消える）。「画面表示」に含めず、一覧の説明に「キーボードショートカット・Liquid Glass は端末ごと」と1行書く。

### 5. 通知を OFF にした端末のスケジュールは AsyncStorage に退避する

OFF にした瞬間に今のスケジュールを AsyncStorage へ写し、以後この端末はそちらだけを読み書きする（DB の `notification_schedules` には触らない）。OFF → ON に戻したら、2. の規則どおり DB（iCloud 側）の値を採り、退避分は捨てる。

- 切り替えは `lib/database/notifications.ts` の関数の中で行う（「ON なら DB／OFF なら AsyncStorage」）。読み書きしているのは `lib/notifications.ts` の `scheduleFromDb`・`app/settings/notifications.tsx`・`app/settings/study.tsx` の3か所で、どれもこの関数を通るので画面側はほぼ無改造。
- ⚠️ **不採用：トグルを止めて DB へ書き戻す案**＝iCloud 同期は DB ファイルを丸ごと運ぶので、書き戻したスケジュールはファイルに残り、次にこの端末で何かを変えたときに一緒にアップロードされる。通知を同期している（ON の）端末に、同期しないはずの端末のスケジュールが入っていく＝今の「同期されないはずなのに、ときどき同期される」が形を変えて残る。
- ⚠️ **不採用：`notification_schedules` に端末の印の列を足す案**＝相手の端末の DB ファイルにはこの端末の行が無いので、DB の入れ替えで消える＝結局 DB の外への退避が要る。
- ⚠️ `app/settings/notifications.tsx` の旧設定からの移行（スケジュールが空で `notificationEnabled` が true なら `notificationHour`/`notificationMinute` から1件作る）は、同期で空の `notification_schedules` が入ってきたときにも走りうる。Phase 3 で、移行は一度だけ（印を残す）にするか確かめる。

### 6. 最初の同期はリリースノートで知らせる（ダイアログは出さない）

消えるのは設定だけ（カード・学習記録は消えない・手で戻せる）。ダイアログは iCloud 同期を使っていない人・1台の人にも関係の無い説明を出すことになり、出し分けると作るものが増える。リリースノートに「先に同期した端末の設定が残る」「端末ごとに変えたい項目は iCloud 同期の画面で OFF にできる」を書く。

---

## 設定のキーの振り分け（2026-11-18・`lib/settings-keys.ts` の全キー）

| 項目 | キー（`@codeflash_` を省略） |
|---|---|
| 画面表示 | `theme`・`font_size`・`card_theme`・`language_pref`・`initial_filter` |
| 通知 | `notification_enabled`＋DB の `notification_schedules` |
| 学習タイマー | `study_timer_enabled`・`study_timer_minutes`・`study_timer_ring_visible`・`study_timer_show_time`・`study_timer_end_behavior`・`study_timer_break_minutes`・`study_timer_cycles` |
| 全画面表示 | `study_start_fullscreen` |
| カード読み上げ | `speech_enabled`・`speech_rate`・`speech_script_langs`・`speech_no_mixed_switch`・`speech_auto` |
| FSRS（常に同期） | `fsrs_retention` |
| 目標枚数（常に同期） | `study_goal_enabled`・`study_goal_count`・`study_goal_reached_behavior` |
| 同期しない（端末で決まる） | `keyboard_shortcuts`・`liquid_glass`・`speech_voices`（identifier は端末固有） |
| 同期しない（移行元だけ） | `notification_hour`・`notification_minute`（旧1件通知→スケジュールの移行元）・`speech_latin_lang`・`speech_non_latin_lang`（049→050 の移行元） |
| 同期しない（画面の記憶） | `last_code_language`・`last_deck_detail_filter`・`last_home_filter`・`last_tag_card_filter`・`last_search_field`・`deck_sort`・`deck_sort_locked`・`tag_sort`・`tag_sort_locked`・`card_sort`・`manual_sort_locked`・`shuffle`・`study_hide_empty`・`grade_ranking_by_time`・`grade_ranking_period`・`grade_ranking_deck_ids`・`grade_ranking_recordable_only`・`stats_collapsed_sections`・`study_collapsed_sections`・`record_sheet_mode`・`heatmap_mode`・`badge_lap_stage_seen` |

- `settings-keys.ts` に無いもの（同期の状態 `icloud_*`・`device_id`・タイマーの動作中の状態 `study_timer_state`・Pro・体験）は同期しない。
- ⚠️ `shuffle`（学習タブのシャッフル）・`study_hide_empty`（対象カードなしの行を隠す）は設定画面ではなく一覧のボタンで切り替えるので「画面の記憶」に入れた。
- ⚠️ `badge_lap_stage_seen`（バッジ周回の案内の既読）は同期しない＝別の端末でもう一度案内が出るだけで害が無い。

---

## Phase 0：準備

- [x] 上の「未決」をユーザーと決める（2026-11-18＝決めたこと 4〜6）
- [x] `store/settings.ts`・`store/theme.ts` の各キーを、上の表のどの項目に属するか（または同期しないか）に振り分けた表をこのチケットに書く（`lib/settings-keys.ts` の全キーを漏れなく）
- [ ] `docs/db-migration-checklist.md` を読み、テーブル追加の確認項目を洗い出す

## Phase 1：DB と同期の土台

- [ ] `app_settings` テーブルを追加し、`SYNC_TRACKED_TABLES` に足す（`migrateDbIfNeeded`）
- [ ] 設定の項目（グループ）とキーの対応表を1か所に置く（例：`lib/settingsSync.ts`）＝キーを足したら表に足す、を CLAUDE.md に書く（`lib/settings-keys.ts` と同じ扱い）
- [ ] 端末ごとのトグル（項目 → boolean）を AsyncStorage に保存する（既定 ON。FSRS・目標は常に ON で固定）
- [ ] 設定を変えたとき、トグルが ON なら DB にも書く（値が同じなら書かない）
- [ ] `dataRevision` が進んだら、トグルが ON の項目だけ DB から読んで反映する
- [ ] トグルを OFF → ON にしたら DB の値を採る（DB に値が無ければこの端末の値を書く）
- [ ] JSON エクスポート/インポート・`replace` で `app_settings` が正しく往復することを確かめる
- [ ] `npm run verify:db` にテストを足す（テーブル追加・値が同じなら書かない・トグル OFF の項目は反映しない）

## Phase 2：FSRS・目標枚数（常に同期）

- [ ] `fsrsDesiredRetention`・`studyGoal*` を同期する
- [ ] 目標が同期で変わったとき、目標の通知（未達成リマインダー）を組み直す
- [ ] 2台で確かめる：A で保持率を変える → B に反映される／B で評価した次回の日付が A の設定で計算される

## Phase 3：通知

- [ ] `notificationEnabled` と `notification_schedules` を「通知」の項目にする
- [ ] ON：`notification_schedules` の変更でも同期が始まるようにする（トリガーの対象にする）
- [ ] OFF：DB が入れ替わっても自分の端末のスケジュールを保つ（決めたこと 5＝AsyncStorage に退避）
- [ ] 同期で変わったら `scheduleFromDb` で組み直す（今の `app/_layout.tsx` の仕組みを使う）

## Phase 4：画面表示・学習タイマー・全画面表示・カード読み上げ

- [ ] 項目ごとに同期する（読み上げの声は含めない）
- [ ] テーマ・文字サイズ（`store/theme.ts`）が同期で変わったとき、画面がすぐ切り替わることを確かめる
- [ ] 学習タイマーの設定が同期で変わったとき、動作中のタイマーが壊れないこと（`resetStudyTimerIfActive` を hydrate と同じく弾く必要があるか確かめる＝CLAUDE.md の「`onApply` は hydrate でも呼ばれる」と同じ穴）

## Phase 5：iCloud 同期の画面

- [ ] `app/settings/sync.tsx` に「設定の同期」の一覧（項目名＋トグル。FSRS・目標は「常に同期」）
- [ ] ⓘ：OFF → ON で iCloud 側の値を採ること・常に同期の理由・同期しないもの（声・画面の記憶）
- [ ] iCloud 同期が OFF のときは淡く＋注記
- [ ] キー操作（053 の設定の詳細画面の流儀＝J/K・Space でトグル）
- [ ] 文言を ja/en/es/zh-Hans/zh-Hant に足し、`npm run verify:i18n`
- [ ] CLAUDE.md に「設定の同期」の節を足す（保存の形・新しい設定を足すときに対応表へ入れること）
