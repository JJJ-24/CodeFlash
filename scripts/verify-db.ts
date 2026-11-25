/// <reference types="node" />
/**
 * DB ロジックと判定ロジックの検証（テストフレームワーク未導入のための代替）。
 *
 * 対象: 044/045 デッキ土台の複数持ち（`docs/044` / `docs/045`）・
 *       046 1日の目標枚数（`docs/046`）・050 Phase 2 デッキ単位の読み上げ言語（`docs/050`）。
 *       **新しい機能を足したらここにセクションを追加する。**
 *
 * 実行: `npm run verify:db`
 *
 * RN コンポーネントは Node で描画できないため、ここで見るのは**データ層と分岐ロジック**：
 * 旧DBの正規化・エクスポート/インポートの往復・土台削除時の解決・互換ミラー・同期トリガー。
 * UI（トグル↔チップの切替、既定バッジ、プレビューの見え方）は実機で確認する。
 */
/* eslint-disable @typescript-eslint/no-require-imports */
import { asyncStorageData, createAsserts, fsFiles, installModuleStubs, makeDb } from './db-harness';

// ⚠️ アプリのモジュールを読む前にスタブを入れる（import は巻き上げられるので require で読むこと）
installModuleStubs({
  // インポート完了後の設定 hydrate は検証対象外（i18n・通知など重い依存を引き込むため no-op に）
  '@/store/settings': { hydrateSettings: async () => {} },
  '@/store/theme': { hydrateTheme: async () => {} },
  // 064：インポート後に設定の写しを DB へ書き直す処理は AsyncStorage・ストアを読むので no-op に
  // （DB の操作は T28 で lib/database/appSettings.ts を直接見る）
  '@/lib/settingsSync': { pushLocalSettingsToDb: async () => {} },
});

const { migrateDbIfNeeded } = require('@/lib/database/schema');
const { createDeck, updateDeck, updateDeckStageContent, getAllDecks, getDeckById } = require('@/lib/database/decks');
const { LEGACY_STAGE_ID, resolveDeckStageHtml, resolveDeckStageSql, legacyInitMirror, normalizeDeckStages, parseDeckStages } =
  require('@/lib/deckStages');
const { exportDatabase } = require('@/lib/export');
const { importDatabase } = require('@/lib/import');
const { inspectTsvExport, hasTsvExportLoss } = require('@/lib/tsv');
const { parseScriptLangs, scriptLangsForSide } = require('@/lib/speech');
const { getTodayReviewedCount } = require('@/lib/database/reviews');
const { shouldFireStudyGoal, isStudyGoalUnmet, computeGoalLookaheadDays, computeGoalDayStats, PENDING_NOTIFICATION_LIMIT } =
  require('@/lib/studyGoal');
const { getLifetimeStats } = require('@/lib/database/reviews');
const { searchCards, SEARCH_RESULT_LIMIT, SEARCH_DATE_RESULT_LIMIT } = require('@/lib/database/cards');
const { getActiveCardCount, getTopCardsByGrade, getGradeLogTotals, getUpcomingSchedule, dueLocalDate, getTodayDueCount, getPast7DaysReviewedCount } = require('@/lib/database/reviews');
const { getPast7DaysCreatedCount } = require('@/lib/database/cards');
const { sortCardsForStudy } = require('@/lib/cardSort');
const { localDateStr, isGradeRecordable } = require('@/lib/database/utils');
const { getAllSchedules, createSchedule, updateSchedule, MAX_SCHEDULES, deleteSchedule, toggleScheduleEnabled, countSchedules,
  stashSchedulesLocally, discardLocalSchedules, migrateLegacyScheduleOnce, importSchedules } = require('@/lib/database/notifications');
const { saveSettingsSyncToggle } = require('@/lib/settingsSyncToggles');
const { createCard, updateCardSortOrders, deleteCard } = require('@/lib/database/cards');
const { createTag, addTagToCard, updateTagSortOrders } = require('@/lib/database/tags');
const { updateDeckSortOrders } = require('@/lib/database/decks');
const { listDecksInBackup, mergeDecksFromBackup, inspectBackupReplace } = require('@/lib/sync/deckMerge');
const { upsertAppSetting, getAppSettings, seedAppSettingsSilently, maxPendingSeq, clearPendingUpTo, clearPendingForKeys, getPendingKeys } = require('@/lib/database/appSettings');
const { replaceLocalDataFromDownloadedDb, SYNC_TABLES } = require('@/lib/sync/replaceTables');
const { decideDirection, localWorkSince, uploadVersionTime, confirmedUploadedPending } = require('@/lib/sync/direction');
const { SYNC_TRACKED_TABLES, SETTINGS_SYNC_TABLES, DATA_SYNC_TABLES, PENDING_SCHEDULES_KEY } = require('@/lib/database/schema');
const { SETTINGS_SYNC_GROUPS, syncedKeys, groupOfKey, planApplyFromDb, planSeed } = require('@/lib/settingsSyncGroups');
const { SETTINGS_ASYNC_STORAGE_KEYS } = require('@/lib/settings-keys');
const { getTrashDeckState, restoreFromTrash, TrashTargetDeckMissingError, purgeExpiredTrash, deleteTrashPermanently, countTrash, listTrash,
  TRASH_RETENTION_DAYS } = require('@/lib/database/trash');
const { deleteCardsBulk, moveCardsToDeck } = require('@/lib/database/cards');
const { getCardGradeHistory } = require('@/lib/database/reviews');
const { deleteDecksBulk } = require('@/lib/database/decks');
const { deleteTag } = require('@/lib/database/tags');
const { getReferencedImageFilenames } = require('@/lib/image');

const { check, eq, report } = createAsserts();

const STAGES = [
  { id: 's1', name: 'フレックス', content: '<div class="row">A</div>' },
  { id: 's2', name: 'グリッド', content: '<div class="grid">B</div>' },
];

