import { Ionicons } from '@expo/vector-icons';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type ScrollViewInstance } from 'react-native';
import { constants as KeyCommand } from 'react-native-key-command';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useFocusEffect, useRouter } from 'expo-router';
import { HeaderGlassButton } from '@/components/GlassBackButton';
import { useLastNonNull } from '@/hooks/useLastNonNull';
import { useSafeScrollsToTop } from '@/lib/useSafeScrollsToTop';
import Svg, { Path, Circle, Text as SvgText } from 'react-native-svg';

import { monthLabel, weekdayLabels } from '@/lib/dateLabels';
import { centeredScrollY } from '@/lib/scrollCenter';
import { DONUT_CX, DONUT_CY, DONUT_INNER_R, DONUT_R, DONUT_SIZE, donutArcPath } from '@/lib/donut';
import { DECK_THEME_COLOR, resolveDeckIconColors } from '@/lib/deckIconColors';
import { scrollTargetForRow } from '@/lib/pickerScroll';
import { useTheme, type AppTheme, FILTER_COLORS, GRADE_COLORS, MAX_FONT_MULTIPLIER, SHADOW, themedFrameBorder } from '@/lib/theme';
import { useResponsiveSize } from '@/lib/useResponsiveSize';
import { useBlockMetrics } from '@/lib/blockMetrics';
import { useSettingsStore, GRADE_RANKING_PERIOD_DAYS, GRADE_RANKING_RATE_MIN_TOTAL } from '@/store/settings';
import type { InitialFilterPreference, GradeRankingPeriod } from '@/store/settings';
import type { SearchDateKind } from '@/lib/database/cards';
import { getAllDecks } from '@/lib/database/decks';
import { sortDecks } from '@/lib/sortDecks';
import {
  getAllGradeDistribution,
  getDailyReviewCounts,
  getDeckGradeDistribution,
  getDeckMasteryList,
  getContextTimeStats,
  type ContextTimeStats,
  getGradeLogTotals,
  getLearnedUnlearnedCount,
  getLifetimeStats,
  type LifetimeStats,
  getMonthlyReviewCountsByGrade,
  getPast7DaysReviewedCount,
  getPast7DaysStudyActivity,
  getStudyStreak,
  getTodayDueCount,
  getTodayReviewedCount,
  getTodayStudySummary,
  getGradeAvgResponseTimes,
  getTopCardsByGrade,
  type GradeRankingSortBy,
  getUpcomingSchedule,
} from '@/lib/database/reviews';
import { todayLocalRange } from '@/lib/database/utils';
import { CollapsibleSectionTitle } from '@/components/CollapsibleSectionTitle';
import ActivityHeatmap from '@/components/stats/ActivityHeatmap';
import { CardStatsSheet } from '@/components/stats/CardStatsSheet';
import { useBandAvoidingStyle } from '@/components/HorizontalSafeAreaLayout';
import { SheetModal } from '@/components/SheetModal';
import { gradeCountGap, statsPanelWidth, STATS_PANEL_PADDING_H, useDigitEm, useGradeCountFontSize } from '@/components/stats/gradeCountSize';
import { pickerStyles, usePickerSheetBottom } from '@/components/MultiSelectPickerModal';
import { LearningRecordSheet } from '@/components/stats/LearningRecordSheet';
import { STREAK_MEDALS, SURPRISE_STREAKS } from '@/lib/stats/badges';
import { InfoModal } from '@/components/InfoModal';
import { InfoContent } from '@/components/InfoContent';
import { localizeSections, ShortcutsModal } from '@/components/study/ShortcutsModal';
import { DoneFocusRing, useMultiSelectKeys } from '@/hooks/useMultiSelectKeys';
import { useShortcutsHeader } from '@/hooks/useShortcutsHeader';
import { useKeyCommands } from '@/lib/useKeyCommands';
import { EmptyState } from '@/components/EmptyState';
import { SwipeToDeleteRow } from '@/components/SwipeToDeleteRow';
import { getCardPreview } from '@/lib/cardPreview';
import { getPast7DaysCreatedCount, getTodayCreatedCount } from '@/lib/database/cards';
import { useProStore } from '@/store/pro';
import { useReviewStore } from '@/store/reviews';
import { useSyncStore } from '@/store/sync';
import type { Block, Deck } from '@/types';

// 統計は「共通」「評価別ランキング（Pro）」が同時表示のため 2 階層（グループ→カテゴリー）。
const STATS_SHORTCUT_GROUPS = [
  {
    titleKey: 'shortcut.sectionCommon',
    sections: [
      { titleKey: 'shortcut.catDisplay', items: [
        { key: '1–4', descKey: 'shortcut.cycleChart' },
        { key: 'G',   descKey: 'shortcut.heatmapModeToggle' },
      ] },
      { titleKey: 'shortcut.catFocus', items: [
        { key: 'J / K', descKey: 'shortcut.focusNextPrev' },
        { key: '⇧J / ⇧K', descKey: 'shortcut.sectionNextPrev' },
        { key: 'Return', descKey: 'shortcut.statsTitleToggle' },
        { key: 'Space', descKey: 'shortcut.openChart' },
      ] },
      { titleKey: 'shortcut.catNavigate', items: [
        { key: '⌘F', descKey: 'shortcut.searchCmd' },
        { key: 'Tab / ⇧Tab', descKey: 'shortcut.tabNextPrev' },
      ] },
      { titleKey: 'shortcut.catOther', items: [
        { key: 'ESC',  descKey: 'shortcut.esc' },
        { key: '?',    descKey: 'shortcut.showShortcuts' },
      ] },
    ],
  },
  {
    titleKey: 'shortcut.sectionGradeRanking',
    sections: [
      { titleKey: 'shortcut.catDisplay', items: [
        { key: '6–9',   descKey: 'shortcut.switchGrade', pro: true },
        { key: 'D',     descKey: 'shortcut.selectDeck', pro: true },
        { key: 'T',     descKey: 'shortcut.selectPeriod', pro: true },
        { key: 'M',     descKey: 'shortcut.toggleCountTime', pro: true },
        { key: 'F',     descKey: 'shortcut.toggleRecordableOnly', pro: true },
      ] },
      { titleKey: 'shortcut.catFocus', items: [
        { key: 'P',     descKey: 'shortcut.editFocusedItem', pro: true },
        { key: 'A',     descKey: 'shortcut.toggleCardStats', pro: true },
      ] },
      { titleKey: 'shortcut.catNavigate', items: [
        { key: 'Space', descKey: 'shortcut.startFocusedReview', pro: true },
        { key: '⇧Space', descKey: 'shortcut.startFocusedReviewFromFocus', pro: true },
      ] },
    ],
  },
];

const HEATMAP_WEEKS = 52; // 約1年分
const BAR_MAX_HEIGHT = 60;
// 046: 目標ラインの破線1本ぶんの長さと間隔。
const GOAL_DASH_W = 4;
const GOAL_DASH_GAP = 3;
const EASE_MIN = 1.3;
const EASE_MAX = 3.0;

type IoniconName = React.ComponentProps<typeof Ionicons>['name'];
type MedalInfo = { name: IoniconName ; color: string } | null;
function getStreakMedal(streak: number): MedalInfo {
  // サプライズアイコン（特定レンジの数日間だけ表示し、常設バッジを上書きする）。定義元は SURPRISE_STREAKS。
  for (const s of SURPRISE_STREAKS) {
    if (streak >= s.threshold && streak <= s.threshold + s.window) {
      return { name: s.icon as IoniconName, color: s.color };
    }
  }
  // 常設バッジ（学習の記録シートのバッジと共通の定義元＝STREAK_MEDALS）。閾値降順に最初に満たす段位。
  for (let i = STREAK_MEDALS.length - 1; i >= 0; i--) {
    if (streak >= STREAK_MEDALS[i].threshold) {
      return { name: STREAK_MEDALS[i].icon as IoniconName, color: STREAK_MEDALS[i].color };
    }
  }
  return null;
}

function masteryPercent(avgEase: number | null): number {
  if (avgEase == null) return 0;
  return Math.min(100, Math.round(((avgEase - EASE_MIN) / (EASE_MAX - EASE_MIN)) * 100));
}

function masteryColor(pct: number): string {
  if (pct >= 90) return '#1976D2';
  if (pct >= 70) return FILTER_COLORS.learned;
  if (pct >= 40) return '#FF9800';
  return '#E53935';
}

type ScheduleItem = { date: string; count: number };
type MonthlyGradeData = { month: string; again: number; hard: number; good: number; easy: number };
type MasteryItem = { deckId: string; avgEase: number | null; learnedCount: number; newCount: number };
type GradeCard = { cardId: string; deckId: string; deckName: string; frontContent: string; gradeCount: number; totalCount: number; avgResponseTimeMs: number | null; archived: boolean };
type GradeTotals = { again: number; hard: number; good: number; easy: number };
type GradeAvgTimes = { again: number | null; hard: number | null; good: number | null; easy: number | null };
type BlockKey = 'streak' | 'learned' | 'due' | 'new';
type GradeDistribution = { again: number; hard: number; normal: number; easy: number; unlearned: number };

// DB から一括取得する統計データ
interface StatsData {
  todayReviewed: number;
  todayDue: number;
  streak: number;
  learned: number;
  unlearned: number;
  todayCreated: number;
  schedule: ScheduleItem[];
  past7DaysReviewed: ScheduleItem[];
  past7DaysActivity: ScheduleItem[];
  past7DaysCreated: ScheduleItem[];
  deckMastery: MasteryItem[];
  decks: Deck[];
  heatmapData: { date: string; count: number }[];
  gradeTotals: GradeTotals;
  gradeAvgTimes: GradeAvgTimes;
  monthlyReviewed: MonthlyGradeData[];
}

const INITIAL_STATS: StatsData = {
  todayReviewed: 0,
  todayDue: 0,
  streak: 0,
  learned: 0,
  unlearned: 0,
  todayCreated: 0,
  schedule: [],
  past7DaysReviewed: [],
  past7DaysActivity: [],
  past7DaysCreated: [],
  deckMastery: [],
  decks: [],
  heatmapData: [],
  gradeTotals: { again: 0, hard: 0, good: 0, easy: 0 },
  gradeAvgTimes: { again: null, hard: null, good: null, easy: null },
  monthlyReviewed: [] as MonthlyGradeData[],
};

// ──────────────────────────────────────────────
// SVG Donut Chart
// ──────────────────────────────────────────────
type PieSlice = { value: number; color: string; label: string };

// 下段3項目（値・ラベル・単位）の差し替え用。未指定時は extraStats から既定の
// 正答率/学習日数/平均時間 を組み立てる（今日のサマリーは 正答率/初学/平均時間 を渡す）
type PieBottomStat = { value: string; label: string; unit: string };

