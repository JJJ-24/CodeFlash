import { createContext, useContext, useLayoutEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { Platform, StyleSheet, View, type ViewStyle } from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaFrame, useSafeAreaInsets, type EdgeInsets } from 'react-native-safe-area-context';

import { useTheme } from '@/lib/theme';

/**
 * 各画面の中身を左右の safe area の内側に置く `screenLayout`（Stack・Tabs の両方に渡す）。
 * iPhone Duo の閉じた状態・開いた横向きでは右 84pt（カメラとステータスバーの帯）が報告される。
 *
 * ⚠️ JS で受け取った safe area の値で `padding` を付けない＝ネイティブの `SafeAreaView` で避ける。
 * JS の値は画面の大きさが変わってから少し遅れて届くので、開閉のたびにデッキの行や右下の＋ボタンが
 * 一瞬古い余白のまま描かれて動いて見えた（3〜4回に1回）。ネイティブなら同じコマで反映される。
 *
 * - Stack の `(tabs)` は包まない：タブの中身は Tabs の `screenLayout` が包む（標準ヘッダーとタブバーは
 *   自分で避けるので、`(tabs)` ごと包むと二重になる）。Tabs の `screenLayout` は標準ヘッダーの下の中身だけを包む
 * - 自前ヘッダーは中身の中にあるので、背景を端まで伸ばすのは `useLockedHeaderHeights().bleed` のまま
 * - **帯（左右の safe area）はヘッダーと同じ色（`chrome`＝本文の背景と同じ・061 Phase 3）で上から下まで塗る**：閉じた状態・開いた横向きでは時刻・Wi-Fi が
 *   帯の上部に縦に並び、Wi-Fi はヘッダー（80pt）より下まで来る（開いた横で約 100pt）。帯が本文の色だと、時刻・Wi-Fi が
 *   ヘッダーからはみ出して見えた。帯をヘッダーとつながる列にすれば、その中に収まって見える。
 *   塗るのはネイティブの `SafeAreaView` の背景（余白の部分）＝JS の値を使わないので開閉で揺れない。中身は `background` の View で包む
 * - **帯にボタンを置ける**（061 Phase 4）：画面の部品が `useBandContent(要素)` を呼ぶと、帯の下寄せに描く（Safari の閉じた状態と同じ）。
 *   帯があるか（`useVerticalBand()`）は JS の safe area で決めるので開閉の1〜2コマ後に切り替わる＝タブ（`BandTabBar`）と同じく
 *   閉じた状態と開いた横向きの両方で帯にし、切り替わるのは開いた縦向きとのあいだだけにする
 * - **全画面モーダル（`fullScreenModal`＝入力系の6画面）は自前の `SafeAreaProvider` で包む**：`SafeAreaView` も JS の
 *   `useSafeAreaInsets()` も、いちばん近い `SafeAreaProvider` の値を使う。アプリ全体の Provider は後ろの画面にあり、iOS は
 *   全画面モーダルを出すと後ろの画面をウィンドウから外すので、モーダルの中では値が 0 になったり（Duo で開いた直後に帯を避けず、
 *   ヘッダーの ✓ が時刻・Wi-Fi に潜った）、開閉・回転に追従しなくなったり（帯が消えても帯のボタンが残った）した
 */
export function horizontalSafeAreaLayout({ route, options, children }: { route: { name: string }; options?: object; children: ReactNode }): ReactElement {
  if (route.name === '(tabs)') return <>{children}</>;
  // Stack と Tabs の両方に渡すので options の型は共通の object で受ける（presentation は Stack にしか無い）
  if ((options as { presentation?: string } | undefined)?.presentation === 'fullScreenModal') {
    return (
      <ModalSafeAreaProvider>
        <HorizontalSafeArea>{children}</HorizontalSafeArea>
      </ModalSafeAreaProvider>
    );
  }
  return <HorizontalSafeArea>{children}</HorizontalSafeArea>;
}

