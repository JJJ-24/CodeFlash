import AsyncStorage from '@react-native-async-storage/async-storage';
import type { SQLiteDatabase } from 'expo-sqlite';
import { useEffect } from 'react';

import { clearPendingForKeys, getAppSettings, seedAppSettingsSilently, upsertAppSetting } from '@/lib/database/appSettings';
import { PENDING_SCHEDULES_KEY } from '@/lib/database/schema';
import { discardLocalSchedules, stashSchedulesLocally } from '@/lib/database/notifications';
import { cancelAllScheduledNotifications, scheduleFromDb, syncBreakEndNotification } from '@/lib/notifications';
import { onSettingWritten } from '@/lib/settingsWriteHook';
import {
  groupOfKey,
  SETTINGS_SYNC_GROUPS,
  isGroupSynced,
  planApplyFromDb,
  planSeed,
  syncedKeys,
  type SettingsSyncGroupId,
} from '@/lib/settingsSyncGroups';
import { initialTogglesHydration, saveSettingsSyncToggle, useSettingsSyncStore } from '@/lib/settingsSyncToggles';
import { hydrateSettings, initialSettingsHydration, resetSettingsToDefault, stopStudyTimerIfActive, useSettingsStore } from '@/store/settings';
import { useSyncStore } from '@/store/sync';
import { hydrateTheme, initialThemeHydration } from '@/store/theme';

/**
 * 064：設定の iCloud 同期。
 *
 * - 設定の正は AsyncStorage のまま。DB の `app_settings` は「同期のための写し」で、DB ファイルごと
 *   iCloud に乗る（`lib/database/appSettings.ts`）。
 * - 設定を変えたとき：その項目を同期するなら DB にも書く（`emitSettingWritten` → ここ）。
 * - DB が入れ替わったとき（`dataRevision`）と起動時：同期する項目だけ DB から読んで反映する。
 * - 項目ごとのトグルは**端末ごと**（`lib/settingsSyncToggles.ts`）。既定は全部 ON。
 *   OFF → ON に戻したら iCloud 側（DB）の値を採る。
 * - 通知（Phase 3）は `notification_enabled` に加えて DB の `notification_schedules` を同期する。
 *   同期しない端末はスケジュールを AsyncStorage に退避して、そちらだけを読み書きする（lib/database/notifications.ts）。
 *
 * 何がどの項目かは `lib/settingsSyncGroups.ts`。詳細は docs/064。
 */

let attachedDb: SQLiteDatabase | null = null;

// DB への書き込みと反映を1本の列に並べる（設定の変更と同期の反映が入れ違わないように）
let queue: Promise<void> = Promise.resolve();
function enqueue(task: () => Promise<void>): Promise<void> {
  queue = queue.then(task).catch(() => {});
  return queue;
}

onSettingWritten((key, raw) => {
  const db = attachedDb;
  if (!db) return;
  const group = groupOfKey(key);
  if (!group || !isGroupSynced(group, useSettingsSyncStore.getState().toggles)) return;
  enqueue(() => upsertAppSetting(db, key, raw));
});

// 同期で変わったら通知を組み直す設定（Phase 2：目標＝未達成リマインダーの予約が目標の ON/OFF・枚数で変わる／
// Phase 3：通知の大元の ON/OFF）。スケジュールの入れ替えは app/_layout.tsx の dataRevision が組み直す。
const RESCHEDULE_KEYS = new Set(
  SETTINGS_SYNC_GROUPS.filter((g) => g.id === 'studyGoal' || g.id === 'notifications').flatMap((g) => g.keys),
);

/**
 * 通知を組み直す（app/_layout.tsx のフォアグラウンド復帰・dataRevision と同じ組み合わせ＝cancel-all を
 * 含むので、直後に syncBreakEndNotification() で休憩終了通知を戻す）。
 * ⚠️ app/_layout.tsx の dataRevision の組み直しは、ここで設定を反映するより先に走る（古い目標で予約する）
 * ので、設定を反映した後にもう一度組み直す必要がある。
 */
export function rescheduleNotifications(db: SQLiteDatabase): void {
  const reschedule = useSettingsStore.getState().notificationEnabled
    ? scheduleFromDb(db)
    : cancelAllScheduledNotifications();
  reschedule
    .catch(() => {})
    .finally(() => { syncBreakEndNotification().catch(() => {}); });
}

const STUDY_TIMER_ENABLED_KEY = '@codeflash_study_timer_enabled';

async function readLocal(keys: readonly string[]): Promise<Map<string, string | null>> {
  const pairs = await AsyncStorage.multiGet(keys);
  return new Map(pairs.map(([k, v]) => [k, v ?? null]));
}

