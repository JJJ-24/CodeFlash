import { FILTER_COLORS } from '@/lib/theme';

// 習熟度（％）の計算の定義元。統計タブのデッキ別習熟度の帯とカード統計（CardStatsSheet）が共用する。

/** FSRS の難易度から作った仮想 easeFactor（lib/fsrs.ts の difficultyToEaseFactor）の範囲 */
const EASE_MIN = 1.3;
const EASE_MAX = 3.0;

/** 易しさ：easeFactor（＝FSRS の難易度）を 0〜100% に直す（カード統計だけで使用。デッキ別習熟度は 2026-11-21 に安定度へ置き換えた） */
export function easeMasteryPercent(ease: number | null): number {
  if (ease == null) return 0;
  return Math.max(0, Math.min(100, Math.round(((ease - EASE_MIN) / (EASE_MAX - EASE_MIN)) * 100)));
}

/** 安定度の指標で 100% とみなす日数（安定度＝思い出せる確率が 90% に下がるまでの日数） */
export const STABILITY_FULL_DAYS = 365;

/**
 * 習熟度（デッキ別習熟度・カード統計の安定度）：安定度（日）を対数で 0〜100% に直す（1日＝0%・STABILITY_FULL_DAYS 以上＝100%）。
 * 難易度（易しさ）から置き換えた理由＝一度「再考」を付けたカードは「正解」「即答」を続けても難易度がほとんど戻らず、デッキの値が上がらなかった（2026-11-21）。
 * ⚠️ 一次式ではないので、デッキの値は「カードごとに％を出してから平均」にする（安定度を先に平均すると即答を続けた数枚に引っ張られる）。
 */
export function stabilityMasteryPercent(stabilityDays: number | null): number {
  if (stabilityDays == null || stabilityDays <= 1) return 0;
  return Math.min(100, Math.round((Math.log(stabilityDays) / Math.log(STABILITY_FULL_DAYS)) * 100));
}

/** 帯の色（デッキ別習熟度と共通） */
export function masteryColor(pct: number): string {
  if (pct >= 90) return '#1976D2';
  if (pct >= 70) return FILTER_COLORS.learned;
  if (pct >= 40) return '#FF9800';
  return '#E53935';
}
