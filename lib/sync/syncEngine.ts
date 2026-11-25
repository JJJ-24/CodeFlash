import * as FileSystem from "expo-file-system/legacy";
import type { SQLiteDatabase } from "expo-sqlite";

import { clearPendingUpTo, maxPendingSeq } from "@/lib/database/appSettings";
import { getAllDecks } from "@/lib/database/decks";
import { getAllTags } from "@/lib/database/tags";
import { purgeExpiredTrash } from "@/lib/database/trash";
import {
  cleanupOrphanImages,
  ensureImageDir,
  getReferencedImageFilenames,
  IMAGE_DIR,
} from "@/lib/image";
import {
  beginBackgroundTask,
  endBackgroundTask,
} from "@/modules/background-task";
import { useDeckStore } from "@/store/decks";
import { useProStore } from "@/store/pro";
import { useSyncStore, type SyncErrorCode } from "@/store/sync";
import { useTagStore } from "@/store/tags";

import {
  clearLocalDownloads,
  deleteDownloadedDb,
  deleteRemoteDb,
  deleteRemoteImageFile,
  downloadDb,
  downloadImageFile,
  getRemoteStatus,
  ICloudPaths,
  isICloudAvailable,
  listRemoteImageFilenames,
  uploadDb,
  uploadImageFile,
  type RemoteDbMeta,
} from "./icloud";
import {
  confirmedUploadedPending,
  decideDirection,
  localWorkSince,
  NoRemoteBackupError,
  uploadVersionTime,
  remoteMetaId,
  SchemaVersionMismatchError,
  SYNC_SCHEMA_VERSION,
  type LocalChangeInfo,
  type SyncAction,
} from "@/lib/sync/direction";
import { backupsToDelete, type BackupKind, buildBackupName, parseBackupName, type ParsedBackupName } from "@/lib/sync/localBackups";
import { overwritesLocalWork } from "@/lib/sync/remoteDbName";
import { replaceLocalDataFromDownloadedDb } from "@/lib/sync/replaceTables";
import { getNetworkSnapshot, isOnline } from "./network";

export { NoRemoteBackupError, SchemaVersionMismatchError, SYNC_SCHEMA_VERSION, type SyncAction };

/** ダウンロード復元後、グローバルなインメモリキャッシュ（デッキ・タグ）を DB から再読込する。 */
async function refreshGlobalCaches(db: SQLiteDatabase): Promise<void> {
  const [decks, tags] = await Promise.all([getAllDecks(db), getAllTags(db)]);
  useDeckStore.getState().setDecks(decks);
  useTagStore.getState().setTags(tags);
}

/** 画像 1 枚あたりの転送タイムアウト（iCloud 転送が固まったら 1 枚を諦めて次へ）。 */
const IMAGE_TRANSFER_TIMEOUT_MS = 30_000;

/**
 * 【アップロード方向】ローカル DB が参照する画像のうちリモートに無いものを追加アップロードする。
 * 画像はファイル名が一意・内容不変なので add-only（同名は再アップしない・上書きしない）。
 * meta（コミット標識）を書く前に呼び、ここで失敗したら meta を書かずに中断することで、
 * 相手端末が「参照先の画像が無い DB」を取り込むのを防ぐ。
 */
async function uploadReferencedImages(db: SQLiteDatabase): Promise<void> {
  const referenced = await getReferencedImageFilenames(db);
  if (referenced.size === 0) return;
  const remote = new Set(await listRemoteImageFilenames());
  for (const filename of referenced) {
    if (remote.has(filename)) continue;
    const localPath = `${IMAGE_DIR}${filename}`;
    const info = await FileSystem.getInfoAsync(localPath);
    if (!info.exists) continue; // ローカルに実体が無い参照はスキップ（通常起きない）
    await withTimeout(uploadImageFile(localPath, filename), IMAGE_TRANSFER_TIMEOUT_MS);
  }
}

/**
 * 【アップロード方向・meta コミット後】最新 DB（今アップロードした版）が参照しない
 * リモート Images/ の画像を削除する。whole-file LWW では meta が指す最新 DB が唯一の正なので、
 * それが参照しない画像は将来どの端末でも不要になる前提。容量を最新状態に追従させる。
 * 必ず meta 書き込み成功後に呼ぶ（途中失敗時に現行リモート DB が参照中の画像を消さないため）。
 * best-effort：1 枚の削除失敗で同期本体は止めない（次回アップロード後に再試行される）。
 */
async function pruneRemoteImages(db: SQLiteDatabase): Promise<void> {
  const referenced = await getReferencedImageFilenames(db);
  let remote: string[];
  try {
    remote = await listRemoteImageFilenames();
  } catch {
    return;
  }
  for (const filename of remote) {
    if (referenced.has(filename)) continue;
    try {
      await withTimeout(deleteRemoteImageFile(filename), IMAGE_TRANSFER_TIMEOUT_MS);
    } catch {
      // 1 枚の削除失敗で他を止めない（best-effort）
    }
  }
}

/**
 * 【ダウンロード方向】入れ替え後の DB が参照する画像のうちローカルに無いものを取得する。
 * 画像取得の失敗は best-effort（壊れた画像表示になるだけで DB は安全、次回同期で回復する）。
 */
async function downloadReferencedImages(db: SQLiteDatabase): Promise<void> {
  const referenced = await getReferencedImageFilenames(db);
  if (referenced.size === 0) return;
  await ensureImageDir();
  const localFiles = new Set(await FileSystem.readDirectoryAsync(IMAGE_DIR));
  const remote = new Set(await listRemoteImageFilenames());
  for (const filename of referenced) {
    if (localFiles.has(filename)) continue;
    if (!remote.has(filename)) continue; // リモートにも無ければ取得しようがない
    try {
      await withTimeout(downloadImageFile(filename, IMAGE_DIR), IMAGE_TRANSFER_TIMEOUT_MS);
    } catch {
      // 1 枚の失敗で他の画像取得を止めない（best-effort）
    }
  }
}

const LOCAL_BACKUP_DIR = `${FileSystem.documentDirectory}SQLite/sync-backups`;

export interface LocalBackup extends ParsedBackupName {
  /** ファイル名（lib/sync/localBackups.ts） */
  name: string;
  /** file:// 付きのフルパス */
  path: string;
}

function toLocalBackup(name: string): LocalBackup | null {
  const parsed = parseBackupName(name);
  return parsed && { name, path: `${LOCAL_BACKUP_DIR}/${name}`, ...parsed };
}

