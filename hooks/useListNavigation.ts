import { useCallback, useRef, useState } from 'react';

export function useListNavigation<T>(items: T[], keyExtractor?: (item: T) => string) {
  // ID ベース追跡（keyExtractor あり）
  const focusedIdRef = useRef<string | null>(null);
  const [focusedId, setFocusedIdState] = useState<string | null>(null);
  // インデックスベース追跡（keyExtractor なし・後方互換）
  const [focusedIndexRaw, setFocusedIndexRaw] = useState<number | null>(null);
  const listRef = useRef<any>(null);

  // keyExtractor あり → ID から index を毎レンダーで導出（並び替え後も正しい位置を返す）
  const focusedIndex = keyExtractor
    ? (focusedId != null
        ? (() => { const i = items.findIndex(item => keyExtractor(item) === focusedId); return i === -1 ? null : i; })()
        : null)
    : focusedIndexRaw;

  const setFocusedIndex = useCallback((idx: number | null) => {
    if (keyExtractor) {
      const id = idx != null && items[idx] ? keyExtractor(items[idx]) : null;
      focusedIdRef.current = id;
      setFocusedIdState(id);
    } else {
      setFocusedIndexRaw(idx);
    }
  }, [keyExtractor, items]);

  // ID を直接指定してフォーカスする（keyExtractor 使用時のみ有効）。スクロールはしない。
  // 新規作成から戻った直後、まだ index 導出前でも id さえ分かればフォーカスできるようにする用途。
  const setFocusId = useCallback((id: string | null) => {
    focusedIdRef.current = id;
    setFocusedIdState(id);
  }, []);

  const moveFocus = useCallback((dir: 'next' | 'prev') => {
    // 一覧が空なら何もしない。⚠️ 外すと「0件目へ」と決めて 50ms 後に空の一覧へ scrollToIndex し、
    // `scrollToIndex out of range: item length 0` で落ちる（検索で文字が空のまま J を押すと起きていた）
    if (items.length === 0) return;
    if (keyExtractor) {
      // ref 経由で stale closure を回避しつつ現在の index を取得。
      // ⚠️ フォーカス中の行が一覧から外れた（検索の文字を変えた・フィルターを変えた）ときは -1 になる＝「フォーカスなし」
      //    として扱う（上の focusedIndex と同じ）。-1 のまま使うと K で -2 番目へ scrollToIndex して落ちていた
      const found = focusedIdRef.current
        ? items.findIndex(item => keyExtractor(item) === focusedIdRef.current)
        : -1;
      const currentIdx = found === -1 ? null : found;
      let next: number | null;
      if (dir === 'next') {
        next = currentIdx === null ? 0 : currentIdx === items.length - 1 ? null : currentIdx + 1;
      } else {
        next = currentIdx === null ? items.length - 1 : currentIdx === 0 ? null : currentIdx - 1;
      }
      if (next !== null) {
        setTimeout(() => {
          listRef.current?.scrollToIndex({ index: next as number, viewPosition: 0.5, animated: true });
        }, 50);
      }
      const newId = next != null && items[next] ? keyExtractor(items[next]) : null;
      focusedIdRef.current = newId;
      setFocusedIdState(newId);
    } else {
      // 後方互換: 元の実装
      setFocusedIndexRaw((prev) => {
        let next: number | null;
        if (dir === 'next') {
          next = prev === null ? 0 : prev === items.length - 1 ? null : prev + 1;
        } else {
          next = prev === null ? items.length - 1 : prev === 0 ? null : prev - 1;
        }
        if (next !== null) {
          setTimeout(() => {
            listRef.current?.scrollToIndex({ index: next as number, viewPosition: 0.5, animated: true });
          }, 50);
        }
        return next;
      });
    }
  }, [items, keyExtractor]);

  return { focusedIndex, setFocusedIndex, setFocusId, listRef, moveFocus };
}
