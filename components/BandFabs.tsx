import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, View } from 'react-native';

import { useBandContent, useVerticalBand } from '@/components/HorizontalSafeAreaLayout';
import { useTheme } from '@/lib/theme';

/**
 * push 画面の左下「＜」・右下「＋」（56pt の青い丸）を、iPhone Duo の縦の帯があるときは帯の下寄せに縦に並べる（061 Phase 4）。
 * 並びは上から ＜ → ＋（入力画面の帯と同じく、抜ける操作が上・主な操作が下）。
 *
 * 戻り値が true のあいだ、呼び出し側は本文の上に浮かせている「＜」「＋」を描かない。
 * `visible: false`（選択モードなど浮いたボタンを隠している間）は帯にも出さない。
 */
export function useBandFabs({ visible, onBack, onAdd }: { visible: boolean; onBack: () => void; onAdd?: () => void }): boolean {
  const band = useVerticalBand();
  useBandContent(band && visible ? <BandFabColumn onBack={onBack} onAdd={onAdd} /> : null);
  return band != null;
}

function BandFabColumn({ onBack, onAdd }: { onBack: () => void; onAdd?: () => void }) {
  const theme = useTheme();
  return (
    <View style={styles.column}>
      <Pressable style={[styles.fab, { backgroundColor: theme.colors.primary }]} onPress={onBack} hitSlop={6}>
        <Ionicons name="chevron-back" size={28} color="#FFF" />
      </Pressable>
      {onAdd && (
        <Pressable style={[styles.fab, { backgroundColor: theme.colors.primary }]} onPress={onAdd} hitSlop={6}>
          <Ionicons name="add" size={28} color="#FFF" />
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  column: { gap: 12, alignItems: 'center' },
  // 本文に浮かせていたボタンと同じ形（影つきの 56pt の丸）
  fab: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.2,
    shadowRadius: 6,
  },
});
