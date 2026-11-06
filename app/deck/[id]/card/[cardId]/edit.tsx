import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, StyleSheet, View, useWindowDimensions } from 'react-native';

import { constants as KeyCommand } from 'react-native-key-command';

import { ConfirmDeleteModal } from '@/components/ConfirmDeleteModal';
import { ConfirmModal } from '@/components/ConfirmModal';
import { DiscardConfirmModal } from '@/components/DiscardConfirmModal';
import { FormBottomBar } from '@/components/FormBottomBar';
import { ModalFormHeader } from '@/components/ModalFormHeader';
import { useKeyCommands } from '@/lib/useKeyCommands';
import { useTheme } from '@/lib/theme';

import { BlockEditor } from '@/components/editor/BlockEditor';
import type { BlockEditorData, BlockEditorRef, EditorMode } from '@/components/editor/BlockEditor';
import { localizeSections, ShortcutsModal } from '@/components/study/ShortcutsModal';
import { deleteCard, duplicateCard, getCardById, setCardArchived, updateCard } from '@/lib/database/cards';
import { getTagsByCardId, addTagToCard, removeTagFromCard } from '@/lib/database/tags';
import { getCardPreview } from '@/lib/cardPreview';
import { useDismissKeyboardOnLeave } from '@/hooks/useDismissKeyboardOnLeave';
import { CARD_EDITOR_SECTIONS_EDIT, CARD_EDITOR_SECTIONS_SORT, CARD_EDITOR_SECTIONS_PREVIEW } from '@/lib/cardEditorShortcuts';
import { useCardStore } from '@/store/cards';
import { isSameCardContent } from '@/lib/cardContentCompare';
import { useDeckStore } from '@/store/decks';
import { useSettingsStore } from '@/store/settings';
import type { Card } from '@/types';

