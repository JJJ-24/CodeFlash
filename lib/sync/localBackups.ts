/**
 * 068 Phase 3：端末内の自動バックアップ（`Documents/SQLite/sync-backups/`）のファイル名と、残す・消すの決まり。
 * ファイル名だけで決まる純粋な関数（`verify:db` T40 から呼ぶ）。ファイルの操作は `syncEngine.ts`。
 *
 * - ふつうの分 `codeflash.backup.<ms>[.<きっかけ>].db`：最新 `MAX_BACKUPS` 件。きっかけ（`force`・`replace`・`done`）は
 *   復元画面のラベルに使うだけで、残す・消すの決まりは同じ（068 Phase 5）
 * - **この端末の作業が上書きされる直前の分**（別枠）`codeflash.conflict.<ms>.db`：最大 `MAX_CONFLICT_BACKUPS` 件・7日
 *   ＝ふつうの分は同期のたびに押し出されるので、後回しにすると3回の同期で戻せなくなっていた（①）。
 *   「上書きされたデータがあります」の行（②）は、このファイルがあるかどうかで出す＝別に控えを持たない。
 */
const BACKUP_PREFIX = 'codeflash.backup.';
const CONFLICT_PREFIX = 'codeflash.conflict.';
const SUFFIX = '.db';

export const MAX_BACKUPS = 3;
export const MAX_CONFLICT_BACKUPS = 2;
export const CONFLICT_RETENTION_DAYS = 7;

/**
 * そのデータが置き換わったきっかけ（どれも置き換わる**直前**のデータ）。
 * - `auto`：自動の同期で、この端末の作業が失われないと判断した（ラベルなし。きっかけを記録する前のものも含む）
 * - `overwritten`：自動の同期で、この端末の作業が上書きされた（別枠）
 * - `force`：強制ダウンロード ／ `replace`：「すべて置き換え」
 * - `done`：`overwritten` だったが、戻せる差分が無くなった・「戻さない」を選んだ（ふつうの分に移した）
 */
export type BackupKind = 'auto' | 'overwritten' | 'force' | 'replace' | 'done';

const NAMED_KINDS: readonly string[] = ['force', 'replace', 'done'] satisfies BackupKind[];

export interface ParsedBackupName {
  timestamp: number;
  kind: BackupKind;
}

export function buildBackupName(timestamp: number, kind: BackupKind): string {
  if (kind === 'overwritten') return `${CONFLICT_PREFIX}${timestamp}${SUFFIX}`;
  return `${BACKUP_PREFIX}${timestamp}${kind === 'auto' ? '' : `.${kind}`}${SUFFIX}`;
}

/** バックアップのファイル名でなければ null */
export function parseBackupName(name: string): ParsedBackupName | null {
  if (!name.endsWith(SUFFIX)) return null;
  for (const prefix of [BACKUP_PREFIX, CONFLICT_PREFIX]) {
    if (!name.startsWith(prefix)) continue;
    const [ms, mark] = name.slice(prefix.length, -SUFFIX.length).split('.');
    const ts = Number(ms);
    // ⚠️ 知らない印はふつうの分として扱う＝null にすると、残す・消すの数から漏れて消えなくなる
    const kind = prefix === CONFLICT_PREFIX ? 'overwritten' : NAMED_KINDS.includes(mark) ? (mark as BackupKind) : 'auto';
    return { timestamp: Number.isFinite(ts) ? ts : 0, kind };
  }
  return null;
}

/** 別枠の分を消す時刻（7×24 時間後） */
export function conflictExpiresAt(timestamp: number): number {
  return timestamp + CONFLICT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * 消すファイル名。`keep` に渡した名前は残す＝「すべて置き換え」で今戻した時点（置き換えの直前に1件増えるので、
 * 一番古い時点へ戻すとその時点が押し出される。次に作ったときに消える）。
 */
export function backupsToDelete(names: string[], now: number, keep?: string): string[] {
  const all = names
    .map((name) => ({ name, parsed: parseBackupName(name) }))
    .filter((b): b is { name: string; parsed: ParsedBackupName } => b.parsed !== null)
    .sort((a, b) => b.parsed.timestamp - a.parsed.timestamp);
  const normal = all.filter((b) => b.parsed.kind !== 'overwritten').slice(MAX_BACKUPS);
  const conflicts = all.filter((b) => b.parsed.kind === 'overwritten');
  const expired = conflicts.filter((b) => now >= conflictExpiresAt(b.parsed.timestamp));
  const alive = conflicts.filter((b) => now < conflictExpiresAt(b.parsed.timestamp));
  return [...normal, ...expired, ...alive.slice(MAX_CONFLICT_BACKUPS)].map((b) => b.name).filter((name) => name !== keep);
}