/**
 * 【データ安全の安全網】ローカルデータを置き換える直前（ダウンロード・「すべて置き換え」）に、
 * 現在のローカル DB を端末ローカルへバックアップする。
 *
 * データが実際に失われるのは「ローカルを置き換える瞬間」なので、その直前に退避しておけば、
 * 後勝ち(LWW)で負けた側の内容も後から復元できる。
 * - 保存先は端末ローカル（iCloud 容量・通信量を消費しない）。
 * - VACUUM INTO で圧縮した DB ファイルのみ（画像は含まない）。通常は数百KB〜数MB。
 * - 残す件数・期限は lib/sync/localBackups.ts。⚠️ **古いものを消すのは置き換えが終わってから**（`cleanupLocalBackups`）
 *   ＝先に消すと、一番古い時点へ戻すときにその時点が押し出されて読めない・置き換えに失敗したときに前の分だけ失う。
 * - best-effort：バックアップに失敗しても呼び出し元を止めない。
 *
 * @param kind 置き換わるきっかけ。`overwritten`＝この端末の作業が上書きされる分（別枠）。⚠️ 後から付け替えず
 *   最初から別枠の名前で作る＝入れ替えの後・案内の前にアプリが終了しても「上書きされたデータがあります」を出せる。
 * @returns 作ったバックアップ（失敗したら null）
 */
