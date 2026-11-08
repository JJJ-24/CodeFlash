import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { constants as KeyCommand } from 'react-native-key-command';
import { useTranslation } from 'react-i18next';
import {
  Keyboard,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputInstance,
} from 'react-native';

import { HeaderGlassButton } from '@/components/GlassBackButton';
import { SymbolPalette } from '@/components/code/SymbolPalette';
import { useInsertPair } from '@/hooks/useInsertPair';
import { normalizeCodeText } from '@/lib/editor/codeInput';
import { KEY_DELETE_ANY, useKeyCommands } from '@/lib/useKeyCommands';
import { useSheetKeyboardLift } from '@/lib/useSheetKeyboardLift';
import { COPY_DONE_BG, COPY_DONE_COLOR, EDITING_BORDER, useTheme, MAX_FONT_MULTIPLIER } from '@/lib/theme';
import { useSettingsStore } from '@/store/settings';
import { useBandAvoidingStyle } from '@/components/HorizontalSafeAreaLayout';

interface Props {
  visible: boolean;
  /** 現在の初期化SQL（null/空可）。入力は即時に親へ反映する */
  value: string;
  onChangeText: (value: string) => void;
  onClose: () => void;
  /** タイトル/ヒント/プレースホルダ。省略時は SQL 用。HTML/CSS 共通土台など他用途で再利用するとき指定する */
  title?: string;
  hint?: string;
  placeholder?: string;
  /** 指定するとタイトルが編集可能になる（044・土台の名前をここで付ける）。
   *  リスト側に名前入力を置くとリストにもキーボード追従が要るため、名前は編集面で扱う。 */
  onTitleChange?: (value: string) => void;
  /** 名前が空のときに出す既定表示（「土台1」など）。`onTitleChange` 指定時のみ意味を持つ */
  titlePlaceholder?: string;
  /** 名前の文字数の上限（`onTitleChange` 指定時のみ意味を持つ） */
  titleMaxLength?: number;
  /** 指定すると**下書きの編集面**になる：✓＝保存（⌘S も）・✕／背景／Esc＝`onClose`（変更があれば親が確認する）。
   *  省略時（デッキ編集）は入力がそのまま親へ渡るので ✓ も閉じるだけ。 */
  onSave?: () => void;
  saveDisabled?: boolean;
  /** 指定するとヘッダーの ✓ の左にゴミ箱を出す（確認は呼び出し側） */
  onDelete?: () => void;
  /** 値が変わるたびに、最後にカーソルがあった欄へ戻す（確認をキャンセルしたとき。確認が閉じ切ってから変える） */
  restoreFocusTrigger?: number;
  /** 常に見せる注意（下書きの編集面で、保存の影響を示す）。指定すると ⓘ は出さない */
  notice?: string;
  /** Modal の中に描くもの（確認ダイアログなど＝RN Modal を重ねるときは入れ子にする） */
  children?: ReactNode;
  // ⚠️ かつて「入力欄の下に差し込む追加UI」の `footer` prop があり、043 の画像ライブラリを
  // ここへ差していたが 2026-08-13 に撤去した。この面は**土台1件のテキスト編集に専念させる**。
  // 理由は2つ：①画像ライブラリはデッキ単位のデータで、粒度の合う置き場所は土台一覧のほう
  // ②iPhone でキーボードを出したまま一覧を展開すると、シート（約345pt）を食い尽くして
  // 入力欄が1行に潰れる（狭い画面でキーボードと一覧は同居できない）。**戻さないこと。**
}

/**
 * デッキ共通の初期化（SQL / HTML 土台など）を編集するボトムシートモーダル。
 * 名前・説明欄と同じく入力は即時に親 state へ反映し（ライブ）、確定はデッキ編集画面の保存で行う。
 * モーダルは項目を広く編集するための拡大入力面という位置づけ。文言は props で差し替え可能。
 */