function GradeDistPieChart({ dist, theme, extraStats, header, grayLabel, bottomStats }: {
  dist: GradeDistribution;
  theme: AppTheme;
  extraStats?: ContextTimeStats | null;
  header?: string;
  grayLabel?: string;
  bottomStats?: PieBottomStat[] | null;
}) {
  const { t } = useTranslation();
  // 評価の数字の大きさ＝カードの統計と同じ計算（components/stats/gradeCountSize.tsx に規則と経緯）
  const { digitEm, probe: digitProbe } = useDigitEm(pieStyles.gradeGridCount);
  const { fontSize: gradeCountFontSize, onRowLayout: onGradeRowLayout } = useGradeCountFontSize(
    theme, [dist.unlearned, dist.again, dist.hard, dist.normal, dist.easy], digitEm, dist.unlearned > 0 ? 5 : 4,
  );
  const { width: gradeScreenWidth } = useWindowDimensions();
  const gradeGap = gradeCountGap(theme, gradeScreenWidth);
  const total = dist.again + dist.hard + dist.normal + dist.easy + dist.unlearned;
  if (total === 0) return null;

  const learned = dist.again + dist.hard + dist.normal + dist.easy;
  const pct = total > 0 ? Math.round((learned / total) * 100) : 0;
  // 正答率＝(わかった+バッチリ)/学習済み（学習完了画面と定義を揃える）。
  const correctRate = learned > 0 ? Math.round(((dist.normal + dist.easy) / learned) * 100) : 0;

  // グレースライス＝既定は「新規（未習）」。今日のサマリーでは「復習（残り）」に差し替わる
  const graySliceLabel = grayLabel ?? t('common.new');
  // 凡例用（新規未習→再度→難しい→普通→簡単 の順）
  const slices: PieSlice[] = [
    ...(dist.unlearned > 0 ? [{ value: dist.unlearned, color: '#9E9E9E', label: graySliceLabel }] : []),
    { value: dist.again,     color: GRADE_COLORS.again, label: t('grade.again') },
    { value: dist.hard,      color: GRADE_COLORS.hard,  label: t('grade.hard') },
    { value: dist.normal,    color: GRADE_COLORS.good,  label: t('grade.good') },
    { value: dist.easy,      color: GRADE_COLORS.easy,  label: t('grade.easy') },
  ];
  // チャート描画用（12時から時計回りに 簡単→普通→難しい→再度→新規）
  const chartSlices: PieSlice[] = [
    { value: dist.easy,      color: GRADE_COLORS.easy,  label: t('grade.easy') },
    { value: dist.normal,    color: GRADE_COLORS.good,  label: t('grade.good') },
    { value: dist.hard,      color: GRADE_COLORS.hard,  label: t('grade.hard') },
    { value: dist.again,     color: GRADE_COLORS.again, label: t('grade.again') },
    { value: dist.unlearned, color: '#9E9E9E',           label: graySliceLabel },
  ];

  const bottomItems: PieBottomStat[] | null = bottomStats ?? (extraStats ? [
    { value: String(correctRate), label: t('stats.correctRate'), unit: t('stats.unitPercent') },
    { value: String(extraStats.studyDays), label: t('stats.studyDaysLabel'), unit: t('stats.unitDays') },
    { value: extraStats.avgTimeMs != null ? (extraStats.avgTimeMs / 1000).toFixed(1) : '-', label: t('stats.avgResponseTime'), unit: t('stats.unitSeconds') },
  ] : null);

  const maxLabelLen = Math.max(...slices.map(s => s.label.length));
  const gradeLabelFontSize = maxLabelLen >= 3 ? theme.fontSize.xs : theme.fontSize.sm;

  let cumDeg = 0;

  return (
    <View style={pieStyles.container}>
      {/* ヘッダー: 学習済み / トータル */}
      <Text style={[pieStyles.learnedHeader, { color: theme.colors.textSecondary, fontSize: theme.fontSize.lg }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
        {header ?? t('stats.learnedOf', { learned, count: total })}
      </Text>
      {/* ドーナツチャート */}
      <Svg width={DONUT_SIZE} height={DONUT_SIZE}>
        <Circle cx={DONUT_CX} cy={DONUT_CY} r={DONUT_R} fill={theme.colors.progressBg} />
        {chartSlices.filter((s) => s.value > 0).map((slice) => {
          const sweepDeg = (slice.value / total) * 360;
          const path = donutArcPath(cumDeg, cumDeg + sweepDeg);
          cumDeg += sweepDeg;
          return <Path key={slice.label} d={path} fill={slice.color} />;
        })}
        <Circle cx={DONUT_CX} cy={DONUT_CY} r={DONUT_INNER_R} fill={theme.colors.surface} />
        <SvgText x={DONUT_CX} y={DONUT_CY + 10} textAnchor="middle" fontSize={24} fontWeight="700" fill={theme.colors.text}>
          {pct}
        </SvgText>
      </Svg>
      {/* グレード別横並びグリッド */}
      <View style={[pieStyles.gradeGrid, { gap: gradeGap }]} onLayout={onGradeRowLayout}>
        {digitProbe}
        {slices.map((slice) => {
          const pct = Math.round((slice.value / total) * 100);
          return (
            <View key={slice.label} style={pieStyles.gradeGridItem}>
              <Text numberOfLines={1} style={[pieStyles.gradeGridCount, { color: slice.color, fontSize: gradeCountFontSize }]} allowFontScaling={false}>
                {slice.value}
              </Text>
              <Text numberOfLines={1} adjustsFontSizeToFit style={[pieStyles.gradeGridLabel, { color: theme.colors.textSecondary, fontSize: gradeLabelFontSize }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}>
                {slice.label}
              </Text>
              <Text numberOfLines={1} adjustsFontSizeToFit style={[pieStyles.gradeGridPct, { color: theme.colors.textSecondary, fontSize: gradeLabelFontSize }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                {pct}%
              </Text>
            </View>
          );
        })}
      </View>

      {/* 正答率・学習日数・平均時間（学習完了画面と同じ 値＋ラベル＋単位 の3項目レイアウト） */}
      {bottomItems && (
        <View style={pieStyles.statRow}>
          {bottomItems.map((item) => (
            <View key={item.label} style={pieStyles.statItem}>
              <Text style={[pieStyles.statValue, { color: theme.colors.text, fontSize: theme.fontSize.xl }]} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>{item.value}</Text>
              <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>{item.label}</Text>
              <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>{item.unit}</Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

const pieStyles = StyleSheet.create({
  container: { alignItems: 'center', gap: 16, paddingVertical: 8 },
  learnedHeader: { marginBottom: 4 },
  gradeGrid: { flexDirection: 'row', justifyContent: 'center', paddingTop: 4, paddingBottom: 4, alignSelf: 'center', width: '100%' },
  gradeGridItem: { flex: 1, alignItems: 'center', gap: 2 },
  gradeGridCount: { fontWeight: '700', fontVariant: ['tabular-nums'] },
  gradeGridLabel: { fontWeight: '600' },
  gradeGridPct: {},
  statRow: { flexDirection: 'row', justifyContent: 'space-around', alignSelf: 'center', width: '100%', paddingTop: 4 },
  statItem: { alignItems: 'center', gap: 2, flex: 1 },
  statValue: { fontWeight: '700', fontVariant: ['tabular-nums'] },
});

function BarChart({
  schedule,
  locale,
  theme,
  barColor,
  todayIsLast = false,
  goal,
  onSelectDate,
}: {
  schedule: ScheduleItem[];
  locale: string;
  theme: AppTheme;
  barColor?: string;
  todayIsLast?: boolean;
  /** 046: 1日の目標枚数。渡すと目標ラインを引き、スケールも目標を含めて取り直す。
   *  **「学習済み」ブロックのときだけ**渡す（他のブロックは棒の意味が違う）。 */
  goal?: number;
  /** 030: 棒をタップしたときにその日（ローカル YYYY-MM-DD）を渡す。
   *  **「学習済み」ブロックのときだけ**渡す（呼び出し側で判断する）。 */
  onSelectDate?: (date: string) => void;
}) {
  const labels = weekdayLabels(locale);
  const color = barColor ?? theme.colors.primary;
  // 目標ラインを枠内に収めるため、スケールは「週の最大」ではなく「週の最大と目標の大きいほう」。
  // ⚠️ 目標に大きく届いていない週は棒が全体的に低くなる（＝実際に届いていないことの表現）。
  const maxCount = Math.max(...schedule.map((s) => s.count), goal ?? 0, 1);

  const barCountH = Math.ceil(theme.fontSize.xs * 1.95);
  const barLabelH = Math.ceil(theme.fontSize.sm * 1.95);
  const chartH = BAR_MAX_HEIGHT + barCountH + barLabelH + 8;
  // 棒の下端は「曜日ラベルの高さ＋ gap 4」の位置（barCol は flex-end・gap 4 の縦積み）。
  // 目標ラインはそこから目標ぶんの高さだけ上に置く。
  const goalLineBottom = goal != null && goal > 0
    ? barLabelH + 4 + (goal / maxCount) * BAR_MAX_HEIGHT
    : null;
  const [chartW, setChartW] = useState(0);

  return (
    <View
      style={[styles.barChart, { height: chartH }]}
      // ⚠️ 目標ラインを引くときだけ onLayout を付ける、はダメ：目標を ON にしても
      //    View の大きさは変わらないので onLayout が発火せず、線が引かれないままになる。
      onLayout={(e) => { const w = e.nativeEvent.layout.width; setChartW((cur) => (cur === w ? cur : w)); }}
    >
      {schedule.map((item, i) => {
        const barH = Math.max((item.count / maxCount) * BAR_MAX_HEIGHT, item.count > 0 ? 4 : 0);
        const dayIndex = new Date(item.date + 'T00:00:00').getDay();
        const isToday = todayIsLast ? i === schedule.length - 1 : i === 0;

        const col = (
          <>
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit={!(Platform as any).isPad}
              style={[styles.barCount, { color: theme.colors.textSecondary, fontSize: theme.fontSize.xs, height: barCountH }]}
              maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
            >
              {item.count > 0 ? item.count : ''}
            </Text>
            <View style={[styles.bar, { height: barH, backgroundColor: color, opacity: isToday ? 1 : 0.35 }]} />
            <Text style={[styles.barLabel, { color: theme.colors.textTertiary, fontSize: theme.fontSize.sm, height: barLabelH }, isToday && { color }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
              {labels[dayIndex]}
            </Text>
          </>
        );

        // 030: 0枚の日は開いても空の結果にしかならないので、押下フィードバックごと出さない
        //（押せる見た目なのに何も起きない状態を作らない）。月別グラフと同じ流儀。
        return onSelectDate != null && item.count > 0 ? (
          <Pressable
            key={item.date}
            style={({ pressed }) => [styles.barCol, pressed && { opacity: 0.6 }]}
            onPress={() => onSelectDate(item.date)}
          >
            {col}
          </Pressable>
        ) : (
          <View key={item.date} style={styles.barCol}>{col}</View>
        );
      })}
      {/* 046: 目標ライン。**棒の手前**に引く（越えた/越えないが読めるように）。色は中立の
          textTertiary＝棒と同じ緑にすると沈むため。**線の上にラベルは重ねない**（1列 約27pt の
          棒に数字を重ねると窮屈）＝枚数はグラフの下の凡例（`goalLegend`）で示す。
          ⚠️ RN の `borderStyle:'dashed'` は iOS で辺ごとに幅が違うと実線で描かれることが
          あるので、短い矩形を並べて破線にする（プラットフォーム差が出ない）。 */}
      {goalLineBottom != null && chartW > 0 && (
        <View pointerEvents="none" style={[styles.goalLine, { bottom: goalLineBottom }]}>
          {Array.from({ length: Math.ceil(chartW / (GOAL_DASH_W + GOAL_DASH_GAP)) }).map((_, i) => (
            <View key={i} style={{ width: GOAL_DASH_W, height: 1, marginRight: GOAL_DASH_GAP, backgroundColor: theme.colors.textTertiary }} />
          ))}
        </View>
      )}
    </View>
  );
}

const MONTH_BAR_COL_W = 52;
const MONTH_GRADE_SEGMENTS: { key: keyof Omit<MonthlyGradeData, 'month'>; color: string }[] = [
  { key: 'again', color: GRADE_COLORS.again },
  { key: 'hard',  color: GRADE_COLORS.hard },
  { key: 'good',  color: GRADE_COLORS.good },
  { key: 'easy',  color: GRADE_COLORS.easy },
];

function MonthBarChart({
  data,
  theme,
  onSelectMonth,
}: {
  data: MonthlyGradeData[];
  theme: AppTheme;
  onSelectMonth?: (item: MonthlyGradeData, label: string) => void;
}) {
  const { i18n } = useTranslation();
  const scrollRef = useRef<ScrollViewInstance>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const maxTotal = Math.max(...data.map((d) => d.again + d.hard + d.good + d.easy), 1);
  const barCountH = Math.ceil(theme.fontSize.xs * 1.95);
  const barLabelH = Math.ceil(theme.fontSize.sm * 1.95);
  const chartH = BAR_MAX_HEIGHT + barCountH + barLabelH + 8;
  const isPad = (Platform as any).isPad;

  // iPad: 全12ヶ月が収まるなら均等拡大、収まらなければ固定幅でスクロール
  // iPhone: コンテナ幅 ÷ 6 で直近6ヶ月が常に画面に収まる
  const colW = isPad
    ? (containerWidth > 0 && containerWidth >= data.length * MONTH_BAR_COL_W
        ? containerWidth / data.length
        : MONTH_BAR_COL_W)
    : (containerWidth > 0 ? containerWidth / 6 : MONTH_BAR_COL_W);
  const innerWidth = colW * data.length;
  const scrollEnabled = containerWidth > 0 && innerWidth > containerWidth;

  useEffect(() => {
    if (scrollEnabled) {
      requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: false }));
    }
  }, [scrollEnabled]);

  return (
    <View onLayout={(e) => setContainerWidth(e.nativeEvent.layout.width)}>
      <ScrollView
        ref={scrollRef}
        horizontal
        scrollEnabled={scrollEnabled}
        showsHorizontalScrollIndicator={false}
        // ステータスバータップ（scrollsToTop）の候補から外す。横スクロールでも既定 true のままだと
        // 候補が複数になり、メイン ScrollView の「先頭へ戻る」が iOS に無効化されるため。
        scrollsToTop={false}
      >
        <View style={[styles.barChart, { height: chartH, width: innerWidth }]}>
          {data.map((item, i) => {
            const total = item.again + item.hard + item.good + item.easy;
            const barH = Math.max((total / maxTotal) * BAR_MAX_HEIGHT, total > 0 ? 4 : 0);
            const monthNum = parseInt(item.month.split('-')[1]);
            const label = monthLabel(i18n.language, monthNum - 1);
            const isCurrentMonth = i === data.length - 1;
            return (
              <Pressable
                key={item.month}
                style={({ pressed }) => [styles.barCol, { width: colW }, pressed && total > 0 && { opacity: 0.6 }]}
                onPress={() => { if (total > 0) onSelectMonth?.(item, label); }}
                disabled={!onSelectMonth || total === 0}
              >
                <Text style={[styles.barCount, { color: theme.colors.textSecondary, fontSize: theme.fontSize.xs, height: barCountH }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                  {total > 0 ? total : ''}
                </Text>
                {/* 積み上げバー: again が上、easy が下 */}
                <View style={{ height: barH, width: '60%', borderRadius: 4, overflow: 'hidden', opacity: isCurrentMonth ? 1 : 0.35 }}>
                  {MONTH_GRADE_SEGMENTS.map(({ key, color }) => {
                    const count = item[key];
                    if (count === 0 || total === 0) return null;
                    return (
                      <View key={key} style={{ flex: count, backgroundColor: color }} />
                    );
                  })}
                </View>
                <Text style={[styles.barLabel, { color: theme.colors.textTertiary, fontSize: theme.fontSize.sm, height: barLabelH }, isCurrentMonth && { color: theme.colors.primary }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </ScrollView>
    </View>
  );
}

function DeckMasteryRow({ deck, mastery, theme, onPress }: { deck: Deck; mastery: MasteryItem; theme: AppTheme; onPress: () => void }) {
  const { t } = useTranslation();
  const pct = masteryPercent(mastery.avgEase);
  const color = masteryColor(pct);

  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.masteryRow, pressed && { opacity: 0.7 }]}>
      <View style={styles.masteryHeader}>
        <View style={{ flexDirection: 'row', alignItems: 'center', flex: 1, gap: 6 }}>
          {deck.iconName && (
            <Ionicons
              name={deck.iconName as any}
              size={Math.round(16 * theme.fontScale)}
              color={resolveDeckIconColors(deck.colorHex, theme).color}
            />
          )}
          <Text style={[styles.masteryDeckName, { color: theme.colors.text, fontSize: theme.fontSize.md }]} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
            {deck.name}
          </Text>
        </View>
        <Text style={[styles.masteryPct, { color, fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>{pct}%</Text>
      </View>
      <View style={[styles.masteryBarBg, { backgroundColor: theme.colors.progressBg }]}>
        <View style={[styles.masteryBarFill, { width: `${pct}%`, backgroundColor: color }]} />
      </View>
      <Text style={[styles.masterySubLabel, { color: theme.colors.textTertiary, fontSize: theme.fontSize.xs }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}>
        {t('common.learned')}: {mastery.learnedCount}{'        '}{t('common.new')}: {mastery.newCount}
      </Text>
    </Pressable>
  );
}

function DonutSheet({
  visible,
  title,
  iconName,
  colorHex,
  dist,
  extraStats,
  header,
  grayLabel,
  bottomStats,
  emptyText,
  onClose,
  theme,
}: {
  visible: boolean;
  title: string;
  iconName?: string | null;
  colorHex?: string | null;
  dist: GradeDistribution | null;
  extraStats?: ContextTimeStats | null;
  header?: string;
  grayLabel?: string;
  bottomStats?: PieBottomStat[] | null;
  /** dist が全ゼロ（開けるがデータなし）のとき表示する文言。未指定なら何も出さない */
  emptyText?: string;
  onClose: () => void;
  theme: AppTheme;
}) {
  const { t } = useTranslation();
  const { height: screenHeight, width: screenWidth } = useWindowDimensions();
  // 白い枠の幅はカードの統計と同じ（statsPanelWidth＝画面の端から 16pt 内側・最大 640）＝iPad・Duo の横向きで端まで伸ばさない
  const panelMaxWidth = statsPanelWidth(screenWidth);
  const sheetY = useSharedValue(screenHeight);
  const overlayOpacity = useSharedValue(0);
  const bandAvoid = useBandAvoidingStyle();

  useEffect(() => {
    if (visible) {
      overlayOpacity.value = withTiming(1, { duration: 200 });
      sheetY.value = withTiming(0, { duration: 250 });
    } else {
      overlayOpacity.value = withTiming(0, { duration: 200 });
      sheetY.value = withTiming(screenHeight, { duration: 250 });
    }
  }, [visible, screenHeight, overlayOpacity, sheetY]);

  const sheetStyle = useAnimatedStyle(() => ({ transform: [{ translateY: sheetY.value }] }));
  const overlayStyle = useAnimatedStyle(() => ({ opacity: overlayOpacity.value }));

  return (
    <SheetModal visible={visible} closeMs={250} onRequestClose={onClose}>
    <View
      pointerEvents={visible ? 'box-none' : 'none'}
      style={[StyleSheet.absoluteFill, { justifyContent: 'flex-end' }, bandAvoid]}
    >
      <Animated.View style={[StyleSheet.absoluteFill, overlayStyle, { backgroundColor: 'rgba(0,0,0,0.4)' }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
      </Animated.View>
      {/* 学習の記録と同じ作り＝ヘッダーは chrome＋細い線・本文は background・グラフと数字は白い枠の中
          （評価の色の数字とドーナツの穴〈surface で塗る〉を、テーマの色の上に直接置かない） */}
      <Animated.View style={[sheetStyle, sheetStyles.sheet, { backgroundColor: theme.colors.background }]}>
        <View style={[sheetStyles.header, { justifyContent: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 48, backgroundColor: theme.colors.chrome, borderBottomColor: theme.colors.chromeBorder, borderBottomWidth: StyleSheet.hairlineWidth, borderTopLeftRadius: 16, borderTopRightRadius: 16, marginBottom: 12 }]}>
          {iconName && (
            <Ionicons name={iconName as any} size={Math.round(20 * theme.fontScale)} color={resolveDeckIconColors(colorHex ?? null, theme).color} />
          )}
          <Text style={[sheetStyles.title, { color: theme.colors.text, fontSize: theme.fontSize.lg, textAlign: 'center', flexShrink: 1 }]} numberOfLines={1} ellipsizeMode="tail" maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
            {title}
          </Text>
        </View>
        <View style={sheetStyles.closeBtn}>
          <HeaderGlassButton icon="close" color={theme.colors.textSecondary} onPress={onClose} />
        </View>
        <ScrollView style={sheetStyles.bodyScroll} contentContainerStyle={sheetStyles.body} showsVerticalScrollIndicator={false}>
          {dist ? (
            emptyText != null && dist.again + dist.hard + dist.normal + dist.easy + dist.unlearned === 0 ? (
              <Text style={{ color: theme.colors.textTertiary, textAlign: 'center', paddingVertical: 16 }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                {emptyText}
              </Text>
            ) : (
              <View style={[sheetStyles.panel, { backgroundColor: theme.colors.surface, maxWidth: panelMaxWidth }]}>
                <GradeDistPieChart dist={dist} theme={theme} extraStats={extraStats} header={header} grayLabel={grayLabel} bottomStats={bottomStats} />
              </View>
            )
          ) : (
            <Text style={{ color: theme.colors.textTertiary, textAlign: 'center', paddingVertical: 16 }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
              {t('common.loading')}
            </Text>
          )}
        </ScrollView>
      </Animated.View>
    </View>
    </SheetModal>
  );
}

const sheetStyles = StyleSheet.create({
  sheet: { borderTopLeftRadius: 16, borderTopRightRadius: 16, paddingBottom: 32, maxHeight: '70%' },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 14 },
  title: { fontWeight: '700' },
  // シートの ✕（ガラスの丸＝iPhone 32pt・iPad 38pt。右上に浮かせる）
  closeBtn: { position: 'absolute', top: 14, right: 16, zIndex: 1 },
  bodyScroll: { flexShrink: 1 },
  // ドーナツのシートの白い枠（学習の記録の数字の枠と同じ角丸）
  panel: { borderRadius: 12, paddingVertical: 8, paddingHorizontal: STATS_PANEL_PADDING_H, width: '100%', alignSelf: 'center' },
  body: { paddingHorizontal: 16, paddingBottom: 16 },
});

function DeckPickerSheet({
  visible,
  selectedIds,
  decks,
  onToggle,
  onClearAll,
  onClose,
  theme,
}: {
  visible: boolean;
  selectedIds: string[];
  decks: Deck[];
  onToggle: (id: string) => void;
  onClearAll: () => void;
  onClose: () => void;
  theme: AppTheme;
}) {
  const { t } = useTranslation();
  const { height: screenHeight } = useWindowDimensions();
  const sheetY = useSharedValue(screenHeight);
  const overlayOpacity = useSharedValue(0);
  const bandAvoid = useBandAvoidingStyle();
  // 見出し・✕・最大の高さ・下端の余白は検索／タグの選ぶシートと同じ（pickerStyles・usePickerSheetBottom）
  const sheetBottom = usePickerSheetBottom();

  useEffect(() => {
    if (visible) {
      overlayOpacity.value = withTiming(1, { duration: 200 });
      sheetY.value = withTiming(0, { duration: 250 });
    } else {
      overlayOpacity.value = withTiming(0, { duration: 200 });
      sheetY.value = withTiming(screenHeight, { duration: 250 });
    }
  }, [visible, screenHeight, overlayOpacity, sheetY]);

  const sheetStyle = useAnimatedStyle(() => ({ transform: [{ translateY: sheetY.value }] }));
  const overlayStyle = useAnimatedStyle(() => ({ opacity: overlayOpacity.value }));
  const allActive = selectedIds.length === 0;

  // キーボード操作（034・複数選択）：すべて(0) ＋ デッキ(1..n) → 最後に「完了」（`useMultiSelectKeys`）。
  const scrollRef = useRef<ScrollViewInstance>(null);
  const scrollYRef = useRef(0);
  const viewportHRef = useRef(0);
  const itemLayouts = useRef<Map<number, { y: number; h: number }>>(new Map());

  function ensureVisible(index: number) {
    const y = scrollTargetForRow(itemLayouts.current, index, scrollYRef.current, viewportHRef.current, 8);
    if (y !== null) scrollRef.current?.scrollTo({ y, animated: true });
  }
  const { focusedIndex, setFocusedIndex, doneFocused } = useMultiSelectKeys({
    visible,
    count: decks.length + 1,
    onActivate: (i) => {
      if (i === 0) { onClearAll(); return; }
      const deck = decks[i - 1];
      if (deck) onToggle(deck.id);
    },
    onClose,
    scrollTo: ensureVisible,
  });

  return (
    <SheetModal visible={visible} closeMs={250} onRequestClose={onClose}>
    <View
      pointerEvents={visible ? 'box-none' : 'none'}
      style={[StyleSheet.absoluteFill, { justifyContent: 'flex-end' }, bandAvoid]}
    >
      <Animated.View style={[StyleSheet.absoluteFill, overlayStyle, { backgroundColor: 'rgba(0,0,0,0.4)' }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
      </Animated.View>
      <Animated.View style={[sheetStyle, pickerStyles.sheet, sheetBottom, { backgroundColor: theme.colors.surface }]}>
        <Text style={[pickerStyles.title, { color: theme.colors.text, fontSize: theme.fontSize.lg }]} numberOfLines={1} ellipsizeMode="tail" maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
          {t('stats.gradeRankingDeckTitle')}
        </Text>
        <View style={pickerStyles.closeBtn}>
          <HeaderGlassButton icon="close" color={theme.colors.textSecondary} onPress={onClose} />
        </View>
        <ScrollView
          ref={scrollRef}
          onScroll={(e) => { scrollYRef.current = e.nativeEvent.contentOffset.y; }}
          onLayout={(e) => { viewportHRef.current = e.nativeEvent.layout.height; }}
          scrollEventThrottle={16}
          style={{ flexShrink: 1 }}
          contentContainerStyle={sheetStyles.body}
        >
          {/* すべてのデッキ */}
          <Pressable
            onLayout={(e) => { itemLayouts.current.set(0, { y: e.nativeEvent.layout.y, h: e.nativeEvent.layout.height }); }}
            onPress={() => { setFocusedIndex(0); onClearAll(); }}
            style={({ pressed }) => [
              {
                paddingVertical: 14,
                paddingHorizontal: 12,
                borderRadius: 8,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                backgroundColor: allActive ? theme.colors.primaryLight : 'transparent',
                borderWidth: 2,
                borderColor: focusedIndex === 0 ? theme.colors.primary : 'transparent',
              },
              pressed && !allActive && { backgroundColor: theme.colors.buttonBorder },
            ]}
          >
            <Text style={{ color: allActive ? theme.colors.primary : theme.colors.text, fontSize: theme.fontSize.md, fontWeight: allActive ? '600' : '400' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
              {t('stats.gradeRankingDeckAll')}
            </Text>
          </Pressable>
          {decks.map((deck, di) => {
            const isSelected = selectedIds.includes(deck.id);
            return (
              <Pressable
                key={deck.id}
                onLayout={(e) => { itemLayouts.current.set(di + 1, { y: e.nativeEvent.layout.y, h: e.nativeEvent.layout.height }); }}
                onPress={() => { setFocusedIndex(di + 1); onToggle(deck.id); }}
                style={({ pressed }) => [
                  {
                    paddingVertical: 14,
                    paddingHorizontal: 12,
                    borderRadius: 8,
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    backgroundColor: isSelected ? theme.colors.primaryLight : 'transparent',
                    borderWidth: 2,
                    borderColor: focusedIndex === di + 1 ? theme.colors.primary : 'transparent',
                  },
                  pressed && !isSelected && { backgroundColor: theme.colors.buttonBorder },
                ]}
              >
                {deck.iconName && (
                  <Ionicons
                    name={deck.iconName as any}
                    size={Math.round(18 * theme.fontScale)}
                    color={isSelected ? theme.colors.primary : resolveDeckIconColors(deck.colorHex, theme).color}
                    style={{ marginRight: 10 }}
                  />
                )}
                <Text style={{ color: isSelected ? theme.colors.primary : theme.colors.text, fontSize: theme.fontSize.md, fontWeight: isSelected ? '600' : '400', flex: 1 }} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                  {deck.name}
                </Text>
                {isSelected && <Ionicons name="checkmark" size={20} color={theme.colors.primary} />}
              </Pressable>
            );
          })}
        </ScrollView>
        <Pressable
          style={[pickerStyles.cancel, { borderTopColor: theme.colors.border }]}
          onPress={onClose}
        >
          <Text style={{ color: theme.colors.primary, fontSize: theme.fontSize.md, fontWeight: '600' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
            {t('common.done')}
          </Text>
          <DoneFocusRing visible={doneFocused} />
        </Pressable>
      </Animated.View>
    </View>
    </SheetModal>
  );
}

function PeriodPickerSheet({
  visible,
  value,
  onSelect,
  onClose,
  theme,
}: {
  visible: boolean;
  value: GradeRankingPeriod;
  onSelect: (v: GradeRankingPeriod) => void;
  onClose: () => void;
  theme: AppTheme;
}) {
  const { t } = useTranslation();
  const { height: screenHeight } = useWindowDimensions();
  const sheetY = useSharedValue(screenHeight);
  const overlayOpacity = useSharedValue(0);
  const bandAvoid = useBandAvoidingStyle();
  // 見出し・✕・最大の高さ・下端の余白は検索／タグの選ぶシートと同じ（pickerStyles・usePickerSheetBottom）
  const sheetBottom = usePickerSheetBottom();

  useEffect(() => {
    if (visible) {
      overlayOpacity.value = withTiming(1, { duration: 200 });
      sheetY.value = withTiming(0, { duration: 250 });
    } else {
      overlayOpacity.value = withTiming(0, { duration: 200 });
      sheetY.value = withTiming(screenHeight, { duration: 250 });
    }
  }, [visible, screenHeight, overlayOpacity, sheetY]);

  const sheetStyle = useAnimatedStyle(() => ({ transform: [{ translateY: sheetY.value }] }));
  const overlayStyle = useAnimatedStyle(() => ({ opacity: overlayOpacity.value }));

  const options: { key: GradeRankingPeriod; labelKey: string }[] = [
    { key: 'all', labelKey: 'stats.gradeRankingPeriodAll' },
    { key: '90d', labelKey: 'stats.gradeRankingPeriod90d' },
    { key: '30d', labelKey: 'stats.gradeRankingPeriod30d' },
    { key: '7d',  labelKey: 'stats.gradeRankingPeriod7d' },
  ];

  // キーボード操作（034・単一選択）：開いたとき現在値にフォーカス。J/K 移動、Space/Return で確定。
  // 開いた時点でフォーカスがあるので、ショートカット OFF では青枠を出さない（components/settings/pickerRow.tsx と同じ）
  const keyboardShortcutsEnabled = useSettingsStore((s) => s.keyboardShortcutsEnabled);
  const [focusedIndex, setFocusedIndex] = useState(0);
  // 062 Phase 4：effect で直すと描画の後に1コマ古い値が見える＋lint の set-state-in-effect。React の勧める「レンダー中に前の値と比べて直す」形
  const [prevVisible, setPrevVisible] = useState(false);
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) { const i = options.findIndex((o) => o.key === value); setFocusedIndex(i >= 0 ? i : 0); }
  }
  function move(dir: number) { setFocusedIndex((p) => (p + dir + options.length) % options.length); }
  function activateFocused() { const o = options[focusedIndex]; if (o) { onSelect(o.key); onClose(); } }
  useKeyCommands([
    { input: 'j', handler: () => { if (visible) move(1); } },
    { input: 'k', handler: () => { if (visible) move(-1); } },
    { input: ' ', handler: () => { if (visible) activateFocused(); } },
    { input: KeyCommand.keyInputEnter, handler: () => { if (visible) activateFocused(); } },
    { input: KeyCommand.keyInputEscape, handler: () => { if (visible) onClose(); } },
    ...(((Platform as any).isPad ? [] : [
      { input: KeyCommand.keyInputDownArrow, handler: () => { if (visible) move(1); } },
      { input: KeyCommand.keyInputUpArrow, handler: () => { if (visible) move(-1); } },
    ]) as { input: string; handler: () => void }[]),
  ], visible);

  return (
    <SheetModal visible={visible} closeMs={250} onRequestClose={onClose}>
    <View
      pointerEvents={visible ? 'box-none' : 'none'}
      style={[StyleSheet.absoluteFill, { justifyContent: 'flex-end' }, bandAvoid]}
    >
      <Animated.View style={[StyleSheet.absoluteFill, overlayStyle, { backgroundColor: 'rgba(0,0,0,0.4)' }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
      </Animated.View>
      <Animated.View style={[sheetStyle, pickerStyles.sheet, sheetBottom, { backgroundColor: theme.colors.surface }]}>
        <Text style={[pickerStyles.title, { color: theme.colors.text, fontSize: theme.fontSize.lg }]} numberOfLines={1} ellipsizeMode="tail" maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
          {t('stats.gradeRankingPeriodTitle')}
        </Text>
        <View style={pickerStyles.closeBtn}>
          <HeaderGlassButton icon="close" color={theme.colors.textSecondary} onPress={onClose} />
        </View>
        <View style={sheetStyles.body}>
          {options.map((opt, oi) => {
            const isSelected = value === opt.key;
            return (
              <Pressable
                key={opt.key}
                onPress={() => { onSelect(opt.key); onClose(); }}
                style={({ pressed }) => [
                  {
                    paddingVertical: 14,
                    paddingHorizontal: 12,
                    borderRadius: 8,
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    backgroundColor: isSelected ? theme.colors.primaryLight : 'transparent',
                    borderWidth: 2,
                    borderColor: keyboardShortcutsEnabled && focusedIndex === oi ? theme.colors.primary : 'transparent',
                  },
                  pressed && !isSelected && { backgroundColor: theme.colors.buttonBorder },
                ]}
              >
                <Text style={{ color: isSelected ? theme.colors.primary : theme.colors.text, fontSize: theme.fontSize.md, fontWeight: isSelected ? '600' : '400' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                  {t(opt.labelKey)}
                </Text>
                {isSelected && (
                  <Ionicons name="checkmark" size={20} color={theme.colors.primary} />
                )}
              </Pressable>
            );
          })}
        </View>
      </Animated.View>
    </View>
    </SheetModal>
  );
}

/** GradeRankingPeriod から since の ISO 文字列を計算（'all' のときは undefined） */
function periodToSince(period: GradeRankingPeriod): string | undefined {
  const days = GRADE_RANKING_PERIOD_DAYS[period];
  if (days == null) return undefined;
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString();
}

/** Date をローカル YYYY-MM-DD 文字列に変換 */
function toLocalDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 過去12ヶ月分をグレード別に昇順で埋める（欠落月は各 grade 0） */
function fillPast12MonthsByGrade(rows: MonthlyGradeData[]): MonthlyGradeData[] {
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() - (11 - i));
    const monthStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const found = rows.find((r) => r.month === monthStr);
    return found ?? { month: monthStr, again: 0, hard: 0, good: 0, easy: 0 };
  });
}

/** 過去7日分を昇順で埋める（欠落日は count: 0、今日が最後） */
function fillPast7Days(rows: ScheduleItem[]): ScheduleItem[] {
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - (6 - i));
    const dateStr = toLocalDateStr(d);
    const found = rows.find((r) => r.date === dateStr);
    return { date: dateStr, count: found?.count ?? 0 };
  });
}

// フォーカス対象（ヌルサイクル）
type FocusedItem =
  | null
  // 7日間の棒グラフ（065 Phase 4・連続のブロックでは押せる棒が無いので止まらない）
  | { kind: 'chart' }
  | { kind: 'heatmap' }
  | { kind: 'today' }
  | { kind: 'total' }
  | { kind: 'deck'; idx: number }
  | { kind: 'monthly' }
  | { kind: 'card'; idx: number }
  // セクションの見出し（⇧J/⇧K の行き先・Return で開閉。J/K が止まるのは畳んでいる見出しだけ）
  | { kind: 'title'; id: StatsSectionId };

/** 折りたためるセクション（画面の上から順） */
type StatsSectionId = 'chart' | 'heatmap' | 'today' | 'total' | 'mastery' | 'pro';

/** 見出しへフォーカスを送るときに見せる高さ（見出しの行＋少し） */
const TITLE_EXTENT_H = 44;

function isSameItem(a: FocusedItem, b: FocusedItem): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind !== b.kind) return false;
  if (a.kind === 'chart' || a.kind === 'heatmap' || a.kind === 'today' || a.kind === 'total' || a.kind === 'monthly') return true;
  if (a.kind === 'title') return a.id === (b as { id: StatsSectionId }).id;
  return a.idx === (b as { idx: number }).idx;
}

export default function StatsScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const rs = useResponsiveSize();
  const bm = useBlockMetrics();
  const { initialFilterPreference, keyboardShortcutsEnabled, gradeRankingSortBy, setGradeRankingSortBy, gradeRankingPeriod, setGradeRankingPeriod, gradeRankingDeckIds, setGradeRankingDeckIds, gradeRankingRecordableOnly, setGradeRankingRecordableOnly, deckSortOrder, statsCollapsedSections, toggleStatsSection, studyGoalEnabled, studyGoalCount, heatmapMode, setHeatmapMode } = useSettingsStore();
  const { isPro } = useProStore();
  const setStudyCardIds = useReviewStore((s) => s.setStudyCardIds);
  // ステータスバータップで先頭へ（iOS標準 scrollsToTop）。フォーカス中の画面のメイン
  // ScrollView だけ有効にする（有効候補が複数あると iOS が機能を無効化するため。
  // 画面内の横スクロール系＝月別グラフ・草グラフは個別に scrollsToTop={false} 済み）。
  // さらに iPadOS 26 はポップ遷移終了時に scrollsToTop を誤発火させる（下へスクロールした状態で
  // push 画面から戻ると一瞬ちらつく）ため、フォーカス直後 800ms も無効のままにする
  // （詳細は lib/useSafeScrollsToTop.ts）。
  const scrollsToTopArmed = useSafeScrollsToTop();
  const scrollViewRef = useRef<ScrollViewInstance>(null);
  const sectionOffsets = useRef<{
    chart: number;
    chartHeight: number;
    heatmap: number;
    heatmapHeight: number;
    today: number;
    todayHeight: number;
    total: number;
    totalHeight: number;
    mastery: number;
    masteryList: number;
    decks: number[];
    deckHeights: number[];
    proSection: number;
    monthly: number;
    /** 月別グラフの枠の下端（proSection の中の y）＝J/K で「見出し〜グラフ」を真ん中へ送るため */
    monthlyBottom: number;
    ranking: number;
    rankingHeight: number;
    rankingOuter: number;
    rankingInner: number;
  }>({ chart: 0, chartHeight: 0, heatmap: 0, heatmapHeight: 0, today: 0, todayHeight: 0, total: 0, totalHeight: 0, mastery: 0, masteryList: 0, decks: [], deckHeights: [], proSection: 0, monthly: 0, monthlyBottom: 0, ranking: 0, rankingHeight: 0, rankingOuter: 0, rankingInner: 0 });
  const pendingFocusRankingRef = useRef(false);
  const shouldScrollAfterLoadRef = useRef(false);
  const cardLayoutMap = useRef<Map<string, { y: number; h: number }>>(new Map());
  const scrollViewHeightRef = useRef(0);
  const contentHeightRef = useRef(0);
  const currentScrollYRef = useRef(0);

  const [selectedBlock, setSelectedBlock] = useState<BlockKey>('due');
  const [stats, setStats] = useState<StatsData>(INITIAL_STATS);
  const [focusedItem, setFocusedItem] = useState<FocusedItem>(null);
  const [activeSheet, setActiveSheet] = useState<null | 'today' | 'total' | number>(null);
  const [sheetDist, setSheetDist] = useState<GradeDistribution | null>(null);
  const [sheetTitle, setSheetTitle] = useState('');
  // ドーナツシートのタイトル横に出すデッキアイコン（「すべてのデッキ」のときは null）
  const [sheetIcon, setSheetIcon] = useState<{ iconName: string | null; colorHex: string | null } | null>(null);
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  const [selectedGradeBlock, setSelectedGradeBlock] = useState<0 | 1 | 2 | 3 | null>(null);
  const [gradeBlockCards, setGradeBlockCards] = useState<GradeCard[]>([]);
  const [gradeBlockLoading, setGradeBlockLoading] = useState(false);
  const [statsCardId, setStatsCardId] = useState<string | null>(null);
  const [periodPickerVisible, setPeriodPickerVisible] = useState(false);
  const [deckPickerVisible, setDeckPickerVisible] = useState(false);
  const [monthlySheetData, setMonthlySheetData] = useState<{ dist: GradeDistribution; title: string; extra: ContextTimeStats } | null>(null);
  // 閉じるスライドアウト（250ms）中に中身が空になって高さが潰れないよう直前内容を保持して渡す
  //（lastSectionInfoRef と同じパターン。今日/全体シートは state が残るため不要）。
  const lastMonthlySheet = useLastNonNull(monthlySheetData);
  // ドーナツ（全体/デッキ）に添える文脈別の学習日数・平均時間。
  const [sheetExtra, setSheetExtra] = useState<ContextTimeStats | null>(null);
  // 今日のサマリーシート専用（初学カード数・今日の平均回答時間）
  const [todaySheetStats, setTodaySheetStats] = useState<{ firstLearned: number; avgTimeMs: number | null } | null>(null);
  const [showDetailStatsInfo, setShowDetailStatsInfo] = useState(false);
  // 草グラフタップで開く「学習の記録」シート（最長連続・累計・バッジ）。開くときに生涯集計を取得。
  const [recordSheetVisible, setRecordSheetVisible] = useState(false);
  const [lifetimeStats, setLifetimeStats] = useState<LifetimeStats | null>(null);
  const openRecordSheet = useCallback(async () => {
    setLifetimeStats(null);
    setRecordSheetVisible(true);
    try {
      setLifetimeStats(await getLifetimeStats(db));
    } catch {
      // 取得失敗時はローディング表示のまま（閉じれば再取得できる）
    }
  }, [db, setRecordSheetVisible]);
  const [sectionInfoModal, setSectionInfoModal] = useState<{ title: string; message: React.ReactNode } | null>(null);
  // 閉じる（null）瞬間にフェード中の中身が空にならないよう、直前の内容を保持する。
  const lastSectionInfo = useLastNonNull(sectionInfoModal);
  const selectedGradeBlockRef = useRef<0 | 1 | 2 | 3 | null>(null);

  // 初期フィルターは「タブに入ったとき」に適用する設定であって、**自分が開いた子画面から
  // 戻ってきたとき**に適用するものではない（ユーザーはその場所を離れていない）。統計タブは
  // 検索・カード編集・学習セッション・Pro 案内へ push するので、そこへ出るときに印を付けて
  // 戻りの focus では上部ブロックを保つ（学習タブの `fromSessionRef` と同じ考え方）。
  // ⚠️ タブ切替の `router.navigate` には付けない＝そちらは「入り直し」なので再適用が正しい。
  // ⚠️ 使う場所（下の useShortcutsHeader など）より前で宣言する＝後ろで宣言して前の関数から参照すると、
  //    React Compiler がこのメモ化を保てない（062 Phase 2）
  const keepBlockRef = useRef(false);
  const pushChild = useCallback((href: Parameters<typeof router.push>[0]) => {
    keepBlockRef.current = true;
    router.push(href);
  }, [router]);

  // 検索は pushChild 経由（戻りで上部ブロックの初期値を当て直さない）
  useShortcutsHeader(keyboardShortcutsEnabled, () => setShowShortcutsModal(true), () =>
    scrollViewRef.current?.scrollTo({ y: 0, animated: true }), () => pushChild('/search'));
  const { todayReviewed, todayDue, streak, learned, unlearned, todayCreated,
          schedule, past7DaysReviewed, past7DaysActivity, past7DaysCreated,
          deckMastery, decks, heatmapData, gradeTotals, gradeAvgTimes, monthlyReviewed } = stats;

  // セクション折りたたみ（タイトル行タップ・永続化は useSettingsStore）
  const collapsedSet = useMemo(() => new Set(statsCollapsedSections), [statsCollapsedSections]);
  const isSectionCollapsed = (id: string) => collapsedSet.has(id);
  // 各セクションの ⓘ 説明の末尾に付ける折りたたみ操作の共通ヒント
  const collapseHint = '\n\n' + t('stats.sectionCollapseHint');

  // openSheet 内で参照するため useMemo で安定化
  const deckMap = useMemo(
    () => Object.fromEntries(decks.map((d) => [d.id, d])),
    [decks]
  );

  // ホームのデッキ並び順をデッキ選択シートに反映
  const sortedDecks = useMemo(() => sortDecks(decks, deckSortOrder), [decks, deckSortOrder]);

  // デッキ別習熟度もホームのデッキ並び順に合わせる（手動順=decks の配列順）
  const sortedDeckMastery = useMemo(() => {
    const masteryByDeckId = Object.fromEntries(deckMastery.map((m) => [m.deckId, m]));
    return sortedDecks.map((d) => masteryByDeckId[d.id]).filter((m): m is MasteryItem => m != null);
  }, [deckMastery, sortedDecks]);

  // 評価別ランキングの TOP10 取得は6箇所（初回読み込み・ブロック選択・表示モード循環・期間変更・
  // デッキ絞り込み・デッキ全解除・記録対象の絞り込み）から同じ引数で呼ぶので、設定の読み出しを
  // ここへまとめる。呼び出し側は「今まさに変えた値」だけを over で上書きする。
  // ⚠️ 条件を1つでも渡し忘れると「ボタンは ON なのに効いていない」状態になるため、
  //    getTopCardsByGrade を直接呼ばずこの関数を通すこと。
  const fetchRankingCards = useCallback((
    grade: 0 | 1 | 2 | 3,
    over: { sortBy?: GradeRankingSortBy; period?: GradeRankingPeriod; deckIds?: string[] } = {},
  ) => {
    const s = useSettingsStore.getState();
    const period = over.period ?? s.gradeRankingPeriod;
    const deckIds = over.deckIds ?? s.gradeRankingDeckIds;
    return getTopCardsByGrade(
      db,
      grade,
      10,
      over.sortBy ?? s.gradeRankingSortBy,
      periodToSince(period),
      deckIds.length > 0 ? deckIds : undefined,
      GRADE_RANKING_RATE_MIN_TOTAL[period],
      s.gradeRankingRecordableOnly,
    );
  }, [db]);

  // 評価4ブロックの集計。⚠️ **評価率モードだけ母集団が一覧と同じ**（期間内に min 回以上評価された
  // カード）になる＝全ログで数えると「数字はあるのにタップしても一覧が空」になるため。
  // ⚠️ モードで母集団が変わるので、表示モードを切り替えたときもここを取り直すこと。
  const fetchGradeTotals = useCallback((
    over: { sortBy?: GradeRankingSortBy; period?: GradeRankingPeriod; deckIds?: string[] } = {},
  ) => {
    const s = useSettingsStore.getState();
    const period = over.period ?? s.gradeRankingPeriod;
    const sortBy = over.sortBy ?? s.gradeRankingSortBy;
    const deckIds = over.deckIds ?? s.gradeRankingDeckIds;
    return getGradeLogTotals(
      db,
      periodToSince(period),
      deckIds.length > 0 ? deckIds : undefined,
      sortBy === 'rate' ? GRADE_RANKING_RATE_MIN_TOTAL[period] : undefined,
    );
  }, [db]);

  // ⚠️ async/await で書かない＝effect から呼ぶと、setState が await の後にあっても React Compiler の lint
  //    （set-state-in-effect）が「effect の中で同期的に setState」と誤検知する。.then の形なら警告にならない（062 Phase 4）
  const loadStats = useCallback(() => {
    const heatmapStart = new Date();
    heatmapStart.setDate(heatmapStart.getDate() - HEATMAP_WEEKS * 7);
    const heatmapStartStr = toLocalDateStr(heatmapStart);
    const since = periodToSince(useSettingsStore.getState().gradeRankingPeriod);
    const deckIdsFilter = useSettingsStore.getState().gradeRankingDeckIds.length > 0 ? useSettingsStore.getState().gradeRankingDeckIds : undefined;

    return Promise.all([
        getTodayReviewedCount(db),
        getTodayDueCount(db),
        getStudyStreak(db),
        getUpcomingSchedule(db),
        getLearnedUnlearnedCount(db),
        getDeckMasteryList(db),
        getAllDecks(db),
        getPast7DaysReviewedCount(db),
        getPast7DaysStudyActivity(db),
        getPast7DaysCreatedCount(db),
        getTodayCreatedCount(db),
        getDailyReviewCounts(db, heatmapStartStr),
        getMonthlyReviewCountsByGrade(db),
        fetchGradeTotals(),
        getGradeAvgResponseTimes(db, since, deckIdsFilter),
      ]).then(([reviewed, due, s, rawSchedule, counts, mastery, allDecks, rawReviewed, rawActivity, rawCreated, createdToday, rawHeatmap, rawMonthly, gradeTotalsData, gradeAvgTimesData]) => {
      // 今後7日分（今日が先頭）
      const filledSchedule: ScheduleItem[] = Array.from({ length: 7 }, (_, i) => {
        const d = new Date();
        d.setDate(d.getDate() + i);
        const dateStr = toLocalDateStr(d);
        const found = rawSchedule.find((r) => r.date === dateStr);
        return { date: dateStr, count: i === 0 ? due : (found?.count ?? 0) };
      });

      setStats({
        todayReviewed: reviewed,
        todayDue: due,
        streak: s,
        learned: counts.learned,
        unlearned: counts.unlearned,
        todayCreated: createdToday,
        schedule: filledSchedule,
        past7DaysReviewed: fillPast7Days(rawReviewed),
        past7DaysActivity: fillPast7Days(rawActivity),
        past7DaysCreated: fillPast7Days(rawCreated),
        deckMastery: mastery,
        decks: allDecks,
        heatmapData: rawHeatmap,
        gradeTotals: gradeTotalsData,
        gradeAvgTimes: gradeAvgTimesData,
        monthlyReviewed: fillPast12MonthsByGrade(rawMonthly),
      });
      if (selectedGradeBlockRef.current !== null) {
        return fetchRankingCards(selectedGradeBlockRef.current).then(setGradeBlockCards);
      }
      });
  }, [db, fetchGradeTotals, fetchRankingCards]);

  useFocusEffect(
    useCallback(() => {
      const blockMap: Record<InitialFilterPreference, BlockKey | null> = {
        all: 'streak', learned: 'learned', review: 'due', new: 'new', none: null,
      };
      const initial = blockMap[initialFilterPreference];
      if (initial !== null && !keepBlockRef.current) setSelectedBlock(initial);
      // ⚠️ 印は「保持」設定（initial === null）でも必ず戻す＝次のタブ切替まで残ると効かなくなる。
      keepBlockRef.current = false;
      loadStats();
    }, [initialFilterPreference, loadStats])
  );

  // 同期（ダウンロード）でローカルデータが入れ替わったら、フォーカス中でも統計を再読込する。
  const dataRevision = useSyncStore((s) => s.dataRevision);
  useEffect(() => {
    if (dataRevision === 0) return;
    loadStats();
  }, [dataRevision, loadStats]);

  // 画面に出ているセクション（上から順）。デッキ別習熟度はデッキが無いと出ない
  const visibleSections = useMemo<StatsSectionId[]>(
    () => ['chart', 'heatmap', 'today', 'total', ...(sortedDeckMastery.length > 0 ? ['mastery' as const] : []), 'pro'],
    [sortedDeckMastery.length],
  );

  /**
   * セクションごとの止まり先（見出し＋中身・上から順）。
   * J/K が止まるのは **`focusList`＝開いているセクションの中身と、畳んでいるセクションの見出し**だけ
   * （開いている見出しにも止めると、グラフを順に見ていく J/K の回数が見出しのぶん増える）。
   * 見出しには ⇧J/⇧K で行き、Return で開閉する。
   */
  const sectionStops = useMemo(() => visibleSections.map((id) => {
    const items: FocusedItem[] = [];
    if (!collapsedSet.has(id)) {
      // 棒グラフ：Return/Space で直近の0枚でない日を検索で開く。連続のブロックは棒を押せない（件数とそろわない）ので止めない
      if (id === 'chart' && selectedBlock !== 'streak') items.push({ kind: 'chart' });
      if (id === 'heatmap') items.push({ kind: 'heatmap' });
      if (id === 'today') items.push({ kind: 'today' });
      if (id === 'total') items.push({ kind: 'total' });
      if (id === 'mastery') items.push(...sortedDeckMastery.map((_, i) => ({ kind: 'deck' as const, idx: i })));
      if (id === 'pro' && isPro) {
        items.push({ kind: 'monthly' });
        if (selectedGradeBlock !== null) items.push(...gradeBlockCards.map((_, i) => ({ kind: 'card' as const, idx: i })));
      }
    }
    return { id, title: { kind: 'title', id } as FocusedItem, items };
  }), [visibleSections, sortedDeckMastery, isPro, selectedGradeBlock, gradeBlockCards, collapsedSet, selectedBlock]);

  // 見出しも含めた並び（J/K を見出しから進めるときの位置の基準）と、J/K の止まり先
  const allStops = useMemo(() => sectionStops.flatMap((sec) => [sec.title, ...sec.items]), [sectionStops]);
  const focusList = useMemo(
    () => sectionStops.flatMap((sec) => (collapsedSet.has(sec.id) ? [sec.title] : sec.items)),
    [sectionStops, collapsedSet],
  );

  /** フォーカス中の項目が属するセクションの位置（見出しでも中身でも） */
  function sectionIndexOf(item: FocusedItem): number {
    return sectionStops.findIndex((sec) => isSameItem(sec.title, item) || sec.items.some((it) => isSameItem(it, item)));
  }

  /**
   * ⇧J/⇧K：見出しから見出しへ（端では反対の端へ巡回＝学習設定と同じ）。
   * 中身にいるときの ⇧K は**そのセクションの見出し**へ（開いているセクションを畳むときの道）、⇧J は次の見出しへ。
   */
  function moveSection(dir: 'next' | 'prev') {
    const n = sectionStops.length;
    if (n === 0) return;
    const cur = focusedItem;
    const i = cur === null ? -1 : sectionIndexOf(cur);
    let target: number;
    if (i < 0) target = dir === 'next' ? 0 : n - 1;
    else if (cur?.kind === 'title') target = (i + (dir === 'next' ? 1 : -1) + n) % n;
    else target = dir === 'next' ? (i + 1) % n : i;
    const next = sectionStops[target].title;
    setFocusedItem(next);
    scrollToFocus(next);
  }

  function scrollToRankingTop() {
    const y = sectionOffsets.current.proSection + sectionOffsets.current.ranking;
    scrollViewRef.current?.scrollTo({ y: Math.max(y, 0), animated: true });
  }

  // キー操作の切替（D/T/M＝評価別ランキング・G＝草グラフ）用：対象のセクションが見えていないときだけ
  // そこへスクロールする。1〜4・6〜9 と同じ「効果が見える場所へ連れて行ってから効かせる」だが、既に見ている人を
  // 動かさない（展開したカード一覧の途中で M を押しても見出しへ引き戻さない）ため、見えていれば何もしない。
  // 「見えている」＝セクションの半分以上、または画面の半分以上を占めている。
  // ⚠️ 未計測（ビューポート高 0・セクション高 0）のときは動かさない＝従来どおりその場で効かせる。
  function isSectionInView(top: number, h: number) {
    const vh = scrollViewHeightRef.current;
    if (vh <= 0 || h <= 0) return true;
    const curY = currentScrollYRef.current;
    const visible = Math.min(top + h, curY + vh) - Math.max(top, curY);
    return visible >= Math.min(h, vh) / 2;
  }

  function scrollToRankingIfHidden() {
    const top = sectionOffsets.current.proSection + sectionOffsets.current.ranking;
    if (isSectionInView(top, sectionOffsets.current.rankingHeight)) return;
    scrollToRankingTop();
  }

  function scrollToHeatmapIfHidden() {
    const top = sectionOffsets.current.heatmap;
    if (isSectionInView(top, sectionOffsets.current.heatmapHeight)) return;
    scrollViewRef.current?.scrollTo({ y: Math.max(top, 0), animated: true });
  }

  /** ランキングのカード1枚の、スクロールの中身から見た位置 */
  function cardExtent(cardId: string): { y: number; h: number } | null {
    const layout = cardLayoutMap.current.get(cardId);
    if (!layout) return null;
    const o = sectionOffsets.current;
    return { y: o.proSection + o.ranking + o.rankingOuter + o.rankingInner + layout.y, h: layout.h };
  }

  /**
   * J/K の止まり先の、スクロールの中身から見た範囲。セクション（草グラフ・今日・全体・月別）は
   * **見出しから枠の下端まで**＝何のセクションか読める形で送る。
   */
  function focusExtent(item: FocusedItem): { y: number; h: number } | null {
    if (item === null) return null;
    const o = sectionOffsets.current;
    switch (item.kind) {
      case 'chart': return { y: o.chart, h: o.chartHeight };
      case 'heatmap': return { y: o.heatmap, h: o.heatmapHeight };
      case 'today': return { y: o.today, h: o.todayHeight };
      case 'total': return { y: o.total, h: o.totalHeight };
      case 'deck': return { y: o.mastery + o.masteryList + (o.decks[item.idx] ?? 0), h: o.deckHeights[item.idx] ?? 0 };
      case 'monthly': return { y: o.proSection + o.monthly, h: Math.max(0, o.monthlyBottom - o.monthly) };
      case 'card': {
        const card = gradeBlockCards[item.idx];
        return card ? cardExtent(card.cardId) : null;
      }
      case 'title': {
        // 見出しの行だけ（セクションの頭から見出し1行ぶん）
        const top = { chart: o.chart, heatmap: o.heatmap, today: o.today, total: o.total, mastery: o.mastery, pro: o.proSection }[item.id];
        return { y: top, h: TITLE_EXTENT_H };
      }
    }
  }

  // J/K のフォーカスを**画面の真ん中**へ送る（ホーム・カード一覧・設定と同じ＝`centeredScrollY`）。
  // 背の高いセクション（草グラフなど）は頭をそろえる。
  // ⚠️ 未計測（ビューポート高 0）のときは項目の頭へ送るだけにする。
  function scrollToFocus(item: FocusedItem) {
    const ext = focusExtent(item);
    const scroll = scrollViewRef.current;
    if (!ext || !scroll) return;
    const vh = scrollViewHeightRef.current;
    if (vh <= 0) {
      scroll.scrollTo({ y: Math.max(ext.y - 16, 0), animated: true });
      return;
    }
    const y = centeredScrollY(ext, vh, contentHeightRef.current, currentScrollYRef.current);
    if (y !== null) scroll.scrollTo({ y, animated: true });
  }

  /**
   * 065 Phase 4：棒グラフにフォーカスして Return/Space ＝**直近の0枚でない日**を検索で開く（決めたこと A）。
   * 済み・新規は今日から過去へ、復習は今日から先へ探す。7日間すべて0枚なら何もしない（0枚の棒は押せないのと同じ）。
   * 種類と日付の決め方は棒のタップ（`openBarDate`）と同じ。
   */
  function openNearestBarDate() {
    const kind: SearchDateKind | null =
      selectedBlock === 'learned' ? 'studied' : selectedBlock === 'due' ? 'due' : selectedBlock === 'new' ? 'created' : null;
    if (kind === null) return;
    // 済み・新規は古い日 → 今日の並び（末尾が今日）、復習は今日 → 6日後の並び（先頭が今日）
    const data = kind === 'studied' ? past7DaysReviewed : kind === 'created' ? past7DaysCreated : schedule;
    const ordered = kind === 'due' ? data : [...data].reverse();
    const hit = ordered.find((d) => d.count > 0);
    if (hit) pushChild({ pathname: '/search', params: { dateKind: kind, date: hit.date } });
  }

  function moveFocus(dir: 'next' | 'prev') {
    // グレード切替直後の bias：先頭/末尾のランキングカードへ
    if (pendingFocusRankingRef.current) {
      pendingFocusRankingRef.current = false;
      if (gradeBlockCards.length > 0) {
        const next: FocusedItem = { kind: 'card', idx: dir === 'next' ? 0 : gradeBlockCards.length - 1 };
        setFocusedItem(next);
        scrollToFocus(next);
        return;
      }
    }
    setFocusedItem((prev) => {
      let next: FocusedItem;
      if (prev === null) {
        next = (dir === 'next' ? focusList[0] : focusList[focusList.length - 1]) ?? null;
      } else {
        // 見出しも含めた並びで今の位置を探し、そこから J/K の止まり先まで進める
        // （⇧J で開いているセクションの見出しにいるときの J は、そのセクションの中身の先頭へ）
        const step = dir === 'next' ? 1 : -1;
        let i = allStops.findIndex((it) => isSameItem(it, prev));
        next = null;
        if (i >= 0) {
          for (i += step; i >= 0 && i < allStops.length; i += step) {
            const cand = allStops[i];
            if (focusList.some((it) => isSameItem(it, cand))) { next = cand; break; }
          }
        }
      }
      scrollToFocus(next);
      return next;
    });
  }

  // フォーカスが現在の focusList から外れた場合（例：グレード切替でカードリストが空になった等）にクリア
  // （062 Phase 4：effect で直すと描画の後に1コマ外れた項目が見える＋lint の set-state-in-effect。レンダー中に直す）
  if (focusedItem !== null && !allStops.some((it) => isSameItem(it, focusedItem))) setFocusedItem(null);

  function handleGradeKey(grade: 0 | 1 | 2 | 3) {
    if (!isPro) return;
    // 詳細統計セクションが折りたたみ中はランキングが不可視のため無効
    if (isSectionCollapsed('pro')) return;
    // 同じグレードを連打しても解除しない（1–4 キーと同じ idempotent な作り）。
    // タップ側のトグル動作は handleGradeBlockTap 側でそのまま維持。
    if (selectedGradeBlock !== grade) {
      handleGradeBlockTap(grade);
    }
    setFocusedItem(null);
    pendingFocusRankingRef.current = true;
    shouldScrollAfterLoadRef.current = true;
    // キャッシュ済みケース用に即時スクロール（measureLayout で最新位置を取得）
    scrollToRankingTop();
  }

  // カード読み込み完了後、ランキング位置に再スクロール（async ロードで高さが変わるため）
  useEffect(() => {
    if (shouldScrollAfterLoadRef.current && !gradeBlockLoading && selectedGradeBlock !== null) {
      shouldScrollAfterLoadRef.current = false;
      // レイアウト確定を待つため次フレームで実行
      requestAnimationFrame(() => scrollToRankingTop());
    }
  }, [gradeBlockLoading, gradeBlockCards, selectedGradeBlock]);

  const openSheet = useCallback(async (target: 'today' | 'total' | number) => {
    setActiveSheet(target);
    setSheetDist(null);
    setSheetExtra(null);
    setTodaySheetStats(null);
    if (target === 'today') {
      setSheetTitle(t('stats.todaySummary'));
      setSheetIcon(null);
      // 評価内訳は grade_logs ベース（アーカイブ除外なし＝032 の「過去実績は消さない」方針）。
      // 残り復習（グレースライス）は行と同じ todayDue（activeCardCond 適用）で、僅差は許容（docs/037）
      const [totals, summary] = await Promise.all([
        getGradeLogTotals(db, todayLocalRange().start),
        getTodayStudySummary(db),
      ]);
      setSheetDist({ again: totals.again, hard: totals.hard, normal: totals.good, easy: totals.easy, unlearned: todayDue });
      setTodaySheetStats({ firstLearned: summary.firstLearnedCount, avgTimeMs: summary.avgResponseTimeMs });
    } else if (target === 'total') {
      setSheetTitle(t('stats.totalProgress'));
      setSheetIcon(null);
      const [dist, extra] = await Promise.all([getAllGradeDistribution(db), getContextTimeStats(db)]);
      setSheetDist(dist);
      setSheetExtra(extra);
    } else {
      const m = sortedDeckMastery[target];
      if (!m) return;
      const d = deckMap[m.deckId];
      setSheetTitle(d?.name ?? '');
      setSheetIcon(d?.iconName ? { iconName: d.iconName, colorHex: d.colorHex } : null);
      const [dist, extra] = await Promise.all([getDeckGradeDistribution(db, m.deckId), getContextTimeStats(db, { deckId: m.deckId })]);
      setSheetDist(dist);
      setSheetExtra(extra);
    }
  }, [db, sortedDeckMastery, deckMap, t, todayDue]);

  const closeSheet = useCallback(() => setActiveSheet(null), []);

  // 月別グラフのドーナツシートを開く（バータップと Space/Return キーで共用）。
  // タップでもセクションにフォーカスを置き、以降の J/K がここから continue できるようにする。
  const openMonthSheet = useCallback(async (item: MonthlyGradeData, label: string) => {
    setFocusedItem({ kind: 'monthly' });
    const extra = await getContextTimeStats(db, { month: item.month });
    setMonthlySheetData({
      title: label,
      dist: { again: item.again, hard: item.hard, normal: item.good, easy: item.easy, unlearned: 0 },
      extra,
    });
  }, [db, setMonthlySheetData]);

  // フォーカス時の Space/Return：今月のシートを開く。今月0件はタップ側
  //（total === 0 のバーは disabled）と同じく no-op。
  const openCurrentMonthSheet = useCallback(() => {
    const item = monthlyReviewed[monthlyReviewed.length - 1];
    if (!item) return;
    if (item.again + item.hard + item.good + item.easy === 0) return;
    const monthNum = parseInt(item.month.split('-')[1]);
    const label = monthLabel(i18n.language, monthNum - 1);
    openMonthSheet(item, label);
  }, [monthlyReviewed, i18n.language, openMonthSheet]);

  const handleGradeBlockTap = useCallback(async (grade: 0 | 1 | 2 | 3) => {
    if (selectedGradeBlock === grade) {
      selectedGradeBlockRef.current = null;
      setSelectedGradeBlock(null);
      setGradeBlockCards([]);
      return;
    }
    selectedGradeBlockRef.current = grade;
    setSelectedGradeBlock(grade);
    setFocusedItem(null);
    pendingFocusRankingRef.current = true;
    setGradeBlockLoading(true);
    // カードをクリアしない → コンテンツ高さを維持してスクロール位置を保持
    const cards = await fetchRankingCards(grade);
    setGradeBlockCards(cards);
    setGradeBlockLoading(false);
  }, [fetchRankingCards, selectedGradeBlock]);

  // ソートモード切替（回数→平均時間→評価率の循環）：4ブロックと選択中グレードの TOP10 を再取得。
  // ⚠️ ブロックも取り直すのは、評価率モードだけ母集団が変わるため（fetchGradeTotals のコメント参照）。
  // ⚠️ モードの切替は**取り直した数字と同時に**反映する（先に切り替えない）。先に切り替えると取得待ちの間
  //   「新しいモード × 前のモード用の gradeTotals」で描かれ、評価率⇄評価回数で一瞬別の数字が出る
  //   （平均回答時間は gradeAvgTimes を使うので出ない）。await の後の setState とストア更新は1回の描画にまとまる。
  // 連打に備えて「次の切替先」は sortTargetRef で先に進め（ストアはまだ古い）、遅れて届いた古い結果は
  // sortSeqRef で捨てる。
  const sortTargetRef = useRef<GradeRankingSortBy | null>(null);
  const sortSeqRef = useRef(0);
  const handleCycleRankingSort = useCallback(async () => {
    const next: Record<GradeRankingSortBy, GradeRankingSortBy> = { count: 'time', time: 'rate', rate: 'count' };
    const newValue = next[sortTargetRef.current ?? useSettingsStore.getState().gradeRankingSortBy];
    sortTargetRef.current = newValue;
    const seq = ++sortSeqRef.current;
    setGradeBlockLoading(true);
    const [totals, cards] = await Promise.all([
      fetchGradeTotals({ sortBy: newValue }),
      selectedGradeBlockRef.current !== null
        ? fetchRankingCards(selectedGradeBlockRef.current, { sortBy: newValue })
        : Promise.resolve(null),
    ]);
    if (seq !== sortSeqRef.current) return;
    sortTargetRef.current = null;
    setGradeRankingSortBy(newValue);
    setStats((prev) => ({ ...prev, gradeTotals: totals }));
    if (cards !== null) setGradeBlockCards(cards);
    setGradeBlockLoading(false);
  }, [fetchGradeTotals, fetchRankingCards, setGradeRankingSortBy]);

  // 重点復習を開始（選択中グレードの TOP カードでセッション開始）。ボタンと Space キーで共用。
  // fromIdx を渡すと「ここから学習」＝そのカードから末尾まで（行の右スワイプ・⇧Space。カード一覧と同じ操作）。
  const startFocusedReview = useCallback((fromIdx = 0) => {
    const ids = gradeBlockCards.slice(fromIdx).map((c) => c.cardId);
    if (ids.length === 0) return;
    // 順序指定の cardIds はストア経由で渡す（URLパラメータに載せない）。
    setStudyCardIds(ids);
    pushChild({ pathname: '/study/session', params: { mode: 'focused', order: '1' } });
  }, [gradeBlockCards, pushChild, setStudyCardIds]);

  // 034: 隠し TextInput を撤去しネイティブキーコマンドへ置換。
  // CardStatsSheet 表示中（statsCardId）は A のみ、ドーナツシート表示中（activeSheet）は
  // タブ切替/Space/Return のみ通す元の条件分岐を各ハンドラ内で再現する。
  // ←/→・,/.・H/L で上部4ブロック（連続/学習済み/復習/新規）を循環切替（学習/編集の横移動と同じ操作軸）。
  // 評価別ランキング（6–9/0）はこの循環に含めない（Pro 限定＋ON/OFF を持つ別系統のため）。
  function cycleStatsBlock(dir: 'prev' | 'next') {
    const order: BlockKey[] = ['streak', 'learned', 'due', 'new'];
    const i = order.indexOf(selectedBlock);
    setSelectedBlock(order[((i < 0 ? 0 : i) + (dir === 'next' ? 1 : -1) + order.length) % order.length]);
    scrollViewRef.current?.scrollTo({ y: 0, animated: true });
  }

  useKeyCommands([
    // ←/→・,/.・H/L = 上部4ブロック切替（タブ切替は Tab/Shift+Tab に一本化）
    { input: ',', handler: () => { if (statsCardId !== null || activeSheet !== null) return; cycleStatsBlock('prev'); } },
    { input: '.', handler: () => { if (statsCardId !== null || activeSheet !== null) return; cycleStatsBlock('next'); } },
    { input: 'h', handler: () => { if (statsCardId !== null || activeSheet !== null) return; cycleStatsBlock('prev'); } },
    // ⌘F = 検索（ヘッダー左上のボタンと同じ。F は「学習履歴が残るカードのみ」に使っているので修飾付きだけ）
    { input: 'f', modifierFlags: KeyCommand.keyModifierCommand, handler: () => { if (statsCardId !== null || activeSheet !== null) return; pushChild('/search'); } },
    { input: 'l', handler: () => { if (statsCardId !== null || activeSheet !== null) return; cycleStatsBlock('next'); } },
    {
      input: ' ',
      handler: () => {
        if (statsCardId !== null) return;
        if (activeSheet !== null) { closeSheet(); }
        else if (focusedItem?.kind === 'chart') { openNearestBarDate(); }
        else if (focusedItem?.kind === 'heatmap') { openRecordSheet(); }
        else if (focusedItem?.kind === 'today') { openSheet('today'); }
        else if (focusedItem?.kind === 'total') { openSheet('total'); }
        else if (focusedItem?.kind === 'deck') { openSheet(focusedItem.idx); }
        else if (focusedItem?.kind === 'monthly') { openCurrentMonthSheet(); }
        else if (isPro && selectedGradeBlock !== null && gradeBlockCards.length > 0) { startFocusedReview(); }
      },
    },
    {
      // ⇧Space ＝フォーカス中のランキングのカードから重点復習（カード一覧の「フォーカスから学習」と同じ）
      input: ' ',
      modifierFlags: KeyCommand.keyModifierShift,
      handler: () => {
        if (statsCardId !== null || activeSheet !== null) return;
        if (isPro && selectedGradeBlock !== null && focusedItem?.kind === 'card') startFocusedReview(focusedItem.idx);
      },
    },
    {
      input: KeyCommand.keyInputEnter,
      handler: () => {
        if (statsCardId !== null) return;
        if (activeSheet !== null) { closeSheet(); return; }
        // 見出し＝開閉（タップと同じ）。フォーカスは見出しに残す＝続けて J で中身へ入れる
        if (focusedItem?.kind === 'title') { toggleStatsSection(focusedItem.id); return; }
        if (focusedItem?.kind === 'card') {
          const card = gradeBlockCards[focusedItem.idx];
          if (card) pushChild(`/deck/${card.deckId}/card/${card.cardId}/edit`);
          return;
        }
        if (focusedItem?.kind === 'chart') { openNearestBarDate(); return; }
        if (focusedItem?.kind === 'heatmap') { openRecordSheet(); return; }
        if (focusedItem?.kind === 'today') { openSheet('today'); return; }
        if (focusedItem?.kind === 'total') { openSheet('total'); return; }
        if (focusedItem?.kind === 'deck') { openSheet(focusedItem.idx); return; }
        if (focusedItem?.kind === 'monthly') { openCurrentMonthSheet(); return; }
      },
    },
    { input: '1', handler: () => { if (statsCardId !== null || activeSheet !== null) return; setSelectedBlock('streak'); scrollViewRef.current?.scrollTo({ y: 0, animated: true }); } },
    { input: '2', handler: () => { if (statsCardId !== null || activeSheet !== null) return; setSelectedBlock('learned'); scrollViewRef.current?.scrollTo({ y: 0, animated: true }); } },
    { input: '3', handler: () => { if (statsCardId !== null || activeSheet !== null) return; setSelectedBlock('due'); scrollViewRef.current?.scrollTo({ y: 0, animated: true }); } },
    { input: '4', handler: () => { if (statsCardId !== null || activeSheet !== null) return; setSelectedBlock('new'); scrollViewRef.current?.scrollTo({ y: 0, animated: true }); } },
    { input: '6', handler: () => { if (statsCardId !== null || activeSheet !== null) return; handleGradeKey(0); } },
    { input: '7', handler: () => { if (statsCardId !== null || activeSheet !== null) return; handleGradeKey(1); } },
    { input: '8', handler: () => { if (statsCardId !== null || activeSheet !== null) return; handleGradeKey(2); } },
    { input: '9', handler: () => { if (statsCardId !== null || activeSheet !== null) return; handleGradeKey(3); } },
    {
      input: '0',
      handler: () => {
        if (statsCardId !== null || activeSheet !== null) return;
        if (isSectionCollapsed('pro')) return;
        // 隠しコマンド：グレード選択を解除（ランキング非表示に戻す）
        if (isPro && selectedGradeBlock !== null) {
          handleGradeBlockTap(selectedGradeBlock);
          setFocusedItem(null);
          pendingFocusRankingRef.current = false;
        }
      },
    },
    { input: 'j', handler: () => { if (statsCardId !== null || activeSheet !== null) return; moveFocus('next'); } },
    { input: 'k', handler: () => { if (statsCardId !== null || activeSheet !== null) return; moveFocus('prev'); } },
    // ⇧J/⇧K＝セクションの見出しへ（Return で開閉）。J/K は開いている見出しには止まらない
    { input: 'j', modifierFlags: KeyCommand.keyModifierShift, handler: () => { if (statsCardId !== null || activeSheet !== null) return; moveSection('next'); } },
    { input: 'k', modifierFlags: KeyCommand.keyModifierShift, handler: () => { if (statsCardId !== null || activeSheet !== null) return; moveSection('prev'); } },
    {
      input: 'p',
      handler: () => {
        if (statsCardId !== null || activeSheet !== null) return;
        if (focusedItem?.kind === 'card') {
          const card = gradeBlockCards[focusedItem.idx];
          if (card) pushChild(`/deck/${card.deckId}/card/${card.cardId}/edit`);
        }
      },
    },
    {
      input: 'a',
      handler: () => {
        // CardStatsSheet 表示中は A で閉じる（Escape は iOS が横取りするため）
        if (statsCardId !== null) { setStatsCardId(null); return; }
        if (activeSheet !== null) return;
        if (!isPro) return;
        if (focusedItem?.kind === 'card') {
          const card = gradeBlockCards[focusedItem.idx];
          if (card) setStatsCardId(card.cardId);
        }
      },
    },
    { input: 'd', handler: () => { if (statsCardId !== null || activeSheet !== null || isSectionCollapsed('pro')) return; if (!isPro) return; scrollToRankingIfHidden(); setDeckPickerVisible(true); } },
    { input: 't', handler: () => { if (statsCardId !== null || activeSheet !== null || isSectionCollapsed('pro')) return; if (!isPro) return; scrollToRankingIfHidden(); setPeriodPickerVisible(true); } },
    { input: 'm', handler: () => { if (statsCardId !== null || activeSheet !== null || isSectionCollapsed('pro')) return; if (!isPro) return; scrollToRankingIfHidden(); handleCycleRankingSort(); } },
    // F = 「学習履歴が残るカードのみ」の切替（ボタンの漏斗アイコン＝Filter。学習タブの「対象なしを非表示」も F）。
    // ⚠️ ボタンは評価を展開しているときしか出ないので、展開していなければ何もしない
    //   （見えないまま設定だけ切り替わり、後で展開したとき「なぜか絞り込まれている」になるため）。
    // 展開していてボタンが画面外なら先にスクロールする（D/T/M と同じ）。
    { input: 'f', handler: () => { if (statsCardId !== null || activeSheet !== null || isSectionCollapsed('pro')) return; if (!isPro || selectedGradeBlockRef.current === null) return; scrollToRankingIfHidden(); handleToggleRecordableOnly(); } },
    // G = 草グラフの学習量/目標達成の切替（目標 OFF・折りたたみ中は無効＝トグルが見えていないときは効かせない）。
    // 草グラフが画面外なら先にスクロールする（D/T/M と同じ）。目標 OFF のときはスクロールもしない。
    { input: 'g', handler: () => { if (statsCardId !== null || activeSheet !== null || isSectionCollapsed('heatmap')) return; if (!useSettingsStore.getState().studyGoalEnabled) return; scrollToHeatmapIfHidden(); toggleHeatmapMode(); } },
    // 矢印キー: 上下=K/J（タブ切替は ,/. と Tab に集約。j/k と同じガードを適用）
    // 矢印キー: 上下=K/J（フォーカス移動）、左右=,/.（4ブロック切替）。タブ切替は Tab/Shift+Tab。
    { input: KeyCommand.keyInputUpArrow, handler: () => { if (statsCardId !== null || activeSheet !== null) return; moveFocus('prev'); } },
    { input: KeyCommand.keyInputDownArrow, handler: () => { if (statsCardId !== null || activeSheet !== null) return; moveFocus('next'); } },
    { input: KeyCommand.keyInputLeftArrow, handler: () => { if (statsCardId !== null || activeSheet !== null) return; cycleStatsBlock('prev'); } },
    { input: KeyCommand.keyInputRightArrow, handler: () => { if (statsCardId !== null || activeSheet !== null) return; cycleStatsBlock('next'); } },
    // Tab=次タブ・Shift+Tab=前タブ（タブ切替の唯一手段）。
    { input: '\t', handler: () => { if (statsCardId !== null) return; router.navigate('/(tabs)/settings'); } },
    { input: '\t', modifierFlags: KeyCommand.keyModifierShift, handler: () => { if (statsCardId !== null) return; router.navigate('/(tabs)/study'); } },
    // ?（Shift+/）= ショートカット一覧を開く（閉じる/トグルは ShortcutsModal 側が担当）
    { input: '/', modifierFlags: KeyCommand.keyModifierShift, handler: () => { if (statsCardId !== null) return; setShowShortcutsModal((v) => !v); } },
  // デッキ/期間ピッカー・月別シート・ショートカット一覧の表示中は背景ナビを解除（各シートの多重発火防止）。
  // statsCardId/activeSheet は個別ガード済みで除外。情報モーダル（アラート）は表示中にキーを独占する（054）ので含めない。
  ], !deckPickerVisible && !periodPickerVisible && !monthlySheetData && !recordSheetVisible && !showShortcutsModal);

  // ESC は常時有効：開いているオーバーレイ/シートを上から順に閉じる → フォーカス解除（タブなので戻るは無し）。
  // ピッカーは各シート側の Esc に委ねる。
  useKeyCommands([
    {
      input: KeyCommand.keyInputEscape,
      handler: () => {
        if (statsCardId !== null) { setStatsCardId(null); return; }
        if (activeSheet !== null) { closeSheet(); return; }
        if (recordSheetVisible) { setRecordSheetVisible(false); return; }
        if (deckPickerVisible || periodPickerVisible) return; // ピッカー側の Esc に委ねる
        if (monthlySheetData) { setMonthlySheetData(null); return; }
        if (showShortcutsModal) { setShowShortcutsModal(false); return; }
        if (focusedItem !== null) setFocusedItem(null);
      },
    },
  ]);

  // ショートカット一覧（OK のみ）は Return でも閉じる。表示中のみ有効（main は解除済み）。
  // 情報モーダル（アラート）の Return/Esc は InfoModal 自身が受け持つ（054）。
  useKeyCommands([
    { input: KeyCommand.keyInputEnter, handler: () => setShowShortcutsModal(false) },
  ], showShortcutsModal);

  // 月別シート表示中は main キーが active ゲートで解除されるため、閉じる（Space/Return）を専用フックで受ける
  //（他のドーナツシート＝activeSheet は main キー側の分岐で閉じている。Esc は上の常時フックが担当）。
  useKeyCommands([
    { input: ' ', handler: () => setMonthlySheetData(null) },
    { input: KeyCommand.keyInputEnter, handler: () => setMonthlySheetData(null) },
  ], monthlySheetData !== null);

  // 期間フィルター変更時：4ブロック集計と TOP10 を即時再取得
  const handlePeriodChange = useCallback(async (newPeriod: GradeRankingPeriod) => {
    setGradeRankingPeriod(newPeriod);
    const since = periodToSince(newPeriod);
    const deckIdsFilter = useSettingsStore.getState().gradeRankingDeckIds.length > 0 ? useSettingsStore.getState().gradeRankingDeckIds : undefined;
    setGradeBlockLoading(true);
    const [totals, avgTimes, cards] = await Promise.all([
      fetchGradeTotals({ period: newPeriod }),
      getGradeAvgResponseTimes(db, since, deckIdsFilter),
      selectedGradeBlockRef.current !== null
        ? fetchRankingCards(selectedGradeBlockRef.current, { period: newPeriod })
        : Promise.resolve(null),
    ]);
    setStats((prev) => ({ ...prev, gradeTotals: totals, gradeAvgTimes: avgTimes }));
    if (cards !== null) setGradeBlockCards(cards);
    setGradeBlockLoading(false);
  }, [db, fetchGradeTotals, fetchRankingCards, setGradeRankingPeriod]);

  // デッキ絞り込みトグル：4ブロック集計と TOP10 を即時再取得
  const handleDeckToggle = useCallback(async (deckId: string) => {
    const current = useSettingsStore.getState().gradeRankingDeckIds;
    const newIds = current.includes(deckId) ? current.filter((id) => id !== deckId) : [...current, deckId];
    setGradeRankingDeckIds(newIds);
    const since = periodToSince(useSettingsStore.getState().gradeRankingPeriod);
    const deckIdsFilter = newIds.length > 0 ? newIds : undefined;
    setGradeBlockLoading(true);
    const [totals, avgTimes, cards] = await Promise.all([
      fetchGradeTotals({ deckIds: newIds }),
      getGradeAvgResponseTimes(db, since, deckIdsFilter),
      selectedGradeBlockRef.current !== null
        ? fetchRankingCards(selectedGradeBlockRef.current, { deckIds: newIds })
        : Promise.resolve(null),
    ]);
    setStats((prev) => ({ ...prev, gradeTotals: totals, gradeAvgTimes: avgTimes }));
    if (cards !== null) setGradeBlockCards(cards);
    setGradeBlockLoading(false);
  }, [db, fetchGradeTotals, fetchRankingCards, setGradeRankingDeckIds]);

  // デッキ絞り込みクリア
  const handleDeckClearAll = useCallback(async () => {
    setGradeRankingDeckIds([]);
    const since = periodToSince(useSettingsStore.getState().gradeRankingPeriod);
    setGradeBlockLoading(true);
    const [totals, avgTimes, cards] = await Promise.all([
      fetchGradeTotals({ deckIds: [] }),
      getGradeAvgResponseTimes(db, since, undefined),
      selectedGradeBlockRef.current !== null
        ? fetchRankingCards(selectedGradeBlockRef.current, { deckIds: [] })
        : Promise.resolve(null),
    ]);
    setStats((prev) => ({ ...prev, gradeTotals: totals, gradeAvgTimes: avgTimes }));
    if (cards !== null) setGradeBlockCards(cards);
    setGradeBlockLoading(false);
  }, [db, fetchGradeTotals, fetchRankingCards, setGradeRankingDeckIds]);

  // 「学習履歴が残るカードのみ」の絞り込みトグル：選択中グレードの TOP10 を取り直す。
  // ⚠️ 絞り込みは SQL の LIMIT の前に掛かる＝ON でも対象カードがあれば最大10件出る
  //（取得済みの10件を後から間引く実装にすると、対象が何十枚あってもリストが数行になる）。
  const handleToggleRecordableOnly = useCallback(async () => {
    setGradeRankingRecordableOnly(!useSettingsStore.getState().gradeRankingRecordableOnly);
    if (selectedGradeBlockRef.current === null) return;
    // 行の中身が総入れ替えになるのでカードフォーカスは外す（グレード切替と同じ扱い）。
    // ⚠️ pendingFocusRankingRef は立てない＝既にランキングを見ているのでスクロールは不要。
    setFocusedItem(null);
    setGradeBlockLoading(true);
    const cards = await fetchRankingCards(selectedGradeBlockRef.current);
    setGradeBlockCards(cards);
    setGradeBlockLoading(false);
  }, [fetchRankingCards, setGradeRankingRecordableOnly]);

  // 4ブロックの元になる評価回数の合計と、選択中の評価のぶん。ランキングが空のときに
  // 「下限や絞り込みのせい」なのか「そもそもデータが無い」のかを見分けるためにも使う。
  // ⚠️ 評価率モードでは母集団が「期間内に min 回以上評価されたカード」に絞られている
  //（fetchGradeTotals）＝合計0は「下限を満たすカードが1枚も無い」を意味する。
  const gradeLogTotalSum = gradeTotals.again + gradeTotals.hard + gradeTotals.good + gradeTotals.easy;
  const selectedGradeLogCount = selectedGradeBlock === null
    ? 0
    : [gradeTotals.again, gradeTotals.hard, gradeTotals.good, gradeTotals.easy][selectedGradeBlock];

  const hasData = learned > 0 || todayReviewed > 0;
  const total = learned + unlearned;
  const learnedPct = total > 0 ? Math.round((learned / total) * 100) : 0;

  // 今日のサマリー：消化率 = 済み / (済み + 残り復習)。予定ゼロの日は「—」表示
  const todayPlanTotal = todayReviewed + todayDue;
  const todayDigestPct = todayPlanTotal > 0 ? Math.round((todayReviewed / todayPlanTotal) * 100) : null;

  // 今日のサマリーシート：ヘッダー「済み X / Y 枚」と下段3項目（正答率/初学/平均時間）。
  // 済み＝今日の評価4色の合計（grade_logs 同日デデュープ済み）
  const todaySheetGraded = sheetDist ? sheetDist.again + sheetDist.hard + sheetDist.normal + sheetDist.easy : 0;
  const todayBottomStats: PieBottomStat[] | null =
    activeSheet === 'today' && sheetDist && todaySheetStats
      ? [
          { value: String(todaySheetGraded > 0 ? Math.round(((sheetDist.normal + sheetDist.easy) / todaySheetGraded) * 100) : 0), label: t('stats.correctRate'), unit: t('stats.unitPercent') },
          { value: String(todaySheetStats.firstLearned), label: t('stats.firstLearned'), unit: t('stats.unitCards') },
          { value: todaySheetStats.avgTimeMs != null ? (todaySheetStats.avgTimeMs / 1000).toFixed(1) : '-', label: t('stats.avgResponseTime'), unit: t('stats.unitSeconds') },
        ]
      : null;

  if (!hasData && total === 0) {
    return (
      <View style={[styles.emptyContainer, { backgroundColor: theme.colors.background }]}>
        <EmptyState icon="bar-chart-outline" title={t('stats.empty')} subtitle={t('stats.emptySub')} />
      </View>
    );
  }

  const blockColors: Record<BlockKey, string> = {
    streak: theme.colors.primary,
    learned: FILTER_COLORS.learned,
    due: FILTER_COLORS.due,
    new: theme.colors.textSecondary,
  };

  // 046: 目標ラインは「学習済み」ブロックのときだけ。「連続」は 0/1、「復習」は未来の予定、
  // 「新規」は作成枚数で、いずれも1日の目標枚数と比べる意味が無いため。
  const chartGoal = studyGoalEnabled && selectedBlock === 'learned' ? studyGoalCount : undefined;

  // 046 Phase 7: 草グラフの表示モード。目標 OFF のあいだは保存値に関わらず学習量へ倒す
  //（トグルも出さない＝046 以前と同じ見た目。値は残すので再び ON にすれば前の選択に戻る）。
  // 判定は棒グラフの目標ライン・「学習の記録」の達成日数と同じ**現在の目標枚数**（A案）。
  const heatmapGoal = studyGoalEnabled && heatmapMode === 'goal' ? studyGoalCount : undefined;
  // early return（読み込み中）の後なので useCallback にしない（フック順が崩れる）。キー押下時に呼ばれるだけ。
  const toggleHeatmapMode = () => {
    if (!useSettingsStore.getState().studyGoalEnabled) return;
    setHeatmapMode(useSettingsStore.getState().heatmapMode === 'goal' ? 'volume' : 'goal');
  };

  // 030/065: 棒のタップで、その日のカードを検索画面の日付の絞り込みで開く（棒の数字＝結果の件数＝
  // 検索の条件は棒の集計と同じ定義・verify:db T32）。済み＝学習した日／復習＝復習予定日（今日は期限切れ・未学習を
  // 含む）／新規＝作成日。0枚の棒は押せない（BarChart）。
  // ⚠️ 「連続」には渡さない（＝棒を押せなくする）：棒が 0/1 なので数字と件数が一致しない。
  const barDateKind: SearchDateKind | null =
    selectedBlock === 'learned' ? 'studied' : selectedBlock === 'due' ? 'due' : selectedBlock === 'new' ? 'created' : null;
  const openBarDate = barDateKind !== null
    ? (date: string) => pushChild({ pathname: '/search', params: { dateKind: barDateKind, date } })
    : undefined;
  // セクションの ⓘ に継ぎ足す「棒をタップ」の説明（押せるブロックだけ・ブロックごとに文言が違う）
  const barTapInfoKey = barDateKind === 'studied' ? 'stats.barTapInfoMessage'
    : barDateKind === 'due' ? 'stats.barTapInfoMessageDue'
    : barDateKind === 'created' ? 'stats.barTapInfoMessageNew'
    : null;
  const chartConfig: { data: ScheduleItem[]; title: string; color: string; todayIsLast: boolean } =
    selectedBlock === 'learned'
      ? { data: past7DaysReviewed, title: t('stats.past7DaysReviewed'), color: FILTER_COLORS.learned, todayIsLast: true }
      : selectedBlock === 'streak'
        ? { data: past7DaysActivity, title: t('stats.past7DaysActivity'), color: theme.colors.primary, todayIsLast: true }
        : selectedBlock === 'new'
          ? { data: past7DaysCreated, title: t('stats.past7DaysCreated'), color: theme.colors.textSecondary, todayIsLast: true }
          : { data: schedule, title: t('stats.upcomingSchedule'), color: FILTER_COLORS.due, todayIsLast: false };

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background}]}>
      {(() => {
        const statNums = [streak, todayReviewed, todayDue, todayCreated];
        const maxDigits = Math.max(...statNums.map(n => String(n).length));
        // ⚠️ 桁数もラベルの長さも**行内の最大**で決める（1つだけ小さい字になるのを防ぐ仕様）。
        const statValueFontSize = bm.valueSize(maxDigits);
        const blockPadH = bm.padH;
        const statLabelFontSize = bm.labelSize([t('stats.streak'), t('common.learned'), t('common.due'), t('common.new')]);
        const statBlockMinHeight = bm.minHeightFor(statLabelFontSize);
        return (
      <Pressable style={[styles.summarySection, { backgroundColor: theme.colors.background }]} onPress={() => setFocusedItem(null)}>
        <View style={styles.summaryRow}>
        <Pressable
          style={[
            styles.summaryCard,
            { backgroundColor: theme.colors.primary, minHeight: statBlockMinHeight, paddingHorizontal: blockPadH },
            selectedBlock === 'streak' && { margin: 0, borderWidth: 2, borderColor: blockColors.streak },
          ]}
          onPress={() => { setSelectedBlock('streak'); scrollViewRef.current?.scrollTo({ y: 0, animated: true }); }}
        >
          <Text numberOfLines={1} allowFontScaling={false} style={[styles.summaryValue, { color: '#FFF', fontSize: statValueFontSize }]}>
            {streak}
          </Text>
          <Text numberOfLines={1} allowFontScaling={false} style={[styles.summaryLabel, { color: 'rgba(255,255,255,0.85)', textAlign: 'center', fontSize: statLabelFontSize }]}>
            {t('stats.streak')}
          </Text>
          {(() => { const m = getStreakMedal(streak); return m ? <Ionicons name={m.name} size={(Platform as any).isPad ? theme.fontSize.xxxl : theme.fontSize.xl} color={m.color} style={[styles.streakMedalBadge, (Platform as any).isPad && styles.streakMedalBadgePad]} /> : null; })()}
        </Pressable>
        <Pressable
          style={[
            styles.summaryCard,
            { backgroundColor: theme.colors.surface, minHeight: statBlockMinHeight, paddingHorizontal: blockPadH },
            selectedBlock === 'learned' && { margin: 0, borderWidth: 2, borderColor: blockColors.learned },
          ]}
          onPress={() => { setSelectedBlock('learned'); scrollViewRef.current?.scrollTo({ y: 0, animated: true }); }}
        >
          <Text numberOfLines={1} allowFontScaling={false} style={[styles.summaryValue, { color: FILTER_COLORS.learned, fontSize: statValueFontSize }]}>{todayReviewed}</Text>
          <Text numberOfLines={1} allowFontScaling={false} style={[styles.summaryLabel, { color: theme.colors.textSecondary, textAlign: 'center', fontSize: statLabelFontSize }]}>{t('common.learned')}</Text>
        </Pressable>
        <Pressable
          style={[
            styles.summaryCard,
            { backgroundColor: theme.colors.surface, minHeight: statBlockMinHeight, paddingHorizontal: blockPadH },
            selectedBlock === 'due' && { margin: 0, borderWidth: 2, borderColor: blockColors.due },
          ]}
          onPress={() => { setSelectedBlock('due'); scrollViewRef.current?.scrollTo({ y: 0, animated: true }); }}
        >
          <Text numberOfLines={1} allowFontScaling={false} style={[styles.summaryValue, { color: FILTER_COLORS.due, fontSize: statValueFontSize }]}>{todayDue}</Text>
          <Text numberOfLines={1} allowFontScaling={false} style={[styles.summaryLabel, { color: theme.colors.textSecondary, textAlign: 'center', fontSize: statLabelFontSize }]}>{t('common.due')}</Text>
        </Pressable>
        <Pressable
          style={[
            styles.summaryCard,
            { backgroundColor: theme.colors.surface, minHeight: statBlockMinHeight, paddingHorizontal: blockPadH },
            selectedBlock === 'new' && { margin: 0, borderWidth: 2, borderColor: blockColors.new },
          ]}
          onPress={() => { setSelectedBlock('new'); scrollViewRef.current?.scrollTo({ y: 0, animated: true }); }}
        >
          <Text numberOfLines={1} allowFontScaling={false} style={[styles.summaryValue, { color: theme.colors.textSecondary, fontSize: statValueFontSize }]}>{todayCreated}</Text>
          <Text numberOfLines={1} allowFontScaling={false} style={[styles.summaryLabel, { color: theme.colors.textSecondary, textAlign: 'center', fontSize: statLabelFontSize }]}>{t('common.new')}</Text>
        </Pressable>
        </View>
      </Pressable>
        );
      })()}
      {/* 余白タップでフォーカス解除（ホーム等と同じパターン）。セクション内の操作要素が先にタップを消費する */}
      <ScrollView
        ref={scrollViewRef}
        style={{ flex: 1 }}
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
        automaticallyAdjustsScrollIndicatorInsets={false}
        scrollsToTop={scrollsToTopArmed}
        onLayout={(e) => { scrollViewHeightRef.current = e.nativeEvent.layout.height; }}
        onContentSizeChange={(_w, h) => { contentHeightRef.current = h; }}
        onScroll={(e) => { currentScrollYRef.current = e.nativeEvent.contentOffset.y; }}
        scrollEventThrottle={32}
      >
      {/* 余白タップでフォーカス解除。ScrollView の「外側」に Pressable を置くと、Fabric の
          touchesShouldCancelInContentView が「祖先が JS レスポンダ」判定でスクロール開始を拒否し、
          押せる要素のない場所（下部余白等）からのドラッグが無反応＝フリーズする。
          スクロール内容の「内側」に置けば祖先にならず、スクロールと共存できる。 */}
      <Pressable style={styles.content} onPress={() => setFocusedItem(null)}>

      {/* 7日間バーチャート */}
      <Pressable style={styles.section} onPress={() => setFocusedItem(null)} onLayout={(e) => { sectionOffsets.current.chart = e.nativeEvent.layout.y; sectionOffsets.current.chartHeight = e.nativeEvent.layout.height; }}>
        {/* 説明は4ブロック共通のため、モーダルタイトルは動的なセクションタイトルでなく固定文言 */}
        <CollapsibleSectionTitle
          title={chartConfig.title}
          collapsed={isSectionCollapsed('chart')}
          onToggle={() => toggleStatsSection('chart')}
          focused={focusedItem?.kind === 'title' && focusedItem.id === 'chart'}
          onInfo={() => setSectionInfoModal({
            title: t('stats.topBlocksInfoTitle'),
            // ⚠️ **目標ラインの説明はここに入れない**＝破線はグラフの下の凡例（`goalLegend`）が
            // 常時説明する。ⓘ は開かないと読めないので、線という見た目の説明には向かない。
            // 棒タップの説明は **押せる棒が出ているときだけ**（＝「済み」）。棒は押せる見た目を
            // 持たないので、気づける場所はここしかない。
            message: <InfoContent text={t('stats.topBlocksInfoMessage') + (barTapInfoKey != null ? '\n\n' + t(barTapInfoKey) : '') + collapseHint} />,
          })}
          infoLabel={t('stats.topBlocksInfoLabel')}
        />
        {!isSectionCollapsed('chart') && (
          <View
            style={[
              styles.card,
              { backgroundColor: theme.colors.surface },
              focusedItem?.kind === 'chart' && { borderWidth: 2, borderColor: theme.colors.primary },
            ]}
          >
            <BarChart
              schedule={chartConfig.data}
              locale={i18n.language}
              theme={theme}
              barColor={chartConfig.color}
              todayIsLast={chartConfig.todayIsLast}
              goal={chartGoal}
              onSelectDate={openBarDate}
            />
            {/* 046: 目標ラインの凡例。**グラフの下**に置く＝上に置くとブロックを切り替えるたびに
                （凡例が出るのは「済み」＋目標 ON のときだけなので）棒が1行ぶん上下にジャンプする。
                ⚠️ 破線と**同じ片・同じ色**を並べる＝離れていても見た目で線と結びつく。
                ⚠️ セクションのタイトル行には置かない（`CollapsibleSectionTitle` の注記：
                `[見出し][値][>]` を1行に詰めると文字サイズ「大」で見出しが折り返して値が消える）。 */}
            {chartGoal != null && (
              <View style={styles.goalLegend}>
                {Array.from({ length: 3 }).map((_, i) => (
                  <View key={i} style={{ width: GOAL_DASH_W, height: 1, marginRight: GOAL_DASH_GAP, backgroundColor: theme.colors.textTertiary }} />
                ))}
                <Text style={{ color: theme.colors.textTertiary, fontSize: theme.fontSize.xs, marginLeft: 2 }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                  {t('stats.goalLineLegend', { count: chartGoal })}
                </Text>
              </View>
            )}
          </View>
        )}
      </Pressable>

      {/* 学習履歴（草グラフ） */}
      <View style={styles.section} onLayout={(e) => { sectionOffsets.current.heatmap = e.nativeEvent.layout.y; sectionOffsets.current.heatmapHeight = e.nativeEvent.layout.height; }}>
        <CollapsibleSectionTitle
          title={t('stats.activityHeatmap')}
          collapsed={isSectionCollapsed('heatmap')}
          onToggle={() => toggleStatsSection('heatmap')}
          focused={focusedItem?.kind === 'title' && focusedItem.id === 'heatmap'}
          // 目標 ON のときは「表示モード → 学習量 → 目標達成 → 操作」の順の本文（見出し＋項目の型）。
          // 目標 OFF は切替ボタン自体が無いので [表示モード] を出さず、見出しなしの短い形のまま
          //（無い操作を案内しない＝ⓘ の規約）。[タップ] は両方に共通なので別キーで後ろに継ぎ足す。
          onInfo={() => setSectionInfoModal({
            title: t('stats.activityHeatmap'),
            message: <InfoContent text={
              (studyGoalEnabled ? t('stats.activityHeatmapInfoMessageGoal', { count: studyGoalCount }) : t('stats.activityHeatmapInfoMessage'))
              + '\n\n' + t('stats.activityHeatmapTapHint') + collapseHint
            } />,
          })}
          infoLabel={t('stats.activityHeatmapInfoLabel')}
          // 046 Phase 7: 学習量／目標達成の切替。学習の記録シートの Σ/最高/平均と同じ「アイコン＋選択中は塗り」。
          // 目標 OFF のときは出さない（切替先が無いのに押せる状態＝「オンに見えて効かない」を作らない）。
          actions={studyGoalEnabled && !isSectionCollapsed('heatmap') ? (
            <View style={{ flexDirection: 'row', gap: 6 }}>
              {([['volume', 'bar-chart-outline', 'stats.heatmapModeVolume'], ['goal', 'flag-outline', 'stats.heatmapModeGoal']] as const).map(([mode, icon, labelKey]) => {
                const active = heatmapMode === mode;
                return (
                  <Pressable
                    key={mode}
                    onPress={() => setHeatmapMode(mode)}
                    accessibilityLabel={t(labelKey)}
                    accessibilityState={{ selected: active }}
                    style={[
                      styles.rankingToggleBtn,
                      // 横の余白は評価別ランキングの切替ボタンと同じ（iPad で窓幅に追従して縮む）。
                      // アイコンの大きさは従来のまま（iPhone の見た目を変えないため）
                      { borderColor: active ? theme.colors.primary : themedFrameBorder(theme), paddingHorizontal: rs(8, 32) },
                      active && { backgroundColor: theme.colors.primary },
                    ]}
                  >
                    <Ionicons
                      name={icon}
                      size={Math.max(theme.fontSize.md, rs(16, 18))}
                      color={active ? theme.colors.primaryText : theme.colors.textSecondary}
                    />
                  </Pressable>
                );
              })}
            </View>
          ) : undefined}
        />
        {!isSectionCollapsed('heatmap') && (
          <Pressable
            style={({ pressed }) => [
              styles.card,
              { backgroundColor: theme.colors.surface },
              focusedItem?.kind === 'heatmap' && { borderWidth: 2, borderColor: theme.colors.primary },
              pressed && { opacity: 0.7 },
            ]}
            onPress={() => { setFocusedItem({ kind: 'heatmap' }); openRecordSheet(); }}
          >
            <ActivityHeatmap data={heatmapData} goal={heatmapGoal} />
          </Pressable>
        )}
      </View>

      {/* 今日のサマリー */}
      <View
        style={styles.section}
        onLayout={(e) => { sectionOffsets.current.today = e.nativeEvent.layout.y; sectionOffsets.current.todayHeight = e.nativeEvent.layout.height; }}
      >
        <CollapsibleSectionTitle
          title={t('stats.todaySummary')}
          collapsed={isSectionCollapsed('today')}
          onToggle={() => toggleStatsSection('today')}
          focused={focusedItem?.kind === 'title' && focusedItem.id === 'today'}
          onInfo={() => setSectionInfoModal({ title: t('stats.todaySummary'), message: <InfoContent text={t('stats.todaySummaryInfoMessage') + collapseHint} /> })}
          infoLabel={t('stats.todaySummaryInfoLabel')}
        />
        {!isSectionCollapsed('today') && (
        <Pressable
          style={({ pressed }) => [
            styles.card,
            { backgroundColor: theme.colors.surface },
            focusedItem?.kind === 'today' && { borderWidth: 2, borderColor: theme.colors.primary },
            pressed && { opacity: 0.7 },
          ]}
          onPress={() => { setFocusedItem({ kind: 'today' }); if (activeSheet === 'today') closeSheet(); else openSheet('today'); }}
        >
          <View style={styles.masteryHeader}>
            <Text style={[styles.masteryDeckName, { color: theme.colors.text, fontSize: theme.fontSize.md }]} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>{t('stats.todayCompletionLabel')}</Text>
            <Text style={[styles.progressPct, { color: theme.colors.primary, fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>{todayDigestPct === null ? '—' : `${todayDigestPct}%`}</Text>
          </View>
          <View style={[styles.progressBarBg, styles.todayBar, { backgroundColor: theme.colors.progressBg }]}>
            {todayReviewed > 0 && <View style={{ flex: todayReviewed, backgroundColor: FILTER_COLORS.learned }} />}
            {todayDue > 0 && <View style={{ flex: todayDue, backgroundColor: FILTER_COLORS.due }} />}
          </View>
          <Text style={[styles.progressSubLabel, { color: theme.colors.textTertiary, fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}>
            {t('common.learned')}: {todayReviewed}{'        '}{t('common.due')}: {todayDue}
          </Text>
        </Pressable>
        )}
      </View>

      {/* 全体学習率 */}
      <View
        style={styles.section}
        onLayout={(e) => { sectionOffsets.current.total = e.nativeEvent.layout.y; sectionOffsets.current.totalHeight = e.nativeEvent.layout.height; }}
      >
        <CollapsibleSectionTitle
          title={t('stats.totalProgress')}
          collapsed={isSectionCollapsed('total')}
          onToggle={() => toggleStatsSection('total')}
          focused={focusedItem?.kind === 'title' && focusedItem.id === 'total'}
          onInfo={() => setSectionInfoModal({ title: t('stats.totalProgress'), message: <InfoContent text={t('stats.totalProgressInfoMessage') + collapseHint} /> })}
          infoLabel={t('stats.totalProgressInfoLabel')}
        />
        {!isSectionCollapsed('total') && (
        <Pressable
          style={({ pressed }) => [
            styles.card,
            { backgroundColor: theme.colors.surface },
            focusedItem?.kind === 'total' && { borderWidth: 2, borderColor: theme.colors.primary },
            pressed && { opacity: 0.7 },
          ]}
          onPress={() => { setFocusedItem({ kind: 'total' }); if (activeSheet === 'total') closeSheet(); else openSheet('total'); }}
        >
          <View style={styles.masteryHeader}>
            <Text style={[styles.masteryDeckName, { color: theme.colors.text, fontSize: theme.fontSize.md }]} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>{t('stats.allDecks')}</Text>
            <Text style={[styles.progressPct, { color: theme.colors.primary, fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>{learnedPct}%</Text>
          </View>
          <View style={[styles.progressBarBg, { backgroundColor: theme.colors.progressBg }]}>
            <View style={[styles.progressBarFill, { width: `${learnedPct}%` }]} />
          </View>
          <Text style={[styles.progressSubLabel, { color: theme.colors.textTertiary, fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}>
            {t('common.learned')}: {learned}{'        '}{t('common.new')}: {unlearned}
          </Text>
        </Pressable>
        )}
      </View>

      {/* デッキ別習熟度 */}
      {sortedDeckMastery.length > 0 && (
        <View style={styles.section} onLayout={(e) => { sectionOffsets.current.mastery = e.nativeEvent.layout.y; }}>
          <CollapsibleSectionTitle
            title={t('stats.deckMastery')}
            collapsed={isSectionCollapsed('mastery')}
            onToggle={() => toggleStatsSection('mastery')}
          focused={focusedItem?.kind === 'title' && focusedItem.id === 'mastery'}
            onInfo={() => setSectionInfoModal({ title: t('stats.deckMastery'), message: <InfoContent text={t('stats.deckMasteryInfoMessage') + collapseHint} /> })}
            infoLabel={t('stats.deckMasteryInfoLabel')}
          />
          {!isSectionCollapsed('mastery') && (
          <View style={styles.deckMasteryList} onLayout={(e) => { sectionOffsets.current.masteryList = e.nativeEvent.layout.y; }}>
            {sortedDeckMastery.map((m, idx) => {
              const deck = deckMap[m.deckId];
              if (!deck) return null;
              const isFocused = focusedItem?.kind === 'deck' && focusedItem.idx === idx;
              return (
                <View
                  key={m.deckId}
                  style={[
                    styles.card,
                    { backgroundColor: theme.colors.surface },
                    isFocused && { borderWidth: 2, borderColor: theme.colors.primary },
                  ]}
                  onLayout={(e) => { sectionOffsets.current.decks[idx] = e.nativeEvent.layout.y; sectionOffsets.current.deckHeights[idx] = e.nativeEvent.layout.height; }}
                >
                  <DeckMasteryRow deck={deck} mastery={m} theme={theme} onPress={() => { setFocusedItem({ kind: 'deck', idx }); if (activeSheet === idx) closeSheet(); else openSheet(idx); }} />
                </View>
              );
            })}
          </View>
          )}
        </View>
      )}

      {/* 詳細統計（Pro） */}
      <View
        style={styles.section}
        onLayout={(e) => { sectionOffsets.current.proSection = e.nativeEvent.layout.y; }}
      >
        {/* Pro バッジは未加入者への訴求用。加入後は出さない（配色・同期など他機能と統一） */}
        <CollapsibleSectionTitle
          title={t('stats.proSection')}
          collapsed={isSectionCollapsed('pro')}
          onToggle={() => toggleStatsSection('pro')}
          focused={focusedItem?.kind === 'title' && focusedItem.id === 'pro'}
          onInfo={() => setShowDetailStatsInfo(true)}
          infoLabel={t('stats.detailStatsInfoLabel')}
          badge={!isPro ? (
            <View style={[styles.proBadge, { backgroundColor: theme.colors.primary }]}>
              <Text style={[styles.proBadgeText, { fontSize: theme.fontSize.xs }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>Pro</Text>
            </View>
          ) : undefined}
        />

        {!isSectionCollapsed('pro') && (isPro ? (
          <>
            {/* 月別学習グラフ（タイトル行：ⓘ はタイトルのすぐ右隣＝評価別ランキングと同じ配置） */}
            <View
              style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 }}
              onLayout={(e) => { sectionOffsets.current.monthly = e.nativeEvent.layout.y; }}
            >
              <Text
                style={[styles.proSubTitle, { color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, marginBottom: 0 }]}
                maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
              >
                {t('stats.monthlyActivity')}
              </Text>
              <Pressable
                onPress={() => setSectionInfoModal({ title: t('stats.monthlyActivity'), message: <InfoContent text={t('stats.monthlyInfoMessage')} /> })}
                hitSlop={8}
                accessibilityLabel={t('stats.monthlyInfoLabel')}
              >
                <Ionicons name="information-circle-outline" size={Math.max(theme.fontSize.lg, 20)} color={theme.colors.textTertiary} />
              </Pressable>
            </View>
            <View
              style={[
                styles.card,
                { backgroundColor: theme.colors.surface, marginBottom: 12 },
                focusedItem?.kind === 'monthly' && { borderWidth: 2, borderColor: theme.colors.primary },
              ]}
              onLayout={(e) => { sectionOffsets.current.monthlyBottom = e.nativeEvent.layout.y + e.nativeEvent.layout.height; }}
            >
              <MonthBarChart
                data={monthlyReviewed}
                theme={theme}
                onSelectMonth={openMonthSheet}
              />
              {/* グレード凡例 */}
              <View style={{ flexDirection: 'row', justifyContent: 'center', gap: rs(12, 40), marginTop: rs(8, 14) }}>
                {MONTH_GRADE_SEGMENTS.map(({ key, color }) => (
                  <View key={key} style={{ flexDirection: 'row', alignItems: 'center', gap: rs(4, 6) }}>
                    <View style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: color }} />
                    <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                      {t(`grade.${key}`)}
                    </Text>
                  </View>
                ))}
              </View>
            </View>

            {/* グレード別ランキング */}
            <View onLayout={(e) => { sectionOffsets.current.ranking = e.nativeEvent.layout.y; sectionOffsets.current.rankingHeight = e.nativeEvent.layout.height; }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              {/* 右端は表示切替ボタン群のため、ⓘ はタイトルの隣に置く */}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text style={[styles.proSubTitle, { color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, marginBottom: 0 }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                  {t('stats.gradeRanking')}
                </Text>
                <Pressable
                  onPress={() => setSectionInfoModal({ title: t('stats.gradeRanking'), message: <InfoContent text={t('stats.gradeRankingInfoMessage')} /> })}
                  hitSlop={8}
                  accessibilityLabel={t('stats.gradeRankingInfoLabel')}
                >
                  <Ionicons name="information-circle-outline" size={Math.max(theme.fontSize.lg, 20)} color={theme.colors.textTertiary} />
                </Pressable>
              </View>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                <Pressable
                  onPress={() => setDeckPickerVisible(true)}
                  accessibilityLabel={t('stats.gradeRankingDeckOpen')}
                  style={[
                    styles.rankingToggleBtn,
                    { borderColor: gradeRankingDeckIds.length > 0 ? theme.colors.primary : themedFrameBorder(theme), paddingHorizontal: rs(8, 32) },
                    gradeRankingDeckIds.length > 0 && { backgroundColor: theme.colors.primary },
                  ]}
                >
                  <Ionicons
                    name="albums-outline"
                    size={Math.max(theme.fontSize.xl, rs(20, 22))}
                    color={gradeRankingDeckIds.length > 0 ? theme.colors.primaryText : theme.colors.textSecondary}
                  />
                </Pressable>
                <Pressable
                  onPress={() => setPeriodPickerVisible(true)}
                  accessibilityLabel={t('stats.gradeRankingPeriodOpen')}
                  style={[
                    styles.rankingToggleBtn,
                    { borderColor: gradeRankingPeriod !== 'all' ? theme.colors.primary : themedFrameBorder(theme), paddingHorizontal: rs(8, 32) },
                    gradeRankingPeriod !== 'all' && { backgroundColor: theme.colors.primary },
                  ]}
                >
                  <Ionicons
                    name="calendar-outline"
                    size={Math.max(theme.fontSize.xl, rs(20, 22))}
                    color={gradeRankingPeriod !== 'all' ? theme.colors.primaryText : theme.colors.textSecondary}
                  />
                </Pressable>
                <Pressable
                  onPress={handleCycleRankingSort}
                  accessibilityLabel={t(
                    gradeRankingSortBy === 'count' ? 'stats.gradeRankingToggleTime'
                    : gradeRankingSortBy === 'time' ? 'stats.gradeRankingToggleRate'
                    : 'stats.gradeRankingToggleCount'
                  )}
                  style={[
                    styles.rankingToggleBtn,
                    // ソートは絞り込みと違い OFF 状態が無い（常にどれかのモードが有効）ため常時青塗り。
                    // モードの区別はアイコンが担う。
                    { borderColor: theme.colors.primary, backgroundColor: theme.colors.primary, paddingHorizontal: rs(8, 32) },
                  ]}
                >
                  <Ionicons
                    name={gradeRankingSortBy === 'rate' ? 'pie-chart-outline' : gradeRankingSortBy === 'time' ? 'timer-outline' : 'podium-outline'}
                    size={Math.max(theme.fontSize.xl, rs(20, 22))}
                    color={theme.colors.primaryText}
                  />
                </Pressable>
              </View>
            </View>
            <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs, marginBottom: (gradeRankingPeriod === 'all' && gradeRankingDeckIds.length === 0) ? 8 : 6 }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}>
              {gradeRankingSortBy === 'time' ? t('stats.gradeRankingModeTime')
                : gradeRankingSortBy === 'rate' ? t('stats.gradeRankingModeRate', { min: GRADE_RANKING_RATE_MIN_TOTAL[gradeRankingPeriod] })
                : t('stats.gradeRankingModeCount')}
            </Text>
            {(gradeRankingPeriod !== 'all' || gradeRankingDeckIds.length > 0) && (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                {gradeRankingDeckIds.map((deckId) => (
                  <Pressable
                    key={deckId}
                    onPress={() => handleDeckToggle(deckId)}
                    style={[styles.filterChip, { backgroundColor: theme.colors.primary }]}
                  >
                    <Ionicons name="close" size={14} color={theme.colors.primaryText} />
                    <Text style={{ color: theme.colors.primaryText, fontSize: theme.fontSize.xs, fontWeight: '600' }} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}>
                      {decks.find((d) => d.id === deckId)?.name ?? t('stats.gradeRankingDeckAll')}
                    </Text>
                  </Pressable>
                ))}
                {gradeRankingPeriod !== 'all' && (
                  <Pressable
                    onPress={() => handlePeriodChange('all')}
                    style={[styles.filterChip, { backgroundColor: theme.colors.primary }]}
                  >
                    <Ionicons name="close" size={14} color={theme.colors.primaryText} />
                    <Text style={{ color: theme.colors.primaryText, fontSize: theme.fontSize.xs, fontWeight: '600' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}>
                      {t(`stats.gradeRankingPeriod${gradeRankingPeriod}` as const)}
                    </Text>
                  </Pressable>
                )}
              </View>
            )}
            {(() => {
              const gradeItems = [
                { grade: 0 as const, labelKey: 'grade.again', color: GRADE_COLORS.again, count: gradeTotals.again, avgMs: gradeAvgTimes.again },
                { grade: 1 as const, labelKey: 'grade.hard',  color: GRADE_COLORS.hard,  count: gradeTotals.hard,  avgMs: gradeAvgTimes.hard  },
                { grade: 2 as const, labelKey: 'grade.good',  color: GRADE_COLORS.good,  count: gradeTotals.good,  avgMs: gradeAvgTimes.good  },
                { grade: 3 as const, labelKey: 'grade.easy',  color: GRADE_COLORS.easy,  count: gradeTotals.easy,  avgMs: gradeAvgTimes.easy  },
              ];
              // rate モードの4ブロックは「各グレードの割合」を表示する（% は付けない。time モードの
              // 「秒」と同様、単位はキャプション側で示す）。分母は**一覧と同じ母集団**＝期間内に
              // min 回以上評価されたカードの評価だけ（fetchGradeTotals）なので、下限を満たすカードが
              // 無ければ合計0＝4つとも「-」になり、「数字はあるのにタップしても空」が起きない。
              const gradeTotalSum = gradeLogTotalSum;
              const displayValues = gradeItems.map(g => gradeRankingSortBy === 'time'
                ? (g.avgMs != null ? (g.avgMs / 1000).toFixed(1) : '-')
                : gradeRankingSortBy === 'rate'
                  ? (gradeTotalSum > 0 ? String(Math.round((g.count / gradeTotalSum) * 100)) : '-')
                  : String(g.count));
              const gradeMaxDigits = Math.max(...displayValues.map(v => v.length));
              // ⚠️ 上部フィルターブロックと**同じ関数**で決める（桁数・窓幅・アプリ/iOS の文字サイズ・
              //    幅のクランプまで全部そろう）。片方だけ規則を変えると、同じ3桁でも画面内で
              //    大きさが食い違う＝実際に踏んだ。評価ブロックは上部より少しだけ内側が広いので、
              //    上部に合わせておけば必ず収まる。
              const gradeCountFontSize = bm.valueSize(gradeMaxDigits);
              const gradeBlockLabelFontSize = bm.labelSize(gradeItems.map((g) => t(g.labelKey)));
              // モード切替で高さがブレないよう、最大想定フォント（1桁時）でブロック高さを固定
              const gradeBlockMinHeight = 20 + Math.ceil(bm.valueSize(1) * 1.35) + 2 + Math.ceil(gradeBlockLabelFontSize * 1.35);
              return (
            <View style={styles.gradeBlockRow}>
              {gradeItems.map(({ grade, labelKey, color }, i) => {
                const isSelected = selectedGradeBlock === grade;
                const value = displayValues[i];
                return (
                  <Pressable
                    key={grade}
                    style={[styles.gradeBlock, { borderColor: color, minHeight: gradeBlockMinHeight, justifyContent: 'center' }, isSelected ? { backgroundColor: color } : { backgroundColor: theme.colors.surface }]}
                    onPress={() => handleGradeBlockTap(grade)}
                  >
                    <Text style={[styles.gradeBlockCount, { color: isSelected ? '#fff' : color, fontSize: gradeCountFontSize }]} allowFontScaling={false} numberOfLines={1}>
                      {value}
                    </Text>
                    <Text style={[styles.gradeBlockLabel, { color: isSelected ? 'rgba(255,255,255,0.85)' : theme.colors.textSecondary, fontSize: gradeBlockLabelFontSize }]} allowFontScaling={false}>
                      {t(labelKey)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
              );
            })()}

            {selectedGradeBlock !== null && (
              <View
                style={styles.gradeCardList}
                onLayout={(e) => { sectionOffsets.current.rankingOuter = e.nativeEvent.layout.y; }}
              >
                {gradeBlockCards.length > 0 && (
                  <Pressable
                    onPress={() => startFocusedReview()}
                    style={({ pressed }) => [styles.focusedReviewBtn, { backgroundColor: FILTER_COLORS.due }, pressed && { opacity: 0.85 }]}
                  >
                    <Ionicons name="play" size={20} color="#FFF" />
                    <Text style={[styles.focusedReviewBtnText, { fontSize: theme.fontSize.lg }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                      {t('stats.focusedReviewStart')}
                    </Text>
                  </Pressable>
                )}
                {/* リスト側の操作（カードのタップ・重点復習・記録対象の絞り込み）はこの小見出しの ⓘ が
                    担当する。セクション見出しの ⓘ は評価ブロックのタップとヘッダーのボタンだけ。
                    ⚠️ 0件でも出す＝絞り込みボタンごと消えると ON のまま解除できなくなる
                    （重点復習ボタンだけは学習するものが無いので0件で隠す）。 */}
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={[styles.proSubTitle, { color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, marginBottom: 0 }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                      {t('stats.gradeRankingListTitle')}
                    </Text>
                    <Pressable
                      onPress={() => setSectionInfoModal({ title: t('stats.gradeRankingListTitle'), message: <InfoContent text={t('stats.gradeRankingListInfoMessage')} /> })}
                      hitSlop={8}
                      accessibilityLabel={t('stats.gradeRankingListInfoLabel')}
                    >
                      <Ionicons name="information-circle-outline" size={Math.max(theme.fontSize.lg, 20)} color={theme.colors.textTertiary} />
                    </Pressable>
                  </View>
                  {/* 「学習履歴が残るカードのみ」＝評価が記録されるカードだけに絞る。ON にすれば
                      重点復習で評価したカードは全部記録されるので、注意書きを読まなくても壊れない。 */}
                  <Pressable
                    onPress={handleToggleRecordableOnly}
                    accessibilityLabel={t('stats.gradeRankingRecordableOnly')}
                    style={[
                      styles.rankingToggleBtn,
                      { borderColor: gradeRankingRecordableOnly ? theme.colors.primary : themedFrameBorder(theme), paddingHorizontal: rs(8, 32) },
                      gradeRankingRecordableOnly && { backgroundColor: theme.colors.primary },
                    ]}
                  >
                    <Ionicons
                      name="funnel-outline"
                      size={Math.max(theme.fontSize.xl, rs(20, 22))}
                      color={gradeRankingRecordableOnly ? theme.colors.primaryText : theme.colors.textSecondary}
                    />
                  </Pressable>
                </View>
                {gradeBlockLoading && gradeBlockCards.length === 0 ? (
                  // 初回：カードなしでローディング中
                  <View style={[styles.card, { backgroundColor: theme.colors.surface, padding: 20, alignItems: 'center' }]}>
                    <ActivityIndicator color={theme.colors.primary} />
                  </View>
                ) : gradeBlockCards.length === 0 ? (
                  <View style={[styles.card, { backgroundColor: theme.colors.surface, padding: 20, alignItems: 'center' }]}>
                    <Text style={{ color: theme.colors.textTertiary, fontSize: theme.fontSize.sm, textAlign: 'center' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                      {/* 空の理由を書き分ける。⚠️ 順番が意味を持つ：まず「下限を満たすカードが
                          1枚も無い」（評価率モードで合計0＝4ブロックが全部「-」）、次に「その評価が
                          0件」、最後に絞り込み。逆順にすると「絞り込みを解除すれば出る」と読めるのに
                          解除しても空、という案内になる。 */}
                      {gradeRankingSortBy === 'rate' && gradeLogTotalSum === 0
                        ? t('stats.gradeRankingEmptyRate', { min: GRADE_RANKING_RATE_MIN_TOTAL[gradeRankingPeriod] })
                        : selectedGradeLogCount === 0
                          ? t('stats.gradeRankingEmpty')
                          : gradeRankingRecordableOnly
                            ? t('stats.gradeRankingEmptyRecordable')
                            : t('stats.gradeRankingEmpty')}
                    </Text>
                  </View>
                ) : (
                  // 切り替え中は既存カードを薄表示、高さを維持してスクロール位置を保持
                  <View
                    style={[styles.gradeCardList, { opacity: gradeBlockLoading ? 0.4 : 1 }]}
                    onLayout={(e) => { sectionOffsets.current.rankingInner = e.nativeEvent.layout.y; }}
                  >
                  {gradeBlockCards.map((card, idx) => {
                    const preview = getCardPreview(JSON.parse(card.frontContent) as Block[], '');
                    const badgeColor = [GRADE_COLORS.again, GRADE_COLORS.hard, GRADE_COLORS.good, GRADE_COLORS.easy][selectedGradeBlock];
                    const isCardFocused = focusedItem?.kind === 'card' && focusedItem.idx === idx;
                    return (
                      // onLayout は外側の View で取る（Swipeable の内側だと y が常に 0 になりフォーカスの自動スクロールが狂う）
                      <View
                        key={card.cardId}
                        onLayout={(e) => {
                          cardLayoutMap.current.set(card.cardId, {
                            y: e.nativeEvent.layout.y,
                            h: e.nativeEvent.layout.height,
                          });
                        }}
                      >
                      {/* 右スワイプ＝ここから学習（カード一覧と同じ）。統計画面なので削除/アーカイブの左スワイプは出さない */}
                      <SwipeToDeleteRow onStudyFromHere={() => { setFocusedItem({ kind: 'card', idx }); startFocusedReview(idx); }}>
                      <Pressable
                        style={({ pressed }) => [
                          styles.card,
                          styles.weakCardRow,
                          { backgroundColor: theme.colors.surface },
                          card.archived && { opacity: 0.55 },
                          isCardFocused && { borderWidth: 2, borderColor: theme.colors.primary },
                          pressed && { opacity: 0.7 },
                        ]}
                        onPress={() => {
                          setFocusedItem({ kind: 'card', idx });
                          pendingFocusRankingRef.current = false;
                          pushChild(`/deck/${card.deckId}/card/${card.cardId}/edit`);
                        }}
                      >
                        <View style={{ flex: 1, gap: 2 }}>
                          <Text style={[styles.weakCardPreview, { color: theme.colors.text, fontSize: theme.fontSize.sm }]} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                            {preview || '—'}
                          </Text>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                            {(() => {
                              const cardDeck = decks.find((d) => d.id === card.deckId);
                              return cardDeck?.iconName ? (
                                <Ionicons name={cardDeck.iconName as any} size={Math.round(13 * theme.fontScale)} color={cardDeck.colorHex === DECK_THEME_COLOR ? theme.colors.primary : (cardDeck.colorHex ?? theme.colors.textTertiary)} />
                              ) : null;
                            })()}
                            <Text style={{ color: theme.colors.textTertiary, fontSize: theme.fontSize.xs, flexShrink: 1 }} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}>
                              {card.deckName}
                            </Text>
                          </View>
                        </View>
                        {card.archived && (
                          <Ionicons name="archive" size={theme.fontSize.lg} color={theme.colors.textTertiary} />
                        )}
                        <Pressable
                          onPress={() => {
                            setFocusedItem({ kind: 'card', idx });
                            pendingFocusRankingRef.current = false;
                            setStatsCardId(card.cardId);
                          }}
                          hitSlop={8}
                          style={{ padding: 4, marginRight: rs(4, 16) }}
                        >
                          <Ionicons name="analytics-sharp" size={theme.fontSize.xxl} color={theme.colors.primary} />
                        </Pressable>
                        <View style={[styles.lapseBadge, { backgroundColor: badgeColor }]}>
                          <Text style={styles.lapseBadgeText} allowFontScaling={false}>
                            {gradeRankingSortBy === 'time'
                              ? (card.avgResponseTimeMs != null ? `${(card.avgResponseTimeMs / 1000).toFixed(1)}${t('common.sec')}` : '-')
                              : gradeRankingSortBy === 'rate'
                                ? t('stats.gradeRate', { pct: card.totalCount > 0 ? Math.round((card.gradeCount / card.totalCount) * 100) : 0, num: card.gradeCount, total: card.totalCount })
                                : t('stats.gradeCount', { count: card.gradeCount })}
                          </Text>
                        </View>
                      </Pressable>
                      </SwipeToDeleteRow>
                      </View>
                    );
                  })}
                  </View>
                )}
              </View>
            )}
            </View>
          </>
        ) : (
          <Pressable
            style={[styles.card, styles.proLockedCard, { backgroundColor: theme.colors.surface }]}
            onPress={() => pushChild('/paywall')}
          >
            <Ionicons name="lock-closed-outline" size={28} color={theme.colors.textSecondary} />
            <Text style={[styles.proLockedTitle, { color: theme.colors.text, fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
              {t('stats.proUpgradePrompt')}
            </Text>
            <View style={styles.proLockedFeatures}>
              {(['proFeatureMonthly', 'proFeatureGradeRanking'] as const).map((key) => (
                <View key={key} style={styles.proLockedFeatureRow}>
                  <Ionicons name="checkmark-circle-outline" size={14} color={theme.colors.primary} />
                  <Text style={[{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}>
                    {t(`stats.${key}`)}
                  </Text>
                </View>
              ))}
            </View>
            <View style={[styles.proLockedBtn, { backgroundColor: theme.colors.primary }]}>
              <Text style={[styles.proLockedBtnText, { fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                {t('pro.upgradeButton')}
              </Text>
            </View>
          </Pressable>
        ))}
      </View>
      </Pressable>
      </ScrollView>
      <DonutSheet
        visible={activeSheet !== null}
        title={sheetTitle}
        iconName={sheetIcon?.iconName}
        colorHex={sheetIcon?.colorHex}
        dist={sheetDist}
        extraStats={sheetExtra}
        header={activeSheet === 'today' && sheetDist ? t('stats.todayDoneOf', { done: todaySheetGraded, count: todaySheetGraded + sheetDist.unlearned }) : undefined}
        grayLabel={activeSheet === 'today' ? t('common.due') : undefined}
        bottomStats={todayBottomStats}
        emptyText={activeSheet === 'today' ? t('stats.todaySheetEmpty') : undefined}
        onClose={closeSheet}
        theme={theme}
      />
      <DonutSheet
        visible={monthlySheetData !== null}
        title={lastMonthlySheet?.title ?? ''}
        iconName={null}
        colorHex={null}
        dist={lastMonthlySheet?.dist ?? null}
        extraStats={lastMonthlySheet?.extra ?? null}
        onClose={() => setMonthlySheetData(null)}
        theme={theme}
      />
      <ShortcutsModal
        visible={showShortcutsModal}
        onClose={() => setShowShortcutsModal(false)}
        groups={STATS_SHORTCUT_GROUPS.map((g) => ({ title: t(g.titleKey), sections: localizeSections(g.sections, t) }))}
      />
      <CardStatsSheet cardId={statsCardId} onClose={() => setStatsCardId(null)} />
      <LearningRecordSheet
        visible={recordSheetVisible}
        onClose={() => setRecordSheetVisible(false)}
        stats={lifetimeStats}
        theme={theme}
      />
      <InfoModal
        visible={showDetailStatsInfo}
        title={t('stats.proSection')}
        message={<InfoContent text={t('stats.sectionCollapseHint')} />}
        onClose={() => setShowDetailStatsInfo(false)}
      />
      <InfoModal
        visible={sectionInfoModal !== null}
        title={lastSectionInfo?.title ?? ''}
        message={lastSectionInfo?.message ?? ''}
        onClose={() => setSectionInfoModal(null)}
      />
      <PeriodPickerSheet
        visible={periodPickerVisible}
        value={gradeRankingPeriod}
        onSelect={handlePeriodChange}
        onClose={() => setPeriodPickerVisible(false)}
        theme={theme}
      />
      <DeckPickerSheet
        visible={deckPickerVisible}
        selectedIds={gradeRankingDeckIds}
        decks={sortedDecks}
        onToggle={handleDeckToggle}
        onClearAll={handleDeckClearAll}
        onClose={() => setDeckPickerVisible(false)}
        theme={theme}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  summarySection: { paddingHorizontal: 16, paddingTop: 16 },
  // paddingBottom は学習タブの下部余白（paddingVertical 8 + 余白フッター120 = 128）に合わせる
  content: { paddingHorizontal: 16, paddingBottom: 128, gap: 4 },
  emptyContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 12 },

  // Summary row
  summaryRow: { flexDirection: 'row', gap: 4, marginHorizontal: -2, marginBottom: 8 },
  // ⚠️ 左右のパディングは `paddingHorizontal: blockPadH`（= rs(4, 16)）を**呼び出し側でインラインに**当てる
  //    （窓を狭めると数字の桁が入らず「1…」に切れるため。評価ブロックの 4 まで詰める）。
  //    上下は minHeight の算出（32 = 16×2）と対になっているので 16 で固定。
  summaryCard: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 16,
    alignItems: 'center',
    justifyContent: 'center',
    margin: 2,
    overflow: 'visible',
    ...SHADOW.card,
  },
  summaryValue: { fontWeight: '700' },
  summaryLabel: { marginTop: 2, textAlign: 'center', fontWeight: '600' },
  streakMedalBadge: { position: 'absolute', top: 2, right: 2 },
  streakMedalBadgePad: { top: 8, right: 8 },

  // Section
  section: { marginTop: 16 },
  sectionTitle: { fontWeight: '700', marginBottom: 8 },
  card: {
    borderRadius: 12,
    padding: 16,
    ...SHADOW.card,
  },

  // Bar chart
  barChart: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' },
  goalLine: { position: 'absolute', left: 0, right: 0, flexDirection: 'row', overflow: 'hidden' },
  goalLegend: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', marginTop: 8 },
  barCol: { flex: 1, alignItems: 'center', justifyContent: 'flex-end', gap: 4 },
  bar: { width: '60%', borderRadius: 4, minHeight: 0 },
  barCount: { textAlign: 'center' },
  barLabel: { textAlign: 'center' },

  // Progress
  progressPct: { fontWeight: '700' },
  progressBarBg: { height: 10, borderRadius: 5, overflow: 'hidden' },
  progressBarFill: { height: '100%', backgroundColor: '#1976D2', borderRadius: 5 },
  progressSubLabel: { marginTop: 6 },
  todayBar: { flexDirection: 'row' },

  // Deck mastery
  deckMasteryList: { gap: 8 },
  masteryRow: { paddingVertical: 10 },
  masteryHeader: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 },
  masteryDeckName: { fontWeight: '600', flex: 1, marginRight: 8 },
  masteryPct: { fontWeight: '700' },
  masteryBarBg: { height: 8, borderRadius: 4, overflow: 'hidden', marginBottom: 4 },
  masteryBarFill: { height: '100%', borderRadius: 4 },
  masterySubLabel: {},

  // Pro section
  proSectionTitle: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
  sectionTitleTap: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  proBadge: { borderRadius: 8, paddingHorizontal: 8, paddingVertical: 2 },
  proBadgeText: { color: '#fff', fontWeight: '700', letterSpacing: 1 },
  proSubTitle: { fontWeight: '600', marginBottom: 6 },
  rankingToggleBtn: {
    borderRadius: 6,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  filterChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 14,
  },
  focusedReviewBtn: {
    flexDirection: 'row',
    borderRadius: 12,
    paddingVertical: 14,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 8,
  },
  focusedReviewBtnText: { fontWeight: '700', color: '#FFF' },
  gradeBlockRow: { flexDirection: 'row', gap: 6, marginBottom: 16 },
  gradeBlock: { flex: 1, borderRadius: 12, borderWidth: 1.5, alignItems: 'center', paddingVertical: 10, paddingHorizontal: 4 },
  gradeBlockCount: { fontWeight: '700' },
  gradeBlockLabel: { marginTop: 2, fontWeight: '600' },
  gradeCardList: { gap: 8 },
  weakCardRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12, gap: 12 },
  weakCardPreview: { fontWeight: '500' },
  lapseBadge: { borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 },
  lapseBadgeText: { color: '#fff', fontWeight: '600' },
  proLockedCard: { alignItems: 'center', gap: 12, paddingVertical: 24 },
  proLockedTitle: { fontWeight: '700', textAlign: 'center' },
  proLockedFeatures: { gap: 4, alignSelf: 'center' },
  proLockedFeatureRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  proLockedBtn: { borderRadius: 10, paddingHorizontal: 24, paddingVertical: 10, marginTop: 4 },
  proLockedBtnText: { color: '#fff', fontWeight: '700' },
});
