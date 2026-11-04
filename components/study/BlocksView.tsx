import { useEffect, useEffectEvent, useMemo, useRef, useState, useCallback, type RefObject } from 'react';
import { Dimensions, Keyboard, Linking, Pressable, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { Ionicons } from '@expo/vector-icons';

import Markdown, { MarkdownIt } from 'react-native-markdown-display';
import markdownItMark from 'markdown-it-mark';
import { useTranslation } from 'react-i18next';

import { Image } from 'expo-image';
import { registerAlertRestoreProvider } from '@/lib/alertFocus';
import { useFlipSuppress } from '@/lib/FlipSuppressContext';
import { isRemoteKeyboardEvent } from '@/lib/keyboardEvent';
import { resolveImageUri, imageMaxWidth } from '@/lib/image';
import { markdownItHighlightColor } from '@/lib/editor/markdownHighlight';
import { markdownItIns } from '@/lib/editor/markdownItIns';
import { markdownItCjkFriendly } from '@/lib/editor/markdownItCjkFriendly';
import { markdownFenceRule } from '@/lib/editor/markdownFenceRule';
import { markdownTableStyles } from '@/lib/editor/markdownTableStyles';
import { useTheme, MAX_FONT_MULTIPLIER, HIGHLIGHT_COLORS, COPY_DONE_COLOR, COPY_DONE_BG } from '@/lib/theme';
import type { Block, CodeBlock, DeckImage, DeckStage, ImageBlock, TextBlock } from '@/types';
import type { OutputKeyTrigger } from '@/components/code/ExecutionOutput';
import { CodeRunnerView } from './CodeRunnerView';
import { ZoomableImage } from './ZoomableImage';

// 生URL も自動リンク化する。リンクは linkRule でインラインの Text として描画するため
// （Pressable を使わない）、本文と同じフォントサイズで流れて表示がズレない。
// markdownItMark: ==文字== をハイライト（<mark>）化（編集プレビューと表示を揃える）。
// markdownItHighlightColor: ==g|…== ==p|…== の色プレフィックスを解釈（編集プレビューと揃える）。
// markdownItCjkFriendly: `あいうえお==「かきくけこ」==` のように CJK の約物に隣接した記法も効かせる。
const mdInstance = MarkdownIt({ linkify: true })
  .use(markdownItMark)
  .use(markdownItHighlightColor)
  .use(markdownItIns)
  .use(markdownItCjkFriendly);
// linkify の fuzzyLink（スキーマ無しの「それっぽい文字列」を自動リンク化）は切る。
// `.id` `.io` `.co` `.dev` などは実在の TLD なので、`dataset.id` のようなコード片が
// ドメインと誤判定されてリンクになってしまうため。https:// 付きの URL は従来どおりリンク化される。
mdInstance.linkify.set({ fuzzyLink: false });
// **字下げコードブロックを無効にする**（`disable('code')`）。CommonMark では空行のあとに
// 半角スペース4つ以上で始まる行がコードブロックになるが、テキストブロックは自然文や図解を
// 書く場所なので、罫線や空白で見た目を整えただけの行が黒背景のコードとして描画されてしまう
// （「複数行テキスト：」の枠を空白で描いた行が該当し、実際に報告された）。原因が
// 「半角スペースの数」という見えないものなので、踏んだときに気づきにくいのも悪い。
// コードを見せる手段はフェンス（```）に一本化されており（パレット・ハイライト・TSV往復とも
// フェンス前提）、**フェンスは disable('code') 後も従来どおり動く**（実測確認済み）。
// MDX v2 も同じ理由で字下げコードブロックを廃止している。
mdInstance.disable('code');

/**
 * リンクのタップは linkRule 側で処理するので、ライブラリ既定のオープン動作は無効化する。
 *
 * **必ずモジュール定数にすること**（インラインの `() => false` にしない）。`Markdown` は
 * `React.memo` だが、props が1つでも毎回別物になると memo が外れて再レンダーする。そして
 * このライブラリは**再レンダーのたびに AST を作り直し、ノードの key をグローバル連番
 * （`getUniqueID`）で振り直す**ため、React から見ると全ノードが別物＝**subtree ごと再マウント**に
 * なる。コードフェンスの横スクロール位置のような子の状態はそこで失われる（学習タイマー作動中は
 * 毎秒再レンダーが走るため、1秒ごとにスクロールが先頭へ戻る不具合として現れた）。
 */
const denyLinkPress = () => false;

function TextBlockCopyBtn({ content, suppress }: { content: string; suppress: () => void }) {
  const [copied, setCopied] = useState(false);
  const theme = useTheme();
  const handleCopy = useCallback(async () => {
    await Clipboard.setStringAsync(content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1000);
  }, [content]);
  return (
    <Pressable style={[styles.textCopyBtn, copied && { backgroundColor: COPY_DONE_BG }]} onPress={handleCopy} onTouchStart={suppress} hitSlop={8}>
      <Ionicons name={copied ? 'checkmark-sharp' : 'copy-outline'} size={theme.fontSize.sm} color={copied ? COPY_DONE_COLOR : '#4B5563'} />
    </Pressable>
  );
}

interface Props {
  blocks: Block[];
  editableCode?: boolean;
  editedContents?: Record<number, string>;
  onCodeBlockChange?: (index: number, text: string) => void;
  onEditFocus?: () => void;
  onEditBlur?: () => void;
  /** 実行ボタン経由での編集終了時にキーボードフォーカスを強制復元するコールバック */
  onForceKeyboardFocus?: () => void;
  runTrigger?: number;
  editTrigger?: number;
  /** 058：⌘R＝編集中でもカーソルを残したまま実行 */
  runKeepEditTrigger?: number;
  /** 058：選択中のコードブロックのプレビュー枠のキー操作（V・⇧F・⇧R） */
  outputTrigger?: OutputKeyTrigger | null;
  exitAllEditTrigger?: number;
  selectedCodeBlockIdx?: number | null;
  onSelectCodeBlock?: (codeBlockIdx: number) => void;
  scrollRef?: RefObject<ScrollViewInstance | null>;
  scrollBaseYRef?: RefObject<number>;
  /** 058：親の ScrollView の今のスクロール位置（必要な分だけスクロールするため） */
  scrollYRef?: RefObject<number>;
  /** デッキ共通の SQL 初期化（SQL コードブロック実行時に本体の前に流す） */
  deckSqlStages?: DeckStage[];
  /** デッキ共通の HTML/CSS 土台（web 系コードブロックのプレビュー土台） */
  deckHtmlStages?: DeckStage[];
  /** デッキの HTML 画像ライブラリ（043）。CodeRunnerView へ素通しする */
  deckHtmlImages?: DeckImage[];
}

export function BlocksView({ blocks, editableCode, editedContents, onCodeBlockChange, onEditFocus, onEditBlur, onForceKeyboardFocus, onSelectCodeBlock, runTrigger, editTrigger, runKeepEditTrigger, outputTrigger, exitAllEditTrigger, selectedCodeBlockIdx, scrollRef, scrollBaseYRef, scrollYRef, deckSqlStages, deckHtmlStages, deckHtmlImages }: Props) {
  const { t } = useTranslation();
  const theme = useTheme();
  const { suppress } = useFlipSuppress();
  const containerYRef = useRef(0);
  const blockYPositions = useRef<Record<number, number>>({});
  const blockHeights = useRef<Record<number, number>>({});
  const kbHeightRef = useRef(0);
  // 058：各コードブロックの中での実行結果の先頭の位置
  const outputYPositions = useRef<Record<number, number>>({});
  // 現在編集中のブロック index（blocks 配列上の i）を管理
  const editingBlockIdxRef = useRef<number | null>(null);
  // CodeRunnerView に "別ブロックが編集中か" を伝えるための state（ref だけでは再描画されない）
  const [editingBlockIdx, setEditingBlockIdx] = useState<number | null>(null);
  const [exitEditTriggers, setExitEditTriggers] = useState<Record<number, number>>({});
  // ショートカット一覧・アラートは裏の入力欄のカーソルを外す（lib/alertFocus.ts）。コードの入力欄は編集をやめると
  // 消えるので、入力欄へ直接は戻せない＝「どのブロックを編集していたか」を覚えて再開する手段を渡す
  //（カード編集の BlockEditor と同じ。キャンセルで閉じたときだけ使われる）。
  const [restoreTriggers, setRestoreTriggers] = useState<Record<number, number>>({});
  useEffect(() => registerAlertRestoreProvider(() => {
    const idx = editingBlockIdxRef.current;
    if (idx === null) return null;
    return () => setRestoreTriggers((t) => ({ ...t, [idx]: (t[idx] ?? 0) + 1 }));
  }), []);

  // ブロック末尾（シンボルパレット含む）がキーボード上端より 16px 上に来るようスクロール。
  // measure() の pageY（ScrollView のスクリーン上 Y 座標）を使い、
  // "スクリーン高さ - キーボード高さ - ScrollView 上端" でキーボード上の実表示高さを正確に算出する。
  // svH - kh だけでは ScrollView の画面上位置を考慮しないため過小推計になる場合がある。
  // 058：範囲（上端〜下端）を**必要な分だけ**見せる。すでに見えていれば動かさない。収まるなら下端が見えるまで下げ、
  // 上端が隠れていれば上端へ。収まらなければ `preferEnd` なら下端（編集開始＝カーソルは末尾）、それ以外は上端（実行結果＝エラーを先に）。
  // 以前は常に「ブロック末尾を表示領域の最下部へ」送っていたため、画面の上の方にあるブロックでも編集を始めると最下部まで動いた。
  // 今のスクロール位置（scrollYRef）が無い呼び出し元では従来どおり末尾を最下部へ送る。
  function scrollRangeIntoView(top: number, bottom: number, kh: number, preferEnd: boolean, margin = 16) {
    if (!scrollRef?.current) return;
    (scrollRef.current as any).measure?.((
      _x: number, _y: number, _w: number, svH: number, _pageX: number, pageY: number
    ) => {
      const screenH = Dimensions.get('window').height;
      const visibleH = Math.max(80, Math.min(svH, screenH - kh - pageY));
      const current = scrollYRef?.current;
      let target: number;
      if (current === undefined) {
        target = bottom - visibleH + margin;
      } else if (bottom - top + margin * 2 <= visibleH) {
        target = current;
        if (bottom + margin > current + visibleH) target = bottom + margin - visibleH;
        if (top - margin < target) target = top - margin;
        if (Math.abs(target - current) < 1) return;
      } else {
        target = preferEnd ? bottom + margin - visibleH : top - margin;
      }
      scrollRef.current?.scrollTo({ y: Math.max(0, target), animated: true });
    });
  }

  // ブロック末尾（シンボルパレット含む＝編集中は実行結果を隠すのでブロック末尾がカーソルの近く）が隠れていれば見せる
  function scrollToBlockEnd(blockIdx: number, kh: number) {
    const base = scrollBaseYRef?.current ?? 0;
    const blockY = base + containerYRef.current + (blockYPositions.current[blockIdx] ?? 0);
    const blockH = blockHeights.current[blockIdx] ?? 0;
    scrollRangeIntoView(blockY, blockY + blockH, kh, true);
  }

  function handleEditRequest(blockIdx: number) {
    const prev = editingBlockIdxRef.current;
    if (prev !== null && prev !== blockIdx) {
      setExitEditTriggers(t => ({ ...t, [prev]: (t[prev] ?? 0) + 1 }));
    }
    editingBlockIdxRef.current = blockIdx;
    setEditingBlockIdx(blockIdx);
    onSelectCodeBlock?.(codeBlockIndexMap[blockIdx]);

    // FlipCard の 3D トランスフォームにより iOS の自動スクロールが機能しないため
    // レンダリング完了後（400ms）に手動スクロール。
    if (scrollRef?.current) {
      setTimeout(() => scrollToBlockEnd(blockIdx, kbHeightRef.current), 400);
    }
  }

  // 別 BlocksView でコードが実行・選択されたとき、この BlocksView の編集中ブロックを終了させる
  useEffect(() => {
    if (!exitAllEditTrigger) return;
    const prev = editingBlockIdxRef.current;
    if (prev !== null) {
      setExitEditTriggers(t => ({ ...t, [prev]: (t[prev] ?? 0) + 1 }));
      editingBlockIdxRef.current = null;
      setEditingBlockIdx(null);
    }
  }, [exitAllEditTrigger]);

  // キーボード表示完了時に編集中ブロックが隠れないよう再スクロールする
  const scrollEditingBlockAboveKeyboard = useEffectEvent((kh: number) => {
    const blockIdx = editingBlockIdxRef.current;
    if (blockIdx === null || !scrollRef?.current) return;
    scrollToBlockEnd(blockIdx, kh);
  });
  useEffect(() => {
    const show = Keyboard.addListener('keyboardWillShow', (e) => {
      if (isRemoteKeyboardEvent(e)) return;
      const kh = e.endCoordinates.height;
      kbHeightRef.current = kh;
      scrollEditingBlockAboveKeyboard(kh);
    });
    const hide = Keyboard.addListener('keyboardWillHide', (e) => {
      if (isRemoteKeyboardEvent(e)) return;
      kbHeightRef.current = 0;
    });
    return () => { show.remove(); hide.remove(); };
  }, []);

  // Tab キーでブロックが切り替わったら、そのブロックが画面内に入るようスクロール
  // 依存は選択だけ＝ブロックの中身が変わってもスクロールし直さない
  const scrollToCodeBlock = useEffectEvent((selectedIdx: number) => {
    let blockArrayIdx: number | undefined;
    let codeIdx = 0;
    for (let i = 0; i < blocks.length; i++) {
      if (blocks[i].type === 'code') {
        if (codeIdx === selectedIdx) { blockArrayIdx = i; break; }
        codeIdx++;
      }
    }
    if (blockArrayIdx === undefined) return;
    const idx = blockArrayIdx;
    const doScroll = () => {
      if (scrollRef?.current) {
        const base = scrollBaseYRef?.current ?? 0;
        const y = base + containerYRef.current + (blockYPositions.current[idx] ?? 0) - 8;
        scrollRef.current.scrollTo({ y: Math.max(0, y), animated: true });
      }
    };
    if (scrollBaseYRef) {
      // メモ欄のコードブロック: showMemo 展開と同時に呼ばれる場合があるため
      // onLayout が完了するまで少し待ってからスクロール
      const timer = setTimeout(doScroll, 100);
      return () => clearTimeout(timer);
    } else {
      doScroll();
    }
  });
  useEffect(() => {
    if (selectedCodeBlockIdx == null) return;
    return scrollToCodeBlock(selectedCodeBlockIdx);
  }, [selectedCodeBlockIdx]);

  // 実行ボタンが押されたとき、別のブロックが編集中なら終了させ、keyboard focus を強制復元する
  function handleRunRequest(blockIdx: number) {
    const prev = editingBlockIdxRef.current;
    if (prev !== null && prev !== blockIdx) {
      setExitEditTriggers(t => ({ ...t, [prev]: (t[prev] ?? 0) + 1 }));
      // 別ブロックの handleCodeEditBlur は switchingCodeBlockRef ガードで
      // setKeyboardInputKey をスキップする場合があるため、ここで強制復元する
      onForceKeyboardFocus?.();
    }
  }

  function handleEditBlur(blockIdx: number) {
    if (editingBlockIdxRef.current === blockIdx) {
      // このブロックが最後の編集ブロック → session に編集終了を通知
      editingBlockIdxRef.current = null;
      setEditingBlockIdx(null);
      onEditBlur?.();
    }
    // 別ブロックが既に編集を引き継いでいる場合は session に通知しない
    // （onEditBlur 内の keyboardRef.focus() が新ブロックの TextInput を blur させるため）
  }

  const markdownStyles = useMemo(() => ({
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
    fence: { backgroundColor: theme.cardTheme.codeBackground, borderRadius: 6, padding: 12, color: '#FFFFFF', fontFamily: 'monospace', fontSize: theme.fontSize.md },
    // `code_block`（字下げコード）は `mdInstance.disable('code')` で出なくなったため現状は未使用。
    // 判断を戻したときのために残してある（コードの表示は fence ルールが担当）。
    code_block: { fontFamily: 'monospace', fontSize: theme.fontSize.md, color: '#FFFFFF', backgroundColor: theme.cardTheme.codeBackground },
    link: { color: '#3B82F6', textDecorationLine: 'underline' as const },
    blockquote: {
      backgroundColor: theme.dark ? '#2A2A2A' : '#F0F0F0',
      borderLeftWidth: 4,
      borderLeftColor: theme.colors.textSecondary,
      paddingHorizontal: 12,
      paddingVertical: 4,
      marginVertical: 4,
    },
    ...markdownTableStyles(theme, 'card'),   // 学習カード上なのでカードテーマに追従させる
  }), [theme]);

  const linkRule = useMemo(() => ({
    // リンクはインラインの Text として描画する（Pressable=View だとテキストの流れを崩して
    // 表示がズレるため）。本文と同じフォントサイズで青字下線にし、長押しで開く。
    link: (node: any, children: any) => (
      <Text
        key={node.key}
        style={{ color: '#3B82F6', textDecorationLine: 'underline', fontSize: theme.fontSize.lg }}
        maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
        onLongPress={() => { suppress(); Linking.openURL(node.attributes.href); }}
      >
        {children}
      </Text>
    ),
    image: (node: any) => (
      <Image
        key={node.key}
        source={{ uri: node.attributes.src }}
        style={{ width: '100%', height: 200 }}
        contentFit="contain"
        accessibilityLabel={node.attributes.alt}
      />
    ),
    // ハイライト（==文字== / ==g|文字== / ==p|文字==）。node.attributes.hl（g/p、無しは黄）で
    // 背景色を選ぶ。背景色のみ指定し文字色は親から継承させる。
    mark: (node: any, children: any) => {
      const hl = HIGHLIGHT_COLORS[theme.dark ? 'dark' : 'light'];
      return <Text key={node.key} style={{ backgroundColor: hl[(node.attributes?.hl as 'g' | 'p') ?? 'y'] ?? hl.y }}>{children}</Text>;
    },
    // アンダーライン（++文字++）。色は親から継承し下線のみ付ける。
    ins: (node: any, children: any) => (
      <Text key={node.key} style={{ textDecorationLine: 'underline' }}>{children}</Text>
    ),
    // コードフェンス（```js …）を言語に応じてハイライトする（下の fence スタイルの代わり）
    ...markdownFenceRule({ background: theme.cardTheme.codeBackground, fontSize: theme.fontSize.md }),
  }), [suppress, theme.fontSize.lg, theme.fontSize.md, theme.dark, theme.cardTheme.codeBackground]);

  if (blocks.length === 0) {
    return <Text style={[styles.empty, { color: theme.colors.iconSubtle, fontSize: theme.fontSize.sm }]}>{t('card.noContent')}</Text>;
  }

  const codeBlockIndexMap: Record<number, number> = {};
  let codeIdx = 0;
  blocks.forEach((block, i) => {
    if (block.type === 'code') codeBlockIndexMap[i] = codeIdx++;
  });

  return (
    <View
      style={styles.container}
      onLayout={(e) => { containerYRef.current = e.nativeEvent.layout.y; }}
    >
      {blocks.map((block, i) => {
        if (block.type === 'text') {
          const textContent = (block as TextBlock).content;
          return (
            <View key={i} style={styles.textBlock}>
              {/* props はすべて参照が安定していること（denyLinkPress のコメント参照）。
                  1つでも毎回別物だと React.memo が外れ、マークダウンが丸ごと再マウントされる。 */}
              <Markdown markdownit={mdInstance} style={markdownStyles} onLinkPress={denyLinkPress} rules={linkRule}>{textContent}</Markdown>
              {textContent.trim() ? <TextBlockCopyBtn content={textContent} suppress={suppress} /> : null}
            </View>
          );
        }
        if (block.type === 'code') {
          return (
            <View
              key={i}
              onLayout={(e) => {
                blockYPositions.current[i] = e.nativeEvent.layout.y;
                blockHeights.current[i] = e.nativeEvent.layout.height;
              }}
            >
              <CodeRunnerView
                block={block as CodeBlock}
                editable={editableCode}
                editedContent={editedContents?.[i]}
                onContentChange={(text) => onCodeBlockChange?.(i, text)}
                onEditFocus={onEditFocus}
                onEditBlur={() => handleEditBlur(i)}
                onEditRequest={() => handleEditRequest(i)}
                onSelectRequest={() => onSelectCodeBlock?.(codeBlockIndexMap[i])}
                onRunRequest={() => handleRunRequest(i)}
                onForceKeyboardFocus={onForceKeyboardFocus}
                deckSqlStages={deckSqlStages}
                deckHtmlStages={deckHtmlStages}
                deckHtmlImages={deckHtmlImages}
                exitEditTrigger={exitEditTriggers[i]}
                runTrigger={codeBlockIndexMap[i] === selectedCodeBlockIdx ? runTrigger : undefined}
                editTrigger={codeBlockIndexMap[i] === selectedCodeBlockIdx ? editTrigger : undefined}
                restoreTrigger={restoreTriggers[i]}
                runKeepEditTrigger={codeBlockIndexMap[i] === selectedCodeBlockIdx ? runKeepEditTrigger : undefined}
                // 選ばれていないブロックは undefined＝対象外（選ばれた瞬間の値は発火しない＝ExecutionOutput）
                outputTrigger={codeBlockIndexMap[i] === selectedCodeBlockIdx ? outputTrigger ?? null : undefined}
                isSelected={codeBlockIndexMap[i] === selectedCodeBlockIdx}
                anotherBlockEditing={editingBlockIdx !== null && editingBlockIdx !== i}
                onRunStart={() => {
                  if (!scrollRef?.current) return;
                  // 出力レイアウト更新後（400ms）に実行結果を必要な分だけ見せる。収まらなければ先頭（エラー）を優先
                  //（058：以前は「ブロック末尾−300」へ送っていたため、プレビューの下まで進んでエラーが半分隠れた）
                  setTimeout(() => {
                    const base = scrollBaseYRef?.current ?? 0;
                    const y = base + containerYRef.current + (blockYPositions.current[i] ?? 0);
                    const h = blockHeights.current[i] ?? 0;
                    const outY = outputYPositions.current[i] ?? 0;
                    scrollRangeIntoView(y + outY, y + h, kbHeightRef.current, false);
                  }, 400);
                }}
                onOutputLayout={(y) => { outputYPositions.current[i] = y; }}
              />
            </View>
          );
        }
        const imgBlock = block as ImageBlock;
        const imgUri = imgBlock.uri ? resolveImageUri(imgBlock.uri) : null;
        return (
          <View key={i} style={styles.imageBlock}>
            {imgUri ? (
              <ZoomableImage uri={imgUri} alt={imgBlock.alt} maxWidth={imageMaxWidth(imgBlock.size)} />
            ) : (
              <View style={[styles.imagePlaceholder, { backgroundColor: theme.colors.border }]}>
                <Text style={[styles.imagePlaceholderText, { color: theme.colors.textTertiary, fontSize: theme.fontSize.xxl }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>🖼</Text>
              </View>
            )}
            {!!imgBlock.alt && (
              <Text style={[styles.altText, { color: theme.colors.textTertiary, fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}>{imgBlock.alt}</Text>
            )}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 12 },
  empty: { fontStyle: 'italic', textAlign: 'center' },
  textBlock: { position: 'relative' },
  textCopyBtn: {
    position: 'absolute',
    top: 8,
    right: 8,
    padding: 4,
    backgroundColor: 'rgba(0,0,0,0.08)',
    borderRadius: 4,
  },
  imageBlock: { gap: 6 },
  altText: { textAlign: 'center', fontStyle: 'italic' },
  imagePlaceholder: {
    borderRadius: 8,
    padding: 24,
    alignItems: 'center',
  },
  imagePlaceholderText: {},
});
