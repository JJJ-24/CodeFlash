import { Ionicons } from '@expo/vector-icons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { constants as KeyCommand } from 'react-native-key-command';
import { useTranslation } from 'react-i18next';

import { HeaderGlassButton } from '@/components/GlassBackButton';
import { DeckIcon } from '@/components/DeckIcon';
import { sortDecks } from '@/lib/sortDecks';
import { useKeyCommands } from '@/lib/useKeyCommands';
import { DoneFocusRing } from '@/hooks/useMultiSelectKeys';
import { useTheme, MAX_FONT_MULTIPLIER } from '@/lib/theme';
import { useSettingsStore } from '@/store/settings';
import type { Deck } from '@/types';
import { useBandAvoidingStyle } from '@/components/HorizontalSafeAreaLayout';
import { usePickerSheetBottom } from '@/components/MultiSelectPickerModal';
import { isRemoteKeyboardEvent } from '@/lib/keyboardEvent';
import { PickerFocusRing } from '@/components/settings/pickerRow';

interface Props {
  visible: boolean;
  title: string;
  decks: Deck[];
  onSelect: (deck: Deck) => void;
  onClose: () => void;
  showCardCount?: boolean;
  emptyMessage?: string;
  /** 渡された場合「+ 新規作成」行を表示。作成された Deck を返すと自動的に onSelect が呼ばれる */
  onCreateDeck?: (name: string) => Promise<Deck>;
  /** 067：新規作成を始めたときに名前の欄へ最初から入れる値（ゴミ箱から戻す先＝元のデッキ名）。省略＝空 */
  initialNewName?: string;
}

