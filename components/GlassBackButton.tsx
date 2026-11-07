import { Ionicons } from '@expo/vector-icons';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { Pressable, StyleSheet, type Insets, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '@/lib/theme';
import { useLockedHeaderHeights } from '@/lib/useLockedTopInset';

/** 左下の戻るボタンの青の濃さ（16進の不透明度＝`72` で約45%。`66`＝40%・`80`＝50%）。上げるほど透けなくなる */
const FAB_TINT_ALPHA = '72';

/** ヘッダーの丸枠と ＜ の大きさ。行に余裕がある iPad・Duo（行 50・64pt）／iPhone（行 38.67〜44pt） */
const HEADER_BUTTON_WIDE = { size: 38, icon: 26 };
const HEADER_BUTTON_NARROW = { size: 32, icon: 22 };

/**
 * 自前ヘッダーの左上の戻るボタン（iOS 26 以降は Liquid Glass・それより前は背景なし）。
 * ⚠️ ネイティブの戻るボタンにはしない（Stack の標準ヘッダーは高さを指定できず、余白のタップも取れない）。見た目だけ本物のガラスにしている。
 * ⚠️ iPhone の行は Dynamic Island 搭載機で 38.67pt（`getDefaultHeaderHeight` の補正）＝38pt の丸だと上下が 0.33pt しか空かず、学習画面では進捗バーに付く。
 * 高さを変えて解決しない（タブの標準ヘッダーと下端が食い違う）。
 */
export function HeaderBackButton({ onPress }: { onPress: () => void }) {
  const theme = useTheme();
  const { content } = useLockedHeaderHeights();
  const { size, icon } = content > 44 ? HEADER_BUTTON_WIDE : HEADER_BUTTON_NARROW;
  const circle = { width: size, height: size, borderRadius: size / 2 };
  return (
    <Pressable onPress={onPress} style={[styles.header, circle]} hitSlop={6}>
      {isLiquidGlassAvailable() && (
        <GlassView isInteractive colorScheme={theme.dark ? 'dark' : 'light'} style={[StyleSheet.absoluteFill, circle]} />
      )}
      <Ionicons name="chevron-back" size={icon} color={theme.colors.text} />
    </Pressable>
  );
}

/**
 * 左下の丸い戻るボタン・Duo の帯の戻るボタン（青いガラス。iOS 26 より前は今までの青い丸）。
 * 位置と大きさは `style` で渡す（`styles.fab` など）。背景色は渡さない。`size` は角丸の計算に使う。
 */
export function BackFab({ style, onPress, hitSlop, size = 56, iconSize = 28 }: {
  style: StyleProp<ViewStyle>;
  onPress: () => void;
  hitSlop?: number | Insets;
  size?: number;
  iconSize?: number;
}) {
  const theme = useTheme();
  const glass = isLiquidGlassAvailable();
  return (
    <Pressable
      style={[style, glass ? styles.fabGlass : { backgroundColor: theme.colors.primary }]}
      onPress={onPress}
      hitSlop={hitSlop}
    >
      {glass && (
        <GlassView
          glassEffectStyle="clear"
          isInteractive
          tintColor={`${theme.colors.primary}${FAB_TINT_ALPHA}`}
          colorScheme={theme.dark ? 'dark' : 'light'}
          style={[StyleSheet.absoluteFill, { borderRadius: size / 2 }]}
        />
      )}
      <Ionicons name="chevron-back" size={iconSize} color="#FFF" />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: { alignItems: 'center', justifyContent: 'center' },
  // ガラスは自分で影を描くので FAB の影を消す
  fabGlass: { shadowOpacity: 0, elevation: 0 },
});
