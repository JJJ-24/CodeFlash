import { Ionicons } from '@expo/vector-icons';
import { useSQLiteContext } from 'expo-sqlite';
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  BackHandler,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle, Line, Text as SvgText } from 'react-native-svg';

import { InfoContent } from '@/components/InfoContent';
import { HeaderGlassButton } from '@/components/GlassBackButton';
import { useBandAvoidingStyle } from '@/components/HorizontalSafeAreaLayout';
import { gradeCountGap, statsPanelWidth, STATS_PANEL_PADDING_H, useDigitEm, useGradeCountFontSize } from '@/components/stats/gradeCountSize';
import { getCardPreview } from '@/lib/cardPreview';
import { getCardById } from '@/lib/database/cards';
import { getDeckById } from '@/lib/database/decks';
import { resolveDeckIconColors } from '@/lib/deckIconColors';
import { GRADE_COLORS, MAX_FONT_MULTIPLIER, useTheme } from '@/lib/theme';
import { getCardGradeHistory, getCardGradeStats, getCardMasteryInputs, getCardNextReviewDate } from '@/lib/database/reviews';
import { masteryColor, stabilityMasteryPercent } from '@/lib/mastery';
import { localDateDiffDays, localDateOfStored, localDateStr } from '@/lib/database/utils';
import type { CardGradeStats } from '@/lib/database/reviews';
import type { Card, Deck } from '@/types';

interface Props {
  cardId: string | null;
  onClose: () => void;
}

const GRADE_LABELS = ['grade.again', 'grade.hard', 'grade.good', 'grade.easy'] as const;
const GRADE_COLOR_LIST = [GRADE_COLORS.again, GRADE_COLORS.hard, GRADE_COLORS.good, GRADE_COLORS.easy];

const PLOT_MARGIN_LEFT = 56;
const PLOT_MARGIN_RIGHT = 16;
const PLOT_MARGIN_TOP = 24;
const PLOT_MARGIN_BOTTOM = 28;
const PLOT_HEIGHT = 160;
const DOT_R = 5;