/** モーダルの中で測り直す Provider。最初の値は外側の値を借りる（無いと測れるまで中身が描かれず、一瞬空になる） */
function ModalSafeAreaProvider({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const frame = useSafeAreaFrame();
  return <SafeAreaProvider initialMetrics={{ insets, frame }}>{children}</SafeAreaProvider>;
}

/** 帯の下端と画面の下端のあいだ（Safari の閉じた状態のカプセルと同じ約 32pt）。`BandTabBar` と共通 */
export const BAND_BOTTOM_GAP = 32;

/** 帯の中の丸いボタンの大きさ（Safari の閉じた状態の帯のボタンと同じ 48pt） */
export const BAND_BUTTON_SIZE = 48;

/**
 * 帯の中身を、帯の中央より本文の側へ寄せる量（pt）。iOS は時刻・Wi-Fi を帯の中央より約 6pt 本文の側に描き、
 * Safari も帯のボタンをその線にそろえている（閉じた状態の画面写真で、帯の中央 424pt・時刻/Wi-Fi/ボタンの中心 約 418pt）。
 * 中央のままだとボタンだけ時刻・Wi-Fi より右に見えた（2026-10-31）
 */
const BAND_INWARD_SHIFT = 6;

/** 帯の入れ物の左右の余白＝画面の端の側に `BAND_INWARD_SHIFT` の2倍を足して、中身の中心を本文の側へずらす。`BandTabBar` と共通 */
export function bandEdgePadding(side: 'left' | 'right') {
  return side === 'right' ? { paddingRight: BAND_INWARD_SHIFT * 2 } : { paddingLeft: BAND_INWARD_SHIFT * 2 };
}

export type VerticalBand = { side: 'left' | 'right'; width: number };

/** 縦の帯（iPhone Duo の閉じた状態・開いた横向き）。iPad ではなく、左右どちらかに safe area があるとき */
export function verticalBandOf(insets: EdgeInsets): VerticalBand | null {
  if ((Platform as any).isPad) return null;
  if (insets.right > 0) return { side: 'right', width: insets.right };
  if (insets.left > 0) return { side: 'left', width: insets.left };
  return null;
}

/**
 * RN `Modal`（シート・ダイアログ）の中身を本文と同じ幅に置くスタイル。Modal の暗い覆い（いちばん外の View）に当てる。
 * Modal は別のネイティブ画面でアプリ全体の `screenLayout` の外に出るので、そのままだと帯（時刻・Wi-Fi が縦に並ぶ）まで
 * 広がり、一覧のダイアログや下からのシートの右端が時刻・Wi-Fi に潜った（061 Phase 4）。覆いは帯まで暗くし、中身だけ帯を避ける。
 * 開閉・回転の途中で Modal を出すことは無いので JS の値で足りる（本文の `padding` に使わない理由＝遅れて揺れる、は当たらない）。
 * Provider の外（ルートのアラート）でも効くよう、帯の判定は Context ではなく safe area から直接行う
 */
export function useBandAvoidingStyle(): ViewStyle | undefined {
  const band = verticalBandOf(useSafeAreaInsets());
  if (!band) return undefined;
  return band.side === 'right' ? { paddingRight: band.width } : { paddingLeft: band.width };
}

type BandSlot ={ band: VerticalBand | null; setContent: (node: ReactNode) => void };
const BandSlotContext = createContext<BandSlot>({ band: null, setContent: () => {} });

/** この画面に縦の帯があるか（あれば帯の側と幅） */
export function useVerticalBand(): VerticalBand | null {
  return useContext(BandSlotContext).band;
}

/**
 * 帯の中に `node` を描く（帯が無いときは何もしない＝呼び出し側は本文に自分で描く）。
 * 1画面で1つだけ（後から呼んだものが勝つ）。`node` は毎回作り直してよい（帯の側だけが描き直される）。
 * `undefined` は「書かない」＝同じ画面の別の部品（例：選択モードの `BandSelectionBar`）に帯を譲る
 */
export function useBandContent(node: ReactNode | null | undefined) {
  const { band, setContent } = useContext(BandSlotContext);
  useLayoutEffect(() => {
    if (!band || node === undefined) return;
    setContent(node);
  });
  useLayoutEffect(() => {
    if (!band) return;
    return () => setContent(null);
  }, [band, setContent]);
}

/**
 * 帯の中身を JSX で差し込む部品（`useBandContent` の部品版）。早期 return のある画面で、帯に出すものが
 * 後から計算される値に依存するとき用（学習画面）。描画するものは無い。外れたら帯を空にする。
 */
export function BandContent({ children }: { children: ReactNode }) {
  useBandContent(children);
  return null;
}

function HorizontalSafeArea({ children }: { children: ReactNode }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  // 帯の側と幅が変わったときだけ差し替える＝Context の値を変えない（verticalBandOf は毎回新しいオブジェクトを返す）
  const nextBand = verticalBandOf(insets);
  const [band, setBand] = useState(nextBand);
  if (nextBand?.side !== band?.side || nextBand?.width !== band?.width) setBand(nextBand);
  const [content, setContent] = useState<ReactNode>(null);
  const slot = useMemo<BandSlot>(() => ({ band, setContent }), [band]);
  return (
    <BandSlotContext.Provider value={slot}>
      <SafeAreaView edges={['left', 'right']} style={[styles.fill, { backgroundColor: theme.colors.chrome }]}>
        <View style={[styles.fill, { backgroundColor: theme.colors.background }]}>{children}</View>
        {/* 帯の中のボタン。SafeAreaView の子の absolute は余白（帯）も含めた枠で位置が決まるので、端に寄せれば帯に入る */}
        {band && content != null && (
          <View
            pointerEvents="box-none"
            style={[styles.band, { width: band.width, [band.side]: 0, paddingBottom: Math.max(insets.bottom, BAND_BOTTOM_GAP) }, bandEdgePadding(band.side)]}
          >
            {content}
          </View>
        )}
      </SafeAreaView>
    </BandSlotContext.Provider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  band: { position: 'absolute', top: 0, bottom: 0, alignItems: 'center', justifyContent: 'flex-end' },
});
