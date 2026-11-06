import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { MAX_FONT_MULTIPLIER, useTheme } from '@/lib/theme';

interface Props {
  onPress: () => void;
  /** 学習画面：カードが裏返らないように、指が触れた瞬間に呼ぶ（`suppress()`） */
  onInteract?: () => void;
  /** J/K で止まっている（学習画面。カード編集のプレビューは `CodeBlockItem` が枠を描く） */
  focused?: boolean;
}

/**
 * 学習者に見える SQL ブロックの「データベース」の行（学習画面・カード編集のプレビュー）。
 * Python の「デッキのページ」と同じ＝クエリを書く前に表の中身を確かめる。タップで確認画面を開く（読むだけ）。
 */
export function SqlDatabaseRow({ onPress, onInteract, focused }: Props) {
  const { t } = useTranslation();
  const theme = useTheme();
  return (
    <View style={[styles.section, { borderTopColor: theme.colors.border }]} onTouchStart={onInteract}>
      <Pressable style={styles.row} onPress={() => { onInteract?.(); onPress(); }} hitSlop={6}>
        {focused && <View pointerEvents="none" style={[styles.focusRing, { borderColor: theme.colors.primary }]} />}
        <Ionicons name="server-outline" size={theme.fontSize.sm} color="#C9C9C9" />
        <Text style={{ color: '#C9C9C9', fontSize: theme.fontSize.sm, fontWeight: '600', flex: 1 }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
          {t('editor.sqlDbLabel')}
        </Text>
        <Ionicons name="eye-outline" size={Math.round(theme.fontSize.md)} color="#C9C9C9" />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  // コードブロックの他のセクションと同じ寸法
  section: { paddingHorizontal: 14, paddingTop: 8, paddingBottom: 10, borderTopWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 6 },
  focusRing: { position: 'absolute', top: 0, bottom: 0, left: -8, right: -8, borderWidth: 2, borderRadius: 8 },
});
