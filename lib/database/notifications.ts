import AsyncStorage from '@react-native-async-storage/async-storage';
import type { SQLiteDatabase } from 'expo-sqlite';

import { isSettingsGroupSynced } from '@/lib/settingsSyncToggles';
import type { NotificationSchedule } from '@/types';

import { generateId } from './utils';

/**
 * 064 Phase 3：通知のスケジュールは iCloud に同期する（DB の notification_schedules ごと）。
 * ただし「設定の同期」で通知を OFF にした端末は、スケジュールを AsyncStorage（このキー）に退避して
 * そちらだけを読み書きし、DB の notification_schedules には触らない（DB は他の端末と共通の写しのまま）。
 * 切り替えはこのファイルの関数の中で行う＝画面・予約（scheduleFromDb）は無改造。
 *
 * ⚠️ OFF の端末で DB に書き戻してはいけない＝iCloud は DB ファイルを丸ごと運ぶので、書いたスケジュールは
 * 次のアップロードで ON の端末へ配られる（docs/064 決めたこと 5）。
 */
const LOCAL_SCHEDULES_KEY = '@codeflash_notification_schedules_local';

async function usesLocal(): Promise<boolean> {
  return !(await isSettingsGroupSynced('notifications'));
}

function sortSchedules(list: NotificationSchedule[]): NotificationSchedule[] {
  return [...list].sort((a, b) => (a.hour !== b.hour ? a.hour - b.hour : a.minute - b.minute));
}

