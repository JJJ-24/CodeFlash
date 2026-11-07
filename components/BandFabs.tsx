import { Ionicons } from '@expo/vector-icons';
import type { ComponentProps } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { BackFab, GlassFab } from '@/components/GlassBackButton';
import { BandColumn } from '@/components/BandColumn';
import { BAND_BUTTON_SIZE, useBandContent, useVerticalBand } from '@/components/HorizontalSafeAreaLayout';
import { useTheme } from '@/lib/theme';

type IconName = ComponentProps<typeof Ionicons>['name'];

/** 選択モードの下のバーのボタン1つ（帯では縦に並べる） */
export type BandAction = { icon: IconName; onPress: () => void; disabled?: boolean; danger?: boolean; label?: string };

/** 選択モードの下のバー（全選択・件数・操作ボタン）を帯に出すための中身 */
export type BandSelection = {
  allSelected: boolean;
  onToggleAll: () => void;
  count: number;
  actions: BandAction[];
};

/**
 * push 画面の左下「＜」・右下「＋」（56pt の青い丸）を、iPhone Duo の縦の帯があるときは帯に置く（061 Phase 4）。
 * 「＜」は帯の上の定位置（Wi-Fi の下＝Safari・設定・メモと同じ）、「＋」は帯の下寄せ（`BandColumn`）。
 *
 * 戻り値が true のあいだ、呼び出し側は本文の上に浮かせている「＜」「＋」も、選択モードの下のバーも描かない
 * （選択モードの間は代わりに `<BandSelectionBar>` を描く）。
 * `selectionMode: true` の間はこのフックは帯に書かない＝`BandSelectionBar` に譲る。
 * ⚠️ 選択モードを持つ画面は `selectionMode` の間 `BandSelectionBar` を必ず描く（描かないと＜・＋が帯に残る）。
 */
export function useBandFabs({ selectionMode = false, onBack, onAdd }: {
  selectionMode?: boolean;
  onBack: () => void;
  onAdd?: () => void;
}): boolean {
  const band = useVerticalBand();
  useBandContent(selectionMode ? undefined : band ? <BandFabColumn onBack={onBack} onAdd={onAdd} /> : null);
  return band != null;
}

/**
 * 選択モードの下のバー（全選択・件数・操作ボタン）を帯に縦に並べる（上から 全選択 → 件数 → 操作ボタン＝下のバーの左→右を上→下に）。
 * 画面の JSX で `useBandFabs` が true を返したときだけ、下のバーの代わりに描く（描画するものは無い＝帯に差し込むだけ）。
 * 部品にしてあるのは、ボタンの状態（全件アーカイブ済みか等）が画面の中で後から計算されるため（フックを早期 return の前に置けない）
 */
export function BandSelectionBar(props: BandSelection) {
  useBandContent(<BandSelectionColumn {...props} />);
  return null;
}

function BandFabColumn({ onBack, onAdd }: { onBack: () => void; onAdd?: () => void }) {
  const theme = useTheme();
  return (
    <BandColumn
      top={(
        <BackFab style={styles.fab} onPress={onBack} hitSlop={6} size={BAND_BUTTON_SIZE} iconSize={24} />
      )}
    >
      {onAdd && (
        <GlassFab
          style={styles.fab}
          fallbackStyle={{ backgroundColor: theme.colors.primary }}
          tint={theme.colors.primary}
          size={BAND_BUTTON_SIZE}
          onPress={onAdd}
          hitSlop={6}
        >
          <Ionicons name="add" size={26} color="#FFF" />
        </GlassFab>
      )}
    </BandColumn>
  );
}

function BandSelectionColumn({ allSelected, onToggleAll, count, actions }: BandSelection) {
  const theme = useTheme();
  return (
    <View style={styles.column}>
      <Pressable style={[styles.selBtn, { backgroundColor: theme.colors.primary }]} onPress={onToggleAll} hitSlop={4}>
        <Ionicons name={allSelected ? 'checkmark-circle' : 'checkmark-circle-outline'} size={24} color="#FFF" />
      </Pressable>
      {/* 下のバーの「N 件選択」の代わり＝帯の幅（約 60pt）に文章は入らないので数字だけ */}
      <Text
        style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.md, fontWeight: '600' }}
        numberOfLines={1}
        adjustsFontSizeToFit
        maxFontSizeMultiplier={1.3}
      >
        {count}
      </Text>
      {actions.map((a) => (
        <Pressable
          key={a.icon}
          style={[
            styles.selBtn,
            { backgroundColor: a.danger ? theme.colors.danger : theme.colors.primary },
            a.disabled && { opacity: 0.4 },
          ]}
          onPress={a.onPress}
          disabled={a.disabled}
          accessibilityLabel={a.label}
          hitSlop={4}
        >
          <Ionicons name={a.icon} size={24} color="#FFF" />
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  column: { gap: 12, alignItems: 'center' },
  // 本文に浮かせていたボタンと同じ形（影つきの丸）・大きさは帯のボタン（48pt＝Safari と同じ）
  fab: {
    width: BAND_BUTTON_SIZE,
    height: BAND_BUTTON_SIZE,
    borderRadius: BAND_BUTTON_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.2,
    shadowRadius: 6,
  },
  // 選択モードのボタン（帯のボタンの大きさ）
  selBtn: { width: BAND_BUTTON_SIZE, height: BAND_BUTTON_SIZE, borderRadius: BAND_BUTTON_SIZE / 2, alignItems: 'center', justifyContent: 'center' },
});
