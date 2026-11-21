import type { RemoteDbMeta } from "@/lib/sync/remoteDbName";

/**
 * 同期の向きの判定（`decideDirection`）とその材料。
 *
 * もとは `syncEngine.ts` の中にあったが、iCloud まわりのモジュールを読まずに検証ハーネス
 * （`npm run verify:db`）から呼べるよう、066 で切り出した（064 の `replaceTables.ts` と同じ）。
 * ⚠️ ここに iCloud・ストア・ファイルの依存を持ち込まない（検証から読めなくなる）。
 */

/**
 * DB スキーマ互換性の判定に使うバージョン番号。
 * スキーマに後方互換性のない変更を加えたときにインクリメントする。
 * リモートの schemaVersion がローカルより新しい場合はダウンロードを拒否する。
 */
export const SYNC_SCHEMA_VERSION = 1;

export type SyncAction = "upload" | "download" | "auto" | "background-upload";

export class SchemaVersionMismatchError extends Error {
  constructor(
    public localVersion: number,
    public remoteVersion: number,
  ) {
    super(
      `Schema version mismatch: local=${localVersion} remote=${remoteVersion}`,
    );
    this.name = "SchemaVersionMismatchError";
  }
}

export class NoRemoteBackupError extends Error {
  constructor() {
    super("No remote backup found");
    this.name = "NoRemoteBackupError";
  }
}

/**
 * ローカルの変更状況（`sync_state`）。
 * - version / changedAt：同期するテーブル全部（設定を含む）の変更で進む＝アップロードするかの判定
 * - dataVersion / dataChangedAt：設定以外（デッキ・カード・学習など）の変更でだけ進む（066）＝
 *   「この端末の作業」があるか・両方に作業があるときの比較に使う
 */
export interface LocalChangeInfo {
  version: number;
  changedAt: number;
  dataVersion: number;
  dataChangedAt: number;
}

/** 判定に要るリモートの状態（`icloud.ts` の `RemoteStatus` のうち判定が見る部分） */
export interface RemoteStatusForDirection {
  exists: boolean;
  meta: RemoteDbMeta | null;
}

/**
 * リモート版の識別子（端末をまたいで一意）。`${deviceId}:${updatedAt}`。
 * リモート変更検知はこの識別子の一致/不一致で行う（時刻の大小比較は端末間の時計ズレに弱い）。
 */
export function remoteMetaId(meta: RemoteDbMeta): string {
  return `${meta.deviceId}:${meta.updatedAt}`;
}

/**
 * リモートに「この端末がまだ取り込んでいない版」があるかを判定する。
 * 識別子（deviceId:updatedAt）の一致で見るため、端末間の時計ズレに左右されない。
 * これにより、相手端末の時計が進んでいて updatedAt が小さく見える更新でも取りこぼさない
 * （旧来の `updatedAt > watermark` 比較では、後から伝播してきた相手の更新を「古い」と
 * 誤判定して永久に取り込まず、2端末が各自の変更を抱えたまま固着するバグがあった）。
 * lastRemoteId が未保存（このフィールド導入前の旧データ）のときのみ、旧来のタイムスタンプ比較にフォールバックする。
 */
export function isRemoteNew(
  meta: RemoteDbMeta,
  lastRemoteId: string | null,
  remoteWatermark: number | null,
  lastSyncedAt: number | null,
): boolean {
  if (lastRemoteId != null) return remoteMetaId(meta) !== lastRemoteId;
  return meta.updatedAt > (remoteWatermark ?? lastSyncedAt ?? 0);
}

/**
 * 同期方向を決定。null は no-op（同期する必要なし）。
 *
 * 判定方針：
 * - ローカル変更は sync_state.localVersion で判定（lastSyncedVersion からの差分）。
 *   ファイル mtime は起動やチェックポイントでも進むため使わない。
 * - リモート変更は remote.meta.updatedAt が lastSyncedAt より新しいかで判定。
 * - lastSyncedAt が null（再インストール直後・初回）はリモートがあれば必ず download。
 * - 両方変更（コンフリクト）は LWW：local.changedAt と remote.meta.updatedAt の新しい方。
 */
