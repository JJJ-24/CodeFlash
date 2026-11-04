import { useCallback, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { TextInputInstance } from 'react-native';

import { useLatestRef } from '@/hooks/useLatestRef';

/** コードブロックの記号ペア挿入ロジックを管理するフック */
export function useInsertPair(
  content: string,
  onContentChange: (text: string) => void,
  codeInputRef: RefObject<TextInputInstance | null>,
) {
  // 一度も編集していなければ末尾（テキストブロックと同じ。入力欄を作ったときの iOS のカーソルと一致する）
  const selectionRef = useRef<{ start: number; end: number }>({ start: content.length, end: content.length });
  const contentRef = useLatestRef(content);
  const insertTimeRef = useRef(0);
  const [selection, setSelection] = useState<{ start: number; end: number } | undefined>(undefined);

  const insertPair = useCallback((open: string, close: string) => {
    const { start, end } = selectionRef.current;
    const selected = content.slice(start, end);
    const newContent = content.slice(0, start) + open + selected + close + content.slice(end);
    const newCursor = start + open.length + selected.length;
    selectionRef.current = { start: newCursor, end: newCursor };
    insertTimeRef.current = Date.now();
    onContentChange(newContent);
    setSelection({ start: newCursor, end: newCursor });
    requestAnimationFrame(() => {
      codeInputRef.current?.focus();
      setSelection(undefined);
    });
  }, [content, onContentChange, codeInputRef]);

  const handleSelectionChange = useCallback(
    ({ nativeEvent }: { nativeEvent: { selection: { start: number; end: number } } }) => {
      if (Date.now() - insertTimeRef.current < 200) return;
      selectionRef.current = nativeEvent.selection;
    },
    [],
  );

  /** カーソル位置を置き直す（別の内容に入れ替わったとき＝学習画面は同じ部品を次のカードへ使い回す） */
  const initCursorPosition = useCallback((pos: number) => {
    selectionRef.current = { start: pos, end: pos };
  }, []);

  /** 編集を始めるとき、最後のカーソル位置（selectionRef）を選択として渡す。渡さないと入力欄はカーソルを末尾に置き、
   *  programmatic focus では onSelectionChange も来ないので、覚えている位置と画面が食い違う（記号が別の場所に入る）。
   *  ⚠️ **入力欄を作る前に**呼ぶ。戻り値はカーソルの位置（カーソル追従へ渡す）。 */
  const restoreSelection = useCallback(() => {
    const max = contentRef.current.length;
    const sel = { start: Math.min(selectionRef.current.start, max), end: Math.min(selectionRef.current.end, max) };
    selectionRef.current = sel;
    setSelection(sel);
    setTimeout(() => setSelection(undefined), 200);
    return sel;
  }, [contentRef]);

  return { insertPair, selection, handleSelectionChange, initCursorPosition, restoreSelection };
}
