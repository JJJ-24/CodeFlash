import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { Animated, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions, type TextInputInstance } from 'react-native';
import Markdown, { MarkdownIt } from 'react-native-markdown-display';
import { useTranslation } from 'react-i18next';
// gesture-handler 3 の ScrollView は新 API の実装で、旧 API の Gesture（カード送り・ドラッグ並べ替え）と関係を結べないので旧実装を使う
import { LegacyScrollView as GHScrollView } from 'react-native-gesture-handler';
import * as Clipboard from 'expo-clipboard';
import { Ionicons } from '@expo/vector-icons';

import markdownItMark from 'markdown-it-mark';

import { BlockItemHeader } from './BlockItemHeader';
import { CaretProbe } from './CaretProbe';
import { MarkdownPalette } from './MarkdownPalette';
import { MarkdownHelpModal } from './MarkdownHelpModal';
import { useLatestRef } from '@/hooks/useLatestRef';
import { useTapToEdit } from '@/hooks/useTapToEdit';
import { markdownItHighlightColor } from '@/lib/editor/markdownHighlight';
import { markdownItIns } from '@/lib/editor/markdownItIns';
import { markdownItCjkFriendly } from '@/lib/editor/markdownItCjkFriendly';
import { markdownFenceRule } from '@/lib/editor/markdownFenceRule';
import { markdownTableStyles } from '@/lib/editor/markdownTableStyles';
import { useTheme, MAX_FONT_MULTIPLIER, HIGHLIGHT_COLORS, CODE_STATE_HEADERS, COPY_DONE_COLOR, COPY_DONE_BG } from '@/lib/theme';
import { applyAction, type MdAction, type Sel } from '@/lib/editor/applyMarkdown';
import type { TextBlock } from '@/types';
import { isBlurKeepingEdit, markEditHeld } from '@/lib/alertFocus';

// linkify: 生URL を自動リンク化 / markdownItMark: ==文字== をハイライト（<mark>）化 /
// markdownItHighlightColor: ==g|…== ==p|…== の色プレフィックスを解釈（複数色ハイライト）/
// markdownItCjkFriendly: CJK の約物（`「」` 等）に隣接した記法も効かせる（学習画面と同じ設定にする）
const markdownItLinkify = MarkdownIt({ linkify: true })
  .use(markdownItMark)
  .use(markdownItHighlightColor)
  .use(markdownItIns)
  .use(markdownItCjkFriendly);
// linkify の fuzzyLink（スキーマ無しの「それっぽい文字列」を自動リンク化）は切る。
// `.id` `.io` `.co` `.dev` などは実在の TLD なので、`dataset.id` のようなコード片が
// ドメインと誤判定されてリンクになってしまうため。https:// 付きの URL は従来どおりリンク化される。
markdownItLinkify.linkify.set({ fuzzyLink: false });
// 字下げコードブロックは無効（理由は BlocksView 側のコメント参照）。**学習画面と同じ設定にする**＝
// プレビューと本番の見た目が食い違わないようにするため、片方だけ変えないこと。
markdownItLinkify.disable('code');

