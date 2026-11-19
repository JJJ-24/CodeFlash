import { create } from 'zustand';

import type { SearchDateFilter } from '@/lib/database/cards';

/**
 * カード検索の直前の入力をセッション中だけ保持する（AsyncStorage には永続化しない）。
 * 検索画面を閉じて再度開いたときに、前回のキーワード・デッキ/タグ絞り込みを復元するために使う。
 * アプリを再起動すると初期化される。
 */
interface SearchSessionState {
  query: string;
  deckIds: string[];
  tagIds: string[];
  /** 日付の絞り込み（065：学習した日・復習予定日・作成日＋ローカル YYYY-MM-DD）。未指定は null。 */
  dateFilter: SearchDateFilter | null;
  setSearch: (s: { query: string; deckIds: string[]; tagIds: string[]; dateFilter: SearchDateFilter | null }) => void;
}

export const useSearchSessionStore = create<SearchSessionState>((set) => ({
  query: '',
  deckIds: [],
  tagIds: [],
  dateFilter: null,
  setSearch: ({ query, deckIds, tagIds, dateFilter }) => set({ query, deckIds, tagIds, dateFilter }),
}));
