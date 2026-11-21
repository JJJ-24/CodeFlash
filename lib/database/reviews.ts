import type { SQLiteDatabase } from 'expo-sqlite';

import type { Review } from '@/types';
import { activeCardCond, localDateDiffDays, localDateOfStored, localDateStr, todayISO, todayLocalRange } from './utils';
import { stabilityMasteryPercent } from '@/lib/mastery';

/** タグIDをキー、due 枚数を値とするマップを一括取得 */
export async function getDueCountPerTag(
  db: SQLiteDatabase
): Promise<Record<string, number>> {
  const { end } = todayLocalRange();
  const rows = await db.getAllAsync<{ tagId: string; count: number }>(
    `SELECT ct.tagId, COUNT(*) as count
     FROM card_tags ct
     JOIN cards c ON ct.cardId = c.id
     LEFT JOIN reviews r ON r.cardId = c.id
     WHERE (r.cardId IS NULL OR r.nextReviewDate < ?) AND ${activeCardCond('c')}
     GROUP BY ct.tagId`,
    [end]
  );
  return Object.fromEntries(rows.map((r) => [r.tagId, r.count]));
}

/** デッキIDをキー、今日学習済みカード数を値とするマップを一括取得 */
export async function getTodayReviewedCountPerDeck(
  db: SQLiteDatabase
): Promise<Record<string, number>> {
  const { start, end } = todayLocalRange();
  const rows = await db.getAllAsync<{ deckId: string; count: number }>(
    `SELECT c.deckId, COUNT(*) as count
     FROM reviews r
     JOIN cards c ON r.cardId = c.id
     WHERE r.lastReviewDate >= ? AND r.lastReviewDate < ? AND ${activeCardCond('c')}
     GROUP BY c.deckId`,
    [start, end]
  );
  return Object.fromEntries(rows.map((r) => [r.deckId, r.count]));
}

/** タグIDをキー、今日学習済みカード数を値とするマップを一括取得 */
export async function getTodayReviewedCountPerTag(
  db: SQLiteDatabase
): Promise<Record<string, number>> {
  const { start, end } = todayLocalRange();
  const rows = await db.getAllAsync<{ tagId: string; count: number }>(
    `SELECT ct.tagId, COUNT(*) as count
     FROM reviews r
     JOIN cards c ON r.cardId = c.id
     JOIN card_tags ct ON c.id = ct.cardId
     WHERE r.lastReviewDate >= ? AND r.lastReviewDate < ? AND ${activeCardCond('c')}
     GROUP BY ct.tagId`,
    [start, end]
  );
  return Object.fromEntries(rows.map((r) => [r.tagId, r.count]));
}

/** デッキIDをキー、due 枚数を値とするマップを一括取得 */
export async function getDueCountPerDeck(
  db: SQLiteDatabase
): Promise<Record<string, number>> {
  const { end } = todayLocalRange();
  const rows = await db.getAllAsync<{ deckId: string; count: number }>(
    `SELECT c.deckId, COUNT(*) as count
     FROM cards c
     LEFT JOIN reviews r ON c.id = r.cardId
     WHERE (r.cardId IS NULL OR r.nextReviewDate < ?) AND ${activeCardCond('c')}
     GROUP BY c.deckId`,
    [end]
  );
  return Object.fromEntries(rows.map((r) => [r.deckId, r.count]));
}

/** タグIDをキー、紐付くカード総数を値とするマップを一括取得 */
export async function getTotalCardCountPerTag(
  db: SQLiteDatabase
): Promise<Record<string, number>> {
  const rows = await db.getAllAsync<{ tagId: string; count: number }>(
    `SELECT ct.tagId, COUNT(*) as count
     FROM card_tags ct
     JOIN cards c ON ct.cardId = c.id
     WHERE ${activeCardCond('c')}
     GROUP BY ct.tagId`
  );
  return Object.fromEntries(rows.map((r) => [r.tagId, r.count]));
}

/** デッキ別: 今日の復習対象カード数（未学習 + 復習期限到来） */
export async function getDueCountByDeck(
  db: SQLiteDatabase,
  deckId: string
): Promise<number> {
  const { end } = todayLocalRange();
  const row = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) as count
     FROM cards c
     LEFT JOIN reviews r ON c.id = r.cardId
     WHERE c.deckId = ? AND (r.cardId IS NULL OR r.nextReviewDate < ?) AND ${activeCardCond('c')}`,
    [deckId, end]
  );
  return row?.count ?? 0;
}

/** デッキ別: 今日学習したカード数（lastReviewDate が今日） */
export async function getTodayReviewedCountByDeck(
  db: SQLiteDatabase,
  deckId: string
): Promise<number> {
  const { start, end } = todayLocalRange();
  const row = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) as count
     FROM reviews r
     JOIN cards c ON r.cardId = c.id
     WHERE c.deckId = ? AND r.lastReviewDate >= ? AND r.lastReviewDate < ? AND ${activeCardCond('c')}`,
    [deckId, start, end]
  );
  return row?.count ?? 0;
}

/** レビュー記録を保存（なければ INSERT、あれば UPDATE） */
export async function saveReview(db: SQLiteDatabase, review: Review, responseTimeMs?: number): Promise<void> {
  await db.runAsync(
    `INSERT INTO reviews (cardId, easeFactor, interval, repetitions, nextReviewDate, lastReviewDate, lastGrade, stability, difficulty, fsrsState, fsrsReps, fsrsLapses, fsrsScheduledDays)
     VALUES (?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(cardId) DO UPDATE SET
       easeFactor        = excluded.easeFactor,
       nextReviewDate    = excluded.nextReviewDate,
       lastReviewDate    = excluded.lastReviewDate,
       lastGrade         = excluded.lastGrade,
       stability         = excluded.stability,
       difficulty        = excluded.difficulty,
       fsrsState         = excluded.fsrsState,
       fsrsReps          = excluded.fsrsReps,
       fsrsLapses        = excluded.fsrsLapses,
       fsrsScheduledDays = excluded.fsrsScheduledDays`,
    [
      review.cardId,
      review.easeFactor,
      review.nextReviewDate,
      review.lastReviewDate,
      review.lastGrade,
      review.stability,
      review.difficulty,
      review.fsrsState,
      review.fsrsReps,
      review.fsrsLapses,
      review.fsrsScheduledDays,
    ]
  );
  await db.runAsync(
    `INSERT OR IGNORE INTO review_logs (cardId, reviewedDate) VALUES (?, ?)`,
    [review.cardId, localDateStr(new Date(review.lastReviewDate))]
  );
  // 同日内の再評価は最後の1回のみを残す（FSRS の「同日 = やり直し」哲学と一貫）
  const localToday = localDateStr(new Date(review.lastReviewDate));
  await db.runAsync(
    `DELETE FROM grade_logs WHERE cardId = ? AND date(reviewedAt, 'localtime') = ?`,
    [review.cardId, localToday]
  );
  await db.runAsync(
    `INSERT INTO grade_logs (cardId, grade, reviewedAt, responseTimeMs) VALUES (?, ?, ?, ?)`,
    [review.cardId, review.lastGrade, review.lastReviewDate, responseTimeMs ?? null]
  );
}

