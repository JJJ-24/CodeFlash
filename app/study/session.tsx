import { Ionicons, MaterialIcons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import {
  Stack,
  useFocusEffect,
  useIsFocused,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  AppState,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
  type ScrollViewInstance,
} from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import { constants as KeyCommand } from "react-native-key-command";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Path, Text as SvgText } from "react-native-svg";

import { BackFab, GlassFab, HeaderBackButton } from '@/components/GlassBackButton';
import { useLatestRef } from '@/hooks/useLatestRef';
import { ConfirmModal } from "@/components/ConfirmModal";
import { BlocksView } from "@/components/study/BlocksView";
import { FlipCard, type FlipCardRef } from "@/components/study/FlipCard";
import { LinksSheet } from "@/components/study/LinksSheet";
import { ShortcutsModal } from "@/components/study/ShortcutsModal";
import { TagSheet } from "@/components/study/TagSheet";
import { StudyTimer } from "@/components/study/StudyTimer";
import { HeaderBottomLine } from '@/components/HeaderBottomLine';
import { BandColumn } from '@/components/BandColumn';
import { BAND_BUTTON_SIZE, BandContent, useVerticalBand } from '@/components/HorizontalSafeAreaLayout';
import { useCodeBlockSelection } from "@/hooks/useCodeBlockSelection";
import { useSpeech } from "@/hooks/useSpeech";
import { useFabScrollInset } from "@/hooks/useFabScrollInset";
import { useStudyTimer } from "@/hooks/useStudyTimer";
import { blocksToSpeech } from "@/lib/blocksToSpeech";
import { isRemoteKeyboardEvent } from "@/lib/keyboardEvent";
import { autoSpeaksSide, scriptLangsForSide, type SpeechAutoMode } from "@/lib/speech";
import { KEY_END, KEY_HOME, KEY_PAGE_DOWN, KEY_PAGE_UP, useKeyCommands } from "@/lib/useKeyCommands";
import { useLockedHeaderHeights } from "@/lib/useLockedTopInset";
import { useStudySession } from "@/hooks/useStudySession";
import { useSwipeGesture } from "@/hooks/useSwipeGesture";
import {
  DONUT_CX,
  DONUT_CY,
  DONUT_INNER_R,
  DONUT_R,
  DONUT_SIZE,
  donutArcPath,
} from "@/lib/donut";
import { FlipSuppressContext, type PyPagesNav } from "@/lib/FlipSuppressContext";
import { InteractivePreviewContext } from "@/lib/InteractivePreviewContext";
import { getReviewByCardId, getTodayReviewedCount } from "@/lib/database/reviews";
import { shouldFireStudyGoal } from "@/lib/studyGoal";
import { addTagToCard, createTag, getAllTags, getTagsByCardId, removeTagFromCard } from "@/lib/database/tags";
import { cancelTodayGoalReminders, scheduleFromDb, setStudySessionActive, setStudyTimerUiVisible, updateBadgeCount } from "@/lib/notifications";
import type { Grade } from "@/lib/sm2";
import type { Block, Tag } from "@/types";
import { extractLinks } from "@/lib/study/extractLinks";
import { resolveDeckIconColors } from "@/lib/deckIconColors";
import { GRADE_COLORS, FILTER_COLORS, SHADOW, useTheme, MAX_FONT_MULTIPLIER, fontSizeForDigits, themedFrameBorder, PRIMARY_COLOR } from "@/lib/theme";
import { resolveTagColor } from "@/lib/tagColors";
import { useDeckStore } from "@/store/decks";
import { usePendingFocusStore } from "@/store/pendingFocus";
import { useProStore } from "@/store/pro";
import { useReviewStore } from "@/store/reviews";
import { useSettingsStore } from "@/store/settings";
import { useTagStore } from "@/store/tags";
import { isBlurKeepingEdit, isEditHeld } from "@/lib/alertFocus";

const SCROLL_STEP = 200;
// 画面下の前後ボタンの長押しオートリピート（キーボード長押しに相当）。
// 押下から HOLD_INITIAL_DELAY_MS 後に連続送り開始、以後 HOLD_REPEAT_MS 間隔で送る。
// HOLD_REPEAT_MS は useSwipeGesture の RAPID_WINDOW_MS（200ms）未満にして「連打＝スナップ」に乗せる。
const HOLD_INITIAL_DELAY_MS = 350;
const HOLD_REPEAT_MS = 120;

const GRADES: { grade: Grade; labelKey: string; color: string }[] = [
  { grade: 0, labelKey: "grade.again", color: GRADE_COLORS.again },
  { grade: 1, labelKey: "grade.hard", color: GRADE_COLORS.hard },
  { grade: 2, labelKey: "grade.good", color: GRADE_COLORS.good },
  { grade: 3, labelKey: "grade.easy", color: GRADE_COLORS.easy },
];

// 049: 読み上げ FAB（下段の ◀ と同じ 56 丸）と、下段との間隔。
const SPEAK_FAB_SIZE = 56;
const SPEAK_FAB_GAP = 8;
/** 読み上げ中のガラスの青の濃さ（16進の不透明度＝`33` で約20%）。＋ などの青いガラスより薄く＝本文や評価ボタンより目立たせない */
const SPEAKING_TINT_ALPHA = '33';
/** 下段の中身の最低の高さ＝表面の ◀ ▶ の丸（`styles.navFab`）。評価ボタンもこの高さにそろえる */
const BOTTOM_ROW_MIN_HEIGHT = 56;
/** `styles.bottom` の下の余白。全画面の ◀ ▶ を通常モードと同じ高さに置く計算にも使う */
const BOTTOM_BAR_PADDING_BOTTOM = 32;
/** `styles.bottom` の上下の余白（paddingTop 8＋paddingBottom）。全画面の読み上げ FAB の位置の計算に使う */
const BOTTOM_BAR_PADDING_V = 8 + BOTTOM_BAR_PADDING_BOTTOM;
/**
 * 読み上げ FAB を出しているあいだ、カード面のスクロールに足す下端の余白。
 *
 * **`contentContainerStyle` の `paddingBottom` ではなく `contentInset` を使う**。
 * `faceContent` は `flexGrow:1 + justifyContent:'center'` なので、padding を足すと
 * **短いカードで内容が上へずれる**（中央寄せの箱が縮むため）。`contentInset` は
 * レイアウトを変えずスクロール可能範囲だけを伸ばすので、
 * 「長いカードでも最後の行がボタンに隠れない」だけを実現できる。
 * ⚠️ 付けるのは中身の下端がボタンの位置まで来るときだけ（`useFabScrollInset`）＝常に付けると
 * 画面に収まる短いカードまでこのぶんスクロールできてしまう（中身が `flexGrow:1` で枠いっぱいのため）。
 */
const SPEAK_FAB_SCROLL_INSET = SPEAK_FAB_SIZE + SPEAK_FAB_GAP;
/** 046: 目標達成ピルの表示時間。ArchivePill（2500ms）と同じ長さに揃える。 */
const GOAL_PILL_DURATION_MS = 2500;
/** 046: 目標達成ピルの上端。通常モードは進捗行の下、全画面はヘッダー＋進捗バー（≈88）の下。
 *  ⚠️ **中央に出さない**＝学習中はカード本文を読んでいるので、中央だと読んでいる場所に被る。 */
const GOAL_PILL_TOP = 12;
const GOAL_PILL_TOP_FULLSCREEN = 96;

const SESSION_SHORTCUT_SECTIONS = [
  { titleKey: "shortcut.catDisplay", items: [
    { key: "Space", descKey: "shortcut.flip" },
    { key: "M", descKey: "shortcut.memo" },
    { key: "F", descKey: "shortcut.fullscreen" },
    { key: "U / D", descKey: "shortcut.scrollUpDown" },
    { key: "⇧U / ⇧D", descKey: "shortcut.scrollTopBottom" },
    { key: "W", descKey: "shortcut.links" },
  ] },
  { titleKey: "shortcut.catFocus", items: [
    { key: "J / K", descKey: "shortcut.focusNextPrev" },
    { key: "R", descKey: "shortcut.runFocused" },
    { key: "Return", descKey: "shortcut.editFocused" },
    // 058：選択中のコードブロックのプレビュー枠（カード編集と同じキー）
    { key: "V", descKey: "shortcut.previewSourceToggle", pro: true },
    { key: "⇧F", descKey: "shortcut.previewExpand", pro: true },
    { key: "⇧R", descKey: "shortcut.previewReset" },
  ] },
  { titleKey: "shortcut.catNavigate", items: [
    { key: ", / .", descKey: "shortcut.nextPrev" },
    { key: "P", descKey: "shortcut.pencil" },
    { key: "Q", descKey: "shortcut.finishSession" },
    { key: "B", descKey: "shortcut.back" },
  ] },
  { titleKey: "shortcut.catAction", items: [
    { key: "1–4", descKey: "shortcut.grade" },
    { key: "T", descKey: "shortcut.cardTags" },
    { key: "S", descKey: "shortcut.speak" },
  ] },
  { titleKey: "shortcut.catOther", items: [
    { key: "ESC", descKey: "shortcut.esc" },
    { key: "?", descKey: "shortcut.showShortcuts" },
  ] },
];