interface Props {
  block: TextBlock;
  isPreview: boolean;
  onChange: (content: string) => void;
  onDelete: () => void;
  autoFocus?: boolean;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  collapsed?: boolean;
  flashTrigger?: number;
  onCollapsedDoubleTap?: () => void;
  onFocusInput?: () => void;
  /** キーボードナビゲーションでこのブロックが選択されているか */
  isFocused?: boolean;
  /** BlockEditor から編集開始を指示するトリガー（値が変化するたびにフォーカス） */
  editTrigger?: number;
  /** 054：アラートをキャンセルしたとき、**最後のカーソル位置のまま**編集を再開するトリガー（editTrigger は末尾へ置く） */
  restoreTrigger?: number;
  /** BlockEditor からフォーカス解除を指示するトリガー（値が変化するたびにブラー） */
  blurTrigger?: number;
  /** TextInput のフォーカスが外れたとき BlockEditor に通知するコールバック */
  onEditBlur?: () => void;
  /** マウント時の autoFocus が実行されたとき BlockEditor に通知するコールバック */
  onAutoFocused?: () => void;
  /** 033 Phase5: 編集開始時に、このブロックの装飾適用関数を BlockEditor へ登録（Cmd+B 等のルーティング用） */
  onActivateApply?: (apply: (a: MdAction) => void) => void;
  /** 033 Phase5: 編集終了/アンマウント時に登録解除（親側で同一関数のときだけ解除する） */
  onDeactivateApply?: (apply: (a: MdAction) => void) => void;
  /**
   * 入力中のカーソルの行が動いたとき、その行の上端・下端（**このブロックの上端から**の距離）を通知する。
   * BlockEditor が見えていなければスクロールする（入力欄を包む横 ScrollView が iOS の自動スクロールを
   * 吸収しているため、カーソル追従はアプリ側でやる）。
   */
  onCaretMove?: (top: number, bottom: number) => void;
}

