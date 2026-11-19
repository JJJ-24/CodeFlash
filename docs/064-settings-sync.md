# 064 設定の iCloud 同期（項目ごとに同期する/しないを選べる）

**フェーズ:** Phase 0〜5
**ステータス:** Phase 0 完了（2026-11-18）・Phase 1 完了（2026-11-19）・Phase 2 完了（2026-11-19）・Phase 3 完了（2026-11-19）・Phase 4 完了（2026-11-19）・Phase 5 完了（2026-11-19）＝全 Phase 完了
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

通知のスケジュールは AsyncStorage ではなく **DB の `notification_schedules` テーブル**にある（→ Phase 3 で同期の対象にした）（大元の ON/OFF＝`notificationEnabled` は AsyncStorage）。このテーブルは同期のトリガー（`lib/database/schema.ts` の `SYNC_TRACKED_TABLES`）の対象外で、ダウンロードで入れ替えるテーブル（`lib/sync/syncEngine.ts` の `SYNC_TABLES`）にも入っていない。

＝**今、通知は端末間で一切同期されていない**（アップロードする DB ファイルには入っているが、受け取る側がコピーしない）。本チケットで「ON なら同期・OFF なら自分の端末のスケジュールを保つ」にする。

> ⚠️ 起票時（2026-11-11）は「DB ファイルごと入れ替わるので相手の通知が入ってくる」と書いていたが誤り（2026-11-18 の Phase 0 で訂正）。ダウンロードはファイルの差し替えではなく、`replaceLocalDataFromDownloadedDb` が `SYNC_TABLES` のテーブルだけを ATTACH してコピーする。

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
- [x] `docs/db-migration-checklist.md` を読み、テーブル追加の確認項目を洗い出す（下の「Phase 0 で確かめたこと」）

### Phase 0 で確かめたこと（2026-11-18・`docs/db-migration-checklist.md`＋同期の入れ替えの仕組み）

**同期の仕組みで決まること**
- ダウンロード（と自動バックアップからの「すべて置き換え」＝`restoreFromLocalBackup`）は、`SYNC_TABLES` に並んだテーブルだけを「DELETE → 相手の DB から INSERT」する。⚠️ **`app_settings`・`notification_schedules` は `SYNC_TRACKED_TABLES`（トリガー）だけでなく `SYNC_TABLES`（入れ替え）にも足す**。片方だけだと「変更で同期は始まるのに、受け取る側がコピーしない」になる。
- **入れ替えは端末のトグルに関係なく常に行う**（DB は全端末共通の写しのまま保つ）。トグルが効くのは「DB に書くか」「DB から設定へ反映するか」だけ。OFF の端末が入れ替えを止めると、その端末の DB に古い値が残り、次のアップロードで ON の端末へ古い値が配られる。
- ⚠️ **相手の DB にテーブルが無いとき**（064 より前のアプリが上げた版・古い自動バックアップ）、入れ替えは DELETE だけして INSERT を飛ばす（`shared.length === 0` で continue）＝`app_settings` が空になる。**反映では「DB に無いキー＝この端末の値を保つ」**にする（既定値に戻さない）。`notification_schedules` は 031 からあるので空にはならない。
- 「すべて置き換え」（自動バックアップからの復元）では、同期する設定もバックアップの時点に戻る。バックアップは DB の写しなので自然な動き＝許容する（デッキ単位のマージ〈`deckMerge.ts`〉は設定に触れない）。復元の確認ダイアログの差分（`inspectBackupReplace`）に設定を足すかは Phase 5 で判断する。