/** カードのレビュー記録を取得（未学習なら null） */
export async function getReviewByCardId(
  db: SQLiteDatabase,
  cardId: string
): Promise<Review | null> {
  return db.getFirstAsync<Review>('SELECT * FROM reviews WHERE cardId = ?', [cardId]);
}

/** デッキ別: 全カードのID */
export async function getAllCardIdsByDeckId(
  db: SQLiteDatabase,
  deckId: string
): Promise<string[]> {
  const rows = await db.getAllAsync<{ id: string }>(
    `SELECT c.id FROM cards c WHERE c.deckId = ? AND ${activeCardCond('c')} ORDER BY c.sortOrder ASC`,
    [deckId]
  );
  return rows.map((r) => r.id);
}

/** デッキ別: 今日学習済みカードのID */
export async function getTodayReviewedCardIdsByDeckId(
  db: SQLiteDatabase,
  deckId: string
): Promise<string[]> {
  const { start, end } = todayLocalRange();
  const rows = await db.getAllAsync<{ id: string }>(
    `SELECT c.id FROM cards c
     JOIN reviews r ON c.id = r.cardId
     WHERE c.deckId = ? AND r.lastReviewDate >= ? AND r.lastReviewDate < ? AND ${activeCardCond('c')}
     ORDER BY c.sortOrder ASC`,
    [deckId, start, end]
  );
  return rows.map((r) => r.id);
}

/**
 * デッキ単位で今日の復習対象カードIDを取得
 * 対象: nextReviewDate < 翌日ローカル0時(UTC) OR レビュー未登録の新規カード
 */
export async function getDueCardIdsByDeckId(
  db: SQLiteDatabase,
  deckId: string
): Promise<string[]> {
  const { end } = todayLocalRange();
  const rows = await db.getAllAsync<{ id: string }>(
    `SELECT c.id FROM cards c
     LEFT JOIN reviews r ON c.id = r.cardId
     WHERE c.deckId = ?
       AND (r.cardId IS NULL OR r.nextReviewDate < ?) AND ${activeCardCond('c')}
     ORDER BY c.sortOrder ASC`,
    [deckId, end]
  );
  return rows.map((r) => r.id);
}

/**
 * タグ単位で今日の復習対象カードIDを取得（デッキ横断）
 */
export async function getDueCardIdsByTagId(
  db: SQLiteDatabase,
  tagId: string
): Promise<string[]> {
  const { end } = todayLocalRange();
  const rows = await db.getAllAsync<{ id: string }>(
    `SELECT c.id FROM cards c
     JOIN card_tags ct ON c.id = ct.cardId
     LEFT JOIN reviews r ON c.id = r.cardId
     WHERE ct.tagId = ?
       AND (r.cardId IS NULL OR r.nextReviewDate < ?) AND ${activeCardCond('c')}
     ORDER BY c.sortOrder ASC`,
    [tagId, end]
  );
  return rows.map((r) => r.id);
}

/** タグ別: 全カードのID（デッキ横断） */
export async function getAllCardIdsByTagId(
  db: SQLiteDatabase,
  tagId: string
): Promise<string[]> {
  const rows = await db.getAllAsync<{ id: string }>(
    `SELECT c.id FROM cards c
     JOIN card_tags ct ON c.id = ct.cardId
     WHERE ct.tagId = ? AND ${activeCardCond('c')}
     ORDER BY c.sortOrder ASC`,
    [tagId]
  );
  return rows.map((r) => r.id);
}

/** タグ別: 今日学習済みカードのID（デッキ横断） */
export async function getTodayReviewedCardIdsByTagId(
  db: SQLiteDatabase,
  tagId: string
): Promise<string[]> {
  const { start, end } = todayLocalRange();
  const rows = await db.getAllAsync<{ id: string }>(
    `SELECT c.id FROM cards c
     JOIN card_tags ct ON c.id = ct.cardId
     JOIN reviews r ON c.id = r.cardId
     WHERE ct.tagId = ? AND r.lastReviewDate >= ? AND r.lastReviewDate < ? AND ${activeCardCond('c')}
     ORDER BY c.sortOrder ASC`,
    [tagId, start, end]
  );
  return rows.map((r) => r.id);
}

