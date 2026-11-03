import { useEffect, useRef, useState } from 'react';
import { Animated } from 'react-native';

/** 一覧が届かなくても、これだけ待ったら見せる（取れなかったときに開かないままにしない） */
const READY_TIMEOUT_MS = 300;
const FADE_MS = 150;

/**
 * 中身を非同期に読む中央ダイアログの「開くフェード」（読み上げの言語・声の一覧）。
 *
 * **中身が届いてからフェードインを始める**。開いた瞬間は一覧が空なので、そのまま見せると
 * タイトルと説明だけの小さい箱が画面の真ん中に一瞬出て、一覧が届いた瞬間に本来の大きさへ広がる
 * （「開くと一瞬ちらつく」の原因だった）。取り直しは数十ミリ秒で終わるので、待っても遅れは感じない。
 *
 * - 1回開くあいだにフェードを2度始めない（待ちの途中で一覧が届いても見え方が巻き戻らない）
 * - 閉じたら透明度を 0 に戻す（戻さないと、次に開いた最初の1コマが前回の透明度 1 のまま見える）
 * - フェードを JS でやる理由（Modal は `animationType="none"`）は CLAUDE.md の中央ダイアログの項
 */
export function useReadyFade(visible: boolean, ready: boolean): Animated.Value {
  // 一度だけ作る（useRef(...).current をレンダー中に読むと React Compiler の lint〈refs〉になる）
  const [fade] = useState(() => new Animated.Value(0));
  const startedRef = useRef(false);

  useEffect(() => {
    if (!visible) {
      startedRef.current = false;
      fade.setValue(0);
      return;
    }
    if (startedRef.current) return;
    const start = () => {
      if (startedRef.current) return;
      startedRef.current = true;
      Animated.timing(fade, { toValue: 1, duration: FADE_MS, useNativeDriver: true }).start();
    };
    if (ready) { start(); return; }
    const timer = setTimeout(start, READY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [visible, ready, fade]);

  return fade;
}
