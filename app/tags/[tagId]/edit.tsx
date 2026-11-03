import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useRef, useState } from 'react';
import { constants as KeyCommand } from 'react-native-key-command';
import { useTranslation } from 'react-i18next';
import {
  Keyboard,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ScrollViewInstance,
  type TextInputInstance,
} from 'react-native';

import { SettingsFocusContext, useFocusRegistry } from '@/components/settings/settingsFocus';
import { DeckFormCard, DeckFormField, DeckFormFieldLabel, DeckFormStaticField } from '@/components/deck/DeckFormParts';
import { ConfirmDeleteModal } from '@/components/ConfirmDeleteModal';
import { DiscardConfirmModal } from '@/components/DiscardConfirmModal';
import { FormBottomBar } from '@/components/FormBottomBar';
import { ModalFormHeader } from '@/components/ModalFormHeader';
import { useTheme, MAX_FONT_MULTIPLIER, TAG_PRESET_COLORS as PRESET_COLORS } from '@/lib/theme';
import { resolveTagColor } from '@/lib/tagColors';
import { stepTagColor, TagColorPicker } from '@/components/TagColorPicker';
import { deleteTag, updateTag } from '@/lib/database/tags';
import { useDismissKeyboardOnLeave } from '@/hooks/useDismissKeyboardOnLeave';
import { deleteKeySpecs, scrollKeySpecs, useKeyCommands, useShortcutsToggleKeys } from '@/lib/useKeyCommands';
import { localizeSections, ShortcutsModal } from '@/components/study/ShortcutsModal';
import { useTagStore } from '@/store/tags';
import { useSettingsStore } from '@/store/settings';

const TAG_EDIT_SHORTCUT_SECTIONS = [
  // 055：J/K で項目を選んで操作する（文字キーは下の「操作」のまま使える）
  { titleKey: 'shortcut.catFocus', items: [
    { key: 'J / K', descKey: 'shortcut.focusNextPrev' },
    { key: 'Return', descKey: 'shortcut.formEdit' },
    { key: ', / .', descKey: 'shortcut.formColorStep' },
  ] },
  { titleKey: 'shortcut.catDisplay', items: [
    { key: 'U / D', descKey: 'shortcut.scrollUpDown' },
    { key: '⇧U / ⇧D', descKey: 'shortcut.scrollTopBottom' },
  ] },
  { titleKey: 'shortcut.catAction', items: [
    { key: 'N', descKey: 'shortcut.focusTagName' },
    { key: 'C / ⇧C', descKey: 'shortcut.cycleColor' },
    { key: 'S', descKey: 'shortcut.save' },
    { key: 'Delete', descKey: 'shortcut.deleteTag' },
    { key: 'X', descKey: 'shortcut.close' },
  ] },
  { titleKey: 'shortcut.catOther', items: [
    { key: 'ESC', descKey: 'shortcut.esc' },
    { key: '?', descKey: 'shortcut.showShortcuts' },
  ] },
];

