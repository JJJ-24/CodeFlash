import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';

import { isGroupSynced, SETTINGS_SYNC_GROUPS, type SettingsSyncGroupId, type SettingsSyncToggles } from '@/lib/settingsSyncGroups';

/**
 * 064：設定の同期の項目ごとのトグル（**端末ごと**・AsyncStorage・JSON エクスポートにも入れない）。既定は全部 ON。
 *
 * `lib/settingsSync.ts`（同期の本体）から切り出してある＝`lib/database/notifications.ts` が
 * 「通知を同期しない端末ではスケジュールを AsyncStorage に置く」ために読むので、同期の本体
 * （ストアや通知の予約を読む）を引き込まずに済むように。
 */

const TOGGLES_KEY = '@codeflash_settings_sync_groups';

interface SettingsSyncToggleState {
  toggles: SettingsSyncToggles;
  hydrated: boolean;
}

export const useSettingsSyncStore = create<SettingsSyncToggleState>(() => ({ toggles: {}, hydrated: false }));

export const initialTogglesHydration: Promise<void> = AsyncStorage.getItem(TOGGLES_KEY)
  .then((raw) => {
    let toggles: SettingsSyncToggles = {};
    try {
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) toggles = parsed;
    } catch {
      // 壊れた値は既定（全部 ON）に倒す
    }
    useSettingsSyncStore.setState({ toggles, hydrated: true });
  })
  .catch(() => useSettingsSyncStore.setState({ hydrated: true }));

/** トグルを書き換えて保存する（反映・退避などの後始末は `setSettingsSyncGroupEnabled` が行う）。 */
export function saveSettingsSyncToggle(id: SettingsSyncGroupId, enabled: boolean): void {
  const toggles = { ...useSettingsSyncStore.getState().toggles, [id]: enabled };
  useSettingsSyncStore.setState({ toggles });
  AsyncStorage.setItem(TOGGLES_KEY, JSON.stringify(toggles)).catch(() => {});
}

/** その項目をこの端末で同期しているか（起動時の読み込みを待ってから答える）。 */
export async function isSettingsGroupSynced(id: SettingsSyncGroupId): Promise<boolean> {
  await initialTogglesHydration;
  const group = SETTINGS_SYNC_GROUPS.find((g) => g.id === id);
  return group ? isGroupSynced(group, useSettingsSyncStore.getState().toggles) : false;
}