export function SqlInitModal({ visible, value, onChangeText, onClose, title, hint, placeholder, onTitleChange, titlePlaceholder, titleMaxLength, onSave, saveDisabled, onDelete, restoreFocusTrigger = 0, notice, children }: Props) {
  const theme = useTheme();
  const bandAvoid = useBandAvoidingStyle();
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const handleCopy = useCallback(async () => {
    if (!value.trim()) return;
    await Clipboard.setStringAsync(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1000);
  }, [value]);
  // 記号パレット（カード編集の土台の欄と同じ）。出すのは本文の欄にカーソルがあるときだけ＝名前の欄の入力中に押すと本文へ入ってしまう
  const inputRef = useRef<TextInputInstance>(null);
  const [inputFocused, setInputFocused] = useState(false);
  const titleRef = useRef<TextInputInstance>(null);
  const [titleFocused, setTitleFocused] = useState(false);
  // J/K の枠。開いた時点は本文（カーソルも本文）。巡回は タイトル → 本文 → なし。青＝選んでいる／オレンジ＝入力中
  const [focusStop, setFocusStop] = useState<'title' | 'body' | null>('body');
  const keyboardShortcutsEnabled = useSettingsStore((s) => s.keyboardShortcutsEnabled);
  const ringStyle = (field: 'title' | 'body') => (keyboardShortcutsEnabled && focusStop === field
    ? { borderWidth: 2, borderColor: (field === 'title' ? titleFocused : inputFocused) ? EDITING_BORDER : theme.colors.primary }
    : null);
  const lastFieldRef = useRef<'title' | 'body'>('body');
  const focusField = useCallback((field: 'title' | 'body') => {
    (field === 'title' ? titleRef : inputRef).current?.focus();
  }, []);
  useEffect(() => {
    if (restoreFocusTrigger > 0) focusField(lastFieldRef.current);
  }, [restoreFocusTrigger, focusField]);
  const handleChangeText = useCallback((text: string) => onChangeText(normalizeCodeText(text)), [onChangeText]);
  const { insertPair, selection, handleSelectionChange, initCursorPosition } = useInsertPair(value, handleChangeText, inputRef);
  // このシートは土台を切り替えて使い回す＝開いたら末尾から（autoFocus のカーソルと同じ位置）
  const resetCursor = useEffectEvent(() => { initCursorPosition(value.length); });
  useEffect(() => {
    if (!visible) return;
    resetCursor();
    lastFieldRef.current = 'body';
  }, [visible]);
  // 開いたら本文から（レンダー中に直す＝062 の形）
  const [prevVisible, setPrevVisible] = useState(visible);
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    setFocusStop('body');
  }
  // 位置と高さは共通フックへ（`DeckStagesModal` と同じ規則。経緯・注意点はフック側のコメント参照）。
  const { sheetLift, sheetMaxHeight } = useSheetKeyboardLift();

  // シートを閉じる際にキーボードを確実に閉じる。autoFocus の入力欄を開いたまま
  // 背景タップ・完了ボタン・親 unmount で閉じると、キーボード非表示通知が届かず
  // グローバル状態が固着して他画面が無限スクロールになるのを防ぐ。
  useEffect(() => {
    if (!visible) Keyboard.dismiss();
  }, [visible]);
  useEffect(() => () => Keyboard.dismiss(), []);

  // Esc＝入力中ならカーソルを外す（枠は残す＝そこから J/K で移る）→ 枠を外す → 閉じる（確定＝ライブ値を保持）。
  // デッキ編集・カード編集の Esc と同じ順番。編集中も発火する。非表示中は親画面の Esc に委ねるため visible でガードする。
  const moveFocusStop = (dir: 1 | -1) => {
    const stops: ('title' | 'body' | null)[] = onTitleChange ? ['title', 'body', null] : ['body', null];
    setFocusStop((cur) => stops[(stops.indexOf(cur) + dir + stops.length) % stops.length]);
  };
  // 入力欄にカーソルがあるときは J/K・Return・Delete は入力欄が受け取る（034 の住み分け）
  useKeyCommands([
    { input: 'j', handler: () => moveFocusStop(1) },
    { input: 'k', handler: () => moveFocusStop(-1) },
    { input: KeyCommand.keyInputEnter, handler: () => { if (focusStop) focusField(focusStop); } },
    ...(onDelete ? [{ input: KEY_DELETE_ANY, handler: onDelete }] : []),
  ], visible);
  useKeyCommands([
    {
      input: KeyCommand.keyInputEscape,
      handler: () => {
        if (!visible) return;
        if (inputFocused || titleFocused) {
          inputRef.current?.blur();
          titleRef.current?.blur();
          return;
        }
        if (focusStop) { setFocusStop(null); return; }
        onClose();
      },
    },
    ...(onSave ? [{ input: 's', modifierFlags: KeyCommand.keyModifierCommand, handler: () => { if (visible && !saveDisabled) onSave(); } }] : []),
  ]);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      {/* 位置決めは `useSheetKeyboardLift`（KeyboardAvoidingView を使わない理由もそちらに記載）。
          持ち上げた分は下端の spacer View で埋める＝背後の保存ボタンを透けさせない。 */}
      <View style={[styles.overlay, bandAvoid]}>
        <Pressable style={styles.closeArea} onPress={onClose} />
        <View style={[styles.sheet, { backgroundColor: theme.colors.surface, maxHeight: sheetMaxHeight }]}>
            <View style={styles.header}>
              {/* 下書きの編集面は入力系モーダルのヘッダーと同じ並び（✕・中央のタイトル・✓） */}
              {onSave && (
                <View style={styles.draftSide}>
                  <HeaderGlassButton icon="close" color={theme.colors.textSecondary} onPress={onClose} />
                </View>
              )}
              {onTitleChange ? (
                <TextInput
                  ref={titleRef}
                  style={[styles.title, styles.titleInput, { backgroundColor: theme.colors.background, color: theme.colors.text, fontSize: theme.fontSize.lg, borderColor: theme.colors.inputBorder }, ringStyle('title')]}
                  onFocus={() => { lastFieldRef.current = 'title'; setTitleFocused(true); setFocusStop('title'); }}
                  onBlur={() => setTitleFocused(false)}
                  value={title ?? ''}
                  onChangeText={onTitleChange}
                  maxLength={titleMaxLength}
                  placeholder={titlePlaceholder}
                  placeholderTextColor={theme.colors.textTertiary}
                  returnKeyType="done"
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                />
              ) : (
                <Text
                  style={[styles.title, !!onSave && styles.draftTitle, { color: theme.colors.text, fontSize: theme.fontSize.lg }]}
                  numberOfLines={1}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                >
                  {title ?? t('deck.sqlInitLabel')}
                </Text>
              )}
              <View style={[styles.headerRight, !!onSave && styles.draftSide]}>
                {/* 説明は ⓘ で開閉（既定は閉じる）。タイトル位置は土台の名前入力なので、
                    見出し行を増やさずヘッダーのボタン群に並べる（キーボード時は縦が特に貴重）。 */}
                {!notice && (
                  <Pressable onPress={() => setShowInfo((v) => !v)} hitSlop={8} style={styles.infoBtn}>
                    <Ionicons
                      name={showInfo ? 'information-circle' : 'information-circle-outline'}
                      size={22}
                      color={theme.colors.textTertiary}
                    />
                  </Pressable>
                )}
                {onDelete && (
                  <Pressable onPress={onDelete} hitSlop={8} style={styles.infoBtn}>
                    <Ionicons name="trash-outline" size={22} color={theme.colors.danger} />
                  </Pressable>
                )}
                <Pressable
                  onPress={onSave ?? onClose}
                  disabled={!!onSave && saveDisabled}
                  hitSlop={8}
                  style={[styles.doneBtn, !!onSave && saveDisabled && { opacity: 0.4 }]}
                >
                  <Ionicons name="checkmark-sharp" size={26} color={theme.colors.primary} />
                </Pressable>
              </View>
            </View>
            {!!notice && (
              <Text
                style={[styles.notice, { color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }]}
                maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
              >
                {notice}
              </Text>
            )}
            {showInfo && !notice && (
              <View style={[styles.infoBox, { backgroundColor: theme.colors.background }]}>
                <Text
                  style={[styles.hint, { color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }]}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
                >
                  {hint ?? t('deck.sqlInitHint')}
                </Text>
              </View>
            )}
            <View style={styles.inputArea}>
            <TextInput
              style={[styles.input, !!value.trim() && styles.inputWithCopy, { backgroundColor: theme.colors.background, borderColor: theme.colors.inputBorder, color: theme.colors.text, fontSize: theme.fontSize.md }, ringStyle('body')]}
              placeholder={placeholder ?? t('deck.sqlInitPlaceholder')}
              placeholderTextColor={theme.colors.textTertiary}
              ref={inputRef}
              value={value}
              selection={selection}
              onChangeText={handleChangeText}
              onSelectionChange={handleSelectionChange}
              onFocus={() => { lastFieldRef.current = 'body'; setInputFocused(true); setFocusStop('body'); }}
              onBlur={() => setInputFocused(false)}
              multiline
              autoFocus
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              textAlignVertical="top"
              maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
            />
            {/* 本文のコピーは本文の右上（コードブロック・ソースの表示と同じ位置）。文字が潜らないよう入力欄の右に余白を取る */}
            {!!value.trim() && (
              <Pressable onPress={handleCopy} hitSlop={8} style={[styles.copyBtn, copied && { backgroundColor: COPY_DONE_BG }]}>
                <Ionicons name={copied ? 'checkmark-sharp' : 'copy-outline'} size={theme.fontSize.sm} color={copied ? COPY_DONE_COLOR : theme.colors.textSecondary} />
              </Pressable>
            )}
            </View>
            <SymbolPalette visible={inputFocused} onInsertPair={insertPair} theme={theme} onSurface />
        </View>
        {/* 持ち上げた分の隙間を**シートと同じ色で塗る**（marginBottom の代わり）。透明のままだと
            親のデッキ編集画面の保存/削除ボタンが暗幕越しに透けて「押せそう」に見えるため。
            キーボード表示中は sheetLift がキーボード高さになるが、その領域はキーボードが覆うので
            塗っても見えない（閉じると保存ボタンをちょうど隠す高さに戻る）。 */}
        <View style={{ height: sheetLift, backgroundColor: theme.colors.surface }} />
      </View>
      {children}
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'flex-end',
  },
  closeArea: { flex: 1 },
  sheet: {
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingTop: 12,
    paddingHorizontal: 16,
    paddingBottom: 16,
    height: '80%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 12,
  },
  title: { fontWeight: '700' },
  // 名前編集時（044）：見出しの見た目を保ちつつ入力欄と分かる程度の枠だけ足す
  titleInput: { flex: 1, borderWidth: 1, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4, marginRight: 8 },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 6,
  },
  infoBtn: {
    paddingHorizontal: 4,
  },
  copyBtn: {
    position: 'absolute',
    top: 8,
    right: 8,
    padding: 4,
    borderRadius: 4,
  },
  // 下書きの編集面：タイトルが画面の中央に来るよう、左右の幅をそろえる
  draftSide: { width: 44 },
  draftTitle: { flex: 1, textAlign: 'center' },
  doneBtn: {
    paddingHorizontal: 4,
  },
  // 説明ボックス（設定画面の syncInfoBox と同じ見た目：背景色は theme.colors.background＝
  // 土台の行と同じ色で、カードテーマにも追従する）。
  infoBox: { borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 12 },
  hint: { lineHeight: 20 },
  inputArea: { flex: 1 },
  inputWithCopy: { paddingRight: 40 },
  notice: { lineHeight: 20, marginBottom: 10 },
  input: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontFamily: 'monospace',
    lineHeight: 20,
  },
});
