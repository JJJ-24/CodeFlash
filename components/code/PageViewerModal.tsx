import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as KeyCommand from 'react-native-key-command';
import { WebView, type WebViewMessageEvent, type WebViewNavigation } from 'react-native-webview';

import { SqlDatabaseView } from '@/components/code/SqlDatabaseView';
import { HeaderGlassButton } from '@/components/GlassBackButton';
import { DiscardConfirmModal } from '@/components/DiscardConfirmModal';
import { SqlInitModal } from '@/components/SqlInitModal';
import { SyntaxHighlightedCode } from '@/components/study/SyntaxHighlightedCode';
import { findLinkedPage, isJsonPage, normalizePageUrl, type PyPage } from '@/lib/code-execution/pyRequestsShim';
import { buildStaticPreviewHtml } from '@/lib/code-execution/sandbox';
import { updateDeckStageContent } from '@/lib/database/decks';
import { hasImageRefs, resolveHtmlImageRefs } from '@/lib/htmlImages';
import { COPY_DONE_BG, COPY_DONE_COLOR, MAX_FONT_MULTIPLIER, useTheme } from '@/lib/theme';
import { useKeyCommands } from '@/lib/useKeyCommands';
import { useDuoHeaderRowHeight, useHeaderSides, useHorizontalInsets, useWindowControlsTopInset } from '@/lib/useLockedTopInset';
import { useDeckStore } from '@/store/decks';
import type { DeckImage } from '@/types';

const KEY_ESCAPE = (KeyCommand.constants?.keyInputEscape as string) ?? '';
/** リンク・画像の長押しで出る iOS のメニュー（開く・コピー・共有）を出さない（プレビューにだけ足す＝ソースには入らない） */
const NO_CALLOUT_STYLE = '<style>a, img { -webkit-touch-callout: none; }</style>';
/** リンクのタップを RN へ渡す（プレビューにだけ足す＝ソースには入らない）。about:blank の文書では相対 URL の遷移が
 *  始まらず `onShouldStartLoadWithRequest` に届かないので、遷移の前に `href` の文字列を受け取る。
 *  ページ自身が preventDefault したリンク（JS で動かすタブなど）と `#` だけのリンクには触らない */
const LINK_SCRIPT = `<script>document.addEventListener('click', function (e) {
  if (e.defaultPrevented) return;
  var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
  var href = a ? a.getAttribute('href') : null;
  if (!href || href.trim().charAt(0) === '#') return;
  e.preventDefault();
  window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'pageLink', href: href }));
});</script>`;
const LINK_NOTICE_MS = 2500;

interface Props {
  /** 表示するページ（null＝閉じている）。`url` は土台の名前・`content` は土台の中身 */
  page: PyPage | null;
  /** 何を見ているか。`page`＝Python の「デッキのページ」／`html`＝デッキの HTML/CSS 土台／`sql`＝デッキの初期化SQL */
  kind?: 'page' | 'html' | 'sql';
  /** リンクで移れるページ（`pagesFromDeckStages()` の結果＝`requests.get()` で取得できるものと同じ）。`page` のときだけ */
  pages?: PyPage[];
  /** `sql`：データベースタブで、土台の後に流すブロックの初期化SQL（実行時と同じ状態を見せるため）。デッキ初期化を見ているとき */
  sqlBlockInit?: string;
  /** `sql`：ブロック初期化を見ているとき（`page.content`＝ブロック初期化）、その前に流すデッキ初期化（無ければ空文字）。
   *  データベースはどちらの目のボタンから開いても「デッキ → ブロック」を流した結果＝本文が実行されるときの状態。違うのはソース（と鉛筆）の対象だけ */
  sqlDeckInit?: string;
  onClose: () => void;
  /** デッキの HTML 画像ライブラリ（043）。ページの `img://name` を data URI へ解決するのに使う */
  deckImages?: DeckImage[];
  /** 渡すとヘッダーに鉛筆が出て、ページの土台の中身をその場で直せる（カード編集の編集モードだけ） */
  editDeckId?: string;
}

