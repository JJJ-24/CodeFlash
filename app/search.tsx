import DateTimePicker from '@react-native-community/datetimepicker';
import { Ionicons, MaterialIcons } from '@expo/vector-icons';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FlatList,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputInstance,
} from 'react-native';
import { constants as KeyCommand } from 'react-native-key-command';

import { BackFab, HeaderBackButton, HeaderGlassButton } from '@/components/GlassBackButton';
import { useLatestRef } from '@/hooks/useLatestRef';
import { searchCards, SEARCH_DATE_RESULT_LIMIT, SEARCH_RESULT_LIMIT } from '@/lib/database/cards';
import type { SearchDateFilter, SearchDateKind, SearchField } from '@/lib/database/cards';
import { sortCardsForStudy } from '@/lib/cardSort';
import { SEARCH_DATE_KIND_LABEL_KEYS, SearchDateKindModal } from '@/components/SearchDateKindModal';
import { getAllDecks } from '@/lib/database/decks';
import { localDateStr } from '@/lib/database/utils';
import { getAllTags } from '@/lib/database/tags';
import { getCardPreview, hasBlockContent } from '@/lib/cardPreview';
import { sortDecks } from '@/lib/sortDecks';
import { DoneFocusRing, useMultiSelectKeys } from '@/hooks/useMultiSelectKeys';
import { useDismissKeyboardOnLeave } from '@/hooks/useDismissKeyboardOnLeave';
import { JumpPill, useJumpIndicator } from '@/hooks/useJumpIndicator';
import { useListNavigation } from '@/hooks/useListNavigation';
import { KEY_DELETE_ANY, useKeyCommands, useShortcutsToggleKeys } from '@/lib/useKeyCommands';
import { useLockedHeaderHeights } from '@/lib/useLockedTopInset';
import { useTheme, MAX_FONT_MULTIPLIER, SHADOW, themedFrameBorder } from '@/lib/theme';
import { useResponsiveSize } from '@/lib/useResponsiveSize';
import { resolveTagColor } from '@/lib/tagColors';
import { DeckIcon } from '@/components/DeckIcon';
import { MultiSelectPickerModal, pickerStyles, usePickerSheetBottom, type PickerItem } from '@/components/MultiSelectPickerModal';
import { InfoModal } from '@/components/InfoModal';
import { InfoContent } from '@/components/InfoContent';
import { localizeSections, ShortcutsModal } from '@/components/study/ShortcutsModal';
import { CardStatsSheet } from '@/components/stats/CardStatsSheet';
import { SwipeToDeleteRow } from '@/components/SwipeToDeleteRow';
import { HeaderBottomLine } from '@/components/HeaderBottomLine';
import { useDeckStore } from '@/store/decks';
import { useTagStore } from '@/store/tags';
import { useSettingsStore } from '@/store/settings';
import { useProStore } from '@/store/pro';
import { useSearchSessionStore } from '@/store/search';
import { useReviewStore } from '@/store/reviews';
import type { Card, Deck } from '@/types';
import { forgetAfterAlert, restoreAfterAlert, useOverlayFocus } from '@/lib/alertFocus';
import { useStandardHeaderInset } from '@/hooks/useShortcutsHeader';
import { useBandFabs } from '@/components/BandFabs';
import { useBandAvoidingStyle } from '@/components/HorizontalSafeAreaLayout';

const SEARCH_SHORTCUT_SECTIONS = [
  { titleKey: 'shortcut.catDisplay', items: [
    { key: ', / .', descKey: 'shortcut.switchSearchField' },
    { key: 'D', descKey: 'shortcut.selectDeck' },
    { key: 'T', descKey: 'shortcut.selectTag' },
    { key: 'R', descKey: 'shortcut.toggleStudiedDate' },
    { key: '⇧, / ⇧.', descKey: 'shortcut.studiedDatePrevNext' },
  ] },
  { titleKey: 'shortcut.catFocus', items: [
    { key: 'J / K', descKey: 'shortcut.focusNextPrev' },
    { key: 'P', descKey: 'shortcut.editFocusedItem' },
    { key: 'A', descKey: 'shortcut.toggleCardStats', pro: true },
  ] },
  { titleKey: 'shortcut.catNavigate', items: [
    // カード一覧の Space＝学習開始・⇧Space＝フォーカスから と同じ並び・同じカテゴリ
    { key: 'Space', descKey: 'shortcut.startBrowse' },
    { key: '⇧Space', descKey: 'shortcut.startBrowseFromFocus' },
    { key: 'B', descKey: 'shortcut.back' },
  ] },
  { titleKey: 'shortcut.catAction', items: [
    { key: '/', descKey: 'shortcut.focusSearchInput' },
    { key: 'Delete', descKey: 'shortcut.clearSearch' },
  ] },
  { titleKey: 'shortcut.catOther', items: [
    { key: 'ESC', descKey: 'shortcut.escCloseWindow' },
    { key: '?', descKey: 'shortcut.showShortcuts' },
  ] },
];

const SEARCH_DATE_KINDS: readonly SearchDateKind[] = ['studied', 'due', 'created'];

/** 日付の絞り込みを n 日ずらす。**UTC 換算ではなくローカルの Date で日を足す**
 *  （`new Date(y, m-1, d + days)` は月またぎ・年またぎを自動で吸収する）。 */
function shiftDate(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return localDateStr(new Date(y, m - 1, d + days));
}

// ---- DeckMultiSelectPickerModal ----

interface DeckMultiSelectPickerProps {
  visible: boolean;
  allLabel: string;
  decks: Deck[];
  selectedIds: string[];
  onToggle: (id: string) => void;
  onClearAll: () => void;
  onClose: () => void;
  /** スライドで閉じ終わったとき（検索欄へカーソルを戻す判定に使う） */
  onDismiss?: () => void;
}

