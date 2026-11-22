import { Ionicons, MaterialIcons } from '@expo/vector-icons';
import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { constants as KeyCommand } from 'react-native-key-command';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BackFab, HeaderBackButton } from '@/components/GlassBackButton';
import { HEADER_BUTTON_HIT_SLOP, HeaderTapToTop } from '@/components/HeaderTapToTop';
import { ArchivePill, useArchivePill } from '@/components/ArchivePill';
import { ConfirmDeleteModal } from '@/components/ConfirmDeleteModal';
import { ConfirmModal, type ModalAction } from '@/components/ConfirmModal';
import { DeckIcon } from '@/components/DeckIcon';
import { DeckPickerModal } from '@/components/DeckPickerModal';
import { EmptyState } from '@/components/EmptyState';
import { InfoContent } from '@/components/InfoContent';
import { InfoModal } from '@/components/InfoModal';
import { SwipeToDeleteRow } from '@/components/SwipeToDeleteRow';
import { localizeSections, ShortcutsModal } from '@/components/study/ShortcutsModal';
import { HeaderBottomLine } from '@/components/HeaderBottomLine';
import { BandSelectionBar, useBandFabs } from '@/components/BandFabs';
import { getCardPreview } from '@/lib/cardPreview';
import { createDeck, getAllDecks } from '@/lib/database/decks';
import {
  deleteTrashPermanently,
  getTrashDeckState,
  listTrash,
  purgeExpiredTrash,
  restoreFromTrash,
  type TrashItem,
  type TrashRestoreRequest,
} from '@/lib/database/trash';
import { MAX_FONT_MULTIPLIER, SHADOW, useTheme } from '@/lib/theme';
import { useBlockMetrics } from '@/lib/blockMetrics';
import { KEY_DELETE_ANY, useKeyCommands } from '@/lib/useKeyCommands';
import { useLockedHeaderHeights } from '@/lib/useLockedTopInset';
import { useSafeScrollsToTop } from '@/lib/useSafeScrollsToTop';
import { useListNavigation } from '@/hooks/useListNavigation';
import { useDeckStore } from '@/store/decks';
import { useSettingsStore } from '@/store/settings';
import { useSyncStore } from '@/store/sync';
import type { Block, Deck } from '@/types';

type TrashTab = 'decks' | 'cards';

const DAY_MS = 24 * 60 * 60 * 1000;

const TRASH_SHORTCUT_SECTIONS = [
  { titleKey: 'shortcut.catDisplay', items: [
    { key: '1 / 2', descKey: 'shortcut.switchArchiveTab' },
    { key: 'S',     descKey: 'shortcut.toggleSelect' },
  ] },
  { titleKey: 'shortcut.catFocus', items: [
    { key: 'J / K',  descKey: 'shortcut.focusNextPrev' },
    { key: 'R',      descKey: 'shortcut.restoreFromTrash' },
    { key: 'Delete', descKey: 'shortcut.deletePermanently' },
  ] },
  { titleKey: 'shortcut.catNavigate', items: [
    { key: 'B',      descKey: 'shortcut.back' },
  ] },
  { titleKey: 'shortcut.catOther', items: [
    { key: 'ESC', descKey: 'shortcut.escCloseWindow' },
    { key: '?',   descKey: 'shortcut.showShortcuts' },
  ] },
];

const TRASH_SELECTION_SHORTCUT_SECTIONS = [
  { titleKey: 'shortcut.catDisplay', items: [
    { key: 'S', descKey: 'shortcut.exitSelect' },
  ] },
  { titleKey: 'shortcut.catFocus', items: [
    { key: 'J / K',  descKey: 'shortcut.focusNextPrev' },
    { key: 'Space',  descKey: 'shortcut.toggleCheck' },
  ] },
  { titleKey: 'shortcut.catSelected', items: [
    { key: 'A',      descKey: 'shortcut.selectAll' },
    { key: 'R',      descKey: 'shortcut.restoreFromTrash' },
    { key: 'Delete', descKey: 'shortcut.deletePermanently' },
  ] },
  { titleKey: 'shortcut.catOther', items: [
    { key: 'ESC', descKey: 'shortcut.escCloseWindow' },
    { key: '?',   descKey: 'shortcut.showShortcuts' },
  ] },
];

