import type { SQLiteDatabase } from "expo-sqlite";

import { PENDING_SCHEDULES_KEY } from "@/lib/database/schema";

/**
 * ダウンロードした DB（と自動バックアップからの「すべて置き換え」）でローカルのデータを入れ替える処理。
 *
 * もとは `syncEngine.ts` の中にあったが、iCloud まわりのモジュールを読まずに検証ハーネス
 * （`npm run verify:db`）から呼べるよう、064 で切り出した。
 */

// ダウンロード DB から入れ替えるテーブル（親→子の順。FK は未設定だが論理順を維持）
// ⚠️ lib/database/schema.ts の SYNC_TRACKED_TABLES（トリガー）と対にする＝片方だけだと
//    「変更で同期は始まるのに、受け取る側がコピーしない」になる。唯一の例外は 067 の trash（下）。
// 064：app_settings は端末の「設定の同期」のトグルに関係なく常に入れ替える（DB は全端末共通の写しのまま
//      保つ。トグルが効くのは DB から設定へ反映するかどうかだけ＝lib/settingsSync.ts）。
export const SYNC_TABLES = [
  "decks",
  "tags",
  "cards",
  "card_contents",
  "card_tags",
  "reviews",
  "review_logs",
  "grade_logs",
  "app_settings",
  // 064 Phase 3：通知のスケジュール。通知を同期しない端末はスケジュールを AsyncStorage に退避して
  // そちらを使うので、ここでは常に入れ替える（lib/database/notifications.ts）。
  "notification_schedules",
  // 067：ゴミ箱。⚠️ ここ（入れ替え）にだけ入れ、SYNC_TRACKED_TABLES（変更の追跡）には入れない＝
  // 「必ず対にする」の唯一の例外。期限切れの掃除を作業に数えないため（docs/067 の D）。
  // ほかのテーブルと親子関係が無いので位置はどこでもよい。
  "trash",
] as const;

async function tableColumns(
  db: SQLiteDatabase,
  schema: string,
  table: string,
): Promise<string[]> {
  const rows = await db.getAllAsync<{ name: string }>(
    `PRAGMA ${schema}.table_info(${table});`,
  );
  return rows.map((r) => r.name);
}

/**
 * ダウンロードした DB の内容で、開いている接続のデータを丸ごと入れ替える。
 * 旧方式（ファイル差し替え＋SQLiteProvider 再マウント）はナビゲーションツリー全体の
 * unmount を伴い、新アーキ(Fabric)の unmountChildComponentView アサーションで
 * クラッシュした。ATTACH＋テーブルコピーなら接続を閉じずに済むのでクラッシュしない。
 * カラムは main と remote の積集合のみコピーするためスキーマ差異にも耐える。
 *
 * ⚠️ 相手の DB にテーブルが無いとき（064 より前のアプリが上げた版・古い自動バックアップの app_settings）は
 * DELETE だけして INSERT を飛ばす＝空になる。設定の反映は「DB に無いキー＝この端末の値を保つ」で受ける。
 *
 * 066：`keepPendingSettings`（iCloud のダウンロードで true）なら、まだ上げていない設定（`sync_pending_settings`
 * の印の付いたキー・通知のスケジュール）を入れ替えの後にこの端末の値で書き戻す＝相手の版で元に戻さない。
 * 同じトランザクションの中で行うので、設定の反映（`useSettingsSyncBridge`）が相手の値を見ることは無い。
 * 書き戻した行には印を付け直す（次の同期で上がる）。自動バックアップからの「すべて置き換え」（false）は
 * バックアップの時点に戻すのが目的なので書き戻さず、印も消す。
 *
 * @returns 書き戻す**前**の `localVersion`・`dataVersion`＝呼び出し側はこれを「同期済み」として記録する
 *   （書き戻しを同期済みに含めると、次の同期で上がらない）
 */