**チェックリスト ①（テーブル追加）**
- `app_settings` は **JSON エクスポートに入れない**＝設定の値は既に AsyncStorage のキー（`lib/settings-keys.ts`）でエクスポートされており、`app_settings` はその写し。両方入れるとインポートでどちらを採るかの規則が要る。
- 代わりに **インポートの後（merge・replace とも）、トグルが ON の項目を AsyncStorage の値で `app_settings` に書き直す**。⚠️ 書き直さないと、インポートした設定が他の端末に届かず、次のダウンロードで相手の値に戻される。`replace` の DELETE にも足さない（書き直しで上書きされる）。
- ⚠️ 既存の漏れ：**`notification_schedules` は JSON エクスポートに入っていない**（チェックリスト ④ の「通知設定（時刻含む）」が復元されない）。064 とは別の問題なので、直すかは別に決める（AsyncStorage の `notification_enabled`/`hour`/`minute` は入っているが、031 からのスケジュール一覧は入らない）。
  → **2026-11-19 に修正**：エクスポートに `notification_schedules` を足し、インポートで戻す（replace＝全部入れ替え／merge＝同じ id は上書き・上限 `MAX_SCHEDULES` まで・古いエクスポートでは触らない）。通知の同期を OFF にした端末では退避先へ入る（`importSchedules`）。インポートの後に予約を組み直す。`verify:db` T30。

**チェックリスト ②（カラム追加）**：無し。

**チェックリスト ③（AsyncStorage キー追加）**
- 端末ごとのトグル（項目 → boolean）と、通知を OFF にした端末の退避先（決めたこと 5）の2つを足す。
- **どちらも `lib/settings-keys.ts` に入れない**＝JSON エクスポートは別の端末への引っ越しにも使われ、端末ごとの選択（同期の状態 `icloud_*`・`device_id` と同じ扱い）を持ち込むと、引っ越し先で意図しない項目が OFF になる。

**検証（`npm run verify:db`）**
- `replaceLocalDataFromDownloadedDb` は `lib/sync/syncEngine.ts` の中にあり、ハーネスから呼ぶには iCloud まわりのスタブが要る。Phase 1 で、入れ替えを別ファイルに切り出すか、スタブで syncEngine を読むかを決める（入れ替えの「テーブルが無い相手」の動きは必ずテストする）。

## Phase 1：DB と同期の土台（2026-11-19 完了）

- [x] `app_settings` テーブルを追加し、`SYNC_TRACKED_TABLES`（トリガー）と `SYNC_TABLES`（入れ替え）の両方に足す（`migrateDbIfNeeded`）。入れ替えは `lib/sync/replaceTables.ts` に切り出した（検証ハーネスから呼ぶため＝Phase 0 の宿題）
- [x] 設定の項目（グループ）とキーの対応表を1か所に置く（`lib/settingsSyncGroups.ts`）＝CLAUDE.md に書いた
- [x] 端末ごとのトグル（項目 → boolean）を AsyncStorage に保存する（`@codeflash_settings_sync_groups`・既定 ON。FSRS・目標は `alwaysOn`）。画面は Phase 5
- [x] 設定を変えたとき、トグルが ON なら DB にも書く（値が同じなら書かない）
- [x] `dataRevision` が進んだら（と起動時）、トグルが ON の項目だけ DB から読んで反映する（DB に無いキーはこの端末の値を保つ）
- [x] トグルを OFF → ON にしたら DB の値を採る（DB に値が無ければこの端末の値を書く）＝`setSettingsSyncGroupEnabled`
- [x] JSON インポートの後、トグルが ON の項目を AsyncStorage の値で `app_settings` に書き直す（`app_settings` 自体はエクスポートしない）
- [x] `npm run verify:db` にテストを足す（T28＝テーブル追加・値が同じなら書かない・トグル OFF の項目は反映しない・入れ替え・064 より前の版の取り込み）

### Phase 1 で決めたこと・作り