export default function EditTagScreen() {
  const { tagId } = useLocalSearchParams<{ tagId: string }>();
  const db = useSQLiteContext();
  const router = useRouter();
  const { t } = useTranslation();
  const theme = useTheme();
  const { tags, updateTag: updateStore, removeTag } = useTagStore();
  const { keyboardShortcutsEnabled } = useSettingsStore();
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  useDismissKeyboardOnLeave();

  const existingTag = tags.find((t) => t.id === tagId);

  const [name, setName] = useState(existingTag?.name ?? '');
  const [color, setColor] = useState(existingTag?.color ?? PRESET_COLORS[0]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [showDeleteModal, setShowDeleteModal] = useState(false);

  // 別のタグへ切り替わったら（同じ画面が使い回されたとき）、そのタグの名前・色から始める（062 Phase 4：effect の先頭で同期的に空にすると lint の set-state-in-effect＋描画の後に1コマ古い値が見える。レンダー中に直す）
  const [prevTagId, setPrevTagId] = useState(tagId);
  if (tagId !== prevTagId) {
    setPrevTagId(tagId);
    if (existingTag) {
      setName(existingTag.name);
      setColor(existingTag.color);
    }
  }

  const canSave = !!name.trim() && !saving;
  const isDirty = name.trim() !== (existingTag?.name ?? '') || color !== (existingTag?.color ?? PRESET_COLORS[0]);
  const [showDiscardModal, setShowDiscardModal] = useState(false);

  const nameRef = useRef<TextInputInstance>(null);
  const editingRef = useRef(false);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const scrollYRef = useRef(0);
  // 055：J/K で項目を選び Return/`,`/`.` で操作する（デッキの新規・編集画面と同じ）。文字キー（N/C）は残す。
  const nav = useFocusRegistry(scrollRef, scrollYRef);
  // 055：名前欄にカーソルがあるか（タップで入れたときも青枠を追従させる）
  const [nameFocused, setNameFocused] = useState(false);

  function handleClose() {
    if (!isDirty) { router.back(); return; }
    setShowDiscardModal(true);
  }

  // C キー：カラーを循環（TagColorPicker の並び順＝青→プリセット→テーマ色→白黒）。Shift+C で逆順。
  function cycleColor(dir = 1) {
    setColor(stepTagColor(color, dir));
  }

  // 034: ハードキーボードショートカット。文字キーはテキスト欄フォーカス中は入力に消費される（住み分け）。
  // 削除・破棄の確認（アラート）は表示中にキーを独占する（054）ので、ここでキーを止める必要は無い。
  useKeyCommands([
    { input: 'n', handler: () => { nameRef.current?.focus(); } },
    { input: 'c', handler: () => { cycleColor(); } },
    { input: 'c', modifierFlags: KeyCommand.keyModifierShift, handler: () => { cycleColor(-1); } },
    { input: 's', handler: () => { if (canSave) handleSave(); } },
    { input: 's', modifierFlags: KeyCommand.keyModifierCommand, handler: () => { if (canSave) handleSave(); } },
    { input: 'x', handler: () => { handleClose(); } },
    // ⌘W = 閉じる（X と同じ。ウィンドウを閉じる OS 慣習＝CLAUDE.md「迷ったら⌘」）
    { input: 'w', modifierFlags: KeyCommand.keyModifierCommand, handler: () => { handleClose(); } },
    ...deleteKeySpecs(() => { confirmDelete(); }), // 削除（Backspace/Delete）
    // 画面スクロール（U/D＝段階、PgUp/PgDn＝同、Home/End＝最上部/最下部、⇧U/⇧D＝端）。
    // 055：J/K＝項目のフォーカス・Return＝入力を始める・`,`/`.`＝色を送る（デッキ画面とそろえて H/L・矢印は使わない）
    { input: 'j', handler: () => { nav.moveFocus(1); } },
    { input: 'k', handler: () => { nav.moveFocus(-1); } },
    { input: ',', handler: () => { nav.focused()?.onLeft?.(); } },
    { input: '.', handler: () => { nav.focused()?.onRight?.(); } },
    { input: KeyCommand.keyInputEnter, handler: () => { nav.focused()?.onActivate?.(); } },
    ...scrollKeySpecs({ scrollRef, scrollYRef }),
    {
      input: KeyCommand.keyInputEscape,
      handler: () => {
        if (editingRef.current) { Keyboard.dismiss(); return; }
        // 055：フォーカス（青枠）があれば先に外す
        if (nav.focusedIdRef.current !== null) { nav.setFocusedId(null); return; }
        handleClose();
      },
    },
  // ショートカット一覧 表示中はメインキーを解除（モーダル側スクロールキーとの相互削除を防ぐ。
  // 一覧の Esc/Return 閉じは下の排他フックが担当）。
  ], !showShortcutsModal);

  // ?（Shift+/）= ショートカット一覧を開く／表示中は Esc・Return で閉じる（共通フック）。
  useShortcutsToggleKeys(
    showShortcutsModal,
    () => { Keyboard.dismiss(); setShowShortcutsModal(true); },
    () => setShowShortcutsModal(false),
  );

  async function handleSave() {
    if (!existingTag) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    if (tags.some((tag) => tag.name === trimmed && tag.id !== tagId)) {
      setError(t('tag.duplicateName'));
      return;
    }
    setSaving(true);
    try {
      await updateTag(db, tagId, { name: trimmed, color });
      updateStore({ ...existingTag, name: trimmed, color });
      router.back();
    } finally {
      setSaving(false);
    }
  }

  function confirmDelete() {
    if (!existingTag) return;
    setShowDeleteModal(true);
  }

  async function handleDeleteConfirm() {
    setShowDeleteModal(false);
    await deleteTag(db, tagId);
    removeTag(tagId);
    router.back();
  }

  return (
    <>
      {/* 標準ヘッダーは WebView がステータスバーを隠すと縮むため、自前固定ヘッダーを使う（詳細は ModalFormHeader）。 */}
      <Stack.Screen options={{ headerShown: false }} />
      <View style={[styles.flex, { backgroundColor: theme.colors.background }]}>
        <ModalFormHeader
          title={t('tag.edit')}
          onClose={handleClose}
          onSave={handleSave}
          canSave={canSave}
          showKeyboardIcon={keyboardShortcutsEnabled}
          // カーソルは一覧（ShortcutsModal）が外して閉じたら戻す＝ここで外すと戻す先を覚えられない
          onTitlePress={keyboardShortcutsEnabled ? () => setShowShortcutsModal(true) : undefined}
          onHeaderPress={() => scrollRef.current?.scrollTo({ y: 0, animated: true })}
        />
        <ScrollView
          // iPad は OS の scrollsToTop がヘッダーのボタンの上でも発火する（ショートカット一覧を開くと先頭へ戻る）ので切り、
          // ヘッダーの何も無いところのタップ（ModalFormHeader の onHeaderPress）で先頭へ戻す。
          scrollsToTop={!(Platform as any).isPad}
          ref={scrollRef}
          onScroll={(e) => { scrollYRef.current = e.nativeEvent.contentOffset.y; }}
          onLayout={nav.onViewportLayout}
          onContentSizeChange={nav.onContentSizeChange}
          scrollEventThrottle={16}
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
        >
          <SettingsFocusContext.Provider value={nav.registry}>
          <DeckFormCard>
            <DeckFormField label={t('tag.name')} small claim={nameFocused} onActivate={() => nameRef.current?.focus()}>
              <TextInput
                ref={nameRef}
                style={[styles.input, { backgroundColor: theme.colors.background, borderColor: theme.colors.inputBorder, color: theme.colors.text, fontSize: theme.fontSize.md }]}
                placeholder={t('tag.namePlaceholder')}
                placeholderTextColor={theme.colors.textTertiary}
                value={name}
                onChangeText={(v) => { setName(v); setError(''); }}
                onFocus={() => { editingRef.current = true; setNameFocused(true); }}
                onBlur={() => { editingRef.current = false; setNameFocused(false); }}
                autoCorrect={false}
                spellCheck={false}
                maxLength={50}
                maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
              />
              {!!error && (
                <Text style={{ color: theme.colors.danger, fontSize: theme.fontSize.sm }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>{error}</Text>
              )}
            </DeckFormField>
          </DeckFormCard>

          <DeckFormCard>
            <DeckFormField label={t('tag.color')} small onLeft={() => cycleColor(-1)} onRight={() => cycleColor(1)}>
              <TagColorPicker color={color} onChange={setColor} />
            </DeckFormField>
          </DeckFormCard>

          {/* プレビューはフォーカスしない＝白枠そのものをタグの行に見立てる */}
          <DeckFormCard>
            <DeckFormStaticField>
              <DeckFormFieldLabel label={t('tag.previewLabel')} small />
              <View style={styles.preview}>
                <View style={[styles.previewDot, { backgroundColor: resolveTagColor(color, theme) }]} />
                <Text style={[styles.previewName, { color: theme.colors.text, fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                  {name || t('tag.namePlaceholder')}
                </Text>
              </View>
            </DeckFormStaticField>
          </DeckFormCard>
          </SettingsFocusContext.Provider>
        </ScrollView>

        <FormBottomBar onClose={handleClose} onSave={handleSave} saveDisabled={!canSave} onDelete={confirmDelete} />
      </View>
      <ConfirmDeleteModal
        visible={showDeleteModal}
        message={t('tag.deleteConfirm', { name: existingTag ? (existingTag.name.length > 20 ? existingTag.name.slice(0, 20) + '…' : existingTag.name) : '' })}
        onConfirm={handleDeleteConfirm}
        onClose={() => setShowDeleteModal(false)}
      />
      <DiscardConfirmModal
        visible={showDiscardModal}
        canSave={canSave}
        onSave={() => { setShowDiscardModal(false); handleSave(); }}
        onDiscard={() => { setShowDiscardModal(false); router.back(); }}
        onClose={() => setShowDiscardModal(false)}
      />
      <ShortcutsModal
        visible={showShortcutsModal}
        onClose={() => setShowShortcutsModal(false)}
        sections={localizeSections(TAG_EDIT_SHORTCUT_SECTIONS, t)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  body: { padding: 20, gap: 20 },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  preview: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  previewDot: { width: 14, height: 14, borderRadius: 7 },
  previewName: { flex: 1 },
});
