import type { SQLiteDatabase } from 'expo-sqlite';

import { DATA_BUMP_SQL, SYNC_BUMP_SQL } from './schema';
import { generateId } from './utils';

/**
 * 067：ゴミ箱。削除したデッキ・カードを7日間戻せる（docs/067）。
 *
 * 削除の時点で関連する行を `trash.payload`（JSON）へ退避し、元のテーブルからは今までどおり消す＝
 * 今あるクエリ（一覧・検索・統計・バッジ・エクスポート…）は一切変えない。
 *
 * - 1行＝削除した単位1つ（デッキ1つ／カード1枚）。デッキの行は配下のカードを丸ごと含む。
 * - 期限は `deletedAt` ＋ 7日（残り日数は持たない＝どの経路で戻ってきても同じ日時で判定する）。
 * - 画像ファイルはここでは消さない。ゴミ箱から外れて参照が無くなった画像は、起動時の
 *   `cleanupOrphanImages`（参照を数えて消す）が掃除する＝複製したカードと共有している画像を消さない。
 * - 同期：`trash` は入れ替えるテーブル（SYNC_TABLES）にだけ入れ、トリガーは持たない。期限切れの掃除は
 *   作業に数えない／手で完全に削除したときだけ番号を明示的に進める（docs/067 の D）。
 */

export const TRASH_RETENTION_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export type TrashKind = 'deck' | 'card';

type Row = Record<string, unknown>;

/** カードにぶら下がるテーブル（cardId で引く） */
const CARD_CHILD_TABLES = ['card_contents', 'card_tags', 'reviews', 'review_logs', 'grade_logs'] as const;
type CardChildTable = (typeof CARD_CHILD_TABLES)[number];

export type TrashPayload = {
  decks: Row[];
  cards: Row[];
} & Record<CardChildTable, Row[]>;

/** 一覧に出す小さな情報（payload を読まずに済むように別の列に持つ） */
export type TrashDisplay = {
  /** デッキの行：デッキ名・アイコン・色 */
  name?: string;
  iconName?: string | null;
  colorHex?: string | null;
  /** カードの行：表面の本文（Block[] の JSON 文字列＝getCardPreview に通す） */
  frontContent?: string;
};

export type TrashItem = {
  id: string;
  kind: TrashKind;
  /** 元のデッキ／カードの id */
  itemId: string;
  /** カードなら元のデッキの id／デッキなら自分の id */
  deckId: string | null;
  deckName: string | null;
  cardCount: number;
  deletedAt: string;
  /** 完全に削除される日時（deletedAt ＋ 7日） */
  expiresAt: string;
  display: TrashDisplay;
};

// ---------------------------------------------------------------------------
// SQL の組み立て（1回の execAsync にまとめる＝withTransactionAsync の await の間に他のクエリが割り込んで
// SQLITE_BUSY になるのを避ける。deleteDecksBulk の旧実装と同じ理由）
// ---------------------------------------------------------------------------

function lit(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  return `'${String(v).replace(/'/g, "''")}'`;
}

function inList(ids: readonly string[]): string {
  return ids.map(lit).join(',');
}

function insertSql(table: string, row: Row, cols: Set<string>, verb = 'INSERT'): string {
  const keys = Object.keys(row).filter((k) => cols.has(k));
  if (keys.length === 0) return '';
  return `${verb} INTO ${table} (${keys.map((k) => `"${k}"`).join(',')}) VALUES (${keys.map((k) => lit(row[k])).join(',')});\n`;
}

/** BEGIN〜COMMIT で実行し、失敗したら ROLLBACK する（開いたままのトランザクションを残さない） */
async function execInTransaction(db: SQLiteDatabase, body: string): Promise<void> {
  try {
    await db.execAsync(`BEGIN;\n${body}COMMIT;`);
  } catch (e) {
    await db.execAsync('ROLLBACK;').catch(() => {});
    throw e;
  }
}

