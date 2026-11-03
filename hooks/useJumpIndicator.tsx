import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { MAX_FONT_MULTIPLIER, SHADOW, useTheme } from '@/lib/theme';

/** これより早く着いたら出さない（小さい一覧で一瞬光るのを防ぐ） */
const SHOW_DELAY_MS = 250;
/** 保険：万一「見えた」の知らせが来なくても、この時間で必ず消す */
const SAFETY_MS = 8000;

/** onViewableItemsChanged と組で渡す（RN は識別子が毎レンダー変わると警告するのでモジュール定数） */
const VIEWABILITY_CONFIG = { itemVisiblePercentThreshold: 10 };

/**
 * J/K の折り返し（フォーカスなし → 末尾）で遠くの行へスクロールする間、「末尾へ移動中…」を出して
 * 「固まったのではない・いずれ止まる」ことを伝える（カード一覧・検索の結果）。
 *
 * 仮想化の一覧は、まだ作っていない遠い行へ向かうとき途中の行を順に作りながら進むので、件数に比例して
 * 数秒かかる（カード一覧の 500 件で 2〜3 秒）。⚠️ 出すのは**末尾への折り返しだけ**：先頭へはオフセット 0 が
 * 正確に分かるので常に一瞬＝出すとスクロールのアニメーション中に一瞬ちらつくだけになる。
 *
 * 使い方：①一覧に `listProps` を渡す ②移動のたびに `cancel()`（目的地が変わる）③末尾への折り返しなら
 * `start(目的の行の key)`。目的の行が画面に見えたら自動で消える。すでに見えている行なら最初から出さない
 * （スクロールが動かず「見えた」の知らせも来ない＝消せないため）。
 */
export function useJumpIndicator() {
  const [visible, setVisible] = useState(false);
  const targetRef = useRef<string | null>(null);
  const showTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const safetyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 今画面に見えている行の key（出すかどうかの判定に使う） */
  const viewableRef = useRef<Set<string>>(new Set());

  const clearTimers = useCallback(() => {
    if (showTimerRef.current) { clearTimeout(showTimerRef.current); showTimerRef.current = null; }
    if (safetyTimerRef.current) { clearTimeout(safetyTimerRef.current); safetyTimerRef.current = null; }
  }, []);

  const cancel = useCallback(() => {
    clearTimers();
    targetRef.current = null;
    setVisible(false);
  }, [clearTimers]);

  const start = useCallback((targetKey: string) => {
    if (viewableRef.current.has(targetKey)) return;
    clearTimers();
    targetRef.current = targetKey;
    showTimerRef.current = setTimeout(() => {
      if (targetRef.current === targetKey) setVisible(true);
    }, SHOW_DELAY_MS);
    safetyTimerRef.current = setTimeout(cancel, SAFETY_MS);
  }, [clearTimers, cancel]);

  const onViewableItemsChanged = useCallback(({ viewableItems }: { viewableItems: { key: string }[] }) => {
    viewableRef.current = new Set(viewableItems.map((v) => v.key));
    const target = targetRef.current;
    if (target && viewableRef.current.has(target)) cancel();
  }, [cancel]);

  useEffect(() => clearTimers, [clearTimers]);

  return {
    visible,
    start,
    cancel,
    listProps: { onViewableItemsChanged, viewabilityConfig: VIEWABILITY_CONFIG },
  };
}

/**
 * 「末尾へ移動中…」の表示（一覧の上の中央）。配色はアーカイブのピル（`components/ArchivePill.tsx`）と同じ
 * テーマの反転（背景＝text 色／文字＝background 色）。⚠️ surface（白）にしない＝一覧の白いカードに埋もれて気づけない。
 */
export function JumpPill({ visible }: { visible: boolean }) {
  const theme = useTheme();
  const { t } = useTranslation();
  if (!visible) return null;
  return (
    <View pointerEvents="none" style={styles.overlay}>
      <View style={[styles.pill, { backgroundColor: theme.colors.text }]}>
        <ActivityIndicator size="small" color={theme.colors.background} />
        <Text
          style={{ color: theme.colors.background, fontSize: theme.fontSize.sm, fontWeight: '600' }}
          maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
        >
          {t('card.jumpingToBottom')}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, alignItems: 'center', justifyContent: 'center' },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    ...SHADOW.card,
  },
});
