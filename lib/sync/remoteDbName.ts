export interface RemoteDbMeta {
  updatedAt: number;
  deviceId: string;
  schemaVersion: number;
  /**
   * この版を作った端末が、そのとき追いついていた版の updatedAt。「どの版をもとに作ったか」の印。
   * 取り込む側はこれで、自分の作業が含まれている版かを判定する（`overwritesLocalWork`）。
   * 印の無い版（古いビルドが作った版・初回）は undefined。
   */
  baseUpdatedAt?: number;
}

const REMOTE_DB_PREFIX = 'codeflash.v';
const REMOTE_DB_SUFFIX = '.db';

export { REMOTE_DB_PREFIX };

/**
 * `codeflash.v<schema>.<updatedAt>.<deviceId>[.b<baseUpdatedAt>].db` を組み立てる。deviceId はドット・空白を含まない前提。
 * ⚠️ 印は末尾に足す＝古いビルドはこの名前を `deviceId` が長いだけの版として読むので、取り込みも掃除も今までどおり動く。
 */
export function buildRemoteDbName(meta: RemoteDbMeta): string {
  const base = meta.baseUpdatedAt != null ? `.b${meta.baseUpdatedAt}` : '';
  return `${REMOTE_DB_PREFIX}${meta.schemaVersion}.${meta.updatedAt}.${meta.deviceId}${base}${REMOTE_DB_SUFFIX}`;
}

/** リモート DB ファイル名を解析して meta を取り出す。形式不一致は null。 */
export function parseRemoteDbName(filename: string): RemoteDbMeta | null {
  const m = /^codeflash\.v(\d+)\.(\d+)\.(.+?)(?:\.b(\d+))?\.db$/.exec(filename);
  if (!m) return null;
  return {
    schemaVersion: Number(m[1]),
    updatedAt: Number(m[2]),
    deviceId: m[3],
    ...(m[4] != null ? { baseUpdatedAt: Number(m[4]) } : {}),
  };
}

/**
 * 別端末の版を取り込むと、この端末の作業が失われるか（「データ復元で戻せます」の案内を出すか）。
 * 中身は比べず、次のどちらかなら失われると判断する：
 * - まだ上げていない変更がある
 * - 取り込む版が、この端末が追いついている版をもとにしていない（相手が自分の版を見ないまま作った＝受信が止まっていた）
 *
 * ⚠️ 印の無い版は「失われる」側に倒す（取りこぼすより余分に出す）。
 * ⚠️ 相手が続けて2回上げ、この端末が2回目だけを見た場合も「もとにしていない」になる＝余分に出る側なので許容。
 */
export function overwritesLocalWork(opts: {
  /** 前回ダウンロードしたあとに、この端末で編集・学習したか */
  localChangedSinceDownload: boolean;
  /** 上げていない変更があるか */
  localChangedSinceSync: boolean;
  /** 取り込む版の `baseUpdatedAt` */
  remoteBaseUpdatedAt: number | undefined;
  /** この端末が追いついている版の updatedAt */
  lastRemoteUpdatedAt: number | null;
}): boolean {
  if (!opts.localChangedSinceDownload) return false;
  if (opts.localChangedSinceSync) return true;
  return opts.remoteBaseUpdatedAt == null || opts.remoteBaseUpdatedAt !== opts.lastRemoteUpdatedAt;
}
