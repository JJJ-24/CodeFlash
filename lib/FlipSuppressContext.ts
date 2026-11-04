import { createContext, useContext, type MutableRefObject } from 'react';

/** 学習画面の J/K・Return・V を、選択中の Python ブロックの「デッキのページ」へ渡す窓口。行の外なら false を返す */
export interface PyPagesNav {
  /** 次（dir=1）／前（dir=-1）の止まり先へ。ブロックの外へ出るなら false */
  move: (dir: 1 | -1) => boolean;
  /** Return：見出し＝開閉・URL＝ページを見る。止まっていなければ false */
  enter: () => boolean;
  /** V：URL に止まっていればページを見る */
  view: () => boolean;
}

interface FlipSuppressContextValue {
  suppress: () => void;
  suppressedRef: MutableRefObject<boolean>;
  pyNavRef: MutableRefObject<PyPagesNav | null>;
  /** 画面上の位置（window 座標）が隠れていれば見える位置までカードをスクロールする */
  revealRect: (y: number, h: number) => void;
}

/** コードブロックのボタンなどインタラクティブ要素がタッチされたとき、
 *  カードのフリップを一時的に抑制するための Context */
export const FlipSuppressContext = createContext<FlipSuppressContextValue>({
  suppress: () => {},
  suppressedRef: { current: false },
  pyNavRef: { current: null },
  revealRect: () => {},
});

export function useFlipSuppress() {
  return useContext(FlipSuppressContext);
}