async function main() {
  // ===========================================================================
  console.log('\n[T1] 旧DB（htmlStages 列なし）で起動 → 既存デッキの土台が1件に正規化される');
  // ===========================================================================
  const db1 = makeDb();
  await migrateDbIfNeeded(db1);
  // 044 以前の DB を再現する（列を落として旧バージョンの状態に戻す）
  db1.raw.exec('ALTER TABLE decks DROP COLUMN htmlStages');
  const cols0 = await db1.getAllAsync('PRAGMA table_info(decks)');
  check('前提: htmlStages 列が無い状態', !cols0.some((c: { name: string }) => c.name === 'htmlStages'));
  await db1.runAsync(
    `INSERT INTO decks (id,name,description,language,cardCount,sortOrder,htmlInit,createdAt,updatedAt)
     VALUES ('d-old','旧デッキ','','ja',0,1,'<div id="box"></div>','2026-01-01','2026-01-01')`
  );
  // 新バージョンで起動＝マイグレーション再実行
  await migrateDbIfNeeded(db1);
  const cols1 = await db1.getAllAsync('PRAGMA table_info(decks)');
  check('マイグレーションで htmlStages 列が追加される', cols1.some((c: { name: string }) => c.name === 'htmlStages'));
  const [oldDeck] = await getAllDecks(db1);
  eq('toDeck が htmlInit から土台1件を合成', oldDeck.htmlStages, [
    { id: LEGACY_STAGE_ID, name: '', content: '<div id="box"></div>' },
  ]);
  check(
    '合成した土台の id は固定（LEGACY_STAGE_ID）＝再読込で揺れない',
    (await getDeckById(db1, 'd-old')).htmlStages[0].id === LEGACY_STAGE_ID
  );
  check('名前は空＝UI 側が「土台N」と表示する規則', oldDeck.htmlStages[0].name === '');
  await db1.runAsync(
    `INSERT INTO decks (id,name,description,language,cardCount,sortOrder,htmlInit,createdAt,updatedAt)
     VALUES ('d-none','土台なし','','ja',0,2,NULL,'2026-01-01','2026-01-01')`
  );
  eq('土台の無い旧デッキは空配列', (await getDeckById(db1, 'd-none')).htmlStages, []);
  eq('空白だけの htmlInit も空配列', normalizeDeckStages(null, '   '), []);
  eq('壊れた JSON は空配列に倒れる（デッキ読込を殺さない）', parseDeckStages('{壊れ'), []);
  eq('形の違う要素は捨てる', parseDeckStages('[{"id":"a"},{"id":"b","name":"n","content":"h"}]'), [
    { id: 'b', name: 'n', content: 'h' },
  ]);

  // ===========================================================================
  console.log('\n[T2] 保存経路：htmlStages が正・htmlInit は先頭土台のミラー');
  // ===========================================================================
  const db2 = makeDb();
  await migrateDbIfNeeded(db2);
  const created = await createDeck(db2, { name: 'HTML入門', description: '', language: 'ja', htmlStages: STAGES });
  eq('createDeck の戻り値の htmlStages', created.htmlStages, STAGES);
  eq('createDeck が htmlInit に先頭土台をミラー書き', created.htmlInit, STAGES[0].content);
  const rowA = await db2.getFirstAsync('SELECT htmlInit, htmlStages FROM decks WHERE id = ?', [created.id]);
  eq('DB の htmlInit も先頭土台', rowA.htmlInit, STAGES[0].content);
  eq('DB の htmlStages は JSON', JSON.parse(rowA.htmlStages), STAGES);

  // 並びを入れ替えたら（＝先頭が変わったら）ミラーも追従する
  await updateDeck(db2, created.id, { name: 'HTML入門', description: '', language: 'ja', htmlStages: [STAGES[1], STAGES[0]] });
  const rowB = await db2.getFirstAsync('SELECT htmlInit FROM decks WHERE id = ?', [created.id]);
  eq('先頭が変わればミラーも追従', rowB.htmlInit, STAGES[1].content);
  await updateDeck(db2, created.id, { name: 'HTML入門', description: '', language: 'ja', htmlStages: STAGES });

  // htmlStages を渡さない更新（他画面からのデッキ更新）で土台が消えないこと
  await updateDeck(db2, created.id, { name: '改名', description: 'x', language: 'ja' });
  eq('htmlStages を渡さない更新では土台が残る', (await getDeckById(db2, created.id)).htmlStages, STAGES);

  // 旧バージョンのアプリによる UPDATE（htmlStages 列を知らない）を模す
  await db2.runAsync('UPDATE decks SET name = ?, htmlInit = ? WHERE id = ?', ['旧アプリ更新', '<div id="box"></div>', created.id]);
  eq('旧バージョンが更新しても htmlStages 列は残る（＝新バージョンで復帰）', (await getDeckById(db2, created.id)).htmlStages, STAGES);
  eq('legacyInitMirror: 空土台なら NULL', legacyInitMirror([{ id: 'x', name: '', content: '  ' }]), null);
  eq('legacyInitMirror: 空配列なら NULL', legacyInitMirror([]), null);

  // ===========================================================================
  console.log('\n[T3] JSON エクスポート → replace インポートで htmlStages / deckStageId が復元される');
  // ===========================================================================
  const db3 = makeDb();
  await migrateDbIfNeeded(db3);
  const deck3 = await createDeck(db3, { name: 'デッキ', description: '', language: 'ja', htmlStages: STAGES });
  const backBlocks = [
    { id: 'b1', type: 'code', language: 'javascript', content: 'a', executable: true, deckStageId: 's2' },
    { id: 'b2', type: 'code', language: 'html', content: 'b', executable: true, noDeckHtmlInit: true },
    { id: 'b3', type: 'code', language: 'javascript', content: 'c', executable: true }, // 未指定＝先頭
  ];
  await db3.runAsync(
    `INSERT INTO cards (id,deckId,sortOrder,archived,createdAt,updatedAt) VALUES ('c1',?,0,0,'2026-01-01','2026-01-01')`,
    [deck3.id]
  );
  await db3.runAsync(`INSERT INTO card_contents (cardId,frontContent,backContent,memoContent) VALUES ('c1','[]',?,'[]')`, [
    JSON.stringify(backBlocks),
  ]);

  await exportDatabase(db3, false);
  const exportedUri = Object.keys(fsFiles).find((k) => k.endsWith('.json'))!;
  const exported = JSON.parse(fsFiles[exportedUri]);
  check('エクスポートの decks に htmlStages が入る（SELECT * 経由）', typeof exported.decks[0].htmlStages === 'string');
  eq('エクスポートの htmlStages 中身', JSON.parse(exported.decks[0].htmlStages), STAGES);
  check('エクスポートの card_contents に deckStageId が残る', exported.cards[0].backContent.includes('"deckStageId":"s2"'));

  const db3b = makeDb();
  await migrateDbIfNeeded(db3b);
  await importDatabase(db3b, exportedUri, 'replace');
  const imported = await getDeckById(db3b, deck3.id);
  eq('replace インポートで htmlStages が復元', imported.htmlStages, STAGES);
  eq('replace インポートで htmlInit ミラーも復元', imported.htmlInit, STAGES[0].content);
  const importedContent = await db3b.getFirstAsync('SELECT backContent FROM card_contents WHERE cardId = ?', ['c1']);
  const importedBlocks = JSON.parse(importedContent.backContent);
  eq('deckStageId が復元', importedBlocks.map((b: { deckStageId?: string }) => b.deckStageId), ['s2', undefined, undefined]);
  eq('復元した参照が土台を解決できる', resolveDeckStageHtml(imported.htmlStages, importedBlocks[0]), STAGES[1].content);

  const db3c = makeDb();
  await migrateDbIfNeeded(db3c);
  await importDatabase(db3c, exportedUri, 'merge');
  eq('merge インポートでも htmlStages が復元', (await getDeckById(db3c, deck3.id)).htmlStages, STAGES);

  // ===========================================================================
  console.log('\n[T4] 旧バージョンのエクスポートファイル（htmlStages キーなし）を新バージョンで読める');
  // ===========================================================================
  const legacyExport = JSON.parse(fsFiles[exportedUri]);
  for (const d of legacyExport.decks) {
    delete d.htmlStages;
    delete d.htmlImages;
  }
  legacyExport.decks[0].htmlInit = '<div id="legacy"></div>';
  delete legacyExport.grade_logs; // さらに古いエクスポート（grade_logs 以前）も同時に確認
  const legacyUri = '/cache/legacy_export.json';
  fsFiles[legacyUri] = JSON.stringify(legacyExport);
  const db4 = makeDb();
  await migrateDbIfNeeded(db4);
  await importDatabase(db4, legacyUri, 'replace');
  const legacyImported = await getDeckById(db4, deck3.id);
  eq('旧エクスポートは htmlInit から土台1件に合成される', legacyImported.htmlStages, [
    { id: LEGACY_STAGE_ID, name: '', content: '<div id="legacy"></div>' },
  ]);
  eq('旧デッキ＋未指定ブロック → 合成された土台が積まれる', resolveDeckStageHtml(legacyImported.htmlStages, {}), '<div id="legacy"></div>');
  eq('旧デッキ＋死んだ deckStageId → 土台なし', resolveDeckStageHtml(legacyImported.htmlStages, { deckStageId: 's2' }), '');

  // ===========================================================================
  console.log('\n[T5] 土台を削除 → 参照カードが「土台なし」に落ちる（先頭にフォールバックしない）');
  // ===========================================================================
  const db5 = makeDb();
  await migrateDbIfNeeded(db5);
  const deck5 = await createDeck(db5, { name: 'D', description: '', language: 'ja', htmlStages: STAGES });
  const blockRefS2 = { deckStageId: 's2' };
  eq('削除前: s2 を指すブロックは s2 の土台', resolveDeckStageHtml((await getDeckById(db5, deck5.id)).htmlStages, blockRefS2), STAGES[1].content);
  await updateDeck(db5, deck5.id, { name: 'D', description: '', language: 'ja', htmlStages: [STAGES[0]] });
  const after5 = await getDeckById(db5, deck5.id);
  eq('削除後: 参照は解決できず土台なし（先頭に落ちない）', resolveDeckStageHtml(after5.htmlStages, blockRefS2), '');
  eq('未指定のブロックは残った先頭土台を使う', resolveDeckStageHtml(after5.htmlStages, {}), STAGES[0].content);
  eq('先頭土台を削除すると既定が次にずれる', resolveDeckStageHtml([STAGES[1]], {}), STAGES[1].content);

  // resolveDeckStageHtml の残りの分岐
  eq('noDeckHtmlInit が最優先（deckStageId があっても積まない）', resolveDeckStageHtml(STAGES, { noDeckHtmlInit: true, deckStageId: 's2' }), '');
  eq('土台0件＋未指定 → 空', resolveDeckStageHtml([], {}), '');
  eq('stages が undefined → 空', resolveDeckStageHtml(undefined, {}), '');

  // ===========================================================================
  console.log('\n[T6] TSV エクスポートの損失内訳（htmlStages 件数）');
  // ===========================================================================
  const loss = await inspectTsvExport(db3, await getDeckById(db3, deck3.id));
  eq('TSV 損失: 土台の件数を数える', loss.deckHtmlStages, 2);
  check('TSV 損失あり判定', hasTsvExportLoss(loss));
  const lossNone = await inspectTsvExport(db1, await getDeckById(db1, 'd-none'));
  eq('土台なしデッキは 0 件', lossNone.deckHtmlStages, 0);
  eq('SQL 初期化の件数も数える', loss.deckSqlStages, 0);
  check('土台なしデッキは警告を出さない', !hasTsvExportLoss(lossNone));
  const lossLegacy = await inspectTsvExport(db1, await getDeckById(db1, 'd-old'));
  eq('旧 htmlInit のデッキも1件として数える（合成後）', lossLegacy.deckHtmlStages, 1);

  // ===========================================================================
  console.log('\n[T7] iCloud 同期：土台だけの変更でも localVersion が進む（列指定なしトリガー）');
  // ===========================================================================
  const db7 = makeDb();
  await migrateDbIfNeeded(db7);
  const deck7 = await createDeck(db7, { name: 'D', description: '', language: 'ja', htmlStages: [STAGES[0]] });
  const v0 = await db7.getFirstAsync('SELECT localVersion FROM sync_state WHERE id = 1');
  await updateDeck(db7, deck7.id, { name: 'D', description: '', language: 'ja', htmlStages: STAGES });
  const v1 = await db7.getFirstAsync('SELECT localVersion FROM sync_state WHERE id = 1');
  check('土台の追加で localVersion が進む', v1.localVersion > v0.localVersion, { before: v0.localVersion, after: v1.localVersion });

  // ===========================================================================
  console.log('\n[T8] 045・SQL 初期化：旧DB（sqlStages 列なし）→ sqlInit から1件に正規化される');
  // ===========================================================================
  const db8 = makeDb();
  await migrateDbIfNeeded(db8);
  db8.raw.exec('ALTER TABLE decks DROP COLUMN sqlStages');
  await db8.runAsync(
    `INSERT INTO decks (id,name,description,language,cardCount,sortOrder,sqlInit,createdAt,updatedAt)
     VALUES ('d-sql','旧SQLデッキ','','ja',0,1,'CREATE TABLE users(id);','2026-01-01','2026-01-01')`
  );
  await migrateDbIfNeeded(db8);
  const sqlLegacyDeck = await getDeckById(db8, 'd-sql');
  eq('toDeck が sqlInit から SQL 土台1件を合成', sqlLegacyDeck.sqlStages, [
    { id: LEGACY_STAGE_ID, name: '', content: 'CREATE TABLE users(id);' },
  ]);
  eq('HTML 側は空のまま（互いに独立）', sqlLegacyDeck.htmlStages, []);

  // ===========================================================================
  console.log('\n[T9] 045・SQL 初期化：保存経路と互換ミラー');
  // ===========================================================================
  const SQL_STAGES = [
    { id: 'q1', name: 'users テーブル', content: 'CREATE TABLE users(id INTEGER, name TEXT);' },
    { id: 'q2', name: 'orders テーブル', content: 'CREATE TABLE orders(id INTEGER, userId INTEGER);' },
  ];
  const db9 = makeDb();
  await migrateDbIfNeeded(db9);
  const deck9 = await createDeck(db9, { name: 'SQL入門', description: '', language: 'ja', sqlStages: SQL_STAGES, htmlStages: STAGES });
  eq('createDeck の戻り値の sqlStages', deck9.sqlStages, SQL_STAGES);
  eq('createDeck が sqlInit に先頭土台をミラー書き', deck9.sqlInit, SQL_STAGES[0].content);
  eq('HTML と SQL が同じデッキで共存する', deck9.htmlStages, STAGES);

  await updateDeck(db9, deck9.id, { name: 'SQL入門', description: '', language: 'ja', sqlStages: [SQL_STAGES[1]] });
  const after9 = await getDeckById(db9, deck9.id);
  eq('sqlStages 更新でミラーも追従', after9.sqlInit, SQL_STAGES[1].content);
  eq('sqlStages を渡しても htmlStages は消えない', after9.htmlStages, STAGES);
  await updateDeck(db9, deck9.id, { name: 'SQL入門', description: '', language: 'ja' });
  const untouched9 = await getDeckById(db9, deck9.id);
  eq('どちらも渡さない更新で両方残る', untouched9.sqlStages, [SQL_STAGES[1]]);
  // 土台を渡さない更新で**互換ミラーだけ NULL になる**と、新バージョンでは気づけないまま
  // 旧バージョン／旧エクスポートから土台が消える。旧列も「渡されたときだけ」書く実装になっていること。
  eq('土台を渡さない更新でも sqlInit ミラーが残る', untouched9.sqlInit, SQL_STAGES[1].content);
  eq('土台を渡さない更新でも htmlInit ミラーが残る', untouched9.htmlInit, STAGES[0].content);

  // ===========================================================================
  console.log('\n[T10] 045・SQL 初期化：解決規則（HTML と同一）');
  // ===========================================================================
  eq('未指定 → 先頭', resolveDeckStageSql(SQL_STAGES, {}), SQL_STAGES[0].content);
  eq('id 指定 → その土台', resolveDeckStageSql(SQL_STAGES, { deckSqlStageId: 'q2' }), SQL_STAGES[1].content);
  eq('削除済み id → 積まない（先頭に落ちない）', resolveDeckStageSql(SQL_STAGES, { deckSqlStageId: 'gone' }), '');
  eq('noDeckSqlInit が最優先', resolveDeckStageSql(SQL_STAGES, { noDeckSqlInit: true, deckSqlStageId: 'q2' }), '');
  eq('0件 → 空', resolveDeckStageSql([], {}), '');
  // HTML 側のフラグは SQL の解決に影響しない（フィールドが独立していること）
  eq('noDeckHtmlInit は SQL に影響しない', resolveDeckStageSql(SQL_STAGES, { noDeckHtmlInit: true } as never), SQL_STAGES[0].content);
  eq('noDeckSqlInit は HTML に影響しない', resolveDeckStageHtml(STAGES, { noDeckSqlInit: true } as never), STAGES[0].content);

  // ===========================================================================
  console.log('\n[T11] 045・SQL 初期化：エクスポート → インポート往復');
  // ===========================================================================
  await db9.runAsync(
    `INSERT INTO cards (id,deckId,sortOrder,archived,createdAt,updatedAt) VALUES ('c9',?,0,0,'2026-01-01','2026-01-01')`,
    [deck9.id]
  );
  await db9.runAsync(`INSERT INTO card_contents (cardId,frontContent,backContent,memoContent) VALUES ('c9','[]',?,'[]')`, [
    JSON.stringify([{ id: 'sb1', type: 'code', language: 'sql', content: 'SELECT 1', executable: true, deckSqlStageId: 'q2' }]),
  ]);
  for (const k of Object.keys(fsFiles)) if (k.endsWith('.json')) delete fsFiles[k];
  await exportDatabase(db9, false);
  const sqlExportUri = Object.keys(fsFiles).find((k) => k.endsWith('.json'))!;
  const db11 = makeDb();
  await migrateDbIfNeeded(db11);
  await importDatabase(db11, sqlExportUri, 'replace');
  eq('replace インポートで sqlStages が復元', (await getDeckById(db11, deck9.id)).sqlStages, [SQL_STAGES[1]]);
  const sqlContent = await db11.getFirstAsync('SELECT backContent FROM card_contents WHERE cardId = ?', ['c9']);
  eq('deckSqlStageId が復元', JSON.parse(sqlContent.backContent)[0].deckSqlStageId, 'q2');

  // 045 以前のエクスポート（sqlStages キーなし）
  const oldSqlExport = JSON.parse(fsFiles[sqlExportUri]);
  for (const d of oldSqlExport.decks) delete d.sqlStages;
  fsFiles['/cache/old_sql.json'] = JSON.stringify(oldSqlExport);
  const db11b = makeDb();
  await migrateDbIfNeeded(db11b);
  await importDatabase(db11b, '/cache/old_sql.json', 'replace');
  eq('045 以前のエクスポートは sqlInit から1件に合成', (await getDeckById(db11b, deck9.id)).sqlStages, [
    { id: LEGACY_STAGE_ID, name: '', content: SQL_STAGES[1].content },
  ]);

  // ===========================================================================
  console.log('\n[T12] 044 初期実装の旧キー `html` を読める（045 の content へのリネーム互換）');
  // ===========================================================================
  eq('旧キー html を content として読む', parseDeckStages('[{"id":"a","name":"旧","html":"<b>x</b>"}]'), [
    { id: 'a', name: '旧', content: '<b>x</b>' },
  ]);
  eq('content と html が両方あれば content 優先', parseDeckStages('[{"id":"a","name":"n","content":"new","html":"old"}]'), [
    { id: 'a', name: 'n', content: 'new' },
  ]);
  const db12 = makeDb();
  await migrateDbIfNeeded(db12);
  await db12.runAsync(
    `INSERT INTO decks (id,name,description,language,cardCount,sortOrder,htmlStages,createdAt,updatedAt)
     VALUES ('d-oldkey','旧キー','','ja',0,1,?,'2026-01-01','2026-01-01')`,
    [JSON.stringify([{ id: 'x1', name: '土台A', html: '<div>A</div>' }])]
  );
  const oldKeyDeck = await getDeckById(db12, 'd-oldkey');
  eq('旧キーで保存済みのデッキがそのまま読める', oldKeyDeck.htmlStages, [{ id: 'x1', name: '土台A', content: '<div>A</div>' }]);
  await updateDeck(db12, 'd-oldkey', { name: '旧キー', description: '', language: 'ja', htmlStages: oldKeyDeck.htmlStages });
  const rewritten = await db12.getFirstAsync('SELECT htmlStages FROM decks WHERE id = ?', ['d-oldkey']);
  check('保存し直すと新キー content で書き戻される', rewritten.htmlStages.includes('"content"') && !rewritten.htmlStages.includes('"html"'));

  // ===========================================================================
  console.log('\n[T13] 046・1日の目標枚数：達成判定（またぎ判定）');
  // ===========================================================================
  // 引数は (今日の枚数, 目標, 開始時点で達成済みか, 既に出したか)
  check('未達成 → 出さない', !shouldFireStudyGoal(19, 20, false, false));
  check('ちょうど到達 → 出す', shouldFireStudyGoal(20, 20, false, false));
  check('超過 → 出す', shouldFireStudyGoal(25, 20, false, false));
  check('**開始時点で達成済み → 出さない**（1日単位ゆえの誤発火防止）', !shouldFireStudyGoal(30, 20, true, false));
  check('**基準が未確定（null）→ 出さない**（誤発火より不発）', !shouldFireStudyGoal(30, 20, null, false));
  check('このセッションで既に出した → 出さない', !shouldFireStudyGoal(30, 20, false, true));
  check('目標1枚：1枚学習で出す', shouldFireStudyGoal(1, 1, false, false));
  check('取得失敗（-1）→ 出さない', !shouldFireStudyGoal(-1, 20, false, false));
  check('未達成判定（リマインダー用）', isStudyGoalUnmet(9, 10) && !isStudyGoalUnmet(10, 10));

  // ===========================================================================
  console.log('\n[T14] 046・枚数の数え方：同じカードを複数回評価しても1枚');
  // ===========================================================================
  const db14 = makeDb();
  await migrateDbIfNeeded(db14);
  const deck14 = await createDeck(db14, { name: 'D', description: '', language: 'ja' });
  const now14 = new Date().toISOString();
  for (const cid of ['k1', 'k2']) {
    await db14.runAsync(
      `INSERT INTO cards (id,deckId,sortOrder,archived,createdAt,updatedAt) VALUES (?,?,0,0,?,?)`,
      [cid, deck14.id, now14, now14]
    );
  }
  // reviews は cardId が主キー＝同じカードを何度評価しても行は1つ（＝実カード枚数になる）
  for (const cid of ['k1', 'k2']) {
    await db14.runAsync(
      `INSERT INTO reviews (cardId,easeFactor,interval,repetitions,nextReviewDate,lastReviewDate)
       VALUES (?,2.5,0,1,?,?)`,
      [cid, now14, now14]
    );
  }
  eq('2枚学習 → 2', await getTodayReviewedCount(db14), 2);
  // 「再考」で同じカードを再評価（lastReviewDate だけ更新）しても増えない
  await db14.runAsync('UPDATE reviews SET repetitions = 2, lastReviewDate = ? WHERE cardId = ?', [now14, 'k1']);
  eq('同じカードを再評価しても増えない', await getTodayReviewedCount(db14), 2);
  // アーカイブしたカードは数えない（activeCardCond）
  await db14.runAsync('UPDATE cards SET archived = 1 WHERE id = ?', ['k2']);
  eq('アーカイブしたカードは数えない', await getTodayReviewedCount(db14), 1);

  // ===========================================================================
  console.log('\n[T15] 046 Phase 2・通知スケジュールの onlyIfGoalUnmet 列');
  // ===========================================================================
  const db15 = makeDb();
  await migrateDbIfNeeded(db15);
  // 045 以前の DB を再現（列なし）→ 再マイグレーションで既定 0 が入る
  db15.raw.exec('ALTER TABLE notification_schedules DROP COLUMN onlyIfGoalUnmet');
  await db15.runAsync(
    `INSERT INTO notification_schedules (id,hour,minute,weekdays,label,enabled) VALUES ('s-old',8,0,'[]','朝',1)`
  );
  await migrateDbIfNeeded(db15);
  const cols15 = await db15.getAllAsync('PRAGMA table_info(notification_schedules)');
  check('マイグレーションで onlyIfGoalUnmet 列が追加される',
    cols15.some((c: { name: string }) => c.name === 'onlyIfGoalUnmet'));
  const [oldSched] = await getAllSchedules(db15);
  check('既存スケジュールは false（＝従来どおり無条件で通知）', oldSched.onlyIfGoalUnmet === false);
  check('SQLite の 0/1 が boolean に正規化される', typeof oldSched.onlyIfGoalUnmet === 'boolean');

  const created15 = await createSchedule(db15, {
    hour: 20, minute: 0, weekdays: [1, 2, 3, 4, 5], label: '夜', enabled: true, onlyIfGoalUnmet: true,
  });
  const all15 = await getAllSchedules(db15);
  const night = all15.find((x: { id: string }) => x.id === created15.id);
  check('作成時に onlyIfGoalUnmet が保存される', night.onlyIfGoalUnmet === true);
  eq('曜日指定も保持される', night.weekdays, [1, 2, 3, 4, 5]);
  await updateSchedule(db15, { ...night, onlyIfGoalUnmet: false });
  const afterUpd = (await getAllSchedules(db15)).find((x: { id: string }) => x.id === created15.id);
  check('更新で false に戻せる', afterUpd.onlyIfGoalUnmet === false);

  // ===========================================================================
  console.log('\n[T16] 046 Phase 2・学習できるカードの有無（催促を抑止する客観条件）');
  // ===========================================================================
  const db16 = makeDb();
  await migrateDbIfNeeded(db16);
  eq('カードが無いアプリ → 0（未達成リマインダーを予約しない）', await getActiveCardCount(db16), 0);
  const deck16 = await createDeck(db16, { name: 'D', description: '', language: 'ja' });
  const now16 = new Date().toISOString();
  await db16.runAsync(
    `INSERT INTO cards (id,deckId,sortOrder,archived,createdAt,updatedAt) VALUES ('m1',?,0,0,?,?)`,
    [deck16.id, now16, now16]
  );
  eq('カードが1枚 → 1', await getActiveCardCount(db16), 1);
  await db16.runAsync('UPDATE cards SET archived = 1 WHERE id = ?', ['m1']);
  eq('アーカイブしたら 0（打つ手がない状態）', await getActiveCardCount(db16), 0);
  // デッキごとアーカイブしても 0（activeCardCond はデッキ側も見る）
  await db16.runAsync('UPDATE cards SET archived = 0 WHERE id = ?', ['m1']);
  await db16.runAsync('UPDATE decks SET archived = 1 WHERE id = ?', [deck16.id]);
  eq('デッキごとアーカイブでも 0', await getActiveCardCount(db16), 0);

  // ===========================================================================
  console.log('\n[T17] 046 Phase 2・予約本数が iOS の上限（64件）を超えない');
  // ===========================================================================
  // 未達成リマインダーは繰り返し予約が使えず日付指定で数日分を個別に予約するため、
  // 曜日指定つきの通常スケジュールと合わせると理屈の上では上限に届きうる。
  // **超えると古い予約から黙って捨てられ「一部の通知だけ来ない」という壊れ方をする**ので、
  // 最悪ケース（全スケジュールが全曜日指定）を総当たりで検算しておく。
  // ⚠️ MAX_SCHEDULES を増やすとここが落ちる＝そのときに先読み日数か枠の設計を見直すこと。
  const WEEKDAYS = 7;      // 曜日指定つき通常スケジュールが使う予約数（最悪ケース）
  const RESERVED = 1;      // 休憩終了通知（039）などの臨時予約
  let worst = 0;
  let worstShape = '';
  for (let plainCount = 0; plainCount <= MAX_SCHEDULES; plainCount++) {
    const conditionalCount = MAX_SCHEDULES - plainCount;
    const plainRegistrations = plainCount * WEEKDAYS;
    const lookahead = computeGoalLookaheadDays(plainRegistrations, conditionalCount);
    const total = plainRegistrations + conditionalCount * lookahead + RESERVED;
    if (total > worst) { worst = total; worstShape = `通常${plainCount}件+条件つき${conditionalCount}件(先読み${lookahead}日)`; }
  }
  check(
    `最悪ケースでも上限内（最大 ${worst} 件 / 上限 ${PENDING_NOTIFICATION_LIMIT} 件・${worstShape}）`,
    worst <= PENDING_NOTIFICATION_LIMIT,
    { worst, limit: PENDING_NOTIFICATION_LIMIT }
  );
  // 先読み日数の分岐そのもの
  eq('枠に余裕があれば最大7日', computeGoalLookaheadDays(0, 1), 7);
  eq('条件つきが多ければ配分が減る', computeGoalLookaheadDays(0, 30), 2);
  eq('枠を使い切っていても最低1日は予約する', computeGoalLookaheadDays(1000, 5), 1);
  eq('条件つきが無ければ0日（予約しない）', computeGoalLookaheadDays(0, 0), 0);

  // ===========================================================================
  console.log('\n[T18] 050 Phase 2・デッキ単位の読み上げ言語（speechLangs 列）');
  // ===========================================================================
  const db18 = makeDb();
  await migrateDbIfNeeded(db18);
  // 050 以前の DB を再現（列を落として旧バージョンの状態に戻す）
  db18.raw.exec('ALTER TABLE decks DROP COLUMN speechLangs');
  await db18.runAsync(
    `INSERT INTO decks (id,name,description,language,cardCount,sortOrder,createdAt,updatedAt)
     VALUES ('d-spk','旧デッキ','','ja',0,1,'2026-01-01','2026-01-01')`
  );
  await migrateDbIfNeeded(db18);
  const cols18 = await db18.getAllAsync('PRAGMA table_info(decks)');
  check('マイグレーションで speechLangs 列が追加される', cols18.some((c: { name: string }) => c.name === 'speechLangs'));
  eq('既存デッキは未設定（{}）', (await getDeckById(db18, 'd-spk')).speechLangs, {});

  const deck18 = await createDeck(db18, {
    name: '中国語', description: '', language: 'ja', speechLangs: { han: 'zh-CN' },
  });
  eq('createDeck の戻り値に上書きが入る', deck18.speechLangs, { han: 'zh-CN' });
  eq('読み直しても同じ', (await getDeckById(db18, deck18.id)).speechLangs, { han: 'zh-CN' });

  // ⚠️ 044 の教訓：渡さない更新で黙って消えてはいけない
  await updateDeck(db18, deck18.id, { name: '中国語', description: '', language: 'ja' });
  eq('speechLangs を渡さない更新では消えない', (await getDeckById(db18, deck18.id)).speechLangs, { han: 'zh-CN' });
  await updateDeck(db18, deck18.id, { name: '中国語', description: '', language: 'ja', speechLangs: {} });
  eq('空を渡せば解除できる（NULL に戻る）', (await getDeckById(db18, deck18.id)).speechLangs, {});

  // 壊れた値・知らないキーは捨てる（iCloud / JSON インポート経由の防御）
  await db18.runAsync('UPDATE decks SET speechLangs = ? WHERE id = ?', ['{"han":"zh-CN","zzz":"xx","latin":""}', deck18.id]);
  eq('知らないキーと空の値は捨てる', (await getDeckById(db18, deck18.id)).speechLangs, { han: 'zh-CN' });
  await db18.runAsync('UPDATE decks SET speechLangs = ? WHERE id = ?', ['{壊れた', deck18.id]);
  eq('壊れた JSON は未設定に倒す', (await getDeckById(db18, deck18.id)).speechLangs, {});
  eq('配列も未設定に倒す', parseScriptLangs('["latin"]'), {});

  // ⚠️ 解決規則（`mergeScriptLangs`）とキー比較（`scriptLangsEqual`）は純関数なので
  // `npm run verify:speech` が見る（lib/speech.ts の持ち場）。ここは DB 経路だけを見る。

  // TSV は往復しないので件数を警告に出す
  await updateDeck(db18, deck18.id, { name: '中国語', description: '', language: 'ja', speechLangs: { han: 'zh-CN' } });
  const loss18 = await inspectTsvExport(db18, await getDeckById(db18, deck18.id));
  eq('TSV 損失: 上書きの件数を数える', loss18.deckSpeech, 1);
  check('上書きだけでも警告を出す', hasTsvExportLoss(loss18));

  // JSON エクスポート → インポート往復
  for (const k of Object.keys(fsFiles)) if (k.endsWith('.json')) delete fsFiles[k];
  await exportDatabase(db18, false);
  const spkUri = Object.keys(fsFiles).find((k) => k.endsWith('.json'))!;
  const db18b = makeDb();
  await migrateDbIfNeeded(db18b);
  await importDatabase(db18b, spkUri, 'replace');
  eq('replace インポートで speechLangs が復元', (await getDeckById(db18b, deck18.id)).speechLangs, { han: 'zh-CN' });
  // 050 以前のエクスポート（speechLangs キーなし）
  const oldSpkExport = JSON.parse(fsFiles[spkUri]);
  for (const d of oldSpkExport.decks) delete d.speechLangs;
  fsFiles['/cache/old_speech.json'] = JSON.stringify(oldSpkExport);
  const db18c = makeDb();
  await migrateDbIfNeeded(db18c);
  await importDatabase(db18c, '/cache/old_speech.json', 'replace');
  eq('050 以前のエクスポートは未設定として読める', (await getDeckById(db18c, deck18.id)).speechLangs, {});

  // ===========================================================================
  console.log('\n[T18b] 051・裏面用の読み上げ言語（speechLangsBack 列／空なら表面と同じ）');
  // ===========================================================================
  const db18d = makeDb();
  await migrateDbIfNeeded(db18d);
  // 051 以前の DB を再現（列を落として旧バージョンの状態に戻す）
  db18d.raw.exec('ALTER TABLE decks DROP COLUMN speechLangsBack');
  await db18d.runAsync(
    `INSERT INTO decks (id,name,description,language,cardCount,sortOrder,speechLangs,createdAt,updatedAt)
     VALUES ('d-old-side','旧デッキ','','ja',0,1,'{"latin":"en-US"}','2026-01-01','2026-01-01')`
  );
  await migrateDbIfNeeded(db18d);
  const cols18d = await db18d.getAllAsync('PRAGMA table_info(decks)');
  check('マイグレーションで speechLangsBack 列が追加される',
    cols18d.some((c: { name: string }) => c.name === 'speechLangsBack'));
  const oldSide = await getDeckById(db18d, 'd-old-side');
  eq('既存デッキの裏面は未設定（{}）', oldSide.speechLangsBack, {});
  eq('既存デッキの表面は無傷', oldSide.speechLangs, { latin: 'en-US' });

  // 解決：裏面が空なら表面を使う（＝051 以前のデッキの挙動は完全に不変）
  eq('表面はいつも表面の設定', scriptLangsForSide(oldSide.speechLangs, oldSide.speechLangsBack, false), { latin: 'en-US' });
  eq('裏面が未設定なら表面に落ちる', scriptLangsForSide(oldSide.speechLangs, oldSide.speechLangsBack, true), { latin: 'en-US' });

  const deck18d = await createDeck(db18d, {
    name: '英⇄西', description: '', language: 'ja',
    speechLangs: { latin: 'en-US' }, speechLangsBack: { latin: 'es-ES' },
  });
  eq('createDeck の戻り値に裏面が入る', deck18d.speechLangsBack, { latin: 'es-ES' });
  const reread18d = await getDeckById(db18d, deck18d.id);
  eq('読み直しても同じ', reread18d.speechLangsBack, { latin: 'es-ES' });
  eq('裏面を指定すると裏面が使われる', scriptLangsForSide(reread18d.speechLangs, reread18d.speechLangsBack, true), { latin: 'es-ES' });
  eq('表面は裏面に影響されない', scriptLangsForSide(reread18d.speechLangs, reread18d.speechLangsBack, false), { latin: 'en-US' });

  // ⚠️ 044 の教訓：渡さない更新で黙って消えてはいけない
  await updateDeck(db18d, deck18d.id, { name: '英⇄西', description: '', language: 'ja' });
  eq('speechLangsBack を渡さない更新では消えない', (await getDeckById(db18d, deck18d.id)).speechLangsBack, { latin: 'es-ES' });
  await updateDeck(db18d, deck18d.id, { name: '英⇄西', description: '', language: 'ja', speechLangsBack: {} });
  eq('空を渡せば解除できる（表面と同じに戻る）', (await getDeckById(db18d, deck18d.id)).speechLangsBack, {});
  eq('解除後は裏面も表面の設定を使う',
    scriptLangsForSide((await getDeckById(db18d, deck18d.id)).speechLangs, (await getDeckById(db18d, deck18d.id)).speechLangsBack, true),
    { latin: 'en-US' });

  // TSV は往復しないので表裏の合計を警告に出す
  await updateDeck(db18d, deck18d.id, { name: '英⇄西', description: '', language: 'ja', speechLangsBack: { latin: 'es-ES' } });
  const loss18d = await inspectTsvExport(db18d, await getDeckById(db18d, deck18d.id));
  eq('TSV 損失: 表裏の合計を数える', loss18d.deckSpeech, 2);

  // JSON エクスポート → インポート往復
  for (const k of Object.keys(fsFiles)) if (k.endsWith('.json')) delete fsFiles[k];
  await exportDatabase(db18d, false);
  const sideUri = Object.keys(fsFiles).find((k) => k.endsWith('.json'))!;
  const db18e = makeDb();
  await migrateDbIfNeeded(db18e);
  await importDatabase(db18e, sideUri, 'replace');
  eq('replace インポートで裏面が復元', (await getDeckById(db18e, deck18d.id)).speechLangsBack, { latin: 'es-ES' });
  // 051 以前のエクスポート（speechLangsBack キーなし）
  const oldSideExport = JSON.parse(fsFiles[sideUri]);
  for (const d of oldSideExport.decks) delete d.speechLangsBack;
  fsFiles['/cache/old_side.json'] = JSON.stringify(oldSideExport);
  const db18f = makeDb();
  await migrateDbIfNeeded(db18f);
  await importDatabase(db18f, '/cache/old_side.json', 'replace');
  const imported18f = await getDeckById(db18f, deck18d.id);
  eq('051 以前のエクスポートは裏面未設定として読める', imported18f.speechLangsBack, {});
  eq('そのとき裏面は表面に落ちる', scriptLangsForSide(imported18f.speechLangs, imported18f.speechLangsBack, true), { latin: 'en-US' });

  // ===========================================================================
  console.log('\n[T18c] 052 Phase 1・デッキごとの読み上げ OFF（speechDisabled 列／既定 0＝読む）');
  // ===========================================================================
  const db18g = makeDb();
  await migrateDbIfNeeded(db18g);
  // 052 以前の DB を再現（列を落として旧バージョンの状態に戻す）
  db18g.raw.exec('ALTER TABLE decks DROP COLUMN speechDisabled');
  await db18g.runAsync(
    `INSERT INTO decks (id,name,description,language,cardCount,sortOrder,createdAt,updatedAt)
     VALUES ('d-old-spk','旧デッキ','','ja',0,1,'2026-01-01','2026-01-01')`
  );
  await migrateDbIfNeeded(db18g);
  const cols18g = await db18g.getAllAsync('PRAGMA table_info(decks)');
  check('マイグレーションで speechDisabled 列が追加される',
    cols18g.some((c: { name: string }) => c.name === 'speechDisabled'));
  const oldSpk = await getDeckById(db18g, 'd-old-spk');
  eq('既存デッキは読み上げ ON（0 → false に正規化）', oldSpk.speechDisabled, false);

  const deck18g = await createDeck(db18g, { name: 'プログラミング', description: '', language: 'ja', speechDisabled: true });
  eq('createDeck の戻り値に入る', deck18g.speechDisabled, true);
  eq('読み直しても true（1 → boolean）', (await getDeckById(db18g, deck18g.id)).speechDisabled, true);
  const deck18g2 = await createDeck(db18g, { name: '既定', description: '', language: 'ja' });
  eq('省略時は false（既定＝読む）', deck18g2.speechDisabled, false);
  eq('DB 上は 0/1 の整数', (await db18g.getFirstAsync('SELECT speechDisabled AS v FROM decks WHERE id = ?', [deck18g.id])).v, 1);

  // ⚠️ 044 の教訓：渡さない更新で黙って変わってはいけない（OFF が勝手に解ける）
  await updateDeck(db18g, deck18g.id, { name: 'プログラミング', description: '', language: 'ja' });
  eq('speechDisabled を渡さない更新では変わらない', (await getDeckById(db18g, deck18g.id)).speechDisabled, true);
  await updateDeck(db18g, deck18g.id, { name: 'プログラミング', description: '', language: 'ja', speechDisabled: false });
  eq('false を渡せば ON に戻る', (await getDeckById(db18g, deck18g.id)).speechDisabled, false);
  await updateDeck(db18g, deck18g.id, { name: 'プログラミング', description: '', language: 'ja', speechDisabled: true });
  eq('true を渡せば OFF になる', (await getDeckById(db18g, deck18g.id)).speechDisabled, true);

  // JSON エクスポート → インポート往復
  for (const k of Object.keys(fsFiles)) if (k.endsWith('.json')) delete fsFiles[k];
  await exportDatabase(db18g, false);
  const spkOffUri = Object.keys(fsFiles).find((k) => k.endsWith('.json'))!;
  const db18h = makeDb();
  await migrateDbIfNeeded(db18h);
  await importDatabase(db18h, spkOffUri, 'replace');
  eq('replace インポートで OFF が復元', (await getDeckById(db18h, deck18g.id)).speechDisabled, true);
  eq('ON のデッキは ON のまま', (await getDeckById(db18h, deck18g2.id)).speechDisabled, false);
  // 052 以前のエクスポート（speechDisabled キーなし）
  const oldSpkOffExport = JSON.parse(fsFiles[spkOffUri]);
  for (const d of oldSpkOffExport.decks) delete d.speechDisabled;
  fsFiles['/cache/old_spk_off.json'] = JSON.stringify(oldSpkOffExport);
  const db18i = makeDb();
  await migrateDbIfNeeded(db18i);
  await importDatabase(db18i, '/cache/old_spk_off.json', 'replace');
  eq('052 以前のエクスポートは ON（読む）として読める', (await getDeckById(db18i, deck18g.id)).speechDisabled, false);

  // ---- 052 Phase 3：デッキごとの自動読み上げ（speechAuto 列／NULL＝アプリ設定に従う）----
  const db18j = makeDb();
  await migrateDbIfNeeded(db18j);
  db18j.raw.exec('ALTER TABLE decks DROP COLUMN speechAuto');
  await db18j.runAsync(
    `INSERT INTO decks (id,name,description,language,cardCount,sortOrder,createdAt,updatedAt)
     VALUES ('d-old-auto','旧デッキ','','ja',0,1,'2026-01-01','2026-01-01')`
  );
  await migrateDbIfNeeded(db18j);
  const cols18j = await db18j.getAllAsync('PRAGMA table_info(decks)');
  check('マイグレーションで speechAuto 列が追加される',
    cols18j.some((c: { name: string }) => c.name === 'speechAuto'));
  eq('既存デッキは null（アプリ設定に従う）', (await getDeckById(db18j, 'd-old-auto')).speechAuto, null);

  const deck18j = await createDeck(db18j, { name: '語学', description: '', language: 'ja', speechAuto: 'both' });
  eq('createDeck の戻り値に入る', deck18j.speechAuto, 'both');
  eq('読み直しても同じ', (await getDeckById(db18j, deck18j.id)).speechAuto, 'both');
  eq('省略時は null', (await createDeck(db18j, { name: '既定', description: '', language: 'ja' })).speechAuto, null);

  await updateDeck(db18j, deck18j.id, { name: '語学', description: '', language: 'ja' });
  eq('speechAuto を渡さない更新では消えない', (await getDeckById(db18j, deck18j.id)).speechAuto, 'both');
  await updateDeck(db18j, deck18j.id, { name: '語学', description: '', language: 'ja', speechAuto: null });
  eq('null を渡せば解除できる（アプリ設定に従う）', (await getDeckById(db18j, deck18j.id)).speechAuto, null);
  await updateDeck(db18j, deck18j.id, { name: '語学', description: '', language: 'ja', speechAuto: 'back' });
  eq('別の面へ変えられる', (await getDeckById(db18j, deck18j.id)).speechAuto, 'back');

  // 壊れた値（将来の値・手で書き換えた DB）は null に倒す＝アプリ設定に従う
  await db18j.runAsync("UPDATE decks SET speechAuto = 'memo' WHERE id = ?", [deck18j.id]);
  eq('知らない値は null に正規化される', (await getDeckById(db18j, deck18j.id)).speechAuto, null);
  await updateDeck(db18j, deck18j.id, { name: '語学', description: '', language: 'ja', speechAuto: 'front', speechDisabled: true });

  // TSV は往復しない：自動読み上げと OFF も「デッキの読み上げ設定」として1件ずつ数える
  const loss18j = await inspectTsvExport(db18j, await getDeckById(db18j, deck18j.id));
  eq('TSV 損失: 自動読み上げ＋OFF で 2 件', loss18j.deckSpeech, 2);

  // JSON エクスポート → インポート往復
  for (const k of Object.keys(fsFiles)) if (k.endsWith('.json')) delete fsFiles[k];
  await exportDatabase(db18j, false);
  const autoUri = Object.keys(fsFiles).find((k) => k.endsWith('.json'))!;
  const db18k = makeDb();
  await migrateDbIfNeeded(db18k);
  await importDatabase(db18k, autoUri, 'replace');
  eq('replace インポートで speechAuto が復元', (await getDeckById(db18k, deck18j.id)).speechAuto, 'front');
  const oldAutoExport = JSON.parse(fsFiles[autoUri]);
  for (const d of oldAutoExport.decks) delete d.speechAuto;
  fsFiles['/cache/old_auto.json'] = JSON.stringify(oldAutoExport);
  const db18l = makeDb();
  await migrateDbIfNeeded(db18l);
  await importDatabase(db18l, '/cache/old_auto.json', 'replace');
  eq('052 以前のエクスポートは null（アプリ設定に従う）として読める', (await getDeckById(db18l, deck18j.id)).speechAuto, null);

  // ===========================================================================
  console.log('\n[T19] 046 Phase 5・統計「学習の記録」の目標達成（現在の目標で過去も判定）');
  // ===========================================================================
  // 日別の枚数から「達成日数・最長連続達成・達成率」を出す純粋関数。
  // ⚠️ **目標値の履歴は持たない**（A案）＝同じ日別データでも goal を変えれば結果が変わる。
  const daily = [
    { date: '2026-01-01', count: 25 }, // 達成
    { date: '2026-01-02', count: 30 }, // 達成（連続2）
    { date: '2026-01-03', count: 5 },  // 未達成 → ここで切れる
    { date: '2026-01-04', count: 20 }, // 達成（連続1）
    // 2026-01-05 は学習していない（行が無い）→ 連続が切れる
    { date: '2026-01-06', count: 40 }, // 達成（連続1）
  ];
  const g20 = computeGoalDayStats(daily, 20);
  eq('達成日数（20枚目標）', g20.achievedDays, 4);
  eq('最長連続達成は暦日が連続した分だけ', g20.longestAchievedStreak, 2);
  eq('達成率の分母は「学習した日」（4/5）', g20.achievementRate, 80);
  // 学習していない日（1/5）は分母にも連続にも入らない＝経過日数を分母にしていないことの確認
  check('学習していない日は分母に入らない（6日間だが分母は5日）', daily.length === 5);
  const g30 = computeGoalDayStats(daily, 30);
  eq('目標を上げると過去の達成日数も減る', g30.achievedDays, 2);
  eq('目標を上げると連続も切れる（1/2 と 1/6 は非連続）', g30.longestAchievedStreak, 1);
  eq('達成率も現在の目標で計算し直す（2/5）', g30.achievementRate, 40);
  const gEmpty = computeGoalDayStats([], 20);
  eq('未学習なら達成日数 0', gEmpty.achievedDays, 0);
  eq('未学習なら達成率は null（0% と区別する）', gEmpty.achievementRate, null);
  eq('全日達成なら連続＝日数', computeGoalDayStats(
    [{ date: '2026-03-01', count: 5 }, { date: '2026-03-02', count: 5 }, { date: '2026-03-03', count: 5 }], 5
  ).longestAchievedStreak, 3);
  // 月をまたぐ連続（UTC 換算の日数差で判定しているか）
  eq('月またぎでも連続と判定する', computeGoalDayStats(
    [{ date: '2026-01-31', count: 9 }, { date: '2026-02-01', count: 9 }], 5
  ).longestAchievedStreak, 2);

  // dailyCounts の作られ方（review_logs は (cardId, reviewedDate) が PK ＝1行1枚）。
  // ⚠️ ここが崩れると「その日に学習した実カード枚数」という目標の定義とズレる。
  const db19 = makeDb();
  await migrateDbIfNeeded(db19);
  for (const [cardId, date] of [['c1', '2026-02-01'], ['c2', '2026-02-01'], ['c3', '2026-02-02']]) {
    await db19.runAsync('INSERT OR IGNORE INTO review_logs (cardId, reviewedDate) VALUES (?,?)', [cardId, date]);
  }
  // 同じカードを同じ日に何度評価しても増えない（PK で弾かれる）
  await db19.runAsync('INSERT OR IGNORE INTO review_logs (cardId, reviewedDate) VALUES (?,?)', ['c1', '2026-02-01']);
  const life19 = await getLifetimeStats(db19);
  eq('dailyCounts は日別の実カード枚数（昇順）', life19.dailyCounts, [
    { date: '2026-02-01', count: 2 },
    { date: '2026-02-02', count: 1 },
  ]);
  eq('totalDays は dailyCounts の行数と一致', life19.totalDays, life19.dailyCounts.length);
  eq('dailyTimeMs は回答時間の記録が無ければ空', life19.dailyTimeMs, []);
  eq('目標2枚なら達成は 2/1 の1日だけ', computeGoalDayStats(life19.dailyCounts, 2).achievedDays, 1);

  // ===========================================================================
  console.log('\n[T19b] バッジの獲得日（日別の系列から導出・周回・時間だけの日・1日で複数周回）');
  // ===========================================================================
  const { badgeEarnedDates, badgeThresholdForLap, BADGES } = require('@/lib/stats/badges');
  const rev100 = BADGES.find((b: { id: string }) => b.id === 'rev100');
  const streak3 = BADGES.find((b: { id: string }) => b.id === 'streak3');
  eq('周回2の閾値＝周回サイズ＋閾値', badgeThresholdForLap(rev100, 2), 10100);
  eq('連続日数は周回を持たない', badgeThresholdForLap(streak3, 3), 3);

  // 1/1〜1/12 は毎日 30 枚（連続 12 日）→ 1/13 は時間だけ（学習なし）→ 1/14 に 200 枚
  const counts19 = Array.from({ length: 12 }, (_, i) => ({ date: `2026-01-${String(i + 1).padStart(2, '0')}`, count: 30 }));
  counts19.push({ date: '2026-01-14', count: 200 });
  const times19 = [
    { date: '2026-01-01', timeMs: 30 * 60000 },
    { date: '2026-01-02', timeMs: 40 * 60000 },   // 累計 70 分 ≧ 1h
    { date: '2026-01-13', timeMs: 10 * 60000 },   // 学習枚数の無い日（回答時間だけ）
  ];
  const earned19 = badgeEarnedDates(counts19, times19);
  eq('連続 3 日は 3 日目', earned19.streak3, ['2026-01-03']);
  eq('連続 10 日は 10 日目', earned19.streak10, ['2026-01-10']);
  eq('累計 10 日は 10 日目', earned19.days10, ['2026-01-10']);
  eq('累計 100 回は 4 日目（30×4=120）', earned19.rev100, ['2026-01-04']);
  eq('累計 300 回は 10 日目（30×10=300）', earned19.rev300, ['2026-01-10']);
  eq('累計 500 回は 1/14（360+200）', earned19.rev500, ['2026-01-14']);
  eq('学習時間 1h は累計が 60 分を超えた 1/2', earned19.time1h, ['2026-01-02']);
  eq('時間だけの日は学習日に数えない（累計 30 日は未獲得）', earned19.days30, undefined);
  eq('時間だけの日を挟むと連続は切れる（連続 30 は未獲得）', earned19.streak30, undefined);
  eq('未獲得のバッジはキーが無い', earned19.rev1000, undefined);

  // 1日で複数の周回を跨ぐ（インポート直後など）：25,000 回を一気に足すと rev100 の 2・3 周目が同じ日
  const earned19b = badgeEarnedDates([...counts19, { date: '2026-02-01', count: 25000 }], times19);
  eq('1周目の日付は変わらない', earned19b.rev100[0], '2026-01-04');
  eq('2周目と3周目が同じ日に付く', earned19b.rev100.slice(1), ['2026-02-01', '2026-02-01']);
  eq('周回は上限 3 で止まる', earned19b.rev100.length, 3);

  // ===========================================================================
  console.log('\n[T20] 検索の「学習した日」フィルター（1日単位・学習順・上限別建て）');
  // ===========================================================================
  const db20 = makeDb();
  await migrateDbIfNeeded(db20);
  const deckA = await createDeck(db20, { name: 'A', description: '', language: 'ja' });
  const deckB = await createDeck(db20, { name: 'B', description: '', language: 'ja' });
  const t20 = '2026-08-20T00:00:00.000Z';
  for (const [id, deckId, front] of [
    ['c1', deckA.id, 'カードいち'],
    ['c2', deckA.id, 'カードに'],
    ['c3', deckB.id, 'カードさん'],
    ['c4', deckA.id, 'カードよん'],
  ] as [string, string, string][]) {
    await db20.runAsync(
      `INSERT INTO cards (id,deckId,sortOrder,archived,createdAt,updatedAt) VALUES (?,?,0,0,?,?)`,
      [id, deckId, t20, t20]
    );
    await db20.runAsync(
      `INSERT INTO card_contents (cardId,frontContent,backContent,memoContent) VALUES (?,?,'[]','[]')`,
      [id, JSON.stringify([{ id: 'b1', type: 'text', content: front }])]
    );
  }
  // 8/24 に c1・c2・c3 を学習、8/23 に c4 を学習
  for (const [cardId, date] of [['c1', '2026-08-24'], ['c2', '2026-08-24'], ['c3', '2026-08-24'], ['c4', '2026-08-23']] as [string, string][]) {
    await db20.runAsync('INSERT OR IGNORE INTO review_logs (cardId, reviewedDate) VALUES (?,?)', [cardId, date]);
  }
  // 学習時刻（並び順の元）。⚠️ `date(reviewedAt,'localtime')` で判定されるので、**ローカルの 8/24 の昼**で作る
  // （かつては UTC の昼＝`2026-08-24T12:00:00.000Z` で作っていて、UTC+12 以上〈8月のニュージーランド〉では
  // 8/25 になりテストが落ちた・065 Phase 1 で修正）。c2 のほうが後 ＝ 先に並ぶ。
  for (const [cardId, at] of [['c1', new Date(2026, 7, 24, 12).toISOString()], ['c2', new Date(2026, 7, 24, 13).toISOString()]] as [string, string][]) {
    await db20.runAsync('INSERT INTO grade_logs (cardId, grade, reviewedAt, responseTimeMs) VALUES (?,2,?,1000)', [cardId, at]);
  }

  const byDate = await searchCards(db20, '', 'all', undefined, undefined, { kind: 'studied', date: '2026-08-24' });
  eq('文字クエリが空でも学習日だけで検索できる', byDate.map((c: { id: string }) => c.id).sort().join(','), 'c1,c2,c3');
  eq('別の日のカードは入らない', byDate.some((c: { id: string }) => c.id === 'c4'), false);
  // 並び順：grade_logs があるものが新しい順、無いものは末尾（SQLite は NULL が最小＝DESC で最後）
  eq('その日の学習が新しい順に並ぶ（記録の無いものは末尾）', byDate.map((c: { id: string }) => c.id).join(','), 'c2,c1,c3');

  const byDateDeck = await searchCards(db20, '', 'all', [deckA.id], undefined, { kind: 'studied', date: '2026-08-24' });
  eq('学習日とデッキを掛け合わせられる', byDateDeck.map((c: { id: string }) => c.id).join(','), 'c2,c1');

  const byDateText = await searchCards(db20, 'さん', 'all', undefined, undefined, { kind: 'studied', date: '2026-08-24' });
  eq('文字クエリとも併用できる', byDateText.map((c: { id: string }) => c.id).join(','), 'c3');

  eq('条件が何も無ければ空（全件返さない）', (await searchCards(db20, '', 'all')).length, 0);
  eq('学習日なしの文字検索は従来どおり', (await searchCards(db20, 'カード', 'all')).length, 4);

  // アーカイブ済みも出す（過去実績なので activeCardCond は掛けない規約）
  await db20.runAsync('UPDATE cards SET archived = 1 WHERE id = ?', ['c1']);
  eq('アーカイブ済みカードも学習日検索には出る', (await searchCards(db20, '', 'all', undefined, undefined, { kind: 'studied', date: '2026-08-24' })).length, 3);

  check(
    `学習日の上限は文字検索より大きい（${SEARCH_DATE_RESULT_LIMIT} > ${SEARCH_RESULT_LIMIT}）`,
    SEARCH_DATE_RESULT_LIMIT > SEARCH_RESULT_LIMIT
  );

  // ===========================================================================
  console.log('\n[T21] 評価別ランキングの「学習履歴が残るカードのみ」絞り込み');
  // ===========================================================================
  const db21 = makeDb();
  await migrateDbIfNeeded(db21);
  const deck21 = await createDeck(db21, { name: 'R', description: '', language: 'ja' });
  const dayOf = (offset: number) => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    return localDateStr(d);
  };
  const today21 = dayOf(0);
  const t21 = '2026-08-20T00:00:00.000Z';
  // 評価回数は c1(4) > c3(3) > c2(2) > c4(1)＝**対象外の c3 を2位に置く**（絞り込みが
  // LIMIT の前に掛かっているかを limit=2 で見分けるため）。
  for (const [id, logs] of [['c1', 4], ['c3', 3], ['c2', 2], ['c4', 1]] as [string, number][]) {
    await db21.runAsync(
      `INSERT INTO cards (id,deckId,sortOrder,archived,createdAt,updatedAt) VALUES (?,?,0,0,?,?)`,
      [id, deck21.id, t21, t21]
    );
    await db21.runAsync(
      `INSERT INTO card_contents (cardId,frontContent,backContent,memoContent) VALUES (?,?,'[]','[]')`,
      [id, JSON.stringify([{ id: 'b1', type: 'text', content: id }])]
    );
    for (let i = 0; i < logs; i++) {
      await db21.runAsync(
        'INSERT INTO grade_logs (cardId, grade, reviewedAt, responseTimeMs) VALUES (?,0,?,1000)',
        [id, t21]
      );
    }
  }
  // c1=復習対象（次回が昨日）／c2=今日学習済み（次回は明日）／c3=どちらでもない／c4=reviews 行なし
  for (const [id, next, last] of [
    ['c1', `${dayOf(-1)}T09:00:00.000Z`, `${dayOf(-1)}T09:00:00.000Z`],
    ['c2', `${dayOf(1)}T09:00:00.000Z`, `${today21}T09:00:00.000Z`],
    ['c3', `${dayOf(1)}T09:00:00.000Z`, `${dayOf(-1)}T09:00:00.000Z`],
  ] as [string, string, string][]) {
    await db21.runAsync(
      `INSERT INTO reviews (cardId,easeFactor,interval,repetitions,nextReviewDate,lastReviewDate) VALUES (?,2.5,0,1,?,?)`,
      [id, next, last]
    );
  }
  const ids21 = (rows: { cardId: string }[]) => rows.map((r) => r.cardId).join(',');
  eq(
    '絞り込みなしは評価回数の多い順に全部出る',
    ids21(await getTopCardsByGrade(db21, 0, 10, 'count', undefined, undefined, 1, false)),
    'c1,c3,c2,c4'
  );
  eq(
    '絞り込むと「復習対象・今日学習済み・未学習」だけ残る（c3 が落ちる）',
    ids21(await getTopCardsByGrade(db21, 0, 10, 'count', undefined, undefined, 1, true)),
    'c1,c2,c4'
  );
  // 取得後に間引く実装だと TOP2（c1,c3）から c3 が消えて c1 だけになる
  eq(
    '絞り込みは LIMIT より前に掛かる（対象カードで10件まで埋まる）',
    ids21(await getTopCardsByGrade(db21, 0, 2, 'count', undefined, undefined, 1, true)),
    'c1,c2'
  );
  // 境界はローカルの日時で作る（2026-11-19 までは `${今日}T23:00:00.000Z` のように UTC の日時で作っていて、
  // 日本では「明日の朝8時」を「今日」として通していた＝UTC の日付で判定していた不具合をテストが追認していた）
  const localAt21 = (offset: number, hour: number) => { const d = new Date(); d.setDate(d.getDate() + offset); d.setHours(hour, 30, 0, 0); return d.toISOString(); };
  const recordable21 = async () => ids21(await getTopCardsByGrade(db21, 0, 10, 'count', undefined, undefined, 1, true));
  await db21.runAsync('UPDATE reviews SET nextReviewDate = ? WHERE cardId = ?', [localAt21(0, 23), 'c3']);
  eq('次回復習日が今日の夜（ローカル）のカードは対象に入る', await recordable21(), 'c1,c3,c2,c4');
  await db21.runAsync('UPDATE reviews SET nextReviewDate = ? WHERE cardId = ?', [localAt21(1, 7), 'c3']);
  eq('次回復習日が明日の朝（ローカル）のカードは入らない（UTC の日付では今日になる時刻）', await recordable21(), 'c1,c2,c4');
  await db21.runAsync('UPDATE reviews SET lastReviewDate = ? WHERE cardId = ?', [localAt21(0, 7), 'c3']);
  eq('今日の朝（ローカル）に学習したカードは「今日学習済み」で入る（UTC の日付では昨日になる時刻）', await recordable21(), 'c1,c3,c2,c4');

  // 学習画面の評価（submitGrade）と同じ定義元の判定
  const rec = (next: string, last: string | null) => isGradeRecordable({ nextReviewDate: next, lastReviewDate: last }, today21);
  eq('未学習は記録する', isGradeRecordable(null, today21), true);
  eq('予定日が今日の夜なら記録する', rec(localAt21(0, 23), localAt21(-3, 12)), true);
  eq('予定日が明日の朝なら記録しない（先取り）', rec(localAt21(1, 7), localAt21(-3, 12)), false);
  eq('今日の朝に学習済みなら評価し直しを記録する', rec(localAt21(2, 12), localAt21(0, 7)), true);
  eq('昨日の夜に学習しただけなら記録しない', rec(localAt21(2, 12), localAt21(-1, 23)), false);
  eq('日付だけの古い行も比べられる', [rec(today21, null), rec(dayOf(1), null)], [true, false]);
  eq('SQL の絞り込みと同じ結果（c3 の今の状態）', rec(localAt21(1, 7), localAt21(0, 7)), true);
  // 他の絞り込みと併用できる（デッキ指定と掛け合わせても条件が消えない）
  eq(
    'デッキ絞り込みと併用できる',
    ids21(await getTopCardsByGrade(db21, 0, 10, 'count', undefined, [deck21.id], 1, true)).length > 0,
    true
  );

  // 評価率モードの4ブロックは一覧と同じ母集団で数える（＝下限未満のカードの評価は入れない）。
  // 入れてしまうと「ブロックに数字があるのにタップすると一覧が空」になる。
  const sum21 = (t: { again: number; hard: number; good: number; easy: number }) => t.again + t.hard + t.good + t.easy;
  eq('下限を渡さなければ全ログを数える（c1..c4 の 4+3+2+1）', (await getGradeLogTotals(db21)).again, 10);
  eq('下限3なら3回以上評価されたカードのぶんだけ（c1+c3）', (await getGradeLogTotals(db21, undefined, undefined, 3)).again, 7);
  eq(
    '下限を満たすカードが1枚も無ければ合計0（＝ブロックが全部「-」になる）',
    sum21(await getGradeLogTotals(db21, undefined, undefined, 5)),
    0
  );
  eq(
    'デッキ絞り込みと下限を併用できる',
    (await getGradeLogTotals(db21, undefined, [deck21.id], 3)).again,
    7
  );

  // ===========================================================================
  console.log('\n[T22] 並べ替えは「変化があるときだけ」書く（無意味な同期を起こさない）');
  // ===========================================================================
  // 同じ位置に落としたドラッグでも onDragEnd は走る。素直に全行 UPDATE すると
  // sync_state のトリガーが localVersion を進め、iCloud 同期＋相手端末での自動バックアップが
  // 発生する。しかも並べ替えは updatedAt を動かさないので復元画面から中身を読めない。
  const db22 = makeDb();
  await migrateDbIfNeeded(db22);
  const deck22 = await createDeck(db22, { name: '並べ替え', description: '', language: 'ja' });
  const c22a = await createCard(db22, { deckId: deck22.id, frontContent: [], backContent: [], memoContent: [] });
  const c22b = await createCard(db22, { deckId: deck22.id, frontContent: [], backContent: [], memoContent: [] });
  const c22c = await createCard(db22, { deckId: deck22.id, frontContent: [], backContent: [], memoContent: [] });
  const version22 = async () =>
    (await db22.getFirstAsync('SELECT localVersion FROM sync_state WHERE id = 1')).localVersion;
  const order22 = async () =>
    (await db22.getAllAsync(`SELECT id FROM cards WHERE deckId = '${deck22.id}' ORDER BY sortOrder`))
      .map((r: { id: string }) => r.id)
      .join(',');

  await updateCardSortOrders(db22, [c22a.id, c22b.id, c22c.id]);
  const baseline22 = await version22();
  await updateCardSortOrders(db22, [c22a.id, c22b.id, c22c.id]);
  eq('同じ並びで呼んでも localVersion が進まない', await version22(), baseline22);

  await updateCardSortOrders(db22, [c22c.id, c22a.id, c22b.id]);
  check('並びが変わったときは localVersion が進む', (await version22()) > baseline22);
  eq('並べ替えは実際に反映される', await order22(), `${c22c.id},${c22a.id},${c22b.id}`);

  // デッキ・タグも同じ扱い（3画面で対称）
  const deck22b = await createDeck(db22, { name: 'もう1つ', description: '', language: 'ja' });
  await updateDeckSortOrders(db22, [deck22.id, deck22b.id]);
  const deckBaseline22 = await version22();
  await updateDeckSortOrders(db22, [deck22.id, deck22b.id]);
  eq('デッキも同じ並びなら書かない', await version22(), deckBaseline22);
  const tag22a = await createTag(db22, { name: 'a', color: '#111111' });
  const tag22b = await createTag(db22, { name: 'b', color: '#222222' });
  await updateTagSortOrders(db22, [tag22a.id, tag22b.id]);
  const tagBaseline22 = await version22();
  await updateTagSortOrders(db22, [tag22a.id, tag22b.id]);
  eq('タグも同じ並びなら書かない', await version22(), tagBaseline22);
  await updateTagSortOrders(db22, [tag22b.id, tag22a.id]);
  check('タグも並びが変われば書く', (await version22()) > tagBaseline22);

  // ===========================================================================
  console.log('\n[T23] 復元画面の差分件数（バックアップ ↔ 現データ）');
  // ===========================================================================
  // 日時（最終学習・最終編集）だけでは「戻す価値があるか」が読めない。とくに並べ替えとタグは
  // updatedAt を動かさないので、時刻上は差が無いのに中身が違う状態が作れてしまう。
  const db23 = makeDb();
  await migrateDbIfNeeded(db23);
  const deck23 = await createDeck(db23, { name: '差分', description: '', language: 'ja' });
  const cards23 = [];
  for (let i = 0; i < 4; i++) {
    cards23.push(await createCard(db23, { deckId: deck23.id, frontContent: [], backContent: [], memoContent: [] }));
  }
  const [k1, k2, k3, k4] = cards23.map((c: { id: string }) => c.id);
  const tag23 = await createTag(db23, { name: 'tag', color: '#333333' });
  await addTagToCard(db23, k1, tag23.id);
  for (const id of [k1, k2, k3]) {
    await db23.runAsync(
      `INSERT INTO reviews (cardId, easeFactor, interval, repetitions, nextReviewDate, lastReviewDate)
       VALUES (?, 2.5, 1, 1, '2026-09-02', '2026-09-01T10:00:00.000Z')`,
      [id]
    );
    await db23.runAsync('INSERT INTO review_logs (cardId, reviewedDate) VALUES (?, ?)', [id, '2026-09-01']);
  }
  // ここまでが「この端末の作業」＝バックアップに退避される内容
  const backupPath = `${require('node:os').tmpdir()}/verify-db-backup-${Date.now()}.db`;
  require('node:fs').rmSync(backupPath, { force: true });
  db23.raw.exec(`VACUUM INTO '${backupPath}'`);

  const noDiff = (await listDecksInBackup(db23, backupPath))[0];
  eq('作った直後は全部 0（差分なし）', [
    noDiff.diffNewCards, noDiff.diffNewerContents, noDiff.diffNewerReviews,
    noDiff.diffNewLogs, noDiff.diffNewTags, noDiff.diffDeckSettings, noDiff.diffOrder,
  ], [0, 0, 0, 0, 0, 0, 0]);

  // 現データを「相手端末の版で上書きされた後」に見立てて崩す
  await deleteCard(db23, k4, deck23.id);                                  // → diffNewCards
  await db23.runAsync('DELETE FROM trash');                               // ゴミ箱にあるものは数えない（068 ④・T41）＝記録が無い状態にする
  await db23.runAsync("UPDATE cards SET updatedAt = '2020-01-01' WHERE id = ?", [k1]); // → diffNewerContents
  await db23.runAsync("UPDATE reviews SET lastReviewDate = '2020-01-01' WHERE cardId = ?", [k2]); // → diffNewerReviews
  await db23.runAsync('DELETE FROM reviews WHERE cardId = ?', [k3]);      // → diffNewerReviews（未学習に戻る）
  await db23.runAsync('DELETE FROM review_logs WHERE cardId = ?', [k3]);  // → diffNewLogs
  await db23.runAsync('DELETE FROM card_tags WHERE cardId = ?', [k1]);    // → diffNewTags
  await db23.runAsync("UPDATE decks SET updatedAt = '2020-01-01' WHERE id = ?", [deck23.id]); // → diffDeckSettings
  await db23.runAsync('UPDATE cards SET sortOrder = 99 WHERE id = ?', [k2]); // → diffOrder

  const diff = (await listDecksInBackup(db23, backupPath))[0];
  eq('バックアップにしか無いカードを数える', diff.diffNewCards, 1);
  eq('本文が新しいカードを数える', diff.diffNewerContents, 1);
  eq('学習が新しい／現データが未学習のカードを数える', diff.diffNewerReviews, 2);
  eq('現データに無い学習履歴の行を数える', diff.diffNewLogs, 1);
  eq('現データに無いタグ紐付けを数える', diff.diffNewTags, 1);
  eq('デッキ自身が新しいかを 0/1 で返す', diff.diffDeckSettings, 1);
  // k2 を末尾へ動かしたので、k2 と、繰り上がった k3 の2枚の順位が変わる（順位で数えるため）
  eq('並び順が違うカードを数える（両方にあるカードだけ）', diff.diffOrder, 2);
  eq('削除されたカードは diffNewCards だけに数える（項目が重複しない）', [
    diff.diffNewerContents, diff.diffNewerReviews, diff.diffNewLogs, diff.diffNewTags,
  ], [1, 2, 1, 1]);
  // ===========================================================================
  console.log('\n[T23b] 並び順の差分は「値」ではなく「順位」で数える（歯抜け対策）');
  // ===========================================================================
  // 実測で踏んだケース：56枚のデッキで一番上のカードを2番目へ動かしただけなのに
  // 「並び順 28 枚が違います」と出た。削除・移動で sortOrder に歯抜けができており
  // （createCard は MAX+1・moveCardsToDeck は +offset）、ドラッグのたびに
  // updateCardSortOrders が 0..N-1 へ振り直すため、歯抜けより後ろの全行の「値」が動く。
  const db23b = makeDb();
  await migrateDbIfNeeded(db23b);
  const deck23b = await createDeck(db23b, { name: '歯抜け', description: '', language: 'ja' });
  const ids23b: string[] = [];
  for (let i = 0; i < 6; i++) {
    const c = await createCard(db23b, { deckId: deck23b.id, frontContent: [], backContent: [], memoContent: [] });
    ids23b.push(c.id);
  }
  // 途中を削除したあとの歯抜けを再現（値は 1,2,4,5,7,8 のように飛ぶ）
  const gappy = [1, 2, 4, 5, 7, 8];
  for (let i = 0; i < ids23b.length; i++) {
    await db23b.runAsync('UPDATE cards SET sortOrder = ? WHERE id = ?', [gappy[i], ids23b[i]]);
  }
  const gapPath = `${require('node:os').tmpdir()}/verify-db-gap-${Date.now()}.db`;
  require('node:fs').rmSync(gapPath, { force: true });
  db23b.raw.exec(`VACUUM INTO '${gapPath}'`);

  // 見た目の順序は変えずに 0..5 へ振り直す（＝ドラッグで必ず起きる正規化）
  await updateCardSortOrders(db23b, ids23b);
  const renumbered = (await listDecksInBackup(db23b, gapPath))[0];
  eq('値が全部変わっても、並びが同じなら 0 枚', renumbered.diffOrder, 0);

  // 先頭を2番目へ動かす（＝ユーザーの操作そのもの）
  const moved = [ids23b[1], ids23b[0], ...ids23b.slice(2)];
  await updateCardSortOrders(db23b, moved);
  const movedDiff = (await listDecksInBackup(db23b, gapPath))[0];
  eq('先頭を2番目へ動かしたら、入れ替わった2枚だけ', movedDiff.diffOrder, 2);
  require('node:fs').rmSync(gapPath, { force: true });

  // ===========================================================================
  console.log('\n[T24] マージの並び順復元（既定オフ／明示的に選んだときだけ）');
  // ===========================================================================
  const db24 = makeDb();
  await migrateDbIfNeeded(db24);
  const deck24 = await createDeck(db24, { name: '並び順の復元', description: '', language: 'ja' });
  const m24 = [];
  for (let i = 0; i < 3; i++) {
    m24.push(await createCard(db24, { deckId: deck24.id, frontContent: [], backContent: [], memoContent: [] }));
  }
  const [a24, b24, c24] = m24.map((c: { id: string }) => c.id);
  // この端末の並び（＝バックアップに退避される内容）を c,a,b にする
  await updateCardSortOrders(db24, [c24, a24, b24]);
  const backupPath24 = `${require('node:os').tmpdir()}/verify-db-order-${Date.now()}.db`;
  require('node:fs').rmSync(backupPath24, { force: true });
  db24.raw.exec(`VACUUM INTO '${backupPath24}'`);

  // 相手端末の版で上書きされた状態に見立てる（並びが a,b,c に戻り、カードが1枚増えている）
  await updateCardSortOrders(db24, [a24, b24, c24]);
  const d24 = await createCard(db24, { deckId: deck24.id, frontContent: [], backContent: [], memoContent: [] });
  const order24 = async () =>
    (await db24.getAllAsync(`SELECT id FROM cards WHERE deckId = '${deck24.id}' ORDER BY sortOrder`))
      .map((r: { id: string }) => r.id)
      .join(',');

  await mergeDecksFromBackup(db24, backupPath24, [deck24.id]);
  eq('既定（オプションなし）では並び順は戻らない', await order24(), `${a24},${b24},${c24},${d24.id}`);

  await mergeDecksFromBackup(db24, backupPath24, [deck24.id], { restoreOrder: true });
  eq('restoreOrder でバックアップの並びに戻る', await order24(), `${c24},${a24},${b24},${d24.id}`);
  check(
    'バックアップに無いカード（相手端末が追加）は消えずに末尾へ送られる',
    (await order24()).endsWith(d24.id)
  );
  eq(
    'カード枚数は変わらない（並び順の復元は加算も削除もしない）',
    (await db24.getFirstAsync(`SELECT COUNT(*) AS n FROM cards WHERE deckId = '${deck24.id}'`)).n,
    4
  );
  const dup24 = await db24.getAllAsync(
    `SELECT sortOrder, COUNT(*) AS n FROM cards WHERE deckId = '${deck24.id}' GROUP BY sortOrder HAVING n > 1`
  );
  eq('sortOrder が重複しない（番号の衝突で順序が不定にならない）', dup24.length, 0);
  require('node:fs').rmSync(backupPath24, { force: true });

  // ===========================================================================
  console.log('\n[T25] すべて置き換えの両方向差分（戻るもの／失うもの）');
  // ===========================================================================
  // 置き換えは破壊的なので、判断に要るのは「戻るもの」より「失うもの」。
  // T23 の db23（バックアップ＝この端末の作業／現データ＝相手の版で上書きされた状態）を
  // そのまま使い、さらに「バックアップ以降にこの端末で作った物」を足して両方向を作る。
  const newDeck25 = await createDeck(db23, { name: '置き換えで失われる', description: '', language: 'ja' });
  const newCard25 = await createCard(db23, {
    deckId: newDeck25.id, frontContent: [], backContent: [], memoContent: [],
  });
  // k1 は両方に同じ学習記録がある状態なので、現データ側だけ新しくして「失う学習」を作る
  await db23.runAsync("UPDATE reviews SET lastReviewDate = '2026-09-02T10:00:00.000Z' WHERE cardId = ?", [k1]);
  const replace25 = await inspectBackupReplace(db23, backupPath);
  eq('戻る側：バックアップにしか無いカード', replace25.restore.cards, 1);
  eq('戻る側：本文が新しいカード', replace25.restore.contents, 1);
  eq('戻る側：学習が新しいカード（k2 は巻き戻され k3 は未学習に戻っている）', replace25.restore.reviews, 2);
  eq('戻る側：現データに無い履歴の行', replace25.restore.logs, 1);
  eq('戻る側：現データに無いタグ紐付け', replace25.restore.tags, 1);
  eq('失う側：バックアップ後に作ったデッキ', replace25.lose.decks, 1);
  eq('失う側：バックアップ後に作ったカード', replace25.lose.cards, 1);
  eq('失う側：バックアップ後の学習（k1）', replace25.lose.reviews, 1);
  eq('失う側：本文の編集はしていないので 0（向きごとに独立して数えている）', replace25.lose.contents, 0);
  eq('失う側：新デッキのカードは lose.cards に入る（restore 側には出ない）', [
    replace25.lose.cards, (await db23.getAllAsync('SELECT id FROM cards WHERE id = ?', [newCard25.id])).length,
  ], [1, 1]);
  require('node:fs').rmSync(backupPath, { force: true });

  const db25 = makeDb();
  await migrateDbIfNeeded(db25);
  await createDeck(db25, { name: '無差分', description: '', language: 'ja' });
  const samePath25 = `${require('node:os').tmpdir()}/verify-db-same-${Date.now()}.db`;
  require('node:fs').rmSync(samePath25, { force: true });
  db25.raw.exec(`VACUUM INTO '${samePath25}'`);
  const same25 = await inspectBackupReplace(db25, samePath25);
  eq('同じ内容なら両方向とも全部 0（＝置き換えても何も起きない）', [
    same25.restore.decks, same25.restore.cards, same25.restore.contents,
    same25.restore.reviews, same25.restore.logs, same25.restore.tags,
    same25.lose.decks, same25.lose.cards, same25.lose.contents,
    same25.lose.reviews, same25.lose.logs, same25.lose.tags,
  ], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  require('node:fs').rmSync(samePath25, { force: true });

  // === T26：リモートの版の名前（どの版をもとに作ったかの印）と、上書きの案内の判定 ===
  const { buildRemoteDbName, parseRemoteDbName, overwritesLocalWork } = require('@/lib/sync/remoteDbName');
  const named26 = { schemaVersion: 1, updatedAt: 200, deviceId: 'dev_a_b', baseUpdatedAt: 100 };
  eq('印つきの名前が往復する', parseRemoteDbName(buildRemoteDbName(named26)), named26);
  eq('印なしの名前（今までの版）も読める', parseRemoteDbName('codeflash.v1.200.dev_a_b.db'), { schemaVersion: 1, updatedAt: 200, deviceId: 'dev_a_b' });
  eq('版でない名前は null', parseRemoteDbName('codeflash.db'), null);
  const lost26 = (o: object) => overwritesLocalWork({
    localChangedSinceDownload: true, localChangedSinceSync: false, remoteBaseUpdatedAt: 100, lastRemoteUpdatedAt: 100, ...o,
  });
  eq('交互に使っている（相手が自分の版をもとにした）＝出さない', lost26({}), false);
  eq('相手が自分の版を見ていない（受信が止まっていた）＝出す', lost26({ remoteBaseUpdatedAt: 90 }), true);
  eq('上げていない変更がある＝出す', lost26({ localChangedSinceSync: true }), true);
  eq('印の無い版＝出す（余分に出す側）', lost26({ remoteBaseUpdatedAt: undefined }), true);
  eq('この端末で何もしていない＝出さない', lost26({ localChangedSinceDownload: false, remoteBaseUpdatedAt: 90 }), false);

  console.log('\n[T27] ページ画面から土台の中身だけ直す');
  const db27 = await makeDb();
  await migrateDbIfNeeded(db27);
  const deck27 = await createDeck(db27, { name: 'P', description: '説明', language: 'ja', iconName: 'code', colorHex: '#123456' });
  await updateDeck(db27, deck27.id, {
    name: 'P', description: '説明', language: 'ja', iconName: 'code', colorHex: '#123456',
    htmlStages: STAGES, htmlImages: [{ name: 'a', uri: 'local://images/a.png' }], speechDisabled: true,
  });
  const before27 = await getDeckById(db27, deck27.id);
  const target27 = before27.htmlStages[1];
  const returned27 = await updateDeckStageContent(db27, before27, target27.id, '<p>直した</p>');
  const after27 = await getDeckById(db27, deck27.id);
  eq('対象の土台だけ変わる', after27.htmlStages.map((s: { content: string }) => s.content), [before27.htmlStages[0].content, '<p>直した</p>', ...before27.htmlStages.slice(2).map((s: { content: string }) => s.content)]);
  eq('ストアへ入れる値と DB が同じ', returned27.htmlStages, after27.htmlStages);
  eq('土台以外の列は変わらない', [after27.name, after27.description, after27.iconName, after27.colorHex, after27.speechDisabled, after27.htmlImages.length], ['P', '説明', 'code', '#123456', true, 1]);
  eq('先頭の土台を直すと旧列のミラーも変わる', (await updateDeckStageContent(db27, after27, after27.htmlStages[0].id, '<p>先頭</p>')).htmlInit, '<p>先頭</p>');
  eq('DB の旧列も同じ', (await getDeckById(db27, deck27.id)).htmlInit, '<p>先頭</p>');
  eq('消えた土台は書かず null', await updateDeckStageContent(db27, after27, 'missing', 'x'), null);
  await updateDeck(db27, deck27.id, { name: 'P', description: '説明', language: 'ja', iconName: 'code', colorHex: '#123456', sqlStages: STAGES });
  const beforeSql27 = await getDeckById(db27, deck27.id);
  const returnedSql27 = await updateDeckStageContent(db27, beforeSql27, beforeSql27.sqlStages[0].id, 'CREATE TABLE x(a);', 'sql');
  const afterSql27 = await getDeckById(db27, deck27.id);
  eq('初期化SQLも直せる', afterSql27.sqlStages[0].content, 'CREATE TABLE x(a);');
  eq('初期化SQLの旧列のミラーも変わる', [afterSql27.sqlInit, returnedSql27.sqlInit], ['CREATE TABLE x(a);', 'CREATE TABLE x(a);']);
  eq('HTML/CSS 土台は変わらない', afterSql27.htmlStages, beforeSql27.htmlStages);

  // ===========================================================================
  console.log('\n[T28] 064 設定の同期の土台（app_settings・入れ替え・反映の差分）');
  // ===========================================================================
  const db28 = makeDb();
  await migrateDbIfNeeded(db28);
  const ver28 = async () => (await db28.getFirstAsync('SELECT localVersion, localChangedAt FROM sync_state WHERE id = 1')) as { localVersion: number; localChangedAt: number };

  const sv0 = (await ver28()).localVersion;
  await upsertAppSetting(db28, '@codeflash_fsrs_retention', '0.95');
  check('新しいキーを書くと localVersion が進む（トリガーの対象）', (await ver28()).localVersion === sv0 + 1);
  const sv1 = (await ver28()).localVersion;
  await upsertAppSetting(db28, '@codeflash_fsrs_retention', '0.95');
  eq('同じ値なら書かない＝localVersion は進まない', (await ver28()).localVersion, sv1);
  await upsertAppSetting(db28, '@codeflash_fsrs_retention', '0.9');
  eq('違う値なら書く', [(await ver28()).localVersion, (await getAppSettings(db28)).get('@codeflash_fsrs_retention')], [sv1 + 1, '0.9']);
  await upsertAppSetting(db28, '@codeflash_speech_script_langs', null);
  const sv2 = (await ver28()).localVersion;
  await upsertAppSetting(db28, '@codeflash_speech_script_langs', null);
  eq('NULL（キーを消した）も同じなら書かない', (await ver28()).localVersion, sv2);
  const all28 = await getAppSettings(db28);
  eq('NULL の行も「行がある」として読める', [all28.has('@codeflash_speech_script_langs'), all28.get('@codeflash_speech_script_langs')], [true, null]);

  // 変更として数えずに、まだ無いキーだけ置く
  await db28.runAsync('UPDATE sync_state SET localChangedAt = 12345 WHERE id = 1');
  const beforeSeed28 = await ver28();
  const seeded28 = await seedAppSettingsSilently(db28, [
    ['@codeflash_fsrs_retention', '0.8'],   // 既にある → 触らない
    ['@codeflash_theme', 'dark'],          // 無い → 入れる
    ['@codeflash_font_size', 'large'],     // 無い → 入れる
  ]);
  const afterSeed28 = await getAppSettings(db28);
  eq('無いキーだけ入れる（件数）', seeded28, 2);
  eq('既にあるキーは触らない', afterSeed28.get('@codeflash_fsrs_retention'), '0.9');
  eq('無いキーは入る', [afterSeed28.get('@codeflash_theme'), afterSeed28.get('@codeflash_font_size')], ['dark', 'large']);
  eq('変更として数えない（localVersion・localChangedAt とも元のまま）', await ver28(), beforeSeed28);
  eq('全部あるなら何もしない', await seedAppSettingsSilently(db28, [['@codeflash_theme', 'light']]), 0);

  // ダウンロード（入れ替え）：相手の DB の app_settings で置き換わる
  const remote28 = `${require('node:os').tmpdir()}/verify-db-settings-${Date.now()}.db`;
  require('node:fs').rmSync(remote28, { force: true });
  const other28 = makeDb();
  await migrateDbIfNeeded(other28);
  await upsertAppSetting(other28, '@codeflash_fsrs_retention', '0.97');
  other28.raw.exec(`VACUUM INTO '${remote28}'`);
  await replaceLocalDataFromDownloadedDb(db28, remote28);
  const replaced28 = await getAppSettings(db28);
  eq('入れ替えで相手の値になる・相手に無いキーは消える', [...replaced28.entries()], [['@codeflash_fsrs_retention', '0.97']]);
  require('node:fs').rmSync(remote28, { force: true });

  // 064 より前のアプリが上げた版（app_settings が無い）を取り込むと空になる
  const old28 = `${require('node:os').tmpdir()}/verify-db-settings-old-${Date.now()}.db`;
  require('node:fs').rmSync(old28, { force: true });
  const oldDb28 = makeDb();
  await migrateDbIfNeeded(oldDb28);
  oldDb28.raw.exec('DROP TABLE app_settings');
  oldDb28.raw.exec(`VACUUM INTO '${old28}'`);
  await replaceLocalDataFromDownloadedDb(db28, old28);
  eq('app_settings の無い版を取り込むと空になる（デッキなどの入れ替えは止まらない）', (await getAppSettings(db28)).size, 0);
  require('node:fs').rmSync(old28, { force: true });

  // 反映の差分：行の無いキーはこの端末の値を保つ・同じなら触らない・NULL は消す
  const keys28 = ['@codeflash_theme', '@codeflash_font_size', '@codeflash_card_theme', '@codeflash_language_pref'];
  const plan28 = planApplyFromDb(
    new Map<string, string | null>([['@codeflash_theme', 'dark'], ['@codeflash_font_size', 'medium'], ['@codeflash_card_theme', null]]),
    new Map<string, string | null>([['@codeflash_theme', 'light'], ['@codeflash_font_size', 'medium'], ['@codeflash_card_theme', 'ocean'], ['@codeflash_language_pref', 'en']]),
    keys28,
  );
  eq('違う値は書く・同じ値と行の無いキーは触らない', plan28.set, [['@codeflash_theme', 'dark']]);
  eq('DB が NULL ならキーを消す', plan28.remove, ['@codeflash_card_theme']);
  eq('DB が空なら何もしない（064 より前の版を取り込んだ直後）', planApplyFromDb(new Map(), new Map([['@codeflash_theme', 'dark']]), keys28), { set: [], remove: [] });
  eq('DB に無いキーのうち、この端末で値を持っているものだけ置く',
    planSeed(new Map([['@codeflash_theme', 'dark']]), new Map<string, string | null>([['@codeflash_theme', 'light'], ['@codeflash_font_size', 'large'], ['@codeflash_card_theme', null]]), keys28),
    [['@codeflash_font_size', 'large']]);

  // トグル：OFF の項目は同期しない・FSRS と目標は OFF にできない
  const allOn28 = syncedKeys({});
  check('既定（トグル未設定）は全項目を同期する', allOn28.includes('@codeflash_theme') && allOn28.includes('@codeflash_study_timer_minutes'));
  const off28 = syncedKeys({ display: false, fsrs: false, studyGoal: false });
  check('OFF の項目のキーは同期しない', !off28.includes('@codeflash_theme') && !off28.includes('@codeflash_font_size'));
  check('FSRS・目標は OFF にしても同期する', off28.includes('@codeflash_fsrs_retention') && off28.includes('@codeflash_study_goal_count'));
  eq('項目を1つに絞れる', syncedKeys({}, 'fullscreen'), ['@codeflash_study_start_fullscreen']);
  eq('OFF の項目に絞ると空', syncedKeys({ speech: false }, 'speech'), []);

  // 対応表の健全性
  const allGroupKeys28: string[] = SETTINGS_SYNC_GROUPS.flatMap((g: { keys: string[] }) => g.keys);
  eq('同じキーを2つの項目に入れていない', allGroupKeys28.length, new Set(allGroupKeys28).size);
  eq('同期するキーは全部 JSON エクスポートの対象（settings-keys.ts）にある',
    allGroupKeys28.filter((k) => !(SETTINGS_ASYNC_STORAGE_KEYS as readonly string[]).includes(k)), []);
  eq('端末で決まる設定（ショートカット・Liquid Glass・声）は同期しない',
    ['@codeflash_keyboard_shortcuts', '@codeflash_liquid_glass', '@codeflash_speech_voices'].map((k) => groupOfKey(k)), [undefined, undefined, undefined]);

  // ===========================================================================
  console.log('\n[T29] 064 Phase 3 通知のスケジュールの同期（同期しない端末は AsyncStorage に退避）');
  // ===========================================================================
  const db29 = makeDb();
  await migrateDbIfNeeded(db29);
  const ver29 = async () => ((await db29.getFirstAsync('SELECT localVersion FROM sync_state WHERE id = 1')) as { localVersion: number }).localVersion;
  const sched = (hour: number, label = '') => ({ hour, minute: 0, weekdays: [], label, enabled: true, onlyIfGoalUnmet: false });
  const hours29 = async () => (await getAllSchedules(db29)).map((x: { hour: number }) => x.hour);

  const v29a = await ver29();
  const a29 = await createSchedule(db29, sched(8, 'A の朝'));
  check('スケジュールの変更は同期の変更として数える（トリガーの対象）', (await ver29()) > v29a);
  eq('「通知」の項目に大元の ON/OFF が入っている', groupOfKey('@codeflash_notification_enabled')?.id, 'notifications');

  // 入れ替え：相手のスケジュールで置き換わる
  const remote29 = `${require('node:os').tmpdir()}/verify-db-sched-${Date.now()}.db`;
  require('node:fs').rmSync(remote29, { force: true });
  const other29 = makeDb();
  await migrateDbIfNeeded(other29);
  await createSchedule(other29, sched(21, 'B の夜'));
  other29.raw.exec(`VACUUM INTO '${remote29}'`);
  await replaceLocalDataFromDownloadedDb(db29, remote29);
  eq('入れ替えで相手のスケジュールになる', await hours29(), [21]);

  // 同期を OFF にする前に退避 → 以後はこの端末だけのスケジュール
  await stashSchedulesLocally(db29);
  saveSettingsSyncToggle('notifications', false);
  eq('OFF にした直後は退避した一覧が見える', await hours29(), [21]);
  const v29b = await ver29();
  const local29 = await createSchedule(db29, sched(7, 'この端末だけ'));
  await updateSchedule(db29, { ...local29, minute: 30 });
  await toggleScheduleEnabled(db29, local29.id, false);
  const got29 = (await getAllSchedules(db29)).find((x: { id: string }) => x.id === local29.id);
  eq('OFF の端末の追加・変更は退避先に入る', [await hours29(), got29.minute, got29.enabled, await countSchedules(db29)], [[7, 21], 30, false, 2]);
  eq('OFF の端末の変更は DB に書かない（同期の変更にも数えない）', await ver29(), v29b);
  eq('DB の一覧は他の端末と共通のまま', ((await db29.getAllAsync('SELECT hour FROM notification_schedules')) as { hour: number }[]).map((r) => r.hour), [21]);

  // OFF の間に相手のスケジュールが入ってきても、この端末の一覧は変わらない
  // 相手の端末（ON）の追加。⚠️ トグルはモジュール共通＝ここで createSchedule を呼ぶとこの端末の退避先に入るので DB へ直接書く
  other29.raw.exec("INSERT INTO notification_schedules (id, hour, minute, weekdays, label, enabled) VALUES ('b-noon', 12, 0, '[]', 'B の昼', 1)");
  require('node:fs').rmSync(remote29, { force: true });
  other29.raw.exec(`VACUUM INTO '${remote29}'`);
  await replaceLocalDataFromDownloadedDb(db29, remote29);
  eq('OFF の間は DB が入れ替わってもこの端末の一覧のまま', await hours29(), [7, 21]);
  await deleteSchedule(db29, local29.id);
  eq('OFF の端末の削除も退避先だけ', await hours29(), [21]);

  // ON に戻す：退避分を捨てて DB（iCloud 側）を採る
  await discardLocalSchedules();
  saveSettingsSyncToggle('notifications', true);
  eq('ON に戻すと DB（iCloud 側）の一覧になる', await hours29(), [12, 21]);
  check('退避先は消える', !('@codeflash_notification_schedules_local' in asyncStorageData));
  require('node:fs').rmSync(remote29, { force: true });

  // 旧1件通知からの移行は一度だけ
  const db29m = makeDb();
  await migrateDbIfNeeded(db29m);
  delete asyncStorageData['@codeflash_notification_legacy_migrated'];
  const mig1 = await migrateLegacyScheduleOnce(db29m, { enabled: true, hour: 9, minute: 15 });
  eq('空で通知 ON なら旧設定の時刻で1件作る', [mig1?.hour, mig1?.minute, (await getAllSchedules(db29m)).length], [9, 15, 1]);
  await deleteSchedule(db29m, mig1.id);
  eq('全部消した後に開き直しても復活しない', [await migrateLegacyScheduleOnce(db29m, { enabled: true, hour: 9, minute: 15 }), (await getAllSchedules(db29m)).length], [null, 0]);
  void a29;

  // ===========================================================================
  console.log('\n[T30] 通知のスケジュールの JSON エクスポート/インポート（かつての漏れ）');
  // ===========================================================================
  saveSettingsSyncToggle('notifications', true);
  const db30 = makeDb();
  await migrateDbIfNeeded(db30);
  const s30a = await createSchedule(db30, { hour: 7, minute: 30, weekdays: [1, 3, 5], label: '朝', enabled: true, onlyIfGoalUnmet: false });
  const s30b = await createSchedule(db30, { hour: 21, minute: 0, weekdays: [], label: '夜', enabled: false, onlyIfGoalUnmet: true });
  for (const k of Object.keys(fsFiles)) if (k.endsWith('.json')) delete fsFiles[k];
  await exportDatabase(db30, false);
  const uri30 = Object.keys(fsFiles).find((k) => k.endsWith('.json'))!;
  const exp30 = JSON.parse(fsFiles[uri30]);
  eq('エクスポートにスケジュールが入る', exp30.notification_schedules.map((x: { label: string }) => x.label), ['朝', '夜']);

  const db30r = makeDb();
  await migrateDbIfNeeded(db30r);
  await createSchedule(db30r, { hour: 12, minute: 0, weekdays: [], label: '既存', enabled: true, onlyIfGoalUnmet: false });
  await importDatabase(db30r, uri30, 'replace');
  eq('replace：今のスケジュールを消して同じ内容で戻る（id・曜日・ラベル・ON/OFF・未達成のときだけ）',
    await getAllSchedules(db30r), await getAllSchedules(db30));
  void s30b;

  const db30m = makeDb();
  await migrateDbIfNeeded(db30m);
  await createSchedule(db30m, { hour: 12, minute: 0, weekdays: [], label: '既存', enabled: true, onlyIfGoalUnmet: false });
  await createSchedule(db30m, { hour: 6, minute: 0, weekdays: [], label: '古い朝', enabled: true, onlyIfGoalUnmet: false });
  await db30m.runAsync('UPDATE notification_schedules SET id = ? WHERE label = ?', [s30a.id, '古い朝']);
  await importDatabase(db30m, uri30, 'merge');
  eq('merge：同じ id は上書き・無い id は足す・既存は残す', (await getAllSchedules(db30m)).map((x: { label: string }) => x.label), ['朝', '既存', '夜']);

  // 上限・壊れた行・古いエクスポート
  const db30c = makeDb();
  await migrateDbIfNeeded(db30c);
  for (let h = 0; h < MAX_SCHEDULES - 1; h++) await createSchedule(db30c, { hour: h, minute: 0, weekdays: [], label: `既存${h}`, enabled: true, onlyIfGoalUnmet: false });
  const res30 = await importSchedules(db30c, [
    { id: 'n1', hour: 22, minute: 0, weekdays: [], label: '入る', enabled: true, onlyIfGoalUnmet: false },
    { id: 'n2', hour: 23, minute: 0, weekdays: [], label: '上限で入らない', enabled: true, onlyIfGoalUnmet: false },
    { id: 'bad', hour: 25, minute: 0 },
    null,
  ], 'merge');
  eq('merge で上限（MAX_SCHEDULES）を超える分と壊れた行は入れない', [res30, await countSchedules(db30c)], [{ imported: 1, skipped: 1 }, MAX_SCHEDULES]);
  const old30 = { ...exp30 };
  delete old30.notification_schedules;
  fsFiles['/doc/old30.json'] = JSON.stringify(old30);
  await importDatabase(db30c, '/doc/old30.json', 'replace');
  eq('スケジュールの無い古いエクスポートは、今のスケジュールに触らない', await countSchedules(db30c), MAX_SCHEDULES);

  // 064：通知の同期を OFF にした端末は退避先へ入る（DB は他の端末と共通のまま）
  const db30o = makeDb();
  await migrateDbIfNeeded(db30o);
  await stashSchedulesLocally(db30o);
  saveSettingsSyncToggle('notifications', false);
  await importDatabase(db30o, uri30, 'replace');
  eq('通知を同期しない端末では退避先に入り、DB には書かない',
    [(await getAllSchedules(db30o)).length, ((await db30o.getFirstAsync('SELECT COUNT(*) AS n FROM notification_schedules')) as { n: number }).n], [2, 0]);
  await discardLocalSchedules();
  saveSettingsSyncToggle('notifications', true);

  // ===========================================================================
  console.log('\n[T31] 065 Phase 0 復習予定の棒はローカルの日付で数える（UTC の日付ではない）');
  // ===========================================================================
  const db31 = makeDb();
  await migrateDbIfNeeded(db31);
  const deck31 = await createDeck(db31, { name: 'D', description: '', language: 'ja' });
  const at31 = (days: number, hour: number) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(hour, 30, 0, 0); return d; };
  const due31: [string, string][] = [];
  const add31 = async (nextReviewDate: string) => {
    const c = await createCard(db31, { deckId: deck31.id, frontContent: [], backContent: [], memoContent: [] });
    await db31.runAsync(
      `INSERT INTO reviews (cardId, easeFactor, interval, repetitions, nextReviewDate, lastReviewDate) VALUES (?, 2.5, 1, 1, ?, ?)`,
      [c.id, nextReviewDate, new Date().toISOString()],
    );
    due31.push([c.id, nextReviewDate]);
  };
  await add31(at31(2, 7).toISOString());   // 朝（日本では UTC の日付が前の日になる時刻）
  await add31(at31(2, 23).toISOString());  // 夜
  await add31(at31(6, 7).toISOString());   // 7日目の朝（旧実装は朝9時前に欠けた）
  await add31(at31(7, 7).toISOString());   // 8日目＝範囲外
  await add31(at31(-1, 12).toISOString()); // 昨日＝範囲外（期限切れは今日の棒＝getTodayDueCount の役目）
  await add31(localDateStr(at31(3, 0)));   // 日付だけの古い行（SM-2 時代）
  const sched31 = await getUpcomingSchedule(db31);
  const day31 = (n: number) => localDateStr(at31(n, 12));
  eq('ローカルの日付ごとに数える（朝の予定も前の日にずれない・7日目も入る・範囲外は入らない）',
    sched31, [{ date: day31(2), count: 2 }, { date: day31(3), count: 1 }, { date: day31(6), count: 1 }]);
  eq('日付だけの古い行はその日付のまま', dueLocalDate('2026-11-21'), '2026-11-21');
  eq('日時はローカルの日付に直す', dueLocalDate(at31(2, 7).toISOString()), day31(2));

  // ===========================================================================
  console.log('\n[T32] 065 Phase 1 統計の7日間の棒の数字と、検索の件数が一致する（学習した日・復習予定日・作成日）');
  // ===========================================================================
  const db32 = makeDb();
  await migrateDbIfNeeded(db32);
  const deckA32 = await createDeck(db32, { name: 'A', description: '', language: 'ja' });
  const deckB32 = await createDeck(db32, { name: 'B', description: '', language: 'ja' });
  await db32.runAsync('UPDATE decks SET archived = 1 WHERE id = ?', [deckB32.id]); // デッキごとアーカイブ
  const at32 = (days: number, hour: number) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(hour, 30, 0, 0); return d.toISOString(); };
  const day32 = (days: number) => { const d = new Date(); d.setDate(d.getDate() + days); return localDateStr(d); };
  // [id, デッキ, 作成, 次回の予定（null＝未学習）, 学習した日（null＝なし）, カード自身のアーカイブ]
  const spec32: [string, string, string, string | null, number | null, boolean][] = [
    ['u1', deckA32.id, at32(0, 7), null, null, false],          // 未学習（今朝作成）→ 今日の復習
    ['u2', deckB32.id, at32(0, 8), null, null, false],          // 未学習・デッキがアーカイブ → 復習に入らない（作成には入る）
    ['o1', deckA32.id, at32(-5, 12), at32(-3, 12), -4, false],  // 期限切れ → 今日の復習
    ['t1', deckA32.id, at32(-5, 12), at32(0, 23), -2, false],   // 予定が今日の夜 → 今日
    ['t2', deckA32.id, at32(-1, 23), at32(0, 7), -1, false],    // 予定が今日の朝・昨日の夜に作成
    ['m1', deckA32.id, at32(-6, 12), at32(1, 7), 0, false],     // 予定が明日の朝（UTC の日付では今日になりうる）・今日学習
    ['m2', deckA32.id, at32(-6, 12), at32(1, 23), -3, false],   // 予定が明日の夜
    ['m3', deckA32.id, at32(-6, 12), at32(1, 12), -3, true],    // 予定が明日・カードがアーカイブ → 入らない（作成・学習には入る）
    ['d6', deckA32.id, at32(-2, 7), at32(6, 7), 0, false],      // 7日目の朝・今日学習
  ];
  for (const [id, deckId, createdAt, next, studied, archived] of spec32) {
    await db32.runAsync(`INSERT INTO cards (id,deckId,sortOrder,archived,createdAt,updatedAt) VALUES (?,?,0,?,?,?)`, [id, deckId, archived ? 1 : 0, createdAt, createdAt]);
    if (next) {
      await db32.runAsync(
        `INSERT INTO reviews (cardId, easeFactor, interval, repetitions, nextReviewDate, lastReviewDate) VALUES (?, 2.5, 1, 1, ?, ?)`,
        [id, next, at32(studied ?? -10, 12)],
      );
    }
    if (studied !== null) await db32.runAsync('INSERT INTO review_logs (cardId, reviewedDate) VALUES (?, ?)', [id, day32(studied)]);
  }
  const n32 = async (kind: string, date: string) => (await searchCards(db32, '', 'all', undefined, undefined, { kind, date })).length;
  const bars32 = async () => {
    const upcoming = await getUpcomingSchedule(db32);
    const reviewed = await getPast7DaysReviewedCount(db32);
    const created = await getPast7DaysCreatedCount(db32);
    const at = (rows: { date: string; count: number }[], date: string) => rows.find((r) => r.date === date)?.count ?? 0;
    const due = [await getTodayDueCount(db32), ...[1, 2, 3, 4, 5, 6].map((i) => at(upcoming, day32(i)))];
    const past = [-6, -5, -4, -3, -2, -1, 0].map(day32);
    return { due, studied: past.map((d) => at(reviewed, d)), created: past.map((d) => at(created, d)) };
  };
  const search32 = async () => ({
    due: await Promise.all([0, 1, 2, 3, 4, 5, 6].map((i) => n32('due', day32(i)))),
    studied: await Promise.all([-6, -5, -4, -3, -2, -1, 0].map((i) => n32('studied', day32(i)))),
    created: await Promise.all([-6, -5, -4, -3, -2, -1, 0].map((i) => n32('created', day32(i)))),
  });
  const b32 = await bars32();
  eq('棒の数字（復習：今日〜6日後）', b32.due, [4, 2, 0, 0, 0, 0, 1]);
  eq('復習予定日：棒と検索の件数が一致', (await search32()).due, b32.due);
  eq('学習した日：棒と検索の件数が一致', (await search32()).studied, b32.studied);
  eq('作成日：棒と検索の件数が一致（アーカイブも数える）', (await search32()).created, b32.created);
  eq('作成日の今日にアーカイブのデッキのカードも入る', (await searchCards(db32, '', 'all', undefined, undefined, { kind: 'created', date: day32(0) })).map((c: { id: string }) => c.id), ['u2', 'u1']);

  // 今日の復習のカードを学習すると、復習予定から外れて学習した日の今日に出る（数字と件数はずっと一致）
  await db32.runAsync('UPDATE reviews SET nextReviewDate = ?, lastReviewDate = ? WHERE cardId = ?', [at32(1, 21), new Date().toISOString(), 't1']);
  await db32.runAsync('INSERT OR IGNORE INTO review_logs (cardId, reviewedDate) VALUES (?, ?)', ['t1', day32(0)]);
  const after32 = await bars32();
  eq('学習した後：今日の復習が1減り・明日が1増え・今日学習が1増える', [after32.due[0], after32.due[1], after32.studied[6]], [b32.due[0] - 1, b32.due[1] + 1, b32.studied[6] + 1]);
  eq('学習した後も棒と検索の件数が一致', await search32(), after32);

  // 並び順：作成日は新しい順・復習予定日は学習するときの順（デッキ → カード）
  await db32.runAsync('UPDATE cards SET sortOrder = ? WHERE id = ?', [5, 'o1']);
  await db32.runAsync('UPDATE cards SET sortOrder = ? WHERE id = ?', [1, 't2']);
  const dueToday32 = await searchCards(db32, '', 'all', undefined, undefined, { kind: 'due', date: day32(0) });
  eq('復習予定日の SQL の並び＝デッキ → カードの手動の並び（sortOrder）', dueToday32.map((c: { id: string }) => c.id), ['u1', 't2', 'o1']);
  eq('「新しい順」の設定なら作った時刻の新しい順に並べ直す（sortCardsForStudy）',
    sortCardsForStudy(dueToday32, [deckA32.id], 'newest').map((c: { id: string }) => c.id), ['u1', 't2', 'o1']);
  eq('「古い順」なら古い順', sortCardsForStudy(dueToday32, [deckA32.id], 'oldest').map((c: { id: string }) => c.id), ['o1', 't2', 'u1']);
  const twoDecks32 = sortCardsForStudy([{ id: 'x', deckId: 'D2', sortOrder: 0, createdAt: 'a' }, { id: 'y', deckId: 'D1', sortOrder: 9, createdAt: 'b' }], ['D1', 'D2'], 'manual');
  eq('デッキは渡した順（学習タブのデッキの並び）が先', twoDecks32.map((c: { id: string }) => c.id), ['y', 'x']);


  // ===========================================================================
  console.log('\n[T33] 066 Phase 1・設定以外の変更だけを数える（dataVersion）と向きの判定の切り出し');
  // ===========================================================================
  const db33 = makeDb();
  await migrateDbIfNeeded(db33);
  const st33 = async () => (await db33.getFirstAsync('SELECT localVersion, dataVersion, dataChangedAt FROM sync_state WHERE id = 1')) as
    { localVersion: number; dataVersion: number; dataChangedAt: number };
  const a33 = await st33();
  await createDeck(db33, { name: 'D33', description: '', language: 'ja' });
  const b33 = await st33();
  check('デッキの作成で localVersion も dataVersion も進む', b33.localVersion > a33.localVersion && b33.dataVersion > a33.dataVersion);
  check('dataChangedAt に時刻が入る', b33.dataChangedAt > 0);
  await upsertAppSetting(db33, '@codeflash_fsrs_retention', '0.95');
  const c33 = await st33();
  check('設定の写しの変更は localVersion だけ進む', c33.localVersion > b33.localVersion);
  eq('設定の写しの変更では dataVersion・dataChangedAt が動かない', [c33.dataVersion, c33.dataChangedAt], [b33.dataVersion, b33.dataChangedAt]);
  saveSettingsSyncToggle('notifications', true);
  await createSchedule(db33, { hour: 7, minute: 0, weekdays: [], label: '朝', enabled: true, onlyIfGoalUnmet: false });
  const d33 = await st33();
  check('スケジュールの変更も localVersion だけ進む', d33.localVersion > c33.localVersion && d33.dataVersion === c33.dataVersion);
  await seedAppSettingsSilently(db33, [['@codeflash_theme', 'dark']]);
  eq('変更として数えずに置く処理（seed）では、どちらも動かない', await st33(), d33);

  eq('設定以外のテーブル＋設定のテーブル＝変更を追跡するテーブル全部（重複なし）',
    [...DATA_SYNC_TABLES, ...SETTINGS_SYNC_TABLES].sort(), [...SYNC_TRACKED_TABLES].sort());
  eq('入れ替えるテーブル（SYNC_TABLES）と変更を追跡するテーブルが同じ（067 の trash だけ入れ替えにだけある）',
    [...SYNC_TABLES].filter((t: string) => t !== 'trash').sort(), [...SYNC_TRACKED_TABLES].sort());

  // 066 より前の DB（列もトリガーも無い）から更新しても動く
  const db33o = makeDb();
  await migrateDbIfNeeded(db33o);
  for (const t of DATA_SYNC_TABLES) for (const k of ['i', 'u', 'd']) db33o.raw.exec(`DROP TRIGGER sd_${t}_${k}`);
  db33o.raw.exec('ALTER TABLE sync_state DROP COLUMN dataVersion');
  db33o.raw.exec('ALTER TABLE sync_state DROP COLUMN dataChangedAt');
  await migrateDbIfNeeded(db33o);
  const o33a = (await db33o.getFirstAsync('SELECT dataVersion FROM sync_state WHERE id = 1')) as { dataVersion: number };
  await createDeck(db33o, { name: '旧', description: '', language: 'ja' });
  const o33b = (await db33o.getFirstAsync('SELECT dataVersion FROM sync_state WHERE id = 1')) as { dataVersion: number };
  eq('旧 DB：列が 0 で足され、トリガーで進む', [o33a.dataVersion, o33b.dataVersion > 0], [0, true]);

  // 向きの判定（切り出したもの・中身は変えていない）＝問題3 が今の判定で起きることを確かめる（Phase 3 で直す）
  const remote33 = { exists: true, meta: { updatedAt: 1000, deviceId: 'B', schemaVersion: 1 } };
  const local33 = { version: 11, changedAt: 2000, dataVersion: 5, dataChangedAt: 500 };
  eq('dataVersion の控えが無い（066 へ更新した直後）ときは今までどおり＝全部の変更の時刻で LWW（ここでは upload）',
    decideDirection('auto', remote33, local33, 1, 10, 900, 'A:900'), 'upload');
  eq('相手に新しい版があり、この端末に変更が無ければ download', decideDirection('auto', remote33, { ...local33, version: 10 }, 1, 10, 900, 'A:900'), 'download');
  eq('相手が追いついている版のままなら、この端末の変更を upload', decideDirection('auto', remote33, local33, 1, 10, 1000, 'B:1000'), 'upload');


  // ===========================================================================
  console.log('\n[T34] 066 Phase 2・上げていない設定の印と、ダウンロードでの書き戻し');
  // ===========================================================================
  saveSettingsSyncToggle('notifications', true);
  const sched34 = (h: number, label: string) => ({ hour: h, minute: 0, weekdays: [], label, enabled: true, onlyIfGoalUnmet: false });
  const db34 = makeDb();
  await migrateDbIfNeeded(db34);
  await upsertAppSetting(db34, '@codeflash_fsrs_retention', '0.9');
  await upsertAppSetting(db34, '@codeflash_theme', 'light');
  eq('設定を DB に写すと印が付く', await getPendingKeys(db34), ['@codeflash_fsrs_retention', '@codeflash_theme']);
  await upsertAppSetting(db34, '@codeflash_fsrs_retention', '0.9');
  eq('同じ値なら書かない＝印も付け直さない（順番が変わらない）', await getPendingKeys(db34), ['@codeflash_fsrs_retention', '@codeflash_theme']);
  await upsertAppSetting(db34, '@codeflash_fsrs_retention', '0.95');
  eq('変えたら印が新しい番号で付け直される（後ろへ）', await getPendingKeys(db34), ['@codeflash_theme', '@codeflash_fsrs_retention']);
  await seedAppSettingsSilently(db34, [['@codeflash_font_size', 'large']]);
  eq('変更として数えずに置く処理（seed）では印が付かない', await getPendingKeys(db34), ['@codeflash_theme', '@codeflash_fsrs_retention']);
  await createSchedule(db34, sched34(7, 'A の朝'));
  check('スケジュールを変えるとスケジュールの印が付く', (await getPendingKeys(db34)).includes(PENDING_SCHEDULES_KEY));

  // アップロード：始めた時点までの印だけ消す
  const seq34 = await maxPendingSeq(db34);
  await upsertAppSetting(db34, '@codeflash_card_theme', 'blue');  // アップロード中に変えた
  await clearPendingUpTo(db34, seq34);
  eq('アップロード後：始めた時点までの印は消え、アップロード中に付いた印は残る', await getPendingKeys(db34), ['@codeflash_card_theme']);
  await clearPendingUpTo(db34, await maxPendingSeq(db34));

  // ダウンロード：上げていない設定は書き戻す（相手の値に戻さない）
  await upsertAppSetting(db34, '@codeflash_fsrs_retention', '0.85');   // この端末で変えた（上げていない）
  await createSchedule(db34, sched34(9, 'A の追加'));                  // この端末で変えた（上げていない）
  const remote34 = `${require('node:os').tmpdir()}/verify-db-066-${Date.now()}.db`;
  require('node:fs').rmSync(remote34, { force: true });
  const other34 = makeDb();
  await migrateDbIfNeeded(other34);
  await upsertAppSetting(other34, '@codeflash_fsrs_retention', '0.97');
  await upsertAppSetting(other34, '@codeflash_theme', 'dark');          // この端末は上げ済みの値＝相手の値を採る
  await createSchedule(other34, sched34(21, 'B の夜'));
  await createDeck(other34, { name: 'B のデッキ', description: '', language: 'ja' });
  other34.raw.exec(`VACUUM INTO '${remote34}'`);
  const st34 = async () => (await db34.getFirstAsync('SELECT localVersion, dataVersion FROM sync_state WHERE id = 1')) as { localVersion: number; dataVersion: number };
  const r34 = await replaceLocalDataFromDownloadedDb(db34, remote34, { keepPendingSettings: true });
  const set34 = await getAppSettings(db34);
  eq('上げていない設定はこの端末の値のまま', set34.get('@codeflash_fsrs_retention'), '0.85');
  eq('上げ済みの設定は相手の値になる', set34.get('@codeflash_theme'), 'dark');
  eq('上げていないスケジュールはこの端末のもの（丸ごと）', (await getAllSchedules(db34)).map((x: { label: string }) => x.label), ['A の朝', 'A の追加']);
  eq('設定以外（デッキ）は相手の版', (await getAllDecks(db34)).map((d: { name: string }) => d.name), ['B のデッキ']);
  eq('書き戻したものには印が付き直る（次の同期で上がる）', (await getPendingKeys(db34)).sort(), ['@codeflash_fsrs_retention', PENDING_SCHEDULES_KEY].sort());
  const after34 = await st34();
  check('返す番号は書き戻す前＝書き戻しのぶん localVersion が先へ進んでいる（次の同期で上がる）', after34.localVersion > r34.version);
  eq('書き戻しでは dataVersion は進まない', after34.dataVersion, r34.dataVersion);

  // 書き戻しで相手と同じ値になるなら書かない（印も残らない）
  const db34s = makeDb();
  await migrateDbIfNeeded(db34s);
  await upsertAppSetting(db34s, '@codeflash_theme', 'dark');
  await replaceLocalDataFromDownloadedDb(db34s, remote34, { keepPendingSettings: true });
  eq('相手と同じ値なら書き戻さない＝印も残らない', await getPendingKeys(db34s), []);

  // 自動バックアップからの「すべて置き換え」（keepPendingSettings なし）は書き戻さず、印も消す
  const db34r = makeDb();
  await migrateDbIfNeeded(db34r);
  await upsertAppSetting(db34r, '@codeflash_fsrs_retention', '0.85');
  await replaceLocalDataFromDownloadedDb(db34r, remote34);
  eq('すべて置き換え：バックアップの値になる', (await getAppSettings(db34r)).get('@codeflash_fsrs_retention'), '0.97');
  eq('すべて置き換え：印は残らない', await getPendingKeys(db34r), []);
  require('node:fs').rmSync(remote34, { force: true });

  // 「設定の同期」で項目を OFF にしたら、その項目の印を消す（OFF の端末は書き戻さない）
  await clearPendingForKeys(db34, [PENDING_SCHEDULES_KEY]);
  eq('OFF にした項目の印だけ消える', await getPendingKeys(db34), ['@codeflash_fsrs_retention']);


  // ===========================================================================
  console.log('\n[T35] 066 Phase 3・向きの判定と「データが更新されました」の判定材料');
  // ===========================================================================
  // 前回の同期：localVersion 10・dataVersion 5。相手に新しい版（時刻 1000）がある
  const remote35 = { exists: true, meta: { updatedAt: 1000, deviceId: 'B', schemaVersion: 1 } };
  const dir35 = (local: object) => decideDirection('auto', remote35, local, 1, 10, 900, 'A:900', 5);
  eq('設定だけ変えた（dataVersion が同じ）端末は、変更の時刻が新しくても download（相手の作業を上書きしない＝問題3）',
    dir35({ version: 11, changedAt: 2000, dataVersion: 5, dataChangedAt: 500 }), 'download');
  eq('両方にカードの変更：この端末の作業の時刻（dataChangedAt）が古ければ download（後から変えた設定の時刻では勝たない）',
    dir35({ version: 12, changedAt: 2000, dataVersion: 6, dataChangedAt: 950 }), 'download');
  eq('両方にカードの変更：この端末の作業のほうが新しければ upload',
    dir35({ version: 12, changedAt: 2000, dataVersion: 6, dataChangedAt: 1500 }), 'upload');
  eq('相手に新しい版が無く、設定だけ変えた → upload（設定を上げる）',
    decideDirection('auto', remote35, { version: 11, changedAt: 2000, dataVersion: 5, dataChangedAt: 500 }, 1, 10, 1000, 'B:1000', 5), 'upload');
  eq('バックグラウンドのアップロードは今までどおり（相手に新しい版があれば何もしない）',
    decideDirection('background-upload', remote35, { version: 11, changedAt: 2000, dataVersion: 5, dataChangedAt: 500 }, 1, 10, 900, 'A:900', 5), null);

  const marks35 = { lastSyncedVersion: 10, lastDownloadedVersion: 8, lastSyncedDataVersion: 5, lastDownloadedDataVersion: 4 };
  eq('設定だけ変えた：作業なし（案内を出さない）', localWorkSince({ version: 11, changedAt: 0, dataVersion: 4, dataChangedAt: 0 }, marks35), { sinceDownload: false, sinceSync: false });
  eq('ダウンロードの後にカードを変え、上げ済み：ダウンロード以降の作業あり・上げていない作業なし',
    localWorkSince({ version: 11, changedAt: 0, dataVersion: 5, dataChangedAt: 0 }, marks35), { sinceDownload: true, sinceSync: false });
  eq('カードを変えて上げていない：両方あり', localWorkSince({ version: 12, changedAt: 0, dataVersion: 6, dataChangedAt: 0 }, marks35), { sinceDownload: true, sinceSync: true });
  eq('控えが無い（066 へ更新した直後）：今までどおり localVersion で見る（設定だけでも作業あり）',
    localWorkSince({ version: 11, changedAt: 0, dataVersion: 0, dataChangedAt: 0 }, { ...marks35, lastSyncedDataVersion: null, lastDownloadedDataVersion: null }),
    { sinceDownload: true, sinceSync: true });


  // ===========================================================================
  console.log('\n[T36] 066 Phase 3b・上げる版の時刻を作業の時刻で付ける（X）／上げた設定の印を届いたと分かるまで残す（Y）');
  // ===========================================================================
  const loc36 = (changedAt: number, dataChangedAt: number) => ({ version: 20, changedAt, dataVersion: 9, dataChangedAt });
  eq('X：設定だけ変えて上げる版の時刻は、カードなどの作業の時刻（基準の版より古ければ base+1）',
    uploadVersionTime(loc36(10_050, 9_000), 9_500, 20_000, 9), 9_501);
  eq('X：カードを変えていれば、その時刻', uploadVersionTime(loc36(10_050, 9_800), 9_500, 20_000, 9), 9_800);
  eq('X：066 へ更新してから設定以外を変えていない（dataChangedAt=0）→ base+1', uploadVersionTime(loc36(10_050, 0), 9_500, 20_000, 9), 9_501);
  eq('X：控えが無い（更新直後）→ 今までどおり全部の変更の時刻', uploadVersionTime(loc36(10_050, 9_000), 9_500, 20_000, null), 10_050);
  eq('X：初めて上げる（base=0）→ 今までどおり（1970 年にしない）', uploadVersionTime(loc36(10_050, 9_000), 0, 20_000, 9), 10_050);
  eq('X：未来の時刻は now で頭打ち（時計のずれの備えは今までどおり）', uploadVersionTime(loc36(99_999, 99_999), 9_500, 20_000, 9), 20_000);

  // 逆向きのケース：iPhone が 10:05 に設定だけ変えて上げた版（X で時刻は base+1）と、iPad の 10:00 のカード編集
  const iphoneVer36 = uploadVersionTime(loc36(1005, 800), 900, 2000, 9);  // iPhone の作業は 800・追いついた版は 900
  const ipadDir36 = decideDirection('auto', { exists: true, meta: { updatedAt: iphoneVer36, deviceId: 'iPhone', schemaVersion: 1 } },
    { version: 30, changedAt: 1000, dataVersion: 12, dataChangedAt: 1000 }, 1, 29, 900, 'iPhone:900', 11);
  eq('逆向きのケース：iPad の 10:00 のカード編集は、iPhone の設定だけの版（時刻は 10:05 ではない）に負けない＝upload', ipadDir36, 'upload');

  // Y：届いたかの判定
  const ent36 = [{ updatedAt: 100, seq: 3 }, { updatedAt: 200, seq: 7 }, { updatedAt: 300, seq: 9 }];
  eq('Y：相手の版が 200 をもとに → 200 まで届いた（印は 7 まで消す・300 は残す）',
    confirmedUploadedPending(ent36, { updatedAt: 250, deviceId: 'B', schemaVersion: 1, baseUpdatedAt: 200 }, 'A'), { seq: 7, rest: [{ updatedAt: 300, seq: 9 }] });
  eq('Y：相手が自分の版を見ないまま上げた（もとが 50）→ 届いていない＝印を残して書き戻す',
    confirmedUploadedPending(ent36, { updatedAt: 250, deviceId: 'B', schemaVersion: 1, baseUpdatedAt: 50 }, 'A'), null);
  eq('Y：印の無い版（古いアプリ）→ 届いていない扱い', confirmedUploadedPending(ent36, { updatedAt: 250, deviceId: 'B', schemaVersion: 1 }, 'A'), null);
  eq('Y：自分の上げた版そのものを取り込む → そこまで届いている',
    confirmedUploadedPending(ent36, { updatedAt: 300, deviceId: 'A', schemaVersion: 1, baseUpdatedAt: 200 }, 'A'), { seq: 9, rest: [] });
  eq('Y：同じ時刻でも別の端末の版そのものは「自分の版」ではない',
    confirmedUploadedPending(ent36, { updatedAt: 300, deviceId: 'B', schemaVersion: 1, baseUpdatedAt: 50 }, 'A'), null);

  // ===========================================================================
  console.log('\n[T37] 067 Phase 1・ゴミ箱（移す・戻す・期限切れ・完全に削除・画像の参照・同期）');
  // ===========================================================================
  const db37 = makeDb();
  await migrateDbIfNeeded(db37);
  const st37 = async () => (await db37.getFirstAsync('SELECT localVersion, dataVersion FROM sync_state WHERE id = 1')) as
    { localVersion: number; dataVersion: number };
  const n37 = async (sql: string, p: unknown[] = []) => ((await db37.getFirstAsync(sql, p)) as { n: number }).n;
  const img37 = (name: string) => JSON.stringify([{ type: 'image', uri: `local://images/${name}` }]);
  const deckA_37 = await createDeck(db37, { name: 'A', description: '', language: 'ja' });
  const deckB_37 = await createDeck(db37, { name: 'B', description: '', language: 'ja' });
  const c1_37 = await createCard(db37, { deckId: deckA_37.id, frontContent: [{ type: 'image', uri: 'local://images/shared.png' }], backContent: [], memoContent: [] });
  const c2_37 = await createCard(db37, { deckId: deckA_37.id, frontContent: [{ type: 'text', content: '二枚目' }], backContent: [], memoContent: [] });
  // c3_37＝c1_37 の複製（同じ画像ファイルを指す＝duplicateCard と同じ形）
  const c3_37 = await createCard(db37, { deckId: deckA_37.id, frontContent: [{ type: 'image', uri: 'local://images/shared.png' }], backContent: [], memoContent: [] });
  const tag37 = await createTag(db37, { name: 'T', color: '#ff0000' });
  await addTagToCard(db37, c1_37.id, tag37.id);
  await db37.runAsync("INSERT INTO reviews (cardId, nextReviewDate, lastReviewDate, fsrsState) VALUES (?, '2026-11-20T00:00:00.000Z', '2026-11-10T00:00:00.000Z', 2)", [c1_37.id]);
  await db37.runAsync("INSERT INTO review_logs (cardId, reviewedDate) VALUES (?, '2026-11-10'), (?, '2026-11-11')", [c1_37.id, c1_37.id]);
  await db37.runAsync("INSERT INTO grade_logs (cardId, grade, reviewedAt) VALUES (?, 2, '2026-11-10T00:00:00.000Z'), (?, 3, '2026-11-11T00:00:00.000Z')", [c1_37.id, c1_37.id]);
  const order1_37 = ((await db37.getFirstAsync('SELECT sortOrder FROM cards WHERE id = ?', [c1_37.id])) as { sortOrder: number }).sortOrder;

  // --- カードをゴミ箱へ ---
  const s37a = await st37();
  await deleteCard(db37, c1_37.id, deckA_37.id);
  const s37b = await st37();
  eq('カードを削除するとゴミ箱に1行・一覧から消える', [await countTrash(db37), await n37('SELECT COUNT(*) n FROM cards WHERE id = ?', [c1_37.id])], [{ decks: 0, cards: 1 }, 0]);
  eq('学習の記録・タグ・本文も一覧のテーブルから消える',
    [await n37('SELECT COUNT(*) n FROM reviews WHERE cardId = ?', [c1_37.id]), await n37('SELECT COUNT(*) n FROM review_logs WHERE cardId = ?', [c1_37.id]),
     await n37('SELECT COUNT(*) n FROM grade_logs WHERE cardId = ?', [c1_37.id]), await n37('SELECT COUNT(*) n FROM card_tags WHERE cardId = ?', [c1_37.id]),
     await n37('SELECT COUNT(*) n FROM card_contents WHERE cardId = ?', [c1_37.id])], [0, 0, 0, 0, 0]);
  eq('デッキの cardCount を数え直す', (await getDeckById(db37, deckA_37.id))?.cardCount, 2);
  check('ゴミ箱へ移すのは作業として数えられる（localVersion・dataVersion が進む）', s37b.localVersion > s37a.localVersion && s37b.dataVersion > s37a.dataVersion);
  const items37 = await listTrash(db37);
  eq('一覧の行：元のデッキ名・表面の本文・期限（7日後）',
    [items37[0].kind, items37[0].itemId, items37[0].deckName, items37[0].display.frontContent,
     Date.parse(items37[0].expiresAt) - Date.parse(items37[0].deletedAt)],
    ['card', c1_37.id, 'A', img37('shared.png'), TRASH_RETENTION_DAYS * 86400000]);
  check('ゴミ箱のカードの画像は参照として数える（起動時の掃除で消えない）', (await getReferencedImageFilenames(db37)).has('shared.png'));

  // --- 戻す（学習の記録ごと・元の位置） ---
  const s37c = await st37();
  const r37 = await restoreFromTrash(db37, [{ trashId: items37[0].id }]);
  eq('戻した結果', r37, { restoredCards: 1, skippedCards: 0, restoredDecks: 0 });
  eq('学習の記録・タグ・本文が元どおり',
    [await n37('SELECT COUNT(*) n FROM reviews WHERE cardId = ? AND fsrsState = 2', [c1_37.id]), await n37('SELECT COUNT(*) n FROM review_logs WHERE cardId = ?', [c1_37.id]),
     await n37('SELECT COUNT(*) n FROM grade_logs WHERE cardId = ?', [c1_37.id]), await n37('SELECT COUNT(*) n FROM card_tags WHERE cardId = ?', [c1_37.id]),
     (await db37.getFirstAsync('SELECT frontContent FROM card_contents WHERE cardId = ?', [c1_37.id]) as { frontContent: string }).frontContent],
    [1, 2, 2, 1, img37('shared.png')]);
  eq('元の並び順（番号が空いていた）・cardCount・ゴミ箱は空',
    [((await db37.getFirstAsync('SELECT sortOrder FROM cards WHERE id = ?', [c1_37.id])) as { sortOrder: number }).sortOrder,
     (await getDeckById(db37, deckA_37.id))?.cardCount, await countTrash(db37)],
    [order1_37, 3, { decks: 0, cards: 0 }]);
  check('戻すのも作業として数えられる', (await st37()).dataVersion > s37c.dataVersion);

  // --- 並び順が埋まっていたら末尾・タグが消えていたら紐付けだけ飛ばす ---
  await deleteCard(db37, c1_37.id, deckA_37.id);
  await updateCardSortOrders(db37, [c3_37.id, c2_37.id]); // 0,1 に振り直す
  await db37.runAsync('UPDATE cards SET sortOrder = ? WHERE id = ?', [order1_37, c2_37.id]); // 元の番号を埋める
  await deleteTag(db37, tag37.id);
  await restoreFromTrash(db37, [{ trashId: (await listTrash(db37))[0].id }]);
  const max37 = ((await db37.getFirstAsync('SELECT MAX(sortOrder) m FROM cards WHERE deckId = ? AND id != ?', [deckA_37.id, c1_37.id])) as { m: number }).m;
  eq('元の番号が埋まっていたら末尾・消えたタグの紐付けは戻さない',
    [((await db37.getFirstAsync('SELECT sortOrder FROM cards WHERE id = ?', [c1_37.id])) as { sortOrder: number }).sortOrder,
     await n37('SELECT COUNT(*) n FROM card_tags WHERE cardId = ?', [c1_37.id])], [max37 + 1, 0]);

  // --- 複製と画像を共有していても、削除で画像ファイルを消さない（今までの不具合）---
  fsFiles['/doc/images/shared.png'] = 'png';
  await deleteCard(db37, c3_37.id, deckA_37.id);
  check('カードを削除しても画像ファイルは消さない（複製と共有している）', '/doc/images/shared.png' in fsFiles);
  delete fsFiles['/doc/images/shared.png'];

  // --- 別のデッキへ戻す ---
  const c3Trash_37 = (await listTrash(db37, 'card')).find((i: { itemId: string }) => i.itemId === c3_37.id)!;
  await restoreFromTrash(db37, [{ trashId: c3Trash_37.id, targetDeckId: deckB_37.id }]);
  eq('別のデッキへ戻す＝そのデッキの末尾・両方のデッキの cardCount',
    [((await db37.getFirstAsync('SELECT deckId FROM cards WHERE id = ?', [c3_37.id])) as { deckId: string }).deckId,
     (await getDeckById(db37, deckB_37.id))?.cardCount, (await getDeckById(db37, deckA_37.id))?.cardCount],
    [deckB_37.id, 1, 2]);

  // --- 元のデッキの状態（B）：カードだけ先に消し、後でデッキも消す ---
  await deleteCard(db37, c2_37.id, deckA_37.id);
  eq('元のデッキが一覧にある', await getTrashDeckState(db37, deckA_37.id), { state: 'live' });
  await deleteDecksBulk(db37, [deckA_37.id]);
  const deckTrash37 = (await listTrash(db37, 'deck'))[0];
  eq('デッキの行：配下のカードの枚数・デッキ名', [deckTrash37.itemId, deckTrash37.cardCount, deckTrash37.display.name], [deckA_37.id, 1, 'A']);
  eq('元のデッキもゴミ箱にある', await getTrashDeckState(db37, deckA_37.id), { state: 'trash', trashId: deckTrash37.id });
  eq('デッキを消すと一覧から配下ごと消える', [await n37('SELECT COUNT(*) n FROM decks WHERE id = ?', [deckA_37.id]), await n37('SELECT COUNT(*) n FROM cards WHERE deckId = ?', [deckA_37.id])], [0, 0]);
  const c2Trash_37 = (await listTrash(db37, 'card')).find((i: { itemId: string }) => i.itemId === c2_37.id)!;
  let threw37 = false;
  const before37 = await st37();
  try { await restoreFromTrash(db37, [{ trashId: c2Trash_37.id }]); } catch (e) { threw37 = e instanceof TrashTargetDeckMissingError; }
  check('戻す先のデッキが無ければエラー（何も書かない）', threw37 && JSON.stringify(await st37()) === JSON.stringify(before37));
  const r37b = await restoreFromTrash(db37, [{ trashId: c2Trash_37.id }, { trashId: deckTrash37.id }]);
  eq('［デッキも戻す］＝デッキとカードを一緒に渡せる（デッキが先に戻る）', r37b, { restoredCards: 2, skippedCards: 0, restoredDecks: 1 });
  eq('デッキの cardCount・ゴミ箱は空', [(await getDeckById(db37, deckA_37.id))?.cardCount, await countTrash(db37)], [2, { decks: 0, cards: 0 }]);

  // --- C：同じ id が既にあれば丸ごと飛ばす ---
  await deleteCard(db37, c2_37.id, deckA_37.id);
  await db37.runAsync("INSERT INTO cards (id, deckId, sortOrder, createdAt, updatedAt) VALUES (?, ?, 99, '2026-11-22', '2026-11-22')", [c2_37.id, deckA_37.id]);
  await db37.runAsync("INSERT INTO card_contents (cardId, frontContent) VALUES (?, '[\"いまの本文\"]')", [c2_37.id]);
  const r37c = await restoreFromTrash(db37, [{ trashId: (await listTrash(db37))[0].id }]);
  eq('既にあるカードは飛ばす・今の本文は触らない・ゴミ箱からは外す',
    [r37c, ((await db37.getFirstAsync('SELECT frontContent FROM card_contents WHERE cardId = ?', [c2_37.id])) as { frontContent: string }).frontContent, await countTrash(db37)],
    [{ restoredCards: 0, skippedCards: 1, restoredDecks: 0 }, '["いまの本文"]', { decks: 0, cards: 0 }]);
  // デッキが既にあるとき：設定は今のまま・無いカードだけ足す
  await deleteDecksBulk(db37, [deckA_37.id]);
  const dTrash37 = (await listTrash(db37, 'deck'))[0];
  await db37.runAsync("INSERT INTO decks (id, name, description, language, cardCount, sortOrder, createdAt, updatedAt) VALUES (?, 'いまのA', '', 'ja', 0, 50, '2026-11-22', '2026-11-22')", [deckA_37.id]);
  await db37.runAsync("INSERT INTO cards (id, deckId, sortOrder, createdAt, updatedAt) VALUES (?, ?, 0, '2026-11-22', '2026-11-22')", [c1_37.id, deckA_37.id]);
  const r37d = await restoreFromTrash(db37, [{ trashId: dTrash37.id }]);
  eq('デッキが既にある＝名前は今のまま・無いカード（c2_37）だけ足す',
    [r37d, (await getDeckById(db37, deckA_37.id))?.name, (await getDeckById(db37, deckA_37.id))?.cardCount],
    [{ restoredCards: 1, skippedCards: 1, restoredDecks: 0 }, 'いまのA', 2]);

  // --- 期限切れの掃除（作業に数えない）・手で完全に削除（作業に数える）---
  const now37 = new Date('2026-11-22T12:00:00.000Z');
  await deleteCardsBulk(db37, [c1_37.id, c2_37.id], deckA_37.id, );
  await db37.runAsync('UPDATE trash SET deletedAt = ? WHERE itemId = ?', [new Date(now37.getTime() - 7 * 86400000 - 1).toISOString(), c1_37.id]);
  await db37.runAsync('UPDATE trash SET deletedAt = ? WHERE itemId = ?', [new Date(now37.getTime() - 7 * 86400000 + 60000).toISOString(), c2_37.id]);
  const s37d = await st37();
  eq('7日を過ぎたものだけ消す', await purgeExpiredTrash(db37, now37), 1);
  eq('残ったのは期限前のもの', (await listTrash(db37)).map((i: { itemId: string }) => i.itemId), [c2_37.id]);
  eq('期限切れの掃除は作業に数えない（番号が動かない）', await st37(), s37d);
  check('期限切れで消えても、一覧のカード（別のデッキへ戻した複製 c3）が同じ画像を使っていれば参照に残る',
    (await getReferencedImageFilenames(db37)).has('shared.png'));
  await db37.runAsync("UPDATE card_contents SET frontContent = '[]' WHERE cardId = ?", [c3_37.id]);
  check('どこからも使われなくなった画像は参照から外れる（起動時の掃除で消える）', !(await getReferencedImageFilenames(db37)).has('shared.png'));
  await deleteTrashPermanently(db37, [(await listTrash(db37))[0].id]);
  const s37e = await st37();
  check('手で完全に削除＝作業に数える（localVersion・dataVersion が進む）', s37e.localVersion > s37d.localVersion && s37e.dataVersion > s37d.dataVersion);
  eq('ゴミ箱は空', await countTrash(db37), { decks: 0, cards: 0 });

  // --- 同期：入れ替えでゴミ箱も相手の中身に・古い版（trash 無し）なら空 ---
  check('trash は入れ替えるテーブルにあり、変更の追跡には無い', SYNC_TABLES.includes('trash') && !SYNC_TRACKED_TABLES.includes('trash'));
  const remote37 = `${require('node:os').tmpdir()}/verify-db-trash-${Date.now()}.db`;
  require('node:fs').rmSync(remote37, { force: true });
  const other37 = makeDb();
  await migrateDbIfNeeded(other37);
  const od37 = await createDeck(other37, { name: '相手', description: '', language: 'ja' });
  const oc37 = await createCard(other37, { deckId: od37.id, frontContent: [], backContent: [], memoContent: [] });
  await deleteCard(other37, oc37.id, od37.id);
  other37.raw.exec(`VACUUM INTO '${remote37}'`);
  await replaceLocalDataFromDownloadedDb(db37, remote37);
  eq('入れ替えでゴミ箱も相手の中身になる', (await listTrash(db37)).map((i: { itemId: string }) => i.itemId), [oc37.id]);
  require('node:fs').rmSync(remote37, { force: true });
  const old37 = `${require('node:os').tmpdir()}/verify-db-trash-old-${Date.now()}.db`;
  require('node:fs').rmSync(old37, { force: true });
  const oldDb37 = makeDb();
  await migrateDbIfNeeded(oldDb37);
  oldDb37.raw.exec('DROP TABLE trash');
  oldDb37.raw.exec(`VACUUM INTO '${old37}'`);
  await replaceLocalDataFromDownloadedDb(db37, old37);
  eq('trash の無い版（古いアプリ）を取り込むとゴミ箱は空（落ちない）', await countTrash(db37), { decks: 0, cards: 0 });
  require('node:fs').rmSync(old37, { force: true });

  // --- 古いバックアップ（trash 無し）でも画像の参照集計は落ちない ---
  const bk37 = makeDb();
  await migrateDbIfNeeded(bk37);
  bk37.raw.exec('DROP TABLE trash');
  check('trash の無い DB でも参照集計が動く', (await getReferencedImageFilenames(bk37)) instanceof Set);

  // ===========================================================================
  console.log('\n[T38] 067 Phase 3・期限切れの掃除は同期の向き・案内の判定を変えない／復元画面はゴミ箱を数えない');
  // ===========================================================================
  const db38 = makeDb();
  await migrateDbIfNeeded(db38);
  const local38 = async (): Promise<{ version: number; changedAt: number; dataVersion: number; dataChangedAt: number }> => {
    const r = (await db38.getFirstAsync('SELECT localVersion, localChangedAt, dataVersion, dataChangedAt FROM sync_state WHERE id = 1')) as
      { localVersion: number; localChangedAt: number; dataVersion: number; dataChangedAt: number };
    return { version: r.localVersion, changedAt: r.localChangedAt, dataVersion: r.dataVersion, dataChangedAt: r.dataChangedAt };
  };
  const now38 = new Date('2026-11-22T12:00:00.000Z');
  const d38 = await createDeck(db38, { name: 'D38', description: '', language: 'ja' });
  const k38 = await createCard(db38, { deckId: d38.id, frontContent: [], backContent: [], memoContent: [] });
  await deleteCard(db38, k38.id, d38.id);
  await db38.runAsync('UPDATE trash SET deletedAt = ?', [new Date(now38.getTime() - 8 * 86400000).toISOString()]);
  // ここで同期した（上げた＝この版に追いついている）とする
  const synced38 = await local38();
  const marks38 = {
    lastSyncedVersion: synced38.version, lastDownloadedVersion: synced38.version,
    lastSyncedDataVersion: synced38.dataVersion, lastDownloadedDataVersion: synced38.dataVersion,
  };
  eq('期限切れを1件消す', await purgeExpiredTrash(db38, now38), 1);
  const after38 = await local38();
  eq('掃除の後も変更の番号・時刻は同期した時点のまま', after38, synced38);
  const remoteNew38 = { exists: true, meta: { updatedAt: 5000, deviceId: 'B', schemaVersion: 1 } };
  const dir38 = (action: string, remote: object, local: object) =>
    decideDirection(action, remote, local, 1, synced38.version, 1000, 'A:1000', synced38.dataVersion);
  eq('相手に新しい版がある → download（起動しただけの掃除で相手の版を上書きしない）', dir38('auto', remoteNew38, after38), 'download');
  eq('相手に新しい版が無い → 何もしない（掃除だけでは上げない）',
    dir38('auto', { exists: true, meta: { updatedAt: 1000, deviceId: 'A', schemaVersion: 1 } }, after38), null);
  eq('バックグラウンドのアップロードも何もしない',
    dir38('background-upload', { exists: true, meta: { updatedAt: 1000, deviceId: 'A', schemaVersion: 1 } }, after38), null);
  eq('「データが更新されました」の材料：掃除は作業に数えない', localWorkSince(after38, marks38), { sinceDownload: false, sinceSync: false });

  // 対照：手で完全に削除したら作業＝上げる（相手に新しい版があれば LWW）
  const k38b = await createCard(db38, { deckId: d38.id, frontContent: [], backContent: [], memoContent: [] });
  await deleteCard(db38, k38b.id, d38.id);
  const marks38b = { ...marks38 };
  const base38 = await local38();
  marks38b.lastSyncedVersion = base38.version; marks38b.lastDownloadedVersion = base38.version;
  marks38b.lastSyncedDataVersion = base38.dataVersion; marks38b.lastDownloadedDataVersion = base38.dataVersion;
  await deleteTrashPermanently(db38, (await listTrash(db38)).map((i: { id: string }) => i.id));
  const perm38 = await local38();
  eq('対照：手で完全に削除 → 相手に新しい版が無ければ upload',
    decideDirection('auto', { exists: true, meta: { updatedAt: 1000, deviceId: 'A', schemaVersion: 1 } }, perm38, 1, base38.version, 1000, 'A:1000', base38.dataVersion), 'upload');
  eq('対照：手で完全に削除は作業に数える', localWorkSince(perm38, marks38b), { sinceDownload: true, sinceSync: true });

  // ダウンロードの入れ替えの直後の掃除（syncEngine と同じ順）も番号を動かさない
  const remote38 = `${require('node:os').tmpdir()}/verify-db-trash38-${Date.now()}.db`;
  require('node:fs').rmSync(remote38, { force: true });
  const other38 = makeDb();
  await migrateDbIfNeeded(other38);
  const od38 = await createDeck(other38, { name: '相手38', description: '', language: 'ja' });
  const oc38 = await createCard(other38, { deckId: od38.id, frontContent: [], backContent: [], memoContent: [] });
  const oc38b = await createCard(other38, { deckId: od38.id, frontContent: [], backContent: [], memoContent: [] });
  await deleteCardsBulk(other38, [oc38.id, oc38b.id], od38.id);
  await other38.runAsync('UPDATE trash SET deletedAt = ? WHERE itemId = ?', [new Date(now38.getTime() - 8 * 86400000).toISOString(), oc38.id]);
  await other38.runAsync('UPDATE trash SET deletedAt = ? WHERE itemId = ?', [new Date(now38.getTime() - 2 * 86400000).toISOString(), oc38b.id]);
  other38.raw.exec(`VACUUM INTO '${remote38}'`);
  await replaceLocalDataFromDownloadedDb(db38, remote38);
  const replaced38 = await local38();
  eq('入れ替えの直後の掃除：期限切れ（相手の時点では残っていた）だけ消える', await purgeExpiredTrash(db38, now38), 1);
  eq('期限前のものはゴミ箱に残る（「すべて置き換え」でも同じ＝期限は今で判定）',
    (await listTrash(db38)).map((i: { itemId: string }) => i.itemId), [oc38b.id]);
  eq('入れ替えの直後の掃除も番号を動かさない', await local38(), replaced38);
  require('node:fs').rmSync(remote38, { force: true });

  // E：復元画面（デッキごとの差分・すべて置き換えの差分）はゴミ箱を数えない
  const db38e = makeDb();
  await migrateDbIfNeeded(db38e);
  const de38 = await createDeck(db38e, { name: '残る', description: '', language: 'ja' });
  await createCard(db38e, { deckId: de38.id, frontContent: [], backContent: [], memoContent: [] });
  const gone38 = await createDeck(db38e, { name: '消した', description: '', language: 'ja' });
  await createCard(db38e, { deckId: gone38.id, frontContent: [], backContent: [], memoContent: [] });
  await deleteDecksBulk(db38e, [gone38.id]);
  const bk38 = `${require('node:os').tmpdir()}/verify-db-trash38bk-${Date.now()}.db`;
  require('node:fs').rmSync(bk38, { force: true });
  db38e.raw.exec(`VACUUM INTO '${bk38}'`);
  // バックアップの後にゴミ箱だけ変える（完全に削除＝一覧のデータは同じ）
  await deleteTrashPermanently(db38e, (await listTrash(db38e)).map((i: { id: string }) => i.id));
  const decks38 = await listDecksInBackup(db38e, bk38);
  eq('デッキごとの一覧に、バックアップのゴミ箱にあるデッキは出ない', decks38.map((d: { name: string }) => d.name), ['残る']);
  const rep38 = await inspectBackupReplace(db38e, bk38);
  eq('ゴミ箱だけ違うなら、すべて置き換えの差分は両方向とも 0', [
    rep38.restore.decks, rep38.restore.cards, rep38.restore.contents, rep38.restore.reviews, rep38.restore.logs, rep38.restore.tags,
    rep38.lose.decks, rep38.lose.cards, rep38.lose.contents, rep38.lose.reviews, rep38.lose.logs, rep38.lose.tags,
  ], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  require('node:fs').rmSync(bk38, { force: true });

  // ===========================================================================
  console.log('\n[T39] 068 Phase 1・複数デッキをまとめて追加・上書き／評価の記録の取り込み');
  // ===========================================================================
  const tmp39 = (n: string) => `${require('node:os').tmpdir()}/verify-db-39${n}-${Date.now()}.db`;
  const snap39 = (d: any, n: string) => {
    const p = tmp39(n);
    require('node:fs').rmSync(p, { force: true });
    d.raw.exec(`VACUUM INTO '${p}'`);
    return p;
  };
  const empty39 = { frontContent: [], backContent: [], memoContent: [] };
  const n39 = async (d: any, sql: string, args: unknown[] = []) => (await d.getFirstAsync(sql, args)).n as number;
  // 共通の出発点（2台が同期し終えた状態）：デッキ A・B・C にカード2枚ずつ＋評価の記録1件
  const base39 = makeDb();
  await migrateDbIfNeeded(base39);
  const decks39: string[] = [];
  const cards39: string[][] = [];
  for (const name of ['A', 'B', 'C']) {
    const d = await createDeck(base39, { name, description: '', language: 'ja' });
    decks39.push(d.id);
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) ids.push((await createCard(base39, { deckId: d.id, ...empty39 })).id);
    cards39.push(ids);
  }
  // 時刻を過去に固定する（この後の編集・学習が必ず新しくなるように）
  await base39.execAsync("UPDATE decks SET updatedAt = '2026-11-01T00:00:00.000Z'; UPDATE cards SET updatedAt = '2026-11-01T00:00:00.000Z';");
  const study39 = async (d: any, cardId: string, at: string, grade: number) => {
    await d.runAsync('DELETE FROM reviews WHERE cardId = ?', [cardId]);
    await d.runAsync(
      "INSERT INTO reviews (cardId, easeFactor, interval, repetitions, nextReviewDate, lastReviewDate) VALUES (?, 2.5, 1, 1, '2026-12-01', ?)",
      [cardId, at]
    );
    await d.runAsync('INSERT OR IGNORE INTO review_logs (cardId, reviewedDate) VALUES (?, ?)', [cardId, at.slice(0, 10)]);
    await d.runAsync('INSERT INTO grade_logs (cardId, grade, reviewedAt, responseTimeMs) VALUES (?, ?, ?, 1000)', [cardId, grade, at]);
  };
  await study39(base39, cards39[0][0], '2026-11-05T03:00:00.000Z', 2);
  const common39 = snap39(base39, 'common');
  const open39 = async (path: string) => {
    const d = makeDb();
    await migrateDbIfNeeded(d);
    await replaceLocalDataFromDownloadedDb(d, path);
    return d;
  };
  /** この端末（負けた側）の作業：A の1枚目・B の1枚目を学習、C の2枚目を B へ移す、A に1枚足す */
  const mine39 = await open39(common39);
  await study39(mine39, cards39[0][1], '2026-11-10T03:00:00.000Z', 3);
  await study39(mine39, cards39[1][0], '2026-11-10T03:05:00.000Z', 0);
  await moveCardsToDeck(mine39, [cards39[2][1]], decks39[2], decks39[1]);
  const added39 = await createCard(mine39, { deckId: decks39[0], ...empty39 });
  const backup39 = snap39(mine39, 'mine');
  /** 相手の端末の作業（＝今のデータ）：B の2枚目・C の1枚目を学習 */
  const remote39p = await (async () => {
    const r = await open39(common39);
    await study39(r, cards39[1][1], '2026-11-10T04:00:00.000Z', 1);
    await study39(r, cards39[2][0], '2026-11-10T04:05:00.000Z', 2);
    return snap39(r, 'remote');
  })();
  // 前提：番号がぶつかっている（この端末と相手で、別のカードの記録が同じ id）
  eq('前提：2台の記録の番号がぶつかっている', [
    await n39(mine39, 'SELECT id n FROM grade_logs WHERE cardId = ?', [cards39[0][1]]),
    await n39(mine39, 'SELECT id n FROM grade_logs WHERE cardId = ?', [cards39[1][0]]),
  ], await (async () => {
    const r = await open39(remote39p);
    return [
      await n39(r, 'SELECT id n FROM grade_logs WHERE cardId = ?', [cards39[1][1]]),
      await n39(r, 'SELECT id n FROM grade_logs WHERE cardId = ?', [cards39[2][0]]),
    ];
  })());

  const dump39 = async (d: any) => ({
    decks: await d.getAllAsync('SELECT id, name, cardCount, sortOrder, updatedAt FROM decks ORDER BY id'),
    cards: await d.getAllAsync('SELECT id, deckId, sortOrder, updatedAt FROM cards ORDER BY id'),
    reviews: await d.getAllAsync('SELECT cardId, lastReviewDate FROM reviews ORDER BY cardId'),
    logs: await d.getAllAsync('SELECT cardId, reviewedDate FROM review_logs ORDER BY cardId, reviewedDate'),
    grades: await d.getAllAsync('SELECT cardId, grade, reviewedAt, responseTimeMs FROM grade_logs ORDER BY cardId, reviewedAt'),
  });
  const same39d = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const bulk39 = await open39(remote39p);
  await mergeDecksFromBackup(bulk39, backup39, [decks39[0], decks39[1]]);
  const one39 = await open39(remote39p);
  await mergeDecksFromBackup(one39, backup39, [decks39[0]]);
  await mergeDecksFromBackup(one39, backup39, [decks39[1]]);
  const bulkDump39 = await dump39(bulk39);
  check('まとめて取り込んだ結果が、1つずつ取り込んだ結果と同じ', same39d(bulkDump39, await dump39(one39)));
  eq('両方の端末の評価の記録がすべて残る（番号がぶつかっても捨てられない＝⑥）',
    (await bulk39.getAllAsync('SELECT cardId, grade FROM grade_logs ORDER BY reviewedAt')).map((g: any) => `${g.cardId}:${g.grade}`),
    [`${cards39[0][0]}:2`, `${cards39[0][1]}:3`, `${cards39[1][0]}:0`, `${cards39[1][1]}:1`, `${cards39[2][0]}:2`]);
  eq('この端末で足したカードも、相手の学習も残る', [
    await n39(bulk39, 'SELECT COUNT(*) n FROM cards WHERE id = ?', [added39.id]),
    await n39(bulk39, 'SELECT COUNT(*) n FROM reviews'),
  ], [1, 5]);
  eq('デッキ間で移動したカード：移動先と、選んでいない移動元の枚数も合う（⑤）',
    bulkDump39.decks.map((d: any) => [d.id, d.cardCount]).sort(),
    [[decks39[0], 3], [decks39[1], 3], [decks39[2], 1]].sort());
  // 選ばなかったデッキは変わらない
  const only39 = await open39(remote39p);
  await mergeDecksFromBackup(only39, backup39, [decks39[0]]);
  eq('選ばなかったデッキ（B）の学習は取り込まない', [
    await n39(only39, 'SELECT COUNT(*) n FROM reviews WHERE cardId = ?', [cards39[1][0]]),
    await n39(only39, 'SELECT COUNT(*) n FROM grade_logs WHERE cardId = ?', [cards39[1][0]]),
  ], [0, 0]);
  eq('選ばなかったデッキの枚数も変わらない', (await only39.getAllAsync('SELECT id, cardCount FROM decks')).filter((d: any) => d.id !== decks39[0]).map((d: any) => d.cardCount), [2, 2]);
  // もう一度取り込んでも増えない・書かない
  const ver39 = async (d: any) => n39(d, 'SELECT localVersion n FROM sync_state WHERE id = 1');
  await mergeDecksFromBackup(bulk39, backup39, [decks39[0], decks39[1]]);
  check('もう一度取り込んでも同じ（記録が増えない）', same39d(await dump39(bulk39), bulkDump39));
  const gid39 = (await bulk39.getAllAsync('SELECT id FROM grade_logs ORDER BY id')).map((r: any) => r.id);
  await mergeDecksFromBackup(bulk39, backup39, [decks39[0], decks39[1]]);
  eq('もう一度取り込んでも評価の記録を書き直さない（番号が変わらない）', (await bulk39.getAllAsync('SELECT id FROM grade_logs ORDER BY id')).map((r: any) => r.id), gid39);
  const vEmpty39 = await ver39(bulk39);
  await mergeDecksFromBackup(bulk39, backup39, []);
  eq('1つも選んでいなければ何もしない', await ver39(bulk39), vEmpty39);
  // cardCount は値が変わるデッキだけ書く
  const decksWrites39 = makeDb();
  await migrateDbIfNeeded(decksWrites39);
  await replaceLocalDataFromDownloadedDb(decksWrites39, remote39p);
  decksWrites39.raw.exec('CREATE TEMP TABLE dw (id TEXT); CREATE TEMP TRIGGER dwt AFTER UPDATE ON main.decks BEGIN INSERT INTO dw VALUES (NEW.id); END;');
  await mergeDecksFromBackup(decksWrites39, remote39p, [decks39[0]]);
  eq('枚数の変わらないデッキは書かない', await n39(decksWrites39, 'SELECT COUNT(*) n FROM temp.dw'), 0);

  // 途中で失敗したら全部元に戻る
  const fail39 = await open39(remote39p);
  const before39 = await dump39(fail39);
  fail39.raw.exec(`CREATE TEMP TRIGGER f39 BEFORE INSERT ON main.grade_logs WHEN NEW.cardId = '${cards39[1][0]}' BEGIN SELECT RAISE(ABORT, 'boom'); END;`);
  let threw39 = false;
  try { await mergeDecksFromBackup(fail39, backup39, [decks39[0], decks39[1]]); } catch { threw39 = true; }
  check('途中で失敗したら、先に処理したデッキも含めて全部元に戻る', threw39 && same39d(await dump39(fail39), before39));
  fail39.raw.exec('DROP TRIGGER temp.f39');
  await mergeDecksFromBackup(fail39, backup39, [decks39[0], decks39[1]]);
  check('失敗の後でも、もう一度実行できる（DETACH されている）', same39d(await dump39(fail39), bulkDump39));

  // 並び順は選んだデッキだけ
  const ord39 = await open39(remote39p);
  await updateCardSortOrders(ord39, [cards39[0][1], cards39[0][0]]);
  await updateCardSortOrders(ord39, [cards39[1][1], cards39[1][0]]);
  await mergeDecksFromBackup(ord39, backup39, [decks39[0]], { restoreOrder: true });
  const order39 = async (deck: string) => (await ord39.getAllAsync('SELECT id FROM cards WHERE deckId = ? ORDER BY sortOrder', [deck])).map((r: any) => r.id);
  eq('並び順も戻す：選んだデッキ（A）は戻り、選んでいないデッキ（B）は今の並びのまま', [await order39(decks39[0]), await order39(decks39[1])],
    [[cards39[0][0], cards39[0][1], added39.id], [cards39[1][1], cards39[1][0]]]);

  // ⑥：同じカードを同じ日に両方の端末で学習したとき
  const same39 = async (mineAt: string, remoteAt: string) => {
    const m = await open39(common39);
    await study39(m, cards39[0][1], mineAt, 3);
    const p = snap39(m, `same${mineAt.slice(14, 16)}`);
    const r = await open39(common39);
    await study39(r, cards39[0][1], remoteAt, 1);
    await mergeDecksFromBackup(r, p, [decks39[0]]);
    require('node:fs').rmSync(p, { force: true });
    return (await r.getAllAsync('SELECT grade, reviewedAt FROM grade_logs WHERE cardId = ?', [cards39[0][1]])).map((g: any) => `${g.grade}@${g.reviewedAt}`);
  };
  eq('同じ日：この端末の方が新しければ入れ替わる', await same39('2026-11-10T03:30:00.000Z', '2026-11-10T03:00:00.000Z'), ['3@2026-11-10T03:30:00.000Z']);
  eq('同じ日：今のデータの方が新しければそのまま', await same39('2026-11-10T03:10:00.000Z', '2026-11-10T03:40:00.000Z'), ['1@2026-11-10T03:40:00.000Z']);
  // 旧データ：同じ日に複数ある
  const multi39 = await open39(common39);
  await multi39.runAsync("INSERT INTO grade_logs (cardId, grade, reviewedAt) VALUES (?, 0, '2026-11-05T02:00:00.000Z')", [cards39[0][0]]);
  const multiP39 = snap39(multi39, 'multi');
  const multiR39 = await open39(multiP39);
  await mergeDecksFromBackup(multiR39, multiP39, [decks39[0]]);
  eq('旧データで同じ日に複数あっても、勝手にまとめない', await n39(multiR39, 'SELECT COUNT(*) n FROM grade_logs WHERE cardId = ?', [cards39[0][0]]), 2);
  const multiE39 = await open39(multiP39);
  await multiE39.runAsync('DELETE FROM grade_logs');
  await mergeDecksFromBackup(multiE39, multiP39, [decks39[0]]);
  eq('今のデータに無い日なら、複数あるものもそのまま戻る', await n39(multiE39, 'SELECT COUNT(*) n FROM grade_logs WHERE cardId = ?', [cards39[0][0]]), 2);
  // 古いバックアップ（responseTimeMs 列が無い）でも動く
  const oldP39 = snap39(mine39, 'old');
  { const { DatabaseSync } = require('node:sqlite'); const o = new DatabaseSync(oldP39); o.exec('ALTER TABLE grade_logs DROP COLUMN responseTimeMs'); o.close(); }
  const oldR39 = await open39(remote39p);
  await mergeDecksFromBackup(oldR39, oldP39, [decks39[0], decks39[1]]);
  eq('回答時間の列が無い古いバックアップでも取り込める', await n39(oldR39, 'SELECT COUNT(*) n FROM grade_logs'), 5);

  // ⑥：JSON インポートの merge
  const jsonR39 = await open39(remote39p);
  for (const k of Object.keys(fsFiles)) if (k.endsWith('.json')) delete fsFiles[k];
  await exportDatabase(mine39, false);
  const uri39 = Object.keys(fsFiles).find((k) => k.endsWith('.json'))!;
  await importDatabase(jsonR39, uri39, 'merge');
  eq('JSON の merge でも、番号のぶつかる記録が捨てられない', await n39(jsonR39, 'SELECT COUNT(*) n FROM grade_logs'), 5);
  await importDatabase(jsonR39, uri39, 'merge');
  eq('JSON の merge をもう一度しても増えない', await n39(jsonR39, 'SELECT COUNT(*) n FROM grade_logs'), 5);

  // カードの統計の評価の並びは日時順
  const hist39 = await open39(common39);
  await hist39.runAsync("INSERT INTO grade_logs (cardId, grade, reviewedAt) VALUES (?, 0, '2026-11-01T03:00:00.000Z')", [cards39[0][0]]);
  eq('カードの統計の評価は、番号ではなく日時の順', (await getCardGradeHistory(hist39, cards39[0][0])).map((g: any) => g.grade), [0, 2]);

  console.log('\n[T41] 068 Phase 4・ゴミ箱にあるものを既定で戻さない');
  const { moveCardsToTrash: toTrash41, moveDecksToTrash: deckToTrash41 } = require('@/lib/database/trash');
  const info41 = async (d: any, path: string, id: string) => (await listDecksInBackup(d, path)).find((x: any) => x.id === id);
  const ids41 = async (d: any, deck: string) => (await d.getAllAsync('SELECT id FROM cards WHERE deckId = ? ORDER BY id', [deck])).map((r: any) => r.id);
  const trash41 = async (d: any) => (await listTrash(d)).map((i: any) => `${i.kind}:${i.itemId}`).sort();
  const del41 = new Date('2026-11-10T06:00:00.000Z'); // 相手が消した時刻
  // この端末（バックアップ）：A の1枚目を編集（消されるより前）・B の1枚目を学習（前）・C の1枚目を学習（後）・C の2枚目を編集（後）・A の名前を変える（後）
  const me41 = await open39(common39);
  await me41.runAsync("UPDATE cards SET updatedAt = '2026-11-10T05:00:00.000Z' WHERE id = ?", [cards39[0][0]]);
  await me41.runAsync("UPDATE card_contents SET memoContent = 'この端末' WHERE cardId IN (?, ?)", [cards39[0][0], cards39[2][1]]);
  await study39(me41, cards39[1][0], '2026-11-10T05:10:00.000Z', 3);
  await study39(me41, cards39[2][0], '2026-11-10T07:00:00.000Z', 3);
  await me41.runAsync("UPDATE cards SET updatedAt = '2026-11-10T07:10:00.000Z' WHERE id = ?", [cards39[2][1]]);
  await me41.runAsync("UPDATE decks SET name = 'A改', updatedAt = '2026-11-10T05:30:00.000Z' WHERE id = ?", [decks39[0]]);
  const bk41 = snap39(me41, 'bk41');

  // --- カードだけゴミ箱 ---
  const card41 = await open39(common39);
  await study39(card41, cards39[2][0], '2026-11-10T04:00:00.000Z', 1); // 相手も C の1枚目を学習してから消した
  await toTrash41(card41, [cards39[0][0], cards39[1][0], cards39[2][0], cards39[2][1]], [decks39[0], decks39[1], decks39[2]], del41);
  const beforeC41 = [await info41(card41, bk41, decks39[0]), await info41(card41, bk41, decks39[1]), await info41(card41, bk41, decks39[2])];
  eq('件数：消されるより前の編集・学習は数えず、飛ばす枚数を出す（A・B）／後の学習・編集は戻す枚数に入る（C）',
    beforeC41.map((x: any) => [x.diffNewCards, x.trashedCards, x.trash]), [[0, 1, null], [0, 1, null], [2, 0, null]]);
  await mergeDecksFromBackup(card41, bk41, decks39);
  eq('A・B：ゴミ箱のカードは戻らない', [await ids41(card41, decks39[0]), await ids41(card41, decks39[1])], [[cards39[0][1]], [cards39[1][1]]]);
  eq('A・B：子のテーブルにも入らない（孤児を作らない）', await n39(card41,
    `SELECT (SELECT COUNT(*) FROM card_contents WHERE cardId NOT IN (SELECT id FROM cards)) + (SELECT COUNT(*) FROM reviews WHERE cardId NOT IN (SELECT id FROM cards))
     + (SELECT COUNT(*) FROM review_logs WHERE cardId NOT IN (SELECT id FROM cards)) + (SELECT COUNT(*) FROM grade_logs WHERE cardId NOT IN (SELECT id FROM cards)) n`), 0);
  eq('A・B のゴミ箱の行はそのまま・C の行は消える', await trash41(card41), [`card:${cards39[0][0]}`, `card:${cards39[1][0]}`].sort());
  eq('C：戻り、この端末の新しい学習になる', (await card41.getFirstAsync('SELECT lastReviewDate d FROM reviews WHERE cardId = ?', [cards39[2][0]])).d, '2026-11-10T07:00:00.000Z');
  eq('C：同じ日の評価は新しい方の1件（二重にならない）',
    (await card41.getAllAsync('SELECT grade FROM grade_logs WHERE cardId = ?', [cards39[2][0]])).map((g: any) => g.grade), [3]);
  eq('C：編集した本文も入る', (await card41.getFirstAsync('SELECT memoContent m FROM card_contents WHERE cardId = ?', [cards39[2][1]])).m, 'この端末');
  eq('枚数が合う', (await card41.getAllAsync('SELECT cardCount n FROM decks ORDER BY name')).map((r: any) => r.n).sort(), [1, 1, 2]);
  eq('取り込みの後に数え直すと差分なし（件数と実際に戻った数が合う）',
    (await listDecksInBackup(card41, bk41)).map((x: any) => [x.diffNewCards, x.diffNewerContents, x.diffNewerReviews, x.diffNewLogs]), [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
  const again41 = await dump39(card41);
  await mergeDecksFromBackup(card41, bk41, decks39);
  eq('もう一度取り込んでも変わらない', await dump39(card41), again41);

  // --- デッキがゴミ箱 ---
  const base41 = async () => {
    const r = await open39(common39);
    await study39(r, cards39[0][1], '2026-11-10T04:00:00.000Z', 1); // 相手の新しい学習（A の2枚目）
    const added = await createCard(r, { deckId: decks39[0], ...empty39 }); // 相手が足したカード
    await r.runAsync("UPDATE decks SET updatedAt = '2026-11-10T03:00:00.000Z' WHERE id = ?", [decks39[0]]);
    await deckToTrash41(r, [decks39[0]], del41);
    return { r, added: added.id };
  };
  const { r: deck41, added: added41 } = await base41();
  const trashInfo41 = await info41(deck41, bk41, decks39[0]);
  eq('一覧：「ゴミ箱にあり」（この端末の編集・学習は消されるより前）', [trashInfo41.trash, trashInfo41.trashedCards, trashInfo41.diffNewCards], [{ newer: false }, 0, 2]);
  const keep41 = await trash41(deck41);
  await mergeDecksFromBackup(deck41, bk41, [decks39[1], decks39[2]]);
  eq('選ばなければ、ゴミ箱のデッキには触らない', [await trash41(deck41), await ids41(deck41, decks39[0])], [keep41, []]);
  await mergeDecksFromBackup(deck41, bk41, [decks39[0]]);
  eq('選ぶ：ゴミ箱の行は消え、デッキは1つだけ', [await trash41(deck41), await n39(deck41, 'SELECT COUNT(*) n FROM decks WHERE id = ?', [decks39[0]])], [[], 1]);
  eq('相手が足したカードも残る', await ids41(deck41, decks39[0]), [...cards39[0], added41].sort());
  eq('相手の新しい学習も残る', (await deck41.getFirstAsync('SELECT lastReviewDate d FROM reviews WHERE cardId = ?', [cards39[0][1]])).d, '2026-11-10T04:00:00.000Z');
  eq('バックアップのほうが新しいデッキ設定が入る', (await deck41.getFirstAsync('SELECT name n, cardCount c FROM decks WHERE id = ?', [decks39[0]])), { n: 'A改', c: 3 });
  eq('この端末の編集した本文も入る', (await deck41.getFirstAsync('SELECT memoContent m FROM card_contents WHERE cardId = ?', [cards39[0][0]])).m, 'この端末');
  eq('評価の記録が二重にならない', await n39(deck41, 'SELECT COUNT(*) n FROM grade_logs WHERE cardId IN (?, ?)', cards39[0]), 2);
  // 「削除していなかった場合の追加・上書き」と同じ
  const never41 = await open39(common39);
  await study39(never41, cards39[0][1], '2026-11-10T04:00:00.000Z', 1);
  await never41.runAsync("UPDATE decks SET updatedAt = '2026-11-10T03:00:00.000Z' WHERE id = ?", [decks39[0]]);
  await mergeDecksFromBackup(never41, bk41, decks39);
  const cmp41 = async (d: any) => {
    const x = await dump39(d);
    return { ...x, decks: x.decks.map((k: any) => [k.id, k.name, k.updatedAt]), cards: x.cards.filter((c: any) => c.id !== added41) };
  };
  eq('削除していなかった場合の追加・上書きと同じ結果', await cmp41(deck41), await cmp41(never41));

  // 相手の新しいデッキ設定は残る
  const { r: set41 } = await base41();
  await set41.runAsync("UPDATE trash SET payload = replace(payload, '2026-11-10T03:00:00.000Z', '2026-11-10T05:50:00.000Z')");
  await mergeDecksFromBackup(set41, bk41, [decks39[0]]);
  eq('ゴミ箱のほうが新しいデッキ設定は残る', (await set41.getFirstAsync('SELECT name n FROM decks WHERE id = ?', [decks39[0]])).n, 'A');

  // 途中の失敗で全部戻る
  const { r: fail41 } = await base41();
  const failBefore41 = [await dump39(fail41), await trash41(fail41)];
  await fail41.execAsync("CREATE TRIGGER fail41 BEFORE INSERT ON review_logs WHEN NEW.reviewedDate = '2026-11-10' AND NEW.cardId = '" + cards39[1][0] + "' BEGIN SELECT RAISE(ABORT, 'x'); END;");
  let threw41 = false;
  try { await mergeDecksFromBackup(fail41, bk41, [decks39[0], decks39[1]]); } catch { threw41 = true; }
  eq('途中で失敗したら、ゴミ箱の行も含めて全部戻る', [threw41, await dump39(fail41), await trash41(fail41)], [true, ...failBefore41]);
  await fail41.execAsync('DROP TRIGGER fail41');
  await mergeDecksFromBackup(fail41, bk41, [decks39[0], decks39[1]]);
  eq('失敗の後も、もう一度やれば戻る', await trash41(fail41), []);

  // デッキを消した後にこの端末で学習していた
  const late41 = await open39(common39);
  await study39(late41, cards39[0][0], '2026-11-10T08:00:00.000Z', 3);
  const lateP41 = snap39(late41, 'late41');
  const { r: lateR41 } = await base41();
  eq('削除より後に学習していたデッキは newer', (await info41(lateR41, lateP41, decks39[0])).trash, { newer: true });

  // カードが別のデッキへ移されてから、そのデッキごと消された（A の1枚目 → B → B を削除）
  const moved41 = await open39(common39);
  await moveCardsToDeck(moved41, [cards39[0][0]], decks39[0], decks39[1]);
  await deckToTrash41(moved41, [decks39[1]], del41);
  eq('別のデッキごとゴミ箱にあるカードも飛ばす', [(await info41(moved41, bk41, decks39[0])).diffNewCards, (await info41(moved41, bk41, decks39[0])).trashedCards], [0, 1]);
  await mergeDecksFromBackup(moved41, bk41, [decks39[0]]);
  eq('取り込みでも飛ばす・そのデッキの行はそのまま', [await ids41(moved41, decks39[0]), await trash41(moved41)], [[cards39[0][1]], [`deck:${decks39[1]}`]]);
  await mergeDecksFromBackup(moved41, lateP41, [decks39[0]]);
  eq('削除より後に学習していれば、そのカードだけ戻す（デッキの行は残す・元のデッキへ）',
    [await ids41(moved41, decks39[0]), await trash41(moved41), await n39(moved41, 'SELECT COUNT(*) n FROM decks WHERE id = ?', [decks39[1]])],
    [[...cards39[0]].sort(), [`deck:${decks39[1]}`], 0]);

  // 個別に消した後、デッキごと消した
  const both41 = await open39(common39);
  await toTrash41(both41, [cards39[0][0]], decks39[0], new Date('2026-11-10T05:40:00.000Z'));
  await deckToTrash41(both41, [decks39[0]], del41);
  await mergeDecksFromBackup(both41, bk41, [decks39[0]]);
  eq('デッキを選んで戻しても、先に個別に消したカードは戻さない', [await ids41(both41, decks39[0]), await trash41(both41)], [[cards39[0][1]], [`card:${cards39[0][0]}`]]);

  // 一覧に生きているものはゴミ箱とみなさない（行が残っていても）
  const live41 = await open39(common39);
  await toTrash41(live41, [cards39[0][0]], decks39[0], del41);
  const row41 = await live41.getFirstAsync('SELECT * FROM trash');
  await restoreFromTrash(live41, [{ trashId: row41.id }]);
  await live41.runAsync('INSERT INTO trash (id, kind, itemId, deckId, deckName, cardCount, deletedAt, display, payload) VALUES (?,?,?,?,?,?,?,?,?)',
    [row41.id, row41.kind, row41.itemId, row41.deckId, row41.deckName, row41.cardCount, row41.deletedAt, row41.display, row41.payload]);
  eq('一覧に生きているカードは飛ばさない', [(await info41(live41, bk41, decks39[0])).trashedCards, (await info41(live41, bk41, decks39[0])).diffNewerContents], [0, 1]);

  // 壊れた payload・trash の無い旧バックアップ
  const broken41 = await open39(common39);
  await deckToTrash41(broken41, [decks39[2]], del41);
  await broken41.runAsync("UPDATE trash SET payload = '{壊れ'");
  const old41 = snap39(me41, 'old41');
  { const { DatabaseSync } = require('node:sqlite'); const o = new DatabaseSync(old41); o.exec('DROP TABLE trash'); o.close(); }
  eq('payload が壊れていても・旧バックアップにゴミ箱の表が無くても一覧が出る', (await listDecksInBackup(broken41, old41)).length, 3);
  await mergeDecksFromBackup(broken41, old41, [decks39[0], decks39[2]]);
  eq('同・取り込める', (await ids41(broken41, decks39[2])).length, 2);
  eq('一時の表を残さない', await n39(broken41, "SELECT COUNT(*) n FROM sqlite_temp_master WHERE name LIKE 'restore_%'"), 0);
  for (const p of [bk41, lateP41, old41]) require('node:fs').rmSync(p, { force: true });
  for (const p of [common39, backup39, remote39p, multiP39, oldP39]) require('node:fs').rmSync(p, { force: true });

  console.log('\n[T40] 068 Phase 3・バックアップの残す・消す（件数・7日・ローテーション）');
  const { backupsToDelete, buildBackupName, conflictExpiresAt, parseBackupName } = require('@/lib/sync/localBackups');
  const H40 = 3600 * 1000;
  const now40 = Date.UTC(2026, 10, 24);
  const b40 = (h: number) => buildBackupName(now40 - h * H40, 'auto');
  const c40 = (h: number) => buildBackupName(now40 - h * H40, 'overwritten');
  eq('名前の往復（ふつう・別枠）', [parseBackupName(b40(1)), parseBackupName(c40(1))],
    [{ timestamp: now40 - H40, kind: 'auto' }, { timestamp: now40 - H40, kind: 'overwritten' }]);
  const k40 = (h: number, kind: string) => buildBackupName(now40 - h * H40, kind);
  eq('名前の往復（きっかけ）', ['force', 'replace', 'done'].map((k) => parseBackupName(k40(1, k))),
    ['force', 'replace', 'done'].map((kind) => ({ timestamp: now40 - H40, kind })));
  eq('知らない印はふつうの分として読む', parseBackupName('codeflash.backup.5.future.db'), { timestamp: 5, kind: 'auto' });
  eq('これまでの名前のまま読める', parseBackupName('codeflash.backup.1795507234000.db'), { timestamp: 1795507234000, kind: 'auto' });
  eq('関係ないファイルは対象にしない', ['codeflash.db', 'codeflash.backup.1.db-wal', 'x.codeflash.conflict.1.db'].map(parseBackupName), [null, null, null]);
  eq('関係ないファイルは消さない', backupsToDelete(['codeflash.db', 'codeflash.backup.1.db-wal', b40(1)], now40), []);
  eq('ふつうの分は最新3件（並びによらない）', backupsToDelete([b40(5), b40(1), b40(4), b40(2), b40(3)], now40), [b40(4), b40(5)]);
  eq('別枠は、ふつうの分が何件増えても残る', backupsToDelete([c40(100), b40(1), b40(2), b40(3), b40(4)], now40), [b40(4)]);
  eq('きっかけが違っても、ふつうの分は合わせて最新3件', backupsToDelete([k40(4, 'done'), b40(1), k40(2, 'force'), k40(3, 'replace'), k40(5, 'future')], now40),
    [k40(4, 'done'), k40(5, 'future')]);
  eq('対応済みにした別枠は、別枠の枠を使わない', backupsToDelete([k40(1, 'done'), c40(2), c40(3)], now40), []);
  eq('別枠は最大2件（古いほうから消す）', backupsToDelete([c40(1), c40(3), c40(2)], now40), [c40(3)]);
  eq('別枠は7日ちょうどで消える・1ミリ秒前は残る',
    [backupsToDelete([c40(7 * 24)], now40), backupsToDelete([c40(7 * 24)], now40 - 1)], [[c40(7 * 24)], []]);
  eq('期限切れは2件の枠を使わない', backupsToDelete([c40(200), c40(190), c40(2), c40(1)], now40).sort(), [c40(200), c40(190)].sort());
  eq('時計が戻って未来の時刻になった別枠は消さない', backupsToDelete([c40(-48)], now40), []);
  eq('「すべて置き換え」で戻した時点は、4件目になっても残す', backupsToDelete([b40(0), b40(1), b40(2), b40(3)], now40, b40(3)), []);
  eq('次に作ったときには消える', backupsToDelete([b40(-1), b40(0), b40(1), b40(2), b40(3)], now40).sort(), [b40(2), b40(3)].sort());
  eq('期限は 7×24 時間後', conflictExpiresAt(now40) - now40, 7 * 24 * H40);

  report();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
