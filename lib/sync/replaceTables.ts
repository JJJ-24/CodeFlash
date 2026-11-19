import type { SQLiteDatabase } from "expo-sqlite";

/**
 * ダウンロードした DB（と自動バックアップからの「すべて置き換え」）でローカルのデータを入れ替える処理。
 *
 * もとは `syncEngine.ts` の中にあったが、iCloud まわりのモジュールを読まずに検証ハーネス
 * （`npm run verify:db`）から呼べるよう、064 で切り出した。
 */

// ダウンロード DB から入れ替えるテーブル（親→子の順。FK は未設定だが論理順を維持）
// ⚠️ lib/database/schema.ts の SYNC_TRACKED_TABLES（トリガー）と対にする＝片方だけだと
//    「変更で同期は始まるのに、受け取る側がコピーしない」になる。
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
 */
export async function replaceLocalDataFromDownloadedDb(
  db: SQLiteDatabase,
  downloadedPath: string,
): Promise<void> {
  const plain = downloadedPath.replace(/^file:\/\//, "");
  const escaped = plain.replace(/'/g, "''");
  // ATTACH は接続ローカルなので、同一接続で動く withTransactionAsync を使う
  // （withExclusiveTransactionAsync は別接続で実行され ATTACH が見えず "unknown database remotedb" になる）。
  await db.execAsync(`ATTACH DATABASE '${escaped}' AS remotedb;`);
  try {
    await db.withTransactionAsync(async () => {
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
    });
  } finally {
    await db.execAsync("DETACH DATABASE remotedb;");
  }
}
