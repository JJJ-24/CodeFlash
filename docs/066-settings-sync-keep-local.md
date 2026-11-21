# 066 設定の同期で、この端末の設定の変更を上書きしない（キーごとに残す）

**フェーズ:** Phase 0〜4
**ステータス:** 起票（2026-11-21）・Phase 0 完了（2026-11-21）・Phase 1 完了（2026-11-21）・Phase 2 完了（2026-11-21）・Phase 3 完了（2026-11-21）
**要ネイティブ再ビルド:** 不要（JS だけ）
**DB 変更:** あり（`sync_state` に `dataVersion`・`dataChangedAt` 列＋設定以外のテーブルに追加のトリガー／端末だけのテーブル `sync_pending_settings`）
**依存:** 014（iCloud 同期）・064（設定の iCloud 同期＝`app_settings`・`notification_schedules` の同期）

---

## 背景

064 で、同期する設定を DB の `app_settings`（と通知のスケジュール `notification_schedules`）に写し、DB ファイルごと iCloud で運ぶようにした。この2つのテーブルも同期のトリガー（`SYNC_TRACKED_TABLES`）に入っているので、**設定を1つ変えただけで、カードの編集や学習と同じ「この端末の作業」として数えられる**（`sync_state.localVersion` が進む）。

同期は DB ファイルを丸ごと入れ替える（LWW）ので、次の3つが起きる。

### 1. この端末で変えた設定が、相手の版で元に戻る

設定を変えて、それを上げる前に別の端末の版をダウンロードすると、入れ替えで `app_settings` が相手の値になり、`useSettingsSyncBridge` がそれを AsyncStorage へ反映する。**この端末で変えた設定は、知らないうちに元に戻る**。

### 2. 「データが更新されました」が出るのに、復元画面では差分なしと出る

1 のとき、この端末の作業が失われたと判定され（`overwritesLocalWork`）、「別端末の新しいデータに更新しました。この端末の元の編集・学習内容は『データ復元』から戻せます」が出る。ところが復元画面の差分（`inspectBackupReplace`・`listDecksInBackup`）は設定を数えないので、**「すべて置き換え」も「デッキ別追加・上書き」も差分なしと出る**。「戻せます」と言いながら何も見つからない。設定を戻す手段は「すべて置き換え」しかなく、そうすると相手の端末のデッキや学習まで巻き戻る。
（064 の Phase 0 で「置き換えの確認に設定を足すかは Phase 5 で判断する」としたまま、決めずに終わっていた。）

### 3. 設定しか変えていない端末が、相手の端末のカード編集・学習を上書きする

両方の端末に変更があるとき、同期は**最後に変更した時刻が新しいほう**を採る（`lib/sync/syncEngine.ts` の `decideDirection`＝`local.changedAt > remote.meta.updatedAt ? "upload" : "download"`）。たとえば：

1. iPhone で 10:00 にカードを編集して上げる
2. iPad はまだ受け取っていない。10:05 に設定を1つ変える
3. iPad の同期：両方に変更あり → iPad の変更のほうが新しい → **iPad の版を上げる**
4. iPhone の同期：相手の新しい版を取り込む → **10:00 のカード編集が消える**（自動バックアップには残る・iPhone に「データが更新されました」が出る）

設定を1つ変えただけで、別の端末の本物の作業を上書きしてしまう。1〜2 より重い。

---

## 方針（2026-11-21 ユーザーと合意＝案4）

**設定は DB ファイルの入れ替えに巻き込まず、キーごとに残す。** そのうえで、設定だけの変更は「この端末の作業」として扱わない。

- 設定を変えたら、**まだ iCloud に上げていない設定**として、どのキーを変えたかを控える。
- 別の端末の版をダウンロードしたら、入れ替えの後に、控えたキーだけこの端末の値で `app_settings` に書き戻す。書き戻した値は次の同期で上がり、相手の端末にも届く。
- 向きの判定（3）：この端末の変更が**設定だけ**で、相手に新しい版があれば、**ダウンロード（＋書き戻し）**にする。設定の時刻で LWW に勝ってアップロードしない。
- 案内（2）：失われる作業が**設定以外にあるときだけ**「データが更新されました」を出す。設定しか変えていなければ出さない（書き戻すので失われない）。
- カードの編集・学習など、設定以外の作業の扱いは今のまま（DB ファイル単位の LWW と自動バックアップ・復元）。

⚠️ 不採用（2026-11-21）：
- 案1「今のまま」＝「戻せます」と言いながら何も見つからない。
- 案2「設定だけならメッセージを出さない」＝変えた設定が黙って元に戻る（「オンに見えるのに効いていない」と同じ穴）。
- 案3「置き換えの差分に設定の件数を出す」＝戻す手段が「すべて置き換え」しかなく、相手の端末の作業まで巻き戻る。

---