function cardPreviewOf(item: TrashItem, imageLabel: string): string {
  try {
    return getCardPreview(JSON.parse(item.display.frontContent ?? '[]') as Block[], imageLabel).replace(/\n/g, ' ');
  } catch {
    return '';
  }
}

function daysLeft(item: TrashItem, now: number): number {
  return Math.max(1, Math.ceil((Date.parse(item.expiresAt) - now) / DAY_MS));
}

/** 戻す先を選ぶシートに渡す中身（どのカードを・選んだ後に一緒に戻すもの） */
type PickerState = { cards: TrashItem[]; base: TrashRestoreRequest[]; initialName: string };
type ConfirmState = { message: string; actions: ModalAction[] };

/**
 * ゴミ箱（067）。削除したデッキ／カードを7日間保管し、戻す・完全に削除する。
 * 作りはアーカイブ一覧（042）と同じ＝[デッキ N][カード M] の2タブ・選択モード・左スワイプ［戻す］［完全に削除］。
 *
 * - 中身は一覧のデータではない＝開けない（行のタップ・Return では何もしない＝押し間違いで戻さない）。
 * - 開くたびに期限切れを掃除してから読む（docs/067 の E）。
 * - カードの元のデッキが無いとき（B）：ゴミ箱にあれば［デッキも戻す］／［別のデッキを選ぶ］、
 *   もう無ければ戻す先を選ぶ（新規作成の名前に元のデッキ名）。
 */
