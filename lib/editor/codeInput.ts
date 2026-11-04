// コードを入力する欄（本文・土台・初期化SQL）で共通の、文字列だけの処理。

export type CodeSelection = { start: number; end: number };

/**
 * iOS のスマート引用符（`"` → `“`）と Unicode の改行を、コードとして動く文字へ戻す。
 * ⚠️ `autoCorrect={false}` では止まらない。コードを入力する欄の onChangeText は必ずこれを通す。
 */
export function normalizeCodeText(text: string): string {
  return text
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2028\u2029]/g, '\n');
}

/**
 * 記号パレットの1回の入力。文字装飾と違い取り消しにはしない＝記号は文字そのもので、`f(g())`・`[[1, 2]]` のように重ねて使う。
 * - ペアの記号：選択を囲み、**選択を残す**（続けて押すと `((abc))`・別の記号で `[(abc)]`＝VS Code と同じ）。選択なしならペアの中へカーソル
 * - `:` `;`（閉じ記号なし）：ふつうのキー入力と同じく選択を置き換える
 */
export function applySymbol(content: string, sel: CodeSelection, open: string, close: string): { content: string; selection: CodeSelection } {
  const selected = close ? content.slice(sel.start, sel.end) : '';
  const start = sel.start + open.length;
  return {
    content: content.slice(0, sel.start) + open + selected + close + content.slice(sel.end),
    selection: { start, end: start + selected.length },
  };
}
