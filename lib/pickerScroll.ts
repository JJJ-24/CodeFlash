export type RowLayout = { y: number; h: number };

/**
 * J/K でフォーカスした行へ送るスクロール位置（動かさなくてよければ null）。
 * **前後の1行まで見える位置へ送る**＝端の行に来てから動くと、次の項目が見えない。
 * 真ん中へ送る形にしないのは、小さいダイアログだと J のたびに動いて落ち着かないため。
 */
export function scrollTargetForRow(
  layouts: ReadonlyMap<number, RowLayout>,
  index: number,
  scrollY: number,
  viewportH: number,
  margin = 0,
): number | null {
  const row = layouts.get(index);
  if (!row) return null;
  const prev = layouts.get(index - 1) ?? row;
  const next = layouts.get(index + 1) ?? row;
  const top = prev.y - margin;
  const bottom = next.y + next.h + margin;
  if (top < scrollY) return Math.max(0, top);
  if (bottom > scrollY + viewportH) return bottom - viewportH;
  return null;
}