export function decideDirection(
  action: SyncAction,
  remote: RemoteStatusForDirection,
  local: LocalChangeInfo,
  lastSyncedAt: number | null,
  lastSyncedVersion: number | null,
  // 追いついているリモート版の updatedAt（lastRemoteId 未保存の旧データ移行時のフォールバック用）。
  remoteWatermark: number | null,
  // 追いついているリモート版の識別子（remoteChanged 判定の主基準。時計ズレに強い）。
  lastRemoteId: string | null,
  // 066：前回の同期の時点の dataVersion（設定以外の変更の番号）。null＝まだ控えていない（066 へ更新した直後）
  lastSyncedDataVersion: number | null = null,
): "upload" | "download" | null {
  if (action === "upload") return "upload";
  if (action === "download") {
    if (!remote.exists) throw new NoRemoteBackupError();
    return "download";
  }

  const neverSynced = lastSyncedAt == null;
  const localChanged =
    lastSyncedVersion != null && local.version > lastSyncedVersion;

  // リモートに有効な版（一意名 DB ファイル）が1つも見当たらないケース。
  // 【データ安全上の最重要ガード】
  // 既に同期済みの端末（neverSynced=false）でリモートが空に見えるのは、ほぼ iCloud の
  // クロスデバイス伝播の遅延か、旧形式データからの移行途中（新形式の版がまだ無い）である。
  // ここで古いローカルをアップロードすると、相手がたった今上げた新しいデータを
  // 上書きして破壊しうる（実際に発生したバグ）。そのため「一度も同期していない端末」だけを
  // 初回バックアップとしてアップロードし、同期済みの端末は何もしない（次回の同期で正しい
  // リモートを観測して解決する）。リモートが恒久的に消えた／旧形式のみの場合の再 publish は
  // 手動「強制アップロード」で行える（その際 pruneOldDbFiles が旧形式・残骸も掃除する）。
  if (!remote.exists || !remote.meta) {
    return neverSynced ? "upload" : null;
  }

  // ここから remote.exists && remote.meta が保証される。
  // スキーマバージョン互換性チェック（ローカルより新しいリモートは扱えない）。
  if (remote.meta.schemaVersion > SYNC_SCHEMA_VERSION) {
    throw new SchemaVersionMismatchError(
      SYNC_SCHEMA_VERSION,
      remote.meta.schemaVersion,
    );
  }

  // === background-upload ===
  // バックグラウンド移行時のアップロード専用。ダウンロード（ツリー入れ替え）は決して起こさない。
  if (action === "background-upload") {
    if (neverSynced) return null; // 未復元状態ではリモートを上書きしない
    // リモートにも変更がある場合は上書き競合になるため、ここではアップせず
    // 次回フォアグラウンドの auto（LWW）に委ねる。
    if (isRemoteNew(remote.meta, lastRemoteId, remoteWatermark, lastSyncedAt))
      return null;
    return localChanged ? "upload" : null;
  }

  // === auto ===
  // この端末で同期したことがない（再インストール・初回有効化）→ リモートを取得して復元
  if (neverSynced) return "download";

  const remoteChanged = isRemoteNew(
    remote.meta,
    lastRemoteId,
    remoteWatermark,
    lastSyncedAt,
  );

  if (remoteChanged && localChanged) {
    // 066：この端末の変更が設定だけなら、相手の版を取り込む（設定はダウンロードで書き戻すので失われない）。
    // 設定の変更の時刻で LWW に勝ってアップロードすると、相手のカード編集・学習を上書きしてしまう（docs/066 問題3）
    const dataChanged = localDataChanged(local, lastSyncedDataVersion);
    if (!dataChanged) return "download";
    // 両方で変更：LWW（直近のタイムスタンプを採用）。066：比べるのは設定以外の作業の時刻（dataChangedAt）＝
    // 「9:50 にカード編集 → 相手が 10:00 にカード編集 → 10:05 に設定を変更」で設定の時刻で勝たないように。
    // 控えが無い（更新直後）ときは今までどおり全部の変更の時刻
    const localTime = lastSyncedDataVersion == null ? local.changedAt : local.dataChangedAt;
    return localTime > remote.meta.updatedAt ? "upload" : "download";
  }
  if (remoteChanged) return "download";
  if (localChanged) return "upload";
  return null;
}

/**
 * 066：前回の同期のあとに、この端末で設定以外の作業（デッキ・カード・学習など）をしたか。
 * 控えが無い（066 へ更新した直後）ときは true＝今までどおり「変更があれば作業」とみなす
 * （控えが無いのに「設定だけ」と見なすと、更新前のカード編集を見落とす）。
 */