export default function EditCardScreen() {
  const { id, cardId, tab, copied } = useLocalSearchParams<{ id: string; cardId: string; tab?: string; copied?: string }>();
  // 複製直後の画面。この画面で作られたカードなので、✕ は「編集内容の破棄」ではなく
  // 「この複製をやめる（カードごと削除）」を意味する（下の handleClose / handleDiscardCopy）。
  const isCopy = copied === '1';
  const db = useSQLiteContext();
  const router = useRouter();
  const { t } = useTranslation();
  const { width: screenWidth } = useWindowDimensions();
  const { updateCard: updateStore, removeCard, markDuplicated } = useCardStore();
  const { decks, updateDeck } = useDeckStore();
  const theme = useTheme();
  const { keyboardShortcutsEnabled } = useSettingsStore();
  useDismissKeyboardOnLeave();

  const editorRef = useRef<BlockEditorRef>(null);
  const [card, setCard] = useState<Card | null>(null);
  const [initialTagIds, setInitialTagIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [frontEmpty, setFrontEmpty] = useState(false);
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showDiscardModal, setShowDiscardModal] = useState(false);
  const [editorMode, setEditorMode] = useState<EditorMode>('edit');

  // ショートカット一覧の表示中はエディタのキーを止め、Esc/Return で閉じる。フック規約上、早期 return より前で呼ぶ。
  // 削除/破棄の確認（アラート）は表示中にキーを独占する（054）ので含めない。
  const blockingModalOpen = showShortcutsModal;
  useKeyCommands([
    {
      input: KeyCommand.keyInputEscape,
      handler: () => { if (showShortcutsModal) setShowShortcutsModal(false); },
    },
    // ショートカット一覧（OK のみ）は Return でも閉じる。
    {
      input: KeyCommand.keyInputEnter,
      handler: () => { if (showShortcutsModal) setShowShortcutsModal(false); },
    },
  ], blockingModalOpen);
  const [archived, setArchived] = useState(false);
  const initialSnapshotRef = useRef<string | null>(null);

  // 複製で同一ルートへ replace 遷移したとき、画面が再利用されても BlockEditor を
  // 新カード内容で確実に作り直すため、cardId 変更時に一旦 null へ戻して再マウントさせる（062 Phase 4：effect の先頭で同期的に空にすると lint の set-state-in-effect＋描画の後に1コマ古い値が見える。レンダー中に直す）
  const [prevCardId, setPrevCardId] = useState(cardId);
  if (cardId !== prevCardId) {
    setPrevCardId(cardId);
    setCard(null);
    setInitialTagIds([]);
    setFrontEmpty(false);
  }
  useEffect(() => {
    initialSnapshotRef.current = null;
    (async () => {
      const [loaded, tags] = await Promise.all([
        getCardById(db, cardId),
        getTagsByCardId(db, cardId),
      ]);
      setCard(loaded);
      const tagIdList = tags.map((t) => t.id);
      setInitialTagIds(tagIdList);
      if (loaded) setArchived(loaded.archived);
      if (loaded) {
        initialSnapshotRef.current = JSON.stringify({
          frontBlocks: loaded.frontContent,
          backBlocks: loaded.backContent,
          memoBlocks: loaded.memoContent,
          tagIds: tagIdList,
        });
      }
    })();
  }, [db, cardId]);

  // 現在の編集内容を DB へ永続化する（遷移は行わない）。保存・複製で共用。
  async function persistCard(data: BlockEditorData) {
    if (!card) return;
    await updateCard(db, cardId, {
      frontContent: data.frontBlocks,
      backContent: data.backBlocks,
      memoContent: data.memoBlocks,
    });

    // タグの差分更新
    const toAdd = data.tagIds.filter((id) => !initialTagIds.includes(id));
    const toRemove = initialTagIds.filter((id) => !data.tagIds.includes(id));
    await Promise.all([
      ...toAdd.map((tagId) => addTagToCard(db, cardId, tagId)),
      ...toRemove.map((tagId) => removeTagFromCard(db, cardId, tagId)),
    ]);

    if (archived !== card.archived) {
      await setCardArchived(db, cardId, archived);
    }
    updateStore({
      ...card,
      frontContent: data.frontBlocks,
      backContent: data.backBlocks,
      memoContent: data.memoBlocks,
      archived,
    });
  }

  async function handleSave(data: BlockEditorData) {
    if (!card) return;
    setSaving(true);
    try {
      await persistCard(data);
      router.back();
    } finally {
      setSaving(false);
    }
  }

  // 現在の内容を保存したうえで複製し、複製先（A'）の編集画面へ置き換え遷移する。
  async function handleDuplicate() {
    if (!card || saving || frontEmpty) return;
    const data = editorRef.current?.getData();
    if (!data) return;
    setSaving(true);
    try {
      await persistCard(data);
      const newCard = await duplicateCard(db, cardId);
      const deck = decks.find((d) => d.id === id);
      if (deck) updateDeck({ ...deck, cardCount: deck.cardCount + 1 });
      // カード一覧に戻ったとき複製先（A'）へ「NEW」を出すため保留 ID として渡す。
      markDuplicated([newCard.id]);
      // copied=1 でヘッダーに「（コピー）」を出し、複製したカードを編集中だと分かるようにする。
      // 遷移で入った時だけ付くので、後からカード一覧経由で開き直せば通常の「カード編集」に戻る。
      router.replace({ pathname: '/deck/[id]/card/[cardId]/edit', params: { id, cardId: newCard.id, copied: '1' } });
    } finally {
      setSaving(false);
    }
  }

  function handleClose() {
    const current = editorRef.current?.getData();
    const snapshot = initialSnapshotRef.current;
    const archivedChanged = !!card && archived !== card.archived;
    // 複製直後は変更が無くても必ず確認する。そのまま閉じると、やめたつもりでも
    // 複製カードが残る（画面を開いた時点で DB に作成済みのため）。
    const deck = decks.find((d) => d.id === id);
    const unchanged = !current || !snapshot || isSameCardContent(JSON.parse(snapshot), current, deck?.htmlStages ?? [], deck?.sqlStages ?? []);
    if (!isCopy && !archivedChanged && unchanged) {
      editorRef.current?.prepareForNavigation();
      router.back();
      return;
    }
    setShowDiscardModal(true);
  }

  function confirmDelete() {
    setShowDeleteModal(true);
  }

  async function handleDeleteConfirm() {
    setShowDeleteModal(false);
    await deleteCard(db, cardId, id);
    removeCard(cardId);
    const deck = decks.find((d) => d.id === id);
    if (deck) updateDeck({ ...deck, cardCount: Math.max(deck.cardCount - 1, 0) });
    router.back();
  }

  // 複製画面の ✕ →「複製を削除」。この画面で作られたカードごと消して一覧へ戻る。
  // コピー元への編集は複製時に保存済みなので、ここで消えるのは複製したカードだけ。
  async function handleDiscardCopy() {
    setShowDiscardModal(false);
    await handleDeleteConfirm();
  }

  if (!card) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: theme.colors.background }}>
        <ActivityIndicator color={theme.colors.primary} />
      </View>
    );
  }

  const rawDeletePreview = getCardPreview(card.frontContent, t('card.imageBlock')).replace(/\n/g, ' ');
  const deletePreview = rawDeletePreview || t('card.noText');
  const deleteCardName = deletePreview.length > 20 ? deletePreview.slice(0, 20) + '…' : deletePreview;

  return (
    <>
      {/* 標準ヘッダーは WebView がステータスバーを隠すと縮むため、自前固定ヘッダーを使う（詳細は ModalFormHeader）。 */}
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.container}>
        <ModalFormHeader
          title={(editorMode === 'sort' ? t('editor.sortModeLabel') : editorMode === 'preview' ? t('editor.previewModeLabel') : t('card.edit')) + (copied === '1' ? t('card.copySuffix') : '')}
          onClose={handleClose}
          onSave={() => editorRef.current?.save()}
          canSave={!(saving || frontEmpty)}
          showKeyboardIcon={keyboardShortcutsEnabled}
          onTitlePress={keyboardShortcutsEnabled ? () => setShowShortcutsModal(true) : undefined}
          onHeaderPress={() => editorRef.current?.scrollToTop()}
          titleMaxWidth={screenWidth - 112}
          archived={archived}
        />
        <BlockEditor
          ref={editorRef}
          initialData={{
            frontBlocks: card.frontContent,
            backBlocks: card.backContent,
            memoBlocks: card.memoContent,
            tagIds: initialTagIds,
          }}
          initialTab={tab === 'back' || tab === 'memo' ? tab : undefined}
          deckName={decks.find((d) => d.id === id)?.name}
          deckIconName={decks.find((d) => d.id === id)?.iconName}
          deckColorHex={decks.find((d) => d.id === id)?.colorHex}
          deckSqlStages={decks.find((d) => d.id === id)?.sqlStages}
          deckId={id}
          deckHtmlStages={decks.find((d) => d.id === id)?.htmlStages}
          deckHtmlImages={decks.find((d) => d.id === id)?.htmlImages}
          deckSpeechLangs={decks.find((d) => d.id === id)?.speechLangs}
          deckSpeechLangsBack={decks.find((d) => d.id === id)?.speechLangsBack}
          deckSpeechDisabled={decks.find((d) => d.id === id)?.speechDisabled}
          onSave={handleSave}
          onFrontEmptyChange={setFrontEmpty}
          saving={saving}
          onCancel={handleClose}
          onDeleteCard={confirmDelete}
          onDuplicate={handleDuplicate}
          onShowShortcuts={() => setShowShortcutsModal((v) => !v)}
          onModeChange={setEditorMode}
          archived={archived}
          onArchivedChange={setArchived}
          suspendKeys={blockingModalOpen}
        />
        <FormBottomBar
          onClose={handleClose}
          onSave={() => editorRef.current?.save()}
          saveDisabled={saving || frontEmpty}
          onDelete={isCopy ? undefined : confirmDelete}
          onDuplicate={handleDuplicate}
          duplicateDisabled={saving || frontEmpty}
          horizontalPadding={16}
        />
      </View>
      <ShortcutsModal
        visible={showShortcutsModal}
        onClose={() => setShowShortcutsModal(false)}
        maxHeight="80%"
        subtitle={editorMode === 'sort' ? t('shortcut.sortMode') : editorMode === 'preview' ? t('shortcut.previewMode') : t('shortcut.editMode')}
        sections={localizeSections((editorMode === 'sort'
          ? CARD_EDITOR_SECTIONS_SORT
          : editorMode === 'preview'
          ? CARD_EDITOR_SECTIONS_PREVIEW
          : CARD_EDITOR_SECTIONS_EDIT
        ), t)}
      />
      <ConfirmDeleteModal
        visible={showDeleteModal}
        message={t('card.deleteConfirm', { name: deleteCardName })}
        onConfirm={handleDeleteConfirm}
        onClose={() => setShowDeleteModal(false)}
      />
      {/* 複製直後だけ専用の確認にする。通常の破棄は編集内容だけを捨てればよいが、
          複製は画面が開いた時点でカードが DB にできているので、同じ扱いにすると
          「破棄したのにカードが増えている」＝取り消したはずの操作が残る。 */}
      {isCopy ? (
        <ConfirmModal
          visible={showDiscardModal}
          message={t('card.copyCloseMessage')}
          actions={[
            ...(frontEmpty ? [] : [{ label: t('card.copyKeep'), onPress: () => { setShowDiscardModal(false); editorRef.current?.save(); } }]),
            { label: t('card.copyDelete'), destructive: true, onPress: handleDiscardCopy },
          ]}
          onClose={() => setShowDiscardModal(false)}
        />
      ) : (
        <DiscardConfirmModal
          visible={showDiscardModal}
          canSave={!frontEmpty}
          onSave={() => { setShowDiscardModal(false); editorRef.current?.save(); }}
          onDiscard={() => { setShowDiscardModal(false); editorRef.current?.prepareForNavigation(); router.back(); }}
          onClose={() => setShowDiscardModal(false)}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
});
