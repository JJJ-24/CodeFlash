import type { Block, CodeBlock, DeckStage } from '@/types';

interface CardContent {
  frontBlocks: Block[];
  backBlocks: Block[];
  memoBlocks: Block[];
  tagIds: string[];
}

/** 無いのと同じ意味の値（`false`・空文字）を持てる任意項目 */
const OPTIONAL_FIELDS = ['noDeckHtmlInit', 'noDeckSqlInit', 'previewInit', 'sqlInit', 'htmlInit'] as const;

/** 土台の選択を「実際に使う土台」でそろえる（未指定＝先頭。使わないブロックでは選択 id に意味が無い）。 */
function canonicalStage(off: boolean | undefined, selectedId: string | undefined, stages: DeckStage[]): string | undefined {
  return off ? undefined : selectedId ?? stages[0]?.id;
}

function canonicalBlock(block: Block, htmlStages: DeckStage[], sqlStages: DeckStage[]): unknown {
  if (block.type !== 'code') return block;
  const code: Partial<CodeBlock> = {
    ...block,
    deckStageId: canonicalStage(block.noDeckHtmlInit, block.deckStageId, htmlStages),
    deckSqlStageId: canonicalStage(block.noDeckSqlInit, block.deckSqlStageId, sqlStages),
  };
  for (const field of OPTIONAL_FIELDS) if (!code[field]) delete code[field];
  // 項目の並びもそろえる（編集で足した項目は後ろに付く）
  return Object.fromEntries(Object.entries(code).sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * カードの内容が**意味として**同じか（カード編集の「変更を破棄しますか？」を出すかの判定）。
 * 土台を切り替えて元へ戻すと、使う土台は同じなのに保存データの書き方が変わる（`deckStageId` 未指定 → 先頭の土台の id など）ので、
 * 文字列のままでは比べられない。⚠️ そろえるのは比較のときだけ＝保存するデータは変えない
 * （先頭を明示で選んだブロックの id を消すと、土台を並べ替えたときに別の土台へ乗り換えてしまう）。
 */
export function isSameCardContent(a: CardContent, b: CardContent, htmlStages: DeckStage[], sqlStages: DeckStage[]): boolean {
  const canonical = (data: CardContent) => JSON.stringify({
    front: data.frontBlocks.map((block) => canonicalBlock(block, htmlStages, sqlStages)),
    back: data.backBlocks.map((block) => canonicalBlock(block, htmlStages, sqlStages)),
    memo: data.memoBlocks.map((block) => canonicalBlock(block, htmlStages, sqlStages)),
    tagIds: data.tagIds,
  });
  return canonical(a) === canonical(b);
}