## 決めたこと（2026-11-21・旧「未決」A〜E）

### A. 「設定だけの変更」の見分け方＝設定以外の変更だけを数える `dataVersion`

- `sync_state` に `dataVersion` 列を足し、**設定以外の8テーブル**（`decks`・`cards`・`card_contents`・`tags`・`card_tags`・`reviews`・`review_logs`・`grade_logs`）に**追加のトリガー**（既存の `sv_*` とは別名）を置いて進める。既存のトリガーは作り直さない（`localVersion` は今までどおり全部で進む＝アップロードの判定は変えない）。
- 「設定以外の作業があったか」＝`dataVersion` が前回の同期／ダウンロードの時点より進んでいるか。同期の状態（`store/sync.ts`）に、`lastSyncedVersion`・`lastDownloadedVersion` と対になる `dataVersion` の控えを足す。
- ⚠️ 不採用：(a) 設定用の番号（`settingsVersion`）を足して引き算する案＝`seedAppSettingsSilently`（変更として数えずに置く処理）がトリガーの進めた番号を戻しているので、設定用の番号も戻す処理が要り、戻し忘れると計算がずれる。(b) なら設定のテーブルは `dataVersion` を進めないので、この処理に手を入れずに済む。

### A2. 比べる時刻も `dataChangedAt` にする

- `sync_state` に `dataChangedAt` 列（`dataVersion` と同じトリガーで進める）。両方の端末に**設定以外の**変更があるときの LWW（`decideDirection`）は、`localChangedAt` ではなく `dataChangedAt` と相手の版の時刻を比べる。
- 理由：「この端末で 9:50 にカード編集 → 相手が 10:00 にカード編集 → この端末で 10:05 に設定を変更」で、10:05 の設定の変更で勝ってしまうのを防ぐ（問題3 のもう1つの形）。

### B. 上げていない設定を控える場所＝DB の端末だけのテーブル `sync_pending_settings`

- 行＝設定のキー（通知のスケジュールは1つの決まったキーで表す＝D）＋印を付けたときの `localVersion`。
- **設定を DB に写すのと同じトランザクションで印を付ける**（AsyncStorage に控えると、片方だけ書けて落ちたときに食い違う）。
- `SYNC_TABLES`（入れ替え）にも `SYNC_TRACKED_TABLES`（トリガー）にも入れない＝ダウンロードしても消えず、印を付けても同期は始まらない（設定の行のほうのトリガーで始まる）。DB ファイルごと iCloud に上がるが、相手は入れ替えでコピーしないので無害。
- **アップロードが終わったら、アップロードを始めた時点の `localVersion` 以下の印だけ消す**＝アップロード中に変えた設定の印は残り、次の同期で上がる。
- **書き戻しは入れ替え（`replaceLocalDataFromDownloadedDb`）と同じトランザクションの中**：入れ替えの前に、印の付いたキーのこの端末の値（設定の正＝AsyncStorage の値／スケジュールは DB の行）を読んでおき、相手の行を入れた後に書き戻す。`useSettingsSyncBridge` が反映するときには既にこの端末の値なので、一瞬でも相手の値に戻らない。書き戻しは変更として数え（次の同期で上がる）、印も付け直す。

### C. 2台で同じ設定を変えたとき＝この端末の上げていない値が勝つ

- キーごとに時刻を持たせる案は端末の時計のずれの影響を受けるので不採用。同じ設定を数分のうちに2台で変えることは少なく、起きても「後から同期した端末の値」になる。

### D. 通知のスケジュール＝テーブル丸ごと

- スケジュールを追加・変更・削除したら、1つの決まったキー（例：`notification_schedules`）で印を付ける。ダウンロードではこの端末のスケジュールを丸ごと書き戻す。行ごとは削除の記録（tombstone）が要るので不採用（スケジュールは数件）。
- 通知の同期を OFF にしている端末は、もともと DB に書かない（AsyncStorage に退避）ので対象外。

### E. 古いアプリの端末が混ざったとき＝対応不要

- 064 より前のアプリの版を取り込むと `app_settings` が空になるが、印の付いたキーは書き戻され、残りは今までどおり「DB に無いキー＝この端末の値を保つ」。古いアプリは `app_settings` を読まないので、書き戻した値が上がっても影響しない。

### Phase 0 のチェックリストの確認で決めたこと

