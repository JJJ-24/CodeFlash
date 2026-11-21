import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { Pressable, Text, View } from 'react-native';

import { AppSwitch } from '@/components/AppSwitch';
import { SettingsFocusGroup, SettingsFocusRow } from '@/components/settings/settingsFocus';
import { settingsStyles as styles } from '@/components/settings/styles';
import { setSettingsSyncGroupEnabled } from '@/lib/settingsSync';
import { isGroupSynced, SETTINGS_SYNC_GROUPS, type SettingsSyncGroupId } from '@/lib/settingsSyncGroups';
import { useSettingsSyncStore } from '@/lib/settingsSyncToggles';
import { MAX_FONT_MULTIPLIER, useTheme } from '@/lib/theme';

/**
 * 064 Phase 5：iCloud 同期の画面の「設定の同期」（項目ごとに同期する/しない）。
 *
 * - トグルは端末ごと（`lib/settingsSyncToggles.ts`）。OFF → ON で iCloud 側の値を採る（ⓘ に書く）。
 * - FSRS（目標保持率）・目標枚数はトグルを出さず「常に同期」と表示する（何が同期されているかを画面から読めるように）。
 * - iCloud 同期が OFF のときは淡く（0.55）して「動作しません」を出す（「オンに見えるのに効いていない」を作らない）。
 *   トグル自体は触れる＝同期を ON にしたときにどうするかを前もって決められる。
 */

/** 一覧の行の名前（既存の設定画面の呼び方にそろえる。FSRS だけ例外） */
const LABEL_KEYS: Record<SettingsSyncGroupId, string> = {
  display: 'settings.display',
  notifications: 'notification.title',
  studyTimer: 'settings.studyTimer',
  fullscreen: 'settings.studyStartFullscreen',
  speech: 'settings.speech',
  // 学習設定では見出し「FSRSカスタマイズ」の下なので「目標保持率」で通じるが、この一覧は文脈が無く隣の「1日の目標枚数」と紛れる＝同期の画面だけ FSRS を付ける
  fsrs: 'sync.settingsSyncFsrs',
  studyGoal: 'settings.studyGoal',
};

export function SettingsSyncCard({
  syncEnabled,
  infoOpen,
  onToggleInfo,
}: {
  syncEnabled: boolean;
  infoOpen: boolean;
  onToggleInfo: () => void;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const toggles = useSettingsSyncStore((s) => s.toggles);
  const labelStyle = { color: theme.colors.text, fontSize: theme.fontSize.md, flexShrink: 1 };
  const switchable = SETTINGS_SYNC_GROUPS.filter((g) => !g.alwaysOn);
  const always = SETTINGS_SYNC_GROUPS.filter((g) => g.alwaysOn);

  return (
    <SettingsFocusGroup
      frame
      style={[styles.card, { backgroundColor: theme.colors.surface, opacity: syncEnabled ? 1 : 0.55 }]}
    >
      <View style={styles.syncTimesHeader}>
        <Text
          style={[styles.syncAdvancedHeaderText, { color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }]}
          maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
        >
          {t('sync.settingsSyncTitle')}
        </Text>
        <Pressable onPress={onToggleInfo} hitSlop={8}>
          <Ionicons
            name={infoOpen ? 'information-circle' : 'information-circle-outline'}
            size={Math.max(theme.fontSize.lg, 20)}
            color={theme.colors.textTertiary}
          />
        </Pressable>
      </View>
      {infoOpen && (
        <View style={[styles.syncInfoBox, { backgroundColor: theme.colors.background }]}>
          <Text
            style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, lineHeight: 20 }}
            maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
          >
            {t('sync.settingsSyncInfo')}
          </Text>
        </View>
      )}
      {!syncEnabled && (
        <Text
          style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }}
          maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
        >
          {t('sync.settingsSyncOffNote')}
        </Text>
      )}

      {switchable.map((g, i) => {
        const on = isGroupSynced(g, toggles);
        const toggle = (v: boolean) => void setSettingsSyncGroupEnabled(g.id, v);
        return (
          // ⇧J/⇧K の行き先は先頭の行（見出しは押せる操作を持たないので止まり先にしない）
          <SettingsFocusRow key={g.id} section={i === 0} style={styles.notificationRow} onToggle={() => toggle(!on)}>
            <Text style={labelStyle} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
              {t(LABEL_KEYS[g.id])}
            </Text>
            <AppSwitch value={on} onValueChange={toggle} />
          </SettingsFocusRow>
        );
      })}

      {always.map((g) => (
        // 常に同期＝操作が無いので J/K の止まり先にしない
        <View key={g.id} style={styles.notificationRow}>
          <Text style={labelStyle} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
            {t(LABEL_KEYS[g.id])}
          </Text>
          <Text
            style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }}
            maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
          >
            {t('sync.settingsSyncAlways')}
          </Text>
        </View>
      ))}
    </SettingsFocusGroup>
  );
}
