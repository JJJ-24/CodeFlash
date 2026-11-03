import { useLayoutEffect } from 'react';
import { Platform, Pressable, useWindowDimensions } from 'react-native';
import { Ionicons, MaterialIcons } from '@expo/vector-icons';
import { useNavigation } from 'expo-router';
import { useLatestRef } from '@/hooks/useLatestRef';
import { HEADER_BUTTON_HIT_SLOP, HeaderTapToTop } from '@/components/HeaderTapToTop';
import { useBandContent, useVerticalBand } from '@/components/HorizontalSafeAreaLayout';
import { TabBandColumn, type TabBandButton } from '@/components/TabBand';
import { useTheme } from '@/lib/theme';
import { useHeaderSides } from '@/lib/useLockedTopInset';

/**
 * 標準ヘッダーが左右に足す余白（pt）。iOS で幅 414pt 以上（iPad・大きい iPhone）だと 5pt
 *（@react-navigation/elements の Header＝`IPAD_MINI_MEDIUM_WIDTH` 以上で `marginHorizontal: 5`）。
 * 自前ヘッダー（検索）のボタンは、この分を足して標準ヘッダーのタブとボタンの位置をそろえる。
 */
export function useStandardHeaderInset(): number {
  const { width } = useWindowDimensions();
  return Platform.OS === 'ios' && width >= 414 ? 5 : 0;
}

/**
 * 標準ヘッダー（4タブ）の右端にショートカット一覧ボタンを出す。
 * `onHeaderTap` を渡すと、ヘッダーの何も無いところのタップで呼ぶ（一覧の先頭へ戻す用。
 * 詳細は components/HeaderTapToTop.tsx）。背景に敷くのでボタンのタップでは呼ばれない。
 * ⚠️ 標準ヘッダーはタイトル・ボタンの箱が背景の兄弟なので、タイトルの Text に当たったタップは背景へ
 * 届かない＝タブのタイトルは app/(tabs)/_layout.tsx で pointerEvents="none" にしてある。
 * `onSearch` を渡すと左端に検索ボタンを出す（どのタブからも同じ場所で検索へ）。
 *
 * iPhone Duo の縦の帯があるとき（閉じた状態・開いた横向き）は、検索ボタンをヘッダーではなく帯の上（時刻・Wi-Fi の下）に出し、
 * `bandButtons`（ホームのタグ管理・＋）を帯のタブの上に積む（061 Phase 4＝右手の親指が届く場所へ）。
 * このとき呼び出し側は `bandButtons` に渡したボタンを本文に浮かせない（戻り値が true）。
 */
export function useShortcutsHeader(
  enabled: boolean,
  onPress: () => void,
  onHeaderTap?: () => void,
  onSearch?: () => void,
  bandButtons?: TabBandButton[],
): boolean {
  const navigation = useNavigation();
  const theme = useTheme();
  // 標準ヘッダーが足す余白（useStandardHeaderInset）を引いて、検索ボタンを左端から 16 にそろえる（自前ヘッダーのボタンと同じ位置）
  const headerInset = useStandardHeaderInset();
  // 左右の余白＝自前ヘッダーの `useHeaderHorizontal` と同じ値（普段は 8・iPhone Duo は左の角と右の時刻・Wi-Fi を空ける）。
  // 標準ヘッダーも左右の safe area を自分で避けるので、safe area の内側から測った値をそのまま使える
  const sides = useHeaderSides();
  // 毎レンダー新しい関数が来ても setOptions をやり直さないよう ref 経由で呼ぶ
  const headerTapRef = useLatestRef(onHeaderTap);
  const hasHeaderTap = onHeaderTap != null;
  const searchRef = useLatestRef(onSearch);
  const band = useVerticalBand();
  useBandContent(band ? <TabBandColumn onSearch={onSearch} buttons={bandButtons} /> : null);
  // 帯があるときはヘッダーに検索を出さない（帯に出す）
  const hasSearch = onSearch != null && band == null;

  useLayoutEffect(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (navigation as any).setOptions({
      headerRight: enabled ? () => (
        <Pressable onPress={onPress} hitSlop={HEADER_BUTTON_HIT_SLOP} style={{ paddingHorizontal: 8 }}>
          <MaterialIcons name="keyboard" size={22} color={theme.colors.primary} />
        </Pressable>
      ) : undefined,
      headerRightContainerStyle: enabled ? { paddingRight: sides.right } : undefined,
      // 外側 8＋ボタン 8＝左端から 16・アイコンは xxl
      headerLeft: hasSearch ? () => (
        <Pressable onPress={() => searchRef.current?.()} hitSlop={HEADER_BUTTON_HIT_SLOP} style={{ paddingHorizontal: 8 }}>
          <Ionicons name="search-outline" size={theme.fontSize.xxl} color={theme.colors.primary} />
        </Pressable>
      ) : undefined,
      headerLeftContainerStyle: hasSearch ? { paddingLeft: sides.left - headerInset } : undefined,
      headerBackground: hasHeaderTap
        ? ({ style }: { style: any }) => (
          <HeaderTapToTop style={[{ flex: 1 }, style]} onPress={() => headerTapRef.current?.()} />
        )
        : undefined,
    });
  }, [enabled, theme, onPress, navigation, hasHeaderTap, hasSearch, headerInset, sides, headerTapRef, searchRef]);
  return band != null;
}