- **アップデート直後の端末**：`dataVersion` の控え（`store/sync.ts`）がまだ無いときは、**今までどおりの判定**（`localVersion` の変化を全部「作業」とみなす）に倒し、その同期で控えを作る。⚠️ 控えが無いのに「設定だけ」と見なすと、アップデート前に編集したカードの変化を見落として案内が出ず、向きも誤る。
- `docs/db-migration-checklist.md`：①新しいテーブル `sync_pending_settings` は端末の同期の状態でユーザーデータではない＝エクスポート/インポートに入れない ②`sync_state` の列追加＝`sync_state` はもともとエクスポートしていない＝対象外 ③`store/sync.ts` に足す控えは `@codeflash_icloud_*` と同じ端末ごとの同期の状態＝`lib/settings-keys.ts` に入れない
- **検証**：問題1（設定が相手の値に戻る）は `verify:db` で `replaceLocalDataFromDownloadedDb` を呼べば確かめられる。問題3（向きの判定）は `decideDirection` が `lib/sync/syncEngine.ts` の中にあり検証から呼べない＝Phase 1 で判定の部分（`decideDirection`・`isRemoteNew`・`overwritesLocalWork` の材料）を iCloud に依存しないファイルへ切り出す（064 で入れ替えを `replaceTables.ts` に切り出したのと同じ）

## Phase 0：準備

- [x] 未決 A〜E をユーザーと決める（上の「決めたこと」・すべておすすめどおり）
- [x] `docs/db-migration-checklist.md` に沿って、DB の変更（列・トリガー・テーブル）を確かめる
- [x] 今の動き（背景の 1〜3）を確かめる方法を決める（問題1＝`verify:db` で入れ替えを呼ぶ／問題3＝Phase 1 で判定を切り出して `verify:db` から呼ぶ）

## Phase 1：設定だけの変更を見分ける（2026-11-21）

- [x] `sync_state` に `dataVersion`・`dataChangedAt` 列（`ALTER TABLE`・既定 0）＋設定以外のテーブルに追加のトリガー（`sd_*`）。テーブルの一覧は `lib/database/schema.ts` の定数に出した＝`SYNC_TRACKED_TABLES`（全部）・`SETTINGS_SYNC_TABLES`（設定の写し）・`DATA_SYNC_TABLES`（全部 − 設定＝新しいユーザーデータのテーブルは自動でこちら）
- [x] `getLocalChangeInfo` で `dataVersion`・`dataChangedAt` も返す。`store/sync.ts` に控え（`lastSyncedDataVersion`・`lastDownloadedDataVersion`）＝`lastSyncedVersion`・`lastDownloadedVersion` を記録する同じ地点で記録。控えが無い（066 より前から更新した直後）ときは null のまま＝Phase 3 で今までどおりの判定に倒す。⚠️ `lastSyncedVersion` から作らない（番号の系列が違う）
- [x] 判定（`decideDirection`・`isRemoteNew`・`remoteMetaId`）と `SYNC_SCHEMA_VERSION`・`SyncAction`・`SchemaVersionMismatchError`・`NoRemoteBackupError` を `lib/sync/direction.ts` へ切り出した（中身は変えていない・`syncEngine.ts` から再エクスポート）
- [x] `verify:db` T33：デッキの作成で両方進む／設定の写し・スケジュールの変更は `localVersion` だけ／`seedAppSettingsSilently` ではどちらも動かない／テーブルの一覧の対応（設定＋設定以外＝全部＝入れ替えるテーブル）／旧 DB から更新しても列が足されてトリガーで進む／問題3 が今の判定で起きる（Phase 3 で期待値を download に変える）。問題1（入れ替えで相手の値になる）は既存の T28 が確かめている（Phase 2 で期待値を変える）

## Phase 2：上げていない設定を控えて、ダウンロード後に書き戻す（2026-11-21）

- [x] `sync_pending_settings`（`seq INTEGER PRIMARY KEY AUTOINCREMENT`・`key UNIQUE`）。印は**トリガー**で付ける（`sp_app_settings_*`・`sp_notification_schedules_*`）＝設定の写しへの書き込みと同じ文の中なので食い違わず、書く経路（設定の変更・JSON インポート後の書き直し・スケジュールの追加/変更/削除・インポート）を漏らさない。スケジュールは1つのキー `PENDING_SCHEDULES_KEY`（`#notification_schedules`）
  - 番号は AUTOINCREMENT＝使い回さない（印が全部消えた後に番号が 1 からやり直すと、アップロード中に付いた印を「始めた時点までの印」と取り違えて消してしまう）
  - `seedAppSettingsSilently`（変更として数えずに置く）は、置いた行に付いた印をその場で消す
- [x] アップロード：スナップショットの直前に印の最大の番号を控え（`maxPendingSeq`）、アップロードが終わったらそこまでの印を消す（`clearPendingUpTo`）。アップロード中に付いた印は残り、次の同期で上がる
- [x] ダウンロード：`replaceLocalDataFromDownloadedDb(db, path, { keepPendingSettings: true })`。入れ替えの前に印の付いたキーの値（DB の写し＝AsyncStorage と同じ値）とスケジュールの行を読み、入れ替えの後に書き戻す（同じトランザクション）。入れ替えのトリガーが付けた印は消し、書き戻した行にだけ印が付き直る。相手と同じ値なら書かない（印も残らない）
  - 返り値＝**書き戻す前**の `localVersion`・`dataVersion`。`syncEngine` はこれを同期済みとして記録する＝書き戻しのぶん `localVersion` が先へ進み、次の同期で上がる
  - ⚠️ 値は AsyncStorage ではなく DB の写しから読む（チケットの「決めたこと B」では AsyncStorage としていた）＝印が付くのは写しを書いたときだけなので値は同じで、入れ替えの処理を DB だけで閉じられる（検証から呼べる）