async function createLocalBackup(db: SQLiteDatabase, kind: BackupKind): Promise<LocalBackup | null> {
  try {
    const info = await FileSystem.getInfoAsync(LOCAL_BACKUP_DIR);
    if (!info.exists) {
      await FileSystem.makeDirectoryAsync(LOCAL_BACKUP_DIR, {
        intermediates: true,
      });
    }
    const backup = toLocalBackup(buildBackupName(Date.now(), kind));
    if (!backup) return null;
    const targetPlain = backup.path.replace(/^file:\/\//, "").replace(/'/g, "''");
    await db.execAsync(`VACUUM INTO '${targetPlain}';`);
    return backup;
  } catch {
    // 安全網のバックアップ失敗で同期そのものを止めない
    return null;
  }
}

/** 作ったバックアップを取り消す（置き換えに失敗した＝何も失っていない。残すと「上書きされた」と出てしまう）。 */
async function discardLocalBackup(backup: LocalBackup | null): Promise<void> {
  if (backup) await FileSystem.deleteAsync(backup.path, { idempotent: true }).catch(() => {});
}

/**
 * 残す件数・期限を超えたバックアップを消す。起動時と、置き換えが終わった後に呼ぶ。
 * ⚠️ 画像の掃除（`cleanupOrphanImages`）より前に呼ぶ＝消えたバックアップだけが参照する画像も拾う。
 */
export async function cleanupLocalBackups(keepPath?: string): Promise<void> {
  try {
    const info = await FileSystem.getInfoAsync(LOCAL_BACKUP_DIR);
    if (!info.exists) return;
    const names = await FileSystem.readDirectoryAsync(LOCAL_BACKUP_DIR);
    const keep = keepPath?.slice(keepPath.lastIndexOf("/") + 1);
    for (const name of backupsToDelete(names, Date.now(), keep)) {
      await FileSystem.deleteAsync(`${LOCAL_BACKUP_DIR}/${name}`, { idempotent: true });
    }
  } catch {
    // 掃除の失敗で呼び出し元を止めない（次の機会に消える）
  }
}

/**
 * 端末ローカルの自動バックアップを新しい順に列挙する（別枠も含む）。
 * ⚠️ 画像の掃除が「バックアップの参照画像を残す」判定に使う＝別枠を除くと、戻したカードの画像が切れる。
 */
export async function listLocalBackups(): Promise<LocalBackup[]> {
  const info = await FileSystem.getInfoAsync(LOCAL_BACKUP_DIR);
  if (!info.exists) return [];
  const files = await FileSystem.readDirectoryAsync(LOCAL_BACKUP_DIR);
  return files
    .map(toLocalBackup)
    .filter((b): b is LocalBackup => b !== null)
    .sort((a, b) => b.timestamp - a.timestamp);
}

/**
 * 別枠のバックアップをふつうの分に変える（「上書きされたデータがあります」が消える＝決定 A：戻せる差分が無い・
 * 「すべて置き換え」で戻した・「戻さない」を押した）。⚠️ 消さない＝ふつうの分（`done`＝復元画面では「対応済み」）
 * として最新3件に入る間は残る。
 * @returns 変えた後のバックアップ（失敗したら元のまま）
 */
export async function releaseConflictBackup(backup: LocalBackup): Promise<LocalBackup> {
  const released = backup.kind === "overwritten" ? toLocalBackup(buildBackupName(backup.timestamp, "done")) : null;
  if (!released) return backup;
  try {
    await FileSystem.moveAsync({ from: backup.path, to: released.path });
    return released;
  } catch {
    return backup;
  }
}

/**
 * 自動バックアップからローカルデータを復元する（ダウンロード時と同じ ATTACH 入れ替え）。
 * 復元は DELETE+INSERT でトリガーが localVersion を進め localChangedAt=now になるため、
 * 次回の同期では LWW でこの復元データが「最新のローカル変更」として扱われ、自然にアップロードされる。
 * （呼び出し側で続けて syncNow(auto) すれば即座にリモートへ反映できる）
 *
 * 068 ③：置き換えの直前に今のデータもバックアップする（間違えたときに戻せるように）。
 * @returns そのバックアップを作れたか
 */
export async function restoreFromLocalBackup(
  db: SQLiteDatabase,
  backupPath: string,
): Promise<boolean> {
  const before = await createLocalBackup(db, "replace");
  try {
    await replaceLocalDataFromDownloadedDb(db, backupPath);
  } catch (e) {
    await discardLocalBackup(before);
    throw e;
  }
  await cleanupLocalBackups(backupPath);
  // 066：すべて置き換えは上げていない設定の印も消す＝上げた版の控えも要らない
  useSyncStore.getState().setUploadedPending([]);
  // 067：ゴミ箱もバックアップの時点に戻る。期限は「今」で判定する＝期限切れはここで消す
  // （次の起動まで件数に数えられないように）。作業には数えない。
  await purgeExpiredTrash(db).catch(() => 0);
  await refreshGlobalCaches(db);
  return before !== null;
}

async function createDbSnapshot(db: SQLiteDatabase): Promise<void> {
  // 既存スナップショットがあると VACUUM INTO はエラーになるので必ず削除
  await FileSystem.deleteAsync(ICloudPaths.LOCAL_SNAPSHOT_PATH, {
    idempotent: true,
  });
  await FileSystem.deleteAsync(`${ICloudPaths.LOCAL_SNAPSHOT_PATH}-wal`, {
    idempotent: true,
  });
  await FileSystem.deleteAsync(`${ICloudPaths.LOCAL_SNAPSHOT_PATH}-shm`, {
    idempotent: true,
  });
  await FileSystem.deleteAsync(`${ICloudPaths.LOCAL_SNAPSHOT_PATH}-journal`, {
    idempotent: true,
  });

  // VACUUM INTO は SQLite が認識するファイルパス（file:// ではなく素のパス）を要求
  // シングルクォートはエスケープ
  const escaped = ICloudPaths.LOCAL_SNAPSHOT_PATH_PLAIN.replace(/'/g, "''");
  await db.execAsync(`VACUUM INTO '${escaped}';`);
}

/**
 * syncNow の実行結果。フォアグラウンド自動同期が「変更なし(noop)」だったかを呼び出し側が知り、
 * 相手端末アップロード直後の iCloud 反映ラグ（新版がまだ見えない）に備えて追いチェック（settle）を
 * 予約するために使う。
 * - uploaded / downloaded: 実際に転送した
 * - noop: 同期不要だった（リモートに新版が見当たらない＝ただし伝播ラグの可能性あり）
 * - aborted: ダウンロード中にローカル編集があり中止（次回 LWW で解決）
 * - skipped: 多重起動ガード等で実行自体しなかった
 */
export type SyncOutcome =
  | "uploaded"
  | "downloaded"
  | "noop"
  | "aborted"
  | "skipped";

/** フォアグラウンド復帰時の自動同期スロットル（直近同期からこの時間未満ならリモート確認をスキップ）。
 *  高速なアプリ切替で meta DL を連発しない最小限の間引き。手動「今すぐ同期」には影響しない。 */
export const FOREGROUND_SYNC_THROTTLE_MS = 5_000;

/** 前面復帰時、未接続に見えてもオフライン案内を出す前に待って再確認する時間。
 *  WiFi 接続処理（iPad はハンドシェイクに数秒かかる）の途中で前面復帰したときに
 *  「オフラインです」と誤表示するのを防ぐ。本当に未接続ならこの時間後も未接続のまま。 */
const OFFLINE_NOTICE_RECHECK_MS = 3_000;

/** 指定ミリ秒だけ待つ。 */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class ICloudUnavailableError extends Error {
  constructor() {
    super("iCloud unavailable");
    this.name = "ICloudUnavailableError";
  }
}

/** 端末がオフライン（インターネット未接続）で同期できないことを表す。 */
export class OfflineError extends Error {
  constructor() {
    super("Offline");
    this.name = "OfflineError";
  }
}

/** iCloud の容量不足で書き込みに失敗したことを表す。ネイティブ層のエラー文言から推定する。 */
export class StorageFullError extends Error {
  constructor() {
    super("iCloud storage full");
    this.name = "StorageFullError";
  }
}

/** ネイティブ層の転送エラー文言から「iCloud 容量不足」を推定する（ライブラリは専用の型を投げないため）。 */
function isStorageFullMessage(message: string): boolean {
  return /quota|out of space|no space|insufficient|disk full|storage.*full|full.*storage|640/i.test(
    message,
  );
}

/** 投げられたエラーを UI 翻訳用のエラーコードに正規化する。 */
export function toSyncErrorCode(e: unknown): SyncErrorCode {
  if (e instanceof ICloudUnavailableError) return "unavailable";
  if (e instanceof OfflineError) return "offline";
  if (e instanceof SchemaVersionMismatchError) return "schemaMismatch";
  if (e instanceof NoRemoteBackupError) return "noRemoteBackup";
  if (e instanceof StorageFullError) return "storageFull";
  if (e instanceof SyncTimeoutError) return "timeout";
  if (e instanceof Error && isStorageFullMessage(e.message)) return "storageFull";
  return "unknown";
}

/**
 * ローカルのユーザーデータ変更状況を取得（sync_state テーブル）。
 * version はユーザーデータの INSERT/UPDATE/DELETE で進むカウンタ（トリガー管理）。
 * ファイル mtime と違い起動やチェックポイントでは進まないため、変更検知の唯一の正となる。
 */
async function getLocalChangeInfo(
  db: SQLiteDatabase,
): Promise<LocalChangeInfo> {
  const row = await db.getFirstAsync<{
    localVersion: number;
    localChangedAt: number;
    dataVersion: number;
    dataChangedAt: number;
  }>("SELECT localVersion, localChangedAt, dataVersion, dataChangedAt FROM sync_state WHERE id = 1");
  return {
    version: row?.localVersion ?? 0,
    changedAt: row?.localChangedAt ?? 0,
    dataVersion: row?.dataVersion ?? 0,
    dataChangedAt: row?.dataChangedAt ?? 0,
  };
}

/**
 * ローカルにユーザーデータ（デッキ or カード）が1件でもあるか。
 * 再インストール直後など「ローカルが空」の端末が、iCloud の反映ラグでリモートも空に見えたときに
 * 空データをアップロードしてリモート（＝他端末の正しいデータ）を破壊するのを防ぐためのガードに使う。
 */
async function hasLocalUserData(db: SQLiteDatabase): Promise<boolean> {
  const row = await db.getFirstAsync<{ n: number }>(
    "SELECT (SELECT COUNT(*) FROM decks) + (SELECT COUNT(*) FROM cards) AS n",
  );
  return (row?.n ?? 0) > 0;
}

export class SyncTimeoutError extends Error {
  constructor() {
    super("Sync timed out");
    this.name = "SyncTimeoutError";
  }
}

/** iCloud の転送が無応答のまま固まる（ライブラリにタイムアウトが無い）のを防ぐ。 */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new SyncTimeoutError()), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/** アップロード/ダウンロードのタイムアウト（iCloud 転送が固まったら中断してオーバーレイを解放） */
const TRANSFER_TIMEOUT_MS = 90_000;
/** 自動同期(silent)時の転送タイムアウト。手動より短くして、iCloud の反映待ち（端末間伝播ラグ）で
 *  実体がまだ降りてこないときに早めに諦め、次回トリガーで再試行できるようにする。
 *  silent 転送は UI をブロックしないので、この間ユーザー操作は止まらない。 */
const SILENT_TRANSFER_TIMEOUT_MS = 30_000;
/** リモート状態取得のタイムアウト（meta の iCloud 実体化待ちで固まるのを防ぐ） */
const REMOTE_STATUS_TIMEOUT_MS = 30_000;

/**
 * 同期処理本体。同時実行は禁止（status が 'syncing' の間は重複呼び出しを無視）。
 *
 * @param db SQLite ハンドル（WAL チェックポイントに必要）
 * @param action 'upload' | 'download' | 'auto' | 'background-upload'
 *   - 'auto'：ローカル変更（sync_state.localVersion）と remote meta.updatedAt を比較し、新しい方を採用
 *   - 'upload'：強制アップロード
 *   - 'download'：強制ダウンロード（remote が無ければ NoRemoteBackupError）
 *   - 'background-upload'：ローカル変更があればアップロードのみ（ダウンロードしない）
 * @param opts.silent true のとき自動トリガー用の控えめ動作にする：転送中はオーバーレイで
 *   全操作をブロックしない（iCloud の反映待ちで転送が長引いても UI を止めない）。ダウンロードは
 *   実際にローカルを書き換える一瞬だけブロックする。タイムアウトはエラー表示せず次回再試行する。
 */
export async function syncNow(
  db: SQLiteDatabase,
  action: SyncAction = "auto",
  opts?: { silent?: boolean },
): Promise<SyncOutcome> {
  const sync = useSyncStore.getState();

  if (sync.status === "syncing") return "skipped";
  if (!sync.hydrated) return "skipped";

  sync.clearError();
  // ユーザー操作の同期は決定フェーズから全操作ブロック。自動トリガーは転送中のみブロック。
  sync.setBlocking(!opts?.silent);
  // 方向確定前のネットワーク処理（getRemoteStatus 等）の間に
  // 二重タップで syncNow が並列起動するのを防ぐため、await する前に即ロックする。
  sync.setStatus("syncing");

  if (!(await isICloudAvailable())) {
    sync.setError("unavailable");
    throw new ICloudUnavailableError();
  }

  // オフラインなら同期に突入しない。iCloud アカウントが有効でもネットワークが無いと、
  // リモート一覧（.icloud プレースホルダ名）は取れるのに実体ダウンロードが数十秒ハングして
  // タイムアウトするだけ＝無駄にオーバーレイで全操作をブロックしてしまう。ここで早期に弾く。
  // 自動トリガー（silent）は呼び出し前に既に弾いているので、ここに来るのは主に手動同期。
  if (!(await isOnline())) {
    sync.setError("offline");
    throw new OfflineError();
  }

  try {
    // WAL を可能な範囲でメイン DB に統合（best-effort）。
    // VACUUM INTO は未統合の WAL も含めた現時点の内容を写すため、これは必須ではない。
    // TRUNCATE は WAL の排他アクセスを要求し、別接続や読み取りカーソルが残っていると
    // SQLITE_LOCKED（"database table is locked"）になる。PASSIVE は競合してもエラーにならず、
    // 念のため失敗も握りつぶして同期を継続する。
    try {
      await db.execAsync("PRAGMA wal_checkpoint(PASSIVE);");
    } catch {
      // checkpoint の失敗は無視（VACUUM INTO の結果が正となる）
    }

    // 前回までに残ったダウンロードの一時コピーを掃除（修正前のバージョンが溜めた分・
    // タイムアウト後に裏で書き上がった分）。best-effort＝失敗しても同期は続ける。
    try {
      await clearLocalDownloads();
    } catch {
      // 掃除の失敗で同期本体は止めない
    }

    // 強制アップロードはリモート状態を参照しないので getRemoteStatus を呼ばない
    // （内部の meta ダウンロードが iCloud 実体化待ちで固まり得るため、ハングの起点を回避）。
    // それ以外はタイムアウト付きでリモート状態を取得する。
    const remote =
      action === "upload"
        ? { exists: false, meta: null, dbFilename: null }
        : await withTimeout(getRemoteStatus({ query: true }), REMOTE_STATUS_TIMEOUT_MS);
    const localInfo = await getLocalChangeInfo(db);
    const direction = decideDirection(
      action,
      remote,
      localInfo,
      sync.lastSyncedAt,
      sync.lastSyncedVersion,
      sync.lastRemoteUpdatedAt,
      sync.lastRemoteId,
      sync.lastSyncedDataVersion,
    );
    // 前回ダウンロード（リモートを受け入れた時点）以降に、この端末で編集・学習して
    // localVersion が進んでいるか。これが true のまま再びダウンロードが走ると、自端末の作業が
    // 別端末の版で上書きされる＝競合。アップロードでも進む lastSyncedVersion ではなく、
    // ダウンロードでのみ進む lastDownloadedVersion を基準にするのが要点
    // （「アップロード後に別端末版で上書きされた」ケースを取りこぼさないため）。
    // 066：設定だけの変更は作業に数えない（ダウンロードで書き戻すので失われない）＝localWorkSince
    const localWork = localWorkSince(localInfo, sync);
    const localChangedSinceDownload = localWork.sinceDownload;

    if (direction === null) {
      // 同期する必要なし（リモートの最新版に追いついており、ローカルにも変更が無い）。
      // 有効なリモート版（meta あり）を観測できたときだけ watermark と表示時刻を更新する。
      // 過渡的にリモートが空／不完全に見えた場合（remote.meta なし）や background-upload では
      // 据え置き、次回の同期で正しいリモート版を観測して取得できるようにする。
      if (action !== "background-upload" && remote.meta) {
        sync.setLastRemoteUpdatedAt(remote.meta.updatedAt);
        sync.setLastRemoteId(remoteMetaId(remote.meta));
        sync.setLastSyncedAt(Date.now());
        sync.setLastSyncedVersion(localInfo.version);
        sync.setLastSyncedDataVersion(localInfo.dataVersion);
        // ダウンロード基準が未設定の端末でも次回以降の競合検知が働くよう、
        // リモートに追いついている（no-op）この時点を基準として初期化する。
        if (sync.lastDownloadedVersion == null) {
          sync.setLastDownloadedVersion(localInfo.version);
        }
        // 066：dataVersion の控えも同じ（066 へ更新した直後の端末はここか次の転送で控えができる）
        if (sync.lastDownloadedDataVersion == null) {
          sync.setLastDownloadedDataVersion(localInfo.dataVersion);
        }
      }
      sync.setStatus("idle");
      return "noop";
    }

    // 【空データ上書き防止ガード】
    // 自動／バックグラウンドのアップロードでは、ローカルが空（デッキもカードも無い）のときは上げない。
    // 再インストール直後の端末はローカルが空＝neverSynced で、iCloud の反映ラグでリモートも空に
    // 見えると decideDirection が "upload" を返す。そのまま空をアップすると掃除で他端末の正しい
    // データまで消してしまう（実際に発生）。空アップロードは「壊す」ことはあっても「役立つ」ことが
    // 無いので、自動経路では一切行わない（リモートが降りてくるのを待つ／次回再試行する）。
    // 明示的な強制アップロード（action==='upload'）はユーザー意思なので対象外。
    if (
      direction === "upload" &&
      action !== "upload" &&
      !(await hasLocalUserData(db))
    ) {
      sync.setStatus("idle");
      return "skipped";
    }

    // 手動同期は転送中も全画面ブロック（blocking=true で既にオーバーレイ表示中）。方向もここで
    // セットしてオーバーレイのテキストを「アップロード中／ダウンロード中」にする。
    // 自動同期(silent)は転送中はブロックしない（direction を立てない＝オーバーレイを出さない）。
    // ダウンロードは実際にローカルを書き換える直前にだけ direction を立てて短時間だけブロックする。
    // これにより、iCloud の反映待ちで転送が長引いても UI は止まらない。
    if (!opts?.silent) sync.setStatus("syncing", direction);

    const transferTimeout = opts?.silent
      ? SILENT_TRANSFER_TIMEOUT_MS
      : TRANSFER_TIMEOUT_MS;

    let syncedVersion: number;
    // 066：syncedVersion と同じ時点の dataVersion（設定以外の変更の番号）
    let syncedDataVersion: number;
    let remoteUpdatedAt: number;
    let remoteId: string;
    let outcome: SyncOutcome;
    if (direction === "upload") {
      // VACUUM INTO でトランザクション的に一貫した完全コピーを別ファイルに作成。
      // 直接 codeflash.db を上げると WAL の未統合分が抜け落ちる可能性がある。
      // 066：スナップショットの直前に「上げていない設定」の印の番号を控える＝この番号までの変更は
      // スナップショットに入っている。3b：印はすぐには消さず、相手がこの版をもとにした版を上げてきたら消す
      // （uploadedPending・confirmedUploadedPending）
      const pendingSeq = await maxPendingSeq(db);
      await createDbSnapshot(db);
      // 参照画像を先に追加アップロード（meta より前）。失敗すれば throw して meta を書かない。
      await uploadReferencedImages(db);
      // 版の時刻には「アップロードした時刻」ではなく「データを最後に変更した時刻」
      // (sync_state.localChangedAt) を基準に使う。こうすると LWW のタイブレーク
      // （decideDirection の local.changedAt vs remote.meta.updatedAt）が
      // 「学習した時刻どうしの比較」になり、オフライン同時編集→再接続時に
      // 「最後に学習した端末が勝つ」（どちらが先に接続したかに依存しない）直感的な後勝ちになる。
      //
      // ただし端末時計の誤設定に備えて、版の時刻を次式で正規化する：
      //   updatedAt = max( min(changedAt, now), min(base, now) + 1 )
      // - 未来クロック: min(changedAt, now) で現在時刻にクランプ。時計を正しく戻した後に
      //   アップロードすれば、過去の書き込みに残った未来値が現在時刻へ矯正されて伝播する。
      // - 過去クロック: max(..., base+1) で「直前に取り込んだリモート版より必ず1つ新しい」値に
      //   底上げする。これで過去日付で学習しても自分の更新が LWW で勝ち、巻き戻らない。
      //   (base = lastRemoteUpdatedAt = この端末が最後に追いついたリモート版の時刻)
      // - base 自体が未来に汚染されている場合（過去の未来クロックで上げた版に追いついた等）に
      //   そのまま base+1 すると未来版を再生産してしまうため、base も now でクランプする。
      //   これにより、時計を正した後の（強制）アップロードは必ず now 以下の正常な時刻になる。
      // changedAt=0（変更が無いまま強制アップロード）のときは now を基準にする。
      // 066 3b：基準の時刻は「設定以外の作業の時刻」（dataChangedAt）＝相手が自分の作業の時刻と比べる LWW が
      // 作業どうしの比較になる（設定だけ変えて上げた版が、相手のまだ上げていないカード編集に時刻で勝たない）。
      // 計算は uploadVersionTime（lib/sync/direction.ts）。
      const effectiveUpdatedAt = uploadVersionTime(
        localInfo,
        sync.lastRemoteUpdatedAt ?? 0,
        Date.now(),
        sync.lastSyncedDataVersion,
      );
      const meta: RemoteDbMeta = {
        updatedAt: effectiveUpdatedAt,
        deviceId: sync.deviceId,
        schemaVersion: SYNC_SCHEMA_VERSION,
        // どの版をもとに作ったかの印（取り込む側が、自分の作業が含まれているかを判定する）
        ...(sync.lastRemoteUpdatedAt != null ? { baseUpdatedAt: sync.lastRemoteUpdatedAt } : {}),
      };
      // 強制アップロード（action==='upload'）は「ローカルを唯一の正とする」宣言なので、
      // 自分以外の全リモート版を一掃する（未来日付で勝ち続ける版があっても確実に解消できる）。
      await withTimeout(
        uploadDb(meta, { wipeOthers: action === "upload" }),
        transferTimeout,
      );
      // meta コミット後、最新 DB が参照しなくなったリモート画像を掃除（best-effort）。
      try {
        await pruneRemoteImages(db);
      } catch {
        // 掃除の失敗で同期全体を失敗させない
      }
      // 066 3b：上げた版と印の番号を控える（印はまだ消さない＝相手が自分の版を見ないまま上書きしたら書き戻す）
      if (pendingSeq > 0) {
        sync.setUploadedPending([...useSyncStore.getState().uploadedPending, { updatedAt: meta.updatedAt, seq: pendingSeq }]);
      }
      // スナップショット時点の version を同期済みとして記録
      syncedVersion = localInfo.version;
      syncedDataVersion = localInfo.dataVersion;
      // 自分が書き込んだリモート版を「追いついている版」として記録（時刻＋識別子）
      remoteUpdatedAt = meta.updatedAt;
      remoteId = remoteMetaId(meta);
      outcome = "uploaded";
      // 一度もダウンロード基準が無い端末（アップロードのみ運用）でも競合検知が働くよう、
      // 初回だけ現在の同期版を基準として初期化する（以後はダウンロード時のみ更新）。
      if (sync.lastDownloadedVersion == null) {
        sync.setLastDownloadedVersion(syncedVersion);
      }
      if (sync.lastDownloadedDataVersion == null) {
        sync.setLastDownloadedDataVersion(syncedDataVersion);
      }
    } else {
      // getRemoteStatus が選んだ最新版ファイル名を取得（exists=true なら必ず付随する）。
      const dbFilename = remote.dbFilename;
      if (!dbFilename) throw new NoRemoteBackupError();
      const downloadedPath = await withTimeout(
        downloadDb(dbFilename),
        transferTimeout,
      );
      // 入れ替えの直後（設定を書き戻す前）の番号＝同期済みとして記録する値
      let replaced: { version: number; dataVersion: number } | null = null;
      // 自動同期で、この端末の作業が別端末の版で失われるときだけ、バックアップを別枠で残し（068 ①）、入れ替えた後に
      // 置き換わったことと「データ復元」で戻せることを案内する（判定は overwritesLocalWork）。交互に使っているだけ
      // なら、相手の版に自分の作業が含まれているので出さない。手動の強制ダウンロード（action==='download'）は
      // ユーザー自身の意思なので出さない。
      //
      // 取り込む版が「自端末（同じ deviceId）」製の場合は、自分のデータが iCloud を経由して
      // 戻ってきただけ（中断したアップロードの再取得・ピンポン等）で、別端末に奪われた上書きでは
      // ないので案内しない。これがないと、編集→アップロードのみを続けた端末（lastDownloadedVersion が
      // 据え置き）が自分のデータをダウンロードした瞬間に誤って競合モーダルを出してしまう。
      const losesLocalWork =
        action === "auto" &&
        remote.meta != null &&
        remote.meta.deviceId !== sync.deviceId &&
        overwritesLocalWork({
          localChangedSinceDownload,
          localChangedSinceSync: localWork.sinceSync,
          remoteBaseUpdatedAt: remote.meta.baseUpdatedAt,
          lastRemoteUpdatedAt: sync.lastRemoteUpdatedAt,
        });
      let backup: LocalBackup | null = null;
      // 一時コピーは入れ替えの材料に読むだけ＝成功・失敗・中断のどれでも最後に消す
      // （入れ替えはトランザクションで巻き戻るので、失敗してもコピーは要らない）。
      try {
        // 自動同期では転送中にブロックしなかったため、ダウンロード中にユーザーがローカルを
        // 編集した可能性がある。その場合は上書きせず中断し、編集を守る
        // （次回同期で localChanged=true となり LWW で解決される）。
        if (opts?.silent) {
          const after = await getLocalChangeInfo(db);
          if (after.version !== localInfo.version) {
            sync.setStatus("idle");
            return "aborted";
          }
          // ここからローカルを書き換える＝この瞬間だけ短時間ブロックする。
          sync.setStatus("syncing", "download");
        }
        // 066 3b：取り込む版がこの端末の上げた版をもとにしていれば、上げた設定は相手に届いている＝
        // その版までの印を消す（書き戻すと相手の新しい変更を戻してしまう）。強制ダウンロードは印を全部消す
        // （入れ替えで消える）ので控えも空にする
        if (action === "download") {
          sync.setUploadedPending([]);
        } else if (remote.meta) {
          const confirmed = confirmedUploadedPending(useSyncStore.getState().uploadedPending, remote.meta, sync.deviceId);
          if (confirmed) {
            await clearPendingUpTo(db, confirmed.seq);
            sync.setUploadedPending(confirmed.rest);
          }
        }
        // 上書きでローカルの内容が失われる直前に、現在のローカルを端末へ退避（安全網）
        backup = await createLocalBackup(db, losesLocalWork ? "overwritten" : action === "download" ? "force" : "auto");
        // 接続を開いたまま ATTACH でデータを入れ替える（ツリー再マウントを伴わずクラッシュしない）
        // 066：まだ上げていないこの端末の設定は、相手の値で上書きせずに書き戻す（keepPendingSettings）。
        // ⚠️ 強制ダウンロード（action==='download'）は「ローカルのデータは置き換えられます」と確認した上での
        // 操作なので書き戻さない（自動バックアップからの「すべて置き換え」と同じ＝印も消える）
        try {
          replaced = await replaceLocalDataFromDownloadedDb(db, downloadedPath, { keepPendingSettings: action !== "download" });
        } catch (e) {
          await discardLocalBackup(backup);
          throw e;
        }
        await cleanupLocalBackups();
      } finally {
        // DETACH 済み（replaceLocalDataFromDownloadedDb の finally）なので消してよい
        await deleteDownloadedDb(dbFilename).catch(() => {});
      }
      await refreshGlobalCaches(db);
      // ローカルデータが入れ替わったことを画面に通知（集計をローカル state に持つ学習タブ等が、
      // フォーカス中でもこれを購読して再読込し、ダウンロード完了直後に内容を反映する）。
      sync.bumpDataRevision();
      // 新しい DB が参照する画像を取得し、参照されなくなったローカル画像を掃除する。
      // どちらも best-effort（DB は入れ替え済み＝データは安全。画像不足は次回同期で回復）。
      // 067：入れ替えたゴミ箱の期限切れを消す（作業に数えない）。画像の掃除より前＝消えた行の画像も拾う
      await purgeExpiredTrash(db).catch(() => 0);
      try {
        await downloadReferencedImages(db);
        // 保持中の自動バックアップが参照する画像は温存する（029 案B：マージ復元の素材を残す）。
        await cleanupOrphanImages(db, (await listLocalBackups()).map((b) => b.path));
      } catch {
        // 画像処理の失敗で同期全体をエラーにしない
      }
      // 入れ替えでトリガーが version を進めるので、入れ替え後の値を同期済みとして記録。
      // 066：設定を書き戻したぶんは含めない（含めると、書き戻した設定が次の同期で上がらない）
      const afterReplace = replaced ?? (await getLocalChangeInfo(db));
      syncedVersion = afterReplace.version;
      syncedDataVersion = afterReplace.dataVersion;
      // 取り込んだリモート版を「追いついている版」として記録（強制DLで meta 欠落時のみ now/合成IDで代替）
      remoteUpdatedAt = remote.meta?.updatedAt ?? Date.now();
      remoteId = remote.meta
        ? remoteMetaId(remote.meta)
        : `unknown:${remoteUpdatedAt}`;
      outcome = "downloaded";
      if (losesLocalWork) useSyncStore.getState().showConflictModal(backup?.timestamp ?? null);
      // リモートを受け入れた基準点を更新（次回の競合判定の起点）。アップロードでは進めない。
      sync.setLastDownloadedVersion(syncedVersion);
      sync.setLastDownloadedDataVersion(syncedDataVersion);
    }

    sync.setLastRemoteUpdatedAt(remoteUpdatedAt);
    sync.setLastRemoteId(remoteId);
    sync.setLastSyncedAt(Date.now());
    // 実際にデータを転送したときだけ「最終同期」を更新する（no-op 照合では更新しない）。
    sync.setLastDataSyncedAt(Date.now());
    sync.setLastSyncedVersion(syncedVersion);
    sync.setLastSyncedDataVersion(syncedDataVersion);
    sync.setStatus("idle");
    return outcome;
  } catch (e) {
    const code = toSyncErrorCode(e);
    // 自動同期(silent)のタイムアウトは、オンライン確認済みなのに転送が固まる＝iCloud の
    // 反映待ち（端末間の伝播ラグ）であることが多く、通信障害ではない。「通信環境を確認して」
    // という誤解を招くエラー表示にせず、idle に戻して次回トリガーで静かに再試行する
    // （バナーも設定画面の赤字も出さない。errorCode は冒頭の clearError で空のまま）。
    if (opts?.silent && code === "timeout") {
      sync.setStatus("idle");
    } else {
      sync.setError(code);
    }
    throw e;
  }
}

/**
 * 手動同期（ユーザー操作）で「少し待てば直る一過性エラー」が起きたときに自動で数回だけ再試行する。
 * 前面復帰／同期トグル直後は iCloud デーモンが未準備で転送が即失敗（unknown）したり、
 * 反映待ちでタイムアウト（timeout）することがある。手動操作はこれまで1回失敗で諦めていたため、
 * 「同期オン直後に強制アップロードを押すと失敗」する症状が出ていた。短い間隔で待って再試行する。
 * 確定的エラー（容量不足・スキーマ不一致・iCloud 無効・オフライン）は即座に投げて再試行しない。
 */
const MANUAL_RETRY_CODES = new Set<SyncErrorCode>(["unknown", "timeout"]);
const MANUAL_RETRY_DELAYS_MS = [1_200, 3_000];

export async function syncNowManual(
  db: SQLiteDatabase,
  action: SyncAction = "auto",
): Promise<SyncOutcome> {
  const maxAttempts = MANUAL_RETRY_DELAYS_MS.length + 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await syncNow(db, action);
    } catch (e) {
      const code = toSyncErrorCode(e);
      const isLastAttempt = attempt === maxAttempts - 1;
      if (isLastAttempt || !MANUAL_RETRY_CODES.has(code)) throw e;
      await delay(MANUAL_RETRY_DELAYS_MS[attempt]);
    }
  }
  // ループは必ず return か throw で抜けるが、型を満たすためのフォールバック。
  throw new SyncTimeoutError();
}

