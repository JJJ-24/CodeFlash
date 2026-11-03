import { useState } from 'react';

/**
 * 値が null でない間はその値、null になったら**最後の null でない値**を返す。
 *
 * 閉じるフェードのあいだ中身を出し続けるために使う：モーダルを閉じる（state を null にする）と
 * フェードアウト中も描画は続くので、null をそのまま渡すと閉じかけで中身が空になって縮む
 * （`InfoModal` のタイトル・本文、統計の月のシートなど）。
 *
 * かつては `if (value) lastRef.current = value` とレンダー中に ref へ書いていたが、それは
 * React Compiler の lint（refs）に掛かるので、前の値を state に持つ形（React の推奨形）にした（062 Phase 5）。
 *
 * ⚠️ `value` は **state のように参照が安定した値**を渡す。毎レンダー作り直すオブジェクトを渡すと、
 *    `value !== last` が毎回成り立ってレンダーが止まらなくなる。
 */
export function useLastNonNull<T>(value: T | null): T | null {
  const [last, setLast] = useState<T | null>(value);
  if (value !== null && value !== last) setLast(value);
  return value ?? last;
}
