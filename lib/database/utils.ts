import type { SQLiteDatabase } from 'expo-sqlite';

export function generateId(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/** 今日のローカル日付を YYYY-MM-DD 形式で返す（タイムゾーン対応） */
export function todayISO(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * ローカル日付における「今日」の UTC タイムスタンプ範囲を返す。
 * UTC ISO 文字列で保存されたカラム（createdAt, lastReviewDate など）との
 * 比較に使用する。
 *   start: 今日のローカル 0:00 を UTC に変換した ISO 文字列
 *   end:   翌日のローカル 0:00 を UTC に変換した ISO 文字列
 */
export function todayLocalRange(): { start: string; end: string } {
  const d = new Date();
  const from = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const to = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
  return { start: from.toISOString(), end: to.toISOString() };
}

/**
 * ローカル日付（YYYY-MM-DD）の1日の範囲を、保存の形（`toISOString()`＝UTC の日時）で返す。
 * 保存された日時をその日に絞る SQL は `>= start AND < end` で挟む（日付だけの古い行 `YYYY-MM-DD` も
 * 文字列の大小で正しくその日に入る）。
 */
export function localDayRange(date: string): { start: string; end: string } {
  const [y, m, d] = date.split('-').map(Number);
  return { start: new Date(y, m - 1, d).toISOString(), end: new Date(y, m - 1, d + 1).toISOString() };
}

/**
 * アクティブ（非アーカイブ）カードの SQL 条件式を返す。
 * カード自身が非アーカイブ かつ 所属デッキが非アーカイブ のものだけが「学習対象」。
 * 「将来指標」（due・新規・未学習・習熟度・学習キュー）のクエリで使う。
 * 過去実績（review_logs / grade_logs ベースのヒートマップ・ストリーク・正答率）には使わない。
 *
 * @param alias カードテーブルのエイリアス（例 'c'）。エイリアス無しのときは '' を渡す。
 */
export function activeCardCond(alias = 'c'): string {
  const p = alias ? `${alias}.` : '';
  return `${p}archived = 0 AND ${p}deckId IN (SELECT id FROM decks WHERE archived = 0)`;
}

/** Date オブジェクトをローカル日付の YYYY-MM-DD 文字列に変換する */
/**
 * 保存された日時（`toISOString()`＝UTC）のローカル日付。⚠️ 先頭10文字を切り出すと **UTC の日付**になり、
 * 日本では 0:00〜9:00 の日時が前の日に化ける（065 で見つけた不具合の原因）。
 * 日付だけの値（`YYYY-MM-DD`・SM-2 時代の古い行）はその日付のまま＝`new Date('YYYY-MM-DD')` は UTC の0時に
 * なり、日本より西のタイムゾーンでは前の日にずれるため。
 */
export function localDateOfStored(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return localDateStr(new Date(value));
}

/**
 * 評価したときに学習の記録（FSRS・`reviews`・ログ）が更新されるカードか。
 * 未学習・次回の予定日が今日以前・今日学習済み（同じ日の評価し直し）のどれか（すべて**ローカルの日付**）。
 * それ以外（予定日より前の先取り）は評価しても記録しない＝学習画面の結果にだけ残る。
 *
 * ⚠️ **判定の定義元はここだけ**：学習画面の評価（`hooks/useStudySession.ts` の `submitGrade`）と、
 * 評価別ランキングの「学習履歴が残るカードのみ」（`getTopCardsByGrade` の `recordableOnly`・SQL で同じ条件）が
 * 同じ判定であること。かつて両方が UTC の日付で判定していて、日本では明日の朝に予定のカードを今夜評価すると
 * 記録が進み、朝に学習したカードを（アプリを開き直した後に）同じ日に評価し直すと記録されなかった（2026-11-19 修正）。
 */
export function isGradeRecordable(
  review: { nextReviewDate: string; lastReviewDate: string | null } | null,
  today: string = todayISO(),
): boolean {
  if (review === null) return true;
  if (localDateOfStored(review.nextReviewDate) <= today) return true;
  return review.lastReviewDate !== null && localDateOfStored(review.lastReviewDate) === today;
}

export function localDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * すでに `orderedIds` の並び（＝配列の添字がそのまま sortOrder）になっているか。
 *
 * ドラッグは**同じ位置に落としたときも `onDragEnd` が走る**ので、素直に書くと順序が
 * 1つも変わっていないのに全行を UPDATE することになる。行を書けば `sync_state` の
 * トリガーが `localVersion` を進めるため、iCloud 同期（＝相手端末での自動バックアップ）が
 * 発生し、しかも並べ替えは `updatedAt` を動かさないので復元画面からは
 * 「何が変わったのか読めない差分」として残る。書く前にこれで確かめて、
 * 変化が無ければ何もしない。
 *
 * @param table 呼び出し側の固定文字列のみ（外部入力を受けない＝SQL に直接埋めてよい）
 */
export async function isSameSortOrder(
  db: SQLiteDatabase,
  table: 'decks' | 'cards' | 'tags',
  orderedIds: string[]
): Promise<boolean> {
  const inList = orderedIds.map((id) => `'${id.replace(/'/g, "''")}'`).join(',');
  const rows = await db.getAllAsync<{ id: string; sortOrder: number }>(
    `SELECT id, sortOrder FROM ${table} WHERE id IN (${inList})`
  );
  // 件数が合わない＝削除済み id が混ざっている等。判断できないので「変化あり」に倒す。
  if (rows.length !== orderedIds.length) return false;
  const current = new Map(rows.map((r) => [r.id, r.sortOrder]));
  return orderedIds.every((id, i) => current.get(id) === i);
}

/** 2つの YYYY-MM-DD ローカル日付の日数差（b - a）。
 *  **DST の影響を避けるため UTC 換算で計算する**（ローカルの Date 差だと夏時間の日に 23/25 時間になる）。
 *  「暦日が連続しているか」（＝差が 1）の判定に使う。 */
export function localDateDiffDays(a: string, b: string): number {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}
