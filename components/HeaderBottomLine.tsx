import { StyleSheet, View } from 'react-native';

import { useTheme } from '@/lib/theme';

/**
 * 自前ヘッダーの下端の細い線（本文との境目・061 Phase 3）。ヘッダーの背景の View の子に置く。
 * ⚠️ ヘッダーの View に `borderBottomWidth` を付けない＝枠線のぶん中の行（`position: 'absolute'`・`bottom: 0`）が
 * 上へずれ、標準ヘッダー（線は背景だけに付く）とボタンの位置が1ピクセル食い違う。重ねて描けば中身は動かない。
 */
export function HeaderBottomLine() {
  const theme = useTheme();
  return <View pointerEvents="none" style={[styles.line, { backgroundColor: theme.colors.chromeBorder }]} />;
}

const styles = StyleSheet.create({
  line: { position: 'absolute', left: 0, right: 0, bottom: 0, height: StyleSheet.hairlineWidth },
});