/**
 * リモートのバックアップを完全に削除し、この端末を「未同期」状態に戻す。
 * 時計の誤設定などでリモートが壊れた版に固着した場合の最終手段。
 * 削除後に同期が有効なら syncNow('upload') で現在のローカルを唯一の正として再 publish する
 * （リモートが空＝未同期状態のため、強制アップロードで確実に作り直せる）。
 */
export async function resetRemote(db: SQLiteDatabase): Promise<void> {
  if (!(await isICloudAvailable())) throw new ICloudUnavailableError();
  if (!(await isOnline())) throw new OfflineError();
  await deleteRemoteDb();
  // 進捗ウォーターマークを消去（次回同期でローカルを再 publish させる）。
  useSyncStore.getState().resetSyncState();
  // 同期が有効なら、今のローカルでリモートを作り直す。
  if (useSyncStore.getState().enabled) {
    await syncNowManual(db, "upload");
  }
}

/**
 * silent 自動同期がタイムアウト（iCloud の反映待ちで実体がまだ降りてこない）したときの
 * 自動再試行スケジュール。端末間の伝播は数十秒〜数分かかるため、間隔を空けて数回だけ再試行する。
 * これが無いと、再接続直後の1回が反映前に当たって失敗したきり、次の前面復帰／接続切替まで
 * 同期されない（手動「今すぐ同期」を押すまで反映されない）。
 */
