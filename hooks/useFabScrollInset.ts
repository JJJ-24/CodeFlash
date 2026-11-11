import { useState } from "react";
import type { LayoutChangeEvent } from "react-native";

/**
 * 下に浮いているボタン（学習画面の読み上げ FAB）のぶん、スクロールの下端を伸ばす余白。
 * **中身の下端がボタンの位置まで来るときだけ**付ける。
 *
 * ⚠️ 常に付けると、画面に収まる短いカードまで余白のぶんスクロールできてしまう
 * （カード面の中身は `flexGrow: 1` で枠いっぱいの高さになり、そこへ `contentInset` が足されるため）。
 * ⚠️ 判定に `onContentSizeChange` の高さは使えない＝`flexGrow: 1` なので中身が短くても枠と同じ高さが返る。
 * 中身を包む View の下端（`y + height`）を測り、枠の下からボタンぶん上の線を越えるかで決める。
 *
 * 使い方：ScrollView に `{...scrollProps}`、中身を包む View に `onLayout={onContentLayout}`。
 */
export function useFabScrollInset(inset: number, enabled: boolean) {
  const [viewHeight, setViewHeight] = useState(0);
  const [contentBottom, setContentBottom] = useState(0);
  const reaches = viewHeight > 0 && contentBottom > viewHeight - inset;
  const value = enabled && reaches ? { bottom: inset } : undefined;
  return {
    scrollProps: {
      onLayout: (e: LayoutChangeEvent) => setViewHeight(e.nativeEvent.layout.height),
      contentInset: value,
      scrollIndicatorInsets: value,
    },
    onContentLayout: (e: LayoutChangeEvent) => {
      const { y, height } = e.nativeEvent.layout;
      setContentBottom(y + height);
    },
  };
}