/** 今日学習したカード数（lastReviewDate が今日のもの） */
export async function getTodayReviewedCount(db: SQLiteDatabase): Promise<number> {
  const { start, end } = todayLocalRange();
  const row = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) as count
     FROM reviews r
     JOIN cards c ON r.cardId = c.id
     WHERE r.lastReviewDate >= ? AND r.lastReviewDate < ? AND ${activeCardCond('c')}`,
    [start, end]
  );
  return row?.count ?? 0;
}

/**
 * 今後 7 日分の復習予定件数 { date: 'YYYY-MM-DD', count: number }[]（日付は**ローカル**）。
 *
 * ⚠️ 日付は端末のローカル日付で数える（065 Phase 0・2026-11-19 修正）。かつては `nextReviewDate` の
 * 先頭10文字（**UTC の日付**）で数え、7日目の終わりも `toISOString()`（UTC）で作っていた。そのため
 * 日本では 0:00〜9:00 に来る予定のカードが前の日の棒に出て、朝9時より前は7日目の棒が欠けていた。
 * 学習の対象（`nextReviewDate < 今日の終わり〈ローカル〉`）と同じ基準にそろえる＝065 で棒から検索へ
 * 移ったときに、棒の数字と検索の件数が一致するように。
 * 今日の棒は統計画面が上部ブロックの「復習」（`getTodayDueCount`＝期限切れ・未学習を含む）に差し替える。
 */
export async function getUpcomingSchedule(
  db: SQLiteDatabase
): Promise<{ date: string; count: number }[]> {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 7);

  const rows = await db.getAllAsync<{ nextReviewDate: string }>(
    `SELECT r.nextReviewDate
     FROM reviews r
     JOIN cards c ON r.cardId = c.id
     WHERE r.nextReviewDate >= ? AND r.nextReviewDate < ? AND ${activeCardCond('c')}`,
    [start.toISOString(), end.toISOString()]
  );

  const map = new Map<string, number>();
  for (const { nextReviewDate } of rows) {
    const date = dueLocalDate(nextReviewDate);
    map.set(date, (map.get(date) ?? 0) + 1);
  }
  return [...map.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, count]) => ({ date, count }));
}

/** 次回復習日のローカル日付（`localDateOfStored` の別名＝復習予定の棒で使う）。 */
export function dueLocalDate(nextReviewDate: string): string {
  return localDateOfStored(nextReviewDate);
}

/** 学習できるカードが1枚でもあるか判定するための件数（046・非アーカイブのカード数）。
 *  0 のときは未達成リマインダーを出さない＝ユーザーに打つ手がない状態で催促しないため。
 *  `activeCardCond` を使うのでアーカイブ済みデッキ配下のカードも除外される。 */
export async function getActiveCardCount(db: SQLiteDatabase): Promise<number> {
  const row = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) as count FROM cards c WHERE ${activeCardCond('c')}`
  );
  return row?.count ?? 0;
}

/** 全体の今日 due カード数（新規 + 復習） */
export async function getTodayDueCount(db: SQLiteDatabase): Promise<number> {
  const { end } = todayLocalRange();
  const row = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) as count FROM cards c
     LEFT JOIN reviews r ON c.id = r.cardId
     WHERE (r.cardId IS NULL OR r.nextReviewDate < ?) AND ${activeCardCond('c')}`,
    [end]
  );
  return row?.count ?? 0;
}

/** 今日のサマリー用集計（037）: 初学カード数＋今日の平均回答時間。
 *  初学 = 今日「初めて」学習したカード数（review_logs の初回日が今日。上部ブロック「新規」＝今日作成とは別物）。
 *  いずれも過去実績（review_logs / grade_logs ベース）のため activeCardCond は適用しない（032 の方針）。 */
export async function getTodayStudySummary(
  db: SQLiteDatabase
): Promise<{ firstLearnedCount: number; avgResponseTimeMs: number | null }> {
  const { start, end } = todayLocalRange();
  const firstRow = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) as count FROM (
       SELECT cardId, MIN(reviewedDate) as firstDate
       FROM review_logs
       GROUP BY cardId
     ) WHERE firstDate = ?`,
    [todayISO()]
  );
  const timeRow = await db.getFirstAsync<{ avgTime: number | null }>(
    `SELECT AVG(responseTimeMs) as avgTime
     FROM grade_logs
     WHERE reviewedAt >= ? AND reviewedAt < ?`,
    [start, end]
  );
  return {
    firstLearnedCount: firstRow?.count ?? 0,
    avgResponseTimeMs: timeRow?.avgTime ?? null,
  };
}

/** 学習済み・未学習カード数 */
export async function getLearnedUnlearnedCount(
  db: SQLiteDatabase
): Promise<{ learned: number; unlearned: number }> {
  const learnedRow = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) as count FROM reviews r JOIN cards c ON r.cardId = c.id WHERE ${activeCardCond('c')}`
  );
  const unlearnedRow = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) as count FROM cards WHERE id NOT IN (SELECT cardId FROM reviews) AND ${activeCardCond('')}`
  );
  return {
    learned: learnedRow?.count ?? 0,
    unlearned: unlearnedRow?.count ?? 0,
  };
}

/** 全カード：直近評価分布（lastGrade ベース） */
export async function getAllGradeDistribution(
  db: SQLiteDatabase
): Promise<{ again: number; hard: number; normal: number; easy: number; unlearned: number }> {
  const rows = await db.getAllAsync<{ category: string; count: number }>(
    `SELECT
       CASE
         WHEN r.cardId IS NULL THEN 'unlearned'
         WHEN r.lastGrade = 0  THEN 'again'
         WHEN r.lastGrade = 1  THEN 'hard'
         WHEN r.lastGrade = 3  THEN 'easy'
         ELSE 'normal'
       END as category,
       COUNT(*) as count
     FROM cards c
     LEFT JOIN reviews r ON c.id = r.cardId
     WHERE ${activeCardCond('c')}
     GROUP BY category`
  );
  const result = { again: 0, hard: 0, normal: 0, easy: 0, unlearned: 0 };
  for (const row of rows) {
    if (row.category in result) result[row.category as keyof typeof result] = row.count;
  }
  return result;
}

/** デッキ別：カードの直近評価分布（lastGrade ベース） */
export async function getDeckGradeDistribution(
  db: SQLiteDatabase,
  deckId: string
): Promise<{ again: number; hard: number; normal: number; easy: number; unlearned: number }> {
  const rows = await db.getAllAsync<{ category: string; count: number }>(
    `SELECT
       CASE
         WHEN r.cardId IS NULL THEN 'unlearned'
         WHEN r.lastGrade = 0  THEN 'again'
         WHEN r.lastGrade = 1  THEN 'hard'
         WHEN r.lastGrade = 3  THEN 'easy'
         ELSE 'normal'
       END as category,
       COUNT(*) as count
     FROM cards c
     LEFT JOIN reviews r ON c.id = r.cardId
     WHERE c.deckId = ? AND ${activeCardCond('c')}
     GROUP BY category`,
    [deckId]
  );
  const result = { again: 0, hard: 0, normal: 0, easy: 0, unlearned: 0 };
  for (const row of rows) {
    if (row.category in result) result[row.category as keyof typeof result] = row.count;
  }
  return result;
}