export function DeckPickerModal({ visible, title, decks, onSelect, onClose, showCardCount = false, emptyMessage, onCreateDeck, initialNewName }: Props) {
  const theme = useTheme();
  const bandAvoid = useBandAvoidingStyle();
  const sheetBottom = usePickerSheetBottom();
  // 画面キーボードが出ている間（新しいデッキ名の入力中）は下端の余白を外す＝シートはキーボードの上に乗るので、
  // ホームインジケーターの分を空けるとキーボードとの間に隙間ができる。ハードキーボードで入力中は画面キーボードが出ないので残す
  const [softKeyboardShown, setSoftKeyboardShown] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardWillShow', (e) => { if (!isRemoteKeyboardEvent(e)) setSoftKeyboardShown(true); });
    const hide = Keyboard.addListener('keyboardWillHide', (e) => { if (!isRemoteKeyboardEvent(e)) setSoftKeyboardShown(false); });
    return () => { show.remove(); hide.remove(); };
  }, []);
  const { t } = useTranslation();
  const deckSortOrder = useSettingsStore((s) => s.deckSortOrder);
  const sortedDecks = useMemo(() => sortDecks(decks, deckSortOrder), [decks, deckSortOrder]);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // キーボード操作（034）：新規作成行(あれば index 0) ＋ デッキ一覧 → 最後に「キャンセル」（index = rowCount）。
  // 開いた時点はフォーカス無し（J＝先頭の行／K＝キャンセル）＝開いてすぐの Return で先頭のデッキへ
  // 移動してしまう押し間違えを防ぐ（複数選択のシート＝`useMultiSelectKeys` と同じ）。
  const hasCreateRow = !!onCreateDeck;
  const rowCount = sortedDecks.length + (hasCreateRow ? 1 : 0);
  const cancelIndex = rowCount;
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);
  const listRef = useRef<FlatList>(null);

  // 閉じたら最初の状態へ（062 Phase 4：effect で直すと描画の後に1コマ古い値が見える＋lint の set-state-in-effect。React の勧める「レンダー中に前の値と比べて直す」形）
  const [prevVisible, setPrevVisible] = useState(visible);
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (!visible) {
      setCreating(false);
      setNewName('');
      setSubmitting(false);
      setFocusedIndex(null);
    }
  }
  useEffect(() => {
    if (!visible) {
      // シートを閉じる際にキーボードを確実に閉じる。autoFocus の入力欄を開いたまま
      // 背景タップ・デッキ選択・親 unmount で閉じると、キーボード非表示通知が届かず
      // グローバル状態が固着して他画面が無限スクロールになるのを防ぐ。
      Keyboard.dismiss();
    }
  }, [visible]);

  // unmount 時もキーボードを閉じる（visible=true のまま親ごと外れる経路の保険）。
  useEffect(() => () => Keyboard.dismiss(), []);

  async function handleCreate() {
    const trimmed = newName.trim();
    if (!trimmed || !onCreateDeck || submitting) return;
    try {
      setSubmitting(true);
      const deck = await onCreateDeck(trimmed);
      onSelect(deck);
    } finally {
      setSubmitting(false);
    }
  }

  const canSubmit = newName.trim().length > 0 && !submitting;

  function move(dir: number) {
    setFocusedIndex((p) => {
      const total = rowCount + 1;
      const next = p === null ? (dir > 0 ? 0 : cancelIndex) : (p + dir + total) % total;
      // キャンセルは一覧の外（下に固定）なのでスクロールしない
      if (next === cancelIndex) return next;
      setTimeout(() => {
        if (hasCreateRow && next === 0) listRef.current?.scrollToOffset({ offset: 0, animated: true });
        else listRef.current?.scrollToIndex({ index: hasCreateRow ? next - 1 : next, viewPosition: 0.5, animated: true });
      }, 0);
      return next;
    });
  }
  function startCreating() {
    setNewName(initialNewName ?? '');
    setCreating(true);
  }
  /** Return/Space：行＝選ぶ（新規作成の行は入力欄を開く）・キャンセル／フォーカス無し＝何もせず閉じる */
  function activateFocused() {
    if (focusedIndex === null || focusedIndex === cancelIndex) { onClose(); return; }
    if (hasCreateRow && focusedIndex === 0) { startCreating(); return; }
    const deck = sortedDecks[hasCreateRow ? focusedIndex - 1 : focusedIndex];
    if (deck) onSelect(deck);
  }

  // モーダル表示中のみ発火。新規作成の入力中は実 TextInput がキーを消費するため J/K 等は自然と無効
  // （Esc は編集中も発火＝作成キャンセルに使う）。親画面のキーは active ゲートで解除済み。
  useKeyCommands([
    { input: 'j', handler: () => { if (visible) move(1); } },
    { input: 'k', handler: () => { if (visible) move(-1); } },
    // Space はフォーカス無しでは何もしない（閉じるのは Return/Esc＝押したつもりのない Space で閉じない）
    { input: ' ', handler: () => { if (visible && focusedIndex !== null) activateFocused(); } },
    { input: KeyCommand.keyInputEnter, handler: () => { if (visible) activateFocused(); } },
    { input: KeyCommand.keyInputEscape, handler: () => { if (!visible) return; if (creating) { setCreating(false); Keyboard.dismiss(); return; } onClose(); } },
    ...(((Platform as any).isPad ? [] : [
      { input: KeyCommand.keyInputDownArrow, handler: () => { if (visible) move(1); } },
      { input: KeyCommand.keyInputUpArrow, handler: () => { if (visible) move(-1); } },
    ]) as { input: string; handler: () => void }[]),
  ], visible);

  const header = onCreateDeck ? (
    creating ? (
      <View style={[styles.item, { borderBottomColor: theme.colors.border }]}>
        <TextInput
          autoFocus
          value={newName}
          onChangeText={setNewName}
          placeholder={t('deck.name')}
          placeholderTextColor={theme.colors.textSecondary}
          style={{ flex: 1, marginRight: 8, fontSize: theme.fontSize.md, color: theme.colors.text, paddingVertical: 0 }}
          onSubmitEditing={handleCreate}
          editable={!submitting}
          returnKeyType="done"
          maxLength={50}
        />
        {submitting ? (
          <ActivityIndicator size="small" color={theme.colors.primary} />
        ) : (
          <Pressable onPress={handleCreate} disabled={!canSubmit} hitSlop={8}>
            <Ionicons
              name="checkmark"
              size={Math.round(theme.fontSize.xxl)}
              color={canSubmit ? theme.colors.primary : theme.colors.textSecondary}
            />
          </Pressable>
        )}
      </View>
    ) : (
      <Pressable
        style={[styles.item, { borderBottomColor: theme.colors.border }]}
        onPress={startCreating}
      >
        <Ionicons name="add" size={Math.round(theme.fontSize.xl)} color={theme.colors.primary} style={{ marginRight: 8 }} />
        <Text style={[styles.itemName, { color: theme.colors.primary, fontSize: theme.fontSize.md }]} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
          {t('deck.createInline')}
        </Text>
        <PickerFocusRing focused={focusedIndex === 0} />
      </Pressable>
    )
  ) : null;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      {/* キーボード表示時にシート（下端固定）を持ち上げ、新規作成の入力欄が隠れないようにする */}
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Pressable style={[styles.overlay, bandAvoid]} onPress={onClose}>
          <Pressable style={[styles.sheet, !softKeyboardShown && sheetBottom, { backgroundColor: theme.colors.surface }]} onPress={() => {}}>
            <Text style={[styles.title, { color: theme.colors.text, fontSize: theme.fontSize.lg }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
              {title}
            </Text>
            <View style={styles.closeBtn}>
              <HeaderGlassButton icon="close" color={theme.colors.textSecondary} onPress={onClose} />
            </View>
            <FlatList
              ref={listRef}
              data={sortedDecks}
              keyExtractor={(item) => item.id}
              ListHeaderComponent={header ?? undefined}
              onScrollToIndexFailed={() => {}}
              renderItem={({ item, index }) => (
                <Pressable
                  style={[styles.item, { borderBottomColor: theme.colors.border }]}
                  onPress={() => onSelect(item)}
                >
                  {item.iconName && <DeckIcon iconName={item.iconName} colorHex={item.colorHex} style={{ marginRight: 10 }} />}
                  <Text style={[styles.itemName, { color: theme.colors.text, fontSize: theme.fontSize.md }]} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                    {item.name}
                  </Text>
                  {showCardCount && (
                    <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, flexShrink: 0 }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                      {t('common.cardsCount', { count: item.cardCount })}
                    </Text>
                  )}
                  <PickerFocusRing focused={focusedIndex === (hasCreateRow ? index + 1 : index)} />
                </Pressable>
              )}
              ListEmptyComponent={
                onCreateDeck ? undefined : (
                  <Text style={[styles.empty, { color: theme.colors.textSecondary, fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                    {emptyMessage ?? t('card.noDeckToMove')}
                  </Text>
                )
              }
            />
            <Pressable style={[styles.cancel, { borderTopColor: theme.colors.border }]} onPress={onClose}>
              <Text style={{ color: theme.colors.primary, fontSize: theme.fontSize.md, fontWeight: '600' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                {t('common.cancel')}
              </Text>
              <DoneFocusRing visible={focusedIndex === cancelIndex} />
            </Pressable>
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingTop: 16,
    maxHeight: '60%',
  },
  title: {
    fontWeight: '700',
    paddingHorizontal: 16,
    // 右上の ✕ と重ならない
    paddingRight: 56,
    paddingBottom: 12,
  },
  // 右上の ✕（ガラスの丸）。シートは右上の ✕ で閉じる＝統計のシートと同じ（下の「完了」「キャンセル」は J/K の止まり先として残す）
  closeBtn: { position: 'absolute', top: 10, right: 16, zIndex: 1 },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  itemName: {
    fontWeight: '500',
    flex: 1,
    marginRight: 8,
  },
  empty: {
    padding: 20,
    textAlign: 'center',
  },
  cancel: {
    paddingVertical: 16,
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
