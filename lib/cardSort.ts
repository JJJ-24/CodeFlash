import type { CardSortOrder } from '@/store/settings';

type SortableCard = { deckId: string; sortOrder: number; createdAt: string };

/**
 * 「カードの並べ替え」の設定（手動・新しい順・古い順）の比較子。手動は null（呼び出し側の順＝sortOrder のまま）。
 *
 * ⚠️ **カード一覧（`app/deck/[id]/index.tsx`）・学習画面（`hooks/useStudySession.ts`）・検索の復習予定日（065）が
 * この1つを使う**＝複製すると片方だけ直して並びが食い違う。createdAt が同じとき（一括複製で同じミリ秒になる）の
 * tie-break（sortOrder）まで一致させないと、一覧と学習画面で並びが逆になる。
 */
export function cardSortComparator(order: CardSortOrder): ((a: SortableCard, b: SortableCard) => number) | null {
  if (order === 'newest') {
    return (a, b) => (b.createdAt > a.createdAt ? 1 : b.createdAt < a.createdAt ? -1 : 0) || b.sortOrder - a.sortOrder;
  }
  if (order === 'oldest') {
    return (a, b) => (a.createdAt > b.createdAt ? 1 : a.createdAt < b.createdAt ? -1 : 0) || a.sortOrder - b.sortOrder;
  }
  return null;
}

/**
 * 学習するときの順に並べる（065・検索の「復習予定日」）。デッキは `deckIdsInOrder` の順（学習タブと同じ＝
 * `sortDecks` に「デッキの並べ替え」の設定を渡した順）、デッキの中は「カードの並べ替え」の設定（手動＝sortOrder）。
 * 並びに無いデッキのカードは末尾（元の順のまま）。
 */
export function sortCardsForStudy<T extends SortableCard>(cards: T[], deckIdsInOrder: string[], order: CardSortOrder): T[] {
  const deckRank = new Map(deckIdsInOrder.map((id, i) => [id, i]));
  const within = cardSortComparator(order) ?? ((a: SortableCard, b: SortableCard) => a.sortOrder - b.sortOrder);
  return [...cards].sort((a, b) => {
    const ra = deckRank.get(a.deckId) ?? Number.MAX_SAFE_INTEGER;
    const rb = deckRank.get(b.deckId) ?? Number.MAX_SAFE_INTEGER;
    return ra - rb || within(a, b);
  });
}