/**
 * 059 Phase 3：Python の `requests.get()` で取得できる「ページ」（URL 名の HTML/CSS 土台）を見る全画面モーダル。
 * ミニブラウザの役：上部に URL（アドレスバー）、[プレビュー｜ソース] の切替。
 *
 * - **プレビュー**＝ページを描画（スクロールできる）。リンクは**デッキのページの間だけ**移れる＝見えるページと
 *   `requests.get()` で取得できるページを一致させる。⚠️ **本物のサイトへは絶対に飛ばさない**（ここは架空のサイトで、
 *   実サイトが見えると取得できると誤解させる。041 の全画面が実サイトへ飛べるのは、そちらが本物のブラウザの役だから）。
 *   登録の無い URL は移らず、下に短く知らせる。URL の照合は代役と同じ規則（`normalizePageUrl`）。`<form>` の送信は止める。
 * - **土台の確認**（`kind`）：コードブロックのデッキ土台の行の目のボタンから同じ画面で開く。HTML/CSS 土台はプレビュー／ソース、
 *   初期化SQLは データベース／ソース。上部には URL の代わりに土台の名前が出る。リンクでは移らない。
 * - **ソース**＝中身を**そのまま**（`requests` の `res.text` と同じ文字列）色付けして出す。整形しない
 *   ＝学習者がセレクタを考えるときに見る HTML が `res.text` とずれないように（040 の `formatBodyHtml()` とは目的が違う）。
 * - **中身が JSON のページ**はソースだけ（整形して出す）。API の練習用ページを描画しても意味がない。
 *
 * RN `Modal` の `presentationStyle="fullScreen"`＝別 VC なので、カードのスクロール・フリップとジェスチャーが競合しない
 * （041 の `InteractivePreviewModal` と同じ）。⚠️ 別の RN `Modal` の上から開くときは、その Modal の children の中に置く
 * （兄弟にすると2枚目の提示が黙って失敗する＝CLAUDE.md「RN Modal を2枚重ねるときは入れ子」）。
 */
