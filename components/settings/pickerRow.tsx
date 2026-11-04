import { View } from 'react-native';

import { useTheme } from '@/lib/theme';
import { useSettingsStore } from '@/store/settings';

/**
 * 一覧の行の見た目の約束（1つ選ぶ一覧・複数選ぶ一覧の共通）：
 * - **今の値＝薄いブルーの背景＋青い文字＋ ✓**
 * - **キーのフォーカス＝青枠**（J/K で動く。今の値の見た目は動かない）
 * ⚠️ 薄いブルーをフォーカスに使わない＝今の値と同じ色になる（かつて設定の一覧だけ逆だった）。
 */
export function usePickerRowStyle() {
  const theme = useTheme();
  return {
    selectedBg: (selected: boolean) => (selected ? { backgroundColor: theme.colors.primaryLight } : null),
    labelStyle: (selected: boolean) =>
      selected ? { color: theme.colors.primary, fontWeight: '600' as const } : { color: theme.colors.text },
  };
}

/**
 * 行に重ねるフォーカスの青枠（行の子に置く＝枠で行の中身がずれない）。
 * キーボードショートカットが OFF のときは出さない＝開いた時点で今の値にフォーカスがあるので、キーを使わない人にも枠が見えてしまう。
 */
export function PickerFocusRing({ focused }: { focused: boolean }) {
  const theme = useTheme();
  const keyboardShortcutsEnabled = useSettingsStore((s) => s.keyboardShortcutsEnabled);
  if (!focused || !keyboardShortcutsEnabled) return null;
  return (
    <View
      pointerEvents="none"
      style={{ position: 'absolute', top: 1, bottom: 1, left: 2, right: 2, borderRadius: 8, borderWidth: 2, borderColor: theme.colors.primary }}
    />
  );
}