- [x] 書き戻した後の反映（`useSettingsSyncBridge`）：同じトランザクションで書き戻すので、反映が読む DB は既にこの端末の値＝一瞬でも相手の値に戻らない
- [x] 自動バックアップからの「すべて置き換え」（`restoreFromLocalBackup`）は `keepPendingSettings` なし＝今までどおりバックアップの時点に戻し、印も消す（戻すのが目的の操作なので、上げていない設定も戻す）
- [x] 「設定の同期」で項目を OFF にしたら、その項目の印を消す（`clearPendingForKeys`・通知ならスケジュールの印も）＝OFF の端末がダウンロードのときに DB へ書き戻すと、次のアップロードで ON の端末へ配られる
- [x] `verify:db` T34：印の付き方（同じ値なら付けない・変えたら後ろへ・seed では付かない・スケジュール）／アップロード後の消し方／ダウンロードでの書き戻し（上げていない設定とスケジュールはこの端末の値・上げ済みの設定とデッキは相手の版・印が付き直る・返す番号は書き戻す前・dataVersion は進まない）／相手と同じ値なら書かない／すべて置き換えは書き戻さない／OFF の項目の印を消す。T28 の「入れ替えで相手の値になる」は `keepPendingSettings` なし（すべて置き換え）の確認としてそのまま有効

## Phase 3：向きの判定と案内（2026-11-21）

- [x] `decideDirection`（`lib/sync/direction.ts`）：両方に変更があるとき、この端末の変更が設定だけ（`dataVersion` が前回の同期から進んでいない＝`localDataChanged`）なら download。設定以外の変更もあれば LWW で、この端末の側の時刻は `dataChangedAt`（A2）。`dataVersion` の控えが無ければ今までどおり（全部の変更・`localChangedAt`）
- [x] `overwritesLocalWork` の材料（`localChangedSinceDownload`・`localChangedSinceSync`）を `localWorkSince`（`direction.ts`）で `dataVersion` から出す＝設定だけなら案内しない。控えが無ければ今までどおり `localVersion`
- [x] 手動の強制アップロード：今までどおり（上げたら印を消す）／**強制ダウンロード：書き戻さない**（「ローカルのデータは置き換えられます」と確認した上での操作＝自動バックアップからの「すべて置き換え」と同じ。印も消える）／バックグラウンドのアップロード：今までどおり（相手に新しい版があれば何もしない）
- [x] `verify:db` T35：設定だけ → download／両方にカードの変更 → `dataChangedAt` で LWW／相手に新しい版が無ければ設定を upload／バックグラウンドは今までどおり／案内の材料（設定だけ＝作業なし・控えが無ければ今までどおり）。T33 の「今の判定では upload」は「控えが無いときは今までどおり」の確認に読み替えた

### Phase 3 で見つかった残り（逆向きのケース・2026-11-21）

問題3 は「設定だけ変えた端末が、相手の作業を上書きする」だったが、**逆向き**も同じ根から起きる：

1. iPad で 10:00 にカードを編集する（まだ上げていない）
2. iPhone で 10:05 に設定を1つ変えて上げる（iPhone は相手に新しい版が無いので upload）。版の時刻＝**設定を変えた 10:05**
3. iPad の同期：両方に変更あり・iPad はカードの変更あり → `dataChangedAt`（10:00）と相手の版の時刻（10:05）で LWW → **download＝iPad の 10:00 のカード編集が消える**（案内は出る・自動バックアップから戻せる）

066 より前から同じ（066 で悪化はしていない）。版の時刻が「設定を変えた時刻」を含んでいるのが原因。どう扱うかは未決（下の案）。

## Phase 4：確認

- [ ] 背景の 1〜3 の手順で、設定が残る・案内が出ない・相手の作業を上書きしない
- [ ] 設定とカードの両方を変えていたときは、今までどおり案内が出て、復元画面から戻せる
- [ ] 2台で同じ設定を変えたとき（未決 C の決めたとおり）
- [ ] 通知のスケジュールの追加・変更・削除（未決 D）
- [ ] 古いアプリの版を取り込んだとき（未決 E）
- [ ] 実機（iPhone と iPad）で確かめる
- [ ] CLAUDE.md の「設定の iCloud 同期（064）」「同期は『内容』を比べていない」の項に追記