/**
 * デッキ別習熟度（学習済み枚数 + 新規枚数 + 習熟度％）、ホーム画面のデッキ順に返す。
 * 習熟度は「カードごとの安定度の％（stabilityMasteryPercent）の平均」＝未学習デッキは null。
 * ⚠️ 安定度を先に平均してから％にしない（対数なので、即答を続けた数枚〈数千日〉に平均が引っ張られる）。
 * 安定度が無い行（FSRS 移行前に学習し、その後復習していないカード）は interval で代用（カード統計と同じ）。
 */
export async function getDeckMasteryList(
  db: SQLiteDatabase
): Promise<{ deckId: string; masteryPct: number | null; learnedCount: number; newCount: number }[]> {
  const [counts, rows] = await Promise.all([
    db.getAllAsync<{ deckId: string; learnedCount: number; newCount: number }>(
      `SELECT c.deckId,
              COUNT(r.cardId) as learnedCount,
              SUM(CASE WHEN r.cardId IS NULL THEN 1 ELSE 0 END) as newCount
       FROM cards c
       LEFT JOIN reviews r ON r.cardId = c.id
       JOIN decks d ON c.deckId = d.id
       WHERE c.archived = 0 AND d.archived = 0
       GROUP BY c.deckId
       ORDER BY d.sortOrder ASC`
    ),
    db.getAllAsync<{ deckId: string; stability: number | null; interval: number | null }>(
      `SELECT c.deckId, r.stability, r.interval
       FROM cards c
       JOIN reviews r ON r.cardId = c.id
       JOIN decks d ON c.deckId = d.id
       WHERE c.archived = 0 AND d.archived = 0`
    ),
  ]);
  const sums = new Map<string, { total: number; n: number }>();
  for (const r of rows) {
    const acc = sums.get(r.deckId) ?? { total: 0, n: 0 };
    acc.total += stabilityMasteryPercent(r.stability ?? r.interval ?? null);
    acc.n += 1;
    sums.set(r.deckId, acc);
  }
  return counts.map((c) => {
    const acc = sums.get(c.deckId);
    return { ...c, masteryPct: acc && acc.n > 0 ? Math.round(acc.total / acc.n) : null };
  });
}

/** 過去7日間の日別学習済みカード数（ローカル日付ベース） */
export async function getPast7DaysReviewedCount(
  db: SQLiteDatabase
): Promise<{ date: string; count: number }[]> {
  const startLocal = new Date();
  startLocal.setDate(startLocal.getDate() - 6);
  const startStr = localDateStr(startLocal);
  const endStr = todayISO();

  // review_logs.reviewedDate はローカル YYYY-MM-DD で保存済み
  const rows = await db.getAllAsync<{ date: string; count: number }>(
    `SELECT reviewedDate AS date, COUNT(*) AS count
     FROM review_logs
     WHERE reviewedDate >= ? AND reviewedDate <= ?
     GROUP BY reviewedDate
     ORDER BY reviewedDate`,
    [startStr, endStr]
  );

  return rows;
}

/** 過去7日間の学習活動（学習あり=1、なし=0） */
export async function getPast7DaysStudyActivity(
  db: SQLiteDatabase
): Promise<{ date: string; count: number }[]> {
  const rows = await getPast7DaysReviewedCount(db);
  return rows.map((r) => ({ date: r.date, count: r.count > 0 ? 1 : 0 }));
}

/** 指定日以降の日別学習枚数（review_logs ベース） */
export async function getDailyReviewCounts(
  db: SQLiteDatabase,
  startDate: string
): Promise<{ date: string; count: number }[]> {
  return db.getAllAsync<{ date: string; count: number }>(
    `SELECT reviewedDate AS date, COUNT(*) AS count
     FROM review_logs
     WHERE reviewedDate >= ?
     GROUP BY reviewedDate
     ORDER BY reviewedDate`,
    [startDate]
  );
}

/** 苦手カード（fsrsLapses 多い順・easeFactor 低い順） */
export async function getWeakCards(
  db: SQLiteDatabase,
  limit = 10
): Promise<{ cardId: string; deckId: string; deckName: string; frontContent: string; fsrsLapses: number; easeFactor: number }[]> {
  return db.getAllAsync<{ cardId: string; deckId: string; deckName: string; frontContent: string; fsrsLapses: number; easeFactor: number }>(
    `SELECT c.id as cardId, c.deckId, d.name as deckName,
            cc.frontContent, COALESCE(r.fsrsLapses, 0) as fsrsLapses, r.easeFactor
     FROM cards c
     JOIN card_contents cc ON c.id = cc.cardId
     JOIN decks d ON c.deckId = d.id
     JOIN reviews r ON c.id = r.cardId
     WHERE r.fsrsLapses > 0 AND c.archived = 0 AND d.archived = 0
     ORDER BY r.fsrsLapses DESC, r.easeFactor ASC
     LIMIT ?`,
    [limit]
  );
}

/** 月別学習枚数（review_logs ベース） */
export async function getMonthlyReviewCounts(
  db: SQLiteDatabase
): Promise<{ month: string; count: number }[]> {
  return db.getAllAsync<{ month: string; count: number }>(
    `SELECT substr(reviewedDate, 1, 7) as month, COUNT(*) as count
     FROM review_logs
     GROUP BY month
     ORDER BY month ASC`
  );
}

export async function getMonthlyReviewCountsByGrade(
  db: SQLiteDatabase
): Promise<{ month: string; again: number; hard: number; good: number; easy: number }[]> {
  return db.getAllAsync<{ month: string; again: number; hard: number; good: number; easy: number }>(
    `SELECT
       substr(date(reviewedAt, 'localtime'), 1, 7) as month,
       SUM(CASE WHEN grade = 0 THEN 1 ELSE 0 END) as again,
       SUM(CASE WHEN grade = 1 THEN 1 ELSE 0 END) as hard,
       SUM(CASE WHEN grade = 2 THEN 1 ELSE 0 END) as good,
       SUM(CASE WHEN grade = 3 THEN 1 ELSE 0 END) as easy
     FROM grade_logs
     GROUP BY month
     ORDER BY month ASC`
  );
}