- **値は AsyncStorage の文字列そのもの**（JSON に包まない）。`value` は **NULL を許す**＝「キーを消した」（空の配列・マップは AsyncStorage から消す作りのため）。NULL を受け取った端末はキーを消して既定値に戻す。⚠️ **行が無い**（誰も書いていない）と **NULL の行**（消した）は別物。
- **書き込みの口は1つ**：ストアは AsyncStorage へ直接書かず `writeRaw`（`store/settings.ts`）／テーマは `emitSettingWritten` を呼ぶ → `lib/settingsWriteHook.ts` → `lib/settingsSync.ts` が同期する項目だけ DB に書く。DB の値を反映するときはこの口を通さない（書き戻さない）＝AsyncStorage へ直接書いてから `hydrateTheme`/`hydrateSettings` で読み直す（JSON インポートと同じ流れ）。消えたキーは `resetSettingsToDefault`。副作用（`onApply`）は hydrate と同じ `hydrating` 扱い＝同期で値が変わっただけで動作中の学習タイマーを止めない。
- **DB に無いキーは、この端末の値を「変更として数えずに」置く**（`seedAppSettingsSilently`・起動時と反映のたび）。⚠️ 数えると、アップデート直後に起動しただけで「上げていない作業がある」ことになり、相手の版を取り込むときに競合の案内が出る。置いた値は次の本当の変更のアップロードに乗る。⚠️ **この端末で一度も変えていない（AsyncStorage に無い）キーは置かない**＝設定したことのない端末（新しく入れた iPad など）の既定値が、ほかの端末で変えた値を上書きしないように。これで「保持率を A で 0.95 にしていて B は既定」なら、どちらが先に同期しても 0.95 にそろう（両方で変えていれば先に同期した方）。
- **反映は起動時の読み込みを待ってから**（`initialSettingsHydration`・`initialThemeHydration`）＝追い越すと、読み込みが古い値で上書きする。DB への書き込みと反映は1本の列（`enqueue`）に並べる。
- ⚠️ **Phase 1 の時点で、通知以外の項目は実際に同期される**（項目ごとに分けて有効にする仕組みは作らなかった＝対応表に入っていれば同期される）。Phase 2・4 で残っているのは、同期で値が変わったときの**副作用の確認**（目標の通知の組み直し・テーマの即時反映・学習タイマー）。通知は対応表の `keys` が空＝Phase 3 まで同期しない。

## Phase 2：FSRS・目標枚数（常に同期）

- [x] `fsrsDesiredRetention`・`studyGoal*` を同期する（Phase 1 の対応表で同期済み。保持率は評価のたびに `lib/fsrs.ts` がストアから読むので、反映された値がそのまま次の評価に使われる＝追加の作業なし）
- [x] 目標が同期で変わったとき、目標の通知（未達成リマインダー）を組み直す（`lib/settingsSync.ts` の `rescheduleNotifications`）。⚠️ `app/_layout.tsx` の `dataRevision` の組み直しは設定の反映より先に走り、古い目標で予約してしまうので、反映した後にもう一度組み直す。組み直すのは目標のキー（ON/OFF・枚数・知らせ方）が実際に変わったときだけ
- [x] 2台で確かめる（2026-11-19）：A で保持率を変える → B に反映される／B で評価した次回の日付が A の設定で計算される／A で目標を変える → B の未達成リマインダーが新しい目標で予約される

## Phase 3：通知

- [x] `notificationEnabled` と `notification_schedules` を「通知」の項目にする（対応表の `keys` は `notification_enabled`。スケジュールはテーブルごと）
- [x] `notification_schedules` を `SYNC_TRACKED_TABLES` と `SYNC_TABLES` の両方に足す（入れ替えはトグルに関係なく常に）
- [x] OFF：DB が入れ替わっても自分の端末のスケジュールを保つ（決めたこと 5＝AsyncStorage `@codeflash_notification_schedules_local` に退避）。切り替えは `lib/database/notifications.ts` の関数の中＝画面と `scheduleFromDb` は無改造。OFF にする**前に**退避し、ON に戻したら退避分を捨てて DB を採り、組み直す（`setSettingsSyncGroupEnabled`）
- [x] 同期で変わったら組み直す：スケジュールの入れ替えは今の `app/_layout.tsx` の `dataRevision` の組み直しがそのまま拾う（`getAllSchedules` が DB を読むので）。大元の ON/OFF が同期で変わったときは、設定を反映した後にもう一度組み直す（Phase 2 と同じ `rescheduleNotifications`）
- [x] 旧設定からの移行（決めたこと 5 の宿題）：**一度だけ**にした（`migrateLegacyScheduleOnce`・端末ごとの印 `@codeflash_notification_legacy_migrated`）。以前は通知画面を開くたびに「空で ON なら1件作る」を判定していたため、全部消して ON のままにすると開くたびに復活していた（064 以前からの不具合）。同期で空の一覧を受け取った端末でも同じことが起き、作った1件が他の端末へ配られうる
- [x] 通知画面を開いたまま同期でスケジュールが入れ替わったら、一覧を読み直す
- [x] `npm run verify:db` に T29（トリガー・入れ替え・OFF の端末の退避と読み書き・OFF の間の入れ替え・ON に戻す・移行は一度だけ）。検証ハーネスの AsyncStorage のスタブに中身を持たせた（`asyncStorageData`）
- [x] 実機で確かめる（2台・2026-11-19）