export default function TrashScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const { t } = useTranslation();
  const theme = useTheme();
  const headerHeights = useLockedHeaderHeights();
  const lastFocusTimeRef = useRef(0);
  const insets = useSafeAreaInsets();
  const { width: screenWidth } = useWindowDimensions();
  const bm = useBlockMetrics();
  const { decks, setDecks, addDeck } = useDeckStore();
  const { keyboardShortcutsEnabled } = useSettingsStore();
  const dataRevision = useSyncStore((s) => s.dataRevision);

  const [tab, setTab] = useState<TrashTab>('decks');
  const [trashDecks, setTrashDecks] = useState<TrashItem[]>([]);
  const [trashCards, setTrashCards] = useState<TrashItem[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [selectionMode, setSelectionMode] = useState(false);
  const goBack = () => { if (Date.now() - lastFocusTimeRef.current >= 350) router.back(); };
  const fabsInBand = useBandFabs({ selectionMode, onBack: goBack });
  const scrollsToTopArmed = useSafeScrollsToTop();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isProcessing, setIsProcessing] = useState(false);
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  const [showInfoModal, setShowInfoModal] = useState(false);
  // ⓘ を開いた時点の選択モード（閉じるフェード中にモードが変わっても中身が入れ替わらないように）
  const [infoIsSelect, setInfoIsSelect] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleteModalMessage, setDeleteModalMessage] = useState('');
  const pendingDeleteRef = useRef<string[] | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  // 確認を閉じ切ってから次のシートを開く（RN Modal を同時に出し入れしない＝CLAUDE.md）
  const afterConfirmRef = useRef<(() => void) | null>(null);
  const [picker, setPicker] = useState<PickerState | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const { archivePill, showArchivePill } = useArchivePill();

  const items = tab === 'decks' ? trashDecks : trashCards;
  const { focusedIndex, setFocusedIndex, listRef, moveFocus } = useListNavigation(items, (item) => item.id);
  const scrollToTopFromHeader = () => listRef.current?.scrollToOffset({ offset: 0, animated: true });

  const reload = useCallback(() => {
    purgeExpiredTrash(db)
      .catch(() => 0)
      .then(() => listTrash(db))
      .then((all) => {
        setNow(Date.now());
        setTrashDecks(all.filter((i) => i.kind === 'deck'));
        setTrashCards(all.filter((i) => i.kind === 'card'));
      })
      .catch(() => {});
  }, [db]);

  useFocusEffect(
    useCallback(() => {
      lastFocusTimeRef.current = Date.now();
      reload();
    }, [reload])
  );

  useEffect(() => {
    if (dataRevision === 0) return;
    reload();
  }, [dataRevision, reload]);

  function switchTab(next: TrashTab) {
    if (next === tab) return;
    setTab(next);
    setSelectedIds(new Set());
    setFocusedIndex(null);
  }
  function cycleTab() {
    if (selectionMode) return;
    switchTab(tab === 'decks' ? 'cards' : 'decks');
  }
  function enterSelectionMode() {
    setSelectionMode(true);
    setSelectedIds(new Set());
  }
  function exitSelectionMode() {
    setSelectionMode(false);
    setSelectedIds(new Set());
  }
  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function toggleSelectAll() {
    if (selectedIds.size === items.length) setSelectedIds(new Set());
    else setSelectedIds(new Set(items.map((i) => i.id)));
  }
  function targets(): TrashItem[] {
    if (selectionMode) return items.filter((i) => selectedIds.has(i.id));
    return focusedIndex !== null && items[focusedIndex] ? [items[focusedIndex]] : [];
  }

  // ---- 戻す（B・C）----
  async function runRestore(requests: TrashRestoreRequest[]) {
    if (requests.length === 0) return;
    setIsProcessing(true);
    try {
      const result = await restoreFromTrash(db, requests);
      await getAllDecks(db).then(setDecks).catch(() => {});
      exitSelectionMode();
      reload();
      if (result.skippedCards > 0) setInfo(t('trash.restoreSkipped', { count: result.skippedCards }));
      else showArchivePill(false);
    } catch {
      // 戻す先のデッキが別の操作で消えたなど（何も書かれていない）
      setInfo(t('trash.restoreFailed'));
      reload();
    } finally {
      setIsProcessing(false);
    }
  }

  function openPicker(cards: TrashItem[], base: TrashRestoreRequest[]) {
    const names = new Set(cards.map((c) => c.deckName ?? ''));
    setPicker({ cards, base, initialName: names.size === 1 ? [...names][0] : '' });
  }

  async function startRestore(list: TrashItem[]) {
    if (list.length === 0 || isProcessing) return;
    const deckItems = list.filter((i) => i.kind === 'deck');
    const restoringDeckIds = new Set(deckItems.map((d) => d.itemId));
    const base: TrashRestoreRequest[] = deckItems.map((d) => ({ trashId: d.id }));
    const inTrash: { card: TrashItem; deckTrashId: string }[] = [];
    const gone: TrashItem[] = [];
    for (const card of list.filter((i) => i.kind === 'card')) {
      const state = card.deckId && restoringDeckIds.has(card.deckId)
        ? { state: 'live' as const }
        : await getTrashDeckState(db, card.deckId);
      if (state.state === 'live') base.push({ trashId: card.id });
      else if (state.state === 'trash') inTrash.push({ card, deckTrashId: state.trashId });
      else gone.push(card);
    }
    if (inTrash.length === 0 && gone.length === 0) {
      await runRestore(base);
      return;
    }
    if (inTrash.length === 0) {
      // 元のデッキがもう無いカードだけ＝確認を挟まず戻す先を選ぶ
      openPicker(gone, base);
      return;
    }
    const missing = inTrash.length + gone.length;
    const single = list.length === 1;
    const withDeck = () => {
      const deckTrashIds = Array.from(new Set(inTrash.map((x) => x.deckTrashId)));
      const requests = [...base, ...deckTrashIds.map((id) => ({ trashId: id })), ...inTrash.map((x) => ({ trashId: x.card.id }))];
      if (gone.length > 0) openPicker(gone, requests);
      else runRestore(requests);
    };
    const chooseDeck = () => openPicker([...inTrash.map((x) => x.card), ...gone], base);
    setConfirm({
      message: single
        ? t('trash.deckInTrash', { name: inTrash[0].card.deckName ?? '' })
        : t('trash.missingDecks', { count: missing }),
      actions: [
        { label: t('trash.restoreWithDeck'), onPress: () => { afterConfirmRef.current = withDeck; setConfirm(null); } },
        { label: t('trash.chooseDeck'), secondary: true, onPress: () => { afterConfirmRef.current = chooseDeck; setConfirm(null); } },
      ],
    });
  }

  function restoreTargets() {
    const list = targets();
    if (list.length === 0) return;
    startRestore(list);
  }

  // ---- 完全に削除（非可逆。件数を明示した確認を必ず挟む）----
  function confirmDelete(list: TrashItem[]) {
    if (list.length === 0 || isProcessing) return;
    let message: string;
    if (list.length === 1) {
      const item = list[0];
      const name = item.kind === 'deck'
        ? (item.display.name ?? '')
        : (cardPreviewOf(item, t('card.imageBlock')) || t('card.noText'));
      const short = name.length > 20 ? name.slice(0, 20) + '…' : name;
      message = t(item.kind === 'deck' ? 'trash.deleteDeckConfirm' : 'trash.deleteConfirm', { name: short });
    } else {
      message = t('trash.deleteSelectedConfirm', { count: list.length });
    }
    pendingDeleteRef.current = list.map((i) => i.id);
    setDeleteModalMessage(message);
    setShowDeleteModal(true);
  }
  async function handleDeleteConfirm() {
    setShowDeleteModal(false);
    const ids = pendingDeleteRef.current;
    pendingDeleteRef.current = null;
    if (!ids || isProcessing) return;
    setIsProcessing(true);
    try {
      await deleteTrashPermanently(db, ids);
      exitSelectionMode();
      reload();
    } finally {
      setIsProcessing(false);
    }
  }

  // ---- キーボード（034）----
  const overlayOpen = showShortcutsModal || picker !== null;
  useKeyCommands([
    { input: 'j', handler: () => moveFocus('next') },
    { input: 'k', handler: () => moveFocus('prev') },
    { input: KeyCommand.keyInputUpArrow, handler: () => moveFocus('prev') },
    { input: KeyCommand.keyInputDownArrow, handler: () => moveFocus('next') },
    {
      input: ' ',
      handler: () => {
        if (selectionMode && focusedIndex !== null && items[focusedIndex]) toggleSelect(items[focusedIndex].id);
      },
    },
    { input: 'a', handler: () => { if (selectionMode) toggleSelectAll(); } },
    { input: 'a', modifierFlags: KeyCommand.keyModifierCommand, handler: () => { if (selectionMode) toggleSelectAll(); } },
    // R＝戻す（Restore）。選択モード＝選択分／通常＝フォーカス行
    { input: 'r', handler: restoreTargets },
    { input: KEY_DELETE_ANY, handler: () => confirmDelete(targets()) },
    { input: 's', handler: () => { if (selectionMode) exitSelectionMode(); else if (items.length > 0) enterSelectionMode(); } },
    { input: '1', handler: () => { if (!selectionMode) switchTab('decks'); } },
    { input: '2', handler: () => { if (!selectionMode) switchTab('cards'); } },
    { input: ',', handler: cycleTab },
    { input: '.', handler: cycleTab },
    { input: 'h', handler: cycleTab },
    { input: 'l', handler: cycleTab },
    { input: KeyCommand.keyInputLeftArrow, handler: cycleTab },
    { input: KeyCommand.keyInputRightArrow, handler: cycleTab },
    { input: 'b', handler: () => { if (!selectionMode) router.back(); } },
    { input: '/', modifierFlags: KeyCommand.keyModifierShift, handler: () => setShowShortcutsModal((v) => !v) },
  ], !overlayOpen);

  // ESC は常時有効：ショートカット一覧 → 選択モード解除 → 戻る（戻す先のシートは自前で Esc を持つ）
  useKeyCommands([
    {
      input: KeyCommand.keyInputEscape,
      closeWindowAlias: true,
      handler: () => {
        if (picker) return;
        if (showShortcutsModal) { setShowShortcutsModal(false); return; }
        if (selectionMode) { exitSelectionMode(); return; }
        router.back();
      },
    },
  ]);

  useKeyCommands([
    { input: KeyCommand.keyInputEnter, handler: () => setShowShortcutsModal(false) },
  ], showShortcutsModal);

  const blockWidth = bm.blockWidth;
  const blockPadH = bm.padH;
  const tabLabelFontSize = bm.labelSize([t('archive.decks'), t('archive.cards')]);
  const filterBlockMinHeight = bm.minHeightFor(tabLabelFontSize);
  const tabBlockMaxDigits = Math.max(String(trashDecks.length).length, String(trashCards.length).length);
  const tabValueFontSize = bm.valueSize(tabBlockMaxDigits);

  const renderTabBlock = (key: TrashTab, count: number, label: string) => (
    <Pressable
      style={[
        styles.statItem,
        { backgroundColor: theme.colors.surface, width: blockWidth, minHeight: filterBlockMinHeight, paddingHorizontal: blockPadH },
        tab === key && { margin: 0, borderWidth: 2, borderColor: theme.colors.primary },
        selectionMode && { opacity: 0.5 },
      ]}
      onPress={() => { if (!selectionMode) switchTab(key); }}
    >
      <Text
        numberOfLines={1}
        allowFontScaling={false}
        style={[styles.statValue, { color: tab === key ? theme.colors.primary : theme.colors.text, fontSize: tabValueFontSize }]}
      >
        {count}
      </Text>
      <Text numberOfLines={1} allowFontScaling={false} style={[styles.statLabel, { color: theme.colors.textSecondary, fontSize: tabLabelFontSize }]}>
        {label}
      </Text>
    </Pressable>
  );

  const renderRow = ({ item, index }: { item: TrashItem; index: number }) => {
    const isFocused = focusedIndex === index;
    const isSelected = selectedIds.has(item.id);
    const isDeck = item.kind === 'deck';
    const label = isDeck
      ? (item.display.name ?? '')
      : (cardPreviewOf(item, t('card.imageBlock')) || t('card.noText'));
    // 残り日数は右端に数字だけ（デッキ名が長くても切れないように・説明は ⓘ）
    const left = t('trash.daysLeft', { count: daysLeft(item, now) });
    const sub = isDeck
      ? t('common.cardsCount', { count: item.cardCount })
      : (item.deckName ?? '');
    return (
      <SwipeToDeleteRow
        enabled={!selectionMode}
        onDelete={() => confirmDelete([item])}
        // archived＝↩︎ のアイコン（アーカイブ一覧の解除と同じ形）＝ここでは「戻す」
        onArchive={() => startRestore([item])}
        archived
        containerStyle={styles.rowSpacing}
      >
        <Pressable
          style={[
            styles.row,
            { backgroundColor: theme.colors.surface },
            selectionMode && isSelected && { backgroundColor: theme.colors.selectedRow },
            isFocused && { borderWidth: 2, borderColor: theme.colors.primary },
          ]}
          onPress={() => {
            setFocusedIndex(index);
            if (selectionMode) toggleSelect(item.id);
          }}
        >
          {selectionMode && (
            <Ionicons
              name={isSelected ? 'checkmark-circle' : 'ellipse-outline'}
              size={22}
              color={isSelected ? theme.colors.primary : theme.colors.iconSubtle}
            />
          )}
          {isDeck && !!item.display.iconName && (
            <DeckIcon iconName={item.display.iconName} colorHex={item.display.colorHex ?? null} />
          )}
          <View style={{ flex: 1, gap: 2 }}>
            <Text
              style={{ color: theme.colors.text, fontSize: theme.fontSize.lg }}
              numberOfLines={2}
              maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
            >
              {label}
            </Text>
            {!!sub && <Text
              style={{ color: theme.colors.textTertiary, fontSize: theme.fontSize.sm }}
              numberOfLines={1}
              maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}
            >
              {sub}
            </Text>}
          </View>
          <Text
            style={{ color: theme.colors.primary, fontSize: theme.fontSize.md, fontWeight: '600' }}
            numberOfLines={1}
            maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}
          >
            {left}
          </Text>
        </Pressable>
      </SwipeToDeleteRow>
    );
  };

  const restoreDisabled = selectedIds.size === 0 || isProcessing;

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <Stack.Screen options={{ headerShown: false }} />
      <HeaderTapToTop onPress={scrollToTopFromHeader} style={{ height: headerHeights.total, backgroundColor: theme.colors.chrome, ...headerHeights.bleed }}>
        <HeaderBottomLine />
        <View style={{
          position: 'absolute', ...headerHeights.row, bottom: 0, height: headerHeights.content,
          flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8,
        }}>
          <View style={{ position: 'absolute', left: 0, right: 0, paddingHorizontal: 56, alignItems: 'center', pointerEvents: 'box-none' }}>
            <Pressable
              onPress={keyboardShortcutsEnabled ? () => setShowShortcutsModal(true) : scrollToTopFromHeader}
              hitSlop={HEADER_BUTTON_HIT_SLOP}
              style={{ maxWidth: '100%', alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 4 }}
            >
              <Text
                style={{ color: theme.colors.text, fontSize: theme.fontSize.lg, fontWeight: '600', flexShrink: 1, maxWidth: screenWidth * 0.46 }}
                numberOfLines={1}
                maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
              >
                {selectionMode ? t('shortcut.selectMode') : t('trash.title')}
              </Text>
              {keyboardShortcutsEnabled && (
                <MaterialIcons name="keyboard" size={20} color={theme.colors.primary} />
              )}
            </Pressable>
          </View>
          <HeaderBackButton onPress={goBack} />
          <View style={{ flex: 1 }} />
          {items.length > 0 ? (
            <Pressable
              onPress={selectionMode ? exitSelectionMode : enterSelectionMode}
              style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' }}
              hitSlop={4}
              accessibilityLabel={t('card.select')}
            >
              <Ionicons name={selectionMode ? 'close' : 'checkbox-outline'} size={26} color={theme.colors.primary} />
            </Pressable>
          ) : (
            <View style={{ width: 36 }} />
          )}
        </View>
      </HeaderTapToTop>

      <View style={{ flex: 1 }}>
        <Pressable style={styles.tabRow} onPress={() => setFocusedIndex(null)}>
          {renderTabBlock('decks', trashDecks.length, t('archive.decks'))}
          {renderTabBlock('cards', trashCards.length, t('archive.cards'))}
        </Pressable>

        <Pressable style={styles.sectionTitleRow} onPress={() => setFocusedIndex(null)}>
          <Text
            style={[styles.sectionTitle, { color: theme.colors.textSecondary, fontSize: theme.fontSize.lg, flexShrink: 1 }]}
            numberOfLines={1}
            maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
          >
            {selectionMode
              ? (tab === 'decks' ? t('deck.selectHint') : t('card.selectHint'))
              : (tab === 'decks' ? t('archive.deckListTitle') : t('archive.cardListTitle'))}
          </Text>
          <Pressable
            onPress={() => { setInfoIsSelect(selectionMode); setShowInfoModal(true); }}
            hitSlop={8}
            accessibilityLabel={selectionMode ? t('archive.selectInfoLabel') : t('archive.listInfoLabel')}
          >
            <Ionicons name="information-circle-outline" size={Math.max(theme.fontSize.lg, 20)} color={theme.colors.textTertiary} />
          </Pressable>
        </Pressable>

        {items.length === 0 ? (
          <Pressable style={styles.empty} onPress={() => setFocusedIndex(null)}>
            <EmptyState
              icon="trash-outline"
              title={tab === 'decks' ? t('trash.noDecks') : t('trash.noCards')}
              subtitle={t('trash.emptySub')}
            />
          </Pressable>
        ) : (
          <FlatList
            ref={listRef}
            data={items}
            keyExtractor={(item) => item.id}
            renderItem={renderRow}
            contentContainerStyle={styles.list}
            contentInsetAdjustmentBehavior="never"
            automaticallyAdjustContentInsets={false}
            automaticallyAdjustsScrollIndicatorInsets={false}
            scrollsToTop={scrollsToTopArmed}
            onScrollToIndexFailed={(info) => {
              (listRef.current as any)?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
              setTimeout(() => (listRef.current as any)?.scrollToIndex({ index: info.index, viewPosition: 0.5, animated: false }), 100);
            }}
            ListFooterComponent={<Pressable style={{ height: 120 }} onPress={() => setFocusedIndex(null)} />}
          />
        )}
      </View>

      {!selectionMode && !fabsInBand && (
        <BackFab
          style={[styles.fab, { left: 20, bottom: Math.max(insets.bottom, 16) + 16 }]}
          onPress={goBack}
          hitSlop={6}
        />
      )}

      {selectionMode && fabsInBand && (
        <BandSelectionBar
          allSelected={items.length > 0 && selectedIds.size === items.length}
          onToggleAll={toggleSelectAll}
          count={selectedIds.size}
          actions={[
            { icon: 'arrow-undo-outline', onPress: restoreTargets, disabled: restoreDisabled, label: t('trash.restore') },
            { icon: 'trash-outline', onPress: () => confirmDelete(targets()), disabled: restoreDisabled, label: t('trash.deletePermanently'), danger: true },
          ]}
        />
      )}
      {selectionMode && !fabsInBand && (
        <View style={[styles.selectionBar, { backgroundColor: theme.colors.surface, borderTopColor: theme.colors.border }]}>
          <Pressable onPress={toggleSelectAll} style={[styles.selIconBtn, { backgroundColor: theme.colors.primary }]} accessibilityLabel={t('card.selectAll')}>
            <Ionicons
              name={items.length > 0 && selectedIds.size === items.length ? 'checkmark-circle' : 'checkmark-circle-outline'}
              size={22}
              color="#FFF"
            />
          </Pressable>
          <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.md, fontWeight: '600' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
            {t('card.selectedCount', { count: selectedIds.size })}
          </Text>
          <View style={styles.selectionActions}>
            <Pressable
              style={[styles.selIconBtn, { backgroundColor: theme.colors.primary }, restoreDisabled && { opacity: 0.4 }]}
              onPress={restoreTargets}
              disabled={restoreDisabled}
              accessibilityLabel={t('trash.restore')}
            >
              <Ionicons name="arrow-undo-outline" size={22} color="#FFF" />
            </Pressable>
            <Pressable
              style={[styles.selIconBtn, { backgroundColor: theme.colors.danger }, restoreDisabled && { opacity: 0.4 }]}
              onPress={() => confirmDelete(targets())}
              disabled={restoreDisabled}
              accessibilityLabel={t('trash.deletePermanently')}
            >
              <Ionicons name="trash-outline" size={22} color="#FFF" />
            </Pressable>
          </View>
        </View>
      )}

      <ShortcutsModal
        visible={showShortcutsModal}
        onClose={() => setShowShortcutsModal(false)}
        subtitle={selectionMode ? t('shortcut.selectMode') : t('shortcut.normalMode')}
        sections={localizeSections(selectionMode ? TRASH_SELECTION_SHORTCUT_SECTIONS : TRASH_SHORTCUT_SECTIONS, t)}
      />
      <InfoModal
        visible={showInfoModal}
        title={infoIsSelect ? t('card.selectHint') : t('trash.title')}
        message={<InfoContent text={t(infoIsSelect ? 'trash.selectInfoMessage' : 'trash.listInfoMessage')} />}
        onClose={() => setShowInfoModal(false)}
      />
      <InfoModal visible={info !== null} message={info ?? ''} onClose={() => setInfo(null)} />
      <ConfirmModal
        visible={confirm !== null}
        message={confirm?.message ?? ''}
        actions={confirm?.actions ?? []}
        onClose={() => { afterConfirmRef.current = null; setConfirm(null); }}
        onDismissed={() => { const next = afterConfirmRef.current; afterConfirmRef.current = null; next?.(); }}
      />
      <DeckPickerModal
        visible={picker !== null}
        title={t('trash.chooseDeckTitle', { count: picker?.cards.length ?? 0 })}
        decks={decks}
        initialNewName={picker?.initialName}
        onSelect={(deck: Deck) => {
          const p = picker;
          setPicker(null);
          if (!p) return;
          runRestore([...p.base, ...p.cards.map((c) => ({ trashId: c.id, targetDeckId: deck.id }))]);
        }}
        onClose={() => setPicker(null)}
        onCreateDeck={async (name) => {
          const deck = await createDeck(db, { name, description: '', language: 'ja' });
          addDeck(deck);
          return deck;
        }}
      />
      <ConfirmDeleteModal
        visible={showDeleteModal}
        message={deleteModalMessage}
        onConfirm={handleDeleteConfirm}
        onClose={() => { setShowDeleteModal(false); pendingDeleteRef.current = null; }}
      />
      <ArchivePill archived={archivePill} message={t('trash.restoredPill')} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  list: { paddingBottom: 96 },
  tabRow: { flexDirection: 'row', gap: 4, marginHorizontal: 18, paddingTop: 16, paddingBottom: 4 },
  sectionTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 20, paddingTop: 14, paddingBottom: 8 },
  sectionTitle: { fontWeight: '700' },
  fab: {
    position: 'absolute',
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
  statItem: {
    borderRadius: 12,
    paddingVertical: 16,
    alignItems: 'center',
    justifyContent: 'center',
    margin: 2,
    ...SHADOW.card,
  },
  statValue: { fontWeight: '700' },
  statLabel: { marginTop: 2, textAlign: 'center', fontWeight: '600' },
  row: {
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    ...SHADOW.subtle,
  },
  rowSpacing: { marginHorizontal: 20, marginBottom: 8 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  selectionBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 36,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  selectionActions: { flexDirection: 'row', gap: 8 },
  selIconBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
});
