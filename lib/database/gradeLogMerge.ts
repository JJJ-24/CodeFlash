import type { SQLiteDatabase } from 'expo-sqlite';

/**
 * 評価の記録（`grade_logs`）を別の表から足す（068 ⑥・復元画面の追加・上書きと JSON インポートの merge で共用）。
 *
 * ⚠️ **`id` で同じ記録かを見ない**：連番（AUTOINCREMENT）なので、2台が別々に学習すると同じ番号が付く。
 * `INSERT OR IGNORE` だと、別のカードの記録でも番号が同じというだけで黙って捨てられる（正答率・評価別ランキング・
 * 学習時間が少なく出る）。ゴミ箱から戻したとき（067）も番号は付け直されるので、番号は記録の目印にならない。
 *
 * 規則＝**カード＋ローカルの日付**で突き合わせる（学習画面の保存＝その日の分を消して1件入れる、と同じ単位）。
 * - その日の記録が今のデータに無い → 番号を付け直して足す
 * - 両方にある → `reviewedAt` の新しい方を残す（同じなら何もしない＝もう一度取り込んでも増えない）
 * - 同じ日に複数ある旧データは、今ある行を勝手にまとめない（取り込む側の方が新しい日だけ入れ替わる）
 *
 * トランザクションの中で呼ぶこと。
 *
 * @param source 取り込む表（`backupdb.grade_logs` / `temp.xxx`）
 * @param sourceCols `source` が持つ列（古いバックアップには無い列がある）
 * @param cardScope 対象のカードを絞る条件（例 `IN (SELECT …)`）。省略＝全部
 */
export async function mergeGradeLogs(
  db: SQLiteDatabase,
  source: string,
  sourceCols: readonly string[],
  cardScope?: string,
): Promise<void> {
  const cols = ['cardId', 'grade', 'reviewedAt', 'responseTimeMs'].filter((c) => sourceCols.includes(c));
  if (!cols.includes('cardId') || !cols.includes('grade') || !cols.includes('reviewedAt')) return;
  const inScope = (alias: string) => `${alias}.cardId ${cardScope ?? 'IS NOT NULL'}`;
  // 日時として読めない値は、その文字列のまま「日」とみなす（NULL どうしは一致しないので、毎回足されてしまう）
  const day = (alias: string) => `COALESCE(date(${alias}.reviewedAt, 'localtime'), ${alias}.reviewedAt)`;
  const newestPerDay = (table: string) =>
    `SELECT g.cardId AS cardId, ${day('g')} AS d, MAX(g.reviewedAt) AS newest FROM ${table} g WHERE ${inScope('g')} GROUP BY 1, 2`;

  // 取り込む側の方が新しい日の分を消す（続く INSERT で入れ替わる）
  await db.execAsync(
    `DELETE FROM main.grade_logs WHERE id IN (
       SELECT m.id FROM main.grade_logs m
       JOIN (${newestPerDay(source)}) s ON s.cardId = m.cardId AND s.d = ${day('m')}
       JOIN (${newestPerDay('main.grade_logs')}) cur ON cur.cardId = s.cardId AND cur.d = s.d
       WHERE s.newest > cur.newest
     );`,
  );
  // その日の記録が無いカードへ足す（id は渡さない＝番号を付け直す）
  const list = cols.map((c) => `"${c}"`).join(',');
  await db.execAsync(
    `INSERT INTO main.grade_logs (${list})
     SELECT ${cols.map((c) => `g."${c}"`).join(',')} FROM ${source} g
     WHERE ${inScope('g')} AND g.grade IS NOT NULL AND g.reviewedAt IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM main.grade_logs m WHERE m.cardId = g.cardId AND ${day('m')} = ${day('g')})
     ORDER BY g.reviewedAt, g.id;`,
  );
}