async function readLocalSchedules(): Promise<NotificationSchedule[]> {
  try {
    const raw = await AsyncStorage.getItem(LOCAL_SCHEDULES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeLocalSchedules(list: NotificationSchedule[]): Promise<void> {
  await AsyncStorage.setItem(LOCAL_SCHEDULES_KEY, JSON.stringify(sortSchedules(list)));
}

const LEGACY_MIGRATED_KEY = '@codeflash_notification_legacy_migrated';

/**
 * 旧設定（1件だけの通知・023）からスケジュール（031）への移行。**一度だけ**行う。
 *
 * 以前は「スケジュールが空で通知が ON なら1件作る」を通知画面を開くたびに判定していたため、
 * スケジュールを全部消して通知を ON のままにしておくと、次に開いたときに 9:00 などが復活していた。
 * 064 で通知のスケジュールを同期するようになり、空の一覧を受け取った端末でも同じことが起きて
 * 他の端末へ配られうるので、印（端末ごと）を残して一度きりにした。
 *
 * @returns 作ったスケジュール（作らなければ null）
 */
export async function migrateLegacyScheduleOnce(
  db: SQLiteDatabase,
  legacy: { enabled: boolean; hour: number; minute: number },
): Promise<NotificationSchedule | null> {
  if ((await AsyncStorage.getItem(LEGACY_MIGRATED_KEY)) === '1') return null;
  let created: NotificationSchedule | null = null;
  if (legacy.enabled && (await countSchedules(db)) === 0) {
    created = await createSchedule(db, {
      hour: legacy.hour, minute: legacy.minute,
      weekdays: [], label: '', enabled: true, onlyIfGoalUnmet: false,
    });
  }
  await AsyncStorage.setItem(LEGACY_MIGRATED_KEY, '1');
  return created;
}

/** 通知の同期を OFF にする直前に呼ぶ：今の DB のスケジュールをこの端末へ退避する。 */
export async function stashSchedulesLocally(db: SQLiteDatabase): Promise<void> {
  await writeLocalSchedules(await getAllSchedulesFromDb(db));
}

/** 通知の同期を ON に戻したときに呼ぶ：退避していたスケジュールを捨てる（DB＝iCloud 側を採る）。 */
export async function discardLocalSchedules(): Promise<void> {
  await AsyncStorage.removeItem(LOCAL_SCHEDULES_KEY);
}

/** 通知スケジュールの最大件数（031）。**iOS の保留通知64件上限の見積もりに使うので、
 *  増やすときは `npm run verify:db` の予約本数の検証が通ることを必ず確認する**
 *  （曜日指定つきスケジュールは曜日ごとに1件、未達成リマインダーは先読み日数ぶん予約を消費する）。 */
export const MAX_SCHEDULES = 5;

type ScheduleRow = {
  id: string;
  hour: number;
  minute: number;
  weekdays: string;
  label: string;
  enabled: number;
  onlyIfGoalUnmet: number;
};

function rowToSchedule(r: ScheduleRow): NotificationSchedule {
  let weekdays: number[] = [];
  try { weekdays = JSON.parse(r.weekdays); } catch { /* ignore */ }
  // SQLite は 0/1 を返すので boolean に正規化する（旧行は列の DEFAULT 0 で false）
  return { id: r.id, hour: r.hour, minute: r.minute, weekdays, label: r.label, enabled: r.enabled === 1, onlyIfGoalUnmet: r.onlyIfGoalUnmet === 1 };
}

export async function getAllSchedules(db: SQLiteDatabase): Promise<NotificationSchedule[]> {
  if (await usesLocal()) return sortSchedules(await readLocalSchedules());
  return getAllSchedulesFromDb(db);
}

async function getAllSchedulesFromDb(db: SQLiteDatabase): Promise<NotificationSchedule[]> {
  const rows = await db.getAllAsync<ScheduleRow>(
    'SELECT id, hour, minute, weekdays, label, enabled, onlyIfGoalUnmet FROM notification_schedules ORDER BY hour ASC, minute ASC'
  );
  return rows.map(rowToSchedule);
}

export async function createSchedule(
  db: SQLiteDatabase,
  schedule: Omit<NotificationSchedule, 'id'>
): Promise<NotificationSchedule> {
  const id = generateId();
  if (await usesLocal()) {
    await writeLocalSchedules([...(await readLocalSchedules()), { ...schedule, id }]);
    return { ...schedule, id };
  }
  await db.runAsync(
    'INSERT INTO notification_schedules (id, hour, minute, weekdays, label, enabled, onlyIfGoalUnmet) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [id, schedule.hour, schedule.minute, JSON.stringify(schedule.weekdays), schedule.label, schedule.enabled ? 1 : 0, schedule.onlyIfGoalUnmet ? 1 : 0]
  );
  return { ...schedule, id };
}

export async function updateSchedule(db: SQLiteDatabase, schedule: NotificationSchedule): Promise<void> {
  if (await usesLocal()) {
    await writeLocalSchedules((await readLocalSchedules()).map((s) => (s.id === schedule.id ? schedule : s)));
    return;
  }
  await db.runAsync(
    'UPDATE notification_schedules SET hour = ?, minute = ?, weekdays = ?, label = ?, enabled = ?, onlyIfGoalUnmet = ? WHERE id = ?',
    [schedule.hour, schedule.minute, JSON.stringify(schedule.weekdays), schedule.label, schedule.enabled ? 1 : 0, schedule.onlyIfGoalUnmet ? 1 : 0, schedule.id]
  );
}

export async function deleteSchedule(db: SQLiteDatabase, id: string): Promise<void> {
  if (await usesLocal()) {
    await writeLocalSchedules((await readLocalSchedules()).filter((s) => s.id !== id));
    return;
  }
  await db.runAsync('DELETE FROM notification_schedules WHERE id = ?', [id]);
}

export async function toggleScheduleEnabled(db: SQLiteDatabase, id: string, enabled: boolean): Promise<void> {
  if (await usesLocal()) {
    await writeLocalSchedules((await readLocalSchedules()).map((s) => (s.id === id ? { ...s, enabled } : s)));
    return;
  }
  await db.runAsync('UPDATE notification_schedules SET enabled = ? WHERE id = ?', [enabled ? 1 : 0, id]);
}

export async function countSchedules(db: SQLiteDatabase): Promise<number> {
  if (await usesLocal()) return (await readLocalSchedules()).length;
  const row = await db.getFirstAsync<{ cnt: number }>('SELECT COUNT(*) as cnt FROM notification_schedules');
  return row?.cnt ?? 0;
}

/** JSON から読んだ1件を検証して取り出す（壊れた行・範囲外の時刻は捨てる）。 */
function sanitizeImportedSchedule(raw: unknown): NotificationSchedule | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const hour = Number(r.hour);
  const minute = Number(r.minute);
  if (typeof r.id !== 'string' || r.id === '') return null;
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  const weekdays = Array.isArray(r.weekdays)
    ? [...new Set(r.weekdays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b)
    : [];
  return {
    id: r.id,
    hour,
    minute,
    weekdays,
    label: typeof r.label === 'string' ? r.label : '',
    enabled: r.enabled === true || r.enabled === 1,
    onlyIfGoalUnmet: r.onlyIfGoalUnmet === true || r.onlyIfGoalUnmet === 1,
  };
}

/**
 * JSON インポートで通知のスケジュールを戻す（064 の「通知の同期を OFF にした端末」では退避先へ入る）。
 * - replace：今のスケジュールを全部消してから入れる
 * - merge：同じ id は上書き（ほかのテーブルの merge＝INSERT OR REPLACE と同じ）、無い id は足す
 * どちらも上限（`MAX_SCHEDULES`）を超える分は入れない＝iOS の保留通知64件の見積もりを崩さないため。
 *
 * @returns 入れた件数と、上限で入れなかった件数
 */
export async function importSchedules(
  db: SQLiteDatabase,
  rawList: unknown[],
  mode: 'merge' | 'replace',
): Promise<{ imported: number; skipped: number }> {
  const incoming = rawList.map(sanitizeImportedSchedule).filter((s): s is NotificationSchedule => s !== null);
  const current = mode === 'replace' ? [] : await getAllSchedules(db);
  const byId = new Map(current.map((s) => [s.id, s]));
  let skipped = 0;
  for (const s of incoming) {
    if (!byId.has(s.id) && byId.size >= MAX_SCHEDULES) { skipped++; continue; }
    byId.set(s.id, s);
  }
  const next = [...byId.values()];

  if (await usesLocal()) {
    await writeLocalSchedules(next);
  } else {
    await db.withTransactionAsync(async () => {
      if (mode === 'replace') await db.runAsync('DELETE FROM notification_schedules');
      for (const s of next) {
        if (mode === 'merge' && current.some((c) => c.id === s.id && JSON.stringify(c) === JSON.stringify(s))) continue;
        await db.runAsync(
          'INSERT OR REPLACE INTO notification_schedules (id, hour, minute, weekdays, label, enabled, onlyIfGoalUnmet) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [s.id, s.hour, s.minute, JSON.stringify(s.weekdays), s.label, s.enabled ? 1 : 0, s.onlyIfGoalUnmet ? 1 : 0],
        );
      }
    });
  }
  return { imported: incoming.length - skipped, skipped };
}