export function localDataChanged(local: LocalChangeInfo, lastSyncedDataVersion: number | null): boolean {
  return lastSyncedDataVersion == null || local.dataVersion > lastSyncedDataVersion;
}

/**
 * 「データが更新されました」の判定（`overwritesLocalWork`）に渡す、この端末の作業の有無。
 * 066：設定だけの変更は作業に数えない（ダウンロードで書き戻すので失われない）。
 * 控えが無い（066 へ更新した直後）ときは今までどおり `localVersion`（設定も含む全部）で見る。
 */
export function localWorkSince(
  local: LocalChangeInfo,
  marks: {
    lastSyncedVersion: number | null;
    lastDownloadedVersion: number | null;
    lastSyncedDataVersion: number | null;
    lastDownloadedDataVersion: number | null;
  },
): { sinceDownload: boolean; sinceSync: boolean } {
  const sinceDownload =
    marks.lastDownloadedDataVersion != null
      ? local.dataVersion > marks.lastDownloadedDataVersion
      : marks.lastDownloadedVersion != null && local.version > marks.lastDownloadedVersion;
  const sinceSync =
    marks.lastSyncedDataVersion != null
      ? local.dataVersion > marks.lastSyncedDataVersion
      : marks.lastSyncedVersion != null && local.version > marks.lastSyncedVersion;
  return { sinceDownload, sinceSync };
}

/**
 * アップロードする版の時刻（`meta.updatedAt`）。式と時計のずれへの備えは `syncEngine.ts` のアップロードの
 * コメントのとおり：`max(min(基準, now), min(base, now) + 1)`。
 *
 * 066 3b：基準は**設定以外の作業の時刻**（`dataChangedAt`）。相手はこの時刻を自分の作業の時刻
 * （`dataChangedAt`）と比べる（`decideDirection`）ので、作業どうしの比較になる＝設定だけ変えて上げた版が、
 * 相手のまだ上げていないカード編集に時刻で勝たない。設定だけの変更なら `base + 1`（追いついた版のすぐ後）。
 * `dataChangedAt` が 0（066 へ更新してから設定以外を一度も変えていない）も設定だけの変更と同じ `base + 1`。
 * 今までどおり（全部の変更の時刻）にする場合：
 * - `dataVersion` の控えが無い（066 へ更新した直後）
 * - 追いついた版が無い（`base === 0`＝初めて上げる）＝`base + 1` が 1970 年になってしまう
 */
export function uploadVersionTime(
  local: LocalChangeInfo,
  base: number,
  now: number,
  lastSyncedDataVersion: number | null,
): number {
  const useData = lastSyncedDataVersion != null && base > 0;
  const raw = useData ? local.dataChangedAt : local.changedAt || now;
  const clampedBase = Math.min(base, now) + 1;
  if (useData && raw === 0) return clampedBase;
  return Math.max(Math.min(raw, now), clampedBase);
}

/**
 * 066 3b：取り込む版が、この端末の上げた版をもとにしているか＝上げた設定が相手に届いているか。
 * 届いていれば、その版の時点までの「上げていない設定」の印を消してよい（書き戻すと相手の新しい変更を戻してしまう）。
 * 届いていなければ印を残す＝ダウンロードで書き戻し、次の同期で上げ直す（相手が自分の版を見ないまま上書きしていた）。
 *
 * - 相手の版の `baseUpdatedAt` が、上げた版のどれかの時刻と同じ → その版まで届いている
 * - 自分の上げた版そのもの（同じ端末・同じ時刻）を取り込む → その版まで届いている
 * 上げた版は古い順に並んでいて、後の版は前の版を含む＝見つかった版より前の版も届いている。
 *
 * @returns 消してよい印の番号の上限と、残りの上げた版（届いていなければ null）
 */
export function confirmedUploadedPending<T extends { updatedAt: number; seq: number }>(
  entries: readonly T[],
  meta: RemoteDbMeta,
  deviceId: string,
): { seq: number; rest: T[] } | null {
  let idx = -1;
  entries.forEach((e, i) => {
    const base = meta.baseUpdatedAt != null && e.updatedAt === meta.baseUpdatedAt;
    const own = meta.deviceId === deviceId && e.updatedAt === meta.updatedAt;
    if (base || own) idx = i;
  });
  if (idx < 0) return null;
  return { seq: entries[idx].seq, rest: entries.slice(idx + 1) };
}
