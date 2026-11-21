import type { SQLiteDatabase } from 'expo-sqlite';

/**
 * 064：iCloud に同期する設定の写し（`app_settings`）の読み書き。
 * キーは AsyncStorage のキー、値は AsyncStorage の文字列そのもの（NULL＝キーを消した＝既定値）。
 * 何をいつ書くかは `lib/settingsSync.ts` が決める。ここは DB の操作だけ。
 */

/**
 * 1件書く。**値が同じなら書かない**＝同じ値で UPDATE してもトリガーが localVersion を進め、
 * 同期と相手端末の自動バックアップが走るため（並べ替えの `isSameSortOrder` と同じ理由）。
 * ON CONFLICT の WHERE が偽なら UPDATE 自体が起きないので、トリガーも発火しない。
 */
export async function upsertAppSetting(db: SQLiteDatabase, key: string, value: string | null): Promise<void> {
  await db.runAsync(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE app_settings.value IS NOT excluded.value`,
    [key, value],
  );
}

/** 全件を読む（キー → 値。NULL の行も「消した」として含む＝行が無いキーとは区別する）。 */
export async function getAppSettings(db: SQLiteDatabase): Promise<Map<string, string | null>> {
  const rows = await db.getAllAsync<{ key: string; value: string | null }>('SELECT key, value FROM app_settings');
  return new Map(rows.map((r) => [r.key, r.value]));
}

/**
 * まだ DB に無いキーだけを、**同期の変更として数えずに**入れる（既にあるキーは触らない）。
 *
 * アップデート直後や、DB が入れ替わって行が無くなったとき、この端末の値を DB に置いておくためのもの。
 * 変更として数えると、起動しただけで「この端末に上げていない作業がある」ことになり、相手の版を
 * 取り込むときに競合の案内が出てしまう。入れた値は次に本当の変更をアップロードするときに一緒に上がる。
 * トリガーが進めたぶんだけ localVersion を戻し、その間にほかの変更が無ければ localChangedAt も戻す。
 *
 * @returns 入れた件数
 */
export async function seedAppSettingsSilently(
  db: SQLiteDatabase,
  entries: readonly (readonly [string, string | null])[],
): Promise<number> {
  if (entries.length === 0) return 0;
  let inserted = 0;
  await db.withTransactionAsync(async () => {
    const before = await db.getFirstAsync<{ localVersion: number; localChangedAt: number }>(
      'SELECT localVersion, localChangedAt FROM sync_state WHERE id = 1',
    );
    const pendingBefore = await maxPendingSeq(db);
    for (const [key, value] of entries) {
      const exists = await db.getFirstAsync<{ x: number }>('SELECT 1 AS x FROM app_settings WHERE key = ?', [key]);
      if (exists) continue;
      await db.runAsync('INSERT INTO app_settings (key, value) VALUES (?, ?)', [key, value]);
      inserted++;
    }
    // 066：置いた行に付いた「上げていない」印も消す（変更ではないので、ダウンロードで書き戻す対象にしない）
    if (inserted > 0) {
      await db.runAsync('DELETE FROM sync_pending_settings WHERE seq > ?', [pendingBefore]);
    }
    if (inserted > 0 && before) {
      // SET の右辺は更新前の値で評価される＝CASE の localVersion は戻す前の値
      await db.runAsync(
        `UPDATE sync_state SET
           localChangedAt = CASE WHEN localVersion - ? = ? THEN ? ELSE localChangedAt END,
           localVersion = localVersion - ?
         WHERE id = 1`,
        [inserted, before.localVersion, before.localChangedAt, inserted],
      );
    }
  });
  return inserted;
}

// === 066：まだ iCloud に上げていない設定の印（sync_pending_settings・トリガーが付ける）===

/** いま付いている印の最大の番号（無ければ 0）。アップロードを始める直前に読む。 */
export async function maxPendingSeq(db: SQLiteDatabase): Promise<number> {
  const row = await db.getFirstAsync<{ m: number | null }>('SELECT MAX(seq) AS m FROM sync_pending_settings');
  return row?.m ?? 0;
}

/** アップロードが終わったら、始めた時点までの印を消す（アップロード中に付いた印は残す＝次の同期で上がる）。 */
export async function clearPendingUpTo(db: SQLiteDatabase, seq: number): Promise<void> {
  await db.runAsync('DELETE FROM sync_pending_settings WHERE seq <= ?', [seq]);
}

/** 指定したキーの印を消す（「設定の同期」で項目を OFF にしたとき＝OFF の端末は DB に書き戻さない）。 */
export async function clearPendingForKeys(db: SQLiteDatabase, keys: readonly string[]): Promise<void> {
  for (const k of keys) await db.runAsync('DELETE FROM sync_pending_settings WHERE key = ?', [k]);
}

/** いま印の付いているキー（検証・調査用） */
export async function getPendingKeys(db: SQLiteDatabase): Promise<string[]> {
  const rows = await db.getAllAsync<{ key: string }>('SELECT key FROM sync_pending_settings ORDER BY seq');
  return rows.map((r) => r.key);
}