export function TextBlockItem({ block, isPreview, onChange, onDelete, autoFocus, onMoveUp, onMoveDown, collapsed, flashTrigger = 0, onCollapsedDoubleTap, onFocusInput, isFocused, editTrigger, restoreTrigger, blurTrigger, onEditBlur, onAutoFocused, onActivateApply, onDeactivateApply, onCaretMove }: Props) {
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const [focused, setFocused] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showMdHelp, setShowMdHelp] = useState(false);

  async function handleCopy() {
    await Clipboard.setStringAsync(block.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1000);
  }
  const inputRef = useRef<TextInputInstance>(null);

  // 装飾ツールバー用: 選択範囲を ref で追跡し、記法適用後はカーソルを内側へ移す。
  // 初期値は本文末尾（初回タップ時にカーソルが末尾へ＝従来挙動）。以後は onSelectionChange・
  // フォーカス系 effect が更新し、フォーカス時は onFocus がこの値を選択に復元して画面と一致させる。
  const selectionRef = useRef<Sel>({ start: block.content.length, end: block.content.length });
  const [pendingSelection, setPendingSelection] = useState<Sel | undefined>(undefined);

  // カーソル追従（`CaretProbe`）：カーソルの位置と、行の位置を出すための入力欄・ブロックの寸法
  const [caretEnd, setCaretEnd] = useState(block.content.length);
  const inputAreaYRef = useRef(0);
  const inputAreaHRef = useRef(0);
  const containerHRef = useRef(0);
  // 最後に測ったカーソルの行（入力欄の上端から）。⚠️ 寸法が変わったら測り直す＝編集に入った直後は装飾パレットがまだ無い
  //   古いブロックの高さで「最後の行の下」を求めることになり、パレットがキーボードに半分隠れた（2026-10-30）
  const lastProbeRef = useRef<{ t: number; b: number } | null>(null);

  const handleSelectionChange = useCallback((e: { nativeEvent: { selection: Sel } }) => {
    selectionRef.current = e.nativeEvent.selection;
    setCaretEnd(e.nativeEvent.selection.end);
    // プログラムでカーソルを移した直後の onSelectionChange で制御を解放（以後は非制御に戻す）
    setPendingSelection((prev) => (prev ? undefined : prev));
  }, []);

  // 最新の content/onChange を ref 経由で参照する。これによりインラインパレットへ渡す
  // 適用関数の identity を安定化し、毎レンダーで参照が変わって churn するのを防ぐ。
  // 062：最新の関数は描画が確定した直後に写す（useLatestRef）。呼ばれるのはパレット・キーの操作＝その後
  const applyImplRef = useLatestRef((action: MdAction) => {
    const result = applyAction(block.content, selectionRef.current, action);
    onChange(result.text);
    selectionRef.current = result.selection;
    setPendingSelection(result.selection);
  });
  const stableApply = useCallback((action: MdAction) => applyImplRef.current(action), [applyImplRef]);

  // フォーカス中でなくなった/アンマウントされた場合の保険。編集中ブロックが tab 切替等で
  // onBlur を経ずに消えても、親の activeApplyRef に stale な関数が残らないよう解除する
  // （親は同一関数のときだけ null 化するので、他ブロックがフォーカス済みなら無害）。
  const deactivateApply = useEffectEvent(() => { onDeactivateApply?.(stableApply); });
  useEffect(() => () => deactivateApply(), []);

  const enterEditMode = useCallback(() => {
    setFocused(true);
    setTimeout(() => inputRef.current?.focus(), 50);
  }, []);

  const tapToEdit = useTapToEdit(enterEditMode);

  const doubleTapCountRef = useRef(0);
  const doubleTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingFocusRef = useRef(false);
  const prevCollapsedRef = useRef(collapsed);
  const [flashAnim] = useState(() => new Animated.Value(0));
  const theme = useTheme();
  const isEmpty = block.content.trim() === '';

  useEffect(() => {
    if (flashTrigger > 0) {
      flashAnim.setValue(1);
      Animated.timing(flashAnim, { toValue: 0, duration: 600, useNativeDriver: true }).start();
    }
  }, [flashTrigger, flashAnim]);

  // 末尾にカーソルを置いて編集を始める（onFocus がこの値を復元する）
  const editAtEnd = useEffectEvent(() => {
    const len = block.content.length;
    selectionRef.current = { start: len, end: len };
    setFocused(true);
    setTimeout(() => inputRef.current?.focus(), 50);
  });
  // 作られたときの1回だけ。今の autoFocus を読むので useEffectEvent に入れる
  const focusOnMount = useEffectEvent(() => {
    if (autoFocus) { editAtEnd(); onAutoFocused?.(); }
  });
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- トリガーを受けて、入力欄の focus/blur と順番を守りながら変える（レンダー中へ移すと順番が逆になる・docs/062 Phase 4）
    focusOnMount();
  }, []);

  // E/Return での編集開始も末尾にカーソル（従来挙動を維持）
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- トリガーを受けて、入力欄の focus/blur と順番を守りながら変える（レンダー中へ移すと順番が逆になる・docs/062 Phase 4）
    if ((editTrigger ?? 0) > 0) editAtEnd();
  }, [editTrigger]);

  // 054：最後の選択（selectionRef）のまま再開する。⚠️ **入力欄を作る前に** pendingSelection を最後の選択にしておく
  //（入れないと、前回の編集開始時の選択で作られてから onFocus で最後の選択へ移る＝カーソルが一瞬末尾に出るちらつき）。
  useEffect(() => {
    if ((restoreTrigger ?? 0) > 0) {
      setPendingSelection({ ...selectionRef.current });
      setFocused(true); setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [restoreTrigger]);

  useEffect(() => {
    if ((blurTrigger ?? 0) > 0) { inputRef.current?.blur(); }
  }, [blurTrigger]);

  useEffect(() => {
    if (isPreview) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- トリガーを受けて、入力欄の focus/blur と順番を守りながら変える（レンダー中へ移すと順番が逆になる・docs/062 Phase 4）
      setFocused(false);
      inputRef.current?.blur();
    }
  }, [isPreview]);

  useEffect(() => {
    if (collapsed) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- トリガーを受けて、入力欄の focus/blur と順番を守りながら変える（レンダー中へ移すと順番が逆になる・docs/062 Phase 4）
      setFocused(false);
      inputRef.current?.blur();
    } else if (prevCollapsedRef.current === true) {
      setFocused(false);
      if (pendingFocusRef.current) {
        pendingFocusRef.current = false;
        setFocused(true);
        setTimeout(() => inputRef.current?.focus(), 100);
      }
    }
    prevCollapsedRef.current = collapsed;
  }, [collapsed]);

  function handleCollapsedPress() {
    doubleTapCountRef.current += 1;
    if (doubleTapCountRef.current === 1) {
      doubleTapTimerRef.current = setTimeout(() => {
        doubleTapCountRef.current = 0;
      }, 300);
    } else if (doubleTapCountRef.current >= 2) {
      if (doubleTapTimerRef.current) clearTimeout(doubleTapTimerRef.current);
      doubleTapCountRef.current = 0;
      pendingFocusRef.current = true;
      onCollapsedDoubleTap?.();
    }
  }

  const markdownStyles = useMemo(() => {
    if (isPreview) {
      // 学習画面（BlocksView）と同じスタイル
      return {
        body: { fontSize: theme.fontSize.lg, color: theme.colors.text, lineHeight: theme.fontSize.lg * 1.5 },
        heading1: { fontSize: theme.fontSize.xxxl, lineHeight: theme.fontSize.xxxl * 1.4, fontWeight: '700' as const, color: theme.colors.text, marginBottom: 8 },
        heading2: { fontSize: theme.fontSize.xxl, lineHeight: theme.fontSize.xxl * 1.4, fontWeight: '700' as const, color: theme.colors.text, marginBottom: 6 },
        heading3: { fontSize: theme.fontSize.xl, lineHeight: theme.fontSize.xl * 1.4, fontWeight: '700' as const, color: theme.colors.text, marginBottom: 4 },
        heading4: { fontSize: theme.fontSize.lg, lineHeight: theme.fontSize.lg * 1.4, fontWeight: '700' as const, color: theme.colors.text, marginBottom: 4 },
        heading5: { fontSize: theme.fontSize.md, lineHeight: theme.fontSize.md * 1.4, fontWeight: '700' as const, color: theme.colors.text, marginBottom: 4 },
        heading6: { fontSize: theme.fontSize.sm, lineHeight: theme.fontSize.sm * 1.4, fontWeight: '700' as const, color: theme.colors.text, marginBottom: 4 },
        strong: { fontWeight: 'bold' as const },
        em: { fontStyle: 'italic' as const },
        code_inline: {
          backgroundColor: theme.dark ? '#333333' : '#F0F0F0',
          fontFamily: 'monospace',
          fontSize: theme.fontSize.md,
          color: theme.colors.danger,
        },
        fence: { backgroundColor: '#1E1E1E', borderRadius: 6, padding: 12, color: '#D4D4D4', fontFamily: 'monospace', fontSize: theme.fontSize.md },
        // code_block（字下げコード）は disable('code') で出なくなったため未使用（BlocksView 側の注参照）
        code_block: { fontFamily: 'monospace', fontSize: theme.fontSize.md, color: '#D4D4D4', backgroundColor: '#1E1E1E' },
        link: { color: '#3B82F6', textDecorationLine: 'underline' as const },
        blockquote: {
          backgroundColor: theme.dark ? '#2A2A2A' : '#F0F0F0',
          borderLeftWidth: 4,
          borderLeftColor: theme.colors.textSecondary,
          paddingHorizontal: 12,
          paddingVertical: 4,
          marginVertical: 4,
        },
        ...markdownTableStyles(theme),
      };
    }
    return {
      body: { fontSize: theme.fontSize.md, color: theme.colors.text, lineHeight: theme.fontSize.md * 1.5 },
      heading1: { fontSize: theme.fontSize.xl, fontWeight: '700' as const, color: theme.colors.text, marginBottom: 0 },
      heading2: { fontSize: theme.fontSize.lg, fontWeight: '700' as const, color: theme.colors.text, marginBottom: 0 },
      heading3: { fontSize: theme.fontSize.md, fontWeight: '700' as const, color: theme.colors.text, marginBottom: 0 },
      heading4: { fontSize: theme.fontSize.md, fontWeight: '700' as const, color: theme.colors.text, marginBottom: 0 },
      heading5: { fontSize: theme.fontSize.sm, fontWeight: '700' as const, color: theme.colors.text, marginBottom: 0 },
      heading6: { fontSize: theme.fontSize.xs, fontWeight: '700' as const, color: theme.colors.text, marginBottom: 0 },
      strong: { fontWeight: 'bold' as const },
      em: { fontStyle: 'italic' as const },
      code_inline: {
        backgroundColor: theme.dark ? '#333333' : '#F0F0F0',
        fontFamily: 'monospace',
        fontSize: theme.fontSize.sm,
        color: theme.colors.danger,
      },
      fence: { backgroundColor: '#1E1E1E', borderRadius: 6, padding: 12, color: '#D4D4D4', fontFamily: 'monospace', fontSize: theme.fontSize.sm },
      code_block: { fontFamily: 'monospace', fontSize: theme.fontSize.sm, color: '#D4D4D4', backgroundColor: '#1E1E1E' },
      link: { color: '#3B82F6', textDecorationLine: 'underline' as const },
      blockquote: {
        backgroundColor: theme.dark ? '#2A2A2A' : '#F0F0F0',
        borderLeftWidth: 4,
        borderLeftColor: theme.colors.textSecondary,
        paddingHorizontal: 12,
        paddingVertical: 4,
        marginVertical: 4,
      },
      ...markdownTableStyles(theme),
    };
  }, [theme, isPreview]);

  const highlightColors = HIGHLIGHT_COLORS[theme.dark ? 'dark' : 'light'];
  const linkRule = useMemo(() => ({
    link: (node: any, children: any) => (
      <Pressable
        key={node.key}
        onPress={() => Linking.openURL(node.attributes.href)}
        style={({ pressed }) => pressed ? { backgroundColor: 'rgba(59,130,246,0.15)', borderRadius: 3 } : undefined}
      >
        <Text style={{ color: '#3B82F6', textDecorationLine: 'underline' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>{children}</Text>
      </Pressable>
    ),
    // ハイライト（==文字== / ==g|文字== / ==p|文字==）。node.attributes.hl（g/p、無しは黄）で
    // 背景色を選ぶ。背景色のみ指定し文字色は親から継承させる。
    mark: (node: any, children: any) => (
      <Text key={node.key} style={{ backgroundColor: highlightColors[(node.attributes?.hl as 'g' | 'p') ?? 'y'] ?? highlightColors.y }}>{children}</Text>
    ),
    // アンダーライン（++文字++）。色は親から継承し下線のみ付ける。
    ins: (node: any, children: any) => (
      <Text key={node.key} style={{ textDecorationLine: 'underline' }}>{children}</Text>
    ),
    // コードフェンス（```js …）を言語に応じてハイライトする（下の fence スタイルの代わり）。
    // 文字サイズは markdownStyles の fence と揃える（プレビューは md・編集中は sm）。
    // ドラッグリスト（NestableDraggableFlatList）の中なので、フェンスの横スクロールは
    // RNGH の ScrollView を使う（標準だとジェスチャーに奪われる。CodeBlockItem と同じ事情）。
    ...markdownFenceRule({
      background: '#1E1E1E',
      fontSize: isPreview ? theme.fontSize.md : theme.fontSize.sm,
      ScrollComponent: GHScrollView,
    }),
  }), [highlightColors, isPreview, theme.fontSize.md, theme.fontSize.sm]);

  const emitCaret = () => {
    const p = lastProbeRef.current;
    if (!p || !onCaretMove) return;
    const top = inputAreaYRef.current + p.t;
    const bottom = inputAreaYRef.current + p.b;
    // 最後の行にいるときは、入力欄の下（装飾パレット・ブロックの下端）と次のブロックの頭まで見せる＝次に押す
    // パレットと次のブロックとの境目が見えている（入力欄の高さは改行の直後はまだ古い＝それでも「最後の行」と判定される側に倒れる。
    // 新しい寸法が届けば onLayout からもう一度呼ばれる）
    const inputBottom = inputAreaYRef.current + inputAreaHRef.current;
    const onLastLine = bottom >= inputBottom - INPUT_PADDING_V - 2;
    const below = containerHRef.current - inputBottom;
    onCaretMove(top, onLastLine && below >= 0 ? bottom + INPUT_PADDING_V + below + NEXT_BLOCK_PEEK : bottom);
  };

  return (
    <View onLayout={(e) => { containerHRef.current = e.nativeEvent.layout.height; if (focused) emitCaret(); }} style={[
      styles.container,
      isPreview
        // プレビューは枠線も背景も無いので overflow:hidden 不要。むしろ container の borderRadius:10 で
        // fence（角丸6）の四隅がクリップされ欠けて見えるため overflow:'visible' に戻す（ダークで顕著）。
        ? { backgroundColor: 'transparent', borderWidth: 0, overflow: 'visible' }
        : { backgroundColor: theme.colors.surface, borderColor: flashTrigger > 0 ? theme.colors.primary : focused ? '#FB8C00' : isFocused ? theme.colors.primary : theme.colors.inputBorder, borderWidth: (focused || isFocused) ? 2 : 1 },
    ]}>
      {!isPreview && (
        <BlockItemHeader
          onMoveUp={onMoveUp}
          onMoveDown={onMoveDown}
          onDelete={onDelete}
          collapsed={collapsed}
          isEmpty={isEmpty}
          onHeaderPress={focused ? () => { inputRef.current?.blur(); } : undefined}
          hideDelete={isPreview}
          style={{
            backgroundColor: focused ? CODE_STATE_HEADERS[theme.dark ? 'dark' : 'light'].editing : isFocused ? CODE_STATE_HEADERS[theme.dark ? 'dark' : 'light'].focus : (theme.dark ? '#252525' : '#FAFAFA'),
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
          }}
        >
          <View style={styles.typeRow}>
            <Text style={[styles.typeLabel, { color: theme.colors.textTertiary, fontSize: theme.fontSize.lg }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>T</Text>
            {/* マークダウン記法の早見表。書きながら確認できるようにブロックのヘッダーに置く */}
            <Pressable onPress={() => setShowMdHelp(true)} hitSlop={10} accessibilityLabel={t('editor.mdHelpLabel')}>
              <Ionicons name="information-circle-outline" size={Math.max(theme.fontSize.lg, 20)} color={theme.colors.textTertiary} />
            </Pressable>
          </View>
        </BlockItemHeader>
      )}

      {collapsed ? (
        <Pressable onPress={handleCollapsedPress}>
          <Text
            style={[styles.collapsedPreview, { color: theme.colors.textTertiary, fontSize: theme.fontSize.sm }]}
            numberOfLines={2}
            maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
          >
            {block.content || t('editor.emptyTextBlock')}
          </Text>
        </Pressable>
      ) : isPreview ? (
        <View style={[styles.preview, isPreview && { paddingHorizontal: 0, paddingVertical: 0 }]}>
          <Markdown markdownit={markdownItLinkify} style={markdownStyles} rules={linkRule}>{block.content}</Markdown>
          {block.content.trim() ? (
            <Pressable style={[styles.copyBtn, copied && { backgroundColor: COPY_DONE_BG }]} onPress={handleCopy} hitSlop={8}>
              <Ionicons name={copied ? 'checkmark-sharp' : 'copy-outline'} size={theme.fontSize.sm} color={copied ? COPY_DONE_COLOR : '#4B5563'} />
            </Pressable>
          ) : null}
        </View>
      ) : (
        <View style={styles.inputArea} onLayout={(e) => { inputAreaYRef.current = e.nativeEvent.layout.y; inputAreaHRef.current = e.nativeEvent.layout.height; if (focused) emitCaret(); }}>
          {focused && onCaretMove ? (
            <CaretProbe
              text={block.content}
              caretEnd={caretEnd}
              style={[styles.input, { fontSize: theme.fontSize.md, width: width - 32 }]}
              paddingTop={INPUT_PADDING_V}
              onCaret={(t, b) => { lastProbeRef.current = { t, b }; emitCaret(); }}
            />
          ) : null}
          {focused ? (
            <ScrollView horizontal scrollEnabled={false} showsHorizontalScrollIndicator={false} style={{ width: width - 32 }}>
              <TextInput
                ref={inputRef}
                style={[styles.input, { color: theme.colors.text, fontSize: theme.fontSize.md, width: width - 32 }]}
                value={block.content}
                onChangeText={onChange}
                selection={pendingSelection}
                onSelectionChange={handleSelectionChange}
                multiline
                scrollEnabled={false}
                placeholder={t('editor.textBlockPlaceholder')}
                placeholderTextColor={theme.colors.textTertiary}
                onFocus={() => {
                  setFocused(true);
                  onFocusInput?.();
                  // Cmd+B 等の装飾ショートカットを、この編集中ブロックの適用関数へ橋渡し。
                  onActivateApply?.(stableApply);
                  // selectionRef（直前の選択）を選択 prop で復元し、画面の選択と内部 ref を必ず一致させる。
                  // プログラム的フォーカスでは iOS が末尾/前回選択のどちらを表示するか不定で
                  // onSelectionChange も発火しないことがあるため、ここで確定させる（これをしないと
                  // 「画面は選択あり／ref は末尾」の食い違いでツールバーが末尾に作用してしまう）。
                  // tap 再フォーカス＝前回選択が戻り即装飾でき、E/自動フォーカスは上の effect が末尾を入れる。
                  setPendingSelection({ ...selectionRef.current });
                }}
                // ショートカット一覧を開くためにカーソルを外しただけ＝編集を続ける（閉じたら restoreTrigger で戻る）
                onBlur={() => { if (isBlurKeepingEdit()) { markEditHeld(); return; } setFocused(false); onDeactivateApply?.(stableApply); onEditBlur?.(); }}
                textAlignVertical="top"
                autoCorrect={false}
                spellCheck={false}
                maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
              />
            </ScrollView>
          ) : (
            <View {...tapToEdit}>
              <Text
                style={[styles.input, { color: block.content ? theme.colors.text : theme.colors.textTertiary, fontSize: theme.fontSize.md, fontStyle: block.content ? 'normal' : 'italic' }]}
                maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
              >
                {block.content || t('editor.textBlockPlaceholder')}
              </Text>
            </View>
          )}
          {block.content.trim() ? (
            <Pressable style={[styles.copyBtn, copied && { backgroundColor: COPY_DONE_BG }]} onPress={handleCopy} hitSlop={8}>
              <Ionicons name={copied ? 'checkmark-sharp' : 'copy-outline'} size={theme.fontSize.sm} color={copied ? COPY_DONE_COLOR : '#4B5563'} />
            </Pressable>
          ) : null}
        </View>
      )}

      {/* 装飾パレット（ブロック直下にインライン描画）。フォーカス中＝編集中のみ表示。 */}
      <MarkdownPalette visible={focused && !isPreview} onAction={stableApply} theme={theme} />

      <Animated.View
        style={[StyleSheet.absoluteFill, { opacity: flashAnim, backgroundColor: theme.colors.primaryLight, borderRadius: 10 }]}
        pointerEvents="none"
      />

      <MarkdownHelpModal visible={showMdHelp} onClose={() => setShowMdHelp(false)} />
    </View>
  );
}

/** 入力欄の上下の余白（カーソル追従の計算でも使う） */
const INPUT_PADDING_V = 12;
/** 最後の行を入力中、ブロックの下に続けて見せるぶん（次のブロックのヘッダーの頭が見える。16 では Split View で境目あたりにしか見えなかった） */
const NEXT_BLOCK_PEEK = 36;

const styles = StyleSheet.create({
  container: {
    borderRadius: 10,
    borderWidth: 1,
    overflow: 'hidden',
  },
  typeRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  typeLabel: { fontWeight: '700' },
  input: {
    paddingHorizontal: 14,
    paddingVertical: INPUT_PADDING_V,
    minHeight: 80,
    lineHeight: 22,
  },
  preview: { paddingHorizontal: 14, paddingVertical: 12, position: 'relative' },
  inputArea: { position: 'relative' },
  copyBtn: {
    position: 'absolute',
    top: 8,
    right: 8,
    padding: 4,
    backgroundColor: 'rgba(0,0,0,0.08)',
    borderRadius: 4,
  },
  collapsedPreview: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    lineHeight: 20,
  },
});