async function tableColumns(db: SQLiteDatabase, table: string): Promise<Set<string>> {
  const rows = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`);
  return new Set(rows.map((r) => r.name));
}

const CHUNK = 500;

function chunks<T>(arr: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += CHUNK) out.push(arr.slice(i, i + CHUNK));
  return out;
}

/** カードと、ぶら下がる行をまとめて読む */
async function collectCardRows(db: SQLiteDatabase, cardIds: readonly string[]): Promise<Omit<TrashPayload, 'decks'>> {
  const out: Omit<TrashPayload, 'decks'> = {
    cards: [], card_contents: [], card_tags: [], reviews: [], review_logs: [], grade_logs: [],
  };
  for (const chunk of chunks(cardIds)) {
    const ids = inList(chunk);
    out.cards.push(...(await db.getAllAsync<Row>(`SELECT * FROM cards WHERE id IN (${ids})`)));
    for (const t of CARD_CHILD_TABLES) {
      out[t].push(...(await db.getAllAsync<Row>(`SELECT * FROM ${t} WHERE cardId IN (${ids})`)));
    }
  }
  return out;
}

function trashRowSql(args: {
  kind: TrashKind;
  itemId: string;
  deckId: string | null;
  deckName: string | null;
  cardCount: number;
  deletedAt: string;
  display: TrashDisplay;
  payload: TrashPayload;
}): string {
  return (
    'INSERT INTO trash (id, kind, itemId, deckId, deckName, cardCount, deletedAt, display, payload) VALUES (' +
    [
      lit(generateId()), lit(args.kind), lit(args.itemId), lit(args.deckId), lit(args.deckName),
      lit(args.cardCount), lit(args.deletedAt), lit(JSON.stringify(args.display)), lit(JSON.stringify(args.payload)),
    ].join(',') +
    ');\n'
  );
}

function deleteCardRowsSql(cardIds: readonly string[]): string {
  let sql = '';
  for (const chunk of chunks(cardIds)) {
    const ids = inList(chunk);
    for (const t of CARD_CHILD_TABLES) sql += `DELETE FROM ${t} WHERE cardId IN (${ids});\n`;
    sql += `DELETE FROM cards WHERE id IN (${ids});\n`;
  }
  return sql;
}

function recountDecksSql(deckIds: Iterable<string>, now: string): string {
  let sql = '';
  for (const id of new Set(deckIds)) {
    sql += `UPDATE decks SET cardCount = (SELECT COUNT(*) FROM cards WHERE deckId = ${lit(id)}), updatedAt = ${lit(now)} WHERE id = ${lit(id)};\n`;
  }
  return sql;
}

// ---------------------------------------------------------------------------
// ゴミ箱へ移す（削除）
// ---------------------------------------------------------------------------

/**
 * デッキをゴミ箱へ移す（配下のカード・本文・タグの紐付け・学習履歴ごと）。
 * `deleteDecksBulk` の中身＝デッキの削除はすべてここを通る。
 */
export async function moveDecksToTrash(db: SQLiteDatabase, deckIds: readonly string[], now = new Date()): Promise<void> {
  const ids = Array.from(new Set(deckIds));
  if (ids.length === 0) return;
  const deletedAt = now.toISOString();
  const deckRows = await db.getAllAsync<Row>(`SELECT * FROM decks WHERE id IN (${inList(ids)})`);
  let sql = '';
  const allCardIds: string[] = [];
  for (const deck of deckRows) {
    const deckId = String(deck.id);
    const cardIds = (await db.getAllAsync<{ id: string }>('SELECT id FROM cards WHERE deckId = ?', [deckId])).map((r) => r.id);
    allCardIds.push(...cardIds);
    const rows = await collectCardRows(db, cardIds);
    sql += trashRowSql({
      kind: 'deck',
      itemId: deckId,
      deckId,
      deckName: (deck.name as string) ?? null,
      cardCount: cardIds.length,
      deletedAt,
      display: {
        name: deck.name as string,
        iconName: (deck.iconName as string | null) ?? null,
        colorHex: (deck.colorHex as string | null) ?? null,
      },
      payload: { decks: [deck], ...rows },
    });
  }
  sql += deleteCardRowsSql(allCardIds);
  // カードの無いデッキ・行が既に無い id も含めて消す（今までの deleteDecksBulk と同じ）
  sql += `DELETE FROM cards WHERE deckId IN (${inList(ids)});\n`;
  sql += `DELETE FROM decks WHERE id IN (${inList(ids)});\n`;
  await execInTransaction(db, sql);
}

/**
 * カードをゴミ箱へ移す（1枚ずつ別の行＝1枚ずつ戻せる）。
 * `deleteCard`・`deleteCardsBulk` の中身。`deckIds` は cardCount を数え直すデッキ（今までと同じ引数）。
 */
export async function moveCardsToTrash(
  db: SQLiteDatabase,
  cardIds: readonly string[],
  deckIds: string | readonly string[],
  now = new Date(),
): Promise<void> {
  const ids = Array.from(new Set(cardIds));
  if (ids.length === 0) return;
  const deletedAt = now.toISOString();
  const rows = await collectCardRows(db, ids);
  const deckNames = new Map<string, string>();
  const cardDeckIds = Array.from(new Set(rows.cards.map((c) => String(c.deckId))));
  for (const chunk of chunks(cardDeckIds)) {
    for (const d of await db.getAllAsync<{ id: string; name: string }>(`SELECT id, name FROM decks WHERE id IN (${inList(chunk)})`)) {
      deckNames.set(d.id, d.name);
    }
  }
  const byCard = <T extends CardChildTable>(t: T, cardId: string) => rows[t].filter((r) => r.cardId === cardId);
  let sql = '';
  for (const card of rows.cards) {
    const cardId = String(card.id);
    const deckId = String(card.deckId);
    const contents = byCard('card_contents', cardId);
    sql += trashRowSql({
      kind: 'card',
      itemId: cardId,
      deckId,
      deckName: deckNames.get(deckId) ?? null,
      cardCount: 1,
      deletedAt,
      display: { frontContent: (contents[0]?.frontContent as string | undefined) ?? '[]' },
      payload: {
        decks: [],
        cards: [card],
        card_contents: contents,
        card_tags: byCard('card_tags', cardId),
        reviews: byCard('reviews', cardId),
        review_logs: byCard('review_logs', cardId),
        grade_logs: byCard('grade_logs', cardId),
      },
    });
  }
  sql += deleteCardRowsSql(ids);
  const targets = typeof deckIds === 'string' ? [deckIds] : [...deckIds];
  sql += recountDecksSql([...targets, ...cardDeckIds], deletedAt);
  await execInTransaction(db, sql);
}

// ---------------------------------------------------------------------------
// 一覧・件数
// ---------------------------------------------------------------------------

type RawTrash = {
  id: string;
  kind: TrashKind;
  itemId: string;
  deckId: string | null;
  deckName: string | null;
  cardCount: number;
  deletedAt: string;
  display: string;
};

function toTrashItem(r: RawTrash): TrashItem {
  let display: TrashDisplay = {};
  try {
    display = JSON.parse(r.display) as TrashDisplay;
  } catch {}
  return {
    id: r.id,
    kind: r.kind,
    itemId: r.itemId,
    deckId: r.deckId,
    deckName: r.deckName,
    cardCount: r.cardCount,
    deletedAt: r.deletedAt,
    expiresAt: trashExpiresAt(r.deletedAt),
    display,
  };
}

export function trashExpiresAt(deletedAt: string): string {
  const t = Date.parse(deletedAt);
  return Number.isNaN(t) ? deletedAt : new Date(t + TRASH_RETENTION_DAYS * DAY_MS).toISOString();
}

/** ゴミ箱の中身（新しく消した順）。payload は読まない */
export async function listTrash(db: SQLiteDatabase, kind?: TrashKind): Promise<TrashItem[]> {
  const rows = await db.getAllAsync<RawTrash>(
    `SELECT id, kind, itemId, deckId, deckName, cardCount, deletedAt, display FROM trash
     ${kind ? 'WHERE kind = ?' : ''} ORDER BY deletedAt DESC, id`,
    kind ? [kind] : [],
  );
  return rows.map(toTrashItem);
}

export async function countTrash(db: SQLiteDatabase): Promise<{ decks: number; cards: number }> {
  const rows = await db.getAllAsync<{ kind: string; n: number }>('SELECT kind, COUNT(*) AS n FROM trash GROUP BY kind');
  const get = (k: string) => rows.find((r) => r.kind === k)?.n ?? 0;
  return { decks: get('deck'), cards: get('card') };
}

// ---------------------------------------------------------------------------
// 戻す先の確認（docs/067 の B）
// ---------------------------------------------------------------------------

export type TrashDeckState =
  /** 元のデッキが一覧にある（アーカイブ中も含む）→ そこへ戻す */
  | { state: 'live' }
  /** 元のデッキもゴミ箱にある →［デッキも戻す］［別のデッキを選ぶ］ */
  | { state: 'trash'; trashId: string }
  /** 元のデッキがもう無い → 戻す先を選ぶ（新規作成の名前に元のデッキ名） */
  | { state: 'gone' };

export async function getTrashDeckState(db: SQLiteDatabase, deckId: string | null): Promise<TrashDeckState> {
  if (!deckId) return { state: 'gone' };
  const live = await db.getFirstAsync<{ id: string }>('SELECT id FROM decks WHERE id = ?', [deckId]);
  if (live) return { state: 'live' };
  const trashed = await db.getFirstAsync<{ id: string }>(
    "SELECT id FROM trash WHERE kind = 'deck' AND itemId = ? ORDER BY deletedAt DESC LIMIT 1",
    [deckId],
  );
  return trashed ? { state: 'trash', trashId: trashed.id } : { state: 'gone' };
}

// ---------------------------------------------------------------------------
// 戻す（docs/067 の B・C）
// ---------------------------------------------------------------------------

export class TrashTargetDeckMissingError extends Error {
  constructor(public readonly deckId: string) {
    super(`restore target deck not found: ${deckId}`);
  }
}

export type TrashRestoreRequest = {
  trashId: string;
  /** カードの戻す先（省略＝元のデッキ）。デッキの行では使わない */
  targetDeckId?: string;
  /**
   * 068：復元画面の取り込みだけが渡す。このカードだけを戻す（値＝元のデッキがもう一覧に無いときの戻す先）。
   * デッキの行に渡すと、デッキは戻さず、行もゴミ箱に残す（残りのカードは後で戻せる。戻したカードは「既にある」で飛ぶ）。
   */
  onlyCards?: Map<string, string>;
};

export type TrashRestoreResult = {
  /** 戻したカードの枚数（デッキの配下を含む） */
  restoredCards: number;
  /** 同じ id が既にあって飛ばしたカードの枚数（C） */
  skippedCards: number;
  /** 戻したデッキの数（既にあって設定を今のままにしたデッキは含めない） */
  restoredDecks: number;
};

/**
 * ゴミ箱から戻す。デッキの行を先に処理する（同じ呼び出しで「デッキも戻す」＋カードを渡せる）。
 *
 * - 同じ id のカードが既にあれば、そのカードは**丸ごと**飛ばす（本文も学習の記録も触らない＝C）。
 * - デッキが既にあれば、デッキの設定は今のまま、今そのデッキに無いカードだけ足す。
 * - タグの紐付けは、タグが今もあるものだけ戻す（タグは作り直さない）。
 * - 並び順：元のデッキへ戻すなら元の sortOrder が空いていればその位置・埋まっていれば末尾／別のデッキへは末尾。
 *   デッキのホームの並びも同じ。
 * - 飛ばしたものがあっても、処理した行はゴミ箱から外す。
 * - カードの戻す先のデッキが無ければ `TrashTargetDeckMissingError`（何も書かない）。
 */
export async function restoreFromTrash(
  db: SQLiteDatabase,
  requests: readonly TrashRestoreRequest[],
  now = new Date(),
): Promise<TrashRestoreResult> {
  const { sql, touchedDecks, result } = await buildRestoreSql(db, requests);
  if (requests.length === 0) return result;
  await execInTransaction(db, sql + recountDecksSql(touchedDecks, now.toISOString()));
  return result;
}

/**
 * ゴミ箱から戻す SQL を組み立てる（実行はしない）。復元画面の取り込み（`mergeDecksFromBackup`）が、自分の
 * トランザクションの中で「ゴミ箱から戻す → その上に追加・上書き」を1つにするために使う（068 決定 E）。
 * ⚠️ 枚数の数え直しは含まない＝`recountDecksSql` はデッキの `updatedAt` を今にするので、そのまま追加・上書きすると
 * バックアップのデッキ設定が必ず負ける。
 *
 * @param willExist まだ一覧に無いが、呼び出し側がこの後で作るデッキ（戻す先にしてよい）
 */
export async function buildRestoreSql(
  db: SQLiteDatabase,
  requests: readonly TrashRestoreRequest[],
  willExist: readonly string[] = [],
): Promise<{ sql: string; touchedDecks: Set<string>; result: TrashRestoreResult }> {
  const result: TrashRestoreResult = { restoredCards: 0, skippedCards: 0, restoredDecks: 0 };
  const touchedDecks = new Set<string>();
  if (requests.length === 0) return { sql: '', touchedDecks, result };

  type Loaded = { req: TrashRestoreRequest; kind: TrashKind; payload: TrashPayload };
  const loaded: Loaded[] = [];
  for (const req of requests) {
    const row = await db.getFirstAsync<{ kind: TrashKind; payload: string }>('SELECT kind, payload FROM trash WHERE id = ?', [req.trashId]);
    if (!row) continue;
    let payload: TrashPayload;
    try {
      payload = JSON.parse(row.payload) as TrashPayload;
    } catch {
      continue;
    }
    loaded.push({ req, kind: row.kind, payload });
  }
  // デッキを先に（カードの戻す先になりうる）
  loaded.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'deck' ? -1 : 1));

  const cols: Record<string, Set<string>> = {};
  for (const t of ['decks', 'cards', ...CARD_CHILD_TABLES]) cols[t] = await tableColumns(db, t);

  const liveDecks = new Set((await db.getAllAsync<{ id: string }>('SELECT id FROM decks')).map((r) => r.id));
  const liveTags = new Set((await db.getAllAsync<{ id: string }>('SELECT id FROM tags')).map((r) => r.id));
  const deckOrders = new Set(
    (await db.getAllAsync<{ sortOrder: number | null }>('SELECT sortOrder FROM decks')).map((r) => r.sortOrder ?? 0),
  );
  let deckMaxOrder = Math.max(0, ...deckOrders);
  // デッキごとのカードの sortOrder（使っている番号と最大）。必要になったデッキだけ読む
  const cardOrders = new Map<string, { used: Set<number>; max: number }>();
  const ordersOf = async (deckId: string) => {
    let o = cardOrders.get(deckId);
    if (!o) {
      const used = new Set(
        (await db.getAllAsync<{ sortOrder: number | null }>('SELECT sortOrder FROM cards WHERE deckId = ?', [deckId])).map((r) => r.sortOrder ?? 0),
      );
      o = { used, max: Math.max(0, ...used) };
      cardOrders.set(deckId, o);
    }
    return o;
  };
  const restoredCardIds = new Set<string>();

  let sql = '';

  const restoreCards = async (payload: TrashPayload, req: TrashRestoreRequest, targetDeckId: string | undefined) => {
    for (const card of payload.cards) {
      const cardId = String(card.id);
      const fallback = req.onlyCards?.get(cardId);
      if (req.onlyCards && fallback === undefined) continue;
      const originalDeckId = String(card.deckId);
      const deckId = targetDeckId ?? (fallback !== undefined && !liveDecks.has(originalDeckId) ? fallback : originalDeckId);
      if (!liveDecks.has(deckId) && !willExist.includes(deckId)) throw new TrashTargetDeckMissingError(deckId);
      const exists = restoredCardIds.has(cardId) || !!(await db.getFirstAsync('SELECT id FROM cards WHERE id = ?', [cardId]));
      if (exists) {
        result.skippedCards++;
        continue;
      }
      const orders = await ordersOf(deckId);
      const original = typeof card.sortOrder === 'number' ? card.sortOrder : null;
      const sortOrder =
        deckId === originalDeckId && original !== null && !orders.used.has(original) ? original : orders.max + 1;
      orders.used.add(sortOrder);
      orders.max = Math.max(orders.max, sortOrder);
      sql += insertSql('cards', { ...card, deckId, sortOrder }, cols.cards);
      for (const t of CARD_CHILD_TABLES) {
        for (const r of payload[t].filter((x) => x.cardId === cardId)) {
          if (t === 'card_tags' && !liveTags.has(String(r.tagId))) continue;
          // grade_logs の id は連番（AUTOINCREMENT）＝元の番号は付け直す（他の記録とぶつかって黙って捨てられないように）
          const { id: _logId, ...withoutId } = r;
          sql += insertSql(t, t === 'grade_logs' ? withoutId : r, cols[t], 'INSERT OR IGNORE');
        }
      }
      restoredCardIds.add(cardId);
      touchedDecks.add(deckId);
      result.restoredCards++;
    }
  };

  for (const { req, kind, payload } of loaded) {
    if (kind === 'deck' && req.onlyCards) {
      await restoreCards(payload, req, undefined);
      continue; // 行は残す
    }
    if (kind === 'deck') {
      const deck = payload.decks[0];
      if (!deck) continue;
      const deckId = String(deck.id);
      if (!liveDecks.has(deckId)) {
        const original = typeof deck.sortOrder === 'number' ? deck.sortOrder : null;
        const sortOrder = original !== null && !deckOrders.has(original) ? original : deckMaxOrder + 1;
        deckOrders.add(sortOrder);
        deckMaxOrder = Math.max(deckMaxOrder, sortOrder);
        sql += insertSql('decks', { ...deck, sortOrder, cardCount: 0 }, cols.decks);
        liveDecks.add(deckId);
        result.restoredDecks++;
      }
      touchedDecks.add(deckId);
      await restoreCards(payload, req, undefined);
    } else {
      await restoreCards(payload, req, req.targetDeckId);
    }
    sql += `DELETE FROM trash WHERE id = ${lit(req.trashId)};\n`;
  }
  return { sql, touchedDecks, result };
}

// ---------------------------------------------------------------------------
// 完全に削除・期限切れの掃除
// ---------------------------------------------------------------------------

/**
 * 手で完全に削除する。ゴミ箱の行しか変わらずトリガーが無いので、同期の番号を明示的に進める
 * （ユーザーの操作＝作業。進めないと上がらず、相手の端末のゴミ箱に残る＝docs/067 の D）。
 * 画像は次の起動で `cleanupOrphanImages` が掃除する。
 */
export async function deleteTrashPermanently(db: SQLiteDatabase, trashIds: readonly string[]): Promise<void> {
  if (trashIds.length === 0) return;
  let sql = '';
  for (const chunk of chunks(trashIds)) sql += `DELETE FROM trash WHERE id IN (${inList(chunk)});\n`;
  sql += SYNC_BUMP_SQL + '\n' + DATA_BUMP_SQL + '\n';
  await execInTransaction(db, sql);
}

/**
 * 期限切れ（deletedAt から7日）を消す。**作業に数えない**（番号を進めない＝2台とも同じ deletedAt で
 * 自分で掃除するので食い違わない。数えると、起動しただけの端末の版が相手のカード編集に勝って上がる）。
 * 呼ぶ場所：起動時（画像の掃除の前）・ゴミ箱の画面を開いたとき・iCloud のダウンロードの後・すべて置き換えの後。
 * @returns 消した件数
 */
export async function purgeExpiredTrash(db: SQLiteDatabase, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - TRASH_RETENTION_DAYS * DAY_MS).toISOString();
  const row = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM trash WHERE deletedAt <= ?', [cutoff]);
  const n = row?.n ?? 0;
  if (n > 0) await db.runAsync('DELETE FROM trash WHERE deletedAt <= ?', [cutoff]);
  return n;
}

/** 画像の参照集計（`getReferencedImageFilenames`）用：ゴミ箱の行が参照する画像の uri を集める */
export function imageUrisInTrashPayload(rawPayload: string, parseDeckImages: (raw: string | null) => { uri: string }[]): string[] {
  const out: string[] = [];
  let payload: Partial<TrashPayload>;
  try {
    payload = JSON.parse(rawPayload) as Partial<TrashPayload>;
  } catch {
    return out;
  }
  for (const c of payload.card_contents ?? []) {
    for (const key of ['frontContent', 'backContent', 'memoContent']) {
      const json = c[key];
      if (typeof json !== 'string') continue;
      try {
        for (const b of JSON.parse(json) as { type: string; uri?: string }[]) {
          if (b.type === 'image' && b.uri) out.push(b.uri);
        }
      } catch {}
    }
  }
  for (const d of payload.decks ?? []) {
    for (const img of parseDeckImages((d.htmlImages as string | null) ?? null)) out.push(img.uri);
  }
  return out;
}
