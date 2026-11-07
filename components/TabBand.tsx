import { Ionicons } from '@expo/vector-icons';
import type { ComponentProps } from 'react';
import { Pressable, StyleSheet } from 'react-native';

import { BandColumn } from '@/components/BandColumn';
import { GlassFab } from '@/components/GlassBackButton';

import { bandTabCapsuleHeight } from '@/components/BandTabBar';
import { BAND_BUTTON_SIZE } from '@/components/HorizontalSafeAreaLayout';
import { useTheme } from '@/lib/theme';
import { useLockedHeaderHeights } from '@/lib/useLockedTopInset';

type IconName = ComponentProps<typeof Ionicons>['name'];

/** 帯に置くタブ画面固有のボタン（ホームのタグ管理・＋） */
export type TabBandButton = { icon: IconName; onPress: () => void; filled?: boolean; label?: string };

/** タブの数（`app/(tabs)/_layout.tsx` の4画面） */
const TAB_COUNT = 4;
/**
 * タブの左上（と Duo の帯）の検索アイコンの大きさ。文字サイズには連動させない＝ヘッダーの他のアイコン
 * （戻る・選択モード・学習画面の鉛筆など）がすべて固定なので、検索だけ「大」で膨らむと右側とそろわない。
 * 値は右上のキーボードのアイコンと同じ（虫眼鏡は描画枠いっぱいに描かれるので、☑・鉛筆の 26 と同じ値では大きく見えた）
 */
export const HEADER_SEARCH_ICON_SIZE = 22;
/** 検索ボタンのタップ領域（アイコンは中央） */
const SEARCH_HIT = 48;
/** タブのカプセルと、その上に積むボタンのあいだ */
const STACK_GAP = 16;

/**
 * iPhone Duo の縦の帯（閉じた状態・開いた横向き）に、タブ画面のボタンを並べる中身（061 Phase 4）。
 * 帯の下寄せにはタブのカプセル（`BandTabBar`＝別の層）があるので、
 * - 検索：帯の上の定位置（Wi-Fi の下＝push 画面の「＜」と同じ位置）＝ヘッダー左上の検索の代わり（右手の親指が届く。タブには戻るが無い）
 * - 画面固有のボタン（ホームのタグ管理・＋）：タブのカプセルの上に積む＝タブは4画面とも同じ位置のまま
 */
export function TabBandColumn({ onSearch, buttons }: { onSearch?: () => void; buttons?: TabBandButton[] }) {
  const theme = useTheme();
  const headerHeights = useLockedHeaderHeights();
  // ヘッダーの検索と同じ大きさ・色のアイコン（白丸で囲わない＝元のヘッダーの見た目のまま）
  const iconSize = HEADER_SEARCH_ICON_SIZE;
  return (
    <BandColumn
      topOffset={headerHeights.total}
      topVisualInset={(SEARCH_HIT - iconSize) / 2}
      bottomMargin={bandTabCapsuleHeight(TAB_COUNT) + STACK_GAP}
      top={onSearch && (
        <Pressable
          onPress={onSearch}
          hitSlop={6}
          accessibilityRole="button"
          style={({ pressed }) => [styles.search, pressed && { opacity: 0.5 }]}
        >
          <Ionicons name="search-outline" size={iconSize} color={theme.colors.primary} />
        </Pressable>
      )}
    >
      {buttons?.map((b) => (
        <GlassFab
          key={b.icon}
          onPress={b.onPress}
          hitSlop={6}
          accessibilityLabel={b.label}
          accessibilityRole="button"
          style={styles.fab}
          fallbackStyle={{ backgroundColor: b.filled ? theme.colors.primary : theme.colors.surface }}
          fallbackPressedOpacity={0.8}
          tint={b.filled ? theme.colors.primary : null}
          glassStyle="clear"
          size={BAND_BUTTON_SIZE}
        >
          <Ionicons name={b.icon} size={b.filled ? 26 : 22} color={b.filled ? '#FFF' : theme.colors.primary} />
        </GlassFab>
      ))}
    </BandColumn>
  );
}

const styles = StyleSheet.create({
  search: { width: SEARCH_HIT, height: SEARCH_HIT, alignItems: 'center', justifyContent: 'center' },
  // ホームの本文に浮かせていたボタンと同じ形（影つきの丸）・大きさは帯のボタン（48pt＝Safari と同じ）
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
});