const SYNC_RETRY_DELAYS_MS = [15_000, 30_000, 60_000];
let syncRetryTimer: ReturnType<typeof setTimeout> | null = null;
let syncRetryAttempt = 0;

/**
 * 自動同期で「すぐにエラー表示せず、まず再試行に回す」エラーコード。
 * - timeout: iCloud の端末間反映待ち（実体がまだ降りてこない）。
 * - unknown: 前面復帰直後にネットワーク／iCloud デーモンが未準備で、ダウンロード等が
 *   即座にネイティブエラーで失敗する一過性のもの（コントロールセンターを開閉して
 *   ネットワークを起こすと次の同期が成功する、という症状の正体）。
 * いずれも少し待って再試行すれば自然に解消することが多いため、最初の失敗ではバナーを出さない。
 * 容量不足・スキーマ不一致・iCloud 無効など解消の見込みが無い確定的エラーはここに含めない
 * （それらは即バナーで知らせる）。
 */
const RETRYABLE_AUTO_CODES = new Set<SyncErrorCode>(["timeout", "unknown"]);

/** 自動再試行の予約を解除（同期成功時・no-op 時に呼ぶ）。 */
function clearSyncRetry(): void {
  syncRetryAttempt = 0;
  if (syncRetryTimer) {
    clearTimeout(syncRetryTimer);
    syncRetryTimer = null;
  }
}

