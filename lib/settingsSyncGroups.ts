/**
 * 064：iCloud に同期する設定の項目（グループ）と、それぞれに含まれる AsyncStorage のキー。
 *
 * ⚠️ **設定を足したら、ここ（同期するなら該当の項目へ）と `lib/settings-keys.ts`（JSON エクスポート）の
 * 両方を確かめる**。ここに無いキーは同期されない（端末ごとの設定・画面の記憶＝docs/064 の振り分け表）。
 * ⚠️ 1つのキーを2つの項目に入れない。
 *
 * React・ストア・AsyncStorage を読まない（検証ハーネスからそのまま呼べるように）。
 */

export type SettingsSyncGroupId =
  | 'display'
  | 'notifications'
  | 'studyTimer'
  | 'fullscreen'
  | 'speech'
  | 'fsrs'
  | 'studyGoal';

export interface SettingsSyncGroup {
  id: SettingsSyncGroupId;
  keys: readonly string[];
  /**
   * 常に同期する（トグルを出さない）＝同期される学習記録の意味を決める設定。端末ごとに違うと、
   * 同じカードの間隔が最後に評価した端末で入れ替わる（FSRS）・同じ日が端末で達成/未達成に分かれる（目標）。
   */
  alwaysOn?: boolean;
}

export const SETTINGS_SYNC_GROUPS: readonly SettingsSyncGroup[] = [
  {
    id: 'display',
    // キーボードショートカット・Liquid Glass は端末で決まるので入れない（docs/064 決めたこと 4）
    keys: ['@codeflash_theme', '@codeflash_font_size', '@codeflash_card_theme', '@codeflash_language_pref', '@codeflash_initial_filter'],
  },
  {
    id: 'notifications',
    // 大元の ON/OFF。スケジュールの一覧は DB の notification_schedules そのもの（app_settings ではない）で、
    // 同期しない端末は AsyncStorage に退避する（lib/database/notifications.ts）。
    // ⚠️ 旧1件通知の時刻（notification_hour/minute）は移行元だけなので入れない。
    keys: ['@codeflash_notification_enabled'],
  },
  {
    id: 'studyTimer',
    keys: [
      '@codeflash_study_timer_enabled',
      '@codeflash_study_timer_minutes',
      '@codeflash_study_timer_ring_visible',
      '@codeflash_study_timer_show_time',
      '@codeflash_study_timer_end_behavior',
      '@codeflash_study_timer_break_minutes',
      '@codeflash_study_timer_cycles',
    ],
  },
  { id: 'fullscreen', keys: ['@codeflash_study_start_fullscreen'] },
  {
    id: 'speech',
    // 声（speech_voices）は入れない＝identifier は端末固有で、別の端末では見つからない
    keys: [
      '@codeflash_speech_enabled',
      '@codeflash_speech_rate',
      '@codeflash_speech_script_langs',
      '@codeflash_speech_no_mixed_switch',
      '@codeflash_speech_auto',
    ],
  },
  { id: 'fsrs', keys: ['@codeflash_fsrs_retention'], alwaysOn: true },
  {
    id: 'studyGoal',
    keys: ['@codeflash_study_goal_enabled', '@codeflash_study_goal_count', '@codeflash_study_goal_reached_behavior'],
    alwaysOn: true,
  },
];

/** 端末ごとのトグル（項目 → 同期するか）。無い項目は ON（既定は全部 ON）。 */
export type SettingsSyncToggles = Partial<Record<SettingsSyncGroupId, boolean>>;

export function isGroupSynced(group: SettingsSyncGroup, toggles: SettingsSyncToggles): boolean {
  return group.alwaysOn === true || toggles[group.id] !== false;
}

/** キーが属する項目（同期しないキーは undefined）。 */
export function groupOfKey(key: string): SettingsSyncGroup | undefined {
  return SETTINGS_SYNC_GROUPS.find((g) => g.keys.includes(key));
}

/** 同期する項目のキーをまとめる（`only` を渡せばその項目だけ）。 */
export function syncedKeys(toggles: SettingsSyncToggles, only?: SettingsSyncGroupId): string[] {
  return SETTINGS_SYNC_GROUPS
    .filter((g) => (only ? g.id === only : true) && isGroupSynced(g, toggles))
    .flatMap((g) => g.keys);
}

/**
 * DB の値をこの端末へ反映するための差分。
 * - DB に行が無いキーは触らない（この端末の値を保つ＝064 より前の版を取り込んで空になったときも既定に戻さない）
 * - 値が同じなら触らない
 * - DB の値が NULL ＝キーを消す（既定値に戻す）
 */
export function planApplyFromDb(
  dbValues: ReadonlyMap<string, string | null>,
  localValues: ReadonlyMap<string, string | null>,
  keys: readonly string[],
): { set: [string, string][]; remove: string[] } {
  const set: [string, string][] = [];
  const remove: string[] = [];
  for (const key of keys) {
    if (!dbValues.has(key)) continue;
    const remote = dbValues.get(key) ?? null;
    const local = localValues.get(key) ?? null;
    if (remote === local) continue;
    if (remote === null) remove.push(key);
    else set.push([key, remote]);
  }
  return { set, remove };
}

/**
 * まだ DB に無いキーのうち、この端末で値を持っているものを DB に置く。
 * ⚠️ この端末で一度も変えていない（AsyncStorage に無い＝既定値の）キーは置かない
 * ＝設定したことのない端末の既定値が、ほかの端末で変えた値を上書きしないように。
 */
export function planSeed(
  dbValues: ReadonlyMap<string, string | null>,
  localValues: ReadonlyMap<string, string | null>,
  keys: readonly string[],
): [string, string][] {
  const entries: [string, string][] = [];
  for (const key of keys) {
    if (dbValues.has(key)) continue;
    const local = localValues.get(key) ?? null;
    if (local !== null) entries.push([key, local]);
  }
  return entries;
}
