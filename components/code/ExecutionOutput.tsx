import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useTranslation } from 'react-i18next';
// 編集画面ではドラッグ可能リスト（RNGH 配下）の中に置かれるため、RNGH の ScrollView を使わないと
// 横スクロールのジェスチャーが外側に奪われてテーブルを横スクロールできない。
// gesture-handler 3 の ScrollView は新 API の実装で、旧 API の Gesture（カード送り・ドラッグ並べ替え）と関係を結べないので旧実装を使う
import { Gesture, GestureDetector, LegacyScrollView as ScrollView } from 'react-native-gesture-handler';
import { runOnJS } from 'react-native-reanimated';
import { WebView } from 'react-native-webview';

import { SyntaxHighlightedCode } from '@/components/study/SyntaxHighlightedCode';
import { useSandboxReload } from '@/hooks/useSandboxReload';
import { buildStaticPreviewHtml } from '@/lib/code-execution/sandbox';
import type { ExecResult, LogEntry, SqlTableResult } from '@/lib/code-execution/types';
import { hasImageRefs, resolveHtmlImageRefs } from '@/lib/htmlImages';
import { useTheme, MAX_FONT_MULTIPLIER, COPY_DONE_COLOR, COPY_DONE_BG } from '@/lib/theme';
import i18n from '@/lib/i18n';
import type { DeckImage } from '@/types';

/** インラインプレビューの高さ（下限）。中身がこれより低くても箱は縮めない。 */
const MIN_PREVIEW_HEIGHT = 220;
/** 同（上限）＝画面高に対する比率。長いページでカードが埋まらないように頭打ちにする。 */
const MAX_PREVIEW_HEIGHT_RATIO = 0.6;

/**
 * コピー用のテキスト。画面に出ている本文（見出しは含めない＝エラー時に「エラー」を入れないのと同じ流儀）。
 *
 * @param timeoutMessage タイムアウト時の文言。これは結果データ（`result`）ではなく表示時に i18n で
 *   作っている（実際に適用された上限秒数を差し込むため）ので、呼び出し側から渡してもらう。
 *   渡し忘れるとタイムアウトのカードだけコピーが空になる。
 */
function buildCopyText(result: ExecResult, timeoutMessage: string): string {
  const lines: string[] = [];
  result.tables?.forEach(t => {
    lines.push(t.columns.join('\t'));
    t.rows.forEach(row => lines.push(row.map(v => v === null ? 'NULL' : String(v)).join('\t')));
  });
  result.logs.forEach(l => lines.push(l.text));
  // 画面と同じ順（ログ → エラー/タイムアウト）
  if (result.status === 'timeout') lines.push(timeoutMessage);
  if (result.errorMessage) lines.push(result.errorMessage);
  if (result.status === 'stopped') lines.push(i18n.t('code.stoppedMessage'));
  return lines.join('\n');
}

