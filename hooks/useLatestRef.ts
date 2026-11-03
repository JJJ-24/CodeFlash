import { useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * 最新の値を持つ ref を返す。キー・ジェスチャー・タイマー・effect のハンドラが、作られた時点ではなく**今の**値を
 * 読むためのもの（`const xRef = useRef(x); xRef.current = x;` と毎レンダーで書き写していた形の置き換え）。
 *
 * 書き写しは描画が確定した直後（`useLayoutEffect`）に行う。キーやタップは描画が確定した後に届き、ほかの effect
 * （`useEffect`・`useFocusEffect`）も layout effect の後に走るので、ハンドラが読む値は書き写していた頃と同じ。
 * レンダー中に ref へ書くのは React Compiler の lint（refs）に掛かる（062 Phase 5）。
 *
 * ⚠️ **レンダー中に `.current` を読む用途には使わない**＝書き写しが描画の後なので、1つ前の値が読める。
 *    子の描画（FlatList の renderItem など）から読むものも同じ（子の描画は親の layout effect より先に走る）。
 */
export function useLatestRef<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}