export function PageViewerModal({ page, kind = 'page', pages, sqlBlockInit, sqlDeckInit, onClose, deckImages, editDeckId }: Props) {
  const { t } = useTranslation();
  const db = useSQLiteContext();
  const theme = useTheme();
  // iPad のウィンドウ表示では ✕ が赤黄青のウィンドウ操作ボタンに重ならないよう下げる
  const topInset = useWindowControlsTopInset();
  // 別 VC の全画面なので根元の余白（app/_layout.tsx の contentStyle）が効かない＝左右の safe area は自分で避ける
  const horizontalInsets = useHorizontalInsets();
  // ヘッダーの左右の余白（普段は 12＝styles.header と同じ。iPhone Duo は左の角と右の時刻・Wi-Fi を空ける）
  const headerSides = useHeaderSides(12);
  const headerRowHeight = useDuoHeaderRowHeight();
  const visible = page !== null;
  // 閉じるアニメーションの間も中身を出し続ける（null にすると閉じかけで空になる）
  const [shown, setShown] = useState(page);
  /** リンクでたどってきた前のページ（ヘッダーの ‹・B で戻る） */
  const [history, setHistory] = useState<PyPage[]>([]);
  const [linkNotice, setLinkNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 土台の中身の下書き（null＝編集していない）。⚠️ カードとは保存の単位が別＝保存した時点で DB に入り、カードのキャンセルでは戻らない
   *  （デッキ編集の「入力がそのまま親へ」と違い、ここだけ下書きを持つ＝保存／キャンセルがはっきり分かれるように） */
  const [draft, setDraft] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const savingRef = useRef(false);
  const [editorRefocus, setEditorRefocus] = useState(0);
  /** 確認が閉じ切った後にすること。⚠️ 確認とその親（編集シート）を同時に閉じない＝入れ子の Modal を一緒に閉じると
   *  iOS の提示状態が固着し、シートは消えるのに画面がタッチを受けなくなる（実機で確認） */
  const afterConfirmRef = useRef<(() => void) | null>(null);
  useEffect(() => () => { if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current); }, []);
  const content = shown?.content ?? '';
  const isSql = kind === 'sql';
  const isJson = useMemo(() => kind === 'page' && isJsonPage(content), [kind, content]);
  const [tab, setTab] = useState<'preview' | 'source'>('preview');
  const [copied, setCopied] = useState(false);

  // 開くたびに渡されたページのプレビューから（最後に選んだ側・たどった履歴は覚えない）
  // 062 Phase 4：effect で直すと描画の後に1コマ古い値が見える＋lint の set-state-in-effect。React の勧める「レンダー中に前の値と比べて直す」形
  const [prevVisible, setPrevVisible] = useState(false);
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) {
      setTab('preview');
      setShown(page);
      setHistory([]);
      setLinkNotice(null);
      setDraft(null);
    }
  }
  const activeTab = isJson ? 'source' : tab;

  const sourceText = useMemo(() => {
    if (!isJson) return content;
    try {
      return JSON.stringify(JSON.parse(content), null, 2);
    } catch {
      return content;
    }
  }, [content, isJson]);

  // 043：`img://name` があれば data URI へ解決してから WebView に渡す。解決待ちの間は WebView を出さない
  // （041 と同じ。未解決の HTML を一瞬描画して差し替えるとページのスクリプトが2回走る）。
  const baseHtml = useMemo(() => (isJson || isSql ? '' : buildStaticPreviewHtml([NO_CALLOUT_STYLE + LINK_SCRIPT, content])), [content, isJson, isSql]);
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
  const html = needsImages ? resolvedHtml : baseHtml;

  // 最初の読み込み（about:blank）と、ページ内のアンカー（about:blank#x＝スクロールだけ）以外は止める
  // （リンクは LINK_SCRIPT が先に受け取る。これは絶対 URL への `location.href` や `<form>` で実サイトへ出ないための止め）
  const onShouldStartLoadWithRequest = useCallback(
    (req: WebViewNavigation) =>
      req.navigationType !== 'formsubmit' && // action="" の送信（about:blank への再読み込み）で真っ白にならないように
      (req.url === 'about:blank' || req.url.startsWith('about:blank#') || req.url.startsWith('about:srcdoc')),
    [],
  );

  // 前のページの画像を解決した HTML が、次のページで一瞬描画されないように捨てる
  function moveTo(next: PyPage) {
    setResolvedHtml(null);
    setLinkNotice(null);
    setShown(next);
  }

  function goBack() {
    const previous = history[history.length - 1];
    if (!previous) return;
    setHistory(history.slice(0, -1));
    moveTo(previous);
  }

  function handleMessage(e: WebViewMessageEvent) {
    let message: { type?: unknown; href?: unknown };
    try {
      message = JSON.parse(e.nativeEvent.data);
    } catch {
      return;
    }
    if (message?.type !== 'pageLink' || typeof message.href !== 'string' || !shown || !pages) return;
    const { url, page: target } = findLinkedPage(message.href, shown.url, pages);
    if (normalizePageUrl(url) === normalizePageUrl(shown.url)) return; // 今のページへのリンク
    if (target) {
      setHistory([...history, shown]);
      moveTo(target);
      return;
    }
    setLinkNotice(url);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setLinkNotice(null), LINK_NOTICE_MS);
  }

  const sqlInits = useMemo(
    () => (sqlDeckInit !== undefined ? [sqlDeckInit, content] : [content, sqlBlockInit ?? '']),
    [content, sqlBlockInit, sqlDeckInit],
  );
  // データベースタブの上の一行：何を流した結果か。デッキ初期化の目から開いてもブロック初期化の分まで出る理由を画面で示す。
  // 学習画面・プレビューの「データベース」の行（流れる初期化全部を1つで渡す＝どちらも undefined）は内訳が分からないので出さない
  const sqlSourceNote = (() => {
    if (!isSql) return null;
    if (sqlDeckInit !== undefined) return t(sqlDeckInit.trim() ? 'editor.sqlDbFromDeckAndBlock' : 'editor.sqlDbFromBlock');
    if (sqlBlockInit !== undefined) return t(sqlBlockInit.trim() ? 'editor.sqlDbFromDeckAndBlock' : 'editor.sqlDbFromDeck');
    return null;
  })();
  // ソースタブの上の一行：どちらの初期化のソースか。データベースタブは両方を流した結果なので、ソースが片方だけだと読めるようにする。
  // アドレスバーはデッキ側だと初期化の名前しか出ない。出す・出さないの条件はデータベースタブの一行と同じ
  const sqlSourceTabNote = (() => {
    if (!isSql) return null;
    if (sqlDeckInit !== undefined) return t('editor.sqlSourceBlock');
    if (sqlBlockInit !== undefined) return t('editor.sqlSourceDeck');
    return null;
  })();
  const stageId = shown?.id;
  const canEdit = !!editDeckId && !!stageId;

  function startEdit() {
    if (!canEdit) return;
    setSaveFailed(false);
    setDraft(content);
  }

  function cancelEdit() {
    if (draft !== null && draft !== content) setConfirmDiscard(true);
    else setDraft(null);
  }

  async function saveEdit() {
    if (draft === null || !draft.trim() || !stageId || !shown || savingRef.current) return;
    if (draft === content) { setDraft(null); return; }
    savingRef.current = true;
    try {
      // ストアの最新のデッキから作る（開いた後に別のページを直していても消さない）
      const deck = useDeckStore.getState().decks.find((d) => d.id === editDeckId);
      const updated = deck ? await updateDeckStageContent(db, deck, stageId, draft, isSql ? 'sql' : 'html') : null;
      if (!updated) { setSaveFailed(true); return; }
      useDeckStore.getState().updateDeck(updated);
      setResolvedHtml(null);
      setShown({ ...shown, content: draft });
      setHistory((prev) => prev.map((p) => (p.id === stageId ? { ...p, content: draft } : p)));
      setDraft(null);
    } catch {
      setSaveFailed(true);
    } finally {
      savingRef.current = false;
    }
  }

  const copySource = useCallback(async () => {
    await Clipboard.setStringAsync(sourceText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1000);
  }, [sourceText]);

  // V＝[プレビュー｜ソース] 切替（058 のプレビュー枠の V と同じ）・B＝前のページへ（初期化SQLは無し）・P＝土台を直す・Esc＝閉じる
  // 土台を直している間は編集面が Esc・⌘S を受け持つ
  useKeyCommands([
    ...(KEY_ESCAPE ? [{ input: KEY_ESCAPE, handler: onClose }] : []),
    { input: 'v', handler: () => { if (!isJson) setTab((v) => (v === 'preview' ? 'source' : 'preview')); } },
    // B＝前のページへ。初期化SQLは ‹ を出さないので登録もしない
    ...(isSql ? [] : [{ input: 'b', handler: goBack }]),
    { input: 'p', handler: startEdit },
  ], visible && draft === null);

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={[styles.root, { paddingTop: topInset, paddingLeft: horizontalInsets.left, paddingRight: horizontalInsets.right }]}>
        <View style={[styles.header, { paddingLeft: headerSides.left, paddingRight: headerSides.right, height: headerRowHeight }]}>
          <View style={styles.headerGlassBtn}>
            <HeaderGlassButton icon="close" color="#E5E7EB" scheme="dark" onPress={onClose} />
          </View>
          {/* 戻れないときも出しておき、‹ をグレーにして押せなくする（ブラウザと同じ）＝リンクをたどってもアドレスバーの位置が動かない。
              隠すと ✕ とアドレスバーの間が理由の分からない空きに見えた（2026-11-07）。ガラスには不透明度をかけない。
              初期化SQLは場所ごと出さない＝リンクが無く一度も押せるようにならない（グレーだと何かすれば押せると期待させる・2026-11-09） */}
          {!isSql && (
            <View style={styles.headerGlassBtn}>
              <HeaderGlassButton
                icon="chevron-back"
                color={history.length > 0 ? '#E5E7EB' : '#6E7681'}
                scheme="dark"
                onPress={goBack}
                disabled={history.length === 0}
              />
            </View>
          )}
          {/* アドレスバーの役。長い URL は中ほどを省略（ホストとパスの末尾が残る） */}
          <View style={styles.addressBar}>
            <Ionicons
              name={kind === 'sql' ? 'server-outline' : kind === 'html' ? 'layers-outline' : 'globe-outline'}
              size={theme.fontSize.sm}
              color="#8B949E"
            />
            <Text
              style={[styles.addressText, { fontSize: theme.fontSize.sm }]}
              numberOfLines={1}
              ellipsizeMode="middle"
              maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
            >
              {shown?.url ?? ''}
            </Text>
          </View>
        </View>

        <View style={styles.tabs}>
          <View style={styles.tabsLeft}>
            {(isJson ? (['source'] as const) : (['preview', 'source'] as const)).map((key) => (
              <Pressable key={key} onPress={() => setTab(key)} style={[styles.tab, activeTab === key && styles.tabActive]}>
                <Text
                  style={[styles.tabText, { fontSize: theme.fontSize.sm }, activeTab === key && styles.tabTextActive]}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                >
                  {t(key === 'source' ? 'code.source' : isSql ? 'editor.sqlDbLabel' : 'code.preview')}
                </Text>
              </Pressable>
            ))}
          </View>
          {/* 鉛筆はどのタブでも同じ位置に出す（プレビューを見て直したくなることが多い・押しても編集面が開くだけ） */}
          {canEdit && (
            <Pressable onPress={startEdit} hitSlop={10} style={styles.editBtn}>
              <Ionicons name="pencil" size={Math.round(theme.fontSize.lg)} color="#E5E7EB" />
            </Pressable>
          )}
        </View>

        {/* プレビューの WebView はソース表示中も残す（切り替えるたびにページのスクリプトを走らせ直さない） */}
        {/* データベースも切り替えるたびに流し直さない。中身を保存したら key で作り直す */}
        {isSql && visible && (
          <View style={[styles.source, activeTab !== 'preview' && styles.hidden]}>
            {sqlSourceNote && (
              <Text style={[styles.sqlSourceNote, { fontSize: theme.fontSize.xs }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                {sqlSourceNote}
              </Text>
            )}
            <SqlDatabaseView key={sqlInits.join('\u0000')} sqlInits={sqlInits} />
          </View>
        )}
        {!isJson && !isSql && (
          <View style={[styles.webviewWrap, activeTab !== 'preview' && styles.hidden]}>
            {visible && html !== null && (
              <WebView
                style={styles.webview}
                source={{ html, baseUrl: 'about:blank' }}
                onShouldStartLoadWithRequest={onShouldStartLoadWithRequest}
                onMessage={handleMessage}
                // iPad でリンクをタップ（押し込み）すると iOS がリンク先のプレビューを小窓で開き、「Open Link」で
                // 外部のブラウザへ飛べてしまう（遷移の拒否より手前で起きる）。見るだけの画面なので切る
                allowsLinkPreview={false}
                javaScriptEnabled
                originWhitelist={['*']}
                scrollEnabled
                allowsInlineMediaPlayback={false}
              />
            )}
            {linkNotice && (
              <View pointerEvents="none" style={styles.linkNotice}>
                <Text
                  style={[styles.linkNoticeText, { fontSize: theme.fontSize.sm }]}
                  numberOfLines={3}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                >
                  {t('editor.pyPagesLinkNotFound', { url: linkNotice })}
                </Text>
              </View>
            )}
          </View>
        )}
        {activeTab === 'source' && (
          <View style={styles.source}>
            {sqlSourceTabNote && (
              <Text style={[styles.sqlSourceNote, { fontSize: theme.fontSize.xs }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                {sqlSourceTabNote}
              </Text>
            )}
            {/* コピーのボタンを本文の右上に置くため、一行の下で包み直す（一行に重ねない） */}
            <View style={styles.source}>
              <ScrollView style={styles.source} contentContainerStyle={styles.sourceContent}>
                <ScrollView horizontal showsHorizontalScrollIndicator indicatorStyle="white" alwaysBounceHorizontal={false}>
                  <SyntaxHighlightedCode code={sourceText} language={isSql ? 'sql' : isJson ? 'javascript' : 'html'} wrap={false} />
                </ScrollView>
              </ScrollView>
              {/* 本文のコピーは本文の右上（コードブロックと同じ位置） */}
              <Pressable onPress={copySource} hitSlop={8} style={[styles.copyBtn, copied && { backgroundColor: COPY_DONE_BG }]}>
                <Ionicons name={copied ? 'checkmark-sharp' : 'copy-outline'} size={Math.round(theme.fontSize.md)} color={copied ? COPY_DONE_COLOR : '#8B949E'} />
              </Pressable>
            </View>
          </View>
        )}
      </View>
      {/* 開いている間だけ置く（SqlInitModal は visible に関係なくキーを登録する＝Python ブロックの数だけ増やさない）。
          ⚠️ この Modal の中に置く（兄弟にすると2枚目の提示が黙って失敗する） */}
      {visible && canEdit && (
        <SqlInitModal
          visible={draft !== null}
          value={draft ?? ''}
          onChangeText={setDraft}
          onClose={cancelEdit}
          onSave={() => void saveEdit()}
          saveDisabled={!draft?.trim()}
          restoreFocusTrigger={editorRefocus}
          // タイトルは土台の名前（アドレスバーと同じ）＝デッキ編集の編集面ではここが名前の欄なので、
          // 名前を直せないこの入口でも同じ場所に名前を出す。デッキ全体に効くことは notice が伝える。
          title={shown?.url ?? ''}
          notice={t(saveFailed ? 'editor.pyPageEditFailed' : 'editor.pyPageEditNotice')}
          placeholder={t(isSql ? 'deck.sqlInitPlaceholder' : 'deck.htmlInitPlaceholder')}
        >
          <DiscardConfirmModal
            visible={confirmDiscard}
            canSave={!!draft?.trim()}
            onSave={() => { afterConfirmRef.current = () => void saveEdit(); setConfirmDiscard(false); }}
            onDiscard={() => { afterConfirmRef.current = () => setDraft(null); setConfirmDiscard(false); }}
            onClose={() => { afterConfirmRef.current = () => setEditorRefocus((n) => n + 1); setConfirmDiscard(false); }}
            onDismissed={() => { const next = afterConfirmRef.current; afterConfirmRef.current = null; next?.(); }}
          />
        </SqlInitModal>
      )}
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0D1117' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#30363D',
  },
  headerBtn: { padding: 4, minWidth: 40, alignItems: 'center' },
  // ガラスの丸（iPhone 32pt・iPad 38pt）は余白なしで置く＝ヘッダーの行を高くしない
  headerGlassBtn: { minWidth: 40, alignItems: 'center' },
  addressBar: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#161B22',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  addressText: { flex: 1, color: '#E5E7EB', fontFamily: 'monospace' },
  // [プレビュー｜ソース] はコード実行のプレビュー枠（ExecutionOutput）と同じ見た目
  tabs: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 8 },
  tabsLeft: { flexDirection: 'row', gap: 4 },
  tab: { paddingVertical: 7, paddingHorizontal: 16, borderRadius: 6, backgroundColor: '#161B22' },
  tabActive: { backgroundColor: '#1F6FEB' },
  tabText: { color: '#8B949E', fontWeight: '600' },
  tabTextActive: { color: '#FFFFFF' },
  editBtn: { padding: 6 },
  copyBtn: { position: 'absolute', top: 8, right: 12, padding: 4, borderRadius: 4, backgroundColor: 'rgba(0,0,0,0.4)' },
  webviewWrap: { flex: 1, backgroundColor: '#FFFFFF' },
  webview: { flex: 1, backgroundColor: '#FFFFFF' },
  hidden: { display: 'none' },
  linkNotice: { position: 'absolute', left: 16, right: 16, bottom: 24, backgroundColor: 'rgba(22,27,34,0.94)', borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10 },
  linkNoticeText: { color: '#E5E7EB', textAlign: 'center' },
  source: { flex: 1 },
  sqlSourceNote: { color: '#8B949E', paddingHorizontal: 12, paddingTop: 10 },
  sourceContent: { padding: 12, paddingBottom: 48 },
});
