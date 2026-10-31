import type { ReactNode } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

/**
 * 帯の上の定位置に置くもの（戻る・閉じる・検索）の見た目の上端（画面の上端からの距離）。
 * 時刻・Wi-Fi が帯の上部に縦に並ぶので、Wi-Fi の下端から約 24pt 下に置く。iOS は時刻・Wi-Fi の位置を教えないので、
 * シミュレータの画面写真から測った決め打ち（2026-10-31・閉じた状態＝Wi-Fi の下端 約 148〜151pt／開いた横向き＝約 95〜98pt）。
 * Safari・設定・メモも同じ位置に「戻る」を置いている（閉じた状態の Safari・設定の「＜」の上端 約 174pt）。
 * ⚠️ 約 8pt では Wi-Fi に近すぎた（タブの検索で確認）
 */
const TOP_ITEM_TOP_PORTRAIT = 172;
const TOP_ITEM_TOP_LANDSCAPE = 119;

/**
 * iPhone Duo の縦の帯の中身の並べ方（061 Phase 4）。Safari・設定・メモと同じく
 * - `top`：帯の上の定位置（Wi-Fi の下）＝その画面から抜ける操作（＜ 戻る・✕ 閉じる。タブの4画面は戻るが無いので検索）
 * - `children`：帯の下寄せ＝主な操作（＋・保存・削除など）。上から順に縦に並べる
 *
 * `topOffset`：帯の入れ物が画面の上端からどれだけ下で始まるか。push 画面・入力画面は自前ヘッダーが入れ物の中にあるので 0、
 * タブは標準ヘッダーの下から始まるのでヘッダーの高さ（⚠️ 引かないと 80pt 下がる＝実際に踏んだ）。
 * 実際の位置を測る形（measureInWindow）にしないのは、入力画面がせり上がる途中の位置を拾うため。
 * `topVisualInset`：`top` の箱の上端から見た目の上端まで（白丸で囲わない検索アイコンは、48pt の押せる範囲の中央に小さく描くため）。
 * `bottomMargin`：下寄せの並びの下に空けるぶん（タブはカプセルが別の層で帯の下にあるので、その上に積む）。
 * 帯の外のタッチ・ボタンの無いところは下へ通す（box-none）。
 */
export function BandColumn({ top, topOffset = 0, topVisualInset = 0, bottomMargin = 0, children }: {
  top?: ReactNode;
  topOffset?: number;
  topVisualInset?: number;
  bottomMargin?: number;
  children?: ReactNode;
}) {
  const { width, height } = useWindowDimensions();
  const itemTop = width > height ? TOP_ITEM_TOP_LANDSCAPE : TOP_ITEM_TOP_PORTRAIT;
  const paddingTop = Math.max(0, itemTop - topOffset - topVisualInset);
  return (
    <View pointerEvents="box-none" style={styles.fill}>
      <View pointerEvents="box-none" style={{ paddingTop, alignItems: 'center' }}>{top}</View>
      <View pointerEvents="box-none" style={[styles.stack, { marginBottom: bottomMargin }]}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  // 帯の高さいっぱい（帯の入れ物は下寄せなので、上下に振り分けるために伸ばす）
  fill: { flex: 1, alignSelf: 'stretch', justifyContent: 'space-between' },
  stack: { gap: 12, alignItems: 'center' },
});
