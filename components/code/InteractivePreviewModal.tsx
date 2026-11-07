import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, Modal, Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';
import { useTranslation } from 'react-i18next';
import * as KeyCommand from 'react-native-key-command';
import { transform } from 'sucrase';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';

import { HeaderGlassButton } from '@/components/GlassBackButton';
import { useLatestRef } from '@/hooks/useLatestRef';
import { LANG_LABELS } from '@/lib/code-execution/constants';
import { buildInteractiveWebSandboxHtml } from '@/lib/code-execution/sandbox';
import type { LogEntry } from '@/lib/code-execution/types';
import { useSandboxReload } from '@/hooks/useSandboxReload';
import { hasImageRefs, resolveHtmlImageRefs } from '@/lib/htmlImages';
import { useKeyCommands } from '@/lib/useKeyCommands';
import { useDuoHeaderRowHeight, useHeaderSides, useHorizontalInsets, useWindowControlsTopInset } from '@/lib/useLockedTopInset';
import { MAX_FONT_MULTIPLIER, useTheme, COPY_DONE_COLOR, COPY_DONE_BG } from '@/lib/theme';
import type { DeckImage } from '@/types';

const KEY_ESCAPE = (KeyCommand.constants?.keyInputEscape as string) ?? '';

/**
 * 058：ページ内の入力欄にカーソルがあるかをモーダルへ知らせる（Esc で「まずカーソルを外す」ため）。
 * サンドボックス本体（sandbox.ts）には入れず、このモーダルの WebView にだけ差し込む。
 * 文字を打てる要素だけを「入力中」とみなす（ボタン・チェックボックスなどにフォーカスがあっても R は効く＝外す必要が無い）。
 */
const EDITING_WATCH_SCRIPT = `(function(){
  var NON_TEXT = ['button','submit','reset','checkbox','radio','range','color','file','image','hidden'];
  function editable(el){
    if (!el) return false;
    if (el.isContentEditable) return true;
    var tag = el.tagName;
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') return NON_TEXT.indexOf(String(el.type || '').toLowerCase()) === -1;
    return false;
  }
  function post(v){
    try { window.ReactNativeWebView.postMessage(JSON.stringify({ type: '__editing', value: v })); } catch (e) {}
  }
  document.addEventListener('focusin', function(e){ post(editable(e.target)); }, true);
  document.addEventListener('focusout', function(){ setTimeout(function(){ post(editable(document.activeElement)); }, 0); }, true);
})(); true;`;
const BLUR_ACTIVE_SCRIPT = `(function(){ var a = document.activeElement; if (a && a.blur) a.blur(); })(); true;`;
// console 氾濫（setInterval 連打等）でメモリが膨らまないよう直近 N 件に丸める。
const MAX_LOGS = 500;

interface Props {
  visible: boolean;
  onClose: () => void;
  /** 言語（html / css / javascript / typescript）。html は本文をそのまま描画、js/ts は本文＝JS で土台を操作、css は本文＝CSS で土台を装飾。 */
  language: string;
  /** 実行後（▶）に描く本文（html は HTML/CSS＋任意 script、js/ts は JS/TS ソース。ts はこの中で変換する）。 */
  body: string;
  /** 実行前（⟲）に土台の後ろへ描く本文。html で `previewInit` が ON のときだけ非空＝インラインの staticBody と同じ。 */
  previewBody: string;
  /** 開いた時点で実行済みか（インラインが結果を出しているか）。false なら実行前表示で開く。 */
  initialRan: boolean;
  /** HTML/CSS 土台（[deck, block] の非空要素）。 */
  stages: string[];
  /** デッキの HTML 画像ライブラリ（043）。本文/土台の `img://name` を data URI へ解決するのに使う。 */
  deckImages?: DeckImage[];
}

/**
 * 041: 全画面インタラクティブプレビュー。
 * WebView を「操作可能」（別ネイティブ VC ＝ 学習/編集のジェスチャーと競合しない）にして
 * addEventListener（クリック/入力/チェック/スクロール等）を発火させ、下部のライブ console に
 * イベントで出た console.log を逐次表示する。
 */