/**
 * 期間内の評価回数をグレード別に合計する（統計タブの4ブロックの元）。
 *
 * `minTotal` を渡すと「期間内に minTotal 回以上評価されたカード」の評価だけを数える＝
 * **評価率モードのランキング（getTopCardsByGrade の `HAVING totalCount >= ?`）と同じ母集団**になる。
 * ⚠️ ブロックだけ全ログで数えると「数字はあるのにタップしても一覧が空」になる（母集団が違うため）。
 * 評価回数・平均回答時間モードは下限が無いので渡さないこと（全ログが正しい母集団）。
 */
export async function getGradeLogTotals(
  db: SQLiteDatabase,
  since?: string,
  deckIds?: string[],
  minTotal?: number
): Promise<{ again: number; hard: number; good: number; easy: number }> {
  const conds: string[] = [];
  const params: (string | number)[] = [];
  const byDeck = !!(deckIds && deckIds.length > 0);
  if (since) { conds.push('gl.reviewedAt >= ?'); params.push(since); }
  if (byDeck) {
    conds.push(`c.deckId IN (${deckIds!.map(() => '?').join(',')})`);
    params.push(...deckIds!);
  }
  if (minTotal != null) {
    // 母集団を絞る条件はランキング側と同じ並び（期間 → デッキ → 回数の下限）で組む。
    const subConds: string[] = [];
    if (since) subConds.push('gl2.reviewedAt >= ?');
    if (byDeck) subConds.push(`c2.deckId IN (${deckIds!.map(() => '?').join(',')})`);
    conds.push(
      `gl.cardId IN (SELECT gl2.cardId FROM grade_logs gl2 ${byDeck ? 'JOIN cards c2 ON gl2.cardId = c2.id' : ''}` +
      `${subConds.length > 0 ? ` WHERE ${subConds.join(' AND ')}` : ''} GROUP BY gl2.cardId HAVING COUNT(*) >= ?)`
    );
    if (since) params.push(since);
    if (byDeck) params.push(...deckIds!);
    params.push(minTotal);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const join = byDeck ? 'JOIN cards c ON gl.cardId = c.id' : '';
  const row = await db.getFirstAsync<{ again: number; hard: number; good: number; easy: number }>(
    `SELECT
       SUM(CASE WHEN gl.grade = 0 THEN 1 ELSE 0 END) as again,
       SUM(CASE WHEN gl.grade = 1 THEN 1 ELSE 0 END) as hard,
       SUM(CASE WHEN gl.grade = 2 THEN 1 ELSE 0 END) as good,
       SUM(CASE WHEN gl.grade = 3 THEN 1 ELSE 0 END) as easy
     FROM grade_logs gl ${join} ${where}`,
    params
  );
  return { again: row?.again ?? 0, hard: row?.hard ?? 0, good: row?.good ?? 0, easy: row?.easy ?? 0 };
}

/** カード別グレード集計（評価回数・グレード別平均回答時間） */
export interface CardGradeStats {
  again: number; hard: number; good: number; easy: number;
  avgTimeAgain: number | null; avgTimeHard: number | null;
  avgTimeGood: number | null; avgTimeEasy: number | null;
  avgTime: number | null;
}

export async function getCardGradeStats(
  db: SQLiteDatabase,
  cardId: string
): Promise<CardGradeStats> {
  const row = await db.getFirstAsync<CardGradeStats>(
    `SELECT
       SUM(CASE WHEN grade = 0 THEN 1 ELSE 0 END) as again,
       SUM(CASE WHEN grade = 1 THEN 1 ELSE 0 END) as hard,
       SUM(CASE WHEN grade = 2 THEN 1 ELSE 0 END) as good,
       SUM(CASE WHEN grade = 3 THEN 1 ELSE 0 END) as easy,
       AVG(CASE WHEN grade = 0 AND responseTimeMs IS NOT NULL THEN responseTimeMs END) as avgTimeAgain,
       AVG(CASE WHEN grade = 1 AND responseTimeMs IS NOT NULL THEN responseTimeMs END) as avgTimeHard,
       AVG(CASE WHEN grade = 2 AND responseTimeMs IS NOT NULL THEN responseTimeMs END) as avgTimeGood,
       AVG(CASE WHEN grade = 3 AND responseTimeMs IS NOT NULL THEN responseTimeMs END) as avgTimeEasy,
       AVG(CASE WHEN responseTimeMs IS NOT NULL THEN responseTimeMs END) as avgTime
     FROM grade_logs WHERE cardId = ?`,
    [cardId]
  );
  return row ?? { again: 0, hard: 0, good: 0, easy: 0, avgTimeAgain: null, avgTimeHard: null, avgTimeGood: null, avgTimeEasy: null, avgTime: null };
}

/** カードの次回学習日（reviews テーブル）。未学習なら null */
export async function getCardNextReviewDate(
  db: SQLiteDatabase,
  cardId: string
): Promise<string | null> {
  const row = await db.getFirstAsync<{ nextReviewDate: string }>(
    `SELECT nextReviewDate FROM reviews WHERE cardId = ?`,
    [cardId]
  );
  return row?.nextReviewDate ?? null;
}

/** カード統計の習熟度用の値（未学習＝null）。stability が無い行（FSRS 移行前に学習し、その後復習していないカード）は interval で代用する */
export async function getCardMasteryInputs(
  db: SQLiteDatabase,
  cardId: string
): Promise<{ easeFactor: number; stabilityDays: number | null } | null> {
  const row = await db.getFirstAsync<{ easeFactor: number; stability: number | null; interval: number | null }>(
    `SELECT easeFactor, stability, interval FROM reviews WHERE cardId = ?`,
    [cardId]
  );
  if (!row) return null;
  return { easeFactor: row.easeFactor, stabilityDays: row.stability ?? row.interval ?? null };
}

/** カードの評価履歴（散布図用・古い順） */
export async function getCardGradeHistory(
  db: SQLiteDatabase,
  cardId: string
): Promise<{ grade: number; reviewedAt: string }[]> {
  return db.getAllAsync<{ grade: number; reviewedAt: string }>(
    `SELECT grade, reviewedAt FROM grade_logs WHERE cardId = ? ORDER BY id ASC`,
    [cardId]
  );
}

/** 4 グレードすべての平均回答時間（ミリ秒）を一括取得。データなしのグレードは null */
export async function getGradeAvgResponseTimes(
  db: SQLiteDatabase,
  since?: string,
  deckIds?: string[]
): Promise<{ again: number | null; hard: number | null; good: number | null; easy: number | null }> {
  const conds: string[] = [];
  const params: (string | number)[] = [];
  if (since) { conds.push('gl.reviewedAt >= ?'); params.push(since); }
  if (deckIds && deckIds.length > 0) {
    conds.push(`c.deckId IN (${deckIds.map(() => '?').join(',')})`);
    params.push(...deckIds);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const join = (deckIds && deckIds.length > 0) ? 'JOIN cards c ON gl.cardId = c.id' : '';
  const row = await db.getFirstAsync<{ again: number | null; hard: number | null; good: number | null; easy: number | null }>(
    `SELECT
       AVG(CASE WHEN gl.grade = 0 AND gl.responseTimeMs IS NOT NULL THEN gl.responseTimeMs END) as again,
       AVG(CASE WHEN gl.grade = 1 AND gl.responseTimeMs IS NOT NULL THEN gl.responseTimeMs END) as hard,
       AVG(CASE WHEN gl.grade = 2 AND gl.responseTimeMs IS NOT NULL THEN gl.responseTimeMs END) as good,
       AVG(CASE WHEN gl.grade = 3 AND gl.responseTimeMs IS NOT NULL THEN gl.responseTimeMs END) as easy
     FROM grade_logs gl ${join} ${where}`,
    params
  );
  return { again: row?.again ?? null, hard: row?.hard ?? null, good: row?.good ?? null, easy: row?.easy ?? null };
}

export type GradeRankingSortBy = 'count' | 'time' | 'rate';

export async function getTopCardsByGrade(
  db: SQLiteDatabase,
  grade: 0 | 1 | 2 | 3,
  limit = 10,
  sortBy: GradeRankingSortBy = 'count',
  since?: string,
  deckIds?: string[],
  minTotal = 1,
  recordableOnly = false
): Promise<{ cardId: string; deckId: string; deckName: string; frontContent: string; gradeCount: number; totalCount: number; avgResponseTimeMs: number | null; archived: boolean }[]> {
  // count モード：評価回数の多い順。同数のときは grade 0/1 は時間 DESC（遅い順）、grade 2/3 は時間 ASC（早い順）。
  // time モード：平均回答時間の遅い順（全グレード共通）。同時間のときは評価回数の多い順。NULL は常に末尾。
  // rate モード：評価率（gradeCount / totalCount）の高い順。同率のときは総回数の多い順（情報量が多い方が上）。
  //   分母極小のノイズ（1回学習で100%等）を除くため、期間内の総評価回数 < minTotal のカードは除外する。
  const responseTimeOrder = grade <= 1 ? 'DESC' : 'ASC';
  let orderBy: string;
  if (sortBy === 'time') {
    orderBy = `avgResponseTimeMs IS NULL, avgResponseTimeMs DESC, gradeCount DESC`;
  } else if (sortBy === 'rate') {
    orderBy = `(CAST(gradeCount AS REAL) / totalCount) DESC, totalCount DESC, avgResponseTimeMs IS NULL, avgResponseTimeMs ${responseTimeOrder}`;
  } else {
    orderBy = `gradeCount DESC, avgResponseTimeMs IS NULL, avgResponseTimeMs ${responseTimeOrder}`;
  }
  const conds: string[] = [];
  const params: (string | number)[] = [grade, grade];
  if (since) { conds.push('gl.reviewedAt >= ?'); params.push(since); }
  if (deckIds && deckIds.length > 0) {
    conds.push(`c.deckId IN (${deckIds.map(() => '?').join(',')})`);
    params.push(...deckIds);
  }
  // recordableOnly：評価しても学習履歴が更新されないカードを落とす。条件は `isGradeRecordable`
  // （lib/database/utils.ts＝学習画面の submitGrade と同じ定義元）を SQL にしたもの＝「reviews に行が無い（未学習）」
  // 「次回復習日が今日以前」「今日学習済み」のどれか。**日付はローカル**＝今日の始まりと終わり（UTC の日時）で挟む。
  // ⚠️ `substr(…, 1, 10)` で切り出さない＝UTC の日付になり、日本では 0:00〜9:00 の日時が前の日に化ける
  //    （2026-11-19 まではそうなっていた）。日付だけの古い行（YYYY-MM-DD）も文字列の大小でそのまま正しく比べられる。
  // ⚠️ 絞り込みは LIMIT の前に掛ける＝取得後に間引くと「TOP10 のうち対象の3件」になり、
  //    対象カードが他に何十枚あってもリストが3行になってしまう。
  const reviewJoin = recordableOnly ? 'LEFT JOIN reviews r ON r.cardId = c.id' : '';
  if (recordableOnly) {
    const { start, end } = todayLocalRange();
    conds.push(`(r.cardId IS NULL OR r.nextReviewDate < ? OR (r.lastReviewDate >= ? AND r.lastReviewDate < ?))`);
    params.push(end, start, end);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  // rate は分母（totalCount）が必要なため全グレードを条件付き集計で数え、対象グレード0件は
  // HAVING で除外する（count/time でも旧 `WHERE gl.grade = ?` と同じ結果になる）。
  const having = sortBy === 'rate'
    ? 'HAVING gradeCount > 0 AND totalCount >= ?'
    : 'HAVING gradeCount > 0';
  if (sortBy === 'rate') params.push(minTotal);
  params.push(limit);
  // 過去実績のためアーカイブ除外はしない（docs/032 の原則）が、UI 側でグレー表示するため
  // 実効アーカイブ（カード自身 or 所属デッキ）を返す。
  const rows = await db.getAllAsync<{
    cardId: string; deckId: string; deckName: string; frontContent: string;
    gradeCount: number; totalCount: number; avgResponseTimeMs: number | null; archived: number;
  }>(
    `SELECT c.id AS cardId, c.deckId, d.name AS deckName, cc.frontContent,
            SUM(CASE WHEN gl.grade = ? THEN 1 ELSE 0 END) AS gradeCount,
            COUNT(gl.id) AS totalCount,
            AVG(CASE WHEN gl.grade = ? THEN gl.responseTimeMs END) AS avgResponseTimeMs,
            (c.archived OR d.archived) AS archived
     FROM grade_logs gl
     JOIN cards c ON gl.cardId = c.id
     JOIN card_contents cc ON c.id = cc.cardId
     JOIN decks d ON c.deckId = d.id
     ${reviewJoin}
     ${where}
     GROUP BY c.id
     ${having}
     ORDER BY ${orderBy}
     LIMIT ?`,
    params
  );
  return rows.map((r) => ({ ...r, archived: !!r.archived }));
}

export async function getCardCorrectRates(
  db: SQLiteDatabase,
  limit = 10
): Promise<{ cardId: string; deckId: string; deckName: string; frontContent: string; correctRate: number; recentCorrectRate: number; totalReviews: number }[]> {
  return db.getAllAsync(
    `SELECT
       c.id AS cardId,
       c.deckId,
       d.name AS deckName,
       cc.frontContent,
       COUNT(gl.id) AS totalReviews,
       ROUND(100.0 * SUM(CASE WHEN gl.grade >= 2 THEN 1 ELSE 0 END) / COUNT(gl.id)) AS correctRate,
       (
         SELECT ROUND(100.0 * SUM(CASE WHEN g2.grade >= 2 THEN 1 ELSE 0 END) / COUNT(g2.id))
         FROM (SELECT grade, id FROM grade_logs WHERE cardId = c.id ORDER BY id DESC LIMIT 10) g2
       ) AS recentCorrectRate
     FROM grade_logs gl
     JOIN cards c ON gl.cardId = c.id
     JOIN card_contents cc ON c.id = cc.cardId
     JOIN decks d ON c.deckId = d.id
     GROUP BY c.id
     HAVING COUNT(gl.id) >= 3
     ORDER BY correctRate ASC, totalReviews DESC
     LIMIT ?`,
    [limit]
  );
}

/**
 * 学習ストリーク日数を計算する
 * 今日から過去に遡り、review_logs に学習記録がある日が連続している日数を返す
 * review_logs.reviewedDate はローカル YYYY-MM-DD で保存されているため変換不要
 */
export async function getStudyStreak(db: SQLiteDatabase): Promise<number> {
  const rows = await db.getAllAsync<{ reviewedDate: string }>(
    `SELECT DISTINCT reviewedDate FROM review_logs`
  );

  if (rows.length === 0) return 0;

  const localDateSet = new Set(rows.map((r) => r.reviewedDate));

  let streak = 0;
  const current = new Date(); // ローカル現在時刻から逆算

  for (let i = 0; i < 365; i++) {
    const y = current.getFullYear();
    const m = String(current.getMonth() + 1).padStart(2, '0');
    const day = String(current.getDate()).padStart(2, '0');
    const localDate = `${y}-${m}-${day}`;

    if (localDateSet.has(localDate)) {
      streak++;
      current.setDate(current.getDate() - 1);
    } else {
      break;
    }
  }

  return streak;
}

/** 草グラフモーダル用の生涯集計（継続・積み上げ系）。
 *  日付ソースは review_logs.reviewedDate（カード×日で1行）で連続・日数・回数を、
 *  学習時間は grade_logs.responseTimeMs（欠測は 0 扱い）で集計する。 */
export interface LifetimeStats {
  /** 最長連続学習日数 */
  longestStreak: number;
  /** 現在の連続学習日数（今日起点で遡る。今日未学習なら 0） */
  currentStreak: number;
  /** 進行中の連続（最後の run）を除いた自己ベスト連続日数。記録更新の状態判定に使う */
  prevBestStreak: number;
  /** 総学習回数（review_logs 行数＝カード×日の延べ回数） */
  totalReviews: number;
  /** 総学習日数（学習した延べ日数） */
  totalDays: number;
  /** 総学習時間（ミリ秒・概算。responseTimeMs 欠測分は含まれない） */
  totalTimeMs: number;
  /** 1日の最高学習回数（review_logs を日別 COUNT した最大値） */
  maxDailyReviews: number;
  /** 1日の最高学習時間（ミリ秒。1回答を MAX_ANSWER_MS でクリップして日別合計した最大値） */
  maxDailyTimeMs: number;
  /** 1ヶ月の最高学習日数（暦月ごとの学習日数の最大値） */
  maxMonthlyDays: number;
  /** 最初に学習した日（YYYY-MM-DD ローカル）。未学習は null */
  firstDate: string | null;
  /** 日別の学習枚数（学習した日だけ・日付昇順）。
   *  `review_logs` は `(cardId, reviewedDate)` が PK ＝1行1枚なので、日別 COUNT はそのまま
   *  **その日に学習した実カード枚数**＝046 の目標枚数と同じ定義になる（同じカードを何度
   *  評価しても1枚）。目標達成日数の集計（`computeGoalDayStats`）がこれを使う。
   *  ⚠️ 過去実績なので `activeCardCond` は掛けない（アーカイブしても実績は消さない規約）＝
   *  今日ぶんだけ学習画面の進捗（アーカイブ除外）と数枚ズレうる。 */
  dailyCounts: { date: string; count: number }[];
  /** 日別の学習時間（ミリ秒・学習した日だけ・日付昇順・**クリップなし**＝`totalTimeMs` と同じ定義）。
   *  バッジの獲得日（`badgeEarnedDates`）が「累計時間が閾値を超えた日」を求めるのに使う。
   *  回答時間の記録（024）より前の日は行が無い＝その期間の獲得日は出せない。 */
  dailyTimeMs: { date: string; timeMs: number }[];
}

/** 「1日の最高学習時間」を求めるときに、1回答あたりの時間を丸める上限（放置=AFK 対策）。5分。 */
const MAX_ANSWER_MS = 5 * 60 * 1000;

/** ドーナツグラフ用の文脈別（全体/デッキ/月）の学習日数と平均回答時間。
 *  grade_logs（cardId・reviewedAt・responseTimeMs）を対象に、deckId/month で絞り込む。 */
export interface ContextTimeStats {
  /** 学習した延べ日数（distinct 日） */
  studyDays: number;
  /** 平均回答時間（ミリ秒。responseTimeMs 欠測は除外。全欠測なら null） */
  avgTimeMs: number | null;
}

export async function getContextTimeStats(
  db: SQLiteDatabase,
  opts: { deckId?: string; month?: string } = {}
): Promise<ContextTimeStats> {
  const conds: string[] = [];
  const params: string[] = [];
  const join = opts.deckId ? 'JOIN cards c ON gl.cardId = c.id' : '';
  if (opts.deckId) { conds.push('c.deckId = ?'); params.push(opts.deckId); }
  if (opts.month) { conds.push("substr(date(gl.reviewedAt, 'localtime'), 1, 7) = ?"); params.push(opts.month); }
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const row = await db.getFirstAsync<{ days: number; avg: number | null }>(
    `SELECT COUNT(DISTINCT date(gl.reviewedAt, 'localtime')) as days,
            AVG(CASE WHEN gl.responseTimeMs IS NOT NULL THEN gl.responseTimeMs END) as avg
     FROM grade_logs gl ${join} ${where}`,
    params
  );
  return { studyDays: row?.days ?? 0, avgTimeMs: row?.avg ?? null };
}

export async function getLifetimeStats(db: SQLiteDatabase): Promise<LifetimeStats> {
  // 学習した日と、その日の枚数を1本のクエリで取る（distinct 日付は行数＝totalDays に等しい）。
  const dailyCounts = await db.getAllAsync<{ date: string; count: number }>(
    `SELECT reviewedDate AS date, COUNT(*) AS count
     FROM review_logs
     GROUP BY reviewedDate
     ORDER BY reviewedDate`
  );
  const dates = dailyCounts.map((r) => r.date);

  let longestStreak = 0;
  // prevRunMax：run が途切れる（新しい run が始まる）たびに、直前に完了した run の長さを記録。
  // 最後の（進行中の）run は加算されないため、ループ後は「進行中を除く自己ベスト」になる。
  let prevRunMax = 0;
  let run = 0;
  let prev: string | null = null;
  for (const d of dates) {
    if (prev !== null && localDateDiffDays(prev, d) === 1) run++;
    else {
      if (run > 0) prevRunMax = Math.max(prevRunMax, run); // 直前に完了した run を確定
      run = 1;
    }
    if (run > longestStreak) longestStreak = run;
    prev = d;
  }

  // 現在の連続日数：今日から過去に遡って連続する学習日を数える（今日未学習なら 0）。
  const dateSet = new Set(dates);
  let currentStreak = 0;
  const cur = new Date();
  for (let i = 0; i < dates.length; i++) {
    const y = cur.getFullYear();
    const mo = String(cur.getMonth() + 1).padStart(2, '0');
    const da = String(cur.getDate()).padStart(2, '0');
    if (dateSet.has(`${y}-${mo}-${da}`)) {
      currentStreak++;
      cur.setDate(cur.getDate() - 1);
    } else break;
  }

  const cntRow = await db.getFirstAsync<{ c: number }>(`SELECT COUNT(*) AS c FROM review_logs`);
  const timeRow = await db.getFirstAsync<{ t: number | null }>(
    `SELECT SUM(responseTimeMs) AS t FROM grade_logs`
  );
  // 日別の学習時間（クリップなし・ローカル日付）。バッジ獲得日の導出用＝合計は totalTimeMs と一致する。
  const dailyTimeMs = await db.getAllAsync<{ date: string; timeMs: number }>(
    `SELECT date(reviewedAt, 'localtime') AS date, SUM(responseTimeMs) AS timeMs
     FROM grade_logs
     WHERE responseTimeMs IS NOT NULL
     GROUP BY date(reviewedAt, 'localtime')
     ORDER BY date`
  );
  // 1日の最高学習回数：日別 COUNT の最大値。
  const maxCntRow = await db.getFirstAsync<{ m: number | null }>(
    `SELECT MAX(c) AS m FROM (SELECT COUNT(*) AS c FROM review_logs GROUP BY reviewedDate)`
  );
  // 1日の最高学習時間：1回答を MAX_ANSWER_MS でクリップ（放置対策）→ ローカル日別合計 → 最大値。
  const maxTimeRow = await db.getFirstAsync<{ m: number | null }>(
    `SELECT MAX(s) AS m FROM (
       SELECT SUM(MIN(responseTimeMs, ?)) AS s
       FROM grade_logs
       WHERE responseTimeMs IS NOT NULL
       GROUP BY date(reviewedAt, 'localtime')
     )`,
    [MAX_ANSWER_MS]
  );
  // 1ヶ月の最高学習日数：暦月（YYYY-MM）ごとの distinct 学習日数を数え、その最大値。
  const maxMonthRow = await db.getFirstAsync<{ m: number | null }>(
    `SELECT MAX(c) AS m FROM (
       SELECT COUNT(DISTINCT reviewedDate) AS c
       FROM review_logs
       GROUP BY substr(reviewedDate, 1, 7)
     )`
  );

  return {
    longestStreak,
    currentStreak,
    prevBestStreak: prevRunMax,
    totalReviews: cntRow?.c ?? 0,
    totalDays: dates.length,
    totalTimeMs: timeRow?.t ?? 0,
    maxDailyReviews: maxCntRow?.m ?? 0,
    maxDailyTimeMs: maxTimeRow?.m ?? 0,
    maxMonthlyDays: maxMonthRow?.m ?? 0,
    firstDate: dates[0] ?? null,
    dailyCounts,
    dailyTimeMs,
  };
}
