import { Ionicons } from '@expo/vector-icons';
import { useSafeScrollsToTop } from '@/lib/useSafeScrollsToTop';
import { useFocusEffect, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { constants as KeyCommand } from 'react-native-key-command';

import { CountBadge } from '@/components/CountBadge';
import { EmptyState } from '@/components/EmptyState';
import { InfoModal } from '@/components/InfoModal';
import { InfoContent } from '@/components/InfoContent';
import { localizeSections, ShortcutsModal } from '@/components/study/ShortcutsModal';
import { useShortcutsHeader } from '@/hooks/useShortcutsHeader';
import { useKeyCommands } from '@/lib/useKeyCommands';
import { resolveDeckIconColors } from '@/lib/deckIconColors';
import { useTheme, FILTER_COLORS, MAX_FONT_MULTIPLIER, SHADOW, themedFrameBorder } from '@/lib/theme';
import { useResponsiveSize } from '@/lib/useResponsiveSize';
import { useBlockMetrics } from '@/lib/blockMetrics';
import { resolveTagColor } from '@/lib/tagColors';
import {
  getDueCountPerDeck,
  getDueCountPerTag,
  getTodayReviewedCount,
  getTodayReviewedCountPerDeck,
  getTodayReviewedCountPerTag,
  getTotalCardCountPerTag,
} from '@/lib/database/reviews';
import {
  getUnlearnedCountPerDeck,
  getUnlearnedCountPerTag,
} from '@/lib/database/cards';
import { useDeckStore } from '@/store/decks';
import { useTagStore } from '@/store/tags';
import { useSyncStore } from '@/store/sync';
import { useSettingsStore, SESSION_FILTER_MAP, preferenceToFilter } from '@/store/settings';
import { getAllDecks } from '@/lib/database/decks';
import { sortDecks } from '@/lib/sortDecks';
import { getAllTags } from '@/lib/database/tags';
import type { Deck, Tag } from '@/types';

type Tab = 'decks' | 'tags';
type Filter = 'all' | 'learned' | 'review' | 'new';

function sumValues(map: Record<string, number>): number {
  return Object.values(map).reduce((s, v) => s + v, 0);
}

const STUDY_TAB_SHORTCUT_SECTIONS = [
  { titleKey: 'shortcut.catDisplay', items: [
    { key: '1–4', descKey: 'shortcut.switchFilter' },
    { key: 'D / T', descKey: 'shortcut.switchDeckTab' },
    { key: 'F',     descKey: 'shortcut.toggleHideEmpty' },
    { key: 'S',     descKey: 'shortcut.toggleShuffle' },
  ] },
  { titleKey: 'shortcut.catFocus', items: [
    { key: 'J / K', descKey: 'shortcut.focusNextPrev' },
    { key: 'Space', descKey: 'shortcut.startStudyFocused' },
  ] },
  { titleKey: 'shortcut.catNavigate', items: [
    { key: '⌘F', descKey: 'shortcut.searchCmd' },
    { key: 'Tab / ⇧Tab', descKey: 'shortcut.tabNextPrev' },
  ] },
  { titleKey: 'shortcut.catOther', items: [
    { key: 'ESC',  descKey: 'shortcut.esc' },
    { key: '?',    descKey: 'shortcut.showShortcuts' },
  ] },
];

export default function StudyScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const { t } = useTranslation();
  const theme = useTheme();
  const rs = useResponsiveSize();
  const bm = useBlockMetrics();
  // デッキアイコンを文字サイズ設定（fontScale）に連動させる（ホームと同じ算出）
  const iconBoxSize = Math.round(32 * theme.fontScale);
  const iconGlyphSize = Math.round(18 * theme.fontScale);
  const { decks, setDecks } = useDeckStore();
  const { tags, setTags } = useTagStore();
  const { initialFilterPreference, shuffleEnabled, setShuffleEnabled, keyboardShortcutsEnabled, deckSortOrder, tagSortOrder, studyHideEmpty: hideEmpty, setStudyHideEmpty, studyGoalEnabled, studyGoalCount } = useSettingsStore();
  // 046: 今日学習した実カード枚数（目標の進捗表示に使う）
  const [todayReviewedTotal, setTodayReviewedTotal] = useState(0);

  const [infoModal, setInfoModal] = useState<{ title?: string; message: React.ReactNode } | null>(null);
  // 閉じる（null）瞬間にフェード中の中身が空にならないよう、直前の内容を保持する。
  const lastInfoModalRef = useRef<{ title?: string; message: React.ReactNode } | null>(null);
  if (infoModal) lastInfoModalRef.current = infoModal;
  const [dueCounts, setDueCounts] = useState<Record<string, number>>({});
  const [tagDueCounts, setTagDueCounts] = useState<Record<string, number>>({});
  const [todayReviewedPerDeck, setTodayReviewedPerDeck] = useState<Record<string, number>>({});
  const [todayReviewedPerTag, setTodayReviewedPerTag] = useState<Record<string, number>>({});
  const [unlearnedPerDeck, setUnlearnedPerDeck] = useState<Record<string, number>>({});
  const [unlearnedPerTag, setUnlearnedPerTag] = useState<Record<string, number>>({});
  const [totalPerTag, setTotalPerTag] = useState<Record<string, number>>({});

  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<Tab>('decks');
  // ステータスバータップで先頭へ（iOS標準 scrollsToTop）。有効な候補が複数あると iOS が
  // 機能を無効化するため、画面フォーカス中かつ表示中のタブ（デッキ/タグ）のリストだけ有効にする。
  // さらに iPadOS 26 はポップ遷移終了時に scrollsToTop を誤発火させる（下へスクロールした状態で
  // push 画面から戻ると一瞬ちらつく）ため、フォーカス直後 800ms も無効のままにする
  // （詳細は lib/useSafeScrollsToTop.ts）。
  const scrollsToTopArmed = useSafeScrollsToTop();
  const [activeFilter, setActiveFilter] = useState<Filter>('review');
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  const [focusedItemIndex, setFocusedItemIndex] = useState<number | null>(null);
  const focusedDeckIdRef = useRef<string | null>(null);
  const focusedTagIdRef = useRef<string | null>(null);
  const fromSessionRef = useRef(false);
  // ⚠️ 一覧（sortedDecks〜visibleTags）は、参照する effect・関数（下の「タブ復帰でフォーカスを戻す」effect・
  //    moveStudyFocus など）より前で宣言する＝後ろで宣言すると React Compiler がこのメモ化を保てない（062 Phase 2）
  // アーカイブ済みデッキは学習対象から除外する
  const sortedDecks = useMemo(() => sortDecks(decks.filter((d) => !d.archived), deckSortOrder), [decks, deckSortOrder]);

  const sortedTags = useMemo(() => {
    if (tagSortOrder === 'name') return [...tags].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    if (tagSortOrder === 'cardCount') return [...tags].sort((a, b) => b.cardCount - a.cardCount);
    return tags;
  }, [tags, tagSortOrder]);

  const visibleDecks = useMemo(() => {
    if (!hideEmpty) return sortedDecks;
    return sortedDecks.filter(deck => {
      const counts: Record<Filter, number> = {
        all: deck.cardCount,
        learned: todayReviewedPerDeck[deck.id] ?? 0,
        review: dueCounts[deck.id] ?? 0,
        new: unlearnedPerDeck[deck.id] ?? 0,
      };
      return counts[activeFilter] > 0;
    });
  }, [sortedDecks, hideEmpty, activeFilter, todayReviewedPerDeck, dueCounts, unlearnedPerDeck]);

  const visibleTags = useMemo(() => {
    if (!hideEmpty) return sortedTags;
    return sortedTags.filter(tag => {
      const counts: Record<Filter, number> = {
        all: totalPerTag[tag.id] ?? 0,
        learned: todayReviewedPerTag[tag.id] ?? 0,
        review: tagDueCounts[tag.id] ?? 0,
        new: unlearnedPerTag[tag.id] ?? 0,
      };
      return counts[activeFilter] > 0;
    });
  }, [sortedTags, hideEmpty, activeFilter, totalPerTag, todayReviewedPerTag, tagDueCounts, unlearnedPerTag]);

  // タップ起因のフォーカス変化では scrollToIndex 副作用をスキップするためのフラグ
  const skipScrollOnNextFocusRef = useRef(false);
  const initialLoadDoneRef = useRef(false);
  const prevActiveTabRef = useRef<Tab>('decks');

  // フォーカスを完全に解除する。index だけでなく id ref も必ず消すこと。
  // （id ref を残すと、タブ復帰時などに visibleDecks 再生成で「フォーカス維持」エフェクトが
  //  再フォーカスしてしまうため。先頭デッキでこの不具合が起きていた）
  const clearFocus = useCallback(() => {
    setFocusedItemIndex(null);
    focusedDeckIdRef.current = null;
    focusedTagIdRef.current = null;
  }, []);
  const deckFilterOffsets = useRef<Record<Filter, number>>({ all: 0, learned: 0, review: 0, new: 0 });
  const tagFilterOffsets = useRef<Record<Filter, number>>({ all: 0, learned: 0, review: 0, new: 0 });
  const deckListRef = useRef<FlatList<any>>(null);
  const tagListRef = useRef<FlatList<any>>(null);

  // 検索から戻ったときに初期フィルターを当て直さない（学習セッションから戻るときと同じ印）
  const openSearch = () => { fromSessionRef.current = true; router.push('/search'); };
  useShortcutsHeader(keyboardShortcutsEnabled, () => setShowShortcutsModal(true), () =>
    (activeTab === 'decks' ? deckListRef : tagListRef).current?.scrollToOffset({ offset: 0, animated: true }), openSearch);

  useEffect(() => {
    if (activeTab === 'decks') {
      const id = focusedDeckIdRef.current;
      const idx = id ? visibleDecks.findIndex(d => d.id === id) : -1;
      setFocusedItemIndex(idx === -1 ? null : idx);
    } else {
      const id = focusedTagIdRef.current;
      const idx = id ? visibleTags.findIndex(t => t.id === id) : -1;
      setFocusedItemIndex(idx === -1 ? null : idx);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  useEffect(() => {
    if (focusedItemIndex === null) return;
    if (prevActiveTabRef.current !== activeTab) {
      prevActiveTabRef.current = activeTab;
      return;
    }
    // タップで遷移する直前は中央へのスクロールが目障りなのでスキップ
    if (skipScrollOnNextFocusRef.current) {
      skipScrollOnNextFocusRef.current = false;
      return;
    }
    const ref = activeTab === 'decks' ? deckListRef : tagListRef;
    const idx = focusedItemIndex;
    // FlatList がネイティブ側でデータを更新し終えてからスクロールするため1ティック遅延
    const timer = setTimeout(() => {
      ref.current?.scrollToIndex({ index: idx, animated: true, viewPosition: 0.5 });
    }, 0);
    return () => clearTimeout(timer);
  }, [focusedItemIndex, activeTab]);

  useEffect(() => {
    const offsets = activeTab === 'decks' ? deckFilterOffsets : tagFilterOffsets;
    const ref = activeTab === 'decks' ? deckListRef : tagListRef;
    ref.current?.scrollToOffset({ offset: offsets.current[activeFilter] ?? 0, animated: false });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeFilter]);

  // ⚠️ async/await で書かない＝effect から呼ぶと、setState が await の後にあっても React Compiler の lint
  //    （set-state-in-effect）が「effect の中で同期的に setState」と誤検知する。.then の形なら警告にならない（062 Phase 4）
  const loadData = useCallback(() => {
    return Promise.all([
      getAllDecks(db),
      getDueCountPerDeck(db),
      getAllTags(db),
      getDueCountPerTag(db),
      getTodayReviewedCountPerDeck(db),
      getTodayReviewedCountPerTag(db),
      getUnlearnedCountPerDeck(db),
      getUnlearnedCountPerTag(db),
      getTotalCardCountPerTag(db),
      // 046: 今日の目標の進捗。デッキ/タグ別の集計とは別に全体の枚数が要る
      // （同じカードを何度評価しても1枚＝達成アラート・リマインダーと同じ数え方）。
      getTodayReviewedCount(db),
    ]).then(([
      loadedDecks, deckCounts, loadedTags, tagCounts,
      todayDeck, todayTag,
      unlearnedDeck, unlearnedTag, totalTag,
      todayTotal,
    ]) => {
      setDecks(loadedDecks);
      setDueCounts(deckCounts);
      setTags(loadedTags);
      setTagDueCounts(tagCounts);
      setTodayReviewedPerDeck(todayDeck);
      setTodayReviewedPerTag(todayTag);
      setUnlearnedPerDeck(unlearnedDeck);
      setUnlearnedPerTag(unlearnedTag);
      setTotalPerTag(totalTag);
      setTodayReviewedTotal(todayTotal);
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db]);

  useFocusEffect(
    useCallback(() => {
      if (!fromSessionRef.current) {
        const initial = preferenceToFilter(initialFilterPreference);
        if (initial !== null) setActiveFilter(initial);
      }
      const isFromSession = fromSessionRef.current;
      fromSessionRef.current = false;
      (async () => {
        if (!initialLoadDoneRef.current && !isFromSession) setLoading(true);
        await loadData();
        initialLoadDoneRef.current = true;
        setLoading(false);
      })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [db, initialFilterPreference, loadData])
  );

  // 同期（ダウンロード）でローカルデータが入れ替わったら、フォーカス中でも集計を再読込する。
  // 初回マウント時（dataRevision=0）は上の useFocusEffect の読込に任せてスキップする。
  const dataRevision = useSyncStore((s) => s.dataRevision);
  useEffect(() => {
    if (dataRevision === 0) return;
    loadData();
  }, [dataRevision, loadData]);

  function makeDisplayInfo(n: number) {
    return { count: n, subText: t('study.noTarget'), subTextActive: n > 0, tappable: n > 0 };
  }

  function getDeckDisplayInfo(deck: Deck) {
    const counts: Record<Filter, number> = {
      all: deck.cardCount,
      learned: todayReviewedPerDeck[deck.id] ?? 0,
      review: dueCounts[deck.id] ?? 0,
      new: unlearnedPerDeck[deck.id] ?? 0,
    };
    return makeDisplayInfo(counts[activeFilter]);
  }

  function getTagDisplayInfo(tag: Tag) {
    const counts: Record<Filter, number> = {
      all: totalPerTag[tag.id] ?? 0,
      learned: todayReviewedPerTag[tag.id] ?? 0,
      review: tagDueCounts[tag.id] ?? 0,
      new: unlearnedPerTag[tag.id] ?? 0,
    };
    return makeDisplayInfo(counts[activeFilter]);
  }

  // J/K のヌルサイクル（先頭→…→末尾→null→…）。activeTab に応じて対象リストを切替。
  function moveStudyFocus(dir: 'next' | 'prev') {
    const items = activeTab === 'decks' ? visibleDecks : visibleTags;
    setFocusedItemIndex(prev => {
      let next: number | null;
      if (dir === 'next') {
        next = prev === null ? (items.length > 0 ? 0 : null) : prev >= items.length - 1 ? null : prev + 1;
      } else {
        next = prev === null ? (items.length > 0 ? items.length - 1 : null) : prev <= 0 ? null : prev - 1;
      }
      const item = next != null ? items[next] : null;
      if (activeTab === 'decks') focusedDeckIdRef.current = item ? (item as Deck).id : null;
      else focusedTagIdRef.current = item ? (item as Tag).id : null;
      return next;
    });
  }

  function startStudyFocused() {
    if (focusedItemIndex === null) return;
    const items = activeTab === 'decks' ? visibleDecks : visibleTags;
    const item = items[focusedItemIndex];
    if (!item) return;
    const info = activeTab === 'decks'
      ? getDeckDisplayInfo(item as Deck)
      : getTagDisplayInfo(item as Tag);
    if (!info.tappable) return;
    fromSessionRef.current = true;
    if (activeTab === 'decks') {
      router.push({ pathname: '/study/session', params: { deckId: (item as Deck).id, filter: SESSION_FILTER_MAP[activeFilter], shuffle: shuffleEnabled ? '1' : '0' } });
    } else {
      router.push({ pathname: '/study/session', params: { tagId: (item as Tag).id, filter: SESSION_FILTER_MAP[activeFilter], shuffle: shuffleEnabled ? '1' : '0' } });
    }
  }

  // ←/→・,/.・H/L でフィルター（すべて/学習済み/復習/新規）を循環切替（学習/編集の横移動と同じ操作軸）。
  function cycleStudyFilter(dir: 'prev' | 'next') {
    const order: Filter[] = ['all', 'learned', 'review', 'new'];
    const i = order.indexOf(activeFilter);
    setActiveFilter(order[((i < 0 ? 0 : i) + (dir === 'next' ? 1 : -1) + order.length) % order.length]);
  }

  // 034: 隠し TextInput を撤去しネイティブキーコマンドへ。Space/Return とも学習開始。
  useKeyCommands([
    { input: '1', handler: () => setActiveFilter('all') },
    { input: '2', handler: () => setActiveFilter('learned') },
    { input: '3', handler: () => setActiveFilter('review') },
    { input: '4', handler: () => setActiveFilter('new') },
    // ←/→・,/.・H/L = フィルター切替（タブ切替は Tab/Shift+Tab に一本化）
    { input: ',', handler: () => cycleStudyFilter('prev') },
    { input: '.', handler: () => cycleStudyFilter('next') },
    { input: 'h', handler: () => cycleStudyFilter('prev') },
    { input: 'l', handler: () => cycleStudyFilter('next') },
    { input: 's', handler: () => setShuffleEnabled(!shuffleEnabled) },
    // F = 対象なし行の表示/非表示トグル（ボタンの漏斗アイコン＝Filter。統計の「学習履歴が残るカードのみ」も F。
    //   旧 E → さらに旧 H。E は全画面で「アーカイブ切替」に統一しているため F へ移した）
    { input: 'f', handler: () => { setStudyHideEmpty(!hideEmpty); clearFocus(); } },
    { input: ' ', handler: () => startStudyFocused() },
    // ⌘F = 検索（ヘッダー左上のボタンと同じ。F は対象なし行の切替に使っているので修飾付きだけ）
    { input: 'f', modifierFlags: KeyCommand.keyModifierCommand, handler: () => openSearch() },
    // D = デッキ表示 / T = タグ表示（旧 M トグルを明示的な直接選択に）
    { input: 'd', handler: () => setActiveTab('decks') },
    { input: 't', handler: () => setActiveTab('tags') },
    { input: 'j', handler: () => moveStudyFocus('next') },
    { input: 'k', handler: () => moveStudyFocus('prev') },
    { input: KeyCommand.keyInputEnter, handler: () => startStudyFocused() },
    // 矢印キー: 上下=K/J（フォーカス移動）、左右=,/.（フィルター切替）。タブ切替は Tab/Shift+Tab。
    { input: KeyCommand.keyInputUpArrow, handler: () => moveStudyFocus('prev') },
    { input: KeyCommand.keyInputDownArrow, handler: () => moveStudyFocus('next') },
    { input: KeyCommand.keyInputLeftArrow, handler: () => cycleStudyFilter('prev') },
    { input: KeyCommand.keyInputRightArrow, handler: () => cycleStudyFilter('next') },
    // Tab=次タブ・Shift+Tab=前タブ（タブ切替の唯一手段）。
    { input: '\t', handler: () => router.navigate('/(tabs)/stats') },
    { input: '\t', modifierFlags: KeyCommand.keyModifierShift, handler: () => router.navigate('/(tabs)') },
    // ?（Shift+/）= ショートカット一覧を開く（閉じる/トグルは ShortcutsModal 側が担当）
    { input: '/', modifierFlags: KeyCommand.keyModifierShift, handler: () => setShowShortcutsModal((v) => !v) },
  // ショートカット一覧の表示中は背景のショートカットを解除（Esc は別フックで常時有効）。
  // アラート（削除確認・情報）は表示中にキーを独占する（054）ので、ここでは止めない・閉じない。
  ], !showShortcutsModal);

  // ESC は常時有効：ショートカット一覧を閉じる → フォーカス解除（タブなので戻るは無し）。
  useKeyCommands([
    {
      input: KeyCommand.keyInputEscape,
      handler: () => {
        if (showShortcutsModal) { setShowShortcutsModal(false); return; }
        if (focusedItemIndex !== null) clearFocus();
      },
    },
  ]);

  // ショートカット一覧（OK のみ）は Return でも閉じる。表示中のみ有効（main は解除済み）。
  useKeyCommands([
    { input: KeyCommand.keyInputEnter, handler: () => setShowShortcutsModal(false) },
  ], showShortcutsModal);

  // ソート・フィルター変更後もフォーカスを同じデッキに維持
  useEffect(() => {
    const id = focusedDeckIdRef.current;
    if (id == null) return;
    const newIdx = visibleDecks.findIndex(d => d.id === id);
    setFocusedItemIndex(newIdx === -1 ? null : newIdx);
  }, [visibleDecks]);

  // ソート・フィルター変更後もフォーカスを同じタグに維持
  useEffect(() => {
    if (activeTab !== 'tags') return;
    const id = focusedTagIdRef.current;
    if (id == null) return;
    const newIdx = visibleTags.findIndex(t => t.id === id);
    setFocusedItemIndex(newIdx === -1 ? null : newIdx);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleTags]);

  const totalAll = activeTab === 'decks'
    ? decks.filter((d) => !d.archived).reduce((s, d) => s + d.cardCount, 0)
    : sumValues(totalPerTag);
  const totalLearned = activeTab === 'decks' ? sumValues(todayReviewedPerDeck) : sumValues(todayReviewedPerTag);
  const totalReview = activeTab === 'decks' ? sumValues(dueCounts) : sumValues(tagDueCounts);
  const totalNew = activeTab === 'decks' ? sumValues(unlearnedPerDeck) : sumValues(unlearnedPerTag);

  const filterDescMap: Record<Filter, string> = {
    all: t('study.filterDescAll'),
    learned: t('study.filterDescLearned'),
    review: t('study.filterDescReview'),
    new: t('study.filterDescNew'),
  };

  const filterBlocks: { key: Filter; value: number; color: string; label: string }[] = [
    { key: 'all', value: totalAll, color: theme.colors.primary, label: t('common.all') },
    { key: 'learned', value: totalLearned, color: FILTER_COLORS.learned, label: t('common.learned') },
    { key: 'review', value: totalReview, color: FILTER_COLORS.due, label: t('common.due') },
    { key: 'new', value: totalNew, color: theme.colors.textSecondary, label: t('common.new') },
  ];

  const filterBlockMaxDigits = Math.max(...filterBlocks.map(b => String(b.value).length));
  // ⚠️ 桁数もラベルの長さも**行内の最大**で決める（1つだけ小さい字になるのを防ぐ仕様）。
  const filterValueFontSize = bm.valueSize(filterBlockMaxDigits);
  const blockPadH = bm.padH;
  const filterLabelFontSize = bm.labelSize(filterBlocks.map((b) => b.label));
  const filterBlockMinHeight = bm.minHeightFor(filterLabelFontSize);

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background}]}>
      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={theme.colors.primary} />
        </View>
      ) : (
      <View style={{ flex: 1 }}>
      {/* フィルターブロック。余白タップでフォーカス解除は、リストの祖先 Pressable だと
          押せる要素のない場所からのドラッグでスクロールが始まらない不具合があるため、
          固定部（ここ）とリスト内フッターに分けて配置する（統計参照）。 */}
      <Pressable style={styles.filterSection} onPress={clearFocus}>
        {/* フィルターブロックと目標の進捗は「画面上部の今日のサマリー」という1つのまとまり。
            親の gap: 24 はこのグループとリスト見出しの間だけに効かせる（負のマージンで
            親の gap と喧嘩させない）。 */}
        <View style={styles.summaryGroup}>
        <View style={styles.summaryRow}>
          {filterBlocks.map((block) => {
            const selected = activeFilter === block.key;
            return (
              <Pressable
                key={block.key}
                style={[
                  styles.summaryCard,
                  { backgroundColor: theme.colors.surface, minHeight: filterBlockMinHeight, paddingHorizontal: blockPadH },
                  selected && { margin: 0, borderWidth: 2, borderColor: block.color },
                ]}
                onPress={() => { setActiveFilter(block.key); }}
              >
                <Text numberOfLines={1} allowFontScaling={false} style={[styles.summaryValue, { color: block.color, fontSize: filterValueFontSize }]}>{block.value}</Text>
                <Text numberOfLines={1} allowFontScaling={false} style={[styles.summaryLabel, { color: theme.colors.textSecondary, fontSize: filterLabelFontSize }]}>{block.label}</Text>
              </Pressable>
            );
          })}
        </View>
        {/* 046: 今日の目標の進捗。**目標 OFF なら行ごと出さない**ので、設定していない人の
            レイアウトは 046 以前とまったく同じ。フィルターブロックの「下」に置くのは、
            上に置くとアプリを開いた瞬間に目標が主役になり、目標を使わない人にとっての
            主役（デッキごとの枚数）を押し下げてしまうため。
            バーを添えるのは、学習前に見る情報としては正確な数より「あと少し／まだまだ」の
            把握が先に来るから（数字を読まずに残量が分かる）。 */}
        {studyGoalEnabled && (() => {
          const done = Math.min(todayReviewedTotal, studyGoalCount);
          const achieved = todayReviewedTotal >= studyGoalCount;
          const ratio = studyGoalCount > 0 ? done / studyGoalCount : 0;
          const barColor = achieved ? FILTER_COLORS.learned : theme.colors.primary;
          return (
            <View style={styles.goalBlock}>
              <View style={styles.goalRow}>
                <Ionicons
                  name={achieved ? 'flag' : 'flag-outline'}
                  size={theme.fontSize.md}
                  color={achieved ? FILTER_COLORS.learned : theme.colors.textSecondary}
                />
                <Text
                  style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, fontWeight: '600' }}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                >
                  {t('study.goalRowTitle')}
                </Text>
                <Text
                  style={{ color: theme.colors.text, fontSize: theme.fontSize.sm }}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                >
                  {todayReviewedTotal} / {studyGoalCount}
                </Text>
                <View style={{ flex: 1 }} />
                <Text
                  style={{ color: achieved ? FILTER_COLORS.learned : theme.colors.primary, fontSize: theme.fontSize.sm, fontWeight: '700' }}
                  numberOfLines={1}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                >
                  {achieved
                    ? t('study.goalRowDone')
                    : t('study.goalRowRemaining', { count: studyGoalCount - todayReviewedTotal })}
                </Text>
              </View>
              <View style={[styles.goalBarTrack, { backgroundColor: theme.colors.progressBg }]}>
                <View style={[styles.goalBarFill, { width: `${Math.round(ratio * 100)}%`, backgroundColor: barColor }]} />
              </View>
            </View>
          );
        })()}
        </View>
        <View style={styles.listTitleRow}>
          <View style={styles.listTitleBlock}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Text style={[styles.sectionTitle, { color: theme.colors.textSecondary, fontSize: theme.fontSize.lg }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                {t('study.listTitle')}
              </Text>
              <Pressable
                onPress={() => setInfoModal({ title: t('study.listTitle'), message: <InfoContent text={t('study.historyInfoMessage')} /> })}
                hitSlop={8}
                accessibilityLabel={t('study.historyInfoLabel')}
              >
                <Ionicons name="information-circle-outline" size={Math.max(theme.fontSize.lg, 20)} color={theme.colors.textTertiary} />
              </Pressable>
            </View>
            <Text style={[styles.filterDesc, { color: theme.colors.textTertiary, fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
              {filterDescMap[activeFilter]}
            </Text>
          </View>
          <Pressable
            onPress={() => {
              setStudyHideEmpty(!hideEmpty);
              setFocusedItemIndex(null);
              focusedDeckIdRef.current = null;
              focusedTagIdRef.current = null;
            }}
            style={[
              styles.shuffleBtn,
              { borderColor: hideEmpty ? theme.colors.primary : themedFrameBorder(theme), paddingHorizontal: rs(8, 32) },
              hideEmpty && { backgroundColor: theme.colors.primary },
            ]}
          >
            <Ionicons
              name="funnel-outline"
              size={Math.max(theme.fontSize.xl, rs(20, 22))}
              color={hideEmpty ? theme.colors.primaryText : theme.colors.textSecondary}
            />
          </Pressable>
          <Pressable
            onPress={() => setShuffleEnabled(!shuffleEnabled)}
            style={[
              styles.shuffleBtn,
              { borderColor: shuffleEnabled ? theme.colors.primary : themedFrameBorder(theme), paddingHorizontal: rs(8, 32) },
              shuffleEnabled && { backgroundColor: theme.colors.primary },
            ]}
          >
            <Ionicons
              name="shuffle-outline"
              size={Math.max(theme.fontSize.xl, rs(20, 22))}
              color={shuffleEnabled ? theme.colors.primaryText : theme.colors.textSecondary}
            />
          </Pressable>
        </View>
      </Pressable>

      {/* タブバー */}
      <View style={[styles.tabBar, { borderBottomColor: theme.colors.border }]}>
        {(['decks', 'tags'] as const).map((tab) => (
          <Pressable
            key={tab}
            style={[
              styles.tab,
              activeTab === tab && { borderBottomColor: theme.colors.primary, borderBottomWidth: 2 },
            ]}
            onPress={() => setActiveTab(tab)}
          >
            <Text
              style={[
                styles.tabText,
                { color: activeTab === tab ? theme.colors.primary : theme.colors.textTertiary, fontSize: theme.fontSize.md },
              ]}
              maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
            >
              {t(tab === 'decks' ? 'study.selectDeck' : 'study.selectTag')}
            </Text>
          </Pressable>
        ))}
      </View>

      {/* デッキタブ */}
      <View style={activeTab !== 'decks' ? { display: 'none' } : { flex: 1 }}>
        {sortedDecks.length === 0 ? (
          <View style={styles.center}>
            <EmptyState icon="book-outline" title={t('study.noDecks')} />
          </View>
        ) : (
          <FlatList
            ref={deckListRef}
            data={visibleDecks}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.list}
            contentInsetAdjustmentBehavior="never"
            automaticallyAdjustContentInsets={false}
            automaticallyAdjustsScrollIndicatorInsets={false}
            scrollsToTop={scrollsToTopArmed && activeTab === 'decks'}
            onScroll={(e) => { deckFilterOffsets.current[activeFilter] = e.nativeEvent.contentOffset.y; }}
            scrollEventThrottle={100}
            onScrollToIndexFailed={() => {}}
            ListFooterComponent={<Pressable style={{ height: 120 }} onPress={clearFocus} />}
            renderItem={({ item, index }) => {
              const { count, subText, subTextActive, tappable } = getDeckDisplayInfo(item);
              const isFocused = focusedItemIndex === index;
              const deckIcon = resolveDeckIconColors(item.colorHex, theme);
              return (
                <Pressable
                  style={[
                    styles.deckRow,
                    { backgroundColor: theme.colors.surface },
                    !tappable && styles.deckRowDimmed,
                    isFocused && { borderWidth: 2, borderColor: theme.colors.primary },
                  ]}
                  onPress={() => {
                    if (!tappable) return;
                    skipScrollOnNextFocusRef.current = true;
                    setFocusedItemIndex(index);
                    focusedDeckIdRef.current = item.id;
                    fromSessionRef.current = true;
                    router.push({ pathname: '/study/session', params: { deckId: item.id, filter: SESSION_FILTER_MAP[activeFilter], shuffle: shuffleEnabled ? '1' : '0' } });
                  }}
                >
                  {item.iconName && (
                    <View style={[styles.deckIcon, { width: iconBoxSize, height: iconBoxSize, borderRadius: iconBoxSize / 2, backgroundColor: deckIcon.bg }]}>
                      <Ionicons name={item.iconName as any} size={iconGlyphSize} color={deckIcon.color} />
                    </View>
                  )}
                  <View style={styles.deckInfo}>
                    <Text numberOfLines={1} style={[styles.deckName, { color: theme.colors.text, fontSize: theme.fontSize.lg }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>{item.name}</Text>
                    {!subTextActive && (
                      <Text style={[styles.dueLabel, { color: theme.colors.textTertiary, fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                        {subText}
                      </Text>
                    )}
                  </View>
                  {count > 0 && (
                    <CountBadge
                      value={count}
                      backgroundColor={activeFilter === 'review' || activeFilter === 'new' ? theme.colors.primary : theme.dark ? '#4B5563' : '#8B949E'}
                    />
                  )}
                  <Ionicons
                    name="play"
                    size={18}
                    color={tappable ? theme.colors.iconSubtle : theme.colors.border}
                  />
                </Pressable>
              );
            }}
          />
        )}
      </View>

      {/* タグタブ */}
      <View style={activeTab !== 'tags' ? { display: 'none' } : { flex: 1 }}>
        {sortedTags.length === 0 ? (
          <View style={styles.center}>
            <EmptyState icon="pricetag-outline" title={t('study.noTags')} />
          </View>
        ) : (
          <FlatList
            ref={tagListRef}
            data={visibleTags}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.list}
            contentInsetAdjustmentBehavior="never"
            automaticallyAdjustContentInsets={false}
            automaticallyAdjustsScrollIndicatorInsets={false}
            scrollsToTop={scrollsToTopArmed && activeTab === 'tags'}
            onScroll={(e) => { tagFilterOffsets.current[activeFilter] = e.nativeEvent.contentOffset.y; }}
            scrollEventThrottle={100}
            onScrollToIndexFailed={() => {}}
            ListFooterComponent={<Pressable style={{ height: 120 }} onPress={clearFocus} />}
            renderItem={({ item, index }) => {
              const { count, subText, subTextActive, tappable } = getTagDisplayInfo(item);
              const isFocused = focusedItemIndex === index;
              return (
                <Pressable
                  style={[
                    styles.deckRow,
                    { backgroundColor: theme.colors.surface },
                    !tappable && styles.deckRowDimmed,
                    isFocused && { borderWidth: 2, borderColor: theme.colors.primary },
                  ]}
                  onPress={() => {
                    if (!tappable) return;
                    skipScrollOnNextFocusRef.current = true;
                    setFocusedItemIndex(index);
                    focusedTagIdRef.current = item.id;
                    fromSessionRef.current = true;
                    router.push({ pathname: '/study/session', params: { tagId: item.id, filter: SESSION_FILTER_MAP[activeFilter], shuffle: shuffleEnabled ? '1' : '0' } });
                  }}
                >
                  <View style={[styles.tagColorDot, { backgroundColor: resolveTagColor(item.color, theme) }]} />
                  <View style={styles.deckInfo}>
                    <Text numberOfLines={1} style={[styles.deckName, { color: theme.colors.text, fontSize: theme.fontSize.lg }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>{item.name}</Text>
                    {!subTextActive && (
                      <Text style={[styles.dueLabel, { color: theme.colors.textTertiary, fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                        {subText}
                      </Text>
                    )}
                  </View>
                  {count > 0 && (
                    <CountBadge
                      value={count}
                      backgroundColor={activeFilter === 'review' || activeFilter === 'new' ? theme.colors.primary : theme.dark ? '#4B5563' : '#8B949E'}
                    />
                  )}
                  <Ionicons
                    name="play"
                    size={18}
                    color={tappable ? theme.colors.iconSubtle : theme.colors.border}
                  />
                </Pressable>
              );
            }}
          />
        )}
      </View>

      </View>
      )}

      <ShortcutsModal
        visible={showShortcutsModal}
        onClose={() => setShowShortcutsModal(false)}
        sections={localizeSections(STUDY_TAB_SHORTCUT_SECTIONS, t)}
      />

      <InfoModal
        visible={!!infoModal}
        title={lastInfoModalRef.current?.title}
        message={lastInfoModalRef.current?.message ?? ''}
        onClose={() => setInfoModal(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },

  filterSection: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8, gap: 24 },
  summaryGroup: { gap: 12 },
  summaryRow: { flexDirection: 'row', gap: 4, marginHorizontal: -2 },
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
    ...SHADOW.card,
  },
  summaryValue: { fontWeight: '700' },
  summaryLabel: { marginTop: 2, textAlign: 'center', fontWeight: '600' },
  sectionTitle: { fontWeight: '700' },
  listTitleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  // 046: 今日の目標の進捗（フィルターブロックとリスト見出しの間）。
  // filterSection の gap: 24 に対して、この2つは1つのまとまりなので内側は詰める。
  goalBlock: { gap: 6 },
  goalRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  goalBarTrack: { height: 6, borderRadius: 3, overflow: 'hidden' },
  goalBarFill: { height: '100%', borderRadius: 3 },
  listTitleBlock: { flex: 1, gap: 2 },
  shuffleBtn: {
    borderRadius: 6,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },

  tabBar: { flexDirection: 'row', borderBottomWidth: 1 },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 12 },
  tabText: { fontWeight: '600' },
  list: { paddingHorizontal: 16, paddingVertical: 8, gap: 8 },
  deckRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 16,
    gap: 10,
    borderRadius: 12,
    ...SHADOW.card,
  },
  deckRowDimmed: { opacity: 0.5 },
  deckInfo: { flex: 1, gap: 3 },
  deckName: { fontWeight: '600' },
  tagColorDot: { width: 16, height: 16, borderRadius: 8 },
  deckIcon: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  filterDesc: {},
  dueLabel: {},
});