/**
 * 反映待ち／一過性エラー後の自動再試行を予約する。
 * 再試行を尽くしても解消しなかった場合のみ、最後のエラーをバナーで知らせる
 * （ただし timeout＝iCloud 反映待ちは障害ではないので、尽きても出さず次トリガーに委ねる）。
 * これにより「前面復帰直後の一過性失敗」ではバナーを出さず、本当に直らないときだけ通知できる。
 */
function scheduleSyncRetry(db: SQLiteDatabase, lastCode: SyncErrorCode): void {
  if (syncRetryAttempt >= SYNC_RETRY_DELAYS_MS.length) {
    syncRetryAttempt = 0; // 上限到達
    if (lastCode !== "timeout") {
      // 再試行を尽くしても解消しない実エラー → ここで初めて通知する。
      useSyncStore.getState().showNotice("error", lastCode);
    }
    return;
  }
  const ms = SYNC_RETRY_DELAYS_MS[syncRetryAttempt];
  syncRetryAttempt++;
  if (syncRetryTimer) clearTimeout(syncRetryTimer);
  // setTimeout はアプリが背面化すると iOS が JS を停止するため事実上「前面のときだけ」発火する。
  // 背面化中の同期は背面トリガーが担うので、これで問題ない。
  syncRetryTimer = setTimeout(() => {
    syncRetryTimer = null;
    triggerForegroundSync(db, { showOfflineNotice: false });
  }, ms);
}