export async function replaceLocalDataFromDownloadedDb(
  db: SQLiteDatabase,
  downloadedPath: string,
  opts?: { keepPendingSettings?: boolean },
): Promise<{ version: number; dataVersion: number }> {
  const keep = opts?.keepPendingSettings === true;
  const plain = downloadedPath.replace(/^file:\/\//, "");
  const escaped = plain.replace(/'/g, "''");
  let result = { version: 0, dataVersion: 0 };
  // ATTACH は接続ローカルなので、同一接続で動く withTransactionAsync を使う
  // （withExclusiveTransactionAsync は別接続で実行され ATTACH が見えず "unknown database remotedb" になる）。
  await db.execAsync(`ATTACH DATABASE '${escaped}' AS remotedb;`);
  try {
    await db.withTransactionAsync(async () => {
      // 066：書き戻す設定を、入れ替える前に読んでおく
      const pendingKeys = keep
        ? (await db.getAllAsync<{ key: string }>("SELECT key FROM main.sync_pending_settings")).map((r) => r.key)
        : [];
      const keptSettings: { key: string; value: string | null }[] = [];
      for (const k of pendingKeys) {
        if (k === PENDING_SCHEDULES_KEY) continue;
        const row = await db.getFirstAsync<{ value: string | null }>(
          "SELECT value FROM main.app_settings WHERE key = ?",
          [k],
        );
        if (row) keptSettings.push({ key: k, value: row.value });
      }
      const keptSchedules = pendingKeys.includes(PENDING_SCHEDULES_KEY)
        ? await db.getAllAsync<Record<string, unknown>>("SELECT * FROM main.notification_schedules")
        : null;

      // 子から削除
      for (let i = SYNC_TABLES.length - 1; i >= 0; i--) {
        await db.execAsync(`DELETE FROM main.${SYNC_TABLES[i]};`);
      }
      // 親から挿入（main/remote 共通カラムのみ）
      for (const t of SYNC_TABLES) {
        const mainCols = await tableColumns(db, "main", t);
        const remoteCols = new Set(await tableColumns(db, "remotedb", t));
        const shared = mainCols.filter((c) => remoteCols.has(c));
        if (shared.length === 0) continue;
        const colList = shared.map((c) => `"${c}"`).join(",");
        await db.execAsync(
          `INSERT INTO main.${t} (${colList}) SELECT ${colList} FROM remotedb.${t};`,
        );
      }

      // 書き戻す前の番号＝「同期済み」（入れ替えでトリガーが進めたぶんを含む）
      const st = await db.getFirstAsync<{ localVersion: number; dataVersion: number }>(
        "SELECT localVersion, dataVersion FROM main.sync_state WHERE id = 1",
      );
      result = { version: st?.localVersion ?? 0, dataVersion: st?.dataVersion ?? 0 };

      // 入れ替えのトリガーが付けた印を消す（相手の行は「上げていない変更」ではない）
      await db.execAsync("DELETE FROM main.sync_pending_settings;");
      if (!keep) return;

      // 066：書き戻し（値が同じなら書かない＝印も付かない）。書くとトリガーが印を付け直す
      for (const { key, value } of keptSettings) {
        await db.runAsync(
          `INSERT INTO main.app_settings (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE app_settings.value IS NOT excluded.value`,
          [key, value],
        );
      }
      if (keptSchedules) {
        const remoteSchedules = await db.getAllAsync<Record<string, unknown>>(
          "SELECT * FROM main.notification_schedules",
        );
        if (!sameRows(keptSchedules, remoteSchedules)) {
          await db.execAsync("DELETE FROM main.notification_schedules;");
          const cols = new Set(await tableColumns(db, "main", "notification_schedules"));
          for (const row of keptSchedules) {
            const keys = Object.keys(row).filter((c) => cols.has(c));
            await db.runAsync(
              `INSERT INTO main.notification_schedules (${keys.map((c) => `"${c}"`).join(",")}) VALUES (${keys.map(() => "?").join(",")})`,
              keys.map((c) => row[c] as string | number | null),
            );
          }
        }
      }
    });
  } finally {
    await db.execAsync("DETACH DATABASE remotedb;");
  }
  return result;
}

/** 行の集まりが同じか（並びは問わない） */
function sameRows(a: Record<string, unknown>[], b: Record<string, unknown>[]): boolean {
  if (a.length !== b.length) return false;
  const key = (r: Record<string, unknown>) =>
    JSON.stringify(Object.keys(r).sort().map((k) => [k, r[k]]));
  const sa = a.map(key).sort();
  const sb = b.map(key).sort();
  return sa.every((x, i) => x === sb[i]);
}