export function InteractivePreviewModal({ visible, onClose, language, body, previewBody, initialRan, stages, deckImages }: Props) {
  const { t } = useTranslation();
  const theme = useTheme();
  // iPad のウィンドウ表示では ✕ が赤黄青のウィンドウ操作ボタンに重ならないよう下げる
  const topInset = useWindowControlsTopInset();
  // 別 VC の全画面なので根元の余白（app/_layout.tsx の contentStyle）が効かない＝左右の safe area は自分で避ける
  const horizontalInsets = useHorizontalInsets();
  // ヘッダーの左右の余白（普段は 12＝styles.header と同じ。iPhone Duo は左の角と右の時刻・Wi-Fi を空ける）
  const headerSides = useHeaderSides(12);
  const headerRowHeight = useDuoHeaderRowHeight();
  const insets = useSafeAreaInsets();
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [nonce, setNonce] = useState(0);
  const [copied, setCopied] = useState(false);
  // ページの <title>（あればヘッダーに出す。無ければ言語ラベル）
  const [pageTitle, setPageTitle] = useState<string | null>(null);
  // 全画面の中でも「実行前（土台のみ）／実行後（本文あり）」を往復できる＝インラインと同じ軸。
  // 開いた時点のインラインの状態（initialRan）で初期化し、▶/⟲ で切り替える。
  const [ran, setRan] = useState(initialRan);
  const consoleRef = useRef<ScrollViewInstance>(null);
  // action="" / action="#" の送信は about:blank への遷移＝真っ白になるので、
  // ブラウザのリロードと同じ「同じ HTML が描き直されて入力欄が空になる」に寄せる。
  const { reloadNonce, onShouldStartLoadWithRequest } = useSandboxReload();

  const mode: 'html' | 'js' | 'css' = language === 'html' ? 'html' : language === 'css' ? 'css' : 'js';

  // TS はここで変換（実行前表示では使わないが、ran に依存させないことで
  // 「変換エラーを console に出す」判定を ▶/⟲ の切替と独立に保つ）。失敗時は土台だけ描画する。
  const { code: tsCode, error: transpileError } = useMemo(() => {
    if (language !== 'typescript') return { code: body, error: null as string | null };
    try {
      return { code: transform(body, { transforms: ['typescript'] }).code, error: null as string | null };
    } catch (e) {
      return { code: '', error: e instanceof Error ? e.message : String(e) };
    }
  }, [body, language]);

  // 実行前は本文の代わりに previewBody（html＋previewInit のときだけ非空）を描く＝インラインの実行前プレビューと同じ中身。
  const baseHtml = useMemo(
    () => buildInteractiveWebSandboxHtml(mode, ran ? tsCode : previewBody, stages),
    [mode, ran, tsCode, previewBody, stages],
  );

  // 「実行前」に戻せるのは戻り先（土台 or previewBody）があるときだけ。
  // 土台の無い html/css を実行後に開いた場合は戻ると真っ白になるので ⟲ を出さない
  // （インラインで ⟲ を押すとプレビュー枠ごと消えるのと同じ状況）。
  const canShowPreRun = stages.length > 0 || previewBody.trim() !== '';

  // 実行時のみ変換エラーを console に出す（実行前表示では本文を走らせていないため）
  const initialLogs = useCallback(
    (nextRan: boolean): LogEntry[] => (nextRan && transpileError ? [{ type: 'error', text: transpileError }] : []),
    [transpileError],
  );

  // 043: `img://name` があれば data URI へ解決してから WebView に渡す。参照が無ければ
  // 同期のまま（`baseHtml` をそのまま使う）＝従来の挙動と1フレームも変わらない。
  const needsImages = hasImageRefs(baseHtml);
  const [resolvedHtml, setResolvedHtml] = useState<string | null>(null);
  // 参照が無くなったら解決済みを捨てる（062 Phase 4：effect の先頭で同期的に空にすると lint の set-state-in-effect＋描画の後に1コマ古い値が見える。レンダー中に直す）
  if (!needsImages && resolvedHtml !== null) setResolvedHtml(null);
  useEffect(() => {
    if (!needsImages) return;
    let cancelled = false;
    void resolveHtmlImageRefs(baseHtml, deckImages ?? []).then((resolved) => {
      if (!cancelled) setResolvedHtml(resolved);
    });
    return () => { cancelled = true; };
  }, [baseHtml, needsImages, deckImages]);
  // 解決待ちの間は null＝WebView を出さない（未解決の HTML を一瞬描画してから
  // 差し替わると、二重読み込みになりスクリプトが2回走る）。
  const html = needsImages ? resolvedHtml : baseHtml;

  // 開くたびに console と WebView をリセット（土台の初期状態から＝反復学習の冪等性）。
  // 実行前/実行後もインライン側の状態（initialRan）に合わせ直す。
  // initialRan / transpileError は閉じている間しか変わらない（モーダル表示中はインラインを操作できない）。
  // visible の立ち上がりで初期化するのが目的（062 Phase 4：effect で直すと描画の後に1コマ古い値が見える＋lint の set-state-in-effect。React の勧める「レンダー中に前の値と比べて直す」形）
  const [prevVisible, setPrevVisible] = useState(false);
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) {
      setRan(initialRan);
      setLogs(initialLogs(initialRan));
      setPageTitle(null);
      setNonce((n) => n + 1);
    }
  }

  // 058：ページ内の入力欄にカーソルがあるか（EDITING_WATCH_SCRIPT が知らせる）。描き直すと入力欄も消えるので戻す
  const pageEditingRef = useRef(false);
  useEffect(() => { pageEditingRef.current = false; }, [nonce, reloadNonce]);
  // react-native-webview 14 の型は WebView<P = undefined>＝props が WebViewProps & undefined（never）になるので P を明示する
  const webViewRef = useRef<WebView<object>>(null);

  const handleMessage = useCallback((event: { nativeEvent: { data: string } }) => {
    try {
      const data = JSON.parse(event.nativeEvent.data) as { type?: string; entry?: LogEntry; title?: string; value?: boolean };
      if (data.type === '__editing') {
        pageEditingRef.current = data.value === true;
        return;
      }
      if (data.type === 'title') {
        setPageTitle(typeof data.title === 'string' ? data.title.trim() : '');
        return;
      }
      // window.close()：ブラウザでタブが自分を閉じるのと同じ＝モーダルを閉じる（✕ と同じ経路）。
      // 読み込み時に呼ぶカードは ⛶ を押した瞬間に閉じるが、それもブラウザと同じ挙動。
      if (data.type === 'close') {
        onClose();
        return;
      }
      if (data.type === 'log' && data.entry) {
        setLogs((prev) => {
          const next = [...prev, data.entry as LogEntry];
          return next.length > MAX_LOGS ? next.slice(next.length - MAX_LOGS) : next;
        });
      }
    } catch {
      // 破損メッセージは無視
    }
  }, [onClose]);

  // window.open / <a target="_blank">：WKWebView は別窓を作れないので、ブラウザの「新しいタブ」に
  // いちばん近い Safari へ渡す（onOpenWindow が付いていると遷移自体はキャンセルされるので
  // サンドボックス文書は残る＝⟲ 不要）。ユーザー操作の中からの呼び出しだけがここへ届く
  // （javaScriptCanOpenWindowsAutomatically は既定 false＝Safari のポップアップブロックと同じ）。
  // http(s) 以外（about:blank・data: など）は Safari でも開けないので console に理由を出す。
  // `window.open()`（引数なし）は WebKit が空 URL で通知してくる（実測）ので about:blank と表示する。
  const handleOpenWindow = useCallback((event: { nativeEvent: { targetUrl: string } }) => {
    const url = event.nativeEvent.targetUrl;
    if (/^https?:\/\//i.test(url)) {
      Linking.openURL(url).catch(() => {});
      return;
    }
    setLogs((prev) => {
      const next = [...prev, { type: 'warn' as const, text: t('code.openWindowUnsupported', { url: url || 'about:blank' }) }];
      return next.length > MAX_LOGS ? next.slice(next.length - MAX_LOGS) : next;
    });
  }, [t]);

  // ▶ 実行：本文を実行した状態にする。実行中に押せば「初期状態から再実行」（DOM も console も戻る）。
  const runNow = useCallback(() => {
    setRan(true);
    setLogs(initialLogs(true));
    setPageTitle(null);
    setNonce((n) => n + 1);
  }, [initialLogs]);

  // ⟲ リセット：実行前（土台のみ）へ戻す＝インラインの ⟲（onClear）と同じ意味。
  const resetToPreRun = useCallback(() => {
    setRan(false);
    setLogs([]);
    setPageTitle(null);
    setNonce((n) => n + 1);
  }, []);

  const copyLogs = useCallback(async () => {
    if (logs.length === 0) return;
    await Clipboard.setStringAsync(logs.map((l) => l.text).join('\n'));
    setCopied(true);
    setTimeout(() => setCopied(false), 1000);
  }, [logs]);

  // ハードウェア Esc で閉じる（表示中のみ・ショートカット有効時）。✕ と Android 戻るは常時。
  // 058：R＝▶ 実行（再実行）・⇧R＝⟲ 実行前に戻す（ボタンが出ているときだけ）。インラインのプレビュー枠と同じ意味。
  // ページの keydown とは競合しない：入力欄の外のキーは、アプリが登録していない `a` も含めてページに届いていない
  //  （2026-09-28 実機確認）。入力欄にカーソルがあるときは入力欄が先に受け取る。
  const canResetRef = useLatestRef(ran && canShowPreRun);
  // 058：Esc はアプリの他の画面と同じ順＝ページの入力欄にカーソルがあればまず外す（そのあと R／⇧R が効く）→ 閉じる。
  const handleEscape = () => {
    if (pageEditingRef.current) {
      pageEditingRef.current = false;
      webViewRef.current?.injectJavaScript(BLUR_ACTIVE_SCRIPT);
      return;
    }
    onClose();
  };
  useKeyCommands([
    ...(KEY_ESCAPE ? [{ input: KEY_ESCAPE, handler: handleEscape }] : []),
    { input: 'r', handler: runNow },
    // ⌘R＝ページの入力欄にカーソルがあっても実行（カーソルは描き直しで消える＝ページごと作り直すため）
    { input: 'r', modifierFlags: KeyCommand.constants.keyModifierCommand, handler: runNow },
    { input: 'r', modifierFlags: KeyCommand.constants.keyModifierShift, handler: () => { if (canResetRef.current) resetToPreRun(); } },
  ], visible);

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={[styles.root, { paddingTop: topInset, paddingLeft: horizontalInsets.left, paddingRight: horizontalInsets.right }]}>
        {/* ヘッダー（左右のグループを同じ最小幅にしてタイトルを中央に保つ） */}
        <View style={[styles.header, { paddingLeft: headerSides.left, paddingRight: headerSides.right, height: headerRowHeight }]}>
          <View style={styles.headerSide}>
            <View style={styles.headerGlassBtn}>
              <HeaderGlassButton icon="close" color="#E5E7EB" scheme="dark" onPress={onClose} />
            </View>
          </View>
          <Text style={[styles.headerTitle, { fontSize: theme.fontSize.md }]} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
            {pageTitle || LANG_LABELS[language] || language}
          </Text>
          <View style={[styles.headerSide, styles.headerSideRight]}>
            {ran && canShowPreRun && (
              <Pressable onPress={resetToPreRun} hitSlop={10} style={styles.headerBtn}>
                <Ionicons name="refresh" size={Math.round(theme.fontSize.xl)} color="#E5E7EB" />
              </Pressable>
            )}
            {/* 実行前は ▶ を塗りボタン（コードブロックの実行ボタンと同じ青）にして「押せば動く」と読ませる。
                実行前は無反応な土台だけが出るため、状態表示より次の行動が伝わる形を優先した。
                実行後はゴースト（アイコンのみ）＝控えめな再実行ボタンに戻す。 */}
            <Pressable onPress={runNow} hitSlop={10} style={[styles.headerBtn, !ran && styles.headerRunBtnFilled]}>
              <Ionicons name="caret-forward" size={Math.round(theme.fontSize.xl)} color={ran ? '#E5E7EB' : '#FFFFFF'} />
            </Pressable>
          </View>
        </View>

        {/* 操作可能な WebView（別 VC のためカードの ScrollView/FlipCard と競合しない） */}
        <View style={styles.webviewWrap}>
          {visible && html !== null && (
            <WebView
              ref={webViewRef}
              key={`${nonce}-${reloadNonce}`}
              style={styles.webview}
              injectedJavaScriptBeforeContentLoaded={EDITING_WATCH_SCRIPT}
              source={{ html, baseUrl: 'about:blank' }}
              onMessage={handleMessage}
              onShouldStartLoadWithRequest={onShouldStartLoadWithRequest}
              onOpenWindow={handleOpenWindow}
              javaScriptEnabled
              originWhitelist={['*']}
              scrollEnabled
              allowsInlineMediaPlayback={false}
              mixedContentMode="always"
              keyboardDisplayRequiresUserAction={false}
            />
          )}
        </View>

        {/* ライブ console パネル */}
        <View style={[styles.console, { paddingBottom: insets.bottom }]}>
          <View style={styles.consoleHeader}>
            <Text style={[styles.consoleTitle, { fontSize: theme.fontSize.xs }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
              {t('code.output')}
            </Text>
            {logs.length > 0 && (
              <Pressable onPress={copyLogs} hitSlop={8} style={[{ padding: 2, borderRadius: 4 }, copied && { backgroundColor: COPY_DONE_BG }]}>
                <Ionicons name={copied ? 'checkmark-sharp' : 'copy-outline'} size={Math.round(theme.fontSize.md)} color={copied ? COPY_DONE_COLOR : '#8B949E'} />
              </Pressable>
            )}
          </View>
          <ScrollView
            ref={consoleRef}
            style={styles.consoleScroll}
            onContentSizeChange={() => consoleRef.current?.scrollToEnd({ animated: false })}
          >
            {logs.length === 0 ? (
              <Text style={[styles.consoleHint, { fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                {t(ran ? 'code.interactHint' : 'code.beforeRunHint')}
              </Text>
            ) : (
              <ScrollView horizontal showsHorizontalScrollIndicator indicatorStyle="white">
                <View>
                  {logs.map((log, i) => (
                    <Text
                      key={i}
                      style={[
                        styles.logLine,
                        { fontSize: theme.fontSize.md },
                        log.type === 'error' && styles.logError,
                        log.type === 'warn' && styles.logWarn,
                      ]}
                      maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
                    >
                      {log.text}
                    </Text>
                  ))}
                </View>
              </ScrollView>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#0D1117',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#30363D',
  },
  headerBtn: {
    padding: 4,
    minWidth: 40,
    alignItems: 'center',
  },
  // ガラスの丸（iPhone 32pt・iPad 38pt）は余白なしで置く＝ヘッダーの行を高くしない
  headerGlassBtn: { minWidth: 40, alignItems: 'center' },
  headerSide: {
    // ✕ 側と ⟲/▶ 側を同じ最小幅にすることで、ボタン数が変わってもタイトルが中央に留まる
    flexDirection: 'row',
    alignItems: 'center',
    minWidth: 88,
  },
  headerSideRight: {
    justifyContent: 'flex-end',
  },
  headerRunBtnFilled: {
    // コードブロックのヘッダーの ▶ と同じ青。幅は headerBtn のままなのでタイトルの中央はずれない
    backgroundColor: '#1976D2',
    borderRadius: 8,
    paddingVertical: 6,
  },
  headerTitle: {
    flex: 1,
    textAlign: 'center',
    color: '#E5E7EB',
    fontWeight: '700',
  },
  webviewWrap: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  webview: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  console: {
    height: 180,
    backgroundColor: '#0D1117',
    borderTopWidth: 1,
    borderTopColor: '#30363D',
    paddingHorizontal: 10,
    paddingTop: 6,
  },
  consoleHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  consoleTitle: {
    color: '#6B7280',
    fontWeight: '600',
  },
  consoleScroll: {
    flex: 1,
  },
  consoleHint: {
    color: '#4B5563',
    fontStyle: 'italic',
    fontFamily: 'monospace',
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
});
