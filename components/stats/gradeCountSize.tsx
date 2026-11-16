import { useState } from 'react';
import { StyleSheet, Text, useWindowDimensions, type LayoutChangeEvent } from 'react-native';

import { useMaxFontMultiplier, type AppTheme } from '@/lib/theme';
import { padScaleForWidth } from '@/lib/useResponsiveSize';

/**
 * 統計の評価の数字（ドーナツの再考・苦手・正解・即答〈・新規〉の枚数／カードの統計の評価ごとの回数）の大きさ。
 * **ドーナツとカードの統計で同じ計算**を使う＝どの画面でも同じ大きさ（2026-11-09）。
 *
 * 大きさ＝min(基準, 最大桁数が1マスに入る大きさ)。
 * - 基準＝23.5pt × アプリの文字サイズの倍率（小 20・中 23.5・大 28）× iOS の文字サイズの倍率（上限 `useMaxFontMultiplier().ui`）。
 *   窓幅では拡大しない（iPad も iPhone と同じ・2026-11-16 に 1.3 倍を外した＝ドーナツ中央の数字より大きく見えたため）。iOS の倍率は自前で掛ける（数字は `allowFontScaling={false}`）＝フィルターブロックの
 *   数字（`useBlockMetrics().valueSize`）と同じ。⚠️ 掛け忘れると iOS の文字サイズを変えても数字が変わらない
 * - 最大桁数は3桁未満でも3桁として数える＝2桁と3桁で大きさが変わらない。4桁以上を含むときだけ全マスが一緒に小さくなる
 * - **1マスの幅はいつも「5マスのとき」**（新規のマスがある並び）で計算する＝新規の無い4マスでも同じ大きさ。
 *   幅は画面の幅から出す（ドーナツ・カードの統計の白い枠の内側＝`statsPanelWidth` − 内側の余白 12×2）＝測った幅を使うと
 *   画面ごとに枠の余白が違うぶん大きさがずれる。iPhone の「大」はここで頭打ちになり「中」とほぼ同じになる（許容）
 * - ただし**実際のマスのほうが狭ければそちらに合わせる**（行の幅を測る `onRowLayout`）＝iPhone Duo の帯を避けたシートなど、
 *   画面の幅から出した枠より実際が狭いときに3桁が「3…」に省略されないように。ふつうは画面の幅から出した値のほうが狭く、大きさは変わらない
 * - 数字1文字の幅は実際に測る（`useDigitEm` の見えない「0000000000」）。⚠️ 見積もり（大きさ × 0.6〜0.62）にしない
 *   ＝太字の数字は実物のほうが広く、3桁が「3…」に省略された。測った幅にも 4% の余裕を足す
 * - ⚠️ マスごとに縮める（`adjustsFontSizeToFit`）に頼らない＝入らないマスだけ縮んで大きさが混ざる
 *
 * 呼び出し側は数字の `Text` に `allowFontScaling={false}` を付け、行の `gap` に `gradeCountGap(theme)`、行の `onLayout` に `onRowLayout` を使う。
 * `cellCount` はその行に実際に並ぶマスの数（ドーナツ＝新規があれば5・なければ4／カードの統計＝4）。
 */
export function useGradeCountFontSize(
  theme: AppTheme,
  values: number[],
  digitEm: number | null,
  cellCount: number,
): { fontSize: number; onRowLayout: (e: LayoutChangeEvent) => void } {
  const { width: screenWidth, fontScale } = useWindowDimensions();
  const maxFont = useMaxFontMultiplier();
  const [measuredRowWidth, setMeasuredRowWidth] = useState<number | null>(null);
  const gap = gradeCountGap(theme, screenWidth);
  const rowWidth = statsPanelWidth(screenWidth) - STATS_PANEL_PADDING_H * 2;
  const sharedCell = (rowWidth - gap * (GRADE_FIT_CELLS - 1)) / GRADE_FIT_CELLS;
  const actualCell = measuredRowWidth != null && cellCount > 0
    ? (measuredRowWidth - gap * (cellCount - 1)) / cellCount
    : Infinity;
  const cellWidth = Math.min(sharedCell, actualCell);
  const maxDigits = Math.max(3, ...values.map((v) => String(v).length));
  const base = 23.5 * theme.fontScale * Math.min(fontScale, maxFont.ui);
  return {
    fontSize: Math.min(base, cellWidth / ((digitEm ?? 0.7) * 1.04 * maxDigits)),
    onRowLayout: (e) => setMeasuredRowWidth(e.nativeEvent.layout.width),
  };
}

/**
 * ドーナツ・カードの統計の白い枠の幅＝画面の端から 16pt ずつ内側（学習の記録のシートと同じ）・最大 640（iPad）。
 * 2026-11-16 に 488 → 640 へ広げた＝iPad では左右がまだ空いていて、評価の数字が窮屈に見えた（iPhone は幅が足りず不変）。
 * かつては中身を画面の 92% に絞ってから 16 ずつ空けていて、白い枠の端が画面の端から約 32pt 内側にあった
 * ＝評価の1マスが狭く、iPhone では3桁の数字を大きくできなかった（2026-11-09 に広げた）
 */
export function statsPanelWidth(screenWidth: number): number {
  return Math.min(screenWidth - 32, 640);
}

/** 白い枠の内側の左右の余白（ドーナツ・カードの統計で共通） */
export const STATS_PANEL_PADDING_H = 12;

/** 大きさの計算に使うマスの数（新規のマスがある並び） */
const GRADE_FIT_CELLS = 5;

/**
 * 評価のマスの間隔（ドーナツ・カードの統計で共通＝大きさの計算と同じ値）。
 * 窓幅で iPad は約 2.2 倍へ補間（2026-11-16）＝枠を広げた iPad で評価の項目どうしの間を空ける。iPhone は不変。
 */
export function gradeCountGap(theme: AppTheme, screenWidth: number): number {
  const base = Math.max(8, Math.round(theme.fontSize.xs * 0.9));
  return Math.round(base * (1 + 1.2 * padScaleForWidth(screenWidth)));
}

/**
 * 数字1文字の実際の幅（大きさに対する比）を測る。返す `probe` を評価の行の中に置く（absolute・見えない・読み上げない）。
 * `style` には数字と同じ太さ・同じ桁幅の書体のスタイルを渡す。
 */
export function useDigitEm(style: object): { digitEm: number | null; probe: React.ReactNode } {
  const [digitEm, setDigitEm] = useState<number | null>(null);
  const probe = (
    <Text
      style={[style, styles.probe, { fontSize: PROBE_SIZE }]}
      allowFontScaling={false}
      numberOfLines={1}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={(e) => setDigitEm(e.nativeEvent.layout.width / (PROBE_SIZE * PROBE.length))}
    >
      {PROBE}
    </Text>
  );
  return { digitEm, probe };
}

/** 10桁×20pt ≈ 130pt＝評価の行の幅に収まる */
const PROBE = '0000000000';
const PROBE_SIZE = 20;

const styles = StyleSheet.create({
  probe: { position: 'absolute', opacity: 0, left: 0, top: 0 },
});