⚠️ **アップデート直後の最初の同期で、各端末のスケジュールは先に同期した端末のものに入れ替わる**（064 より前は端末ごとで一度も同期されていなかった）。リリースノートに書く（決めたこと 6）。端末ごとに変えたい人は、iCloud 同期の画面で通知を OFF にすれば、その時点のスケジュールを保てる（Phase 5 の画面ができてから）。

## Phase 4：画面表示・学習タイマー・全画面表示・カード読み上げ

- [x] 項目ごとに同期する（読み上げの声は含めない）＝Phase 1 の対応表で同期済み
- [x] テーマ・文字サイズ（`store/theme.ts`）が同期で変わったとき、画面がすぐ切り替わる＝`hydrateTheme` が `setState` し、`useTheme()` がストアを購読しているので追加の作業なし。カードテーマ・表示言語も同じ（言語は `onApply` の `changeLanguage` が hydrate でも走り、通知の文言は `app/_layout.tsx` の言語の変化で組み直される）。Pro のカードテーマ・自動読み上げ・タイマーは適用側が `isPro` で止めるので、非 Pro の端末に届いても効かない
- [x] 学習タイマーの設定が同期で変わったとき、動作中のタイマーが壊れないこと：
  - **分数・休憩・回数**：反映は hydrate 扱いなので `resetStudyTimerIfActive` は弾かれる＝**止めない**。動いているタイマーは開始時に値をコピーして動く（`hooks/useStudyTimer.ts`）ので壊れず、次の開始から新しい値になる。別の端末で変えただけで、この端末で作業中のタイマーが計り直されるのを避ける
  - **使う（ON/OFF）を OFF**：**止める**（`stopStudyTimerIfActive`）。止めないと、休憩中なら OFF なのに休憩終了の通知が届く
- [x] 実機で確かめる（2台・2026-11-19）

## Phase 5：iCloud 同期の画面

- [x] `app/settings/sync.tsx` に「設定の同期」の一覧（項目名＋トグル。FSRS・目標は「常に同期」）＝`components/settings/SettingsSyncCard.tsx`。iCloud 同期のカードの下に別のカードで置く。項目名は既存の設定画面の呼び方（表示・通知・学習タイマー・全画面で開始・カード読み上げ・目標保持率・1日の目標枚数）
- [x] ⓘ：OFF → ON で iCloud 側の値を採ること・通知を OFF にしたらその時点のスケジュールを端末だけで使うこと・常に同期の理由・端末ごとの設定（ショートカット・Liquid Glass・声・並び順など）。ほかの ⓘ と同じく行ごとに開閉し、Esc で閉じる
- [x] iCloud 同期が OFF のときは淡く（0.55）＋注記（「iCloud 同期が OFF のため動作しません」）。トグル自体は触れる（同期を ON にする前に決めておける）
- [x] キー操作（053 の流儀）：トグルの行は J/K の止まり先・Space で切り替え。先頭の行が ⇧J/⇧K の行き先。見出しと「常に同期」の行は操作が無いので止まらない
- [x] 文言を ja/en/es/zh-Hans/zh-Hant に足し、`npm run verify:i18n`
- [x] CLAUDE.md に「設定の同期」の節を足す（Phase 1・3 で `#### 学習・設定機能` に追記済み＝保存の形・対応表・`writeRaw` を通すこと・通知のスケジュールは関数を通すこと）
- [x] 実機で確かめる（2026-11-19）