/**
 * 「変更なし(noop)」で終わった自動同期のあとに、相手端末アップロードの iCloud 反映ラグに備えて
 * 数回だけ再確認する「追いチェック(settle)」のスケジュール。
 *
 * 症状：A が更新→背面化でアップロード直後に B を前面復帰すると、A の新版がまだ B の iCloud に
 * 伝播しておらず getRemoteStatus が見つけられない→ noop（最終同期時刻だけ更新・内容は未更新）。
 * noop はエラーではないので従来は再試行されず、次に手動で背面→前面するまで取り込まれなかった。
 * iCloud のクロスデバイス伝播自体はアプリから短縮できない（Apple 依存）ため、少し間を置いて
 * 数回だけ再確認し、伝播し次第ダウンロードする。setTimeout は前面のときだけ発火するので、
 * ユーザーがアプリを開いている間だけ静かにポーリングする（背面化で自動的に止まる）。
 * 1回目は FOREGROUND_SYNC_THROTTLE_MS(5s) より後にする（noop で lastSyncedAt=now になるため）。
 */
const SYNC_SETTLE_DELAYS_MS = [8_000, 20_000, 45_000];
let syncSettleTimer: ReturnType<typeof setTimeout> | null = null;
let syncSettleAttempt = 0;

/** 追いチェックの予約を解除（実際に同期できたとき＝upload/download 完了時に呼ぶ）。 */
function clearSyncSettle(): void {
  syncSettleAttempt = 0;
  if (syncSettleTimer) {
    clearTimeout(syncSettleTimer);
    syncSettleTimer = null;
  }
}

/** noop 後の追いチェックを予約する（上限到達で打ち切り、以後は通常トリガーに委ねる）。 */
function scheduleSyncSettle(db: SQLiteDatabase): void {
  if (syncSettleAttempt >= SYNC_SETTLE_DELAYS_MS.length) {
    syncSettleAttempt = 0; // 上限到達。次の前面復帰／接続復帰トリガーで再び満額の追いチェックを行う
    return;
  }
  const ms = SYNC_SETTLE_DELAYS_MS[syncSettleAttempt];
  syncSettleAttempt++;
  if (syncSettleTimer) clearTimeout(syncSettleTimer);
  syncSettleTimer = setTimeout(() => {
    syncSettleTimer = null;
    triggerForegroundSync(db, { showOfflineNotice: false });
  }, ms);
}

/** triggerForegroundSync が実行中かどうか。オフライン判定や再確認待ちの間に
 *  AppState 'active' 復帰などで再入すると、各実行が並行して案内バナーを連続表示してしまう
 *  （`syncNow` の status ガードは転送中しか効かず、判定フェーズは無防備だった）。
 *  この間は後続呼び出しを丸ごと弾く。 */
let foregroundSyncRunning = false;

/** 直近にオフライン案内バナーを出した時刻。短時間に何度も出さないための間引き用。 */
let lastOfflineNoticeAt = 0;
/** オフライン案内バナーの最小再表示間隔（この間隔内では再表示しない）。
 *  これは「接続すれば同期される」旨のお知らせなので頻繁に出す必要はない。前面復帰のたびに
 *  出ると煩わしいため、一度出したら当分（6時間）は出さない。アプリ再起動で 0 にリセットされる。 */