export function CardStatsSheet({ cardId, onClose }: Props) {
  const { t } = useTranslation();
  const theme = useTheme();
  const db = useSQLiteContext();
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  // 中身の幅（左右の余白 16 込み）＝白い枠が画面の端から 16pt 内側・最大 640（ドーナツと同じ＝statsPanelWidth）
  const sheetMaxWidth = statsPanelWidth(screenWidth) + 32;

  const [loading, setLoading] = useState(false);
  const [stats, setStats] = useState<CardGradeStats | null>(null);
  const [history, setHistory] = useState<{ grade: number; reviewedAt: string }[]>([]);
  const [nextReviewDate, setNextReviewDate] = useState<string | null>(null);
  const [showMasteryInfo, setShowMasteryInfo] = useState(false);
  const [masteryInputs, setMasteryInputs] = useState<{ easeFactor: number; stabilityDays: number | null } | null>(null);
  const [card, setCard] = useState<Card | null>(null);
  const [deck, setDeck] = useState<Deck | null>(null);

  const visible = cardId !== null;
  const [mounted, setMounted] = useState(visible);
  const progress = useSharedValue(visible ? 1 : 0);
  const bandAvoid = useBandAvoidingStyle();
  // 評価の数字の大きさ＝ドーナツと同じ計算（components/stats/gradeCountSize.tsx）。フックなので早期 return より前で呼ぶ
  const { digitEm, probe: digitProbe } = useDigitEm(styles.gradeCount);
  const { fontSize: gradeCountFontSize, onRowLayout: onGradeRowLayout } = useGradeCountFontSize(
    theme, [stats?.again ?? 0, stats?.hard ?? 0, stats?.good ?? 0, stats?.easy ?? 0], digitEm, 4,
  );

  // 開いたら描画を始める（閉じるときはアニメーションの終わりで外す）（062 Phase 4：effect の先頭で同期的に空にすると lint の set-state-in-effect＋描画の後に1コマ古い値が見える。レンダー中に直す）
  if (visible && !mounted) setMounted(true);
  useEffect(() => {
    if (visible) {
      progress.value = withTiming(1, { duration: 260, easing: Easing.out(Easing.cubic) });
    } else {
      progress.value = withTiming(
        0,
        { duration: 220, easing: Easing.in(Easing.cubic) },
        (finished) => {
          if (finished) runOnJS(setMounted)(false);
        },
      );
    }
  }, [visible, progress]);

  useEffect(() => {
    if (!mounted) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [mounted, onClose]);

  const overlayStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
  }));
  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: (1 - progress.value) * screenHeight }],
  }));

  // カードが変わったら読み込み中に（062 Phase 4：effect の先頭で同期的に空にすると lint の set-state-in-effect＋描画の後に1コマ古い値が見える。レンダー中に直す）
  const [prevCardId, setPrevCardId] = useState(cardId);
  if (cardId !== prevCardId) {
    setPrevCardId(cardId);
    if (cardId) {
      setLoading(true);
      // 前に開いたカードの名前が一瞬出ないように（数字は loading が隠すが、カードの行は固定部分なので隠れない）
      setCard(null);
      setDeck(null);
      setShowMasteryInfo(false);
    }
  }
  useEffect(() => {
    if (!cardId) return;
    Promise.all([
      getCardGradeStats(db, cardId),
      getCardGradeHistory(db, cardId),
      getCardNextReviewDate(db, cardId),
      getCardMasteryInputs(db, cardId),
      getCardById(db, cardId).then(async (c) => ({
        c,
        d: c ? await getDeckById(db, c.deckId) : null,
      })),
    ])
      .then(([s, h, n, m, { c, d }]) => {
        setStats(s);
        setHistory(h);
        setNextReviewDate(n);
        setMasteryInputs(m);
        setCard(c);
        setDeck(d);
      })
      .finally(() => setLoading(false));
  }, [cardId, db]);

  const total = stats ? stats.again + stats.hard + stats.good + stats.easy : 0;

  const avgTimes = stats
    ? [stats.avgTimeAgain, stats.avgTimeHard, stats.avgTimeGood, stats.avgTimeEasy]
    : [null, null, null, null];

  const counts = stats ? [stats.again, stats.hard, stats.good, stats.easy] : [0, 0, 0, 0];

  // 正答率＝再考以外の割合（FSRS は苦手も正解として扱う。学習完了画面・統計のドーナツと同じ定義）
  const correctRate = total > 0
    ? Math.round((((stats?.hard ?? 0) + (stats?.good ?? 0) + (stats?.easy ?? 0)) / total) * 100)
    : 0;

  // 次回学習日までの日数
  // ⚠️ 予定日はローカルの日付で数える（先頭10文字は UTC の日付＝日本では明日の朝の予定が「今日」と出ていた・2026-11-19 修正）
  const nextReviewDiffDays = nextReviewDate
    ? localDateDiffDays(localDateStr(new Date()), localDateOfStored(nextReviewDate))
    : null;
  const nextReviewValue = nextReviewDiffDays === null ? null
    : nextReviewDiffDays <= 0 ? t('stats.nextReviewToday')
    : nextReviewDiffDays === 1 ? t('stats.nextReviewTomorrow')
    : String(nextReviewDiffDays);
  const nextReviewUnit = nextReviewDiffDays !== null && nextReviewDiffDays > 1
    ? t('stats.unitDaysLater')
    : '';

  // 習熟度＝安定度から（lib/mastery.ts・デッキ別習熟度と同じ式）。画面では「安定度」と呼ばず「習熟度（◯日）」（FSRS の用語を出さない・2026-11-21）。
  // 「易しさ」（難易度から＝easeMasteryPercent）の帯は 2026-11-21 に非表示にした（97540ed で安定度と並べて見比べ、デッキ別習熟度を安定度へ置き換えたため）。
  // また比較・切り替えで出すなら、この配列に { key: 'ease', label: 易しさ, pct: easeMasteryPercent(masteryInputs.easeFactor) } を足す（値は getCardMasteryInputs が読んでいる）
  const masteryRows = masteryInputs
    ? [
        {
          key: 'stability',
          info: true,
          // 日数は整数（見込みの値なので小数で精密に見せない）・1日未満は「0日」と出さない（覚えていないように読める）
          label: masteryInputs.stabilityDays != null && masteryInputs.stabilityDays < 1
            ? t('stats.cardMasteryLabelUnderOneDay')
            : t('stats.cardMasteryLabel', {
                days: masteryInputs.stabilityDays == null ? '—' : String(Math.round(masteryInputs.stabilityDays)),
              }),
          pct: stabilityMasteryPercent(masteryInputs.stabilityDays),
        },
      ]
    : [];

  if (!mounted) return null;

  // RN Modal に載せる＝ヘッダー・タブバー・Duo の帯まで覆う（統計タブでは画面の中に重ねるとタブバーが押せた・2026-11-09）。
  // 提示は animationType="none"＝開いた直後からタッチが届く。外すのはアニメーションの終わり（mounted）
  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose}>
    <View style={StyleSheet.absoluteFill} pointerEvents={visible ? 'box-none' : 'none'}>
      <Animated.View style={[styles.overlay, overlayStyle]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
      </Animated.View>
      <Animated.View style={[styles.sheetWrapper, bandAvoid, sheetStyle]} pointerEvents="box-none">
        {/* 学習の記録と同じ作り＝ヘッダーは chrome＋細い線・本文は background・統計は白い枠の中 */}
        <View style={[styles.sheet, { backgroundColor: theme.colors.background }]}>
        {/* Header（全幅・タイトル中央） */}
        <View style={[styles.header, { backgroundColor: theme.colors.chrome, borderBottomColor: theme.colors.chromeBorder, justifyContent: 'center' }]}>
          <Text style={[styles.headerTitle, { color: theme.colors.text, fontSize: theme.fontSize.lg, textAlign: 'center' }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
            {t('stats.cardStatsTitle')}
          </Text>
        </View>
        {/* 閉じるボタン（画面右上 absolute） */}
        <View style={{ position: 'absolute', top: 14, right: 16, zIndex: 1 }}>
          <HeaderGlassButton icon="close" color={theme.colors.textSecondary} onPress={onClose} />
        </View>
        {/* どのカードの統計か（行がシートに隠れることがあり、検索・タグ・ランキングはデッキも混ざる）。記録の無いカードでも出す */}
        {card && (
          <View style={[styles.cardInfo, { maxWidth: sheetMaxWidth }]}>
            <Text
              numberOfLines={2}
              style={{ color: theme.colors.text, fontSize: theme.fontSize.sm }}
              maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
            >
              {getCardPreview(card.frontContent, t('card.imageBlock')) || t('card.noText')}
            </Text>
            {deck && (
              <View style={styles.deckRow}>
                {deck.iconName && (
                  <Ionicons
                    name={deck.iconName as any}
                    size={theme.fontSize.sm}
                    color={resolveDeckIconColors(deck.colorHex, theme).color}
                  />
                )}
                <Text
                  numberOfLines={1}
                  style={{ flexShrink: 1, color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                >
                  {deck.name}
                </Text>
              </View>
            )}
          </View>
        )}
        {/* flexShrink：シートの上限（80%）を超えたら統計の部分だけスクロールする（カードの行のぶん高くなるので、無いと下が切れて届かない） */}
        <View style={{ maxWidth: sheetMaxWidth, width: '100%', alignSelf: 'center', flexShrink: 1 }}>

        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator color={theme.colors.primary} />
          </View>
        ) : total === 0 ? (
          <View style={styles.center}>
            <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.md }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
              {t('stats.cardNoData')}
            </Text>
          </View>
        ) : (
          <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            <View style={[styles.panel, { backgroundColor: theme.colors.surface }]}>
            {/* 評価数合計 */}
            <Text style={{ textAlign: 'center' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
              <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }}>
                {t('stats.totalLabel')}
              </Text>
              <Text style={{ color: theme.colors.text, fontSize: theme.fontSize.xl, fontWeight: '700' }}>
                {total}
              </Text>
              <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }}>
                {t('stats.totalUnit')}
              </Text>
            </Text>

            {/* 習熟度（デッキ別習熟度の1行と同じ形＝デッキの帯はこの値の平均） */}
            {masteryRows.length > 0 && (
              <View style={styles.masteryBlock}>
                {masteryRows.map((r) => {
                  const color = masteryColor(r.pct);
                  return (
                    <View key={r.key}>
                      <View style={styles.masteryHeader}>
                        <View style={styles.masteryLabelRow}>
                          <Text style={[styles.masteryLabel, { color: theme.colors.text, fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                            {r.label}
                          </Text>
                          {/* ⓘ はアイコンだけで開く・帯の下に展開（設定の ⓘ と同じ＝塗りで開いていることを示す） */}
                          {r.info && (
                            <Pressable onPress={() => setShowMasteryInfo((v) => !v)} hitSlop={8}>
                              <Ionicons
                                name={showMasteryInfo ? 'information-circle' : 'information-circle-outline'}
                                size={Math.max(theme.fontSize.md, 18)}
                                color={theme.colors.textTertiary}
                              />
                            </Pressable>
                          )}
                        </View>
                        <Text style={[styles.masteryPct, { color, fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                          {r.pct}%
                        </Text>
                      </View>
                      <View style={[styles.masteryBarBg, { backgroundColor: theme.colors.progressBg }]}>
                        <View style={[styles.masteryBarFill, { width: `${r.pct}%`, backgroundColor: color }]} />
                      </View>
                    </View>
                  );
                })}
              </View>
            )}
            {/* 説明は帯（幅 2/3）ではなく枠の幅で出す＝iPhone で帯の幅だと1行が短すぎる */}
            {masteryRows.length > 0 && showMasteryInfo && (
              <View style={[styles.masteryInfoBox, { backgroundColor: theme.colors.background }]}>
                <InfoContent text={t('stats.cardMasteryInfo')} />
              </View>
            )}

            <View style={[styles.sectionSeparator, { backgroundColor: theme.colors.border, marginTop: 12 }]} />

            {/* Grade counts */}
            <View style={[styles.gradeGrid, { marginTop: 12, gap: gradeCountGap(theme, screenWidth) }]} onLayout={onGradeRowLayout}>
              {digitProbe}
              {GRADE_LABELS.map((labelKey, i) => (
                <View key={i} style={styles.gradeCell}>
                  <Text style={[styles.gradeCount, { color: GRADE_COLOR_LIST[i], fontSize: gradeCountFontSize }]} numberOfLines={1} allowFontScaling={false}>
                    {counts[i]}
                  </Text>
                  <Text style={[styles.gradeLabel, { color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                    {t(labelKey)}
                  </Text>
                  <Text style={[styles.gradeAvg, { color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                    {avgTimes[i] != null ? `${(avgTimes[i]! / 1000).toFixed(1)}${t('common.sec')}` : '—'}
                  </Text>
                </View>
              ))}
            </View>

            <View style={[styles.sectionSeparator, { backgroundColor: theme.colors.border, marginTop: 12 }]} />

            {/* 正答率・次回予定・平均時間（学習完了画面と同レイアウト） */}
            <View style={styles.statRow}>
              <View style={styles.statItem}>
                <Text
                  style={[styles.statValue, { color: theme.colors.text, fontSize: theme.fontSize.xl }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                >
                  {correctRate}
                </Text>
                <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                  {t('stats.correctRate')}
                </Text>
                <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                  {t('stats.unitPercent')}
                </Text>
              </View>
              <View style={styles.statItem}>
                <Text
                  style={[styles.statValue, { color: theme.colors.text, fontSize: theme.fontSize.xl }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                >
                  {nextReviewValue ?? '—'}
                </Text>
                <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                  {t('stats.nextReview')}
                </Text>
                <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                  {nextReviewUnit}
                </Text>
              </View>
              <View style={styles.statItem}>
                <Text
                  style={[styles.statValue, { color: theme.colors.text, fontSize: theme.fontSize.xl }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                >
                  {stats?.avgTime != null ? (stats.avgTime / 1000).toFixed(1) : '—'}
                </Text>
                <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                  {t('stats.avgResponseTime')}
                </Text>
                <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                  {t('stats.unitSeconds')}
                </Text>
              </View>
            </View>

            {/* Scatter plot */}
            {history.length >= 2 && (
              <View style={{ marginTop: 16 }}>
                <View style={{ backgroundColor: theme.colors.background, borderRadius: 12, paddingTop: 8, paddingBottom: 4, width: '100%', alignItems: 'stretch' }}>
                  <ScatterPlot history={history} theme={theme} t={t} />
                </View>
                <View style={styles.reviewDatesRow}>
                  <View style={{ flexDirection: 'row' }}>
                    <Text style={[{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                      {t('stats.firstLabel')}
                    </Text>
                    <Text style={[{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                      {localDateStr(new Date(history[0].reviewedAt))}
                    </Text>
                  </View>
                  <View style={{ flexDirection: 'row' }}>
                    <Text style={[{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                      {t('stats.lastLabel')}
                    </Text>
                    <Text style={[{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                      {localDateStr(new Date(history[history.length - 1].reviewedAt))}
                    </Text>
                  </View>
                </View>
              </View>
            )}
            </View>
          </ScrollView>
        )}
        </View>
        </View>
      </Animated.View>
    </View>
    </Modal>
  );
}

function ScatterPlot({ history, theme, t }: { history: { grade: number; reviewedAt: string }[]; theme: ReturnType<typeof useTheme>; t: (key: string) => string }) {
  const n = history.length;
  const plotW = 320 - PLOT_MARGIN_LEFT - PLOT_MARGIN_RIGHT;
  const plotH = PLOT_HEIGHT - PLOT_MARGIN_TOP - PLOT_MARGIN_BOTTOM;

  const xPad = 10;
  const xScale = (i: number) => PLOT_MARGIN_LEFT + xPad + (n <= 1 ? (plotW - xPad * 2) / 2 : (i / (n - 1)) * (plotW - xPad * 2));
  const yScale = (g: number) => PLOT_MARGIN_TOP + plotH - (g / 3) * plotH;

  const yLabels = [
    { g: 0, key: 'grade.again' },
    { g: 1, key: 'grade.hard' },
    { g: 2, key: 'grade.good' },
    { g: 3, key: 'grade.easy' },
  ];

  return (
    <Svg width="100%" height={PLOT_HEIGHT} viewBox={`0 0 320 ${PLOT_HEIGHT}`}>
      {/* Grid lines + Y labels */}
      {yLabels.map(({ g, key }) => {
        const y = yScale(g);
        return (
          <Line
            key={g}
            x1={PLOT_MARGIN_LEFT}
            y1={y}
            x2={320 - PLOT_MARGIN_RIGHT}
            y2={y}
            stroke={theme.dark ? theme.colors.border : '#DCDCDC'}
            strokeWidth={0.8}
          />
        );
      })}
      {yLabels.map(({ g, key }) => {
        const y = yScale(g);
        return (
          <SvgText
            key={g}
            x={PLOT_MARGIN_LEFT - 4}
            y={y + 4}
            textAnchor="end"
            fontSize={theme.fontSize.sm}
            fill={theme.colors.textSecondary}
          >
            {t(key)}
          </SvgText>
        );
      })}

      {/* Dots */}
      {history.map((h, i) => {
        const isLatest = i === n - 1;
        const cx = xScale(i);
        const cy = yScale(h.grade);
        return (
          <React.Fragment key={i}>
            <Circle
              cx={cx}
              cy={cy}
              r={DOT_R}
              fill={GRADE_COLOR_LIST[h.grade]}
              opacity={0.85}
            />
            {isLatest && (
              <>
                <Circle
                  cx={cx}
                  cy={cy}
                  r={DOT_R + 3}
                  fill="none"
                  stroke={theme.colors.primary}
                  strokeWidth={2}
                />
                <SvgText
                  x={cx}
                  y={cy + DOT_R + 16}
                  textAnchor="middle"
                  fontSize={theme.fontSize.xs}
                  fill={theme.colors.primary}
                  fontWeight="600"
                >
                  {t('stats.latest')}
                </SvgText>
              </>
            )}
          </React.Fragment>
        );
      })}
    </Svg>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  sheetWrapper: {
    ...StyleSheet.absoluteFill,
    justifyContent: 'flex-end',
  },
  sheet: {
    maxHeight: '80%',
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerTitle: {
    fontWeight: '700',
  },
  cardInfo: {
    width: '100%',
    alignSelf: 'center',
    gap: 4,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 4,
  },
  deckRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  center: {
    height: 120,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 32,
  },
  // 統計の白い枠（学習の記録の数字の枠と同じ角丸）
  panel: {
    borderRadius: 12,
    paddingVertical: 16,
    paddingHorizontal: STATS_PANEL_PADDING_H,
  },
  gradeGrid: {
    flexDirection: 'row',
  },
  // 習熟度（統計タブのデッキ別習熟度の行と同じ帯）
  // 幅は下の3つ並び（statRow＝3等分）の「正答率の中心〜平均の中心」＝2/3・中央寄せ（端末の幅・文字サイズによらず揃う）
  masteryBlock: { marginTop: 12, gap: 10, width: `${200 / 3}%`, alignSelf: 'center' },
  masteryInfoBox: { borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, marginTop: 8 },
  masteryHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  masteryLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, marginRight: 8 },
  masteryLabel: { fontWeight: '600', flexShrink: 1 },
  masteryPct: { fontWeight: '700', fontVariant: ['tabular-nums'] },
  masteryBarBg: { height: 8, borderRadius: 4, overflow: 'hidden' },
  masteryBarFill: { height: '100%', borderRadius: 4 },
  gradeCell: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  gradeCount: {
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  gradeLabel: {
    fontWeight: '600',
  },
  gradeAvg: {},
  sectionSeparator: {
    height: StyleSheet.hairlineWidth,
  },
  // ドーナツのシートの「正答率・学習・平均」と同じ並べ方＝3つで幅を等分（各項目の中央寄せ）。
  // かつては幅 100 固定＋間隔 32 で、白い枠より広く左右の項目が端に張り付き、真ん中との間が空いて見えた
  statRow: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignSelf: 'center',
    width: '100%',
    paddingTop: 16,
    paddingBottom: 4,
  },
  statItem: {
    alignItems: 'center',
    gap: 4,
    flex: 1,
  },
  // ドーナツのシートの「正答率・学習・平均」と同じ大きさ（xl）・桁で幅が揺れない数字
  statValue: { fontWeight: '700', fontVariant: ['tabular-nums'] },
  reviewDatesRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 24,
    marginTop: 8,
  },
});