/** DB の値をこの端末へ反映し、まだ DB に無いキーはこの端末の値を置く（`only` を渡せばその項目だけ）。 */
async function applyAndSeed(db: SQLiteDatabase, only?: SettingsSyncGroupId): Promise<void> {
  const keys = syncedKeys(useSettingsSyncStore.getState().toggles, only);
  if (keys.length === 0) return;
  const [dbValues, local] = await Promise.all([getAppSettings(db), readLocal(keys)]);

  const { set, remove } = planApplyFromDb(dbValues, local, keys);
  if (set.length > 0 || remove.length > 0) {
    // ⚠️ ストアの setter は通さない（通すと emitSettingWritten で DB に書き戻す）。
    // AsyncStorage へ直接書いてから読み直す＝JSON インポートと同じ流れ。
    if (set.length > 0) await AsyncStorage.multiSet(set);
    if (remove.length > 0) await AsyncStorage.multiRemove(remove);
    await Promise.all([hydrateTheme(), hydrateSettings()]);
    if (remove.length > 0) resetSettingsToDefault(remove);
    const changed = [...set.map(([k]) => k), ...remove];
    if (changed.some((k) => RESCHEDULE_KEYS.has(k))) rescheduleNotifications(db);
    // Phase 4：学習タイマーを OFF にしたのが届いたら、動いているタイマーを止める（store/settings.ts の
    // stopStudyTimerIfActive。分数などの変更では止めない＝開始時の値で動くので壊れない）
    if (changed.includes(STUDY_TIMER_ENABLED_KEY) && !useSettingsStore.getState().studyTimerEnabled) stopStudyTimerIfActive();
  }

  await seedAppSettingsSilently(db, planSeed(dbValues, local, keys));
}

/** 起動時の読み込みが終わってから動かす（追い越すと、読み込みが古い値で上書きする）。 */
async function waitHydrated(): Promise<void> {
  await Promise.all([initialSettingsHydration, initialThemeHydration, initialTogglesHydration]);
}

/**
 * ルートレイアウトで1回呼ぶ。DB をつなぎ、起動時と `dataRevision` が進むたび（iCloud のダウンロード・
 * 自動バックアップからの復元）に DB の値を反映する。
 */
export function useSettingsSyncBridge(db: SQLiteDatabase): void {
  const dataRevision = useSyncStore((s) => s.dataRevision);
  useEffect(() => {
    attachedDb = db;
    enqueue(() => waitHydrated().then(() => applyAndSeed(db)));
  }, [db, dataRevision]);
}

/**
 * 項目のトグルを切り替える（端末ごと）。ON にしたら iCloud 側（DB）の値を採り、DB に無いキーは
 * この端末の値を置く。OFF にしたら今の値をそのまま保ち、以後は DB を読まない・書かない。
 *
 * 通知は、OFF にする**前に**今のスケジュールを AsyncStorage に退避する（以後この端末はそちらだけを使う
 * ＝DB の入れ替えで消えない）。ON に戻したら退避分は捨てて DB（iCloud 側）のスケジュールを採り、組み直す。
 */
export function setSettingsSyncGroupEnabled(id: SettingsSyncGroupId, enabled: boolean): Promise<void> {
  const db = attachedDb;
  // 066：OFF にした項目の「上げていない」印は消す＝OFF の端末はダウンロードのときに DB へ書き戻さない
  // （書き戻すと次のアップロードで ON の端末へ配られる＝「OFF は DB に書かない」の約束が崩れる）
  const pendingKeysOf = (gid: SettingsSyncGroupId): string[] => [
    ...(SETTINGS_SYNC_GROUPS.find((g) => g.id === gid)?.keys ?? []),
    ...(gid === 'notifications' ? [PENDING_SCHEDULES_KEY] : []),
  ];
  if (id === 'notifications' && !enabled) {
    return enqueue(async () => {
      if (db) await stashSchedulesLocally(db);
      if (db) await clearPendingForKeys(db, pendingKeysOf(id));
      saveSettingsSyncToggle(id, false);
    });
  }
  saveSettingsSyncToggle(id, enabled);
  if (!enabled && db) return enqueue(() => clearPendingForKeys(db, pendingKeysOf(id)));
  if (!enabled || !db) return Promise.resolve();
  return enqueue(async () => {
    if (id === 'notifications') await discardLocalSchedules();
    await applyAndSeed(db, id);
    if (id === 'notifications') rescheduleNotifications(db);
  });
}

/**
 * JSON インポートの後に呼ぶ。同期する項目の値を、インポートで入った AsyncStorage の値で DB に書き直す
 * （書き直さないと、インポートした設定が他の端末に届かず、次のダウンロードで相手の値に戻される）。
 * この端末で値を持っていないキーは書かない。
 */
export function pushLocalSettingsToDb(db: SQLiteDatabase): Promise<void> {
  return enqueue(async () => {
    await initialTogglesHydration;
    const keys = syncedKeys(useSettingsSyncStore.getState().toggles);
    const local = await readLocal(keys);
    for (const [key, raw] of local) {
      if (raw !== null) await upsertAppSetting(db, key, raw);
    }
  });
}
