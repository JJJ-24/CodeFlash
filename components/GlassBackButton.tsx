import { Ionicons } from '@expo/vector-icons';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import type { ComponentProps, ReactNode } from 'react';
import { Pressable, StyleSheet, type Insets, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '@/lib/theme';
import { useSettingsStore } from '@/store/settings';
import { useLockedHeaderHeights } from '@/lib/useLockedTopInset';

/** 色つきのガラスの濃さ（16進の不透明度＝`72` で約45%。`66`＝40%・`80`＝50%）。上げるほど透けなくなる */
export const FAB_TINT_ALPHA = '72';
/** 色なしのガラスに重ねる面の色（ライト＝白・ダーク＝濃いグレー。`neutralColor` で変えられる）の濃さ（`72` で約45%＝色つきと同じ）。上げるほど曇り、下げるほど透ける */
export const NEUTRAL_TINT_ALPHA = '72';

/**
 * ガラスにするか＝iOS 26 以降で、表示設定の「Liquid Glass」が ON のとき。OFF は iOS 26 より前と同じ今までの見た目。
 * ⚠️ ガラスを描くところは必ずこれを通す（`isLiquidGlassAvailable()` を直接見ると設定が効かない）
 */
export function useGlassEnabled(): boolean {
  const enabled = useSettingsStore((s) => s.liquidGlassEnabled);
  return enabled && isLiquidGlassAvailable();
}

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
  return <HeaderGlassButton icon="chevron-back" color={theme.colors.text} onPress={onPress} />;
}

/**
 * 自前ヘッダーの丸いボタン（左上の戻る・入力系の画面とシートの ✕・全画面プレビューの ✕ ‹）。色なしのガラス。大きさは iPhone 32pt・iPad と Duo 38pt。
 * 背景が暗いヘッダー（全画面プレビュー・ページを見る画面）は `scheme="dark"`。
 * iOS 26 より前はガラスなし（アイコンだけ＝今までの見た目）。
 * ⚠️ 入力系の画面の ✓ には使わない＝青いガラスは淡く見え、押せないボタンと間違えやすかった（2026-11-07）
 */
export function HeaderGlassButton({ icon, color, onPress, disabled, scheme }: {
  icon: ComponentProps<typeof Ionicons>['name'];
  color: string;
  onPress: () => void;
  disabled?: boolean;
  /** ガラスの明暗。既定はアプリのテーマに従う */
  scheme?: 'light' | 'dark';
}) {
  const theme = useTheme();
  const { content } = useLockedHeaderHeights();
  const { size, icon: iconSize } = content > 44 ? HEADER_BUTTON_WIDE : HEADER_BUTTON_NARROW;
  const circle = { width: size, height: size, borderRadius: size / 2 };
  const glass = useGlassEnabled();
  return (
    <Pressable onPress={onPress} disabled={disabled} style={[styles.header, circle]} hitSlop={6}>
      {glass && (
        <GlassView isInteractive colorScheme={scheme ?? (theme.dark ? 'dark' : 'light')} style={[StyleSheet.absoluteFill, circle]} />
      )}
      <Ionicons name={icon} size={iconSize} color={color} />
    </Pressable>
  );
}

/**
 * 浮いている丸いボタン（＋・タグ・学習画面の ◀ ▶ と読み上げ・左下の戻る）。iOS 26 以降は Liquid Glass。
 * - `tint` あり＝その色のガラス（青い丸の代わり・白いアイコン）／なし＝面の色をうっすら重ねたガラス（白い丸・枠つきの丸の代わり＝`NEUTRAL_TINT_ALPHA`）
 * - `fallbackStyle`＝iOS 26 より前の見た目（背景色・枠の色）。ガラスのときは使わない
 * - `style` の枠線と影はガラスのとき消す（ガラスが自分で縁と影を描く）。`size` は角丸の計算に使う
 */
export function GlassFab({ style, fallbackStyle, fallbackPressedOpacity, size = 56, tint, tintAlpha = FAB_TINT_ALPHA, neutralColor, glassStyle, children, ...rest }: {
  style: StyleProp<ViewStyle>;
  fallbackStyle?: StyleProp<ViewStyle>;
  /** iOS 26 より前に押している間の不透明度（ガラスは自分で押した見た目を出す） */
  fallbackPressedOpacity?: number;
  size?: number;
  tint?: string | null;
  tintAlpha?: string;
  /** 色なしのときに重ねる色（既定は面の色＝`theme.colors.surface`。学習画面はカードテーマのカードの色） */
  neutralColor?: string;
  /** ガラスの種類。既定は色つき＝clear（色がよく出る）・色なし＝regular。色の有無が切り替わるボタン（読み上げ）は固定する */
  glassStyle?: 'clear' | 'regular';
  children: ReactNode;
} & Omit<PressableProps, 'style' | 'children'>) {
  const theme = useTheme();
  const glass = useGlassEnabled();
  // 色なしでも面の色を重ねる＝青いガラスと透け具合をそろえる（`tintAlpha` は色つきのときだけ使う）
  const tintColor = tint ? `${tint}${tintAlpha}` : `${neutralColor ?? theme.colors.surface}${NEUTRAL_TINT_ALPHA}`;
  return (
    <Pressable
      style={({ pressed }) => [
        style,
        glass ? styles.fabGlass : fallbackStyle,
        !glass && pressed && fallbackPressedOpacity != null && { opacity: fallbackPressedOpacity },
      ]}
      {...rest}
    >
      {glass && (
        <GlassView
          glassEffectStyle={glassStyle ?? (tint ? 'clear' : 'regular')}
          isInteractive
          tintColor={tintColor}
          colorScheme={theme.dark ? 'dark' : 'light'}
          style={[StyleSheet.absoluteFill, { borderRadius: size / 2 }]}
        />
      )}
      {children}
    </Pressable>
  );
}

/**
 * 左下の丸い戻るボタン・Duo の帯の戻るボタン（青いガラス。iOS 26 より前は今までの青い丸）。
 * 位置と大きさは `style` で渡す（`styles.fab` など）。背景色は渡さない。
 */
export function BackFab({ style, onPress, hitSlop, size = 56, iconSize = 28 }: {
  style: StyleProp<ViewStyle>;
  onPress: () => void;
  hitSlop?: number | Insets;
  size?: number;
  iconSize?: number;
}) {
  const theme = useTheme();
  return (
    <GlassFab
      style={style}
      fallbackStyle={{ backgroundColor: theme.colors.primary }}
      tint={theme.colors.primary}
      size={size}
      onPress={onPress}
      hitSlop={hitSlop}
    >
      <Ionicons name="chevron-back" size={iconSize} color="#FFF" />
    </GlassFab>
  );
}

const styles = StyleSheet.create({
  header: { alignItems: 'center', justifyContent: 'center' },
  // ガラスは自分で縁と影を描くので FAB の枠線と影を消す
  fabGlass: { borderWidth: 0, shadowOpacity: 0, elevation: 0 },
});