export function SqlTable({ table }: { table: SqlTableResult }) {
  const theme = useTheme();
  const minColWidth = Math.max(60, Math.floor(240 / Math.max(table.columns.length, 1)));
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator indicatorStyle="white" alwaysBounceHorizontal={false} style={styles.tableWrapper}>
      <View>
        {/* 列ごとにセルを縦積みすることで、各列の全セル幅が「その列の最大幅」に揃い行間の凸凹を防ぐ */}
        <View style={styles.tableGrid}>
          {table.columns.map((col, ci) => (
            <View key={ci} style={{ minWidth: minColWidth }}>
              <Text
                style={[styles.tableHeaderCell, { fontSize: theme.fontSize.sm }]}
                numberOfLines={1}
                maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
              >
                {col}
              </Text>
              {table.rows.map((row, ri) => (
                <Text
                  key={ri}
                  style={[styles.tableCell, ri % 2 === 1 && styles.tableRowAlt, { fontSize: theme.fontSize.sm }]}
                  numberOfLines={1}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
                >
                  {row[ci] === null ? 'NULL' : String(row[ci])}
                </Text>
              ))}
            </View>
          ))}
        </View>
        {table.rows.length === 0 && (
          <Text style={[styles.tableEmpty, { fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>(0 rows)</Text>
        )}
        <Text style={[styles.tableRowCount, { fontSize: theme.fontSize.xs }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
          {table.rows.length} row{table.rows.length !== 1 ? 's' : ''}
        </Text>
      </View>
    </ScrollView>
  );
}

/** ログ一覧（実行中の途中経過・実行結果で共用）。各行は折り返さず、最長行に合わせて横スクロールする。 */
function LogLines({ logs }: { logs: LogEntry[] }) {
  const theme = useTheme();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator indicatorStyle="white" alwaysBounceHorizontal={false}>
      <View>
        {logs.map((log, i) => (
          <Text
            key={i}
            style={[
              styles.logLine,
              { fontSize: theme.fontSize.md },
              log.type === 'error' && styles.logError,
              log.type === 'warn'  && styles.logWarn,
            ]}
            maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
          >
            {log.text}
          </Text>
        ))}
      </View>
    </ScrollView>
  );
}

interface Props {
  result: ExecResult | null;
  /** 実行中に届いた途中経過のログ（`useCodeExecution.liveLogs`）。完了後は result.logs に置き換わる */
  liveLogs?: LogEntry[];
  htmlSource: string | null;
  baseUrl?: string;
  onClear: () => void;
  onMessage: (event: { nativeEvent: { data: string } }) => void;
  /** Web プレビュー実行中（html / js・ts＋土台）。true のとき WebView を可視プレビューとして描画する */
  previewMode?: boolean;
  /** 「ソース」タブに表示する HTML/CSS 土台（案a）。未指定なら空 */
  previewSource?: string | null;
  /** 実行ごとに増える連番。WebView の key に使い、同一 HTML の再実行でも強制再マウント（再実行）させる */
  runNonce?: number;
  /** プレビュー領域をタッチしたときに呼ぶ（学習画面でカードのフリップを抑制する用途）。編集画面では未指定 */
  onInteract?: () => void;
  /** true のとき、未実行でも土台（previewSource）を「実行前プレビュー」として自動描画する（js/ts・html） */
  staticPreview?: boolean;
  /** 実行前プレビューで土台の後ろに描画する本文（html ブロックで `previewInit` が ON のときだけ渡す）。
   *  js/ts では**渡さない**：本文は JS なので実行前に走らせてはいけない。 */
  staticBody?: string | null;
  /** 指定時、プレビューバーに「全画面」ボタンを出す（041・全画面インタラクティブプレビューを開く）。 */
  onExpand?: () => void;
  /** デッキの HTML 画像ライブラリ（043）。実行前プレビューの `img://name` を data URI へ解決するのに使う。 */
  deckImages?: DeckImage[];
  /** 非 Pro のため HTML/CSS 土台を積まずに実行したブロック。**実行がエラーになったときだけ**結果パネルの末尾に理由を1行出す
   *  （実行自体は止めない＝コンソール出力だけのカードは無料でもそのまま動き、1行も出ない）。 */
  proStageHint?: boolean;
  /** 059：非 Pro のためデッキのページ（URL 名の土台）を渡さずに Python を実行した。結果パネルの末尾に理由を1行出す */
  pyPagesProHint?: boolean;
  /** 058：キーからの操作（V＝プレビュー/ソース切替・⇧F＝⛶ 全画面・⇧R＝⟲ 実行前に戻す）。
   *  `n` が変わるたびに1回だけ実行する。対応するボタンが出ていないときは何もしない。
   *  **`undefined`＝このブロックは操作の対象外／`null`＝対象だがまだ押されていない**。
   *  対象外から対象へ変わった瞬間（J/K で選ばれた・マウント）の値は実行しない＝前に別のブロックへ押したキーが発火しないように。 */
  keyTrigger?: OutputKeyTrigger | null;
  /** プレビューの枠を折りたためるようにする（カード編集の編集モードだけ。学習者に見える面は問題の初期状態を常に見せる） */
  collapsible?: boolean;
  /** プレビューの枠が出たとき・消えたとき（J/K の止まり先にするため） */
  onPreviewFrameChange?: (visible: boolean) => void;
  /** J/K で枠に止まっている（青枠を描く） */
  previewFocused?: boolean;
}

export type OutputKeyAction = 'toggleSource' | 'expand' | 'reset' | 'toggleFold';
export type OutputKeyTrigger = { action: OutputKeyAction; n: number };

/**
 * コード実行結果の表示と WebView（実行エンジン）を担う共有コンポーネント。
 * console 専用言語では hidden WebView、Web 系（previewMode）では可視プレビュー＋
 * 「プレビュー / ソース」トグルを描画する。
 * CodeRunnerView（学習画面）と CodeBlockItem（エディタ）で共用する。
 */
export function ExecutionOutput({ result, liveLogs, htmlSource, baseUrl, onClear, onMessage, previewMode, previewSource, runNonce, onInteract, staticPreview, staticBody, onExpand, deckImages, proStageHint, pyPagesProHint, keyTrigger, collapsible, onPreviewFrameChange, previewFocused }: Props) {
  const { t } = useTranslation();
  const theme = useTheme();
  const [copied, setCopied] = useState(false);
  const [sourceCopied, setSourceCopied] = useState(false);
  const [previewTab, setPreviewTab] = useState<'preview' | 'source'>('preview');
  const [previewFolded, setPreviewFolded] = useState(false);
  const collapsed = !!collapsible && previewFolded;
  // action="" / action="#" の送信をブラウザ同様の「リロード」にする（素通しすると真っ白になる）。
  // インラインは pointerEvents="none" でタップが届かないため、効くのはカードの JS が
  // form.submit() を呼んだときだけ＝そこで実行が終わらないまま固着するのを防ぐ意味もある。
  const { reloadNonce, onShouldStartLoadWithRequest } = useSandboxReload();

  // タイムアウト表示の秒数。JS/Web は setTimeout の予約に応じて締切が伸びる（既定5秒→最大30秒）ので、
  // サンドボックスが実際に適用した上限（limitMs）を表示する。未指定なら既定の5秒。
  const timeoutSeconds = Math.round((result?.limitMs ?? 5000) / 1000);

  // 実行前プレビュー：未実行のときに描画する表示専用 HTML。
  // 中身は「土台（previewSource）＋ 本文（staticBody・html で previewInit が ON のときのみ）」＝
  // カードに書かれている初期状態。どちらも空なら枠自体を出さない。
  const staticHtml = useMemo(() => {
    if (!staticPreview) return null;
    const parts = [previewSource ?? '', staticBody ?? ''].filter((s) => s.trim() !== '');
    return parts.length > 0 ? buildStaticPreviewHtml(parts) : null;
  }, [staticPreview, previewSource, staticBody]);
  // 土台の編集（エディタ）で毎キーストローク再読込するのを避けるため 400ms デバウンスする。
  // 学習画面では土台は不変なのでデバウンスは実質無効（初回は即時表示）。
  const [debouncedStatic, setDebouncedStatic] = useState(staticHtml);
  useEffect(() => {
    const id = setTimeout(() => setDebouncedStatic(staticHtml), 400);
    return () => clearTimeout(id);
  }, [staticHtml]);

  // 043: 土台に `img://name` があればデバウンス後に data URI へ解決する（デバウンス前だと
  // 打鍵のたびにファイルを読むことになる）。参照が無ければ解決を挟まず従来どおり同期のまま。
  const needsImages = !!debouncedStatic && hasImageRefs(debouncedStatic);
  const [resolvedStatic, setResolvedStatic] = useState<string | null>(null);
  // 参照が無くなったら解決済みを捨てる（062 Phase 4：effect の先頭で同期的に空にすると lint の set-state-in-effect＋描画の後に1コマ古い値が見える。レンダー中に直す）
  if ((!needsImages || !debouncedStatic) && resolvedStatic !== null) setResolvedStatic(null);
  useEffect(() => {
    if (!needsImages || !debouncedStatic) return;
    let cancelled = false;
    void resolveHtmlImageRefs(debouncedStatic, deckImages ?? []).then((resolved) => {
      if (!cancelled) setResolvedStatic(resolved);
    });
    return () => { cancelled = true; };
  }, [debouncedStatic, needsImages, deckImages]);

  // インラインプレビューの高さ自動調整：中身の実高さを WebView から受け取り、箱をそれに合わせる。
  // インラインは `pointerEvents="none"` の表示専用でスクロールできないため、高さを合わせることが
  // 「全部見える」を成立させる唯一の手段（内側をスクロール可能にするとカード/編集リストと
  // ジェスチャーが競合する＝041 を全画面モーダルにした理由）。はみ出す分は外側のカードの
  // ScrollView で読める。
  const { height: windowHeight } = useWindowDimensions();
  const [contentHeight, setContentHeight] = useState<number | null>(null);
  const previewHeight = Math.min(
    Math.max(contentHeight ?? MIN_PREVIEW_HEIGHT, MIN_PREVIEW_HEIGHT),
    Math.round(windowHeight * MAX_PREVIEW_HEIGHT_RATIO),
  );

  // 「ソース」タブに出す実行後の DOM（サンドボックスが finish 時に送る）。
  // ⟲（onClear）や再実行で捨てる＝土台テキスト表示に戻る。プレビュー側の
  // 「実行前＝土台／実行後＝結果」と同じ軸で動くので、⟲ が両タブをまとめて初期状態へ戻す。
  const [resultSource, setResultSource] = useState<string | null>(null);

  // 実行中/実行後（web 系）は実行 WebView を可視表示。それ以外で土台があれば静的プレビューを出す。
  const execActive = previewMode && !!htmlSource;
  const activeHtml = execActive ? htmlSource : needsImages ? resolvedStatic : debouncedStatic;

  // 実行前に戻ったら・再実行のたびに前回の結果ソースを捨てる（新しい結果が届くまで土台テキストを見せる）（062 Phase 4：effect で直すと lint の set-state-in-effect＋描画の後に1コマ古い値が見える。前の値と比べてレンダー中に直す）
  const [prevExecActive, setPrevExecActive] = useState(execActive);
  const [prevRunNonce, setPrevRunNonce] = useState(runNonce);
  if (execActive !== prevExecActive || runNonce !== prevRunNonce) {
    const nonceChanged = runNonce !== prevRunNonce;
    setPrevExecActive(execActive);
    setPrevRunNonce(runNonce);
    if (nonceChanged || !execActive) setResultSource(null);
    // 実行したら開く＝閉じたままだと「実行したのに何も出ない」に見える
    if (nonceChanged) setPreviewFolded(false);
  }

  // ソースタブの中身：実行後は結果 DOM、それ以外は土台テキスト。どちらも無ければタブ自体を出さない
  // （html で土台が無いカードは「見せるものが無い」ので空の箱を出さない）。
  const sourceText = execActive && resultSource ? resultSource : (previewSource ?? '');
  const hasSource = sourceText.trim() !== '';
  // 表示できるソースが無くなったら強制的にプレビュー側へ戻す（state は保持したまま）
  const activeTab = hasSource ? previewTab : 'preview';

  // 058：キーからの操作。ボタンと同じ条件のときだけ効かせる（見えていないボタンを押したことにしない）。
  const hasPreviewFrame = !!activeHtml;
  const notifyPreviewFrame = useEffectEvent((visible: boolean) => { onPreviewFrameChange?.(visible); });
  useEffect(() => {
    notifyPreviewFrame(hasPreviewFrame);
  }, [hasPreviewFrame]);
  const handledKeyRef = useRef(keyTrigger?.n ?? 0);
  const prevKeyTriggerRef = useRef(keyTrigger);
  const handleKeyTrigger = useEffectEvent(() => {
    const prev = prevKeyTriggerRef.current;
    prevKeyTriggerRef.current = keyTrigger;
    if (!keyTrigger) return;
    if (prev === undefined) { handledKeyRef.current = keyTrigger.n; return; }
    if (keyTrigger.n === handledKeyRef.current) return;
    handledKeyRef.current = keyTrigger.n;
    if (keyTrigger.action === 'toggleSource') {
      // 閉じているときは開くだけ（切り替えの結果が見えないため）
      if (collapsed) setPreviewFolded(false);
      else if (activeHtml && hasSource) setPreviewTab(activeTab === 'preview' ? 'source' : 'preview');
    } else if (keyTrigger.action === 'toggleFold') {
      if (collapsible) setPreviewFolded((v) => !v);
    } else if (keyTrigger.action === 'expand') {
      if (activeHtml && onExpand) onExpand();
    } else if (keyTrigger.action === 'reset') {
      // ⟲（実行前の土台へ戻す）と、実行結果の ✕ は同じ onClear。どちらかが出ていれば効かせる
      if (execActive || result || (liveLogs?.length ?? 0) > 0) onClear();
    }
  });
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- キー（トリガー）を受けて変える。ref で処理済みの番号を控えているのでレンダー中に移せない（docs/062 Phase 4）
    handleKeyTrigger();
  }, [keyTrigger]);

  const handleCopy = useCallback(async () => {
    if (!result) return;
    await Clipboard.setStringAsync(buildCopyText(result, t('code.timeoutMessage', { seconds: timeoutSeconds })));
    setCopied(true);
    setTimeout(() => setCopied(false), 1000);
  }, [result, t, timeoutSeconds]);

  // ソースタブの土台テキストは読み取り専用（選択できない）ためコピーボタンを用意する。
  const handleCopySource = useCallback(async () => {
    if (!sourceText) return;
    await Clipboard.setStringAsync(sourceText);
    setSourceCopied(true);
    setTimeout(() => setSourceCopied(false), 1000);
  }, [sourceText]);

  // WebView からのメッセージ振り分け。高さ通知はここで吸収し、実行結果ハンドラには渡さない
  // （`useCodeExecution.handleMessage` は type を ExecStatus として扱うため、渡すと状態が壊れる）。
  // 静的プレビューは高さ以外を送らないので、非実行中の他メッセージは捨てる。
  const handleWebViewMessage = useCallback((event: { nativeEvent: { data: string } }) => {
    let data: { type?: string; height?: number; html?: string } | null = null;
    try {
      data = JSON.parse(event.nativeEvent.data) as { type?: string; height?: number; html?: string };
    } catch {
      data = null;
    }
    if (data?.type === 'previewHeight') {
      const h = Number(data.height);
      if (Number.isFinite(h) && h > 0) setContentHeight(Math.ceil(h));
      return;
    }
    if (data?.type === 'resultSource') {
      if (typeof data.html === 'string') setResultSource(data.html);
      return;
    }
    if (execActive) onMessage(event);
  }, [execActive, onMessage]);

  const clearGesture = useMemo(
    () => Gesture.Tap().maxDistance(10).hitSlop(8).onEnd(() => runOnJS(onClear)()),
    [onClear]
  );

  const copyGesture = useMemo(
    () => Gesture.Tap().maxDistance(10).hitSlop(8).onEnd(() => runOnJS(handleCopy)()),
    [handleCopy]
  );
  // ソースタブのコピー（欄の右上＝実行結果・コード本文のコピーと同じ置き方）。学習画面でカードを裏返さないよう
  // RNGH の Tap で受ける（実行結果のコピーと同じ）＋ onInteract でフリップ抑止も通知する
  const copySourceAndNotify = useCallback(() => { onInteract?.(); void handleCopySource(); }, [onInteract, handleCopySource]);
  const sourceCopyGesture = useMemo(
    () => Gesture.Tap().maxDistance(10).hitSlop(8).onEnd(() => runOnJS(copySourceAndNotify)()),
    [copySourceAndNotify]
  );

  return (
    <>
      {/* 実行中の途中経過。setInterval のように時間をかけて出力するコードで、終わるまで何も
          見えないのを解消する。**最初のログが届いてから枠を出す**ので、ログを出さないカード
          （プレビューだけの html/css 等）の実行中の見た目は従来どおり変わらない。
          完了メッセージが届いたら下の result 側（全量）に置き換わる＝二重表示にはならない。 */}
      {!result && (liveLogs?.length ?? 0) > 0 && (
        <View style={styles.output}>
          <View style={styles.outputHeader}>
            <Text style={[styles.outputTitle, { fontSize: theme.fontSize.xs }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
              {t('code.output')}
            </Text>
            <GestureDetector gesture={clearGesture}>
              <View style={styles.clearBtnWrapper}>
                <Text style={styles.clearBtn} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>✕</Text>
              </View>
            </GestureDetector>
          </View>
          <View style={styles.outputContent}>
            <LogLines logs={liveLogs ?? []} />
          </View>
        </View>
      )}
      {result && (!previewMode || result.logs.length > 0 || result.status === 'error' || result.status === 'timeout' || result.status === 'stopped') && (
        <View
          style={[
            styles.output,
            (result.status === 'error' || result.status === 'timeout') && styles.outputError,
          ]}
        >
          <View style={styles.outputHeader}>
            <Text style={[styles.outputTitle, { fontSize: theme.fontSize.xs }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
              {result.status === 'timeout' ? t('code.timeout', { seconds: timeoutSeconds }) :
               result.status === 'error'   ? t('code.error') :
               result.status === 'stopped' ? t('code.stopped') : t('code.output')}
            </Text>
            <GestureDetector gesture={clearGesture}>
              <View style={styles.clearBtnWrapper}>
                <Text style={styles.clearBtn} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>✕</Text>
              </View>
            </GestureDetector>
          </View>
          <View style={styles.outputContent}>
            {result.tables?.map((table, ti) => (
              <SqlTable key={ti} table={table} />
            ))}
            {result.logs.length === 0 && result.status === 'success' && !result.tables?.length && (
              <Text style={[styles.emptyOutput, { fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>{t('code.empty')}</Text>
            )}
            {result.logs.length > 0 && <LogLines logs={result.logs} />}
            {/* エラー/タイムアウトはログの**後**に出す＝起きた順（ターミナル・ブラウザの開発者ツールと同じ）。
                先に出すと、失敗より前に出力したログが下に並び「どこまで進んで失敗したか」が逆順に読める。 */}
            {(result.status === 'error' && result.errorMessage) || result.status === 'timeout' ? (
              <ScrollView horizontal showsHorizontalScrollIndicator indicatorStyle="white" alwaysBounceHorizontal={false}>
                <Text style={[styles.errorMessage, { fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                  {result.status === 'timeout' ? t('code.timeoutMessage', { seconds: timeoutSeconds }) : result.errorMessage}
                </Text>
              </ScrollView>
            ) : null}
            {/* 利用者が中止した＝エラーではないので赤くしない（途中までのログはこの上に残る） */}
            {result.status === 'stopped' && (
              <Text style={[styles.stoppedMessage, { fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                {t('code.stoppedMessage')}
              </Text>
            )}
            {/* 非 Pro で土台を落として実行したブロック。DOM を触るコードはここで null 参照エラーに
                なるので、「壊れた」ではなく Pro 機能だと分かるよう理由を1行添える（実行は止めない）。
                ⚠️ エラーのときだけ出す＝console 出力だけのブロックは成功するので出さない（土台のあるデッキでは
                無料版に土台を外す手段が無く、成功した実行にも毎回出ていた）。コードの中身では判定しない
                （誤判定が避けられない）＝実行結果で決める。`?.` などでエラーにならない DOM 操作には出ない（許容）。 */}
            {proStageHint && result.status === 'error' && (
              <Text style={[styles.proStageHint, { fontSize: theme.fontSize.xs }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}>
                {t('code.proStageHint')}
              </Text>
            )}
            {/* 059：requests が本物の通信ではなくデッキの土台から答えた（本物と違う動きをするので隠さずに見せる） */}
            {result.pagesUsed !== undefined && (
              <Text style={[styles.proStageHint, { fontSize: theme.fontSize.xs }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}>
                {t('code.pyPagesUsed', { count: result.pagesUsed })}
              </Text>
            )}
            {pyPagesProHint && (
              <Text style={[styles.proStageHint, { fontSize: theme.fontSize.xs }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}>
                {t('code.pyPagesProHint')}
              </Text>
            )}
            <GestureDetector gesture={copyGesture}>
              <View style={[styles.copyBtn, copied && { backgroundColor: COPY_DONE_BG }]}>
                <Ionicons name={copied ? 'checkmark-sharp' : 'copy-outline'} size={theme.fontSize.sm} color={copied ? COPY_DONE_COLOR : '#6B7280'} />
              </View>
            </GestureDetector>
          </View>
        </View>
      )}

      {activeHtml ? (
        // 可視プレビュー：実行中/実行後は実行結果（execActive）、未実行時は土台の静的プレビュー。
        // ソースタブでも WebView は display:none で残し再実行を避ける。pointerEvents なしで
        // 学習画面のスクロール/フリップと競合しない。
        <View style={styles.preview} onTouchStart={onInteract}>
          {previewFocused && <View pointerEvents="none" style={[styles.previewRing, { borderColor: theme.colors.primary }]} />}
          <View style={styles.previewTabs}>
            <View style={styles.previewTabsLeft}>
              {collapsible && (
                <Pressable onPress={() => setPreviewFolded((v) => !v)} hitSlop={8} style={styles.previewFold}>
                  <Ionicons name={collapsed ? 'chevron-forward' : 'chevron-down'} size={Math.round(theme.fontSize.md)} color="#8B949E" />
                </Pressable>
              )}
              {(hasSource ? (['preview', 'source'] as const) : (['preview'] as const)).map((tab) => (
                <Pressable key={tab} onPress={() => { onInteract?.(); setPreviewTab(tab); setPreviewFolded(false); }} style={[styles.previewTab, activeTab === tab && styles.previewTabActive]}>
                  <Text
                    style={[styles.previewTabText, { fontSize: theme.fontSize.sm }, activeTab === tab && styles.previewTabTextActive]}
                    maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                  >
                    {t(tab === 'preview' ? 'code.preview' : 'code.source')}
                  </Text>
                </Pressable>
              ))}
            </View>
            {/* 右側のアイコン（全画面・リセット）は xl（20pt）。大きくした切替ボタンとつり合わせる
                （lg＝18pt では元の 16pt と見分けがつかなかった）。ソースのコピーは行に置かず、ソース欄の右上
                （3つ並ぶと iPhone で詰まるため。実行結果・コード本文のコピーと同じ置き方） */}
            <View style={styles.previewTabsRight}>
              {/* 全画面インタラクティブプレビューを開く（041）。操作可能な WebView ＋ ライブ console。 */}
              {onExpand && (
                <Pressable onPress={() => { onInteract?.(); onExpand(); }} hitSlop={8} style={styles.previewReset}>
                  <Ionicons name="expand" size={Math.round(theme.fontSize.xl)} color="#8B949E" />
                </Pressable>
              )}
              {/* 実行結果を表示中のときだけ「リセット」＝土台の初期状態（静的プレビュー）に戻す */}
              {execActive && (
                <Pressable onPress={() => { onInteract?.(); onClear(); }} hitSlop={8} style={styles.previewReset}>
                  <Ionicons name="refresh" size={Math.round(theme.fontSize.xl)} color="#8B949E" />
                </Pressable>
              )}
            </View>
          </View>
          <View style={[styles.previewBody, { height: previewHeight }, (activeTab !== 'preview' || collapsed) && styles.previewHidden]} pointerEvents="none">
            <WebView
              key={`${execActive ? `exec-${runNonce}` : 'static'}-${reloadNonce}`}
              style={styles.previewWebView}
              source={{ html: activeHtml, baseUrl: baseUrl ?? 'about:blank' }}
              onMessage={handleWebViewMessage}
              onShouldStartLoadWithRequest={onShouldStartLoadWithRequest}
              javaScriptEnabled
              originWhitelist={['*']}
              scrollEnabled={false}
              allowsInlineMediaPlayback={false}
              mixedContentMode="always"
            />
          </View>
          {activeTab === 'source' && !collapsed && (
            <View>
              <ScrollView style={[styles.previewSource, { maxHeight: previewHeight }]}>
                <ScrollView horizontal showsHorizontalScrollIndicator indicatorStyle="white" alwaysBounceHorizontal={false}>
                  <SyntaxHighlightedCode code={sourceText} language="html" wrap={false} />
                </ScrollView>
              </ScrollView>
              {/* ソースは読み取り専用で選択できないので、コピーは欄の右上のボタンで */}
              {hasSource && (
                <GestureDetector gesture={sourceCopyGesture}>
                  <View style={[styles.sourceCopyBtn, sourceCopied && { backgroundColor: COPY_DONE_BG }]}>
                    {/* 線は一段明るいグレー（ソース欄はほぼ黒の背景で、コード本文と同じ #4B5563 だと埋もれる） */}
                    <Ionicons name={sourceCopied ? 'checkmark-sharp' : 'copy-outline'} size={theme.fontSize.sm} color={sourceCopied ? COPY_DONE_COLOR : '#6B7280'} />
                  </View>
                </GestureDetector>
              )}
            </View>
          )}
        </View>
      ) : (
        // console 専用言語（実行中）：非表示 WebView（実行エンジン）を画面外に置いて確実に読み込ませる
        htmlSource && !previewMode && (
          <View style={styles.hiddenWebViewContainer} pointerEvents="none">
            <WebView
              key={runNonce}
              style={styles.hiddenWebView}
              source={{ html: htmlSource, baseUrl: baseUrl ?? 'about:blank' }}
              onMessage={onMessage}
              javaScriptEnabled
              originWhitelist={['*']}
              scrollEnabled={false}
              allowsInlineMediaPlayback={false}
              mixedContentMode="always"
            />
          </View>
        )
      )}
    </>
  );
}

const styles = StyleSheet.create({
  output: {
    borderTopWidth: 1,
    borderTopColor: '#333',
    backgroundColor: '#0D1117',
    padding: 10,
    gap: 4,
  },
  outputError: {
    backgroundColor: '#1A0000',
  },
  outputHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 2,
    marginBottom: 4,
  },
  outputTitle: {
    color: '#6B7280',
    fontWeight: '600',
  },
  outputContent: {
    position: 'relative',
  },
  // 下地はソース欄のコピーと同じ白 10%（ほぼ黒の出力欄に黒を重ねても箱が見えない）
  copyBtn: {
    position: 'absolute',
    top: 0,
    right: 0,
    padding: 4,
    backgroundColor: 'rgba(255,255,255,0.1)',
    borderRadius: 4,
  },
  // ソース欄の右上のコピー。欄に内側の余白が無いので、コード本文のコピー（CodeRunnerView/CodeBlockItem の
  // codeCopyBtn）と同じく縁から 8 離す（実行結果の copyBtn は欄の padding 10 の内側に置くので 0 でよい）
  // ⚠️ 下地はコード本文のコピー（黒の 40%）と同じにしない＝ソース欄の背景（#0D1117）はコード本文（#2A2A2A）より
  //   ずっと暗く、黒を重ねても下地の箱が見えず、アイコンだけが浮いて「小さく・右に寄って」見えた。
  //   明るい側へ重ねて、コード本文と同じくらい箱が見えるようにする
  sourceCopyBtn: {
    position: 'absolute',
    top: 8,
    right: 8,
    padding: 4,
    backgroundColor: 'rgba(255,255,255,0.1)',
    borderRadius: 4,
  },
  clearBtnWrapper: { padding: 2 },
  // 出力欄（#0D1117＝ほぼ黒）の上なので、コピー・✕ とも一段明るいグレー（ソース欄のコピーと同じ）。
  // かつての #4B5563 は背景に埋もれていた
  clearBtn: {
    color: '#6B7280',
  },
  logLine: {
    fontFamily: 'monospace',
    color: '#E5E7EB',
    lineHeight: 20,
  },
  logError: {
    color: '#F87171',
  },
  logWarn: {
    color: '#FBBF24',
  },
  errorMessage: {
    fontFamily: 'monospace',
    color: '#F87171',
    lineHeight: 20,
  },
  stoppedMessage: {
    fontFamily: 'monospace',
    color: '#9CA3AF',
    lineHeight: 20,
  },
  emptyOutput: {
    fontFamily: 'monospace',
    color: '#4B5563',
    fontStyle: 'italic',
  },
  proStageHint: {
    color: '#8B949E',
    marginTop: 8,
    lineHeight: 16,
  },
  preview: {
    borderTopWidth: 1,
    borderTopColor: '#333',
    backgroundColor: '#0D1117',
  },
  previewTabs: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 8,
  },
  previewTabsLeft: {
    flexDirection: 'row',
    gap: 4,
  },
  previewTabsRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  previewRing: { position: 'absolute', top: 2, bottom: 2, left: 2, right: 2, borderWidth: 2, borderRadius: 8, zIndex: 1 },
  previewFold: { justifyContent: 'center', paddingHorizontal: 4 },
  previewReset: {
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  // 押しやすさのため少し大きめ（かつては上下 4・文字 xs で小さかった）
  previewTab: {
    paddingVertical: 7,
    paddingHorizontal: 16,
    borderRadius: 6,
    backgroundColor: '#161B22',
  },
  previewTabActive: {
    backgroundColor: '#1F6FEB',
  },
  previewTabText: {
    color: '#8B949E',
    fontWeight: '600',
  },
  previewTabTextActive: {
    color: '#FFFFFF',
  },
  previewBody: {
    // 高さは中身に合わせて可変（MIN_PREVIEW_HEIGHT〜画面高の MAX_PREVIEW_HEIGHT_RATIO）。
    // 実値は描画側でインライン指定する。
    backgroundColor: '#FFFFFF',
  },
  previewHidden: {
    // ソースタブ表示中も WebView は残す（再実行を避けるため）が、**display:'none' にしてはいけない**。
    // WKWebView がビュー階層から外れて JS が走らず、実行が完了しない（ソースを開いたまま実行すると
    // スピナーが止まらない）。console 専用言語で実績のある「画面外へ逃がす」方式（hiddenWebViewContainer
    // と同型）にして、見えないまま確実に実行させる。高さは描画側のインライン指定がそのまま効く。
    position: 'absolute',
    top: -10000,
    left: 0,
    right: 0,
    opacity: 0,
  },
  previewWebView: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  previewSource: {
    // 上限はプレビューと同じ可変値を描画側で渡す（タブ切替で箱の高さが飛ばないように）
  },
  hiddenWebViewContainer: {
    position: 'absolute',
    top: -500,
    left: -500,
    width: 100,
    height: 100,
    opacity: 0,
  },
  hiddenWebView: {
    flex: 1,
  },
  tableWrapper: {
    marginBottom: 6,
    borderRadius: 4,
    overflow: 'hidden',
  },
  tableGrid: {
    flexDirection: 'row',
  },
  tableHeaderCell: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    color: '#94A3B8',
    fontWeight: '600',
    fontFamily: 'monospace',
    backgroundColor: '#1E2936',
    borderBottomWidth: 1,
    borderBottomColor: '#2D3748',
  },
  tableRowAlt: {
    backgroundColor: '#0F1923',
  },
  tableCell: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    color: '#E5E7EB',
    fontFamily: 'monospace',
  },
  tableEmpty: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    color: '#4B5563',
    fontStyle: 'italic',
    fontFamily: 'monospace',
  },
  tableRowCount: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    color: '#4B5563',
    backgroundColor: '#1E2936',
  },
});