const OFFLINE_NOTICE_MIN_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * フォアグラウンド復帰／起動時の自動同期トリガー（同時実行ガード付きの公開エントリ）。
 * - iCloud 同期が無効、未 hydrate、同期中、スロットル期間内なら何もしない。
 * - 'auto' なのでリモートが新しければダウンロード、ローカルが新しければアップロードする。
 * - silent: true なので転送中はオーバーレイを出さない（ダウンロードの入れ替え時だけ一瞬ブロック）。
 * - 自動同期の失敗はユーザー操作ではないので throw せず握りつぶす。設定画面以外でも気付けるよう、
 *   タイムアウト以外のエラーは通知バナーで知らせる。タイムアウト（＝iCloud 反映待ち）は出さず、
 *   代わりに少し後に自動再試行する（伝播が済めば自然に成功する）。
 */
export async function triggerForegroundSync(
  db: SQLiteDatabase,
  opts?: { showOfflineNotice?: boolean },
): Promise<void> {
  // 実行中（再確認待ちや転送を含む）の再入は丸ごと弾く（バナー連続表示・重複同期を防ぐ）。
  if (foregroundSyncRunning) return;
  foregroundSyncRunning = true;
  try {
    await runForegroundSync(db, opts);
  } finally {
    foregroundSyncRunning = false;
  }
}

async function runForegroundSync(
  db: SQLiteDatabase,
  opts?: { showOfflineNotice?: boolean },
): Promise<void> {
  const s = useSyncStore.getState();
  if (!s.hydrated || !s.enabled || s.status === "syncing") return;
  // 実効 Pro（購入 or トライアル中）でなければ自動同期しない（トライアル期限切れ対策・035）。
  // _layout 側のゲートに加え、期限切れ境界のレース（AppState 発火順）もここで塞ぐ。
  if (!useProStore.getState().isPro) return;
  if (
    s.lastSyncedAt != null &&
    Date.now() - s.lastSyncedAt < FOREGROUND_SYNC_THROTTLE_MS
  )
    return;
  // オフライン案内バナーを出すかどうか。起動／前面復帰のときは出す（true）が、
  // 接続復帰リスナー経由のときは出さない（false）。WiFi 接続直後は到達性が未確定で
  // 一瞬 offline と判定されることがあり、ここで出すと「接続したのにオフライン表示」になるため。
  const showOffline = opts?.showOfflineNotice ?? true;
  // オフライン時は自動同期しない（起動毎に「ダウンロード中…」で全操作をブロックしたまま
  // タイムアウトする無駄を防ぐ）。
  let net = await getNetworkSnapshot();
  // インターフェース未接続のまま前面復帰した場合、「本当にオフライン」なのか
  // 「WiFi 接続処理の最中（iPad はハンドシェイクに数秒かかる）」なのか、その瞬間だけでは
  // 区別できない。すぐ案内を出すと、コントロールセンターで WiFi を ON にし、アイコンが
  // 出る前に閉じて前面復帰したときに「オフラインです」と誤表示してしまう。少し待って
  // 再確認することで、接続処理中だったケースを取り除く（接続が確定すれば下の online 分岐で
  // 同期へ進み、復帰リスナーも同期を拾う）。
  if (!net.online && showOffline && !net.connected) {
    await delay(OFFLINE_NOTICE_RECHECK_MS);
    net = await getNetworkSnapshot();
  }
  if (!net.online) {
    // ここまで来てなお「ネットワーク自体が未接続(connected=false)」のときだけ案内する。
    // 「接続済みだが到達性が未確定(connected=true, online=false)」は過渡状態なので出さない
    // （到達性が確定した時点で復帰リスナーが同期する）。
    // 未接続のときも、未同期のローカル変更がある（または一度も同期していない）ときだけ案内する。
    if (
      showOffline &&
      !net.connected &&
      Date.now() - lastOfflineNoticeAt > OFFLINE_NOTICE_MIN_INTERVAL_MS
    ) {
      try {
        const local = await getLocalChangeInfo(db);
        const pending =
          s.lastSyncedVersion == null || local.version > s.lastSyncedVersion;
        if (pending) {
          lastOfflineNoticeAt = Date.now();
          s.showNotice("info", "offlinePending");
        }
      } catch {
        // 案内表示の判定に失敗しても同期スキップ自体は続行する
      }
    }
    return;
  }
  try {
    const outcome = await syncNow(db, "auto", { silent: true });
    // 成功（または同期不要の no-op）→ 反映待ちの再試行予約があれば解除する。
    clearSyncRetry();
    if (outcome === "downloaded" || outcome === "uploaded") {
      // 実際に同期できた → 追いチェックは不要。
      clearSyncSettle();
    } else if (outcome === "noop") {
      // 変更が見当たらなかった。ただし相手端末のアップロード直後は iCloud の端末間伝播ラグで
      // まだ新版が見えないことがある（最終同期時刻だけ更新され内容は据え置きの症状）。
      // 少し間を置いて数回だけ再確認し、伝播し次第取り込む。
      scheduleSyncSettle(db);
    }
  } catch (e) {
    // 自動同期の失敗はユーザー操作ではないので throw しない。
    const code = toSyncErrorCode(e);
    if (code === "offline") {
      // 接続確定前の過渡状態で出ることがある。バナーは出さず、接続復帰リスナー／次トリガーに委ねる
      // （「接続したのにオフライン表示」を防ぐ）。
    } else if (RETRYABLE_AUTO_CODES.has(code)) {
      // iCloud の反映待ち（timeout）や、前面復帰直後にネットワーク／iCloud デーモンが未準備で
      // 転送が即失敗する一過性エラー（unknown）。すぐにバナーを出さず少し後に自動再試行する。
      // 再試行を尽くしても解消しないときだけ scheduleSyncRetry が初めてバナーを出す。
      scheduleSyncRetry(db, code);
    } else {
      // 解消の見込みが無い確定的なエラー（容量不足・スキーマ不一致・iCloud 無効）は、
      // 設定画面を開いていなくても気付けるよう即バナーで知らせる。
      useSyncStore.getState().showNotice("error", code);
    }
  }
}

/**
 * バックグラウンド移行時の自動アップロードトリガー。
 * ローカルに変更があるときだけアップロードする（ダウンロード＝dbSwap は起こさない）。
 * スロットルは不要（アップ後 lastSyncedAt が更新され、変更が無ければ no-op になるため）。
 */
export async function triggerBackgroundUpload(
  db: SQLiteDatabase,
): Promise<void> {
  const s = useSyncStore.getState();
  if (!s.hydrated || !s.enabled || s.status === "syncing") return;
  // 実効 Pro でなければ自動アップロードしない（トライアル期限切れ対策・035）
  if (!useProStore.getState().isPro) return;
  // オフライン時はアップロードしようがないのでスキップ（バックグラウンド猶予も無駄にしない）。
  if (!(await isOnline())) return;
  // iOS のバックグラウンド実行猶予（~30秒）を要求してから走らせる。これが無いと、
  // 大量データ（スナップショット作成＋iCloud 配置に時間がかかる）の場合に
  // OS がアプリを凍結してアップロードが一切ステージされない（次のフォアグラウンドまで反映されない）。
  const bgTaskId = beginBackgroundTask();
  try {
    await syncNow(db, "background-upload", { silent: true });
  } catch {
    // 自動同期の失敗は無視
  } finally {
    endBackgroundTask(bgTaskId);
  }
}