function DeckMultiSelectPickerModal({ visible, allLabel, decks, selectedIds, onToggle, onClearAll, onClose, onDismiss }: DeckMultiSelectPickerProps) {
  const theme = useTheme();
  const bandAvoid = useBandAvoidingStyle();
  const sheetBottom = usePickerSheetBottom();
  const { t } = useTranslation();
  const deckSortOrder = useSettingsStore((s) => s.deckSortOrder);
  const sorted = useMemo(() => sortDecks(decks, deckSortOrder), [decks, deckSortOrder]);
  const allActive = selectedIds.length === 0;

  // フォーカスは [すべて(0), ...sorted(1..n)] の通し index で管理（すべて行はヘッダー）。最後に「完了」。
  const listRef = useRef<FlatList>(null);
  const { focusedIndex, setFocusedIndex, doneFocused } = useMultiSelectKeys({
    visible,
    count: sorted.length + 1,
    onActivate: (i) => {
      if (i === 0) { onClearAll(); return; }
      const deck = sorted[i - 1];
      if (deck) onToggle(deck.id);
    },
    onClose,
    scrollTo: (i) => {
      if (i === 0) listRef.current?.scrollToOffset({ offset: 0, animated: true });
      else listRef.current?.scrollToIndex({ index: i - 1, viewPosition: 0.5, animated: true });
    },
  });

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} onDismiss={onDismiss}>
      <Pressable style={[pickerStyles.overlay, bandAvoid]} onPress={onClose}>
        <Pressable style={[pickerStyles.sheet, sheetBottom, { backgroundColor: theme.colors.surface }]} onPress={() => {}}>
          <Text style={[pickerStyles.title, { color: theme.colors.text, fontSize: theme.fontSize.lg }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
            {t('card.filterByDeck')}
          </Text>
          <View style={pickerStyles.closeBtn}>
            <HeaderGlassButton icon="close" color={theme.colors.textSecondary} onPress={onClose} />
          </View>
          <FlatList
            ref={listRef}
            data={sorted}
            keyExtractor={(item) => item.id}
            contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 16 }}
            onScrollToIndexFailed={() => {}}
            ListHeaderComponent={
              <Pressable
                style={[pickerStyles.item, { backgroundColor: allActive ? theme.colors.primaryLight : 'transparent', borderWidth: 2, borderColor: focusedIndex === 0 ? theme.colors.primary : 'transparent' }]}
                onPress={() => { setFocusedIndex(0); onClearAll(); }}
              >
                <View style={{ width: 10 }} />
                <Text
                  style={[pickerStyles.itemName, { color: allActive ? theme.colors.primary : theme.colors.text, fontSize: theme.fontSize.md, fontWeight: allActive ? '600' : '400' }]}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                >
                  {allLabel}
                </Text>
              </Pressable>
            }
            renderItem={({ item, index }) => {
              const active = selectedIds.includes(item.id);
              const focused = focusedIndex === index + 1;
              return (
                <Pressable
                  style={[pickerStyles.item, { backgroundColor: active ? theme.colors.primaryLight : 'transparent', borderWidth: 2, borderColor: focused ? theme.colors.primary : 'transparent' }]}
                  onPress={() => { setFocusedIndex(index + 1); onToggle(item.id); }}
                >
                  {item.iconName ? (
                    <DeckIcon iconName={item.iconName} colorHex={item.colorHex} style={{ marginRight: 0 }} />
                  ) : (
                    <View style={{ width: 10 }} />
                  )}
                  <Text
                    style={[pickerStyles.itemName, { color: active ? theme.colors.primary : theme.colors.text, fontSize: theme.fontSize.md, fontWeight: active ? '600' : '400' }]}
                    numberOfLines={1}
                    maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                  >
                    {item.name}
                  </Text>
                  {active && <Ionicons name="checkmark" size={20} color={theme.colors.primary} />}
                </Pressable>
              );
            }}
          />
          <Pressable style={[pickerStyles.cancel, { borderTopColor: theme.colors.border }]} onPress={onClose}>
            <Text style={{ color: theme.colors.primary, fontSize: theme.fontSize.md, fontWeight: '600' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
              {t('common.done')}
            </Text>
            <DoneFocusRing visible={doneFocused} />
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// ---- SearchScreen ----

export default function SearchScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const bandAvoid = useBandAvoidingStyle();
  // 右上のキーボードのアイコンを、標準ヘッダーのタブ（学習/統計/設定）と同じ位置にそろえる
  const headerInset = useStandardHeaderInset();
  const rs = useResponsiveSize();
  // 上部のデッキ/タグ/日付ボタンのアイコン寸法（「閲覧」ボタンの幅の基準にも使う）
  const filterIconSize = Math.max(theme.fontSize.xl, rs(20, 22));
  // 標準ヘッダーと同じ高さ算出（Dynamic Island 補正込み）。lib/useLockedTopInset.ts 参照。
  const headerHeights = useLockedHeaderHeights();
  // iPhone Duo の縦の帯があるときは「＜」を帯に並べ、本文の上には浮かせない（061 Phase 4）
  const fabsInBand = useBandFabs({ onBack: () => router.back() });
  const { decks, setDecks } = useDeckStore();
  const { tags, setTags } = useTagStore();
  const { lastSearchField, setLastSearchField, keyboardShortcutsEnabled } = useSettingsStore();
  const { isPro } = useProStore();
  const inputRef = useRef<TextInputInstance>(null);
  useDismissKeyboardOnLeave();

  // 030/065: 統計の棒からは日付の種類と日付（`dateKind` + `date`）付きで push される（旧形式の
  // `studiedDate` も受け取る＝学習した日）。このときは**セッションの復元をせず、その日付だけの素の状態**で
  // 開く（文字クエリ・デッキ/タグをクリア）。前回の絞り込みが残ると「棒の数字」と「結果の件数」が食い違い、
  // 原因が画面から読めないため。
  const params = useLocalSearchParams<{ studiedDate?: string; dateKind?: string; date?: string }>();
  const openedFilter: SearchDateFilter | null =
    typeof params.date === 'string' && params.date.length > 0 && (SEARCH_DATE_KINDS as readonly string[]).includes(params.dateKind ?? '')
      ? { kind: params.dateKind as SearchDateKind, date: params.date }
      : typeof params.studiedDate === 'string' && params.studiedDate.length > 0
        ? { kind: 'studied', date: params.studiedDate }
        : null;

  // セッション保持した直前の検索を初期値として復元する（再起動では消える）。
  const savedSearch = useSearchSessionStore.getState();
  const initialSearch: { query: string; deckIds: string[]; tagIds: string[]; dateFilter: SearchDateFilter | null } =
    openedFilter != null
      ? { query: '', deckIds: [], tagIds: [], dateFilter: openedFilter }
      : savedSearch;
  const [query, setQuery] = useState(initialSearch.query);
  const [results, setResults] = useState<Card[]>([]);
  const [searched, setSearched] = useState(false);
  // ⚠️ 統計の棒から開いたときはフィールドも「すべて」に戻す（`lastSearchField` が「メモ」の
  //    ままだと開いた瞬間に絞られ、「棒の数字＝結果の件数」が崩れる）。
  //    `setLastSearchField` は呼ばない＝ユーザーの記憶値は潰さない。
  const [searchField, setSearchField] = useState<SearchField>(
    openedFilter != null ? 'all' : (lastSearchField as SearchField)
  );
  // いま一覧に出ている結果を**検索したときの面**。行のプレビュー・編集で開く面はこちらを見る。
  // ⚠️ `searchField` を直接見ない：面を切り替えた瞬間は結果がまだ前の面の検索のままなので、
  //    「前の結果のカードの、新しい面」が一瞬並んでから新しい結果に置き換わる（ちらつき）。
  //    結果と面を同時に入れ替えれば、切り替えは前の一覧 → 新しい一覧の1回だけになる。
  const [resultsField, setResultsField] = useState<SearchField>(searchField);

  // 一覧で見ていた面のまま編集画面を開く（030 Phase 4）。カード編集は `tab` パラメータで
  // 裏面/メモを初期表示できる（学習画面の編集ボタンと同じ経路）。
  // ⚠️ すべて/表面では渡さない＝「すべて」は**どの面にヒットしたのか分からない**ので表面のまま
  //    （面を選んで見ているときだけその面で開く、という規則にする）。
  const editTab = resultsField === 'back' || resultsField === 'memo' ? resultsField : undefined;

  const [selectedDeckIds, setSelectedDeckIds] = useState<string[]>(initialSearch.deckIds);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>(initialSearch.tagIds);
  // 日付の絞り込み（065：種類＝学習した日・復習予定日・作成日＋ローカル YYYY-MM-DD・null = 未指定）。
  // **1日単位**にしているのは、①1日ぶんなら件数が自然に収まる ②統計の棒グラフは1本＝1日
  // ③ユーザーの言い方（「昨日学習したカード」「明日復習するカード」）がそもそも1日単位、の3点から。
  const [dateFilter, setDateFilter] = useState<SearchDateFilter | null>(initialSearch.dateFilter);
  const [kindPickerVisible, setKindPickerVisible] = useState(false);
  const [deckPickerVisible, setDeckPickerVisible] = useState(false);
  const [tagPickerVisible, setTagPickerVisible] = useState(false);
  const [showSearchInfo, setShowSearchInfo] = useState(false);
  // ⓘ は「検索の説明（タイトル行）」と「検索結果の説明（件数行）」で中身が違う。
  // 閉じるフェード中に入れ替わらないよう、開いた瞬間の対象を保持する。
  // ⓘ が「結果」の説明か「検索」の説明か（062：開くときのタップで state に控える＝閉じるフェードの間も中身は変わらない。ref だとレンダー中に読むので lint〈refs〉）
  const [infoIsResults, setInfoIsResults] = useState(false);
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  const [statsCardId, setStatsCardId] = useState<string | null>(null);
  const [datePickerVisible, setDatePickerVisible] = useState(false);

  const toggleDeck = (id: string) => setSelectedDeckIds((prev) =>
    prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
  );
  const toggleTag = (id: string) => setSelectedTagIds((prev) =>
    prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
  );

  const FIELD_OPTIONS: { value: SearchField; labelKey: string }[] = [
    { value: 'all',  labelKey: 'common.all' },
    { value: 'front', labelKey: 'common.front' },
    { value: 'back',  labelKey: 'common.back' },
    { value: 'memo',  labelKey: 'common.memo' },
  ];

  // リロード直後などストアが空の状態で開かれてもデッキ/タグ絞り込みを使えるよう、
  // マウント時に DB から最新のデッキ・タグを読み込んでストアへ反映する。
  useEffect(() => {
    getAllDecks(db).then(setDecks);
    getAllTags(db).then(setTags);
  }, [db, setDecks, setTags]);

  const focusInputOnOpen = useEffectEvent(() => {
    // 復元した検索があるときは結果を見せたいので自動フォーカス（＝キーボード表示）しない。
    // 学習日フィルターが入っているときも同じ（文字が空でも結果は出ている）＝統計の棒から
    // 開いた直後にキーボードが結果を覆わないようにする。
    if (query.trim().length > 0 || dateFilter !== null) return;
    const timer = setTimeout(() => {
      inputRef.current?.focus();
    }, 100);
    return () => clearTimeout(timer);
  });
  useEffect(() => {
    return focusInputOnOpen();
  }, []);

  // 文字も学習日も無ければ結果を空にする（062 Phase 4：effect の先頭で同期的に空にすると lint の set-state-in-effect＋描画の後に1コマ古い値が見える。レンダー中に直す）
  if (query.trim().length === 0 && dateFilter === null && (results.length > 0 || searched)) {
    setResults([]);
    setSearched(false);
  }

  // 入力内容をセッションへ保存し、再オープン時に復元できるようにする。
  useEffect(() => {
    useSearchSessionStore.getState().setSearch({ query, deckIds: selectedDeckIds, tagIds: selectedTagIds, dateFilter });
  }, [query, selectedDeckIds, selectedTagIds, dateFilter]);

  // 依存は中身（join）で見る＝同じ選択の配列を作り直しても検索し直さない
  const deckIdsKey = selectedDeckIds.join(',');
  const tagIdsKey = selectedTagIds.join(',');
  const dateFilterKey = dateFilter ? `${dateFilter.kind}:${dateFilter.date}` : '';
  const runSearch = useEffectEvent(() => {
    // **文字が無くても学習日が指定されていれば検索する**（「昨日学習した一覧」は文字を打たない）。
    // デッキ/タグだけでは検索しない＝それは「デッキの全カード」でデッキ詳細画面の役目だが、
    // 学習日は1日ぶんに限られるので、それ単体で意味のある有限の結果になる。
    if (query.trim().length === 0 && dateFilter === null) return; // 結果を空にするのは下（レンダー中）
    // 追い越し対策：前の検索が後から返ってきても捨てる（面の連打・素早い入力で古い結果が残らないように）
    let cancelled = false;
    searchCards(
      db,
      query.trim(),
      searchField,
      selectedDeckIds.length > 0 ? selectedDeckIds : undefined,
      selectedTagIds.length > 0 ? selectedTagIds : undefined,
      dateFilter ?? undefined,
    ).then((found) => {
      if (cancelled) return;
      // 復習予定日は学習するときの順（065 C）：デッキは学習タブと同じ「デッキの並べ替え」、デッキの中は
      // カード一覧・学習画面と同じ「カードの並べ替え」（設定はストアにあるので DB 層ではなくここで並べ直す）
      const { deckSortOrder, cardSortOrder } = useSettingsStore.getState();
      const cards = dateFilter?.kind === 'due'
        ? sortCardsForStudy(found, sortDecks(decks, deckSortOrder).map((d) => d.id), cardSortOrder)
        : found;
      // 日付モードではフィールド選択が「**どの面を見るか**」になる（結果行のプレビューもその面）。
      // 裏面/メモを選んだときに、その面が空のカードで「テキストなし」の行が並ばないよう落とす。
      // ⚠️ SQL でやらない：`card_contents` は JSON 文字列なので `[{"type":"text","content":""}]`
      //    のような空ブロックを見分けられない。日付モードは最大 1000 件が手元に来るので、
      //    エディタのタブに点が付くのと同じ規則（`hasBlockContent`）で判定するほうが正確。
      // ⚠️ キーワード検索では絞らない：LIKE がすでに「その面に記載がある」を含意するうえ、
      //    LIMIT 100 の**後**で落とすと件数が減って上限表示の意味が狂う。
      // ⚠️ すべて/表面は落とさない：表面は必須なので全件が出る＝棒の数字と一致する状態を保つ。
      const filtered = dateFilter !== null && (searchField === 'back' || searchField === 'memo')
        ? cards.filter((c) => hasBlockContent(searchField === 'back' ? c.backContent : c.memoContent))
        : cards;
      setResults(filtered);
      setResultsField(searchField);
      setSearched(true);
    });
    return () => { cancelled = true; };
  });
  useEffect(() => {
    return runSearch();
  }, [query, searchField, deckIdsKey, tagIdsKey, dateFilterKey]);

  const deckMap = useMemo(() => Object.fromEntries(decks.map((d) => [d.id, d])), [decks]);
  const tagMap = useMemo(() => Object.fromEntries(tags.map((t) => [t.id, t])), [tags]);
  const tagPickerItems: PickerItem[] = tags.map((tag) => ({ id: tag.id, name: tag.name, color: resolveTagColor(tag.color, theme) }));

  const hasFilter = selectedDeckIds.length > 0 || selectedTagIds.length > 0 || dateFilter !== null;

  // ---- 日付の絞り込み（065） ----
  const todayStr = localDateStr(new Date());
  /** 種類ごとの日付の範囲：学習した日・作成日は未来に記録が無いので今日まで／復習予定日は今日から先
   *  （過去の予定は「学習した日」で見る＝今日の復習予定は期限切れも含む）。 */
  const dateInRange = (kind: SearchDateKind, date: string) => (kind === 'due' ? date >= todayStr : date <= todayStr);
  /** 種類を選ぶ（null＝絞り込まない）。同じ種類なら日付はそのまま、別の種類で日付が範囲外なら今日にする。 */
  const selectDateKind = (kind: SearchDateKind | null) =>
    setDateFilter((cur) => {
      if (kind === null) return null;
      const date = cur && dateInRange(kind, cur.date) ? cur.date : todayStr;
      return { kind, date };
    });
  const stepDate = (days: number) =>
    setDateFilter((cur) => {
      if (cur === null) return cur;
      const next = shiftDate(cur.date, days);
      return dateInRange(cur.kind, next) ? { ...cur, date: next } : cur;
    });
  const canStepBack = dateFilter !== null && dateInRange(dateFilter.kind, shiftDate(dateFilter.date, -1));
  const canStepForward = dateFilter !== null && dateInRange(dateFilter.kind, shiftDate(dateFilter.date, 1));
  const openKindPicker = () => { setKindPickerVisible(true); };
  /** 日付の絞り込みの値を Date に（カレンダーピッカー用）。未指定なら今日。 */
  const dateFilterAsDate = dateFilter === null
    ? new Date()
    : new Date(Number(dateFilter.date.slice(0, 4)), Number(dateFilter.date.slice(5, 7)) - 1, Number(dateFilter.date.slice(8, 10)));
  const dateFilterLabel = dateFilter === null
    ? ''
    : dateFilter.date === todayStr
      ? t('card.searchDateToday')
      : dateFilter.date === shiftDate(todayStr, -1)
        ? t('card.searchDateYesterday')
        : dateFilter.date === shiftDate(todayStr, 1)
          ? t('card.searchDateTomorrow')
          : dateFilterAsDate.toLocaleDateString(i18n.language, { month: 'numeric', day: 'numeric' });
  // 件数表示の上限は検索の種類で違う（日付は「その日の全部」が答えなので大きい）。
  const resultLimit = dateFilter !== null ? SEARCH_DATE_RESULT_LIMIT : SEARCH_RESULT_LIMIT;

  // ---- ハードキーボードショートカット（034） ----
  const editingRef = useRef(false);
  const { focusedIndex, setFocusedIndex, listRef, moveFocus } = useListNavigation(results, (c) => c.id);
  // K の折り返し（フォーカスなし→末尾）で遠くへスクロールする間の「末尾へ移動中…」（カード一覧と共通）。
  // 学習日の結果は最大 1000 件＝末尾まで数秒かかる
  const jump = useJumpIndicator();
  const moveResultFocus = (dir: 'next' | 'prev') => {
    jump.cancel();
    if (dir === 'prev' && focusedIndex === null && results.length > 0) jump.start(results[results.length - 1].id);
    moveFocus(dir);
  };

  /** 余白タップの共通処理。J/K のフォーカス解除に加えて**検索欄のカーソルも外す**。
   *  ⚠️ `setFocusedIndex(null)` だけだと、ハードキーボードの無い端末で
   *  **検索欄のカーソルを外す手段が画面内に無かった**（カード編集へ遷移して戻るしかない）。
   *  ソフトキーボードが出たままだと結果一覧の見える範囲がその分狭くなる。
   *  ⚠️ リストは `keyboardShouldPersistTaps="handled"` なので、Pressable が受けたタップでは
   *  キーボードは自動で閉じない＝ここで明示的に閉じる必要がある。 */
  // 絞り込みの一覧を開いたときに検索欄へ入力中だったか（と、そのときの選択）。何も変えずに閉じたらカーソルを戻す。
  // 選び変えたら戻さない＝絞り込んだ結果を見たい場面で、キーボードが結果を覆うため（アラートの「実行したら戻さない」と同じ規則）。
  const pickerRestoreRef = useRef<string | null>(null);
  const notePickerOpen = (ids: string[]) => {
    pickerRestoreRef.current = editingRef.current ? ids.join(',') : null;
  };
  const restoreAfterPicker = (ids: string[]) => {
    const snapshot = pickerRestoreRef.current;
    pickerRestoreRef.current = null;
    // 閉じ終わった直後の focus は効かないことがある＝アラートの restoreAfterAlert と同じく少し待つ
    if (snapshot !== null && snapshot === ids.join(',')) setTimeout(() => inputRef.current?.focus(), 100);
  };

  // ⓘ（InfoModal）はショートカットが ON なら自分でカーソルを外して閉じたら戻す（lib/alertFocus.ts）。OFF のときは
  // 何もしないので、キーボードが説明を覆わないようここで下げる（従来どおり）
  const blurIfNoShortcuts = () => {
    if (keyboardShortcutsEnabled) return;
    Keyboard.dismiss();
    inputRef.current?.blur();
  };
  // カレンダー：開いたら検索欄のカーソルを外し、日付を変えずに閉じたら戻す
  const datePickerShown = useOverlayFocus(datePickerVisible, { keepEditing: true });
  const kindPickerShown = useOverlayFocus(kindPickerVisible, { keepEditing: true });

  const dismissFocus = () => {
    setFocusedIndex(null);
    Keyboard.dismiss();
    inputRef.current?.blur();
  };

  function cycleField(dir: number) {
    const i = FIELD_OPTIONS.findIndex((o) => o.value === searchField);
    const n = FIELD_OPTIONS.length;
    const next = FIELD_OPTIONS[(i + dir + n) % n].value;
    setSearchField(next);
    setLastSearchField(next);
  }

  function openFocusedCard() {
    if (focusedIndex === null) return;
    const c = results[focusedIndex];
    if (!c) return;
    router.push({ pathname: '/deck/[id]/card/[cardId]/edit', params: { id: c.deckId, cardId: c.id, ...(editTab ? { tab: editTab } : {}) } });
  }

  // ピッカー/シート表示中は親キーを無効化（Esc は階層処理するので個別に判定）。
  // 情報モーダル（アラート）は表示中にキーを独占する（054）ので含めない。
  const overlayOpen = () => deckPickerVisible || tagPickerVisible || statsCardId !== null || showShortcutsModal || datePickerVisible || kindPickerVisible;
  // 検索結果を、そのカードから一覧の末尾まで**閲覧モード（記録なし）**で開く（右スワイプ・⇧Space）。
  // ⚠️ 記録する学習にはしない＝検索結果は複数デッキにまたがるその場の集まりで、並び（更新日・学習日）も
  //    学習の順番ではない。評価を付けると意図せず FSRS の予定が動く。閲覧なら読み上げ（S・自動）も使え、
  //    「見つけたカードを聞き流す」に足りる。順序は一覧と同じ（ID はストア経由＝カード一覧・統計と同じ）。
  const setStudyCardIds = useReviewStore((s) => s.setStudyCardIds);
  const browseFrom = (idx: number) => {
    const ids = results.slice(idx).map((c) => c.id);
    if (ids.length === 0) return;
    setFocusedIndex(idx);
    Keyboard.dismiss();
    setStudyCardIds(ids);
    router.push({ pathname: '/study/session', params: { order: '1', browse: '1', mode: 'search' } });
  };
  useKeyCommands([
    { input: 'd', handler: () => { if (overlayOpen()) return; Keyboard.dismiss(); setDeckPickerVisible(true); } },
    { input: 't', handler: () => { if (overlayOpen()) return; Keyboard.dismiss(); setTagPickerVisible(true); } },
    { input: ',', handler: () => { if (overlayOpen()) return; cycleField(-1); } },
    { input: '.', handler: () => { if (overlayOpen()) return; cycleField(1); } },
    // 学習日フィルター：R（Reviewed＝`review_logs.reviewedDate`）で ON/OFF、前日/翌日は日送り。
    // 日送りは**横方向の操作**なので、フィールド切替と同じく `,`/`.` と `H`/`L` の両方を受ける
    // （規約：横方向は `,`/`.` ＝ `←`/`→` ＝ `H`/`L` を同義にする）。
    // ⚠️ `⇧←`/`⇧→` は足さない：この画面の矢印は検索欄があるため **iPhone でしか登録していない**
    //    ので iPad で効かず不揃いになるうえ、⇧+矢印は「範囲選択」と強く結びついた操作のため。
    { input: 'r', handler: () => { if (overlayOpen()) return; openKindPicker(); } },
    { input: ',', modifierFlags: KeyCommand.keyModifierShift, handler: () => { if (overlayOpen()) return; stepDate(-1); } },
    { input: '.', modifierFlags: KeyCommand.keyModifierShift, handler: () => { if (overlayOpen()) return; stepDate(1); } },
    { input: 'h', modifierFlags: KeyCommand.keyModifierShift, handler: () => { if (overlayOpen()) return; stepDate(-1); } },
    { input: 'l', modifierFlags: KeyCommand.keyModifierShift, handler: () => { if (overlayOpen()) return; stepDate(1); } },
    { input: 'h', handler: () => { if (overlayOpen()) return; cycleField(-1); } },
    { input: 'l', handler: () => { if (overlayOpen()) return; cycleField(1); } },
    { input: 'j', handler: () => { if (overlayOpen()) return; moveResultFocus('next'); } },
    { input: 'k', handler: () => { if (overlayOpen()) return; moveResultFocus('prev'); } },
    // A は統計シートのトグル（表示中の A で閉じる）。他のオーバーレイ表示中は無効。
    { input: 'a', handler: () => {
        // ⚠️ カレンダー表示中も弾く：許すと統計シートと2枚同時になり、iOS は同じ VC から
        //    2枚目を提示できず**提示状態が固着して画面がタップを受け付けなくなる**。
        if (deckPickerVisible || tagPickerVisible || showSearchInfo || datePickerVisible) return;
        if (statsCardId !== null) { setStatsCardId(null); return; }
        if (isPro && focusedIndex !== null && results[focusedIndex]) setStatsCardId(results[focusedIndex].id);
    } },
    { input: 'p', handler: () => { if (overlayOpen()) return; openFocusedCard(); } },
    // ⇧Space＝フォーカス中のカードから閲覧（カード一覧・統計の「フォーカスから学習」と同じキー）。フォーカス無しは先頭から
    // Space＝先頭から閲覧（件数の行の「閲覧」ボタンと同じ。カード一覧の Space＝学習開始と同じ組）。
    //   検索欄にカーソルがあるときは入力欄が Space を消費するので発火しない（住み分け）。
    { input: ' ', handler: () => { if (overlayOpen()) return; browseFrom(0); } },
    { input: ' ', modifierFlags: KeyCommand.keyModifierShift, handler: () => { if (overlayOpen()) return; browseFrom(focusedIndex ?? 0); } },
    // B＝戻る（ホーム）。入力欄フォーカス中は TextInput が消費するため「カーソル無し時のみ」発火。
    { input: 'b', handler: () => { if (overlayOpen() || editingRef.current) return; router.back(); } },
    // ショートカット一覧（OK のみ）表示中は Return=OK で閉じる。他オーバーレイ表示中は無効。
    { input: KeyCommand.keyInputEnter, handler: () => { if (showShortcutsModal) { setShowShortcutsModal(false); return; } if (overlayOpen()) return; openFocusedCard(); } },
    // Delete＝検索文字クリア＆入力欄へカーソル（Backspace/前方Delete 両対応）。
    { input: KEY_DELETE_ANY, handler: () => { if (overlayOpen()) return; setQuery(''); inputRef.current?.focus(); } },
    // / ＝検索欄へカーソル（文字は消さず編集開始）。入力欄フォーカス中は TextInput が '/' を
    // 文字入力に消費するため発火せず、カーソル無し時だけ効く（住み分け）。
    { input: '/', handler: () => { if (overlayOpen()) return; inputRef.current?.focus(); } },
    // 矢印は iPhone のみ（上下＝J/K、左右＝,/.）。
    ...(((Platform as any).isPad ? [] : [
      { input: KeyCommand.keyInputDownArrow, handler: () => { if (overlayOpen()) return; moveResultFocus('next'); } },
      { input: KeyCommand.keyInputUpArrow, handler: () => { if (overlayOpen()) return; moveResultFocus('prev'); } },
      { input: KeyCommand.keyInputRightArrow, handler: () => { if (overlayOpen()) return; cycleField(1); } },
      { input: KeyCommand.keyInputLeftArrow, handler: () => { if (overlayOpen()) return; cycleField(-1); } },
    ]) as { input: string; handler: () => void }[]),
    {
      input: KeyCommand.keyInputEscape,
      handler: () => handleEscRef.current(),
    },
  // ピッカー/ショートカット一覧 表示中はメインのキー登録を外す（同じ j/k/Space 等の二重登録による
  // 多重発火・モーダル側スクロールキーとの相互削除を防ぐ。一覧の Esc 閉じは ShortcutsModal が担当）。
  ], !deckPickerVisible && !tagPickerVisible && !showShortcutsModal && !kindPickerVisible);

  // ⌘W = Esc と同じ（いちばん上を閉じる→戻る）。上のフックはピッカー表示中に外れるので、常時有効の別フックに置く
  //（外れている間は iPadOS がアプリの窓を閉じてしまう）。ピッカー表示中は handleEsc がピッカーへ委ねる＝何もしない。
  useKeyCommands([
    { input: 'w', modifierFlags: KeyCommand.keyModifierCommand, handler: () => handleEscRef.current() },
  ]);
  function handleEsc() {
    if (showShortcutsModal) { setShowShortcutsModal(false); return; }
    if (statsCardId !== null) { setStatsCardId(null); return; }
    // カレンダーは自前のキーを持たない（ネイティブの UI なのでキー操作を渡せない）ため
    // ここで閉じる。デッキ/タグのピッカーは自分で Esc を処理するので委ねる。
    if (datePickerVisible) { setDatePickerVisible(false); return; }
    if (deckPickerVisible || tagPickerVisible || kindPickerVisible) return; // ピッカー側の Esc に委ねる
    if (editingRef.current) { Keyboard.dismiss(); return; }
    router.back();
  }
  const handleEscRef = useLatestRef(handleEsc);

  // ?（Shift+/）= ショートカット一覧を開く／表示中は Esc・Return で閉じる（共通フック）。
  // 入力欄フォーカス中は TextInput が消費するため発火しない。
  useShortcutsToggleKeys(
    showShortcutsModal,
    () => { if (overlayOpen()) return; setShowShortcutsModal(true); },
    () => setShowShortcutsModal(false),
  );

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <Stack.Screen options={{ headerShown: false }} />
      {/* インラインカスタムヘッダー */}
      <View style={{ height: headerHeights.total, backgroundColor: theme.colors.chrome, ...headerHeights.bleed }}>
        <HeaderBottomLine />
        <View style={{
          position: 'absolute', ...headerHeights.row, bottom: 0, height: headerHeights.content,
          flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8,
        }}>
          <View style={{ position: 'absolute', left: 0, right: 0, alignItems: 'center' }}>
            <Text
              style={{ fontWeight: '600', fontSize: theme.fontSize.lg, color: theme.colors.text }}
              maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
            >
              {t('common.search')}
            </Text>
          </View>
          <HeaderBackButton onPress={() => router.back()} />
          <View style={{ flex: 1 }} />
          {keyboardShortcutsEnabled && (
            // ホームのショートカットアイコンとスタイルを完全に揃える（animation:'none' の
            // ホーム⇄検索切替でアイコン位置がズレて見えないよう、padding 方式・値も同一にする）
            <Pressable onPress={() => setShowShortcutsModal(true)} style={{ paddingLeft: 8, paddingRight: 8 + headerInset }} hitSlop={4}>
              <MaterialIcons name="keyboard" size={22} color={theme.colors.primary} />
            </Pressable>
          )}
        </View>
      </View>

      {/* 余白タップでフォーカス解除。Pressable をリスト（FlatList）の祖先に置くと、
          押せる要素のない場所からのドラッグでスクロールが始まらない不具合があるため、
          固定部（タイトル〜件数）とリスト内フッターに分けて配置する（統計参照）。 */}
      <Pressable onPress={dismissFocus}>
      {/* タイトル行: 「カード検索」＋フィルターアイコン */}
      <View style={styles.titleRow}>
        <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text
            style={[styles.titleText, { color: theme.colors.textSecondary, fontSize: theme.fontSize.lg }]}
            maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
          >
            {t('card.searchTitle')}
          </Text>
          <Pressable onPress={() => { blurIfNoShortcuts(); setInfoIsResults(false); setShowSearchInfo(true); }} hitSlop={8} accessibilityLabel={t('card.searchInfoLabel')}>
            <Ionicons name="information-circle-outline" size={Math.max(theme.fontSize.lg, 20)} color={theme.colors.textTertiary} />
          </Pressable>
        </View>
        <Pressable
          // 検索欄のカーソルを外してから開く（残すと入力欄がキーを受け取り、一覧の J/K・Return が効かない）
          onPress={() => { notePickerOpen(selectedDeckIds); Keyboard.dismiss(); inputRef.current?.blur(); setDeckPickerVisible(true); }}
          style={[
            styles.filterBtn,
            { borderColor: selectedDeckIds.length > 0 ? theme.colors.primary : themedFrameBorder(theme) },
            { paddingHorizontal: rs(8, 32) },
          ]}
          hitSlop={4}
        >
          <Ionicons
            name={selectedDeckIds.length > 0 ? 'albums' : 'albums-outline'}
            size={filterIconSize}
            color={selectedDeckIds.length > 0 ? theme.colors.primary : theme.colors.textSecondary}
          />
        </Pressable>
        <Pressable
          // 検索欄のカーソルを外してから開く（残すと入力欄がキーを受け取り、一覧の J/K・Return が効かない）
          onPress={() => { notePickerOpen(selectedTagIds); Keyboard.dismiss(); inputRef.current?.blur(); setTagPickerVisible(true); }}
          style={[
            styles.filterBtn,
            { borderColor: selectedTagIds.length > 0 ? theme.colors.primary : themedFrameBorder(theme) },
            { paddingHorizontal: rs(8, 32) },
          ]}
          hitSlop={4}
        >
          <Ionicons
            name={selectedTagIds.length > 0 ? 'pricetag' : 'pricetag-outline'}
            size={filterIconSize}
            color={selectedTagIds.length > 0 ? theme.colors.primary : theme.colors.textSecondary}
          />
        </Pressable>
        {/* 日付の絞り込み（065）。押すと種類の一覧（絞り込まない／学習した日／復習予定日／作成日）。
            選ぶと今日で ON。日を送るのは下のチップの ◀ ▶。 */}
        <Pressable
          onPress={openKindPicker}
          style={[
            styles.filterBtn,
            { borderColor: dateFilter !== null ? theme.colors.primary : themedFrameBorder(theme) },
            { paddingHorizontal: rs(8, 32) },
          ]}
          hitSlop={4}
          accessibilityLabel={t('card.searchDateLabel')}
        >
          <Ionicons
            name={dateFilter !== null ? 'calendar' : 'calendar-outline'}
            size={filterIconSize}
            color={dateFilter !== null ? theme.colors.primary : theme.colors.textSecondary}
          />
        </Pressable>
      </View>

      {/* 検索バー */}
      <View style={[styles.searchBar, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
        <Ionicons name="search-outline" size={18} color={theme.colors.textTertiary} />
        <TextInput
          ref={inputRef}
          style={[styles.input, { color: theme.colors.text, fontSize: theme.fontSize.md }]}
          maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
          placeholder={t('card.searchPlaceholder')}
          placeholderTextColor={theme.colors.textTertiary}
          value={query}
          onChangeText={setQuery}
          returnKeyType="search"
          clearButtonMode="never"
          onFocus={() => { editingRef.current = true; }}
          onBlur={() => { editingRef.current = false; }}
          onSubmitEditing={() => inputRef.current?.blur()}
          autoCorrect={false}
          autoCapitalize="none"
          // ⚠️ `keyboardAppearance` は指定しない（理由は store/theme.ts の注記）。アプリのテーマを
          // 指定すると、iOS ダーク＋アプリ ライトのときに長押し候補が背景=白・文字=白になって読めない。
        />
        {query.length > 0 && (
          <Pressable
            onPress={() => { setQuery(''); inputRef.current?.focus(); }}
            hitSlop={8}
            style={{ paddingLeft: 4 }}
            accessibilityLabel={t('common.clear')}
          >
            <Ionicons name="close-circle" size={theme.fontSize.xxl} color={theme.colors.textTertiary} />
          </Pressable>
        )}
      </View>

      {/* 検索対象フィールド */}
      <View style={[styles.fieldSelector, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
        {FIELD_OPTIONS.map(({ value, labelKey }) => {
          const active = searchField === value;
          return (
            <Pressable
              key={value}
              style={[styles.fieldOption, active && { backgroundColor: theme.colors.primary }]}
              onPress={() => { setSearchField(value); setLastSearchField(value); }}
            >
              <Text
                style={[
                  styles.fieldOptionText,
                  { fontSize: theme.fontSize.sm, color: active ? '#fff' : theme.colors.textSecondary },
                  active && { fontWeight: '700' },
                ]}
                maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
              >
                {t(labelKey)}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* アクティブフィルターチップ */}
      {hasFilter && (
        <View style={styles.chipRow}>
          {selectedDeckIds.map((id) => {
            const deck = deckMap[id];
            if (!deck) return null;
            return (
              <Pressable
                key={id}
                style={[styles.chip, { backgroundColor: theme.colors.surface, borderColor: theme.colors.primary }]}
                onPress={() => toggleDeck(id)}
              >
                <Ionicons name="albums-outline" size={13} color={theme.colors.primary} />
                <Text
                  style={[styles.chipText, { color: theme.colors.primary, fontSize: theme.fontSize.sm }]}
                  numberOfLines={1}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                >
                  {deck.name}
                </Text>
                <Ionicons name="close" size={14} color={theme.colors.primary} />
              </Pressable>
            );
          })}
          {selectedTagIds.map((id) => {
            const tag = tagMap[id];
            if (!tag) return null;
            return (
              <Pressable
                key={id}
                style={[styles.chip, { backgroundColor: theme.colors.surface, borderColor: resolveTagColor(tag.color, theme) }]}
                onPress={() => toggleTag(id)}
              >
                {tag.color ? (
                  <View style={[styles.tagDot, { backgroundColor: resolveTagColor(tag.color, theme) }]} />
                ) : (
                  <Ionicons name="pricetag-outline" size={13} color={theme.colors.primary} />
                )}
                <Text
                  style={[styles.chipText, { color: resolveTagColor(tag.color, theme), fontSize: theme.fontSize.sm }]}
                  numberOfLines={1}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                >
                  {tag.name}
                </Text>
                <Ionicons name="close" size={14} color={tag.color ?? theme.colors.primary} />
              </Pressable>
            );
          })}
          {/* 日付のチップ。種類（タップで種類の一覧）＋日送りの ◀ ▶＋右端の × で解除。
              学習した日・作成日は ▶ が今日で、復習予定日は ◀ が今日で止まる。
              ⚠️ 中身が5つあるので、ほかのチップの幅の上限（48%）を外す（外さないと ▶ や × が枠の外へはみ出した）。
              入りきらないときに縮むのは種類の名前だけ＝◀ 日付 ▶ × はいつも枠の中に残す。
              ⚠️ ▶ と × のあいだは縦線で区切り、× の押せる範囲を左へ広げない（隣どうしで押し間違えた）。
              ほかの部品どうしも ◀ ▶ の左右に余白を足して離し、押せる範囲（左右 5pt）が重ならないようにしてある。 */}
          {dateFilter !== null && (
            <View style={[styles.chip, styles.dateChip, { backgroundColor: theme.colors.surface, borderColor: theme.colors.primary }]}>
              <Pressable onPress={openKindPicker} hitSlop={{ top: 6, bottom: 6, left: 6, right: 5 }} style={styles.dateChipKind}>
                <Text
                  style={[styles.chipText, { color: theme.colors.primary, fontSize: theme.fontSize.sm, textDecorationLine: 'underline' }]}
                  numberOfLines={1}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                >
                  {t(SEARCH_DATE_KIND_LABEL_KEYS[dateFilter.kind])}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => stepDate(-1)}
                hitSlop={{ top: 6, bottom: 6, left: 5, right: 5 }}
                disabled={!canStepBack}
                style={[styles.dateChipFixed, styles.dateChipStep, !canStepBack && { opacity: 0.3 }]}
                accessibilityLabel={t('card.searchDatePrev')}
              >
                <Ionicons name="chevron-back" size={16} color={theme.colors.primary} />
              </Pressable>
              {/* 日付部分のタップでカレンダーを開く（◀▶ で届かない日を1発で指す）。 */}
              <Pressable onPress={() => setDatePickerVisible(true)} hitSlop={{ top: 6, bottom: 6, left: 5, right: 5 }} style={styles.dateChipFixed}>
                <Text
                  style={[styles.chipText, { color: theme.colors.primary, fontSize: theme.fontSize.sm, textDecorationLine: 'underline' }]}
                  numberOfLines={1}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                >
                  {dateFilterLabel}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => stepDate(1)}
                hitSlop={{ top: 6, bottom: 6, left: 5, right: 2 }}
                disabled={!canStepForward}
                style={[styles.dateChipFixed, styles.dateChipStep, !canStepForward && { opacity: 0.3 }]}
                accessibilityLabel={t('card.searchDateNext')}
              >
                <Ionicons name="chevron-forward" size={16} color={theme.colors.primary} />
              </Pressable>
              <View style={[styles.dateChipDivider, { height: theme.fontSize.sm, backgroundColor: theme.colors.textTertiary }]} />
              <Pressable
                onPress={() => setDateFilter(null)}
                hitSlop={{ top: 6, bottom: 6, left: 0, right: 6 }}
                style={styles.dateChipFixed}
              >
                <Ionicons name="close" size={14} color={theme.colors.primary} />
              </Pressable>
            </View>
          )}
        </View>
      )}

      {/* 見出し＋件数（スクロールしても常に見えるようリスト外に固定表示）。
          0件のときは「一致するカードはありません」が出るのでこの行ごと出さない。 */}
      {searched && results.length > 0 && (
        <View style={styles.resultCountRow}>
          <Text
            style={[styles.resultCount, { color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, flexShrink: 1 }]}
            maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
          >
            {results.length >= resultLimit
              ? t('card.searchResultCountMax', { count: resultLimit })
              : t('card.searchResultCount', { count: results.length })}
          </Text>
          <Pressable
            onPress={() => { blurIfNoShortcuts(); setInfoIsResults(true); setShowSearchInfo(true); }}
            hitSlop={8}
            accessibilityLabel={t('card.searchResultsInfoLabel')}
          >
            <Ionicons name="information-circle-outline" size={Math.max(theme.fontSize.md, 18)} color={theme.colors.textTertiary} />
          </Pressable>
          {/* 先頭から閲覧（右スワイプ／⇧Space の「ここから閲覧」の入口を目に見える形で置く）。
              ⚠️ 独立した段にしない＝キーボード表示中に結果の見える範囲を削り、0件⇄1件以上で段が出入りして一覧が跳ねる。
              件数の行は結果があるときだけ出るので、押しても何も起きない状態にならない。 */}
          <View style={{ flex: 1 }} />
          <Pressable
            onPress={() => browseFrom(0)}
            hitSlop={6}
            // 形は上部のデッキ/タグ/日付ボタン（filterBtn）と同じ。幅はそのボタン2つ分（間の gap 4 込み）に
            // 合わせる＝同じ式から出すので窓幅に一緒に追従し、iPad では自然に横長になる。
            // 右端は件数の行と上部の行の余白（16）が同じなので日付ボタンと縦にそろう。
            // minWidth＝文字が収まらない言語・文字サイズでは広がって切れない。
            style={({ pressed }) => [
              styles.filterBtn,
              styles.browseBtn,
              { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary, minWidth: 2 * (filterIconSize + 2 * rs(8, 32) + 2) + 4 },
              pressed && { opacity: 0.7 },
            ]}
            accessibilityRole="button"
          >
            <Ionicons name="eye" size={filterIconSize} color={theme.colors.primaryText} />
            <Text style={[styles.browseBtnText, { color: theme.colors.primaryText, fontSize: theme.fontSize.md }]} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
              {t('card.searchBrowse')}
            </Text>
          </Pressable>
        </View>
      )}

      </Pressable>

      {/* 結果 */}
      {searched && results.length === 0 ? (
        <Pressable style={styles.empty} onPress={dismissFocus}>
          <Text style={[styles.emptyText, { color: theme.colors.textTertiary, fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
            {t('card.searchNoResults')}
          </Text>
        </Pressable>
      ) : (
        <FlatList
          ref={listRef as any}
          style={{ flex: 1 }}
          data={results}
          keyExtractor={(item) => item.id}
          onViewableItemsChanged={jump.listProps.onViewableItemsChanged}
          viewabilityConfig={jump.listProps.viewabilityConfig}
          keyboardShouldPersistTaps="handled"
          // 結果をスクロールしたらキーボードを閉じる（iOS 標準の検索の挙動）。余白タップより
          // 確実で、「読もうとスクロールした瞬間に見える範囲が広がる」ので導線としても自然。
          keyboardDismissMode="on-drag"
          contentContainerStyle={[styles.list, { flexGrow: 1 }]}
          ListFooterComponent={<Pressable style={{ flexGrow: 1, minHeight: 120 }} onPress={dismissFocus} />}
          ListFooterComponentStyle={{ flexGrow: 1 }}
          // 仮想化でまだ作っていない行（K で末尾へ・J で末尾から先頭へ）は scrollToIndex が失敗するので、
          // だいたいの位置まで先に送ってから合わせ直す（カード一覧・ホームと同じ）。⚠️ 何もしないと、
          // フォーカスは移るのに画面が動かず無反応に見える
          onScrollToIndexFailed={(info) => {
            listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
            setTimeout(() => listRef.current?.scrollToIndex({ index: info.index, viewPosition: 0.5, animated: false }), 100);
          }}
          renderItem={({ item, index }) => {
            // 選択中のフィールドの面を出す（裏面/メモで検索したとき、何にヒットしたのかが
            // 一覧から読めるように。日付モードでは「昨日学習したカードの裏面を流し読み」になる）。
            const previewBlocks = resultsField === 'back' ? item.backContent
              : resultsField === 'memo' ? item.memoContent
                : item.frontContent;
            const preview = getCardPreview(previewBlocks, t('card.imageBlock'));
            const deckName = deckMap[item.deckId]?.name ?? '';
            return (
              <SwipeToDeleteRow onStudyFromHere={() => browseFrom(index)} studyIcon="eye" containerStyle={styles.resultRowSpacing}>
              <Pressable
                style={[styles.resultItem, { backgroundColor: theme.colors.surface, borderWidth: 2, borderColor: focusedIndex === index ? theme.colors.primary : 'transparent' }]}
                // タップしたカードにフォーカスしてから遷移する（カード一覧と同じ挙動。
                // ID ベース追跡なので、編集で updatedAt 順が変わっても戻り後に正しい行へ当たる）
                onPress={() => {
                  setFocusedIndex(index);
                  router.push({
                    pathname: '/deck/[id]/card/[cardId]/edit',
                    params: { id: item.deckId, cardId: item.id, ...(editTab ? { tab: editTab } : {}) },
                  });
                }}
              >
                <View style={styles.resultText}>
                  <Text
                    style={[styles.preview, { color: theme.colors.text, fontSize: theme.fontSize.md }]}
                    numberOfLines={2}
                    maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
                  >
                    {preview || t('card.noText')}
                  </Text>
                  <Text
                    style={[styles.deckName, { color: theme.colors.textTertiary, fontSize: theme.fontSize.sm }]}
                    maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
                  >
                    {deckName}
                  </Text>
                </View>
                <View style={[styles.cardActions, { gap: rs(8, 32) }]}>
                  {isPro && (
                    <Pressable onPress={() => { setFocusedIndex(index); setStatsCardId(item.id); }} hitSlop={8} style={{ padding: 4 }}>
                      <Ionicons name="analytics-sharp" size={theme.fontSize.xxl} color={theme.colors.primary} />
                    </Pressable>
                  )}
                  <Pressable
                    onPress={() => { setFocusedIndex(index); router.push({ pathname: '/deck/[id]/card/[cardId]/edit', params: { id: item.deckId, cardId: item.id, ...(editTab ? { tab: editTab } : {}) } }); }}
                    hitSlop={8}
                    style={{ padding: 4 }}
                  >
                    <Ionicons name="pencil-sharp" size={theme.fontSize.xxl} color={theme.colors.primary} />
                  </Pressable>
                </View>
              </Pressable>
              </SwipeToDeleteRow>
            );
          }}
        />
      )}
      <JumpPill visible={jump.visible} />

      {/* FAB: 戻る */}
      {!fabsInBand && (
        <BackFab style={styles.fab} onPress={() => router.back()} />
      )}

      {/* 学習日のカレンダー。**日付を選んだ時点で確定して閉じる**（カレンダーで日を押すのは
          それ自体が確定操作なので、[完了] を挟むと1タップ増えるだけ）。
          ⚠️ 未来の日付には学習記録が存在しえないので `maximumDate` で today に止める
          （チップの ▶ が今日で止まるのと同じ制限をピッカー側にも掛ける）。
          ⚠️ 色は `themeVariant` で渡す（`Appearance.setColorScheme()` は使わない方針）。 */}
      {/* 日付の種類（065） */}
      <SearchDateKindModal
        visible={kindPickerShown}
        value={dateFilter?.kind ?? null}
        onSelect={(kind) => { forgetAfterAlert(); selectDateKind(kind); }}
        onClose={() => setKindPickerVisible(false)}
        onDismiss={restoreAfterAlert}
      />

      <Modal visible={datePickerShown} transparent animationType="slide" onRequestClose={() => setDatePickerVisible(false)} onDismiss={restoreAfterAlert}>
        <Pressable style={[pickerStyles.overlay, bandAvoid]} onPress={() => setDatePickerVisible(false)}>
          <Pressable style={[pickerStyles.sheet, { backgroundColor: theme.colors.surface, paddingBottom: 16 }]} onPress={() => {}}>
            <Text style={[pickerStyles.title, { color: theme.colors.text, fontSize: theme.fontSize.lg }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
              {t(dateFilter ? SEARCH_DATE_KIND_LABEL_KEYS[dateFilter.kind] : 'card.searchStudiedDate')}
            </Text>
            <DateTimePicker
              value={dateFilterAsDate}
              mode="date"
              display="inline"
              // 種類ごとの範囲（学習した日・作成日＝今日まで／復習予定日＝今日から）＝チップの ◀ ▶ と同じ制限
              maximumDate={dateFilter?.kind === 'due' ? undefined : new Date()}
              minimumDate={dateFilter?.kind === 'due' ? new Date() : undefined}
              locale={i18n.language}
              themeVariant={theme.dark ? 'dark' : 'light'}
              onChange={(_, date) => {
                if (date) { forgetAfterAlert(); setDateFilter((cur) => (cur ? { ...cur, date: localDateStr(date) } : cur)); }
                setDatePickerVisible(false);
              }}
              style={{ marginHorizontal: 8 }}
            />
          </Pressable>
        </Pressable>
      </Modal>

      {/* デッキ絞り込みピッカー */}
      <DeckMultiSelectPickerModal
        visible={deckPickerVisible}
        allLabel={t('card.allDecks')}
        decks={decks}
        selectedIds={selectedDeckIds}
        onToggle={toggleDeck}
        onClearAll={() => setSelectedDeckIds([])}
        onClose={() => setDeckPickerVisible(false)}
        onDismiss={() => restoreAfterPicker(selectedDeckIds)}
      />

      {/* タグ絞り込みピッカー */}
      <MultiSelectPickerModal
        visible={tagPickerVisible}
        title={t('card.filterByTag')}
        allLabel={t('card.allTags')}
        items={tagPickerItems}
        selectedIds={selectedTagIds}
        onToggle={toggleTag}
        onClearAll={() => setSelectedTagIds([])}
        onClose={() => setTagPickerVisible(false)}
        onDismiss={() => restoreAfterPicker(selectedTagIds)}
      />

      <InfoModal
        visible={showSearchInfo}
        title={infoIsResults ? t('card.searchResults') : t('card.searchTitle')}
        message={<InfoContent text={t(infoIsResults ? 'card.searchResultsInfoMessage' : 'card.searchInfoMessage')} />}
        onClose={() => setShowSearchInfo(false)}
      />

      <CardStatsSheet cardId={statsCardId} onClose={() => setStatsCardId(null)} />

      <ShortcutsModal
        visible={showShortcutsModal}
        onClose={() => setShowShortcutsModal(false)}
        sections={localizeSections(SEARCH_SHORTCUT_SECTIONS, t)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  fab: {
    position: 'absolute',
    bottom: 32,
    left: 20,
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.2,
    shadowRadius: 6,
    elevation: 5,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 4,
    gap: 4,
  },
  titleText: {
    fontWeight: '700',
  },
  filterBtn: {
    borderRadius: 6,
    borderWidth: 1,
    paddingVertical: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginTop: 8,
    marginBottom: 16,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  input: { flex: 1 },
  fieldSelector: {
    flexDirection: 'row',
    marginHorizontal: 16,
    marginBottom: 8,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  fieldOption: {
    flex: 1,
    paddingVertical: 7,
    alignItems: 'center',
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 20,
    borderWidth: 1,
    maxWidth: '48%',
  },
  chipText: {
    fontWeight: '600',
    flexShrink: 1,
  },
  dateChip: { maxWidth: '100%' },
  dateChipKind: { flexShrink: 1 },
  dateChipFixed: { flexShrink: 0 },
  // ◀ ▶ の左右に足す余白＝隣（種類・日付）との間を 5→12pt に。押せる範囲は左右 5pt までにして重ねない。
  dateChipStep: { marginHorizontal: 7 },
  dateChipDivider: { width: StyleSheet.hairlineWidth * 2, marginHorizontal: 4 },
  tagDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    flexShrink: 0,
  },
  list: { paddingTop: 8, paddingBottom: 32 },
  // デッキ一覧・カード一覧と統一したカードスタイル（surface 背景・角丸・影・行間マージン）
  resultItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 12,
    borderRadius: 10,
    ...SHADOW.subtle,
  },
  // 行の外側の余白はスワイプ領域の外に置く（カードに付けるとアクションがカード枠からずれる＝SwipeToDeleteRow の約束）
  resultRowSpacing: {
    marginHorizontal: 16,
    marginBottom: 8,
  },
  cardActions: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  resultCountRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginHorizontal: 16, marginTop: 8, marginBottom: 8 },
  resultCount: {},
  browseBtn: { flexDirection: 'row', gap: 4, paddingHorizontal: 8 },
  browseBtnText: { fontWeight: '700' },
  resultText: { flex: 1, gap: 2 },
  preview: { fontWeight: '500' },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  emptyText: {},
  deckName: {},
  fieldOptionText: {},
});