export default function StudySessionScreen() {
  const { deckId, tagId, filter, shuffle, order, mode, browse, from } = useLocalSearchParams<{
    deckId?: string;
    tagId?: string;
    filter?: "all" | "today" | "due" | "unlearned";
    shuffle?: string;
    order?: string;
    mode?: string;
    browse?: string;
    /** 'cards' ＝ カード一覧から始めた（戻り先がその一覧）。中断時のフォーカス受け渡しに使う */
    from?: string;
  }>();
  const fromCards = from === 'cards';
  const setPendingFocus = usePendingFocusStore((s) => s.setPendingFocus);
  // order='1' のとき、順序を厳守する cardIds はストア経由で受け取る（巨大IDをURLに載せない）。
  const cardIdsList = order === '1' ? (useReviewStore.getState().studyCardIds ?? undefined) : undefined;
  const isFocusedReview = mode === 'focused';
  // 閲覧モード（アーカイブ中デッキをカード一覧の2択から開いたときだけ立つ）。
  // 記録を残さない＝グレードボタンを出さず submitGrade を一切呼ばないので、reviews /
  // review_logs / grade_logs のどれにも書き込みが起きない（FSRS も動かない）。
  const browseMode = browse === '1';
  const router = useRouter();
  const navigation = useNavigation();
  function safeBack() {
    // カード一覧から始めた学習を**途中でやめて戻る**とき、最後に見ていたカードへ
    // フォーカスを置く（「どこまで進んだか」を一覧で示すため）。
    // - 完了して戻る場合は置かない（最後まで終えたので「続き」が無い）
    // - **スクロールはしない**（一覧のどこにあるか分からず、遠距離ジャンプは仮想化リストの
    //   限界でパラパラ動く。アーカイブ後の自動スクロールを不採用にしたのと同じ理由）
    // - `from: 'cards'` で戻り先がカード一覧のときだけ積む。学習タブ発のセッションで積むと、
    //   消費されないまま残って**後で無関係にカード一覧を開いたときに発火**してしまう
    if (fromCards && !completed && currentCard) {
      setPendingFocus('card', currentCard.id, { scroll: false });
    }
    if (navigation.canGoBack()) {
      router.back();
    } else {
      router.replace('/(tabs)/study');
    }
  }
  const { t } = useTranslation();
  const theme = useTheme();
  const db = useSQLiteContext();
  const {
    loading,
    completed,
    currentCard,
    currentIndex,
    result,
    loadSession,
    submitGrade,
    goBack,
    goNext,
    refreshCurrentCard,
    finishSession,
    shiftCardShownAt,
  } = useStudySession();

  // 034: この画面がフォアグラウンドか（モーダルが上に乗っていないか）を表す ref。
  // 旧 useKeyboardFocus が提供していたものを自前で持つ（kbHeight・ステータスバー制御で使用）。
  const isScreenFocusedRef = useRef(true);
  // 初回フォーカス（画面遷移）かどうかを追跡するフラグ
  const isFirstFocusRef = useRef(true);
  const statusBarTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // ⚠️ 下のフォーカスの effect が使うので、その前で宣言する（後ろだと React Compiler の lint〈immutability〉・062 Phase 3）。
  //    隠し方の説明は下の useLayoutEffect
  const [statusBarHidden, setStatusBarHidden] = useState(false);
  useFocusEffect(
    useCallback(() => {
      isScreenFocusedRef.current = true;
      refreshCurrentCard();
      if (isFirstFocusRef.current) {
        // 初回: フェードアニメーション完了後にステータスバーを非表示（前画面のレイアウトズレを防ぐ）
        isFirstFocusRef.current = false;
        statusBarTimerRef.current = setTimeout(() => setStatusBarHidden(true), 300);
      } else {
        // サブ画面（カード編集等）から戻った際は即座に再非表示
        setStatusBarHidden(true);
      }
      return () => {
        if (statusBarTimerRef.current) {
          clearTimeout(statusBarTimerRef.current);
          statusBarTimerRef.current = null;
        }
        isScreenFocusedRef.current = false;
        setStatusBarHidden(false);
      };
    }, [refreshCurrentCard]),
  );

  const {
    keyboardShortcutsEnabled,
    studyTimerEnabled,
    studyTimerMinutes,
    studyTimerRing,
    studyTimerTime,
    studyTimerEndBehavior,
    studyTimerBreakMinutes,
    studyTimerCycles,
    studyGoalEnabled,
    studyGoalCount,
    studyGoalReachedBehavior,
    speechEnabled,
    speechAuto,
    studyStartFullscreen,
  } = useSettingsStore();
  const { isPro } = useProStore();
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  // iPad: ステータスバーを隠す際にヘッダー高さが変わらないよう、縮まない top inset を使う
  // （useLockedTopInset は「観測した最大値」を保持するのでフルスクリーンで insets.top=0 でも縮まない）
  const insets = useSafeAreaInsets();
  // 標準ヘッダーと同じ高さ算出（Dynamic Island 補正込み・縮まない inset）。lib/useLockedTopInset.ts 参照。
  const headerHeights = useLockedHeaderHeights();
  const { decks } = useDeckStore();
  const { tags } = useTagStore();
  const sessionDeck = deckId ? decks.find((d) => d.id === deckId) : null;
  // 現在のカードが属するデッキの SQL 初期化の一覧（045・ブロックが deckSqlStageId で1つを選ぶ）。
  // タグ学習ではカードごとにデッキが異なりうるので、カードごとに引き直す。
  const currentDeckSqlStages = currentCard
    ? (decks.find((d) => d.id === currentCard.deckId)?.sqlStages ?? [])
    : [];
  // 現在のカードが属するデッキの HTML/CSS 土台の一覧（044・ブロックが deckStageId で1つを選ぶ）
  const currentDeckHtmlStages = currentCard
    ? (decks.find((d) => d.id === currentCard.deckId)?.htmlStages ?? [])
    : [];
  // 現在のカードが属するデッキの HTML 画像ライブラリ（043・本文/土台の `img://name` の解決に使う）
  const currentDeckHtmlImages = currentCard
    ? decks.find((d) => d.id === currentCard.deckId)?.htmlImages
    : undefined;
  // 現在のカードが属するデッキの読み上げ言語の上書き（050 Phase 2・051 で表裏に分岐）。
  // ⚠️ 土台と同じく**カードごとに引く**（タグ学習は複数デッキが混ざるため）。
  const currentDeck = currentCard ? decks.find((d) => d.id === currentCard.deckId) : undefined;
  // ヘッダーは**いつも「いま見ているカードのデッキ」**。セッションの種類（タグ・検索結果・重点復習）は
  // 進捗の行の右に出す（`sessionLabel`）。タグ学習・重点復習・検索からの閲覧は複数デッキのカードが混ざり、
  // どのデッキのカードかは一覧を離れると分からないため（カードを送るたびにヘッダーが切り替わる）。
  // デッキ学習はデッキが1つなので従来どおり（ラベルも出さない＝ヘッダーと同じになる）。
  const sessionTag = tagId ? tags.find((tg) => tg.id === tagId) : undefined;
  const sessionLabel: { icon: "pricetag" | "search" | "podium-outline"; color?: string; text: string } | null =
    isFocusedReview
      ? { icon: "podium-outline", text: t("study.focusedReviewTitle") }
      : mode === "search"
        ? { icon: "search", text: t("study.searchResultsTitle") }
        : tagId
          ? { icon: "pricetag", color: sessionTag ? resolveTagColor(sessionTag.color, theme) : undefined, text: sessionTag?.name ?? t("study.title") }
          : null;
  const headerDeck = deckId ? sessionDeck : currentDeck;
  // カードが無い間（読み込み中など）はセッションの種類で代える
  const sessionTitle = headerDeck?.name ?? sessionLabel?.text ?? t("study.title");

  // ステータスバーを隠すのはこの画面の指定（view controller）で行う＝この画面を離れれば自動で戻る。
  // ⚠️ <StatusBar hidden>（expo-status-bar）は使わない＝iOS 27 SDK（UIScene）では効かない（app/_layout.tsx の statusBarStyle の説明）。
  // かつて WKWebView の後始末がアプリ全体のステータスバーを壊すので命令型で再アサートしていたが、画面ごとの指定は壊されない
  useLayoutEffect(() => {
    navigation.setOptions({ statusBarHidden, statusBarAnimation: 'fade' });
  }, [navigation, statusBarHidden]);

  const [isFlipped, setIsFlipped] = useState(false);
  const [showMemo, setShowMemo] = useState(false);

  // ---- 読み上げ（049）----------------------------------------------------
  // 読む対象は「いま表示している面」。裏面でメモを開いていればメモも続けて読む。
  // 051：面によってデッキの上書きマップを選ぶ（裏面が未設定なら表面と同じ＝従来どおり）。
  const speech = useSpeech(
    scriptLangsForSide(currentDeck?.speechLangs, currentDeck?.speechLangsBack, isFlipped),
  );
  const speechText = useMemo(() => {
    if (!currentCard) return "";
    if (!isFlipped) return blocksToSpeech(currentCard.frontContent);
    const back = blocksToSpeech(currentCard.backContent);
    const memo = showMemo ? blocksToSpeech(currentCard.memoContent) : "";
    return [back, memo].filter(Boolean).join("\n");
  }, [currentCard, isFlipped, showMemo]);
  // 読む文字が無いカード（コードブロックだけ等）ではボタンも S キーも出さない。
  // 押しても無音＝「オンに見えるのに効いていない」状態を作らないため（CLAUDE.md の鉄則）。
  // 052：デッキごとの OFF（`speechDisabled`）もここで畳む＝ボタン・S キー・自動読み上げが一括で消える。
  // ⚠️ 見るのは**いま読むカードの所属デッキ**（タグ学習は1セッションに複数デッキが混ざる）。
  const canSpeak = speechEnabled && !currentDeck?.speechDisabled && speechText.trim() !== "";
  // 読み上げ FAB のぶんカード面のスクロールを伸ばす余白（表・裏で別に測る＝長さが違うため）。
  // 中身の下端がボタンの位置まで来るときだけ付ける＝画面に収まる短いカードは動かない（useFabScrollInset）。
  const frontFabInset = useFabScrollInset(SPEAK_FAB_SCROLL_INSET, canSpeak);
  const backFabInset = useFabScrollInset(SPEAK_FAB_SCROLL_INSET, canSpeak);
  // 読み上げ FAB は下段（表面＝前後送り列／裏面＝評価ボタン列）の**すぐ上**に浮かせる。
  // 下段の高さは表裏で違うので固定値だとズレる＝実測して追従させる。
  const [bottomBarHeight, setBottomBarHeight] = useState(0);
  // 下段の中身（表面＝◀・裏返す・▶／裏面＝評価の4ボタン）の高さを表裏でそろえる。そろえないと裏返すたびに
  // 下段の高さが数 pt 変わり、カードの高さと読み上げ FAB の位置が動いた（iPhone は評価が約 50〜53pt＜◀ ▶ の 56pt、
  // iPad は逆）。最低は ◀ ▶ の丸（56pt）、文字サイズで評価ボタン（や裏返すの行）がそれより高くなったら、
  // 一度出た高いほうに両面をそろえる（高くなる方向にだけ動く）
  const [bottomRowMinHeight, setBottomRowMinHeight] = useState(BOTTOM_ROW_MIN_HEIGHT);
  const bumpBottomRow = useCallback((h: number) => {
    setBottomRowMinHeight((prev) => (h > prev + 0.5 ? Math.ceil(h) : prev));
  }, []);
  // iPhone Duo の縦の帯（閉じた状態・開いた横向き）があるときは、◀ ▶・読み上げを帯に置き、
  // 帯の上の定位置（Wi-Fi の下）に ＜ 戻る を出す（061 Phase 4＝push 画面と同じ）。本文には浮かせない
  const bandSide = useVerticalBand();
  const inBand = bandSide != null;
  // 進捗の行の左端には全画面/リンク/目標のボタンが浮いている（`fullscreenBtnRow`）。セッションの種類の
  // ラベルをその右から始めるため、浮きボタンの行の幅を測る（リンク・目標の有無で幅が変わる）
  const [floatRowWidth, setFloatRowWidth] = useState(0);
  // **止め忘れ防止**：カード送り・表裏反転・メモ開閉のたびに個別へ stop() を書くと必ず漏れるので、
  // 「いま読んでいる対象を決める値」が変わったら止める、という1箇所に集約する。
  // ⚠️ その effect は休憩の開始（`onBreak`・052）も見るため、`onBreak` の定義の後＝下の
  //    「自動読み上げ」の節に置いてある（この節ではない）。
  const stopSpeaking = speech.stop;
  // 画面を離れるとき（カード編集モーダルへ push した場合を含む）も止める。
  useFocusEffect(useCallback(() => () => stopSpeaking(), [stopSpeaking]));

  // カード編集モーダルへ遷移する前に、この画面を非フォアグラウンド扱いにし、ソフトキーボードを閉じる。
  // （isScreenFocusedRef は kbHeight 計算やステータスバー制御の早期化に使う）
  const openCardEdit = useCallback(() => {
    if (!currentCard) return;
    isScreenFocusedRef.current = false;
    Keyboard.dismiss();
    router.push(`/deck/${currentCard.deckId}/card/${currentCard.id}/edit?tab=${showMemo ? 'memo' : isFlipped ? 'back' : 'front'}`);
  }, [currentCard, showMemo, isFlipped, router]);

  const [grading, setGrading] = useState(false);
  const [prevGrade, setPrevGrade] = useState<Grade | null>(null);
  // 開始時だけ設定を見る＝学習中の切り替えで設定は変わらない（Esc は全画面の解除が先なので、「抜けたときの状態を覚える」方式にしない）
  const [isFullscreen, setIsFullscreen] = useState(studyStartFullscreen);
  const [showLinksModal, setShowLinksModal] = useState(false);
  const [showTagSheet, setShowTagSheet] = useState(false);
  // 現在カードのタグ（裏面のタグ行に表示）と、シート用の全タグ（開くたびに DB から取得）
  const [cardTags, setCardTags] = useState<Tag[]>([]);
  const [allTags, setAllTags] = useState<Tag[]>([]);
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  const [showFinishModal, setShowFinishModal] = useState(false);
  const [showTimerMenu, setShowTimerMenu] = useState(false);
  const [showTimerEndModal, setShowTimerEndModal] = useState(false);
  // 046: 1日の目標枚数の達成アラート。タイマー終了アラートと同じ ConfirmModal を使う。
  const [showGoalModal, setShowGoalModal] = useState(false);
  // 「セッション開始時点で既に達成済みだったか」。true なら**このセッションでは一切発火しない**
  // （目標は1日単位なので、達成済みの日に新しいセッションを始めた瞬間に出てしまうのを防ぐ）。
  // null = まだ判定していない（初回の集計待ち）。
  const goalMetAtStartRef = useRef<boolean | null>(null);
  // 1セッション1回に制限（「続ける」を選んだ後に再発火しないように）
  const goalFiredRef = useRef(false);
  // 046: 今日の学習枚数（残り枚数バッジのライブ値）。null = 未取得＝バッジを出さない
  // （取得前に「あと N 枚」を出すと、直後に正しい値へ飛んで見えるため）。
  // **追加クエリはゼロ**＝checkStudyGoal が評価のたびに数え直している結果をそのまま持つ。
  const [goalTodayCount, setGoalTodayCount] = useState<number | null>(null);
  // 046: 達成時の動作「お知らせ」（`'pill'`）で数秒だけ出すピル。
  const [goalPillVisible, setGoalPillVisible] = useState(false);
  const goalPillTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 041: コードブロックの全画面インタラクティブプレビュー表示中は背後キー（フリップ/採点/カード送り/戻る）を抑止する。
  const [interactivePreviewOpen, setInteractivePreviewOpen] = useState(false);
  const interactivePreviewCtx = useMemo(() => ({ setOpen: setInteractivePreviewOpen }), []);
  // 時間切れ処理（handleTimerFinish＝useCallback）から最新の開閉状態を読むための ref。
  const showTimerMenuRef = useLatestRef(showTimerMenu);
  // 046: モーダルの二重表示を避けるための現在値参照（タイマー終了アラートと目標達成アラート）。
  // RN の <Modal> を2枚同時に visible にすると iOS で present/dismiss が重なって VC が wedged になる
  // （画面がフリーズする既知の不具合。タイマー長押しメニューで実際に踏んでいる）。
  const showTimerEndModalRef = useLatestRef(showTimerEndModal);
  const showGoalModalRef = useLatestRef(showGoalModal);
  const [kbHeight, setKbHeight] = useState(0);

  // キーボード表示時に paddingBottom を追加してスクロール余白を確保する。
  // Keyboard リスナーはグローバルなので、編集モーダル等でキーボードが出ると裏に居る
  // この画面の kbHeight まで増えてしまい、戻った瞬間に内容が上にズレて見える。
  // この画面がフォーカス中のときだけ kbHeight を増やす（hide は常に 0 で安全側）。
  useEffect(() => {
    const show = Keyboard.addListener('keyboardWillShow', (e) => {
      if (isRemoteKeyboardEvent(e)) return;
      if (isScreenFocusedRef.current) setKbHeight(e.endCoordinates.height);
    });
    const hide = Keyboard.addListener('keyboardWillHide', (e) => {
      if (isRemoteKeyboardEvent(e)) return;
      // シート・一覧を開くためにカーソルだけ外した（編集中の見た目は残る）＝余白を残す。消すと中央寄せの
      // カードの中身がシートの後ろで下へ動き、閉じて編集へ戻ると上へ戻る（lib/alertFocus.ts の editHeld）。
      // ⚠️ 判定は外した瞬間の印（isBlurKeepingEdit）も見る＝この通知とブロックの onBlur の順番は決まっていない
      if (isBlurKeepingEdit() || isEditHeld()) return;
      setKbHeight(0);
    });
    return () => { show.remove(); hide.remove(); };
  }, [isScreenFocusedRef]);

  // cardId -> blockIndex -> 編集済みコード
  const [editedCodeBlocks, setEditedCodeBlocks] = useState<
    Record<string, Record<number, string>>
  >({});

  // カード編集画面でカード内容が変更されて戻ってきたら、学習画面のコードブロックの
  // 一時編集（editedCodeBlocks）を破棄して最新内容を即反映する。
  // CodeRunnerView は `editedContent ?? block.content` を表示するため、一時編集が残っていると
  // カード編集での変更が見えない。「同じカードで内容が変わったとき」だけ消すので、
  // 何も変えずに戻った場合は学習画面で打ったコードを保持する。
  const currentCardContentSig = useMemo(
    () =>
      currentCard
        ? JSON.stringify([
            currentCard.frontContent,
            currentCard.backContent,
            currentCard.memoContent,
          ])
        : null,
    [currentCard],
  );
  const prevContentSigRef = useRef<{ id: string; sig: string } | null>(null);
  useEffect(() => {
    if (!currentCard || currentCardContentSig == null) return;
    const prev = prevContentSigRef.current;
    prevContentSigRef.current = { id: currentCard.id, sig: currentCardContentSig };
    if (prev && prev.id === currentCard.id && prev.sig !== currentCardContentSig) {
      const id = currentCard.id;
      setEditedCodeBlocks((p) => {
        if (p[id] == null && p[id + "_back"] == null && p[id + "_memo"] == null) return p;
        const next = { ...p };
        delete next[id];
        delete next[id + "_back"];
        delete next[id + "_memo"];
        return next;
      });
    }
  }, [currentCard, currentCardContentSig]);

  const codeEditingRef = useRef(false);
  const setCodeEditing = (v: boolean) => {
    codeEditingRef.current = v;
  };
  // 別 BlocksView のコードブロックへ編集が移るとき、onEditBlur 側の Keyboard.dismiss() を抑制する
  const switchingCodeBlockRef = useRef(false);
  // 裏面↔メモ間でコード実行・選択が切り替わったとき、相手側の編集を終了させるトリガー
  const [backExitAllEditTrigger, setBackExitAllEditTrigger] = useState(0);
  const [memoExitAllEditTrigger, setMemoExitAllEditTrigger] = useState(0);
  const flipCardRef = useRef<FlipCardRef>(null);
  // コードブロックのボタンタップがFlipCardに伝播して意図せず裏返るのを防ぐ（300ms抑制）
  const suppressedRef = useRef(false);
  const suppressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppress = useCallback(() => {
    if (suppressTimerRef.current !== null) {
      clearTimeout(suppressTimerRef.current);
    }
    suppressedRef.current = true;
    suppressTimerRef.current = setTimeout(() => {
      suppressedRef.current = false;
      suppressTimerRef.current = null;
    }, 300);
  }, []);

  const frontScrollRef = useRef<ScrollViewInstance>(null);
  const backScrollRef = useRef<ScrollViewInstance>(null);
  const frontScrollYRef = useRef(0);
  const backScrollYRef = useRef(0);
  // 選択中の Python ブロックの「デッキのページ」への窓口と、その行を見える位置へ送る処理（J/K の止まり先）
  const pyNavRef = useRef<PyPagesNav | null>(null);
  const revealAreaRef = useLatestRef({
    back: isFlipped,
    top: headerHeights.total + 56,
    bottom: screenHeight - bottomBarHeight - insets.bottom - 16,
  });
  const revealRect = useCallback((y: number, h: number) => {
    const { back, top, bottom } = revealAreaRef.current;
    const ref = back ? backScrollRef : frontScrollRef;
    const scrollY = back ? backScrollYRef.current : frontScrollYRef.current;
    if (y < top) ref.current?.scrollTo({ y: Math.max(0, scrollY - (top - y)), animated: true });
    else if (y + h > bottom) ref.current?.scrollTo({ y: scrollY + Math.min(y - top, y + h - bottom), animated: true });
  }, [revealAreaRef]);
  const flipSuppressCtx = useMemo(() => ({ suppress, suppressedRef, pyNavRef, revealRect }), [suppress, revealRect]);
  const memoSectionYRef = useRef(0);
  const memoContentOffsetRef = useRef(0);
  const memoScrollBaseYRef = useRef(0);
  const cbs = useCodeBlockSelection();

  const swipe = useSwipeGesture({
    screenWidth,
    currentIndex,
    goNext,
    goBack,
    flipCardRef,
    onReset: () => {
      setIsFlipped(false);
      cbs.reset();
    },
  });

  // フルスクリーンモーダル（カード編集など）表示中は、この画面の全画面スワイプ用 PanGesture が
  // 背面に残ったまま新アーキ + RNGH のヒットテストでモーダル下部ボタンのタップを横取りし、
  // 保存/削除が初回タップで反応しなくなる。画面がフォーカスを失っている間は無効化して透過させる。
  const isScreenFocused = useIsFocused();

  // 休憩終了通知（039）のフォアグラウンド表示判定: タイマーUI（リング・ピル・遷移ハプティクス＋
  // ヒント）が実際に見えている間だけバナーを抑制する。編集モーダル中（フォーカス喪失＝リングが
  // 隠れる）や完了画面（リング非表示）は画面内の合図が届かないためバナーを表示する
  // （＝タイマーの suspended 条件の反転と同条件）。
  const timerUiVisible = isScreenFocused && !completed;
  useEffect(() => {
    setStudyTimerUiVisible(timerUiVisible);
    // 046: 未達成リマインダーは学習中だけ抑制する（学習している最中に「目標が残っています」と
    // 出すのは誤りのため）。完了画面・他画面ではバナーを出す。
    setStudySessionActive(timerUiVisible);
    return () => { setStudyTimerUiVisible(false); setStudySessionActive(false); };
  }, [timerUiVisible]);

  // 学習タイマー（036）: isPro && studyTimerEnabled ならセッション開始と同時に自動スタート。
  // 状態は store/studyTimer（アプリスコープ）にあり、セッションを跨いで残り時間から継続する。
  // 画面フォーカス喪失（カード編集モーダル等）・完了画面・バックグラウンドでは自動一時停止し、
  // 復帰で再開する（手動 pause とは独立）。時間切れ/手動終了後は次のセッション開始で新規スタート。
  // 039: 繰り返し2回以上なら学習→休憩→学習…のポモドーロ。遷移はハプティクスで知らせる。
  const studyTimerActive = isPro && studyTimerEnabled;
  const handleTimerFinish = useCallback(() => {
    // 'blink' はリング自身の点滅表示のみ（タップで解除）
    if (useSettingsStore.getState().studyTimerEndBehavior !== "alert") return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    // 長押しメニュー（ConfirmModal）を開いたまま時間切れになると、終了アラート（別の ConfirmModal）と
    // RN の <Modal> が2枚同時に visible になり、iOS で present/dismiss が重なって VC が wedged になる
    // （閉じたあと画面がフリーズ・タイマー円だけ反応する不具合）。メニューが開いていれば先に閉じ、
    // フェード完了後（~350ms）に終了アラートを出して二重 Modal を構造的に避ける。
    // 046: 目標達成アラートが出ていた場合も同じ理由で先に閉じてから出す（タイマーの通知を優先）
    if (showTimerMenuRef.current || showGoalModalRef.current) {
      setShowTimerMenu(false);
      setShowGoalModal(false);
      setTimeout(() => setShowTimerEndModal(true), 350);
    } else {
      setShowTimerEndModal(true);
    }
  }, [showGoalModalRef, showTimerMenuRef]);
  const handleBreakTransition = useCallback(() => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  }, []);
  const timer = useStudyTimer({
    enabled: studyTimerActive,
    minutes: studyTimerMinutes,
    breakMinutes: studyTimerBreakMinutes,
    cycles: studyTimerCycles,
    suspended: !isScreenFocused || completed,
    onFinish: handleTimerFinish,
    onBreakStart: handleBreakTransition,
    onBreakEnd: handleBreakTransition,
    // 休憩を挟んだカードの responseTimeMs から実休憩時間を除外する（全離脱経路で呼ばれる）
    onBreakElapsed: shiftCardShownAt,
  });
  // ---- 046: 1日の目標枚数 ----------------------------------------------------
  // 目標は**1日単位**（セッション単位ではない）。閲覧モードは submitGrade を通らないので
  // 記録も判定も走らない＝ここで browseMode を除外しておけば無駄なクエリも出ない。
  const goalActive = studyGoalEnabled && !browseMode;

  /** 達成ピルを数秒だけ出す（タップ不要・自動で消える）。 */
  const showGoalPill = useCallback(() => {
    if (goalPillTimerRef.current) clearTimeout(goalPillTimerRef.current);
    setGoalPillVisible(true);
    goalPillTimerRef.current = setTimeout(() => setGoalPillVisible(false), GOAL_PILL_DURATION_MS);
  }, []);
  useEffect(() => () => { if (goalPillTimerRef.current) clearTimeout(goalPillTimerRef.current); }, []);

  // セッション開始時点で既に達成済みかを1回だけ確定する。**達成済みならこのセッションでは
  // 一切発火しない**（1日単位ゆえ、達成済みの日に新しいセッションを始めた瞬間に出るのを防ぐ）。
  useEffect(() => {
    // **セッションにつき1回だけ**確定する（すでに確定済みなら何もしない）。学習中に枚数を
    // 数え直して基準を上書きすると、このセッションで積んだぶんまで「開始時点」に含まれてしまい、
    // 達成しても発火しなくなる。基準は「セッションを始めた時点の事実」で固定する。
    if (!goalActive || goalMetAtStartRef.current !== null) return;
    let cancelled = false;
    getTodayReviewedCount(db)
      .then((count) => {
        if (cancelled) return;
        goalMetAtStartRef.current = count >= studyGoalCount;
        setGoalTodayCount(count);
      })
      .catch(() => { /* 取得できなければ未判定のまま＝発火しない（安全側） */ });
    return () => { cancelled = true; };
  }, [goalActive, db, studyGoalCount]);

  /** 評価送信のたびに今日の枚数を数え直し、閾値を「またいだ」ときだけ1回アラートを出す。
   *  **ローカルで +1 しない**：`再考` で戻ってきた同じカードを再評価すると二重に数えてしまい、
   *  実カード枚数を返す getTodayReviewedCount と食い違うため、毎回 DB から引き直す（COUNT 1本）。 */
  const checkStudyGoal = useCallback(async () => {
    if (!goalActive || goalFiredRef.current) return;
    // 基準が未確定（初回クエリが未完了）なら shouldFireStudyGoal が false を返す＝誤発火より不発
    if (goalMetAtStartRef.current === null) return;
    const count = await getTodayReviewedCount(db).catch(() => -1);
    // 残り枚数バッジのライブ更新。**この後の早期 return より前に置く**
    // （未達成のうちは毎回ここを通るので、バッジは評価のたびに1枚ずつ減る）。
    if (count >= 0) setGoalTodayCount(count);
    if (!shouldFireStudyGoal(count, studyGoalCount, goalMetAtStartRef.current, goalFiredRef.current)) return;
    goalFiredRef.current = true;
    // 046 Phase 2: 達成した瞬間に今日の未達成リマインダーを取り消す。
    // iOS は発火時に条件を評価できないので、この「達成した瞬間のキャンセル」が条件判定の実体。
    // 学習中はアプリが開いているため確実に効く（明日以降の予約は残す）。
    void cancelTodayGoalReminders();
    // 触覚は**3択のどれでも鳴らす**＝画面を止めない最も静かな知らせで、「なし」は
    // 「無反応」ではなく「画面には出さない」の意（バッジと完了画面には残る）。
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    if (studyGoalReachedBehavior === "none") return;
    if (studyGoalReachedBehavior === "pill") { showGoalPill(); return; }
    // 以下は「アラート」のときだけ。
    // タイマー終了アラートが出ているときは譲る（2枚同時に出すと iOS で VC が wedged になる）。
    // goalFiredRef は立てたままなので、後追いで出し直すことはしない＝終了アラート側にも
    // 「学習を完了」があるので操作としては足りている。
    if (showTimerEndModalRef.current) return;
    if (showTimerMenuRef.current) {
      setShowTimerMenu(false);
      setTimeout(() => setShowGoalModal(true), 350);
    } else {
      setShowGoalModal(true);
    }
  }, [goalActive, db, studyGoalCount, studyGoalReachedBehavior, showGoalPill, showTimerEndModalRef, showTimerMenuRef]);

  const timerBlinking = timer.phase === "finished" && studyTimerEndBehavior === "blink";
  // 終了時の動作＝「なし」: モーダルも点滅も触覚も出さないが、**満円だけは残す**
  // （円・残り時間をどちらも「なし」にしていると時間切れの合図が画面から完全に消え、
  //  「タイマーはオンなのに何も起きない」状態になるため）。静止したまま淡く出して、
  //  走行中の満円＝開始直後と見分けられるようにする。
  const timerDimmed = timer.phase === "finished" && studyTimerEndBehavior === "none";
  // 休憩中（039）: カード面グレーアウト＋操作無効。ヘッダー（戻る/鉛筆/完了）と
  // タイマー長押しメニュー（スキップ/終了）・Q/B/Esc キーは生かす。
  const onBreak = timer.mode === "break" && timer.phase === "running";
  swipe.panGesture.enabled(isScreenFocused && !onBreak);

  // ---- 背面化・編集中の時間を回答時間（responseTimeMs）から除く ----------------
  // カードの計時は `cardShownAtRef`（壁時計）なので、素だとアプリを離れていた時間や
  // カード編集（モーダル）で作業していた時間まで「そのカードを見ていた時間」に入り、
  // 統計の平均回答時間・評価別ランキングの並び・総学習時間が伸びる。
  // 休憩の除外とまったく同じ口（`shiftCardShownAt`）へ、離れていた実時間を渡して前へずらす。
  // 「離れている」＝**画面がフォーカスを失っている（編集モーダル等）か、アプリが `active` でない**。
  // ⚠️ 判定は学習タイマーと**同じ基準**にする＝タイマーは `appActive`（`hooks/useStudyTimer.ts`）と
  //    `suspended: !isScreenFocused` で止まる。`active` 以外（`inactive` も）で止めるので、
  //    iPad の Split View で隣のアプリをタップすると `inactive`＝カードは見えたままでも止まるが、
  //    「タイマーは止まったのに回答時間だけ進む」という食い違いを作らない方を採る。
  // ⚠️ **2つの条件を1つの「離れていた区間」にまとめる**＝編集中に背面へ回すと両方が重なるので、
  //    別々に数えると二重に引いて `Math.min` の clamp に当たり、編集前の閲覧時間まで消える。
  //    どちらかが続いている間は区間を閉じない（編集中に前面へ戻っただけでは引かない）。
  // ⚠️ **休憩中に離れたぶんは記録しない**＝休憩の実時間（`endBreak` の `now - breakStartedAt`）は
  //    壁時計なので背面化・編集中のぶんを既に含んでおり（休憩は編集モーダルの上でも進む）、
  //    両方引くと二重になる。
  // ⚠️ カードが無いとき（完了画面など）に引いても無害＝次のカードで `goNext`/`loadSession` が
  //    `cardShownAt` を引き直すため、ずれは持ち越されない。
  const onBreakRef = useLatestRef(onBreak);
  const awayAtRef = useRef<number | null>(null);
  const appActiveRef = useRef(AppState.currentState === "active");
  const screenFocusedRef = useRef(isScreenFocused);
  const updateAway = useCallback(() => {
    const away = !appActiveRef.current || !screenFocusedRef.current;
    if (!away) {
      const awayAt = awayAtRef.current;
      awayAtRef.current = null;
      if (awayAt !== null) shiftCardShownAt(Date.now() - awayAt);
    } else if (awayAtRef.current === null && !onBreakRef.current) {
      awayAtRef.current = Date.now();
    }
  }, [shiftCardShownAt, onBreakRef]);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (next) => {
      appActiveRef.current = next === "active";
      updateAway();
    });
    return () => sub.remove();
  }, [updateAway]);
  useEffect(() => {
    screenFocusedRef.current = isScreenFocused;
    updateAway();
  }, [isScreenFocused, updateAway]);

  // ---- 自動読み上げ（052・Pro）------------------------------------------
  // カードの表示・表裏の反転のたびに、設定された面を自動で読む。
  // ⚠️ **`isPro` はここで入れる**（051 のデッキ別言語は「適用は通す」だが、自動読み上げは**それ自体が
  //    Pro 機能**なので、同期・インポートで受け取ったデッキの値を非 Pro に適用すると漏れる＝
  //    HTML 土台の「非 Pro には積まない」・学習タイマーの `isPro && studyTimerEnabled` と同じ構造）。
  // ⚠️ 自動で読むのは**面の本文だけ**（メモは含めない）＝メモを開くたびに裏面が読み直されないように。
  //    手動のボタンは従来どおり裏面＋メモを読む。
  // ⚠️ 休憩中は読まない（カードはオーバーレイの下に隠れている）。
  //
  // 「表示が変わったら止める」effect（049）はここに置く＝依存に休憩の開始（`onBreak`）を足すため。
  // 休憩中はカードが隠れ、読み上げ FAB（zIndex がオーバーレイより下）も S キー（Q/B 以外を弾く）も
  // 効かない＝**読んでいる途中で休憩に入ると止める手段が画面から無くなる**ので、開始の瞬間に止める。
  // ⚠️ 休憩が明けても読み直さない（カードは変わっていない＝表示・反転のどちらでもない。休憩前に
  //    読み終えていた人には二度読みになる。途中で切られた人はスピーカーボタンで読み直せる）。
  //    `onBreak` が false へ戻るときもこの effect は走るが、鳴っていないので stop() は無害。
  useEffect(() => { stopSpeaking(); }, [currentCard?.id, isFlipped, showMemo, onBreak, stopSpeaking]);
  // 052 Phase 3：デッキの上書き（`decks.speechAuto`・null＝従う）→ アプリ設定。⚠️ isPro の内側で解決する。
  const autoMode: SpeechAutoMode = isPro ? (currentDeck?.speechAuto ?? speechAuto) : "off";
  const autoText = currentCard
    ? blocksToSpeech(isFlipped ? currentCard.backContent : currentCard.frontContent)
    : "";
  const autoSpeakNow =
    canSpeak && !onBreak && autoText.trim() !== "" && autoSpeaksSide(autoMode, isFlipped);
  // 読む内容は ref で最新値を参照し、effect の依存には入れない（入れると設定変更・声の一覧取得
  // （`knownVoiceIds`）・速度変更のたびに同じカードを読み直す）。
  const autoSpeakRef = useLatestRef({ autoSpeakNow, autoText, speak: speech.speak });
  // ⚠️ 依存は「上の stop effect と同じ値のうち、面が変わるもの」だけ（`showMemo`・`onBreak` は含めない）。
  //    stop effect（直前に宣言）→ この effect の順で同じコミットに走るので
  //    「止める → 自動なら読む」になり、メモの開閉・休憩の開始/終了では止める側だけが走る。
  //    経路ごと（`,`/`.`・スワイプ・FAB・評価）に speak() を書かない（049 の止め忘れと同じ罠）。
  useEffect(() => {
    const { autoSpeakNow: now, autoText: text, speak } = autoSpeakRef.current;
    if (now) speak(text);
  }, [currentCard?.id, isFlipped, autoSpeakRef]);
  // 円が非表示（ring=start/off）でもマウントはする（開始時の表示→フェードアウトと終了通知は
  // コンポーネント側の ringMode が担当）。カード内上部の余白は円非表示でも確保する
  // （フェードアウト後もゴースト円が常時タップ対象として残るため、1行目右側のボタン類と競合させない）。
  const timerMounted =
    studyTimerActive && !completed && !loading && !!currentCard &&
    (timer.phase === "running" || timer.phase === "paused" || timer.phase === "finished");
  const timerContentPad = timerMounted;
  function handleTimerPress() {
    // 休憩中のタップは無反応（休憩の一時停止は不可＝壁時計ベース。store の togglePause ガードと二重に安全）
    if (onBreak) return;
    if (timer.phase === "finished") { timer.stop(); return; }
    timer.togglePause();
  }
  function handleTimerLongPress() {
    if (timer.phase === "running" || timer.phase === "paused") setShowTimerMenu(true);
  }

  // 画面下ボタンの長押しオートリピート。setInterval は固定クロージャになるため、
  // 常に最新の navigateWithSlide / currentIndex を ref 経由で参照する（毎レンダー更新）。
  const holdTimersRef = useRef<{ delay?: ReturnType<typeof setTimeout>; interval?: ReturnType<typeof setInterval> }>({});
  const pressNavigatedRef = useRef(false);
  const curIdxRef = useLatestRef(currentIndex);
  const navigateRef = useLatestRef(swipe.navigateWithSlide);

  const stopHold = useCallback(() => {
    const t = holdTimersRef.current;
    if (t.delay) clearTimeout(t.delay);
    if (t.interval) clearInterval(t.interval);
    holdTimersRef.current = {};
  }, []);

  const startHold = useCallback((direction: "next" | "prev") => {
    stopHold();
    pressNavigatedRef.current = true;
    navigateRef.current(direction); // 押した瞬間に1枚（単発＝スライド）
    holdTimersRef.current.delay = setTimeout(() => {
      holdTimersRef.current.interval = setInterval(() => {
        navigateRef.current(direction); // 連続送り（RAPID_WINDOW 内＝スナップでパラパラ）
      }, HOLD_REPEAT_MS);
    }, HOLD_INITIAL_DELAY_MS);
  }, [stopHold, navigateRef]);

  // セッション完了時・アンマウント時にリピートを必ず止める（指を離せず button がアンマウントされても安全）
  useEffect(() => {
    if (completed) stopHold();
    return stopHold;
  }, [completed, stopHold]);

  const handleFlip = useCallback(() => setIsFlipped((v) => !v), [setIsFlipped]);
  const handleToggleMemo = useCallback(() => setShowMemo((v) => !v), []);

  // BlocksView 共通ハンドラ
  const handleCodeEditFocus = useCallback(() => {
    setCodeEditing(true);
  }, []);
  // メモ欄専用: 編集開始時にキーボード表示後、裏面 ScrollView を末尾へスクロール
  const handleMemoCodeEditFocus = useCallback(() => {
    setCodeEditing(true);
    setTimeout(() => {
      backScrollRef.current?.scrollToEnd({ animated: true });
    }, 350);
  }, []);
  const handleCodeEditBlur = useCallback(() => {
    setCodeEditing(false);
    // 034: ネイティブキーコマンドは画面フォーカス中ずっと有効なので、編集終了後に
    // 隠し input を再フォーカスする必要はない。ソフトキーボードだけ確実に閉じる。
    if (!switchingCodeBlockRef.current && isScreenFocusedRef.current) {
      Keyboard.dismiss();
    }
  }, []);
  // 実行ボタン経由での編集終了時に呼ぶ。
  const handleForceKeyboardFocus = useCallback(() => {
    setCodeEditing(false);
    if (isScreenFocusedRef.current) {
      Keyboard.dismiss();
    }
  }, []);
  /**
   * onSelectCodeBlock ファクトリ
   * - side: 選択されたブロックの面（null = 変更しない）
   * - triggerOther: 相手面の編集を終了させるタイミング
   */
  const makeSelectHandler = useCallback(
    (
      side: 'front' | 'back' | 'memo' | 'frontOrBack' | null,
      triggerOther?: 'back' | 'memo' | 'memoIfFlipped',
    ) => (idx: number) => {
      switchingCodeBlockRef.current = true;
      setTimeout(() => { switchingCodeBlockRef.current = false; }, 300);
      // 他面のコードブロックが編集中の場合、exitAllEditTrigger → handleCodeEditBlur が
      // switchingCodeBlockRef ガードで setKeyboardInputKey をスキップするため、
      // ここで強制的にキーボードフォーカスを復元する
      const willExitOtherFace =
        triggerOther === 'back' ||
        triggerOther === 'memo' ||
        (triggerOther === 'memoIfFlipped' && isFlipped);
      if (willExitOtherFace && codeEditingRef.current) {
        handleForceKeyboardFocus();
      }
      if (triggerOther === 'back') setBackExitAllEditTrigger(v => v + 1);
      if (triggerOther === 'memo') setMemoExitAllEditTrigger(v => v + 1);
      if (triggerOther === 'memoIfFlipped' && isFlipped) setMemoExitAllEditTrigger(v => v + 1);
      cbs.setSelectedCodeBlockIdx(idx);
      if (side === 'memo') cbs.setSelectedCodeBlockSide('memo');
      else if (side === 'back') cbs.setSelectedCodeBlockSide('back');
      else if (side === 'frontOrBack') cbs.setSelectedCodeBlockSide(isFlipped ? 'back' : 'front');
      cbs.setEditTrigger(0);
      // 058：タップで選び直したときも ⌘R の値を戻す（選ばれた瞬間に前の ⌘R で実行しないように）
      cbs.setRunKeepEditTrigger(0);
    },
    [cbs, isFlipped, handleForceKeyboardFocus],
  );

  const cardLinks = useMemo(
    () =>
      extractLinks([
        ...(currentCard?.frontContent ?? []),
        ...(currentCard?.backContent ?? []),
        ...(currentCard?.memoContent ?? []),
      ]),
    [currentCard],
  );

  const startSession = useEffectEvent(() => {
    loadSession({ deckId, tagId, cardIds: cardIdsList, filter, shuffle: shuffle === "1" });
  });
  useEffect(() => {
    startSession();
  }, [deckId, tagId, order, filter, shuffle]);

  // 046: 完了画面に出す「今日の目標に対する進捗」。null = 未取得（行を出さない）。
  // 通知は発火した時点でその日ぶんを消費するため、**通知時刻にちょうど学習中だった日は
  // リマインダーが失われる**。ユーザーが必ず見る完了画面に進捗を出すことで、その穴を埋める
  // （通知を出し直す仕組みより副作用が無く、目標がアプリ内のどこにも出ない問題も同時に解消する）。
  const [goalProgress, setGoalProgress] = useState<number | null>(null);

  useEffect(() => {
    if (completed) {
      updateBadgeCount(db).catch(() => {});
      // 046 Phase 2: 未達成リマインダーは日付指定の前倒し予約なので、学習した結果を反映して
      // 積み直す（達成していれば今日の分が落ち、未達成なら残る）。予約が尽きないための補充も兼ねる。
      scheduleFromDb(db).catch(() => {});
      if (studyGoalEnabled && !browseMode) {
        getTodayReviewedCount(db).then(setGoalProgress).catch(() => setGoalProgress(null));
      }
    }
  }, [completed, db, studyGoalEnabled, browseMode]);

  // 途中で戻ったときもバッジを減らす（集計画面を通らないと、そのままホーム画面へ出たときに評価前の枚数が残る）。
  // 未達成リマインダーは目標を達成した瞬間に取り消している（上の cancelTodayGoalReminders）ので、ここでは要らない
  const reviewedRef = useLatestRef(result.reviewed);
  useEffect(() => () => {
    if (reviewedRef.current > 0) updateBadgeCount(db).catch(() => {});
  }, [db, reviewedRef]);

  // 集計画面に入ったら、コードブロックの書き換えを捨てる（062 Phase 4：effect で直すと lint の set-state-in-effect＋描画の後に1コマ古い値が見える。前の値と比べてレンダー中に直す）
  const [prevCompleted, setPrevCompleted] = useState(completed);
  if (completed !== prevCompleted) {
    setPrevCompleted(completed);
    if (completed) setEditedCodeBlocks({});
  }

  // 閲覧モードは評価も記録も無いため集計画面に出すものが無い。最後まで送った／Q で終えた時点で
  // カード一覧へ戻すだけにする（completed の集計画面は描画しない）。
  const backIfBrowseDone = useEffectEvent(() => {
    if (browseMode && completed) safeBack();
  });
  useEffect(() => {
    backIfBrowseDone();
  }, [browseMode, completed]);

  // 新しいカードに移ったらフリップ・メモをリセット、スライドイン開始
  // ⚠️ 依存は currentIndex だけ＝useEffectEvent で今の値を読む。screenWidth を依存に足すと、Duo の開閉や iPad の窓幅の変更で裏返しが戻る
  const onCardChanged = useEffectEvent(() => {
    swipe.applySlideIn(screenWidth);
    setIsFlipped(false);
    setShowMemo(false);
    setShowTagSheet(false);
    cbs.reset();
    frontScrollRef.current?.scrollTo({ y: 0, animated: false });
    backScrollRef.current?.scrollTo({ y: 0, animated: false });
  });
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- カード送りのスライドイン・裏返しのリセット・スクロールと順番を守る（docs/062 Phase 4）
    onCardChanged();
  }, [currentIndex]);

  // カードが無くなったら前回グレードとタグを空にする（読み込みは下の effect）（062 Phase 4：effect で直すと lint の set-state-in-effect＋描画の後に1コマ古い値が見える。前の値と比べてレンダー中に直す）
  const [prevCurrentCardId, setPrevCurrentCardId] = useState(currentCard?.id);
  if (currentCard?.id !== prevCurrentCardId) {
    setPrevCurrentCardId(currentCard?.id);
    if (!currentCard) { setPrevGrade(null); setCardTags([]); }
  }

  // カードが切り替わったら前回グレードを取得
  const currentCardId = currentCard?.id;
  useEffect(() => {
    if (!currentCardId) return;
    getReviewByCardId(db, currentCardId).then((r) => {
      setPrevGrade(r != null ? (r.lastGrade as Grade) : null);
    });
  }, [db, currentCardId]);

  // カードが切り替わったら現在カードのタグを取得（裏面のタグ行に表示）
  useEffect(() => {
    if (!currentCardId) return;
    getTagsByCardId(db, currentCardId).then(setCardTags);
  }, [db, currentCardId]);

  // カード編集モーダルでタグを変更して戻ったとき即反映するため、フォーカス復帰時にも取り直す
  // （本文の refreshCurrentCard と同じタイミング）。currentCard を deps に入れると
  // カード切替でも再実行されてしまうため ref 経由で読む。
  const currentCardIdRef = useLatestRef(currentCard?.id ?? null);
  useFocusEffect(
    useCallback(() => {
      const id = currentCardIdRef.current;
      if (id) getTagsByCardId(db, id).then(setCardTags);
    }, [db, currentCardIdRef]),
  );

  // タグシートの開閉トグル（タグ行タップ / T キー）。開くたびに全タグを取り直す
  // （タグ管理での作成・改名・並べ替えを反映するため）。
  const handleToggleTagSheet = useCallback(() => {
    if (!currentCard) return;
    if (showTagSheet) { setShowTagSheet(false); return; }
    // カーソルは TagSheet が外して（編集の見た目は残す）閉じたら戻す＝ここで外すと編集が終わってしまう
    getAllTags(db).then((rows) => { setAllTags(rows); setShowTagSheet(true); });
  }, [currentCard, showTagSheet, db, setShowTagSheet]);

  // タグの付け外し（即保存）。書き込み後に取り直して表示とDBを一致させる
  const handleToggleCardTag = useCallback(async (tagId: string) => {
    if (!currentCard) return;
    const has = cardTags.some((tg) => tg.id === tagId);
    if (has) await removeTagFromCard(db, currentCard.id, tagId);
    else await addTagToCard(db, currentCard.id, tagId);
    setCardTags(await getTagsByCardId(db, currentCard.id));
  }, [currentCard, cardTags, db]);

  // タグシートからのインライン新規作成：既定色（タグ新規画面と同じ青）で作成し、
  // そのまま現在カードに付与する。重複名はタグ新規画面と同じく作成しない。
  const handleCreateTag = useCallback(async (name: string): Promise<'ok' | 'duplicate'> => {
    if (!currentCard) return 'ok';
    if (allTags.some((tg) => tg.name === name)) return 'duplicate';
    const tag = await createTag(db, { name, color: PRIMARY_COLOR });
    await addTagToCard(db, currentCard.id, tag.id);
    // タグ管理・検索などが使うストアのキャッシュにも反映（このカードに付与済み＝cardCount 1）
    useTagStore.getState().addTag({ ...tag, cardCount: 1 });
    setAllTags((prev) => [...prev, tag]);
    setCardTags(await getTagsByCardId(db, currentCard.id));
    return 'ok';
  }, [currentCard, allTags, db]);

  // フリップ時にメモ・タグシートを隠し、コードブロック選択をリセット（062 Phase 4：effect で直すと lint の set-state-in-effect＋描画の後に1コマ古い値が見える。前の値と比べてレンダー中に直す）
  const [prevIsFlipped, setPrevIsFlipped] = useState(isFlipped);
  if (isFlipped !== prevIsFlipped) {
    setPrevIsFlipped(isFlipped);
    if (!isFlipped) { setShowMemo(false); setShowTagSheet(false); }
  }
  const resetCodeSelection = useEffectEvent(() => { cbs.reset(); });
  useEffect(() => {
    resetCodeSelection();
  }, [isFlipped]);

  // メモを展開したらメモ欄までスクロール
  useEffect(() => {
    if (showMemo) {
      setTimeout(() => {
        backScrollRef.current?.scrollTo({
          y: memoSectionYRef.current,
          animated: true,
        });
      }, 100);
    }
  }, [showMemo]);

  function handleKeyPress(key: string) {
    if (!keyboardShortcutsEnabled) return;
    // 学習中（カード表示中）以外ではショートカットを無効化する。
    // ネイティブキーコマンドは完了画面/ロード中でも登録されたままのため明示的に弾く。
    if (completed || !currentCard) return;
    // 休憩中（039）はカード操作系のキーを無効化する（状態依存ガード方式・034 の慣習）。
    // Q（セッション終了）と B（戻る）はヘッダー活性の方針と揃えて許可。
    if (onBreak && key.toLowerCase() !== "q" && key.toLowerCase() !== "b") return;

    if (key === " ") {
      cbs.setRunTrigger(0);
      cbs.setRunKeepEditTrigger(0);
      cbs.setEditTrigger(0);
      setIsFlipped((v) => !v);
    } else if (key === "j" || key === "J" || key === "k" || key === "K") {
      // 選択中の Python ブロックの「デッキのページ」が先（カード編集の止まり先と同じ）
      if (pyNavRef.current?.move(key === "j" || key === "J" ? 1 : -1)) return;
      cbs.cycleCodeBlock(
        key === "j" || key === "J",
        currentCard,
        isFlipped,
        setShowMemo,
      );
    } else if (key.toLowerCase() === "r") {
      if (cbs.selectedCodeBlockIdx !== null) cbs.setRunTrigger((v) => v + 1);
    } else if (key === "cmdR") {
      // 058：⌘R＝コードブロックを編集中でもカーソルを残したまま実行（R・▶ は編集を抜けてから実行）
      if (cbs.selectedCodeBlockIdx !== null) cbs.setRunKeepEditTrigger((v) => v + 1);
    } else if (key === "v" || key === "sF" || key === "sR") {
      // 058：選択中のコードブロックのプレビュー枠。V＝プレビュー/ソース・⇧F＝⛶ 全画面・⇧R＝⟲ 実行前に戻す
      //（カード編集と同じキー。Space は表裏反転なので使えない）。ボタンが出ていないときは何もしない（ExecutionOutput）
      if (key === "v" && pyNavRef.current?.view()) return;
      if (cbs.selectedCodeBlockIdx !== null) {
        const action = key === "v" ? "toggleSource" : key === "sF" ? "expand" : "reset";
        cbs.setOutputTrigger((prev) => ({ action, n: (prev?.n ?? 0) + 1 }));
      }
    } else if (key === ".") {
      swipe.navigateWithSlide("next");
    } else if (key === ",") {
      swipe.navigateWithSlide("prev");
    } else if (key.toLowerCase() === "m" && isFlipped) {
      setShowMemo((v) => !v);
    } else if (key.toLowerCase() === "t") {
      if (isFlipped) handleToggleTagSheet();
    } else if (key.toLowerCase() === "f") {
      setIsFullscreen((v) => !v);
      cbs.setEditTrigger(0);
      cbs.setRunTrigger(0);
      cbs.setRunKeepEditTrigger(0);
    } else if (key.toLowerCase() === "u") {
      const ref = isFlipped ? backScrollRef : frontScrollRef;
      const y = isFlipped ? backScrollYRef.current : frontScrollYRef.current;
      ref.current?.scrollTo({
        y: Math.max(0, y - SCROLL_STEP),
        animated: true,
      });
    } else if (key.toLowerCase() === "d") {
      const ref = isFlipped ? backScrollRef : frontScrollRef;
      const y = isFlipped ? backScrollYRef.current : frontScrollYRef.current;
      ref.current?.scrollTo({ y: y + SCROLL_STEP, animated: true });
    } else if (key === "home") {
      const ref = isFlipped ? backScrollRef : frontScrollRef;
      ref.current?.scrollTo({ y: 0, animated: true });
    } else if (key === "end") {
      const ref = isFlipped ? backScrollRef : frontScrollRef;
      ref.current?.scrollToEnd({ animated: true });
    } else if (key.toLowerCase() === "q") {
      // 閲覧モードは集計画面が無いので「終了＝戻る」（確認も不要＝スキップする評価が無い）
      if (browseMode) safeBack();
      else handleFinishSession();
    } else if (key.toLowerCase() === "b") {
      safeBack();
    } else if (key.toLowerCase() === "s") {
      // 読む文字が無いカードでは何も起きない（ボタンも出ていない）＝空振りではなく無効。
      if (canSpeak) speech.toggle(speechText);
    } else if (key.toLowerCase() === "w") {
      if (cardLinks.length > 0) { Keyboard.dismiss(); setShowLinksModal((v) => !v); }
    } else if (key.toLowerCase() === "p") {
      openCardEdit();
    } else if (isFlipped && !grading && !browseMode) {
      if (key === "1") handleGradeWithSlide(0);
      else if (key === "2") handleGradeWithSlide(1);
      else if (key === "3") handleGradeWithSlide(2);
      else if (key === "4") handleGradeWithSlide(3);
    }
  }

  function handleFinishSession() {
    setShowFinishModal(true);
  }

  // 閲覧モードでは 1–4（グレード）が無いので一覧からも落とす（他キーは同じ）
  const shortcutSections = SESSION_SHORTCUT_SECTIONS.map((s) => ({
    title: t(s.titleKey),
    items: browseMode ? s.items.filter((it) => it.descKey !== "shortcut.grade") : s.items,
  })).filter((s) => s.items.length > 0);

  async function handleGrade(grade: Grade) {
    if (grading) return;
    setGrading(true);
    await submitGrade(grade);
    setGrading(false);
    // 046: 記録が確定した後に今日の枚数を数え直して目標達成を判定する
    void checkStudyGoal();
  }

  function handleGradeWithSlide(grade: Grade) {
    if (grading) return;
    swipe.navigateWithSlide("next", () => handleGrade(grade));
  }

  function handleCodeBlockChange(
    cardId: string,
    blockIndex: number,
    text: string,
    side: "front" | "back" | "memo" = "front",
  ) {
    const key =
      side === "back"
        ? cardId + "_back"
        : side === "memo"
          ? cardId + "_memo"
          : cardId;
    setEditedCodeBlocks((prev) => ({
      ...prev,
      [key]: { ...(prev[key] ?? {}), [blockIndex]: text },
    }));
  }

  // 034: 隠し TextInput（3つ）を撤去しネイティブキーコマンドへ。
  // 既存の handleKeyPress(key) ディスパッチはそのまま流用し、各キーから呼び出す。
  // ★矢印・Tab はこの画面では登録しない。理由: iPad は keyCommands をキャッシュするため、矢印を
  //   優先付きで登録すると編集中もキャッシュが“ただの矢印”を奪い続け、入力欄にカーソル移動が届かない。
  //   「最初から登録しない」ことで、コードブロック編集中は矢印=カーソル移動が常に効く。
  //   ナビは J/K（コードブロック巡回）・,/.（前後カード）で行う。
  // Return: 完了画面では戻る、それ以外は選択中コードブロックを編集開始（旧 onSubmitEditing）。
  useKeyCommands([
    { input: " ", handler: () => handleKeyPress(" ") },
    { input: "j", handler: () => handleKeyPress("j") },
    { input: "k", handler: () => handleKeyPress("k") },
    { input: "r", handler: () => handleKeyPress("r") },
    // 058：選択中のコードブロックのプレビュー枠（V＝プレビュー/ソース・⇧F＝⛶ 全画面・⇧R＝⟲ 実行前に戻す）
    { input: "v", handler: () => handleKeyPress("v") },
    { input: "f", modifierFlags: KeyCommand.keyModifierShift, handler: () => handleKeyPress("sF") },
    { input: "r", modifierFlags: KeyCommand.keyModifierShift, handler: () => handleKeyPress("sR") },
    // 058：⌘R＝編集中でもカーソルを残したまま実行（⌘ 付きは入力欄に取られずアプリに届く）
    { input: "r", modifierFlags: KeyCommand.keyModifierCommand, handler: () => handleKeyPress("cmdR") },
    { input: ".", handler: () => handleKeyPress(".") },
    { input: ",", handler: () => handleKeyPress(",") },
    { input: "m", handler: () => handleKeyPress("m") },
    { input: "f", handler: () => handleKeyPress("f") },
    { input: "u", handler: () => handleKeyPress("u") },
    { input: "d", handler: () => handleKeyPress("d") },
    // フルキーボードの PageUp/PageDown も画面スクロールに割り当て（U/D と同じ）。
    { input: KEY_PAGE_UP, handler: () => handleKeyPress("u") },
    { input: KEY_PAGE_DOWN, handler: () => handleKeyPress("d") },
    // Home/End で最上部・最下部へ一気にスクロール。
    { input: KEY_HOME, handler: () => handleKeyPress("home") },
    { input: KEY_END, handler: () => handleKeyPress("end") },
    // Home/End の無いキーボード向け：Shift+U=最上部 / Shift+D=最下部。
    { input: "u", modifierFlags: KeyCommand.keyModifierShift, handler: () => handleKeyPress("home") },
    { input: "d", modifierFlags: KeyCommand.keyModifierShift, handler: () => handleKeyPress("end") },
    { input: "q", handler: () => handleKeyPress("q") },
    { input: "b", handler: () => handleKeyPress("b") },
    // H/L でもカード送り（,/. と同じ。iPad は矢印未登録なので H/L が左右ナビになる）。
    { input: "h", handler: () => handleKeyPress(",") },
    { input: "l", handler: () => handleKeyPress(".") },
    { input: "s", handler: () => handleKeyPress("s") },
    { input: "w", handler: () => handleKeyPress("w") },
    { input: "t", handler: () => handleKeyPress("t") },
    { input: "p", handler: () => handleKeyPress("p") },
    { input: "1", handler: () => handleKeyPress("1") },
    { input: "2", handler: () => handleKeyPress("2") },
    { input: "3", handler: () => handleKeyPress("3") },
    { input: "4", handler: () => handleKeyPress("4") },
    {
      input: KeyCommand.keyInputEnter,
      handler: () => {
        if (completed) { safeBack(); return; }
        if (!currentCard) return;
        if (onBreak) return;
        if (pyNavRef.current?.enter()) return;
        if (cbs.selectedCodeBlockIdx !== null) cbs.setEditTrigger((v) => v + 1);
      },
    },
    // 矢印は iPhone のみ登録（上下=K/J コードブロック巡回、左右=,/. 前後カード）。iPad は登録しない＝
    // コードブロック編集中のカーソル移動を優先（iPhone はフォーカスエンジンが無く両立する）。
    ...(((Platform as any).isPad ? [] : [
      { input: KeyCommand.keyInputUpArrow, handler: () => handleKeyPress("k") },
      { input: KeyCommand.keyInputDownArrow, handler: () => handleKeyPress("j") },
      { input: KeyCommand.keyInputLeftArrow, handler: () => handleKeyPress(",") },
      { input: KeyCommand.keyInputRightArrow, handler: () => handleKeyPress(".") },
    ]) as { input: string; handler: () => void }[]),
    // ?（Shift+/）= ショートカット一覧を開く（閉じる/トグルは ShortcutsModal 側が担当）
    { input: '/', modifierFlags: KeyCommand.keyModifierShift, handler: () => setShowShortcutsModal((v) => !v) },
  // リンク一覧/タグシート/ショートカット一覧/全画面プレビューの表示中は背景のショートカットを解除する
  // （LinksSheet/TagSheet/専用 Return は別フックが担当）。終了確認・タイマー系・目標達成（アラート）は
  // 表示中にキーを独占する（054）ので含めない。
  ], !showLinksModal && !showTagSheet && !showShortcutsModal && !interactivePreviewOpen);

  // ESC は編集中も含めて常時有効（編集解除／モーダル閉じ／全画面解除／戻る）。
  // ⌘W も同じ順に閉じるが、最後は戻る（セッションを黙って抜ける）代わりに Q＝終了の確認（閲覧は即戻る）。
  //   登録しないと iPadOS がアプリの窓を閉じるので、Esc と同じ常時フックに置く。
  useKeyCommands([
    { input: KeyCommand.keyInputEscape, handler: () => closeTopmost(safeBack) },
    { input: 'w', modifierFlags: KeyCommand.keyModifierCommand, handler: () => closeTopmost(() => handleKeyPress("q")) },
  ]);
  function closeTopmost(onNothingOpen: () => void) {
    // 041: 全画面インタラクティブプレビュー表示中はモーダル自身の Esc が閉じる担当。
    // ここで処理を進めると最後に safeBack() が走り学習セッションごと抜けてしまうため最優先で return。
    if (interactivePreviewOpen) return;
    if (completed) { safeBack(); return; }
    // コードブロック編集中は編集解除を最優先（実入力欄を blur すると onEditBlur が走る）。
    if (codeEditingRef.current) { Keyboard.dismiss(); return; }
    if (showLinksModal) { setShowLinksModal(false); return; }
    // タグシートの Esc はシート側が担当（新規作成中=キャンセル/それ以外=閉じる の二段階のため）
    if (showTagSheet) return;
    if (showShortcutsModal) { setShowShortcutsModal(false); return; }
    if (isFullscreen) {
      setCodeEditing(false);
      setIsFullscreen(false);
      cbs.setEditTrigger(0);
      cbs.setRunTrigger(0);
      cbs.setRunKeepEditTrigger(0);
      return;
    }
    onNothingOpen();
  }

  // ショートカット一覧（OK のみ）表示中の Return = 閉じる（main は同時に解除されているので Return 重複しない）。
  // 終了確認（アラート）の Return は ConfirmModal 自身が受け持つ（054）。
  useKeyCommands([
    { input: KeyCommand.keyInputEnter, handler: () => setShowShortcutsModal(false) },
  ], showShortcutsModal);

  // ヘッダーは他の画面と同じテーマの色（061 Phase 3・lib/theme の chrome）。本文（素の背景＝カードを浮き立たせる）とは
  // 違う色になるが、学習中・完了画面とも他の画面とそろえる（Duo の帯も同じ色）
  const headerBackground = theme.colors.chrome;
  // iPhone 用インラインカスタムヘッダー（headerShown:false のため全状態で共通利用）
  const iPhoneHeader = !(Platform as any).isPad ? (
    <View style={{ height: headerHeights.total, backgroundColor: headerBackground, ...headerHeights.bleed }}>
      <HeaderBottomLine />
      <View style={{
        position: 'absolute', ...headerHeights.row, bottom: 0, height: headerHeights.content,
        flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8,
      }}>
        <Pressable
          onPress={!completed && keyboardShortcutsEnabled ? () => setShowShortcutsModal(true) : undefined}
          style={{
            position: 'absolute', left: 0, right: 0,
            alignItems: 'center', flexDirection: 'row', justifyContent: 'center',
            paddingHorizontal: 80, gap: 4,
          }}
        >
          {/* 閲覧モード（記録なし）の目印。グレードボタンが出ないことと合わせて状態を示す */}
          {browseMode && (
            <Ionicons
              name="eye-outline"
              size={20}
              color={theme.colors.textSecondary}
              accessibilityLabel={t("study.browseMode")}
            />
          )}
          {headerDeck?.iconName && (
            <Ionicons
              name={headerDeck.iconName as any}
              size={20}
              color={resolveDeckIconColors(headerDeck.colorHex, theme).color}
            />
          )}
          <Text
            style={{ fontWeight: "600", fontSize: theme.fontSize.lg, color: theme.colors.text, maxWidth: screenWidth * 0.46, flexShrink: 1 }}
            numberOfLines={1}
            maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
          >
            {sessionTitle}
          </Text>
          {!completed && keyboardShortcutsEnabled && (
            <MaterialIcons name="keyboard" size={22} color={theme.colors.primary} />
          )}
        </Pressable>
        {!completed && !loading ? (
          <HeaderBackButton onPress={() => safeBack()} />
        ) : (
          <View style={{ width: 38 }} />
        )}
        <View style={{ flex: 1 }} />
        {!completed && currentCard && (
          <>
            <Pressable
              onPress={openCardEdit}
              style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' }}
              hitSlop={4}
            >
              <Ionicons name="pencil-sharp" size={26} color={theme.colors.primary} />
            </Pressable>
            {/* 閲覧モードは集計画面が無く「終了＝戻る」なので、戻るボタンと重複する終了ボタンは出さない */}
            {!browseMode && (
              <Pressable
                onPress={handleFinishSession}
                style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' }}
                hitSlop={4}
              >
                <Ionicons name="play-skip-forward" size={26} color={theme.colors.primary} />
              </Pressable>
            )}
          </>
        )}
      </View>
    </View>
  ) : null;

  if (loading) {
    return (
      <>
        {iPhoneHeader}
        <View style={[styles.center, { backgroundColor: theme.baseBackground }]}>
          <ActivityIndicator size="large" color={theme.colors.primary} />
        </View>
      </>
    );
  }

  // 閲覧モードの完了：集計画面を持たないので、戻る（上の effect）までヘッダーだけ出しておく。
  // null を返すと 1 フレーム白く抜けるため loading と同じ形にする。
  if (completed && browseMode) {
    return (
      <>
        {iPhoneHeader}
        <View style={[styles.center, { backgroundColor: theme.baseBackground }]} />
      </>
    );
  }

  // セッション完了画面
  if (completed) {
    const { again, hard, good, easy } = result.gradeCount;
    const reviewed = result.reviewed;
    const totalCards = result.totalCards;
    const skipped = totalCards - reviewed;
    const skipColor = theme.dark ? "#6B7280" : "#9CA3AF";
    // 凡例用（評価なし→再度→難しい→普通→簡単 の順）
    const gradeItems: { key: string; count: number; color: string }[] = [
      ...(skipped > 0
        ? [{ key: t("study.skipped"), count: skipped, color: skipColor }]
        : []),
      { key: t("grade.again"), count: again, color: GRADE_COLORS.again },
      { key: t("grade.hard"), count: hard, color: GRADE_COLORS.hard },
      { key: t("grade.good"), count: good, color: GRADE_COLORS.good },
      { key: t("grade.easy"), count: easy, color: GRADE_COLORS.easy },
    ];
    // チャート描画用（12時から時計回りに 簡単→普通→難しい→再度→評価なし）
    const gradeChartItems: { count: number; color: string }[] = [
      { count: easy,    color: GRADE_COLORS.easy },
      { count: good,    color: GRADE_COLORS.good },
      { count: hard,    color: GRADE_COLORS.hard },
      { count: again,   color: GRADE_COLORS.again },
      ...(skipped > 0 ? [{ count: skipped, color: skipColor }] : []),
    ];
    const gradeMaxCountDigits = Math.max(...gradeItems.map(g => String(g.count).length));
    const gradeCountFontSize = fontSizeForDigits(theme, gradeMaxCountDigits, 1.2);
    const gradeMaxLabelLen = Math.max(...gradeItems.map(g => g.key.length));
    const gradeLabelFontSize = gradeMaxLabelLen >= 3 ? theme.fontSize.xs : theme.fontSize.sm;
    const reviewRate =
      totalCards > 0 ? Math.round((reviewed / totalCards) * 100) : 0;
    // 正答率＝再考（again）以外の割合。FSRS は苦手（hard）も「思い出せた」として間隔を延ばすので正答に数える
    // （統計のドーナツ・カードの統計と同じ定義）。
    const correctRate =
      reviewed > 0 ? Math.round(((hard + good + easy) / reviewed) * 100) : 0;
    const nextReviewDiffDays = result.earliestNextReview
      ? (() => {
          const today = new Date();
          today.setHours(0, 0, 0, 0);
          const target = new Date(result.earliestNextReview.slice(0, 10));
          target.setHours(0, 0, 0, 0);
          return Math.round((target.getTime() - today.getTime()) / 86400000);
        })()
      : null;
    const nextReviewValue = nextReviewDiffDays === null ? null
      : nextReviewDiffDays <= 0 ? t("stats.nextReviewToday")
      : nextReviewDiffDays === 1 ? t("stats.nextReviewTomorrow")
      : String(nextReviewDiffDays);
    const nextReviewUnit = nextReviewDiffDays !== null && nextReviewDiffDays > 1
      ? t("stats.unitDaysLater")
      : '';

    let cumDeg = 0;
    const donutSlices =
      totalCards > 0
        ? gradeChartItems
            .filter(({ count }) => count > 0)
            .map(({ color, count }) => {
              const sweepDeg = (count / totalCards) * 360;
              const path = donutArcPath(cumDeg, cumDeg + sweepDeg);
              cumDeg += sweepDeg;
              return { color, path };
            })
        : [];

    return (
      <>
        <Stack.Screen options={{ headerShown: false }} />
        {(Platform as any).isPad ? (
          <View
            style={{
              height: headerHeights.total,
              backgroundColor: headerBackground,
              justifyContent: "flex-end",
              alignItems: "center",
              paddingBottom: 10,
            }}
          >
            <HeaderBottomLine />
            <Text
              style={{ fontWeight: "600", fontSize: theme.fontSize.lg, color: theme.colors.text }}
              numberOfLines={1}
              maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
            >
              {t("study.title")}
            </Text>
          </View>
        ) : iPhoneHeader}
        <ScrollView
          style={{ flex: 1, backgroundColor: theme.cardTheme.background }}
          contentContainerStyle={styles.completeScreen}
          bounces={false}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Ionicons name="checkmark-circle" size={32} color="#43A047" />
            <Text
              style={[styles.completeTitle, { color: theme.colors.text, fontSize: theme.fontSize.xl }]}
              maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
            >
              {t("study.complete")}
            </Text>
          </View>
          {/* 046: 今日の目標に対する進捗。達成／未達成の両方を出す
              （未達成のときだけ出すと責められている感じになるので、常に情報として置く）。 */}
          {goalProgress !== null && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Ionicons
                name={goalProgress >= studyGoalCount ? "flag" : "flag-outline"}
                size={theme.fontSize.md}
                color={goalProgress >= studyGoalCount ? "#43A047" : theme.colors.textSecondary}
              />
              {goalProgress >= studyGoalCount ? (
                <Text
                  style={{ color: "#43A047", fontSize: theme.fontSize.md }}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                >
                  {t("study.goalDone", { count: studyGoalCount })}
                </Text>
              ) : (
                // 残り枚数は「あと何枚やればよいか」＝この画面で唯一の行動につながる数字なので、
                // 文章に埋もれないよう入れ子 Text でサイズ・太さ・色を上げる（ホームの件数表示と同じ青）。
                <Text
                  style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.md }}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                >
                  {t("study.goalRemainingLabel")}{" "}
                  <Text style={{ color: theme.colors.primary, fontSize: theme.fontSize.xl, fontWeight: "700" }}>
                    {studyGoalCount - goalProgress}
                  </Text>
                  {t("study.goalRemainingUnit")}
                </Text>
              )}
            </View>
          )}
          {reviewed > 0 && (
            <View
              style={[
                styles.summarySection,
                { backgroundColor: theme.baseSurface },
              ]}
            >
              {/* 評価済み ◯/◯ 枚 */}
              <Text
                style={{
                  color: theme.colors.textSecondary,
                  fontSize: theme.fontSize.lg,
                  textAlign: "center",
                }}
                maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
              >
                {t("study.reviewedOf", { reviewed, count: totalCards })}
              </Text>
              {/* ドーナツチャート */}
              <View style={styles.donutContainer}>
                <Svg width={DONUT_SIZE} height={DONUT_SIZE}>
                  <Circle
                    cx={DONUT_CX}
                    cy={DONUT_CY}
                    r={DONUT_R}
                    fill={theme.colors.progressBg}
                  />
                  {donutSlices.map(({ color, path }, i) => (
                    <Path key={i} d={path} fill={color} />
                  ))}
                  <Circle
                    cx={DONUT_CX}
                    cy={DONUT_CY}
                    r={DONUT_INNER_R}
                    fill={theme.baseSurface}
                  />
                  <SvgText
                    x={DONUT_CX}
                    y={DONUT_CY + 10}
                    textAnchor="middle"
                    fontSize={24}
                    fontWeight="700"
                    fill={theme.colors.text}
                  >
                    {reviewRate}
                  </SvgText>
                </Svg>
              </View>

              <View style={[styles.sectionSeparator, { backgroundColor: theme.colors.border }]} />

              {/* グレード別枚数 */}
              <View style={styles.summaryGradeRow}>
                {gradeItems.map(({ key, count, color }) => (
                  <View key={key} style={styles.gradeItem}>
                    <Text
                      style={[
                        styles.gradeItemCount,
                        { color, fontSize: gradeCountFontSize },
                      ]}
                      allowFontScaling={false}
                      numberOfLines={1}
                    >
                      {count}
                    </Text>
                    <Text
                      style={{
                        color: theme.colors.textSecondary,
                        fontSize: gradeLabelFontSize,
                        fontWeight: '600',
                      }}
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}
                    >
                      {key}
                    </Text>
                  </View>
                ))}
              </View>

              <View style={[styles.sectionSeparator, { backgroundColor: theme.colors.border }]} />

              {/* 正答率・次回予定・平均回答時間 */}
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
                    {t("stats.correctRate")}
                  </Text>
                  <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                    {t("stats.unitPercent")}
                  </Text>
                </View>
                {nextReviewValue != null && (
                  <View style={styles.statItem}>
                    <Text
                      style={[styles.statValue, { color: theme.colors.text, fontSize: theme.fontSize.xl }]}
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                    >
                      {nextReviewValue}
                    </Text>
                    <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                      {t("stats.nextReview")}
                    </Text>
                    <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                      {nextReviewUnit}
                    </Text>
                  </View>
                )}
                {result.avgResponseTimeMs != null && (
                  <View style={styles.statItem}>
                    <Text
                      style={[styles.statValue, { color: theme.colors.text, fontSize: theme.fontSize.xl }]}
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                    >
                      {(result.avgResponseTimeMs / 1000).toFixed(1)}
                    </Text>
                    <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                      {t("stats.avgResponseTime")}
                    </Text>
                    <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                      {t("stats.unitSeconds")}
                    </Text>
                  </View>
                )}
              </View>
            </View>
          )}

          <TouchableOpacity
            style={[styles.backBtn, { backgroundColor: theme.colors.primary }]}
            onPress={() => safeBack()}
            activeOpacity={0.8}
          >
            <Text
              style={[
                styles.backBtnText,
                {
                  color: theme.colors.primaryText,
                  fontSize: theme.fontSize.lg,
                },
              ]}
              maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
            >
              {t("common.ok")}
            </Text>
          </TouchableOpacity>
        </ScrollView>
      </>
    );
  }

  if (!currentCard) {
    return (
      <>
        {iPhoneHeader}
      </>
    );
  }

  const progressRatio =
    result.totalCards > 0 ? (currentIndex + 1) / result.totalCards : 0;

  // ---- 046: 今日の目標の残り枚数バッジ / 達成ピル -----------------------------
  // **目標 ON なら達成時の動作（3択）に関わらず常時出す**＝「なし」を選んでも学習画面に
  // 目標が残る（＝オンなのに何も無い状態を作らない）。閲覧モードは記録が残らないので出さない。
  const goalAchieved = goalTodayCount !== null && goalTodayCount >= studyGoalCount;
  // ⚠️ **達成したら数字を落として旗だけにする**＝残り枚数は「あと何枚やるか」という行動の
  // ための数字なので、達成後は意味が無い（情報が減るぶん表示も縮む）。
  // 旗＝目標・緑＝達成は学習タブの目標行／完了画面と同じ記号で、色も同じ FILTER_COLORS.learned。
  const goalBadgeEl = goalActive && goalTodayCount !== null ? (
    <View
      style={styles.goalBadge}
      // 旗と数字を1つの読み上げ単位にまとめる（accessible が無いと数字だけが読まれる）
      accessible
      accessibilityLabel={
        goalAchieved
          ? t("study.goalDone", { count: studyGoalCount })
          : `${t("study.goalBadgeLabel")} ${t("study.goalRowRemaining", { count: studyGoalCount - goalTodayCount })}`
      }
    >
      <Ionicons
        name={goalAchieved ? "flag" : "flag-outline"}
        size={theme.fontSize.md}
        color={goalAchieved ? FILTER_COLORS.learned : theme.colors.textSecondary}
      />
      {!goalAchieved && (
        <Text
          style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, fontWeight: "600" }}
          maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
        >
          {studyGoalCount - goalTodayCount}
        </Text>
      )}
    </View>
  ) : null;

  /** 達成ピル（「お知らせ」＝`'pill'` 用）。配色は ArchivePill と同じテーマ反転＝カードから確実に浮く。
   *  `pointerEvents="none"` ＝**タップ標的にしない**（2.5秒の的は押し損ねやすく、外すと
   *  カードがフリップする）。学習を完了したいときはヘッダーの終了ボタンか Q キーを使う。 */
  const renderGoalPill = (top: number) =>
    goalPillVisible ? (
      <View pointerEvents="none" style={[styles.goalPillOverlay, { top }]}>
        <View style={[styles.goalPill, { backgroundColor: theme.colors.text }]}>
          <Ionicons name="flag" size={16} color={theme.colors.background} />
          <Text
            style={{ color: theme.colors.background, fontSize: theme.fontSize.sm, fontWeight: "600" }}
            maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
          >
            {t("study.goalPill", { count: studyGoalCount })}
          </Text>
        </View>
      </View>
    ) : null;

  /** 049: 読み上げ FAB。下段（前後送り or 評価行）の真上・左端に浮かせる。
   *  **カードの外側に兄弟として重ねる**ので反転抑止（FlipSuppressContext）は不要
   *  ＝タップはカードに届かない（学習タイマーと同じ方式）。
   *  通常モードと全画面モードで**同じ位置**（左下）に出す＝全画面のヘッダー右上に置いていたが、
   *  画面が広いほど上端は指が届きにくく、モードで置き場所が変わるのも分かりにくいため。
   *  `bottom` は下段の実測値（評価行）か ◀ の位置（前後送り）から呼び出し側が決める。 */
  const renderSpeakFab = (bottom: number) => (
    <GlassFab
      onPress={() => speech.toggle(speechText)}
      style={[styles.speakFab, { bottom }]}
      // ガラスのときは再生中を薄い青のガラスで示す（下の下地と同じ役目）
      tint={speech.speaking ? theme.colors.primary : null}
      neutralColor={theme.cardTheme.background}
      tintAlpha={SPEAKING_TINT_ALPHA}
      glassStyle="clear"
      fallbackStyle={[
        {
          // 再生中は丸に**薄い青の下地**を敷く（`+ '20'` ＝ デッキアイコン・アイコン選択と
          // 同じアルファ付与の慣習）。アイコンの形（スピーカー ⇄ 停止）だけだと
          // 鳴っているかが分かりにくいため。**青ベタにはしない**＝読み上げは補助機能で、
          // カード本文や裏面の評価ボタンより目立つのは重要度の順序がおかしくなるため。
          // アイコンを青にするのは、真下の ◀（グレー）と役割が違うことを待機中から示すため。
          backgroundColor: speech.speaking ? theme.colors.primary + '20' : theme.cardTheme.background,
          borderColor: theme.cardTheme.border,
        },
      ]}
      size={SPEAK_FAB_SIZE}
      hitSlop={8}
      accessibilityLabel={t("study.speak")}
    >
      {/* 塗りつぶしのアイコン同士（スピーカー ⇄ 停止）で切り替える */}
      <Ionicons
        name={speech.speaking ? "stop" : "volume-high"}
        size={24}
        color={theme.colors.primary}
      />
    </GlassFab>
  );

  /** 061 Phase 4：帯の中身。上＝＜ 戻る（push 画面と同じ定位置）、下寄せ＝上から 読み上げ → ◀ → ▶
   *  （▶ はいちばん押すので親指に近い一番下）。評価の4ボタンは横幅が要るので本文の下に残す。
   *  **帯では裏面でも ◀ ▶ を出す**＝評価せずに送る/戻るは、キー（`,` `.`）・横スワイプでは元から裏面でもできた。
   *  本文の下の段は評価の4ボタンで埋まり置き場所が無かっただけなので、場所のある帯では出す（2026-10-31）。
   *  休憩中は本文の ◀ ▶・読み上げが覆いの下で押せないのに合わせて淡くして押せなくする（＜ はヘッダーと同じく押せる） */
  const bandDisabled = onBreak;
  // 先頭カードの ◀ は「前のカード」ではなく一覧へ戻るボタン＝カード一覧の左下と同じ青丸にして役割の違いを見せる
  const firstCardBack = currentIndex === 0;
  const prevButtonColors = firstCardBack
    ? { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary }
    : { backgroundColor: theme.cardTheme.background, borderColor: theme.cardTheme.border };
  const prevChevronColor = firstCardBack ? "#FFF" : theme.colors.textTertiary;
  // ガラスのとき：先頭カードの ◀ は青いガラス（左下の戻るボタンと同じ）・それ以外は色なしのガラス。
  // ◀ ▶ は透ける clear（ホームのタグボタンと同じ＝regular の曇りガラスは透け感が少ない）
  // 色なしのガラスにはカードテーマのカードの色を重ねる（ガラス以前の ◀ ▶・読み上げの背景と同じ色）
  const prevTint = firstCardBack ? theme.colors.primary : null;
  const nextButtonColors = { backgroundColor: theme.cardTheme.background, borderColor: theme.cardTheme.border };
  // 全画面の ◀ ▶ の下端＝通常モードの下段の行（下の余白＋表裏でそろえた行の高さの真ん中）と同じ位置。
  // ⚠️ `insets.bottom` を足さない＝通常モードの下段は safe area を足していないので、足すと全画面の切り替えで上下に動く（2026-11-07）
  const fullscreenNavBottom = BOTTOM_BAR_PADDING_BOTTOM + (bottomRowMinHeight - BOTTOM_ROW_MIN_HEIGHT) / 2;
  const studyBand = inBand ? (
    <BandContent>
      <BandColumn
        top={(
          <BackFab style={styles.bandBtn} onPress={() => safeBack()} hitSlop={6} size={BAND_BUTTON_SIZE} iconSize={24} />
        )}
      >
        {canSpeak && (
          <GlassFab
            style={[styles.bandBtn, styles.bandBtnOutline, bandDisabled && styles.bandBtnDisabled]}
            fallbackStyle={{
              backgroundColor: speech.speaking ? theme.colors.primary + '20' : theme.cardTheme.background,
              borderColor: theme.cardTheme.border,
            }}
            tint={speech.speaking ? theme.colors.primary : null}
            neutralColor={theme.cardTheme.background}
            tintAlpha={SPEAKING_TINT_ALPHA}
            glassStyle="clear"
            size={BAND_BUTTON_SIZE}
            onPress={() => speech.toggle(speechText)}
            disabled={bandDisabled}
            hitSlop={6}
            accessibilityLabel={t("study.speak")}
          >
            <Ionicons name={speech.speaking ? "stop" : "volume-high"} size={22} color={theme.colors.primary} />
          </GlassFab>
        )}
        <GlassFab
          style={[styles.bandBtn, styles.bandBtnOutline, bandDisabled && styles.bandBtnDisabled]}
          fallbackStyle={prevButtonColors}
          tint={prevTint}
          neutralColor={theme.cardTheme.background}
          glassStyle="clear"
          size={BAND_BUTTON_SIZE}
          onPressIn={() => {
            pressNavigatedRef.current = false;
            if (curIdxRef.current > 0) startHold("prev");
          }}
          onPressOut={stopHold}
          onPress={() => { if (curIdxRef.current === 0 && !pressNavigatedRef.current) safeBack(); }}
          disabled={bandDisabled}
          hitSlop={6}
        >
          <Ionicons
            name="chevron-back"
            size={22}
            color={prevChevronColor}
          />
        </GlassFab>
        <GlassFab
          style={[styles.bandBtn, styles.bandBtnOutline, bandDisabled && styles.bandBtnDisabled]}
          fallbackStyle={nextButtonColors}
          neutralColor={theme.cardTheme.background}
          glassStyle="clear"
          size={BAND_BUTTON_SIZE}
          onPressIn={() => startHold("next")}
          onPressOut={stopHold}
          disabled={bandDisabled}
          hitSlop={6}
        >
          <Ionicons
            name="chevron-forward"
            size={22}
            color={currentIndex >= result.totalCards - 1 ? theme.colors.primary : theme.colors.textTertiary}
          />
        </GlassFab>
      </BandColumn>
    </BandContent>
  ) : null;

  const hasMemo = currentCard.memoContent.some(
    (b: Block) =>
      (b.type !== "image" && "content" in b && b.content.trim() !== "") ||
      (b.type === "image" && !!b.uri),
  );

  // メモトグル（Pressable で処理するため memoTapGesture は使用しない）
  const memoToggle = (
    <Pressable style={styles.memoToggle} onPress={handleToggleMemo} onTouchStart={suppress}>
      <Ionicons
        name={showMemo ? "eye-off-outline" : "eye-outline"}
        size={16}
        color={theme.colors.textTertiary}
      />
      <Text
        style={{ color: theme.colors.textTertiary }}
        maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
      >
        {showMemo ? t("study.hideMemo") : t("common.memo")}
      </Text>
    </Pressable>
  );

  const memoBlock = hasMemo && (
    <View
      style={styles.memoSection}
      onLayout={(e) => {
        memoSectionYRef.current = e.nativeEvent.layout.y;
        memoScrollBaseYRef.current =
          memoSectionYRef.current + memoContentOffsetRef.current;
      }}
    >
      {memoToggle}
      {showMemo && (
        <View
          style={[
            styles.memoContent,
            {
              backgroundColor: theme.cardTheme.memoBackground,
              borderLeftColor: theme.colors.inputBorder,
            },
          ]}
          onLayout={(e) => {
            memoContentOffsetRef.current = e.nativeEvent.layout.y;
            memoScrollBaseYRef.current =
              memoSectionYRef.current + memoContentOffsetRef.current;
          }}
        >
          <BlocksView
            blocks={currentCard.memoContent}
            editableCode
            editedContents={editedCodeBlocks[currentCard.id + "_memo"]}
            onCodeBlockChange={(i, text) =>
              handleCodeBlockChange(currentCard.id, i, text, "memo")
            }
            onEditFocus={handleMemoCodeEditFocus}
            onEditBlur={handleCodeEditBlur}
            onForceKeyboardFocus={handleForceKeyboardFocus}
            onSelectCodeBlock={makeSelectHandler('memo', 'back')}
            runTrigger={
              showMemo && cbs.selectedCodeBlockSide === "memo"
                ? cbs.runTrigger
                : undefined
            }
            outputTrigger={showMemo && cbs.selectedCodeBlockSide === "memo" ? cbs.outputTrigger : undefined}
            runKeepEditTrigger={showMemo && cbs.selectedCodeBlockSide === "memo" ? cbs.runKeepEditTrigger : undefined}
            editTrigger={
              showMemo && cbs.selectedCodeBlockSide === "memo"
                ? cbs.editTrigger
                : undefined
            }
            selectedCodeBlockIdx={
              showMemo && cbs.selectedCodeBlockSide === "memo"
                ? cbs.selectedCodeBlockIdx
                : null
            }
            exitAllEditTrigger={memoExitAllEditTrigger}
            scrollRef={backScrollRef}
            scrollYRef={backScrollYRef}
            scrollBaseYRef={memoScrollBaseYRef}
            deckSqlStages={currentDeckSqlStages} deckHtmlStages={currentDeckHtmlStages} deckHtmlImages={currentDeckHtmlImages}
          />
        </View>
      )}
    </View>
  );

  // 裏面のタグ行：現在タグをチップで常時表示し、タップ（/ T キー）でタグシートを開く。
  // onTouchStart={suppress} でカードフリップへの伝播を防ぐ（memoToggle と同じ）。
  const tagRow = (
    <Pressable
      style={styles.tagRow}
      onPress={handleToggleTagSheet}
      onTouchStart={suppress}
      accessibilityLabel={t("study.cardTags")}
    >
      <Ionicons name="pricetag-outline" size={16} color={theme.colors.textTertiary} />
      {cardTags.length === 0 ? (
        <Text
          style={{ color: theme.colors.textTertiary }}
          maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
        >
          {t("study.cardTags")}
        </Text>
      ) : (
        cardTags.map((tg) => {
          // テーマ追従（__theme__）等のセンチネル色を実色に解決し、背景に溶ける色は枠線で縁取る
          const tagColor = resolveTagColor(tg.color, theme);
          const blends = tagColor === theme.colors.background;
          return (
            <View key={tg.id} style={[styles.tagChip, { borderColor: theme.colors.inputBorder }]}>
              <View style={[styles.tagDot, { backgroundColor: tagColor }, blends && { borderWidth: 1, borderColor: themedFrameBorder(theme) }]} />
              <Text
                style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }}
                numberOfLines={1}
                maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}
              >
                {tg.name}
              </Text>
            </View>
          );
        })
      )}
    </Pressable>
  );

  // 表面のあいだも見えない評価の行を置いて高さを測っておく＝最初に裏返したときに初めて高さを知ると、
  // その1回だけ下段が高くなって読み上げ FAB が上へ動いた（iPad＝評価が ◀ ▶ の 56pt より高い・2026-11-07）。
  // 中身は本物と同じ（文字サイズ・余白で高さが決まる）。押せず読み上げにも出ない
  const gradeRowMeasure = (
    <View
      style={styles.gradeRowMeasure}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View style={styles.gradeRow} onLayout={(e) => bumpBottomRow(e.nativeEvent.layout.height)}>
        {GRADES.map(({ grade, labelKey, color }) => (
          <View key={grade} style={[styles.gradeBtn, { borderColor: color }]}>
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              style={[styles.gradeBtnText, { color, fontSize: theme.fontSize.lg }]}
              maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}
            >
              {t(labelKey)}
            </Text>
            <View style={styles.prevGradeDot} />
          </View>
        ))}
      </View>
    </View>
  );

  const gradeRow = (
    <View
      style={[styles.gradeRow, { minHeight: bottomRowMinHeight }]}
      onLayout={(e) => bumpBottomRow(e.nativeEvent.layout.height)}
    >
      {GRADES.map(({ grade, labelKey, color }) => (
        <TouchableOpacity
          key={grade}
          style={[
            styles.gradeBtn,
            { borderColor: color, backgroundColor: theme.baseSurface },
            grading && styles.gradeBtnDisabled,
          ]}
          onPress={() => handleGradeWithSlide(grade)}
          disabled={grading}
          activeOpacity={0.7}
        >
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            style={[
              styles.gradeBtnText,
              { color, fontSize: theme.fontSize.lg },
            ]}
            maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}
          >
            {t(labelKey)}
          </Text>
          <View style={[styles.prevGradeDot, { backgroundColor: prevGrade === grade ? color : 'transparent' }]} />
        </TouchableOpacity>
      ))}
    </View>
  );

  // タイマーの長押しメニューと終了アラート（通常/全画面の両モードで描画する。
  // 全画面に置かないと、gate オフのままモーダルが出ず操作不能になる＝? / Q モーダルと同じ理由）。
  // キーは J/K で選んでから Return・Esc（054＝開いた時点では未選択なので連打で確定しない）。
  const timerModals = (
    <>
      <ConfirmModal
        visible={showTimerMenu}
        title={t("study.timerMenuTitle")}
        message={t("study.timerMenuMessage")}
        actions={onBreak ? [
          // 休憩中の長押しメニュー: スキップ（次の学習へ）と終了の2択（039）
          { label: t("study.timerSkipBreak"), onPress: () => { setShowTimerMenu(false); timer.skipBreak(); } },
          { label: t("study.timerStop"), onPress: () => { setShowTimerMenu(false); timer.stop(); } },
        ] : [
          { label: t("study.timerRestart"), onPress: () => { setShowTimerMenu(false); timer.restart(); } },
          { label: t("study.timerStop"), onPress: () => { setShowTimerMenu(false); timer.stop(); } },
        ]}
        onClose={() => setShowTimerMenu(false)}
      />
      <ConfirmModal
        visible={showTimerEndModal}
        title={t(timer.cycleCount > 1 ? "study.timerPomodoroEndTitle" : "study.timerEndTitle")}
        message={t(timer.cycleCount > 1 ? "study.timerPomodoroEndMessage" : "study.timerEndMessage")}
        actions={[
          // 「続ける」＝タイマーを設定分数で再スタート（もう1周・ポモドーロは全サイクルをサイクル1から）。
          // タイマー無しで続けたい場合は Esc/背景タップ（onClose）で閉じる＝stop のまま
          { label: t("study.timerContinue"), onPress: () => { setShowTimerEndModal(false); timer.restart(); } },
          { label: t("study.timerFinish"), onPress: () => { setShowTimerEndModal(false); finishSession(); } },
        ]}
        onClose={() => { setShowTimerEndModal(false); timer.stop(); }}
      />
      {/* 046: 1日の目標枚数の達成アラート。目標は上限ではなく目安なので「続ける」を必ず用意する
          （閉じた後は goalFiredRef により、このセッションでは再発火しない）。 */}
      <ConfirmModal
        visible={showGoalModal}
        title={t("study.goalReachedTitle")}
        message={t("study.goalReachedMessage", { count: studyGoalCount })}
        actions={[
          { label: t("study.goalContinue"), onPress: () => setShowGoalModal(false) },
          { label: t("study.timerFinish"), onPress: () => { setShowGoalModal(false); finishSession(); } },
        ]}
        onClose={() => setShowGoalModal(false)}
      />
    </>
  );

  if (isFullscreen) {
    return (
      <>
        {studyBand}
        <Stack.Screen
          options={{
            title: t("study.title"),
            headerBackTitle: "",
            headerShown: false,
          }}
        />
        <View
          style={[styles.container, { backgroundColor: theme.cardTheme.background }]}
        >
          {/* ヘッダー行（実体あり、スクロール外）。休憩中はオーバーレイより上に残す
              （戻る/リンク/鉛筆/完了は休憩中も活性＝離脱を塞がない方針・039） */}
          <View style={[styles.fullscreenHeader, onBreak && { zIndex: 30 }]}>
            <Pressable
              style={styles.fullscreenExitBtn}
              onPress={() => {
                setCodeEditing(false);
                setIsFullscreen(false);
                cbs.setEditTrigger(0);
                cbs.setRunTrigger(0);
                cbs.setRunKeepEditTrigger(0);
              }}
            >
              <Ionicons
                name="contract-outline"
                size={Math.round(theme.fontSize.xxl)}
                color={theme.colors.iconSubtle}
              />
            </Pressable>
            {cardLinks.length > 0 && (
              <Pressable
                style={styles.fullscreenEditBtn}
                onPress={() => setShowLinksModal(true)}
                accessibilityLabel={t("study.links")}
              >
                <Ionicons
                  name="link-sharp"
                  size={Math.round(theme.fontSize.xxl)}
                  color={theme.colors.iconSubtle}
                />
              </Pressable>
            )}
            {/* 046: 残り枚数バッジ。**全画面にも必ず出す**＝ここに出さないと
                「目標はオンなのに全画面では何も無い」状態になる（進捗行が無いため）。
                操作ボタンの並び（右側）ではなく左側に置く＝押せる物ではないため。 */}
            {goalBadgeEl}
            <View style={{ flex: 1 }} />
            {/* 049: 読み上げはここ（ヘッダー右）ではなく**左下の FAB**に置く（通常モードと同じ位置）。
                全画面ほど画面が広く上端は指が届きにくいうえ、モードで置き場所が変わると探すことになる。 */}
            <Pressable
              style={styles.fullscreenEditBtn}
              onPress={openCardEdit}
            >
              <Ionicons
                name="pencil-sharp"
                size={Math.round(theme.fontSize.xl)}
                color={theme.colors.iconSubtle}
              />
            </Pressable>
            <Pressable
              style={styles.fullscreenEditBtn}
              onPress={handleFinishSession}
            >
              <Ionicons
                name="play-skip-forward"
                size={Math.round(theme.fontSize.xl)}
                color={theme.colors.iconSubtle}
              />
            </Pressable>
          </View>

          {/* 進捗バー（ヘッダーとカードの境界線を兼ねる極細バー） */}
          <View
            style={[
              styles.fullscreenProgressBar,
              { backgroundColor: theme.cardTheme.border },
            ]}
          >
            <View
              style={{ flex: progressRatio, backgroundColor: theme.colors.primary }}
            />
            <View style={{ flex: 1 - progressRatio }} />
          </View>

          {/* コンテンツエリア */}
          <GestureDetector gesture={swipe.panGesture}>
            <Animated.View style={[{ flex: 1 }, swipe.cardAnimStyle]}>
              <InteractivePreviewContext.Provider value={interactivePreviewCtx}><FlipSuppressContext.Provider value={flipSuppressCtx}>
                <FlipCard
                  ref={flipCardRef}
                  isFlipped={isFlipped}
                  onFlip={handleFlip}
                  cardStyle={{
                    borderRadius: 0,
                    borderWidth: 0,
                    shadowOpacity: 0,
                    elevation: 0,
                  }}
                  innerStyle={{ padding: 0, justifyContent: "flex-start" }}
                  front={
                    <ScrollView
                      ref={frontScrollRef}
                      style={{ flex: 1 }}
                      // 表面は下部左右隅のフローティングボタンが常に出るので、最下部の文字が
                      // 隠れないよう（ボタン高さ＋余白＋safe area 分）下に多めにスクロールできるようにする。
                      contentContainerStyle={[styles.fullscreenContent, timerContentPad && styles.fullscreenContentTimerPad, { paddingBottom: insets.bottom + 88 }, kbHeight > 0 && { paddingBottom: kbHeight + 20 }]}
                      {...frontFabInset.scrollProps}
                      showsVerticalScrollIndicator={false}
                      keyboardShouldPersistTaps="handled"
                      bounces={false}
                      onScroll={(e) => {
                        frontScrollYRef.current = e.nativeEvent.contentOffset.y;
                      }}
                      scrollEventThrottle={16}
                    >
                      <View onLayout={frontFabInset.onContentLayout}>
                        <BlocksView
                          key={currentCard.id}
                          blocks={currentCard.frontContent}
                          editableCode
                          editedContents={editedCodeBlocks[currentCard.id]}
                          onCodeBlockChange={(i, text) =>
                            handleCodeBlockChange(currentCard.id, i, text)
                          }
                          onEditFocus={handleCodeEditFocus}
                          onEditBlur={handleCodeEditBlur}
                          onForceKeyboardFocus={handleForceKeyboardFocus}
                          onSelectCodeBlock={makeSelectHandler('frontOrBack')}
                          runTrigger={!isFlipped ? cbs.runTrigger : undefined}
                          outputTrigger={!isFlipped ? cbs.outputTrigger : undefined}
                          runKeepEditTrigger={!isFlipped ? cbs.runKeepEditTrigger : undefined}
                          editTrigger={!isFlipped ? cbs.editTrigger : undefined}
                          selectedCodeBlockIdx={
                            !isFlipped ? cbs.selectedCodeBlockIdx : null
                          }
                          scrollRef={frontScrollRef}
                          scrollYRef={frontScrollYRef}
                          deckSqlStages={currentDeckSqlStages} deckHtmlStages={currentDeckHtmlStages} deckHtmlImages={currentDeckHtmlImages}
                        />
                      </View>
                    </ScrollView>
                  }
                  back={
                    <ScrollView
                      ref={backScrollRef}
                      style={{ flex: 1 }}
                      contentContainerStyle={[styles.fullscreenContent, timerContentPad && styles.fullscreenContentTimerPad, kbHeight > 0 && { paddingBottom: kbHeight + 20 }]}
                      {...backFabInset.scrollProps}
                      showsVerticalScrollIndicator={false}
                      keyboardShouldPersistTaps="handled"
                      bounces={false}
                      onScroll={(e) => {
                        backScrollYRef.current = e.nativeEvent.contentOffset.y;
                      }}
                      scrollEventThrottle={16}
                    >
                      <View onLayout={backFabInset.onContentLayout}>
                        <BlocksView
                          key={currentCard.id}
                          blocks={currentCard.backContent}
                          editableCode
                          editedContents={
                            editedCodeBlocks[currentCard.id + "_back"]
                          }
                          onCodeBlockChange={(i, text) =>
                            handleCodeBlockChange(currentCard.id, i, text, "back")
                          }
                          onEditFocus={handleCodeEditFocus}
                          onEditBlur={handleCodeEditBlur}
                          onForceKeyboardFocus={handleForceKeyboardFocus}
                          onSelectCodeBlock={makeSelectHandler('frontOrBack', 'memoIfFlipped')}
                          runTrigger={
                            isFlipped && cbs.selectedCodeBlockSide === "back"
                              ? cbs.runTrigger
                              : undefined
                          }
                          outputTrigger={isFlipped && cbs.selectedCodeBlockSide === "back" ? cbs.outputTrigger : undefined}
                          runKeepEditTrigger={isFlipped && cbs.selectedCodeBlockSide === "back" ? cbs.runKeepEditTrigger : undefined}
                          editTrigger={
                            isFlipped && cbs.selectedCodeBlockSide === "back"
                              ? cbs.editTrigger
                              : undefined
                          }
                          selectedCodeBlockIdx={
                            isFlipped && cbs.selectedCodeBlockSide === "back"
                              ? cbs.selectedCodeBlockIdx
                              : null
                          }
                          exitAllEditTrigger={backExitAllEditTrigger}
                          scrollRef={backScrollRef}
                          scrollYRef={backScrollYRef}
                          deckSqlStages={currentDeckSqlStages} deckHtmlStages={currentDeckHtmlStages} deckHtmlImages={currentDeckHtmlImages}
                        />
                        {memoBlock}
                        {tagRow}
                      </View>
                    </ScrollView>
                  }
                />
              </FlipSuppressContext.Provider></InteractivePreviewContext.Provider>
            </Animated.View>
          </GestureDetector>

          {/* 休憩中: カード面＋下部操作列を覆うグレーアウト（タッチ吸収）。
              タイマー（zIndex 20）とヘッダー（zIndex 30）だけ上に残す（039） */}
          {onBreak && (
            <View
              pointerEvents="auto"
              style={[styles.breakOverlay, { backgroundColor: theme.dark ? "rgba(0,0,0,0.5)" : "rgba(255,255,255,0.6)" }]}
            />
          )}

          {/* 学習タイマー（全画面モードでも右上に表示） */}
          {timerMounted && (
            <StudyTimer
              phase={timer.phase}
              remainingMs={timer.remainingMs}
              totalMs={timer.totalMs}
              counting={timer.counting}
              epoch={timer.epoch}
              timeMode={studyTimerTime}
              blinking={timerBlinking}
              dimmed={timerDimmed}
              ringMode={studyTimerRing}
              breakMode={onBreak}
              cycleIndex={timer.cycleIndex}
              cycleCount={timer.cycleCount}
              forceVisible={showTimerMenu}
              onPress={handleTimerPress}
              onLongPress={handleTimerLongPress}
              style={styles.timerFloatingFullscreen}
            />
          )}

          {isFlipped && !browseMode && (
            <View style={styles.bottom} onLayout={(e) => setBottomBarHeight(e.nativeEvent.layout.height)}>
              {gradeRow}
            </View>
          )}

          {/* 表面のみ：下部左右隅にフローティングの前後送りボタン（通常モードと同形状・配色）。
              閲覧モードは評価が無いので裏面でも前後送りを出したままにする。 */}
          {!isFlipped && !browseMode && gradeRowMeasure}
          {(!isFlipped || browseMode) && !inBand && (
            <>
              <GlassFab
                style={[styles.navFab, styles.navFabFloating, { left: 20, bottom: fullscreenNavBottom }]}
                fallbackStyle={prevButtonColors}
                tint={prevTint}
                neutralColor={theme.cardTheme.background}
                glassStyle="clear"
                onPressIn={() => {
                  pressNavigatedRef.current = false;
                  if (curIdxRef.current > 0) startHold("prev");
                }}
                onPressOut={stopHold}
                onPress={() => { if (curIdxRef.current === 0 && !pressNavigatedRef.current) safeBack(); }}
                hitSlop={8}
              >
                <Ionicons
                  name="chevron-back"
                  size={24}
                  color={prevChevronColor}
                />
              </GlassFab>
              <GlassFab
                style={[styles.navFab, styles.navFabFloating, { right: 20, bottom: fullscreenNavBottom }]}
                fallbackStyle={nextButtonColors}
                neutralColor={theme.cardTheme.background}
                glassStyle="clear"
                onPressIn={() => startHold("next")}
                onPressOut={stopHold}
                hitSlop={8}
              >
                <Ionicons
                  name="chevron-forward"
                  size={24}
                  color={currentIndex >= result.totalCards - 1 ? theme.colors.primary : theme.colors.textTertiary}
                />
              </GlassFab>
            </>
          )}

          {/* 049: 読み上げ FAB。通常モードと同じ位置＝下段（下の余白＋表裏でそろえた行の高さ）の真上。
              ◀ ▶ も通常モードの下段の行と同じ高さに浮かせているので、表裏でも全画面の切り替えでも動かない */}
          {canSpeak && !inBand && renderSpeakFab(BOTTOM_BAR_PADDING_V + bottomRowMinHeight + SPEAK_FAB_GAP)}

          {renderGoalPill(GOAL_PILL_TOP_FULLSCREEN)}
        </View>

        <LinksSheet
          visible={showLinksModal}
          onClose={() => setShowLinksModal(false)}
          links={cardLinks}
        />
        <TagSheet
          visible={showTagSheet}
          onClose={() => setShowTagSheet(false)}
          tags={allTags}
          selectedIds={cardTags.map((tg) => tg.id)}
          onToggle={handleToggleCardTag}
          onCreateTag={handleCreateTag}
        />
        {/* 全画面モードでも ? / Q のモーダルを描画する（通常モードの末尾と同一）。
            これが無いと全画面で Q を押しても ConfirmModal が描画されず、
            showFinishModal=true でメインキーが gate オフになったまま操作不能になる。 */}
        <ShortcutsModal
          visible={showShortcutsModal}
          onClose={() => setShowShortcutsModal(false)}
          sections={shortcutSections}
        />
        <ConfirmModal
          visible={showFinishModal}
          title={t("study.finishConfirmTitle")}
          message={t("study.finishConfirmMessage", { count: result.totalCards - result.reviewed })}
          actions={[
            { label: t("common.ok"), onPress: () => { setShowFinishModal(false); finishSession(); } },
          ]}
          onClose={() => setShowFinishModal(false)}
        />
        {timerModals}
      </>
    );
  }

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      {studyBand}
      {(Platform as any).isPad ? (
        <View
          style={{
            height: headerHeights.total,
            backgroundColor: headerBackground,
          }}
        >
          <HeaderBottomLine />
          <View
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              height: headerHeights.content,
              flexDirection: "row",
              alignItems: "center",
              paddingHorizontal: 8,
            }}
          >
            <Pressable
              onPress={keyboardShortcutsEnabled ? () => setShowShortcutsModal(true) : undefined}
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                alignItems: "center",
                flexDirection: "row",
                justifyContent: "center",
                paddingHorizontal: 80,
                gap: 4,
              }}
            >
              {/* 閲覧モード（記録なし）の目印。iPhone ヘッダーと同じ扱い */}
              {browseMode && (
                <Ionicons
                  name="eye-outline"
                  size={20}
                  color={theme.colors.textSecondary}
                  accessibilityLabel={t("study.browseMode")}
                />
              )}
              {headerDeck?.iconName && (
                <Ionicons
                  name={headerDeck.iconName as any}
                  size={20}
                  color={resolveDeckIconColors(headerDeck.colorHex, theme).color}
                />
              )}
              <Text
                style={{ fontWeight: "600", fontSize: theme.fontSize.lg, color: theme.colors.text, maxWidth: screenWidth * 0.46, flexShrink: 1 }}
                numberOfLines={1}
                maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
              >
                {sessionTitle}
              </Text>
              {keyboardShortcutsEnabled && (
                <MaterialIcons name="keyboard" size={22} color={theme.colors.primary} />
              )}
            </Pressable>
            <HeaderBackButton onPress={() => safeBack()} />
            <View style={{ flex: 1 }} />
            <Pressable
              onPress={openCardEdit}
              style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' }}
              hitSlop={4}
            >
              <Ionicons name="pencil-sharp" size={26} color={theme.colors.primary} />
            </Pressable>
            {/* 閲覧モードは集計画面が無く「終了＝戻る」なので終了ボタンは出さない（iPhone と同じ） */}
            {!browseMode && (
              <Pressable
                onPress={handleFinishSession}
                style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' }}
                hitSlop={4}
              >
                <Ionicons name="play-skip-forward" size={26} color={theme.colors.primary} />
              </Pressable>
            )}
          </View>
        </View>
      ) : iPhoneHeader}
      <View
        style={[styles.container, { backgroundColor: theme.baseBackground }]}
      >
        {/* プログレスバー */}
        <View
          style={[
            styles.progressBar,
            { backgroundColor: theme.colors.progressBg },
          ]}
        >
          <View
            style={{ flex: progressRatio, backgroundColor: theme.colors.primary }}
          />
          <View style={{ flex: 1 - progressRatio }} />
        </View>
        <View style={[styles.progressRow, sessionLabel && { paddingLeft: Math.max(20, floatRowWidth + 12) }]}>
          {/* セッションの種類（タグ・検索結果・重点復習）。⚠️ 左端は浮きボタンの帯なので右の並びの先頭に置き、
              長い名前は「…」で縮める（数字は削らない） */}
          {sessionLabel && (
            <View style={styles.sessionLabel}>
              <Ionicons name={sessionLabel.icon} size={theme.fontSize.sm} color={sessionLabel.color ?? theme.colors.textTertiary} />
              <Text
                style={{ color: theme.colors.textTertiary, fontSize: theme.fontSize.sm, flexShrink: 1 }}
                numberOfLines={1}
                maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}
              >
                {sessionLabel.text}
              </Text>
            </View>
          )}
          <View
            style={[
              styles.reviewedBadge,
              { backgroundColor: theme.colors.primary },
            ]}
          >
            <Text
              style={[
                styles.reviewedBadgeText,
                { fontSize: theme.fontSize.sm },
              ]}
              maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
            >
              {result.reviewed}
            </Text>
          </View>
          <Text
            style={[
              styles.progressText,
              { color: theme.colors.textTertiary, fontSize: theme.fontSize.sm },
            ]}
            maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}
          >
            {t("study.progress", {
              current: currentIndex + 1,
              total: result.totalCards,
            })}
          </Text>
        </View>

        {/* カード */}
        <GestureDetector gesture={swipe.panGesture}>
          <Animated.View style={[styles.cardArea, swipe.cardAnimStyle]}>
            <InteractivePreviewContext.Provider value={interactivePreviewCtx}><FlipSuppressContext.Provider value={flipSuppressCtx}>
              <FlipCard
                ref={flipCardRef}
                isFlipped={isFlipped}
                onFlip={handleFlip}
                front={
                  <ScrollView
                    ref={frontScrollRef}
                    style={{ flex: 1 }}
                    {...frontFabInset.scrollProps}
                    contentContainerStyle={[styles.faceContent, timerContentPad && styles.faceContentTimerPad, kbHeight > 0 && { paddingBottom: kbHeight + 20 }]}
                    showsVerticalScrollIndicator={false}
                    keyboardShouldPersistTaps="handled"
                    bounces={false}
                    onScroll={(e) => {
                      frontScrollYRef.current = e.nativeEvent.contentOffset.y;
                    }}
                    scrollEventThrottle={16}
                  >
                    <View onLayout={frontFabInset.onContentLayout}>
                      <BlocksView
                        key={currentCard.id}
                        blocks={currentCard.frontContent}
                        editableCode
                        editedContents={editedCodeBlocks[currentCard.id]}
                        onCodeBlockChange={(i, text) =>
                          handleCodeBlockChange(currentCard.id, i, text)
                        }
                        onEditFocus={handleCodeEditFocus}
                        onEditBlur={handleCodeEditBlur}
                        onForceKeyboardFocus={handleForceKeyboardFocus}
                        onSelectCodeBlock={makeSelectHandler(null)}
                        runTrigger={!isFlipped ? cbs.runTrigger : undefined}
                        outputTrigger={!isFlipped ? cbs.outputTrigger : undefined}
                        runKeepEditTrigger={!isFlipped ? cbs.runKeepEditTrigger : undefined}
                        editTrigger={!isFlipped ? cbs.editTrigger : undefined}
                        selectedCodeBlockIdx={
                          !isFlipped ? cbs.selectedCodeBlockIdx : null
                        }
                        scrollRef={frontScrollRef}
                        scrollYRef={frontScrollYRef}
                        deckSqlStages={currentDeckSqlStages} deckHtmlStages={currentDeckHtmlStages} deckHtmlImages={currentDeckHtmlImages}
                      />
                    </View>
                  </ScrollView>
                }
                back={
                  <ScrollView
                    ref={backScrollRef}
                    style={{ flex: 1 }}
                    {...backFabInset.scrollProps}
                    contentContainerStyle={[styles.faceContent, timerContentPad && styles.faceContentTimerPad, kbHeight > 0 && { paddingBottom: kbHeight + 20 }]}
                    showsVerticalScrollIndicator={false}
                    keyboardShouldPersistTaps="handled"
                    bounces={false}
                    onScroll={(e) => {
                      backScrollYRef.current = e.nativeEvent.contentOffset.y;
                    }}
                    scrollEventThrottle={16}
                  >
                    <View onLayout={backFabInset.onContentLayout}>
                      <BlocksView
                        key={currentCard.id}
                        blocks={currentCard.backContent}
                        editableCode
                        editedContents={
                          editedCodeBlocks[currentCard.id + "_back"]
                        }
                        onCodeBlockChange={(i, text) =>
                          handleCodeBlockChange(currentCard.id, i, text, "back")
                        }
                        onEditFocus={handleCodeEditFocus}
                        onEditBlur={handleCodeEditBlur}
                        onForceKeyboardFocus={handleForceKeyboardFocus}
                        onSelectCodeBlock={makeSelectHandler('back', 'memo')}
                        runTrigger={
                          isFlipped && cbs.selectedCodeBlockSide === "back"
                            ? cbs.runTrigger
                            : undefined
                        }
                        outputTrigger={isFlipped && cbs.selectedCodeBlockSide === "back" ? cbs.outputTrigger : undefined}
                        runKeepEditTrigger={isFlipped && cbs.selectedCodeBlockSide === "back" ? cbs.runKeepEditTrigger : undefined}
                        editTrigger={
                          isFlipped && cbs.selectedCodeBlockSide === "back"
                            ? cbs.editTrigger
                            : undefined
                        }
                        selectedCodeBlockIdx={
                          isFlipped && cbs.selectedCodeBlockSide === "back"
                            ? cbs.selectedCodeBlockIdx
                            : null
                        }
                        exitAllEditTrigger={backExitAllEditTrigger}
                        scrollRef={backScrollRef}
                        scrollYRef={backScrollYRef}
                        deckSqlStages={currentDeckSqlStages} deckHtmlStages={currentDeckHtmlStages} deckHtmlImages={currentDeckHtmlImages}
                      />
                      {memoBlock}
                      {tagRow}
                    </View>
                  </ScrollView>
                }
              />
            </FlipSuppressContext.Provider></InteractivePreviewContext.Provider>
          </Animated.View>
        </GestureDetector>

        {/* 全画面ボタン＋リンクボタン＋目標バッジ（カードエリア左上） */}
        <View style={styles.fullscreenBtnRow} onLayout={(e) => setFloatRowWidth(e.nativeEvent.layout.x + e.nativeEvent.layout.width)}>
          <Pressable
            style={styles.fullscreenBtn}
            onPress={() => {
              setCodeEditing(false);
              setIsFullscreen(true);
              cbs.setEditTrigger(0);
              cbs.setRunTrigger(0);
              cbs.setRunKeepEditTrigger(0);
            }}
          >
            <Ionicons
              name="expand-outline"
              size={Math.round(theme.fontSize.xxl)}
              color={theme.colors.iconSubtle}
            />
          </Pressable>
          {cardLinks.length > 0 && (
            <Pressable
              style={styles.fullscreenBtn}
              onPress={() => setShowLinksModal(true)}
              accessibilityLabel={t("study.links")}
            >
              <Ionicons
                name="link-sharp"
                size={Math.round(theme.fontSize.xxl)}
                color={theme.colors.iconSubtle}
              />
            </Pressable>
          )}
          {/* 046: 今日の目標の残り枚数。**進捗行には置けない**＝この行は
              `position:absolute` でカードエリア左上に浮いており、進捗行の左端と同じ帯にいる
              （進捗行が `flex-end` なのは、まさにこの浮きボタンのために左を空けているから）。
              全画面モードもヘッダー左＝全画面ボタン/リンクの隣なので、両モードで並びが揃う。 */}
          {goalBadgeEl}
        </View>

        {/* 休憩中: カード面＋下部操作列を覆うグレーアウト（タッチ吸収）。タイマーだけ上に残す（039）。
            ヘッダーはこの View の外（上）にあるため覆われない＝戻る/鉛筆/完了は活性のまま */}
        {onBreak && (
          <View
            pointerEvents="auto"
            style={[styles.breakOverlay, { backgroundColor: theme.dark ? "rgba(0,0,0,0.5)" : "rgba(255,255,255,0.6)" }]}
          />
        )}

        {/* 学習タイマー（カード内上部の余白に収まるフローティング。欠けた部分は透明＝カード背景） */}
        {timerMounted && (
          <StudyTimer
            phase={timer.phase}
            remainingMs={timer.remainingMs}
            totalMs={timer.totalMs}
            counting={timer.counting}
            epoch={timer.epoch}
            timeMode={studyTimerTime}
            blinking={timerBlinking}
            dimmed={timerDimmed}
            ringMode={studyTimerRing}
            breakMode={onBreak}
            cycleIndex={timer.cycleIndex}
            cycleCount={timer.cycleCount}
            forceVisible={showTimerMenu}
            onPress={handleTimerPress}
            onLongPress={handleTimerLongPress}
            style={styles.timerFloating}
          />
        )}

        {/* 049: 読み上げ FAB。下段の真上・左端に浮かせる（表面は ◀ の真上に縦に並ぶ） */}
        {canSpeak && !inBand && bottomBarHeight > 0 && renderSpeakFab(bottomBarHeight + SPEAK_FAB_GAP)}

        {/* ヒント or 自己評価ボタン（閲覧モードは評価が無いので常にヒント＋前後送り） */}
        <View style={styles.bottom} onLayout={(e) => setBottomBarHeight(e.nativeEvent.layout.height)}>
          {!isFlipped && !browseMode && gradeRowMeasure}
          {!isFlipped || browseMode ? (
            <View
              style={[styles.frontNavRow, { minHeight: bottomRowMinHeight }]}
              onLayout={(e) => bumpBottomRow(e.nativeEvent.layout.height)}
            >
              {/* 左: 前カードへ。先頭カードではセッションを抜けて戻る（配色を変えて区別）。帯があるときは帯へ（061 Phase 4） */}
              {!inBand && (
              <GlassFab
                style={styles.navFab}
                fallbackStyle={prevButtonColors}
                tint={prevTint}
                neutralColor={theme.cardTheme.background}
                glassStyle="clear"
                onPressIn={() => {
                  pressNavigatedRef.current = false;
                  if (curIdxRef.current > 0) startHold("prev");
                }}
                onPressOut={stopHold}
                onPress={() => { if (curIdxRef.current === 0 && !pressNavigatedRef.current) safeBack(); }}
                hitSlop={8}
              >
                <Ionicons
                  name="chevron-back"
                  size={24}
                  color={prevChevronColor}
                />
              </GlassFab>
              )}

              <Pressable
                style={[
                  styles.flipHint,
                  { flex: 1, backgroundColor: theme.cardTheme.background },
                  // ◀ ▶ が抜けても行の高さいっぱいに広げる（行の高さは minHeight＝表裏・開閉・回転で変えない）
                  inBand && { alignSelf: "stretch" },
                ]}
                onPress={() => setIsFlipped((v) => !v)}
              >
                <Ionicons
                  name="sync-outline"
                  size={18}
                  color={theme.colors.textTertiary}
                />
                <Text
                  style={{ color: theme.colors.textTertiary, fontSize: theme.fontSize.md }}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
                >
                  {t("study.tapToFlip")}
                </Text>
              </Pressable>

              {/* 右: 次カードへ。最後のカードでは完了画面へ（配色を変えて区別） */}
              {!inBand && (
              <GlassFab
                style={styles.navFab}
                fallbackStyle={nextButtonColors}
                neutralColor={theme.cardTheme.background}
                glassStyle="clear"
                onPressIn={() => startHold("next")}
                onPressOut={stopHold}
                hitSlop={8}
              >
                <Ionicons
                  name="chevron-forward"
                  size={24}
                  color={currentIndex >= result.totalCards - 1 ? theme.colors.primary : theme.colors.textTertiary}
                />
              </GlassFab>
              )}
            </View>
          ) : (
            gradeRow
          )}
        </View>

        {renderGoalPill(GOAL_PILL_TOP)}
      </View>

      <LinksSheet
        visible={showLinksModal}
        onClose={() => setShowLinksModal(false)}
        links={cardLinks}
      />

      <TagSheet
        visible={showTagSheet}
        onClose={() => setShowTagSheet(false)}
        tags={allTags}
        selectedIds={cardTags.map((tg) => tg.id)}
        onToggle={handleToggleCardTag}
        onCreateTag={handleCreateTag}
      />

      <ShortcutsModal
        visible={showShortcutsModal}
        onClose={() => setShowShortcutsModal(false)}
        sections={shortcutSections}
      />
      <ConfirmModal
        visible={showFinishModal}
        title={t("study.finishConfirmTitle")}
        message={t("study.finishConfirmMessage", { count: result.totalCards - result.reviewed })}
        actions={[
          { label: t("common.ok"), onPress: () => { setShowFinishModal(false); finishSession(); } },
        ]}
        onClose={() => setShowFinishModal(false)}
      />
      {timerModals}
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  progressBar: {
    height: 4,
    flexDirection: "row",
  },
  progressRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 16,
    paddingHorizontal: 20,
    paddingTop: 6,
  },
  sessionLabel: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 1,
  },
  reviewedBadge: {
    borderRadius: 12,
    minWidth: 28,
    paddingHorizontal: 10,
    paddingVertical: 3,
    alignItems: "center",
  },
  reviewedBadgeText: {
    fontWeight: "700",
    color: "#FFF",
  },
  progressText: {
    textAlign: "right",
  },
  // 046: 今日の目標の残り枚数バッジ（旗＋数字。達成すると数字が消えて旗だけになる）。
  // 枠も下地も置かない＝進捗行でも全画面ヘッダーでも周りに馴染ませる（押せる物ではないため）。
  goalBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    marginLeft: 2,
  },
  // 046: 達成ピル（「通知のみ」）。上端中央に浮かせる。
  // ⚠️ zIndex はタイマー（20）・休憩オーバーレイ（15）より上にする＝数秒で消える通知なので
  // 隠れると存在ごと失われる（pointerEvents="none" なので操作は一切奪わない）。
  goalPillOverlay: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
    zIndex: 25,
  },
  goalPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    ...SHADOW.card,
  },
  cardArea: { flex: 1, paddingHorizontal: 20, paddingVertical: 12 },
  faceContent: { flexGrow: 1, justifyContent: "center", paddingVertical: 8 },
  // タイマー常時表示中はカード内上部の余白を広げ、タイマー（56pt）が内容と重ならず収まるようにする。
  // 通常モードは FlipCard の cardInner padding(24) が加算されるため、その分を差し引いて
  // 「タイマー下端と1行目の間 ≈ 6pt」になる値にする（全画面モードは ≈ 12pt）。
  faceContentTimerPad: { paddingTop: 58 },
  fullscreenContentTimerPad: { paddingTop: 76 },
  faceLabel: {
    fontWeight: "700",
    marginBottom: 12,
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  memoSection: { marginTop: 20, gap: 8 },
  memoToggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 4,
  },
  memoContent: {
    borderRadius: 8,
    padding: 12,
    borderLeftWidth: 3,
  },
  tagRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 12,
    paddingVertical: 4,
  },
  tagChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  tagDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  bottom: {
    paddingHorizontal: 20,
    paddingBottom: BOTTOM_BAR_PADDING_BOTTOM,
    paddingTop: 8,
  },
  flipHint: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 16,
    borderRadius: 12,
  },
  // 表面のみ表示する前後送りボタンの行（ヒントを左右の丸ボタンで挟む）
  frontNavRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  // 049: 読み上げ FAB。下段の ◀ と同形状・同配色で縦に並べ、「本文」ではなく
  // 「操作レイヤー」の一部だと分かるようにする。bottom は下段の実測値から動的に決める。
  speakFab: {
    position: "absolute",
    left: 20,
    width: SPEAK_FAB_SIZE,
    height: SPEAK_FAB_SIZE,
    borderRadius: SPEAK_FAB_SIZE / 2,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    // ⚠️ zIndex は**休憩オーバーレイ（15）より下**にする。読み上げはカード操作なので、
    // 休憩中（039）はグレーアウトに覆われて押せないのが正しい（S キーも handleKeyPress で
    // 弾かれる）。タイマー（20）だけが休憩中も操作できる＝オーバーレイより上にある。
    zIndex: 10,
  },
  // カード一覧などの丸 FAB と同形状（56 丸）。配色だけ控えめにする
  navFab: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 2,
  },
  // 061 Phase 4：Duo の帯に置くボタン（帯のほかの画面と同じ 48pt の丸）
  bandBtn: {
    width: BAND_BUTTON_SIZE,
    height: BAND_BUTTON_SIZE,
    borderRadius: BAND_BUTTON_SIZE / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  // ◀ ▶・読み上げは本文の丸と同じ控えめな配色（細い枠＋カードの色）
  bandBtnOutline: { borderWidth: StyleSheet.hairlineWidth },
  bandBtnDisabled: { opacity: 0.4 },
  // 全画面モードの表面で下部左右隅に重ねるフローティング配置
  navFabFloating: {
    position: "absolute",
  },
  // 学習タイマー（通常モード）: カード内上部の余白（faceContentTimerPad で確保）の右側に収める。
  // top はプログレスバー(4)+進捗行(≈30)+cardArea padding(12)+カード内マージン(20) ≈ 66
  // （カード上端に近すぎたためマージンを 8→20 に拡大。faceContentTimerPad も +12 して間隔維持）
  // zIndex は休憩オーバーレイ（15）より上（長押しメニュー＝スキップ/終了への導線を残す・039）
  timerFloating: {
    position: "absolute",
    top: 66,
    right: 40,
    zIndex: 20,
  },
  // 学習タイマー（全画面モード）: ヘッダー行（paddingTop 48 + アイコン行 ≈ 94）＋進捗バー(2)の
  // 下に 8pt 空けて配置（バーに接しないように）
  timerFloatingFullscreen: {
    position: "absolute",
    top: 104,
    right: 16,
    zIndex: 20,
  },
  // 休憩中のグレーアウト（039）: 画面全体を覆いタッチを吸収する。zIndex はタイマー（20）と
  // 全画面ヘッダー（30）より下、その他の操作要素（全画面ボタン行=10・下部操作列）より上。
  // 背景色はテーマ依存でインライン指定。
  breakOverlay: {
    ...StyleSheet.absoluteFill,
    zIndex: 15,
  },
  gradeRow: { flexDirection: "row", gap: 8 },
  // 高さを測るためだけの見えない評価の行（下段と同じ幅＝左右 20）
  gradeRowMeasure: { position: "absolute", left: 20, right: 20, bottom: 0, opacity: 0 },
  gradeBtn: {
    flex: 1,
    paddingVertical: (Platform as any).isPad ? 14 : 10,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: "center",
    // 行の高さ（表面の ◀ ▶ とそろえた minHeight）まで伸びるので、文字と点は上下中央に
    justifyContent: "center",
  },
  gradeBtnDisabled: { opacity: 0.4 },
  gradeBtnText: { fontWeight: "700" },
  prevGradeDot: { width: 5, height: 5, borderRadius: 3, marginTop: 0 },
  completeScreen: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
    paddingVertical: 16,
  },
  completeTitle: { fontWeight: "700" },
  summarySection: {
    width: "100%",
    paddingTop: 20,
    paddingBottom: 16,
  },
  sectionSeparator: {
    height: StyleSheet.hairlineWidth,
  },
  donutContainer: {
    alignItems: "center",
    paddingTop: 12,
    paddingBottom: 4,
  },
  summaryGradeRow: {
    flexDirection: "row",
    justifyContent: "center",
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 16,
    gap: 16,
  },
  gradeItem: {
    flex: 1,
    maxWidth: 80,
    alignItems: "center",
    gap: 2,
  },
  gradeItemCount: { fontWeight: "700" },
  statRow: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 32,
    paddingTop: 16,
    paddingBottom: 4,
  },
  statItem: {
    alignItems: "center",
    gap: 4,
    width: 100,
  },
  statValue: { fontWeight: "700" },
  backBtn: {
    marginTop: 8,
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 40,
  },
  backBtnText: { fontWeight: "700" },
  fullscreenBtnRow: {
    position: "absolute",
    top: 8,
    left: 4,
    flexDirection: "row",
    alignItems: "center",
    zIndex: 10,
  },
  fullscreenBtn: {
    padding: 6,
    borderRadius: 8,
  },
  fullscreenHeader: {
    flexDirection: "row",
    alignItems: "center",
    paddingTop: 48,
    paddingHorizontal: 12,
    paddingBottom: 4,
  },
  fullscreenProgressBar: {
    height: 2,
    flexDirection: "row",
  },
  fullscreenContent: {
    flexGrow: 1,
    justifyContent: "center",
    paddingHorizontal: 24,
    paddingTop: 16,
    paddingBottom: 40,
  },
  fullscreenExitBtn: {
    padding: 8,
    borderRadius: 10,
  },
  fullscreenEditBtn: {
    padding: 8,
    borderRadius: 10,
  },
});
