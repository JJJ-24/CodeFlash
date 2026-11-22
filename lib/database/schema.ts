import type { SQLiteDatabase } from 'expo-sqlite';

export async function migrateDbIfNeeded(db: SQLiteDatabase) {
  await db.execAsync(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS decks (
      id          TEXT PRIMARY KEY NOT NULL,
      name        TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      language    TEXT NOT NULL DEFAULT 'ja',
      cardCount   INTEGER NOT NULL DEFAULT 0,
      createdAt   TEXT NOT NULL,
      updatedAt   TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cards (
      id           TEXT PRIMARY KEY NOT NULL,
      deckId       TEXT NOT NULL,
      frontContent TEXT NOT NULL DEFAULT '[]',
      backContent  TEXT NOT NULL DEFAULT '[]',
      memoContent  TEXT NOT NULL DEFAULT '[]',
      createdAt    TEXT NOT NULL,
      updatedAt    TEXT NOT NULL,
      FOREIGN KEY (deckId) REFERENCES decks(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS card_contents (
      cardId       TEXT PRIMARY KEY NOT NULL,
      frontContent TEXT NOT NULL DEFAULT '[]',
      backContent  TEXT NOT NULL DEFAULT '[]',
      memoContent  TEXT NOT NULL DEFAULT '[]'
    );

    CREATE TABLE IF NOT EXISTS tags (
      id        TEXT PRIMARY KEY NOT NULL,
      name      TEXT NOT NULL,
      color     TEXT NOT NULL DEFAULT '#888888',
      createdAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS card_tags (
      cardId TEXT NOT NULL,
      tagId  TEXT NOT NULL,
      PRIMARY KEY (cardId, tagId),
      FOREIGN KEY (cardId) REFERENCES cards(id) ON DELETE CASCADE,
      FOREIGN KEY (tagId)  REFERENCES tags(id)  ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS reviews (
      cardId         TEXT PRIMARY KEY NOT NULL,
      easeFactor     REAL    NOT NULL DEFAULT 2.5,
      interval       INTEGER NOT NULL DEFAULT 0,
      repetitions    INTEGER NOT NULL DEFAULT 0,
      nextReviewDate TEXT    NOT NULL,
      lastReviewDate TEXT    NOT NULL,
      FOREIGN KEY (cardId) REFERENCES cards(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS review_logs (
      cardId       TEXT NOT NULL,
      reviewedDate TEXT NOT NULL,
      PRIMARY KEY (cardId, reviewedDate)
    );

    CREATE TABLE IF NOT EXISTS notification_schedules (
      id       TEXT PRIMARY KEY NOT NULL,
      hour     INTEGER NOT NULL,
      minute   INTEGER NOT NULL,
      weekdays TEXT NOT NULL DEFAULT '[]',
      label    TEXT NOT NULL DEFAULT '',
      enabled  INTEGER NOT NULL DEFAULT 1
    );
  `);

  // sortOrder カラムのマイグレーション（既存ユーザー・新規インストール両対応）
  const cols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(decks)');
  if (!cols.some((c) => c.name === 'sortOrder')) {
    await db.execAsync(`
      ALTER TABLE decks ADD COLUMN sortOrder INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE cards ADD COLUMN sortOrder INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE tags  ADD COLUMN sortOrder INTEGER NOT NULL DEFAULT 0;
    `);
    await db.execAsync(`
      UPDATE decks SET sortOrder = rowid;
      UPDATE cards SET sortOrder = rowid;
      UPDATE tags  SET sortOrder = rowid;
    `);
  }

  // lastGrade カラムのマイグレーション（0=もう一度, 1=難しい, 2=普通, 3=簡単）
  const reviewCols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(reviews)');
  if (!reviewCols.some((c) => c.name === 'lastGrade')) {
    await db.execAsync(`ALTER TABLE reviews ADD COLUMN lastGrade INTEGER NOT NULL DEFAULT 2;`);
  }

  // FSRS カラムのマイグレーション
  if (!reviewCols.some((c) => c.name === 'stability')) {
    await db.execAsync(`
      ALTER TABLE reviews ADD COLUMN stability REAL;
      ALTER TABLE reviews ADD COLUMN difficulty REAL;
      ALTER TABLE reviews ADD COLUMN fsrsState INTEGER;
      ALTER TABLE reviews ADD COLUMN fsrsReps INTEGER;
      ALTER TABLE reviews ADD COLUMN fsrsLapses INTEGER;
      ALTER TABLE reviews ADD COLUMN fsrsScheduledDays INTEGER;
    `);
  }

  // card_contents テーブルへの分離マイグレーション
  // cards に frontContent が残っている場合（旧スキーマ）は card_contents へ移行して cards を再作成する
  const cardCols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(cards)');
  if (cardCols.some((c) => c.name === 'frontContent')) {
    await db.runAsync(
      'INSERT OR IGNORE INTO card_contents (cardId, frontContent, backContent, memoContent) SELECT id, frontContent, backContent, memoContent FROM cards'
    );
    await db.execAsync(`
      CREATE TABLE cards_new (
        id        TEXT PRIMARY KEY NOT NULL,
        deckId    TEXT NOT NULL,
        sortOrder INTEGER NOT NULL DEFAULT 0,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      INSERT INTO cards_new (id, deckId, sortOrder, createdAt, updatedAt)
        SELECT id, deckId, sortOrder, createdAt, updatedAt FROM cards;
      DROP TABLE cards;
      ALTER TABLE cards_new RENAME TO cards;
    `);
  }

  // deckId インデックス（大量カードのデッキ別クエリ高速化）
  await db.execAsync(`
    CREATE INDEX IF NOT EXISTS idx_cards_deckId ON cards (deckId);
  `);

  // grade_logs テーブル（カード別正答率算出用）
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS grade_logs (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      cardId      TEXT    NOT NULL,
      grade       INTEGER NOT NULL,
      reviewedAt  TEXT    NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_grade_logs_cardId ON grade_logs (cardId);
  `);

  // grade_logs へ responseTimeMs カラム追加（回答時間ミリ秒）
  const gradeLogCols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(grade_logs)');
  if (!gradeLogCols.some((c) => c.name === 'responseTimeMs')) {
    await db.execAsync(`ALTER TABLE grade_logs ADD COLUMN responseTimeMs INTEGER;`);
  }

  // decks へ iconName / colorHex カラム追加（028-1: 色付きアイコン）
  // 既存デッキは NULL のまま動作（アイコンなし・primary フォールバック）
  if (!cols.some((c) => c.name === 'iconName')) {
    await db.execAsync(`ALTER TABLE decks ADD COLUMN iconName TEXT;`);
  }
  if (!cols.some((c) => c.name === 'colorHex')) {
    await db.execAsync(`ALTER TABLE decks ADD COLUMN colorHex TEXT;`);
  }

  // === 032: アーカイブ機能（decks/cards に archived カラム）===
  // 既存ユーザー・新規インストール両対応。card_contents 分離マイグレーションで
  // cards が再作成される可能性があるため、ここで table_info を取り直して判定する。
  const deckColsArchive = await db.getAllAsync<{ name: string }>('PRAGMA table_info(decks)');
  if (!deckColsArchive.some((c) => c.name === 'archived')) {
    await db.execAsync(`ALTER TABLE decks ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;`);
  }
  const cardColsArchive = await db.getAllAsync<{ name: string }>('PRAGMA table_info(cards)');
  if (!cardColsArchive.some((c) => c.name === 'archived')) {
    await db.execAsync(`ALTER TABLE cards ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;`);
  }

  // === 018: SQL 共通初期化（decks に sqlInit カラム）===
  // SQL ブロック実行時にデッキ全カードで共有する初期化SQL（スキーマ＋初期データ）。
  // 既存デッキは NULL のまま（初期化なし）で動作する。
  const deckColsSqlInit = await db.getAllAsync<{ name: string }>('PRAGMA table_info(decks)');
  if (!deckColsSqlInit.some((c) => c.name === 'sqlInit')) {
    await db.execAsync(`ALTER TABLE decks ADD COLUMN sqlInit TEXT;`);
  }

  // === 040: HTML/CSS 共通土台（decks に htmlInit カラム）===
  // web 系ブロック（html / js・ts の土台）のプレビュー用にデッキ全カードで共有する HTML/CSS。
  // 既存デッキは NULL のまま（土台なし）で動作する。
  const deckColsHtmlInit = await db.getAllAsync<{ name: string }>('PRAGMA table_info(decks)');
  if (!deckColsHtmlInit.some((c) => c.name === 'htmlInit')) {
    await db.execAsync(`ALTER TABLE decks ADD COLUMN htmlInit TEXT;`);
  }

  // === 043: HTML 画像ライブラリ（decks に htmlImages カラム）===
  // HTML から `img://{name}` で参照する画像の一覧（DeckImage[] の JSON 文字列）。画像本体は
  // 画像ブロックと同じ images/ にファイルとして置き、ここには参照名とパスだけを持つ。
  // 既存デッキは NULL のまま（ライブラリなし）で動作する。
  const deckColsHtmlImages = await db.getAllAsync<{ name: string }>('PRAGMA table_info(decks)');
  if (!deckColsHtmlImages.some((c) => c.name === 'htmlImages')) {
    await db.execAsync(`ALTER TABLE decks ADD COLUMN htmlImages TEXT;`);
  }

  // === 044: 名前付き HTML/CSS 土台（decks に htmlStages カラム）===
  // デッキが複数の土台を持てるようにするための DeckStage[] の JSON 文字列。
  // **正となる持ち方はこの列**で、040 の htmlInit は「先頭土台のミラー」として残す
  // （旧バージョンのアプリは htmlInit しか読まないため。iCloud はDBファイルごと往復する）。
  // 既存デッキは NULL のままで、読み取り時に htmlInit から1件の土台へ合成される（normalizeDeckStages）。
  const deckColsHtmlStages = await db.getAllAsync<{ name: string }>('PRAGMA table_info(decks)');
  if (!deckColsHtmlStages.some((c) => c.name === 'htmlStages')) {
    await db.execAsync(`ALTER TABLE decks ADD COLUMN htmlStages TEXT;`);
  }

  // === 045: 名前付き SQL 初期化（decks に sqlStages カラム）===
  // 044 の htmlStages とまったく同じ形（DeckStage[] の JSON 文字列）。**正となる持ち方はこの列**で、
  // 018 の sqlInit は「先頭土台のミラー」として残す（旧バージョンのアプリは sqlInit しか読まないため）。
  // 既存デッキは NULL のままで、読み取り時に sqlInit から1件の土台へ合成される（normalizeDeckStages）。
  const deckColsSqlStages = await db.getAllAsync<{ name: string }>('PRAGMA table_info(decks)');
  if (!deckColsSqlStages.some((c) => c.name === 'sqlStages')) {
    await db.execAsync(`ALTER TABLE decks ADD COLUMN sqlStages TEXT;`);
  }

  // === 050 Phase 2: デッキ単位の読み上げ言語（decks に speechLangs カラム）===
  // 「文字体系 → 言語」の上書きだけを持つ JSON 文字列（未設定は NULL）。アプリ設定に
  // **設定した文字体系だけ**重なる（`mergeScriptLangs`）ので、既存デッキは NULL のまま挙動が変わらない。
  // ⚠️ 旧列のミラーは無い（044/045 と違い新機能で、旧バージョンは読まないだけで壊れない）。
  const deckColsSpeechLangs = await db.getAllAsync<{ name: string }>('PRAGMA table_info(decks)');
  if (!deckColsSpeechLangs.some((c) => c.name === 'speechLangs')) {
    await db.execAsync(`ALTER TABLE decks ADD COLUMN speechLangs TEXT;`);
  }

  // === 051: 裏面用の読み上げ言語（表面と同じ形の ScriptLangs・JSON）===
  // NULL/空 = 「表面と同じ」＝既存デッキの挙動は完全に不変。
  // 両面が同じ文字体系のデッキ（英語 ⇄ スペイン語など）は文字体系では分けられないため、
  // 面という外形的な手掛かりで分ける（詳細は docs/051）。
  if (!cols.some((c) => c.name === 'speechLangsBack')) {
    await db.execAsync(`ALTER TABLE decks ADD COLUMN speechLangsBack TEXT;`);
  }

  // === 052 Phase 1: デッキごとの読み上げ OFF（decks に speechDisabled カラム）===
  // 既定 0 ＝既存デッキは従来どおり読み上げる。1 のデッキは学習画面のスピーカーボタン・S キー
  // （・052 Phase 2 の自動読み上げ）が一括で消える。無料機能＝「減らす方向」を Pro にすると
  // 非 Pro がプログラミングデッキのボタンを消せず逃げ場がない（詳細は docs/052）。
  if (!cols.some((c) => c.name === 'speechDisabled')) {
    await db.execAsync(`ALTER TABLE decks ADD COLUMN speechDisabled INTEGER NOT NULL DEFAULT 0;`);
  }

  // === 052 Phase 3: デッキごとの自動読み上げ（decks に speechAuto カラム・Pro）===
  // 'off' | 'front' | 'back' | 'both' の文字列。NULL＝アプリ設定に従う（既存デッキは NULL のまま不変）。
  // ⚠️ 適用側（学習画面）が isPro で止める＝非 Pro には NULL 相当（自動読み上げ自体が Pro 機能のため）。
  if (!cols.some((c) => c.name === 'speechAuto')) {
    await db.execAsync(`ALTER TABLE decks ADD COLUMN speechAuto TEXT;`);
  }

  // === 046 Phase 2: 未達成のときだけ通知するスケジュール（notification_schedules に列追加）===
  // スケジュール単位のフラグ（全体設定にしない）＝「朝は無条件・夜は未達成のときだけ」を使い分けられる。
  // 既定 0 ＝既存スケジュールの挙動は不変。
  const schedCols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(notification_schedules)');
  if (!schedCols.some((c) => c.name === 'onlyIfGoalUnmet')) {
    await db.execAsync(`ALTER TABLE notification_schedules ADD COLUMN onlyIfGoalUnmet INTEGER NOT NULL DEFAULT 0;`);
  }

  // === iCloud 同期用：ローカル変更追跡 ===
  // ファイル mtime は起動/チェックポイントでも動くため変更検知に使えない。
  // ユーザーデータの INSERT/UPDATE/DELETE をトリガーで捕捉し localVersion を進める。
  // localChangedAt は epoch ミリ秒（remote meta.updatedAt と比較するため）。
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS sync_state (
      id             INTEGER PRIMARY KEY CHECK (id = 1),
      localVersion   INTEGER NOT NULL DEFAULT 0,
      localChangedAt INTEGER NOT NULL DEFAULT 0
    );
    INSERT OR IGNORE INTO sync_state (id, localVersion, localChangedAt) VALUES (1, 0, 0);
  `);
  // === 064: iCloud に同期する設定（app_settings）===
  // 設定の正は AsyncStorage のまま。ここは「同期のための写し」で、キーは AsyncStorage のキー、値は
  // AsyncStorage に入っている文字列そのもの（NULL＝キーを消した＝既定値）。行が無いキーは
  // 「まだ誰も書いていない」＝反映ではこの端末の値を保つ（lib/settingsSync.ts）。
  // ⚠️ 下の SYNC_TRACKED_TABLES（トリガー）と lib/sync/replaceTables.ts の SYNC_TABLES（入れ替え）の両方に入れる。
  // ⚠️ JSON エクスポートには入れない（設定は AsyncStorage のキーとしてエクスポート済み＝docs/064）。
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key   TEXT PRIMARY KEY NOT NULL,
      value TEXT
    );
  `);

  // ⚠️ 同期するテーブルの一覧は下の SYNC_TRACKED_TABLES（定数）。設定の写しは SETTINGS_SYNC_TABLES。
  const bumpBody = SYNC_BUMP_SQL;
  let triggerSql = '';
  for (const t of SYNC_TRACKED_TABLES) {
    triggerSql +=
      `CREATE TRIGGER IF NOT EXISTS sv_${t}_i AFTER INSERT ON ${t} BEGIN ${bumpBody} END;\n` +
      `CREATE TRIGGER IF NOT EXISTS sv_${t}_u AFTER UPDATE ON ${t} BEGIN ${bumpBody} END;\n` +
      `CREATE TRIGGER IF NOT EXISTS sv_${t}_d AFTER DELETE ON ${t} BEGIN ${bumpBody} END;\n`;
  }
  await db.execAsync(triggerSql);

  // === 066 Phase 1：設定以外の変更だけを数える（dataVersion / dataChangedAt）===
  // 設定の写し（app_settings・notification_schedules）の変更は「この端末の作業」として数えない＝
  // 設定しか変えていない端末が、相手のカード編集・学習を LWW で上書きしないように（docs/066）。
  // 既存の sv_* トリガー（localVersion＝アップロードするかの判定）は作り直さず、設定以外のテーブルに
  // 別名（sd_*）のトリガーを足す。⚠️ 設定のテーブルは dataVersion を進めない＝seedAppSettingsSilently
  // （変更として数えずに置く）は localVersion を戻すだけでよい。
  const syncCols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(sync_state)');
  if (!syncCols.some((c) => c.name === 'dataVersion')) {
    await db.execAsync('ALTER TABLE sync_state ADD COLUMN dataVersion INTEGER NOT NULL DEFAULT 0;');
  }
  if (!syncCols.some((c) => c.name === 'dataChangedAt')) {
    await db.execAsync('ALTER TABLE sync_state ADD COLUMN dataChangedAt INTEGER NOT NULL DEFAULT 0;');
  }
  const dataBumpBody = DATA_BUMP_SQL;
  let dataTriggerSql = '';
  for (const t of DATA_SYNC_TABLES) {
    dataTriggerSql +=
      `CREATE TRIGGER IF NOT EXISTS sd_${t}_i AFTER INSERT ON ${t} BEGIN ${dataBumpBody} END;\n` +
      `CREATE TRIGGER IF NOT EXISTS sd_${t}_u AFTER UPDATE ON ${t} BEGIN ${dataBumpBody} END;\n` +
      `CREATE TRIGGER IF NOT EXISTS sd_${t}_d AFTER DELETE ON ${t} BEGIN ${dataBumpBody} END;\n`;
  }
  await db.execAsync(dataTriggerSql);

  // === 066 Phase 2：まだ iCloud に上げていない設定の印（端末だけ）===
  // 設定の写しが変わったら、どのキーかをトリガーで控える（書き込みと同じ文の中＝食い違わない）。
  // ダウンロードで DB ファイルを入れ替えるとき、印の付いたキーはこの端末の値で書き戻す（lib/sync/replaceTables.ts）。
  // 通知のスケジュールはテーブル丸ごと1つの印（PENDING_SCHEDULES_KEY）。
  // ⚠️ SYNC_TABLES（入れ替え）にも SYNC_TRACKED_TABLES（変更の追跡）にも入れない＝ダウンロードで消えず、
  //    印を付けても同期は始まらない（設定の行のほうのトリガーで始まる）。
  // seq は AUTOINCREMENT＝番号を使い回さない（アップロードが終わったら「始めた時点の番号以下」だけ消すため）。
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS sync_pending_settings (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL UNIQUE
    );
    CREATE TRIGGER IF NOT EXISTS sp_app_settings_i AFTER INSERT ON app_settings BEGIN
      DELETE FROM sync_pending_settings WHERE key = NEW.key;
      INSERT INTO sync_pending_settings (key) VALUES (NEW.key);
    END;
    CREATE TRIGGER IF NOT EXISTS sp_app_settings_u AFTER UPDATE ON app_settings BEGIN
      DELETE FROM sync_pending_settings WHERE key = NEW.key;
      INSERT INTO sync_pending_settings (key) VALUES (NEW.key);
    END;
    CREATE TRIGGER IF NOT EXISTS sp_app_settings_d AFTER DELETE ON app_settings BEGIN
      DELETE FROM sync_pending_settings WHERE key = OLD.key;
      INSERT INTO sync_pending_settings (key) VALUES (OLD.key);
    END;
  `);
  let pendingSchedSql = '';
  for (const k of ['i', 'u', 'd']) {
    const ev = k === 'i' ? 'INSERT' : k === 'u' ? 'UPDATE' : 'DELETE';
    pendingSchedSql +=
      `CREATE TRIGGER IF NOT EXISTS sp_notification_schedules_${k} AFTER ${ev} ON notification_schedules BEGIN ` +
      `DELETE FROM sync_pending_settings WHERE key = '${PENDING_SCHEDULES_KEY}'; ` +
      `INSERT INTO sync_pending_settings (key) VALUES ('${PENDING_SCHEDULES_KEY}'); END;\n`;
  }
  await db.execAsync(pendingSchedSql);

  // === 067：ゴミ箱（削除したデッキ・カードを7日間戻せる）===
  // 削除の時点で関連する行（decks・cards・card_contents・card_tags・reviews・review_logs・grade_logs）を
  // payload（JSON）へ退避し、元のテーブルからは今までどおり消す＝今あるクエリは一切変えない（docs/067）。
  // 1行＝削除した単位1つ（デッキ1つ／カード1枚）。itemId＝元のデッキ／カードの id。deckId・deckName＝
  // カードなら元のデッキ（デッキが消えても名前を出せるように）。display＝一覧に出す小さな JSON（payload を読まずに済む）。
  // ⚠️ SYNC_TABLES（入れ替え）には入れるが、SYNC_TRACKED_TABLES（変更の追跡）には入れない＝期限切れの掃除を
  //    「この端末の作業」に数えない（2台とも同じ deletedAt で自分で掃除する）。ゴミ箱へ移す・戻すときは
  //    cards などの行も変わるので、そちらのトリガーで作業として数えられる。手で完全に削除したときだけ
  //    lib/database/trash.ts が SYNC_BUMP_SQL・DATA_BUMP_SQL で明示的に進める。
  // ⚠️ JSON エクスポートには入れない（エクスポートは「今のデータ」）。
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS trash (
      id        TEXT PRIMARY KEY NOT NULL,
      kind      TEXT NOT NULL,
      itemId    TEXT NOT NULL,
      deckId    TEXT,
      deckName  TEXT,
      cardCount INTEGER NOT NULL DEFAULT 0,
      deletedAt TEXT NOT NULL,
      display   TEXT NOT NULL DEFAULT '{}',
      payload   TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_trash_deletedAt ON trash (deletedAt);
  `);
}

/** 同期の変更の番号（localVersion）を進める文。トリガーの本体と、トリガーを通らない変更（067 の手での完全削除）で共用 */
export const SYNC_BUMP_SQL =
  "UPDATE sync_state SET localVersion = localVersion + 1, " +
  "localChangedAt = CAST((julianday('now') - 2440587.5) * 86400000.0 AS INTEGER) WHERE id = 1;";

/** 066：設定以外の変更の番号（dataVersion）を進める文。SYNC_BUMP_SQL と同じく共用 */
export const DATA_BUMP_SQL =
  "UPDATE sync_state SET dataVersion = dataVersion + 1, " +
  "dataChangedAt = CAST((julianday('now') - 2440587.5) * 86400000.0 AS INTEGER) WHERE id = 1;";

/**
 * iCloud 同期の変更追跡の対象（トリガーで sync_state.localVersion を進める）。
 * ⚠️ lib/sync/replaceTables.ts の SYNC_TABLES（入れ替え）と対にする。唯一の例外は 067 の trash
 *    （入れ替えにだけ入れる＝期限切れの掃除を作業に数えない）。
 */
export const SYNC_TRACKED_TABLES = [
  'decks', 'cards', 'card_contents', 'tags', 'card_tags', 'reviews', 'review_logs', 'grade_logs',
  'app_settings',
  // 064 Phase 3：通知のスケジュール（031 からあるが、それまで同期の対象外だった）
  'notification_schedules',
] as const;

/** 066：設定の写し（端末の作業として数えない・ダウンロードで上書きせずキーごとに残す＝docs/066） */
export const SETTINGS_SYNC_TABLES: readonly string[] = ['app_settings', 'notification_schedules'];

/** 066：設定以外の同期するテーブル（dataVersion を進める）。新しいユーザーデータのテーブルは自動でこちらに入る */
export const DATA_SYNC_TABLES: readonly string[] = SYNC_TRACKED_TABLES.filter((t) => !SETTINGS_SYNC_TABLES.includes(t));

/** 066：通知のスケジュールの「上げていない」印のキー（設定のキー＝AsyncStorage のキーと重ならない名前） */
export const PENDING_SCHEDULES_KEY = '#notification_schedules';
