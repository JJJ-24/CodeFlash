import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  Animated,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
  type TextInputInstance,
} from 'react-native';

import { useTranslation } from 'react-i18next';
// gesture-handler 3 の ScrollView は新 API の実装で、旧 API の Gesture（カード送り・ドラッグ並べ替え）と関係を結べないので旧実装を使う
import { LegacyScrollView as GHScrollView } from 'react-native-gesture-handler';

import { BlockItemHeader } from './BlockItemHeader';
import { CaretProbe } from './CaretProbe';
import { AppSwitch } from '@/components/AppSwitch';
import { ExecutionOutput, type OutputKeyTrigger } from '@/components/code/ExecutionOutput';
import { RUN_STOP_BG, RunButtonIcon } from '@/components/code/RunButtonIcon';
import { InteractivePreviewModal } from '@/components/code/InteractivePreviewModal';
import { SymbolPalette } from '@/components/code/SymbolPalette';
import { SyntaxHighlightedCode } from '@/components/study/SyntaxHighlightedCode';
import { InfoModal } from '@/components/InfoModal';
import { PageViewerModal } from '@/components/code/PageViewerModal';
import { PyPagesList } from '@/components/code/PyPagesList';
import { SqlDatabaseRow } from '@/components/code/SqlDatabaseRow';
import { usePickerKeys } from '@/components/settings/usePickerKeys';
import { EXECUTABLE_LANGUAGES, LANG_LABELS, LANGUAGES, PRO_LANGUAGES } from '@/lib/code-execution/constants';
import { DeckStagePicker } from '@/components/editor/DeckStagePicker';
import { DECK_STAGE_KEYS } from '@/lib/deckStageLabels';
import { activeDeckStageId, deckPagesShown, deckPagesShownPatch, isWebLanguage, pyPageIndexOf, sqlViewInits, type CodeSubStop } from '@/lib/codeBlockStops';
import { mentionsRequests } from '@/lib/code-execution/pyRequestsShim';
import { pagesFromDeckStages, resolveDeckStageHtml, resolveDeckStageSql } from '@/lib/deckStages';
import { useInteractivePreview } from '@/lib/InteractivePreviewContext';
import { useCodeExecution } from '@/hooks/useCodeExecution';
import { useInsertPair } from '@/hooks/useInsertPair';
import { useTapToEdit } from '@/hooks/useTapToEdit';
import { normalizeCodeText } from '@/lib/editor/codeInput';
import { EDITING_BORDER, useTheme, MAX_FONT_MULTIPLIER, CODE_STATE_HEADERS, COPY_DONE_COLOR, COPY_DONE_BG } from '@/lib/theme';
import { useProStore } from '@/store/pro';
import { useSettingsStore } from '@/store/settings';
import type { CodeBlock, DeckImage, DeckStage } from '@/types';
import { forgetAfterAlert, isBlurKeepingEdit, markEditHeld, restoreAfterAlert, useOverlayFocus } from '@/lib/alertFocus';
import { useBandAvoidingStyle } from '@/components/HorizontalSafeAreaLayout';
import { PickerFocusRing } from '@/components/settings/pickerRow';

interface Props {
  block: CodeBlock;
  isPreview: boolean;
  onChange: (patch: Partial<CodeBlock>) => void;
  onDelete: () => void;
  onRunStart?: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  collapsed?: boolean;
  flashTrigger?: number;
  /** 入力欄にカーソルが入った。土台・初期化の欄なら `sub` にその止まり先（058：Esc で青枠をそこへ戻す） */
  onFocusInput?: (sub?: CodeSubStop) => void;
  autoFocus?: boolean;
  isFocused?: boolean;
  editTrigger?: number;
  /** 054：アラートをキャンセルしたとき、最後のカーソル位置のまま編集を再開するトリガー */
  restoreTrigger?: number;
  onEditBlur?: () => void;
  onRunButtonPress?: () => void;
  runTrigger?: number;
  onAutoFocused?: () => void;
  blurTrigger?: number;
  /** 045: デッキの SQL 初期化の一覧。ブロックは deckSqlStageId で1つを選ぶ（未指定＝先頭）。
   *  ブロック固有 sqlInit の前に積まれる */
  deckSqlStages?: DeckStage[];
  /** 044: デッキの HTML/CSS 土台の一覧。ブロックは deckStageId で1つを選ぶ（未指定＝先頭） */
  deckHtmlStages?: DeckStage[];
  /** デッキの HTML 画像ライブラリ（043）。本文/土台の `img://name` を data URI へ解決する */
  deckHtmlImages?: DeckImage[];
  /** 058：J/K で止まっている土台・初期化の項目（青枠を重ねる） */
  focusedSub?: CodeSubStop | null;
  /** 058：止まり先の位置（ブロックの上端から見た y・高さ）。画面外ならスクロールするため */
  onSubLayout?: (sub: CodeSubStop, y: number, h: number) => void;
  /** 058：Return で土台・初期化の欄を開いて入力を始める */
  initEditTrigger?: { sub: 'sqlInit' | 'htmlInit'; n: number };
  /** 059：「デッキのページ」の一覧の開閉。J/K の止まり先（開いているときだけ URL に止まる）が開閉に依存するので BlockEditor が持つ */
  pyPagesExpanded?: boolean;
  /** プレビューの枠が出た・消えた（J/K の止まり先に足すため） */
  onPreviewFrameChange?: (visible: boolean) => void;
  /** 入力中の土台・初期化の欄を見出しのタップで畳んだ（入力をやめて、その欄に青枠を移す） */
  onInitCollapse?: (sub: 'sqlInit' | 'htmlInit') => void;
  /** 059：ページを見る画面から土台の中身を直すためのデッキ id */
  deckId?: string;
  /** Return／V で土台の確認画面を開く（`n` が変わるたびに1回） */
  stageViewTrigger?: number;
  /** V でブロック初期化SQLの確認画面を開く（`n` が変わるたびに1回） */
  initViewTrigger?: number;
  onPyPagesExpandedChange?: (expanded: boolean) => void;
  /** 059：Return／V で、止まっている URL のページを見る画面を開く */
  pyPageOpenTrigger?: { index: number; n: number };
  /** 058：G で言語の一覧を開く */
  langPickerTrigger?: number;
  /** 058：言語の一覧の開閉（開いている間はエディタがキーを手放す＝タップで開いたときも） */
  onOverlayChange?: (open: boolean) => void;
  /** 058：本文の入力欄（コード表示）と実行結果の先頭の位置（ブロックの上端から見た y）。
   *  Return で編集を始めたとき・実行したときのスクロールを「必要な分だけ」にするため */
  onCodeAreaLayout?: (y: number, h: number) => void;
  onOutputLayout?: (y: number) => void;
  /** 058：プレビュー枠のキー操作（V・⇧F・⇧R）。ExecutionOutput へそのまま渡す */
  outputKeyTrigger?: OutputKeyTrigger | null;
  /**
   * 本文・土台・初期化SQLの入力中にカーソルの行が動いたとき、見せたい範囲の上端・下端
   * （**ブロックの上端から**の距離。最後の行では下に続くもの〈記号パレット・次の項目の頭〉まで含める）を通知する。BlockEditor が見えていなければスクロールする（TextBlockItem と同じ。
   * 入力欄を包む横 ScrollView が iOS の自動スクロールを吸収しているため、追従はアプリ側でやる）。
   */
  onCaretMove?: (top: number, bottom: number) => void;
}

export function CodeBlockItem({ block, isPreview, onChange, onDelete, onRunStart, onMoveUp, onMoveDown, collapsed, flashTrigger = 0, onFocusInput, autoFocus, isFocused, editTrigger, restoreTrigger, blurTrigger, onEditBlur, onRunButtonPress, runTrigger, onAutoFocused, deckSqlStages, deckHtmlStages, deckHtmlImages, focusedSub, onSubLayout, initEditTrigger, pyPagesExpanded = false, onPreviewFrameChange, onInitCollapse, deckId, stageViewTrigger = 0, initViewTrigger = 0, onPyPagesExpandedChange, pyPageOpenTrigger, langPickerTrigger, onOverlayChange, outputKeyTrigger, onCodeAreaLayout, onOutputLayout, onCaretMove }: Props) {
  const { t } = useTranslation();
  const [langModalVisible, setLangModalVisible] = useState(false);
  const [focused, setFocused] = useState(false);
  const [codeCopied, setCodeCopied] = useState(false);
  const [proModalVisible, setProModalVisible] = useState(false);
  const [expandVisible, setExpandVisible] = useState(false);
  const { setOpen: setPreviewOpen } = useInteractivePreview();
  const isPro = useProStore(s => s.isPro);
  const keyboardShortcutsEnabled = useSettingsStore((s) => s.keyboardShortcutsEnabled);
  const { width } = useWindowDimensions();
  const { result, liveLogs, htmlSource, baseUrl, previewMode, runNonce, isRunning, run, clear, reset, stop, handleMessage } = useCodeExecution(onRunStart);
  const isEmpty = block.content.trim() === '';
  // 削除確認（✕）の空判定は本文だけでなくブロック固有の初期化SQL / HTML 土台も見る。
  // 土台のみ入力済みのブロックを ✕ で消すとき確認アラートを出すため。
  // （本文のみで判定するカード保存ゲート＝isFrontEmpty は従来どおりで別基準）
  const isEmptyForDelete = isEmpty && !block.sqlInit?.trim() && !block.htmlInit?.trim();
  const prevCollapsedRef = useRef(collapsed);
  const [flashAnim] = useState(() => new Animated.Value(0));
  // 開くフェードは JS でやる（Modal は `animationType="none"`）。iOS は VC のトランジション中に
  // タッチを配送しないので、`fade` のままだと開いた直後の操作が空振りする（CLAUDE.md の
  // 中央ダイアログの項）。⚠️ ここは**構造を変えず** Animated.View を1枚かぶせるだけにする
  // （背景 Pressable を兄弟へ移すと「シート本体のタップでも閉じる」現在の挙動まで変わるため）。
  const [langFade] = useState(() => new Animated.Value(0));
  const codeInputRef = useRef<TextInputInstance>(null);
  const initSqlInputRef = useRef<TextInputInstance>(null);
  const initHtmlInputRef = useRef<TextInputInstance>(null);
  const [initSqlFocused, setInitSqlFocused] = useState(false);
  const [initHtmlFocused, setInitHtmlFocused] = useState(false);
  // 言語選択モーダルを開いたとき、選択中の言語までスクロールするための位置
  const selectedLangYRef = useRef(0);
  const { insertPair, selection, handleSelectionChange, restoreSelection } = useInsertPair(
    block.content,
    (text) => onChange({ content: text }),
    codeInputRef,
  );

  // カーソル追従（`CaretProbe`）：本文と、土台・初期化SQLの欄（同時に入力するのは1つなので位置は共用）
  const [caretEnd, setCaretEnd] = useState(block.content.length);
  // ⚠️ 土台・初期化SQLの欄は表示用の部品をタップして入力欄へ入れ替え、プログラムでフォーカスする＝onSelectionChange は来ない。
  //   編集を始めるときにカーソルの位置へ合わせる（0 のままだと1行目として測り、最後の行の下を見せるぶんが足されず
  //   iOS の自動スクロールのぎりぎりで止まった＝1行上で止まって見えた）
  const [initCaretEnd, setInitCaretEnd] = useState(0);
  // 土台・初期化SQLの欄も本文と同じ仕組み（最後のカーソル位置・記号パレット）。カーソルは欄ごとに覚える
  const sqlPair = useInsertPair(block.sqlInit ?? '', (text) => onChange({ sqlInit: text }), initSqlInputRef);
  const htmlPair = useInsertPair(block.htmlInit ?? '', (text) => onChange({ htmlInit: text }), initHtmlInputRef);
  const codeAreaRef = useRef({ y: 0, h: 0 });
  // 最後に測った本文のカーソルの行（本文の欄の上端から）。⚠️ 欄の位置・高さが変わったら測り直す＝編集に入った直後は
  //   表示用の部品の古い寸法で「最後の行」を判定することになり、カーソルの行がキーボードに半分隠れた（2026-10-30）
  const lastCodeProbeRef = useRef<{ t: number; b: number } | null>(null);
  const emitCodeCaret = () => {
    const p = lastCodeProbeRef.current;
    if (!p || !onCaretMove) return;
    const { y, h } = codeAreaRef.current;
    // 最後の行にいるときは記号パレットの下まで見せる。カーソルの行から測る＝改行を連打しても
    // 古い寸法に引っ張られない（入力欄の高さは改行の直後はまだ古い＝「最後の行」の判定はそれでも成り立つ側に倒れる）
    const onLastLine = p.b >= h - CODE_INPUT_PADDING_V - 2;
    onCaretMove(y + p.t, y + p.b + (onLastLine ? CODE_INPUT_PADDING_V + CODE_PALETTE_ALLOWANCE : 0));
  };
  // 土台・初期化SQLの欄：セクションの位置（ブロックの上端から）と、セクションの中の入力欄の位置・寸法
  const sectionYRef = useRef<Partial<Record<CodeSubStop, number>>>({});
  const [initInputBox, setInitInputBox] = useState({ y: 0, w: 0, h: 0 });
  const initCaret = (sub: 'sqlInit' | 'htmlInit') => (t: number, b: number) => {
    const base = (sectionYRef.current[sub] ?? 0) + initInputBox.y;
    // 最後の行にいるときは、欄の下に続く項目の頭まで見せる（iOS の自動スクロールは最下行でぎりぎり止まるため）
    const onLastLine = b >= initInputBox.h - INIT_INPUT_PADDING_V - 2;
    onCaretMove?.(base + t, base + b + (onLastLine ? INIT_INPUT_PADDING_V + INIT_BELOW_ALLOWANCE : 0));
  };
  const initInputLayout = (e: { nativeEvent: { layout: { y: number; width: number; height: number } } }) => {
    const { y, width: w, height: h } = e.nativeEvent.layout;
    setInitInputBox((prev) => (prev.y === y && prev.w === w && prev.h === h ? prev : { y, w, h }));
  };
  const handleCodeSelectionChange = useCallback(
    (e: { nativeEvent: { selection: { start: number; end: number } } }) => {
      handleSelectionChange(e);
      setCaretEnd(e.nativeEvent.selection.end);
    },
    [handleSelectionChange],
  );

  const skipEditBlurRef = useRef(false);
  // SQL ブロック固有の初期化SQL欄の開閉（常に閉じて始める＝下の HTML/CSS 土台と同じ）
  const [showInitSql, setShowInitSql] = useState(false);
  // 「実行前プレビュー」の説明の開閉（既定は閉じる。理由は DeckStagePicker のコメント参照）
  const [showPreviewInitInfo, setShowPreviewInitInfo] = useState(false);
  const [showPyPagesShowInfo, setShowPyPagesShowInfo] = useState(false);
  // ブロック固有の初期化SQL / HTML 土台の説明の開閉（既定は閉じる）
  const [showSqlInitInfo, setShowSqlInitInfo] = useState(false);
  const [showHtmlInitInfo, setShowHtmlInitInfo] = useState(false);
  // ブロック固有の HTML/CSS 土台欄の開閉。初期化SQL と同じく常に閉じて始める（中身があることは青ドットで分かる）。
  // ⚠️ 開閉をカードに保存しない＝カードごとに閉じて保存する手間が残り、見た目の都合のデータが同期・エクスポートに乗る
  const [showInitHtml, setShowInitHtml] = useState(false);
  // 059：「デッキのページ」の一覧の行の位置（一覧の上端から見た y）と、一覧そのものの位置（ブロックの上端から見た y）。
  // 止まり先の位置はブロックの上端から見た y で渡すので、両方を足す（どちらが先に測れても揃うように両方を控える）
  const pyPagesYRef = useRef(0);
  const pyPageRowsRef = useRef<Record<number, { y: number; h: number }>>({});
  const reportPyPageRow = (i: number) => {
    const r = pyPageRowsRef.current[i];
    if (r) onSubLayout?.(`pyPage:${i}`, pyPagesYRef.current + r.y, r.h);
  };

  // SQL 実行時にクエリ本体の前に流す初期化SQL（デッキ共通 → ブロック固有）。SQL 以外は undefined
  // 045: デッキ側は deckSqlStageId で選ばれた1つ（未指定＝先頭・削除済み参照は積まない）。
  // SQL は言語自体が Pro 限定（実行ゲート）なので、HTML 側と違いここに Pro 判定は要らない。
  const sqlInits = block.language === 'sql' ? [resolveDeckStageSql(deckSqlStages, block), block.sqlInit ?? ''] : undefined;
  const sqlStages = deckSqlStages ?? [];
  // 選択中の SQL 土台。deckSqlStageId 未指定なら先頭。**削除済みの id を指しているときは null**
  const activeSqlStageId = activeDeckStageId(sqlStages, block.noDeckSqlInit, block.deckSqlStageId);

  // 土台（HTML/CSS）を積む web 系ブロックか。デッキ共通土台の ON/OFF トグルの表示条件に使う。
  const isWebLang = isWebLanguage(block.language);

  // Web 系4言語（html / js・ts / css）で body 先頭に加算する HTML/CSS 土台（デッキ共通 → ブロック固有）。
  // html も 2026-08-08 からブロック土台を持つ（カード単位の「出題の前提」を置けるようにするため。
  // 土台＝実行前から見える前提／本文＝実行して初めて出る答え、という軸は 4 言語で共通）。それ以外の言語は undefined。
  // `noDeckHtmlInit` のブロックはデッキ共通の土台を積まない（土台が無関係なブロックで
  // 無関係なプレビューを出さないため。js/ts は土台が空になるのでコンソール実行に戻る）。
  // 土台は Pro 機能なので**非 Pro では積まない**（体験終了後や配布デッキで、土台つきの
  // js/ts を実行すると可視プレビューが出てしまい html/css の実行ゲートが素通しになる）。
  // 044: デッキ側は deckStageId で選ばれた1つ（未指定＝先頭・削除済み参照は積まない）。
  const deckStage = isPro ? resolveDeckStageHtml(deckHtmlStages, block) : '';
  const blockStage = isPro ? (block.htmlInit ?? '') : '';
  const htmlInits = isWebLang ? [deckStage, blockStage] : undefined;
  // 044: デッキ土台の選択 UI 用。土台が1つだけなら従来の ON/OFF トグル、2つ以上でチップの選択になる。
  const deckStages = deckHtmlStages ?? [];
  // 選択中の土台。deckStageId 未指定なら先頭。**削除済みの id を指しているときは null**
  // （＝効果としては「使わない」なので、そのようにハイライトする）。
  const activeStageId = activeDeckStageId(deckStages, block.noDeckHtmlInit, block.deckStageId);
  // 非 Pro のため土台を落として実行した js/ts か（＝Pro なら土台を積んだはずのブロック）。
  // 実行はブロックしない：JS 実行は無料機能で、デッキ共通土台は既定 ON かつ切る手段（noDeckHtmlInit）が
  // Pro 限定のため、止めると「土台のあるデッキでは console.log すら実行できない」逃げ場のない状態になる。
  // 代わりに結果パネルへ理由を1行出す（DOM を触るコードはそこで null 参照エラーになる）。
  const stageDroppedByPro =
    !isPro &&
    (block.language === 'javascript' || block.language === 'typescript') &&
    (resolveDeckStageHtml(deckHtmlStages, block).trim() !== '' || !!block.htmlInit?.trim());
  // 059：Python の `requests.get()` に答えるページ（デッキの URL 名の土台）。土台は Pro 機能なので非 Pro では渡さない
  // （html/js の土台と同じ。実行は止めない＝Python 実行は無料機能）。`requests` を使うカードにだけ理由を1行出す。
  const pyPages = block.language === 'python' && isPro ? pagesFromDeckStages(deckHtmlStages) : undefined;
  // 059：「デッキのページ」の一覧の表示用（Pro でなければ行ごと出さないので、ここは Pro 判定なしで数える）
  const pyPageList = block.language === 'python' ? pagesFromDeckStages(deckHtmlStages) : [];
  const pyPagesDroppedByPro =
    !isPro && block.language === 'python' && pagesFromDeckStages(deckHtmlStages).length > 0 && mentionsRequests(block.content);
  // 「ソース」タブに出す土台テキスト（案a）。非空の土台だけを結合する。
  const previewSource = (htmlInits ?? []).filter((s) => s && s.trim() !== '').join('\n');
  // 041: 全画面インタラクティブプレビューの土台配列と、開ける条件（html は常に／js・ts は土台あり時。Pro 限定）。
  const stages = (htmlInits ?? []).filter((s) => s && s.trim() !== '');
  const canExpand =
    isPro &&
    (block.language === 'html' ||
      // css は土台が無くても web プレビュー（＝全画面で開ける）。js/ts だけが土台必須。
      block.language === 'css' ||
      ((block.language === 'javascript' || block.language === 'typescript') && previewSource.trim() !== ''));

  // 実行前プレビュー（土台の初期状態）を出す対象。**html も含める**：土台に追記して完成させる
  // 出題（土台を見てから本文を書く）で「実行前に土台が見えている」ことに意味があるため。
  // 040 当初は html を対象外にしていたが、その用途が出てきたので方針変更（docs/040 参照）。
  // 表示されるのはどの言語でもデッキ/ブロックの土台だけで、本文は実行するまで描画されない
  // （本文まで追従描画すると答えが書きながら見えてしまい、カードの「書いて→実行して答え合わせ」と衝突する）。
  // 土台が空なら previewSource も空になり枠自体が出ないので、土台を使わないカードは従来どおり。
  const canStaticPreview =
    isPro &&
    (block.language === 'javascript' || block.language === 'typescript' || block.language === 'html' || block.language === 'css');

  // 実行前プレビューで土台の後ろに描く本文。html で `previewInit` が ON のときだけ。
  // js/ts では渡さない（本文は JS なので実行前に走らせてはいけない）。
  const staticBody = block.language === 'html' && block.previewInit ? block.content : undefined;

  // ⛶ 全画面（041）はインラインの「実行前＝土台だけ／実行後＝結果」と**同じ軸**に乗る。
  // 開いた時点のインラインの状態（execActive）で実行前/実行後が決まり、モーダル内の ▶/⟲ で往復できる。
  // 未実行から本文を走らせると 040 の「実行するまで本文の結果は見せない（答えを先に見せない）」原則が
  // 全画面だけ素通しになるため、実行前に描くのは土台＋staticBody（html の previewInit が ON のときだけ）。
  const execActive = previewMode && !!htmlSource;


  // タップ・Return・アラートをキャンセルした後の再開（054）は、どれも最後のカーソル位置のまま（テキストブロックと同じ）
  const enterEditMode = useCallback(() => {
    setCaretEnd(restoreSelection().end);
    setFocused(true);
    setTimeout(() => codeInputRef.current?.focus(), 50);
  }, [restoreSelection]);

  const tapToEdit = useTapToEdit(enterEditMode);

  // 土台欄（初期化SQL / HTML 土台）も本文と同じく、フォーカス外はハイライト表示・タップで編集復帰にする。
  const { restoreSelection: restoreSqlSelection } = sqlPair;
  const { restoreSelection: restoreHtmlSelection } = htmlPair;
  const enterInitSqlEdit = useCallback(() => {
    setInitCaretEnd(restoreSqlSelection().end);
    setInitSqlFocused(true);
    setTimeout(() => initSqlInputRef.current?.focus(), 50);
  }, [restoreSqlSelection]);
  const initSqlTapToEdit = useTapToEdit(enterInitSqlEdit);
  const enterInitHtmlEdit = useCallback(() => {
    setInitCaretEnd(restoreHtmlSelection().end);
    setInitHtmlFocused(true);
    setTimeout(() => initHtmlInputRef.current?.focus(), 50);
  }, [restoreHtmlSelection]);
  const initHtmlTapToEdit = useTapToEdit(enterInitHtmlEdit);

  // 058：Return＝欄を開いて（折りたたみなら展開して）入力を始める
  const startInitEdit = useEffectEvent(() => {
    if (!initEditTrigger || initEditTrigger.n === 0) return;
    if (initEditTrigger.sub === 'sqlInit') { setShowInitSql(true); enterInitSqlEdit(); }
    else { setShowInitHtml(true); enterInitHtmlEdit(); }
  });
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- トリガーを受けて、入力欄の focus/blur と順番を守りながら変える（レンダー中へ移すと順番が逆になる・docs/062 Phase 4）
    startInitEdit();
  }, [initEditTrigger]);

  // 058：止まり先の青枠と位置（位置はブロックの上端から見た y＝セクションはブロックの直接の子）
  // 入力中に畳むと入力欄が消えて onBlur が届かず「入力中」のまま残るので、先に入力をやめる
  function toggleInitSql() {
    if (showInitSql && initSqlFocused) {
      initSqlInputRef.current?.blur();
      setInitSqlFocused(false);
      onInitCollapse?.('sqlInit');
    }
    setShowInitSql((v) => !v);
  }
  function toggleInitHtml() {
    if (showInitHtml && initHtmlFocused) {
      initHtmlInputRef.current?.blur();
      setInitHtmlFocused(false);
      onInitCollapse?.('htmlInit');
    }
    setShowInitHtml((v) => !v);
  }

  // 入力中はオレンジ。⚠️ 編集が始まるとエディタ側のフォーカス（focusedSub）は外れるので、入力中かどうかはこの欄の状態で見る
  const subRing = (sub: CodeSubStop) => {
    const editing = keyboardShortcutsEnabled && ((sub === 'sqlInit' && initSqlFocused) || (sub === 'htmlInit' && initHtmlFocused));
    if (!editing && focusedSub !== sub) return null;
    return <View pointerEvents="none" style={[styles.subRing, { borderColor: editing ? EDITING_BORDER : theme.colors.primary }]} />;
  };
  // ⚠️ 062：「ref を使う関数を作る関数」をレンダー中に呼ばせない（React Compiler の lint〈refs〉）＝(key, e) を受ける1つの関数にする
  const onSubLayoutEvent = (sub: CodeSubStop, e: { nativeEvent: { layout: { y: number; height: number } } }) => {
    sectionYRef.current[sub] = e.nativeEvent.layout.y;
    onSubLayout?.(sub, e.nativeEvent.layout.y, e.nativeEvent.layout.height);
  };

  // 作られたときの1回だけ
  const focusOnMount = useEffectEvent(() => {
    if (autoFocus) { setFocused(true); setTimeout(() => codeInputRef.current?.focus(), 50); onAutoFocused?.(); }
  });
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- トリガーを受けて、入力欄の focus/blur と順番を守りながら変える（レンダー中へ移すと順番が逆になる・docs/062 Phase 4）
    focusOnMount();
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- トリガーを受けて、入力欄の focus/blur と順番を守りながら変える（レンダー中へ移すと順番が逆になる・docs/062 Phase 4）
    if ((editTrigger ?? 0) > 0) enterEditMode();
  }, [editTrigger, enterEditMode]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- トリガーを受けて、入力欄の focus/blur と順番を守りながら変える（レンダー中へ移すと順番が逆になる・docs/062 Phase 4）
    if ((restoreTrigger ?? 0) > 0) enterEditMode();
  }, [restoreTrigger, enterEditMode]);

  useEffect(() => {
    if ((blurTrigger ?? 0) > 0) { codeInputRef.current?.blur(); initSqlInputRef.current?.blur(); initHtmlInputRef.current?.blur(); }
  }, [blurTrigger]);

  // 058：言語の一覧のキー（J/K・Return/Space＝選んで閉じる・Esc）。開いたときのフォーカスは今の言語。
  // 矢印は iPhone のみ（カードエディタの上に出る＝iPad で登録すると編集中のカーソル移動を奪う）。
  const selectLanguage = (lang: string) => {
    // 選び変えたら入力中だった欄へは戻さない（同じ言語を選んだだけなら戻す）
    if (lang !== block.language) forgetAfterAlert();
    if (!EXECUTABLE_LANGUAGES.includes(lang)) reset();
    onChange({
      language: lang,
      ...(!EXECUTABLE_LANGUAGES.includes(lang) && { executable: false }),
    });
    useSettingsStore.getState().setLastSelectedCodeLanguage(lang);
  };
  // keepEditing＝編集の見た目を残す（残さないと一覧の後ろでブロックが縮み、閉じたあと伸びてちらつく）
  const langModalShown = useOverlayFocus(langModalVisible, { keepEditing: true });
  const { focusedIndex: langKeysFocusedIndex, onRowLayout: langKeysOnRowLayout, scrollProps: langKeysScrollProps, scrollRef: langKeysScrollRef } = usePickerKeys({
    visible: langModalVisible,
    items: LANGUAGES,
    value: block.language,
    onPick: selectLanguage,
    onClose: () => setLangModalVisible(false),
    arrows: !(Platform as any).isPad,
  });

  // 言語選択モーダルを開いたら選択中の言語が見える位置までスクロールする＋フェードを再生する
  useEffect(() => {
    if (!langModalVisible) return;
    langFade.setValue(0);
    Animated.timing(langFade, { toValue: 1, duration: 150, useNativeDriver: true }).start();
    const id = setTimeout(() => {
      langKeysScrollRef.current?.scrollTo({ y: Math.max(0, selectedLangYRef.current - 40), animated: false });
    }, 30);
    return () => clearTimeout(id);
  }, [langModalVisible, langFade, langKeysScrollRef]);

  // 058：言語の一覧の開閉を親へ伝える（開いている間はエディタのキーを手放す）
  // 開いたまま消えた（タブ切替など）ときも閉じたことにする＝エディタのキーが戻らなくなるのを防ぐ
  const notifyOverlay = useEffectEvent((open: boolean) => { onOverlayChange?.(open); });
  useEffect(() => {
    if (!langModalVisible) return;
    notifyOverlay(true);
    return () => notifyOverlay(false);
  }, [langModalVisible]);

  // 土台の確認画面（デッキ土台の行の目のボタン・ブロック初期化の行の目のボタン・プレビューの「データベース」の行）
  // 'deck'＝デッキ土台／デッキ初期化（プレビューでは流れる初期化SQL全部）・'block'＝ブロック初期化SQL
  const [stageViewOpen, setStageViewOpen] = useState<'deck' | 'block' | null>(null);
  const stageViewable = !isPro ? false : block.language === 'sql'
    ? (isPreview ? sqlViewInits(block, deckSqlStages).length > 0 : activeSqlStageId !== null)
    : isWebLang && !isPreview && activeStageId !== null;
  // ブロック初期化は中身があるときだけ（データベースはデッキ初期化 → ブロック初期化を流した結果＝本文の実行と同じ状態）
  const blockInitViewable = isPro && block.language === 'sql' && !isPreview && !!block.sqlInit?.trim();
  function openStageView(target: 'deck' | 'block' = 'deck') {
    if (!(target === 'block' ? blockInitViewable : stageViewable)) return;
    setStageViewOpen(target);
    setPreviewOpen(true);
  }
  function closeStageView() {
    setStageViewOpen(null);
    setPreviewOpen(false);
  }
  const openStageViewFromKey = useEffectEvent(() => {
    if (stageViewTrigger > 0) openStageView();
  });
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- キー（トリガー）を受けて開く
    openStageViewFromKey();
  }, [stageViewTrigger]);
  const openInitViewFromKey = useEffectEvent(() => {
    if (initViewTrigger > 0) openStageView('block');
  });
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- キー（トリガー）を受けて開く
    openInitViewFromKey();
  }, [initViewTrigger]);
  // 編集モードは選んでいるデッキ土台（鉛筆で直す対象）。プレビューは学習画面と同じ＝流れる初期化SQL全部を読むだけ
  const stageViewPage = (() => {
    if (!stageViewOpen) return null;
    // ブロック初期化はその場の欄で直せるので鉛筆は出さない（id を渡さない）
    if (stageViewOpen === 'block') return { url: t('editor.sqlInitLabel'), content: block.sqlInit ?? '' };
    if (block.language === 'sql' && isPreview) {
      return { url: t('editor.sqlDbLabel'), content: sqlViewInits(block, deckSqlStages).join('\n\n') };
    }
    const stages = block.language === 'sql' ? sqlStages : deckStages;
    const activeId = block.language === 'sql' ? activeSqlStageId : activeStageId;
    const index = stages.findIndex((s) => s.id === activeId);
    if (index < 0) return null;
    const stage = stages[index];
    const keys = DECK_STAGE_KEYS[block.language === 'sql' ? 'sql' : 'html'];
    return { id: stage.id, url: stage.name.trim() || t(keys.defaultName, { n: index + 1 }), content: stage.content };
  })();

  // 058：G＝言語の一覧を開く（プレビューでは言語を変えられない）
  const openLangPickerFromKey = useEffectEvent(() => {
    if ((langPickerTrigger ?? 0) > 0 && !isPreview) setLangModalVisible(true);
  });
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- トリガーを受けて、入力欄の focus/blur と順番を守りながら変える（レンダー中へ移すと順番が逆になる・docs/062 Phase 4）
    openLangPickerFromKey();
  }, [langPickerTrigger]);

  const runFromKey = useEffectEvent(() => {
    if ((runTrigger ?? 0) > 0 && block.executable) {
      // R キーを実行中にもう一度押したら中止（実行ボタンと同じ）
      if (isRunning) {
        stop();
        return;
      }
      if (PRO_LANGUAGES.includes(block.language) && !isPro) {
        setProModalVisible(true);
        return;
      }
      run(block.content, block.language, sqlInits, htmlInits, deckHtmlImages, pyPages);
    }
  });
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- トリガーを受けて、入力欄の focus/blur と順番を守りながら変える（レンダー中へ移すと順番が逆になる・docs/062 Phase 4）
    runFromKey();
  }, [runTrigger]);

  const theme = useTheme();
  const bandAvoid = useBandAvoidingStyle();

  useEffect(() => {
    if (isPreview) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- トリガーを受けて、入力欄の focus/blur と順番を守りながら変える（レンダー中へ移すと順番が逆になる・docs/062 Phase 4）
      setFocused(false);
      codeInputRef.current?.blur();
      // 土台/初期化のセクションはプレビューでは描画しないので、フォーカス状態も戻す。
      // アンマウントでは onBlur が確実には来ず、編集へ戻したとき入力欄が開いたままに見えるため。
      setInitSqlFocused(false);
      setInitHtmlFocused(false);
    }
  }, [isPreview]);

  useEffect(() => {
    if (collapsed) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- トリガーを受けて、入力欄の focus/blur と順番を守りながら変える（レンダー中へ移すと順番が逆になる・docs/062 Phase 4）
      setFocused(false);
      codeInputRef.current?.blur();
    } else if (prevCollapsedRef.current === true) {
      setFocused(false);
    }
    prevCollapsedRef.current = collapsed;
  }, [collapsed]);

  useEffect(() => {
    if (flashTrigger > 0) {
      flashAnim.setValue(1);
      Animated.timing(flashAnim, { toValue: 0, duration: 600, useNativeDriver: true }).start();
    }
  }, [flashTrigger, flashAnim]);

  async function handleCodeCopy() {
    await Clipboard.setStringAsync(block.content);
    setCodeCopied(true);
    setTimeout(() => setCodeCopied(false), 1000);
  }

  const [sqlInitCopied, setSqlInitCopied] = useState(false);
  const [htmlInitCopied, setHtmlInitCopied] = useState(false);
  async function handleSqlInitCopy() {
    if (!block.sqlInit?.trim()) return;
    await Clipboard.setStringAsync(block.sqlInit);
    setSqlInitCopied(true);
    setTimeout(() => setSqlInitCopied(false), 1000);
  }
  async function handleHtmlInitCopy() {
    if (!block.htmlInit?.trim()) return;
    await Clipboard.setStringAsync(block.htmlInit);
    setHtmlInitCopied(true);
    setTimeout(() => setHtmlInitCopied(false), 1000);
  }

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.codeBackground, borderColor: isRunning ? '#43A047' : flashTrigger > 0 ? theme.colors.primary : focused ? '#FB8C00' : isFocused ? theme.colors.primary : (theme.dark ? '#3A3A3A' : '#333'), borderWidth: (isRunning || focused || isFocused) ? 2 : 1 }]}>
      <BlockItemHeader
        onDelete={onDelete}
        collapsed={collapsed}
        isEmpty={isEmptyForDelete}
        onMoveUp={onMoveUp}
        onMoveDown={onMoveDown}
        onHeaderPress={(focused || initSqlFocused || initHtmlFocused) ? () => { codeInputRef.current?.blur(); initSqlInputRef.current?.blur(); initHtmlInputRef.current?.blur(); } : undefined}
        hideDelete={isPreview}
        style={{ backgroundColor: isRunning ? CODE_STATE_HEADERS[theme.dark ? 'dark' : 'light'].running : focused ? CODE_STATE_HEADERS[theme.dark ? 'dark' : 'light'].editing : isFocused ? CODE_STATE_HEADERS[theme.dark ? 'dark' : 'light'].focus : (theme.dark ? '#333333' : '#2D2D2D') }}
      >
        {isPreview ? (
          <View style={styles.langBtn}>
            <Text style={[styles.langText, { fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>{LANG_LABELS[block.language] ?? block.language}</Text>
          </View>
        ) : (
          <Pressable onPress={() => setLangModalVisible(true)} style={styles.langBtn}>
            <Text style={[styles.langText, { fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>{LANG_LABELS[block.language] ?? block.language}</Text>
            <Text style={[styles.langChevron, { fontSize: theme.fontSize.xs }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>▾</Text>
          </Pressable>
        )}

        <View style={styles.headerRight}>
          {!collapsed && !isPreview && EXECUTABLE_LANGUAGES.includes(block.language) && (
            <>
              {!block.executable && <Text style={[styles.execLabel, { fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>{t('code.run')}</Text>}
              <AppSwitch
                value={block.executable}
                onValueChange={(v) => onChange({ executable: v })}
                thumbColor="#FFF"
                style={styles.execSwitch}
              />
            </>
          )}

          {!collapsed && block.executable && (
            <TouchableOpacity
              style={[styles.runBtn, { paddingHorizontal: Math.round(theme.fontSize.sm * 1.5) }, isRunning && { backgroundColor: RUN_STOP_BG }]}
              onPress={() => {
                // 実行中にもう一度押したら中止（開始直後の誤操作は stop() 側で無視する）
                if (isRunning) {
                  stop();
                  return;
                }
                if (PRO_LANGUAGES.includes(block.language) && !isPro) {
                  setProModalVisible(true);
                  return;
                }
                if (focused) {
                  skipEditBlurRef.current = true;
                  codeInputRef.current?.blur();
                  setFocused(false);
                }
                onRunButtonPress?.();
                run(block.content, block.language, sqlInits, htmlInits, deckHtmlImages, pyPages);
              }}
            >
              <RunButtonIcon running={isRunning} size={Math.round(theme.fontSize.lg)} />
            </TouchableOpacity>
          )}
        </View>
      </BlockItemHeader>

      {/* コード入力エリア */}
      {collapsed ? (
        <Text style={[styles.collapsedPreview, { fontSize: theme.fontSize.sm }]} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
          {block.content || t('editor.emptyCodeBlock')}
        </Text>
      ) : (
        <>
          <View
            style={styles.codeArea}
            onLayout={(e) => {
              codeAreaRef.current = { y: e.nativeEvent.layout.y, h: e.nativeEvent.layout.height };
              if (focused) emitCodeCaret();
              onCodeAreaLayout?.(e.nativeEvent.layout.y, e.nativeEvent.layout.height);
            }}
          >
            {focused && !isPreview && onCaretMove ? (
              <CaretProbe
                text={block.content}
                caretEnd={caretEnd}
                style={[styles.codeInput, { fontSize: theme.fontSize.md, width: width - 32 }]}
                paddingTop={CODE_INPUT_PADDING_V}
                onCaret={(t, b) => { lastCodeProbeRef.current = { t, b }; emitCodeCaret(); }}
              />
            ) : null}
            {/* alwaysBounceHorizontal={false}：収まっているコードの上で横ドラッグを掴まない
                （学習画面のカード送りスワイプと同じ理由。ここは死角の実害は小さいが挙動を揃える） */}
            {isPreview ? (
              <GHScrollView horizontal showsHorizontalScrollIndicator={false} alwaysBounceHorizontal={false}>
                <SyntaxHighlightedCode code={block.content} language={block.language} wrap={false} />
              </GHScrollView>
            ) : focused ? (
              <ScrollView horizontal scrollEnabled={false} showsHorizontalScrollIndicator={false} style={{ width: width - 32 }}>
                <TextInput
                  ref={codeInputRef}
                  style={[styles.codeInput, { fontSize: theme.fontSize.md, width: width - 32 }]}
                  value={block.content}
                  selection={selection}
                  onChangeText={(v) => onChange({ content: normalizeCodeText(v) })}
                  onSelectionChange={handleCodeSelectionChange}
                  multiline
                  scrollEnabled={false}
                  placeholder={t('editor.codePlaceholder')}
                  placeholderTextColor="#6B7280"
                  onFocus={() => { setFocused(true); onFocusInput?.(); }}
                  // 一覧・ショートカット一覧を開くためにカーソルを外しただけ＝編集を続ける（閉じたら restoreTrigger で戻る）
                  onBlur={() => { if (isBlurKeepingEdit()) { markEditHeld(); return; } setFocused(false); if (!skipEditBlurRef.current) { onEditBlur?.(); } skipEditBlurRef.current = false; }}
                  textAlignVertical="top"
                  autoCapitalize="none"
                  autoCorrect={false}
                  spellCheck={false}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
                />
              </ScrollView>
            ) : (
              <View {...tapToEdit}>
                {isEmpty ? (
                  <Text style={[styles.codeEmptyPrompt, { color: theme.colors.textTertiary, fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                    {t('editor.codePlaceholder')}
                  </Text>
                ) : (
                  <View style={{ minHeight: 56 }}>
                    <SyntaxHighlightedCode code={block.content} language={block.language} />
                  </View>
                )}
              </View>
            )}
            <Pressable style={[styles.codeCopyBtn, codeCopied && { backgroundColor: COPY_DONE_BG }]} onPress={handleCodeCopy} hitSlop={8}>
              <Ionicons name={codeCopied ? 'checkmark-sharp' : 'copy-outline'} size={theme.fontSize.sm} color={codeCopied ? COPY_DONE_COLOR : '#4B5563'} />
            </Pressable>
          </View>

          <SymbolPalette
            visible={focused && !isPreview}
            onInsertPair={insertPair}
            theme={theme}
          />

          {/* SQL ブロック固有の初期化SQL（クエリ本体の前にデッキ共通の後で流す）。SQL は Pro 機能のため非Proでは非表示。
              プレビューでは非表示＝学習画面（CodeRunnerView）は土台を使うだけで表示しないため（下の4セクションも同じ） */}
          {block.language === 'sql' && isPro && !isPreview && (
            <View style={[styles.initSqlSection, { borderTopColor: theme.colors.border }]} onLayout={(e) => onSubLayoutEvent('sqlInit', e)}>
              {subRing('sqlInit')}
              <Pressable style={styles.initSqlHeader} onPress={toggleInitSql} hitSlop={6}>
                <Ionicons name={showInitSql ? 'chevron-down' : 'chevron-forward'} size={theme.fontSize.sm} color="#C9C9C9" />
                <Text style={{ color: '#C9C9C9', fontSize: theme.fontSize.sm, fontWeight: '600' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                  {t('editor.sqlInitLabel')}
                </Text>
                {/* 説明は ⓘ で開閉（既定は閉じる）。かつては入力欄のフォーカス中だけ出していたが、
                    それだと読むために入力欄をタップするしかなく（キーボードが出る）、読みたいときに
                    読めない・読みたくないときに出る、という操作の意図とずれた出方になっていた。 */}
                <Pressable onPress={() => setShowSqlInitInfo((v) => !v)} hitSlop={8}>
                  <Ionicons
                    name={showSqlInitInfo ? 'information-circle' : 'information-circle-outline'}
                    size={Math.max(theme.fontSize.sm, 18)}
                    color="#9CA3AF"
                  />
                </Pressable>
                {!!block.sqlInit?.trim() && <View style={[styles.initSqlDot, { backgroundColor: theme.colors.primary }]} />}
                {/* デッキ初期化の行の目のボタンと同じ位置（右端）・同じ画面。データベースはデッキ初期化 → ブロック初期化を流した結果 */}
                {blockInitViewable && (
                  <>
                    <View style={{ flex: 1 }} />
                    <Pressable onPress={() => openStageView('block')} hitSlop={8}>
                      <Ionicons name="eye-outline" size={Math.round(theme.fontSize.md)} color="#C9C9C9" />
                    </Pressable>
                  </>
                )}
              </Pressable>
              {showSqlInitInfo && (
                <View style={styles.blockInfoBox}>
                  <Text style={{ color: '#9CA3AF', fontSize: theme.fontSize.xs, lineHeight: 16 }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                    {t('editor.sqlInitHint')}
                  </Text>
                </View>
              )}
              {showInitSql && (
                <View style={styles.codeArea}>
                {initSqlFocused ? (
                  <>
                  <View onLayout={initInputLayout}>
                    {onCaretMove && initInputBox.w > 0 ? (
                      <CaretProbe
                        text={block.sqlInit ?? ''}
                        caretEnd={initCaretEnd}
                        style={[styles.initSqlInput, { fontSize: theme.fontSize.sm, width: initInputBox.w }]}
                        paddingTop={INIT_INPUT_PADDING_V}
                        onCaret={initCaret('sqlInit')}
                      />
                    ) : null}
                    <TextInput
                      ref={initSqlInputRef}
                      selection={sqlPair.selection}
                      onSelectionChange={(e) => { sqlPair.handleSelectionChange(e); setInitCaretEnd(e.nativeEvent.selection.end); }}
                      style={[styles.initSqlInput, { fontSize: theme.fontSize.sm, color: '#D4D4D4', backgroundColor: 'rgba(0,0,0,0.25)', borderColor: '#3A3A3A' }]}
                      value={block.sqlInit ?? ''}
                      onChangeText={(v) => onChange({ sqlInit: normalizeCodeText(v) })}
                      onFocus={() => { setInitSqlFocused(true); onFocusInput?.('sqlInit'); }}
                      onBlur={() => { setInitSqlFocused(false); onEditBlur?.(); }}
                      multiline
                      scrollEnabled={false}
                      placeholder={t('editor.sqlInitPlaceholder')}
                      placeholderTextColor="#6B7280"
                      textAlignVertical="top"
                      autoCapitalize="none"
                      autoCorrect={false}
                      spellCheck={false}
                      maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
                    />
                  </View>
                  <SymbolPalette visible onInsertPair={sqlPair.insertPair} theme={theme} />
                  </>
                ) : (
                  // フォーカス外：本文と同じく折り返し・横スクロールなしのハイライト表示（タップで編集）。空欄はタップ可能なプレースホルダ。
                  <View {...initSqlTapToEdit} style={[styles.initSqlDisplay, { backgroundColor: 'rgba(0,0,0,0.25)', borderColor: '#3A3A3A' }]}>
                      {block.sqlInit?.trim() ? (
                        <SyntaxHighlightedCode code={block.sqlInit} language="sql" />
                      ) : (
                        <Text style={{ color: '#6B7280', fontSize: theme.fontSize.sm }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                          {t('editor.sqlInitPlaceholder')}
                        </Text>
                      )}
                  </View>
                )}
                {/* 本文のコピーは本文の右上（本文のコードブロックと同じ位置）。⚠️ タップで編集に入る View の外に置く＝中だとコピーと同時に編集が始まる */}
                {!!block.sqlInit?.trim() && (
                  <Pressable onPress={handleSqlInitCopy} hitSlop={8} style={[styles.codeCopyBtn, sqlInitCopied && { backgroundColor: COPY_DONE_BG }]}>
                    <Ionicons name={sqlInitCopied ? 'checkmark-sharp' : 'copy-outline'} size={theme.fontSize.sm} color={sqlInitCopied ? COPY_DONE_COLOR : '#9CA3AF'} />
                  </Pressable>
                )}
                </View>
              )}
            </View>
          )}

          {/* SQL ブロック：どのデッキ初期化SQLを流すか（045）。HTML と同じ部品・同じ規則。
              SQL は言語自体が Pro 限定なので、表示条件も Pro のみで揃えてある */}
          {block.language === 'sql' && isPro && !isPreview && sqlStages.length > 0 && (
            <View onLayout={(e) => onSubLayoutEvent('sqlStage', e)}>
              <DeckStagePicker
                kind="sql"
                onView={activeSqlStageId !== null ? () => openStageView() : undefined}
                stages={sqlStages}
                activeStageId={activeSqlStageId}
                onPickNone={() => onChange({ noDeckSqlInit: true })}
                onPickStage={(id) => onChange({ noDeckSqlInit: false, deckSqlStageId: id })}
                onPickDefault={() => onChange({ noDeckSqlInit: false, deckSqlStageId: undefined })}
              />
              {subRing('sqlStage')}
            </View>
          )}

          {/* web 系ブロック固有の HTML/CSS 土台（web プレビューの土台。デッキ共通の後・本文の前に積む）。Pro 機能のため非Proでは非表示 */}
          {isWebLang && isPro && !isPreview && (
            <View style={[styles.initSqlSection, { borderTopColor: theme.colors.border }]} onLayout={(e) => onSubLayoutEvent('htmlInit', e)}>
              {subRing('htmlInit')}
              <Pressable style={styles.initSqlHeader} onPress={toggleInitHtml} hitSlop={6}>
                <Ionicons name={showInitHtml ? 'chevron-down' : 'chevron-forward'} size={theme.fontSize.sm} color="#C9C9C9" />
                <Text style={{ color: '#C9C9C9', fontSize: theme.fontSize.sm, fontWeight: '600' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                  {t('editor.htmlInitLabel')}
                </Text>
                {/* 説明は ⓘ で開閉（既定は閉じる）。理由は初期化SQL 側のコメント参照。 */}
                <Pressable onPress={() => setShowHtmlInitInfo((v) => !v)} hitSlop={8}>
                  <Ionicons
                    name={showHtmlInitInfo ? 'information-circle' : 'information-circle-outline'}
                    size={Math.max(theme.fontSize.sm, 18)}
                    color="#9CA3AF"
                  />
                </Pressable>
                {!!block.htmlInit?.trim() && <View style={[styles.initSqlDot, { backgroundColor: theme.colors.primary }]} />}
              </Pressable>
              {showHtmlInitInfo && (
                <View style={styles.blockInfoBox}>
                  <Text style={{ color: '#9CA3AF', fontSize: theme.fontSize.xs, lineHeight: 16 }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                    {t('editor.htmlInitHint')}
                  </Text>
                </View>
              )}
              {showInitHtml && (
                <View style={styles.codeArea}>
                {initHtmlFocused ? (
                  <>
                  <View onLayout={initInputLayout}>
                    {onCaretMove && initInputBox.w > 0 ? (
                      <CaretProbe
                        text={block.htmlInit ?? ''}
                        caretEnd={initCaretEnd}
                        style={[styles.initSqlInput, { fontSize: theme.fontSize.sm, width: initInputBox.w }]}
                        paddingTop={INIT_INPUT_PADDING_V}
                        onCaret={initCaret('htmlInit')}
                      />
                    ) : null}
                    <TextInput
                      ref={initHtmlInputRef}
                      selection={htmlPair.selection}
                      onSelectionChange={(e) => { htmlPair.handleSelectionChange(e); setInitCaretEnd(e.nativeEvent.selection.end); }}
                      style={[styles.initSqlInput, { fontSize: theme.fontSize.sm, color: '#D4D4D4', backgroundColor: 'rgba(0,0,0,0.25)', borderColor: '#3A3A3A' }]}
                      value={block.htmlInit ?? ''}
                      onChangeText={(v) => onChange({ htmlInit: normalizeCodeText(v) })}
                      onFocus={() => { setInitHtmlFocused(true); onFocusInput?.('htmlInit'); }}
                      onBlur={() => { setInitHtmlFocused(false); onEditBlur?.(); }}
                      multiline
                      scrollEnabled={false}
                      placeholder={t('editor.htmlInitPlaceholder')}
                      placeholderTextColor="#6B7280"
                      textAlignVertical="top"
                      autoCapitalize="none"
                      autoCorrect={false}
                      spellCheck={false}
                      maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
                    />
                  </View>
                  <SymbolPalette visible onInsertPair={htmlPair.insertPair} theme={theme} />
                  </>
                ) : (
                  // フォーカス外：本文と同じく折り返し・横スクロールなしのハイライト表示（タップで編集）。空欄はタップ可能なプレースホルダ。
                  <View {...initHtmlTapToEdit} style={[styles.initSqlDisplay, { backgroundColor: 'rgba(0,0,0,0.25)', borderColor: '#3A3A3A' }]}>
                      {block.htmlInit?.trim() ? (
                        <SyntaxHighlightedCode code={block.htmlInit} language="html" />
                      ) : (
                        <Text style={{ color: '#6B7280', fontSize: theme.fontSize.sm }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                          {t('editor.htmlInitPlaceholder')}
                        </Text>
                      )}
                  </View>
                )}
                {/* 本文のコピーは本文の右上（本文のコードブロックと同じ位置）。⚠️ タップで編集に入る View の外に置く＝中だとコピーと同時に編集が始まる */}
                {!!block.htmlInit?.trim() && (
                  <Pressable onPress={handleHtmlInitCopy} hitSlop={8} style={[styles.codeCopyBtn, htmlInitCopied && { backgroundColor: COPY_DONE_BG }]}>
                    <Ionicons name={htmlInitCopied ? 'checkmark-sharp' : 'copy-outline'} size={theme.fontSize.sm} color={htmlInitCopied ? COPY_DONE_COLOR : '#9CA3AF'} />
                  </Pressable>
                )}
                </View>
              )}
            </View>
          )}

          {/* web 系ブロック：どのデッキ HTML/CSS 土台を積むか（ブロック土台の下＝本文から近い順＝強い順。SQL と同じ並び）。デッキに土台が無ければ選ぶ対象が
              無いので出さない。Pro 機能のため非Proでは非表示（土台自体も積まれない） */}
          {isWebLang && isPro && !isPreview && deckStages.length > 0 && (
            <View onLayout={(e) => onSubLayoutEvent('htmlStage', e)}>
              <DeckStagePicker
                kind="html"
                onView={activeStageId !== null ? () => openStageView() : undefined}
                stages={deckStages}
                activeStageId={activeStageId}
                onPickNone={() => onChange({ noDeckHtmlInit: true })}
                onPickStage={(id) => onChange({ noDeckHtmlInit: false, deckStageId: id })}
                onPickDefault={() => onChange({ noDeckHtmlInit: false, deckStageId: undefined })}
              />
              {subRing('htmlStage')}
            </View>
          )}


          {/* 059：Python ブロック＝`requests.get()` で取得できる「デッキのページ」（URL 名の土台）の一覧。
              ブロックごとの選択は無い（URL の土台は全部取得できる）ので、見る・URL をコピーするだけ。
              土台の追加・編集はデッキ編集の「HTML/CSS 土台」＝カード編集からデッキの土台は変えられない（保存の単位が違う）。
              **プレビューモードでも出す**（Phase 3）＝学習画面にも出る（学習者がセレクタを書く前に HTML を確かめる）ので、
              「プレビュー＝学習画面と同じ表示」の規約どおり。J/K の止まり先は編集モードだけ（codeBlockSubStops）。
              ページが無いデッキでは出さない（Python の普通のカードに無関係な行を増やさない）。
              編集モードでは常に出す（学習画面で隠すブロックでも URL を確かめられるように）。プレビューは学習画面と同じ（deckPagesShown）。 */}
          {block.language === 'python' && isPro && pyPageList.length > 0 && (!isPreview || deckPagesShown(block)) && (
            <View
              onLayout={(e) => {
                onSubLayoutEvent('pyPages', e);
                pyPagesYRef.current = e.nativeEvent.layout.y;
                Object.keys(pyPageRowsRef.current).forEach((k) => reportPyPageRow(Number(k)));
              }}
            >
              <PyPagesList
                pages={pyPageList}
                expanded={pyPagesExpanded}
                onToggleExpanded={() => onPyPagesExpandedChange?.(!pyPagesExpanded)}
                deckImages={deckHtmlImages}
                onViewerOpenChange={setPreviewOpen}
                focusedIndex={pyPageIndexOf(focusedSub)}
                onRowLayout={(i, y, h) => { pyPageRowsRef.current[i] = { y, h }; reportPyPageRow(i); }}
                openTrigger={pyPageOpenTrigger}
                editDeckId={isPreview ? undefined : deckId}
              />
              {subRing('pyPages')}
            </View>
          )}
          {/* 学習画面と同じ「データベース」の行（プレビュー＝学習画面と同じ表示） */}
          {block.language === 'sql' && isPreview && stageViewable && (
            <View onLayout={(e) => onSubLayoutEvent('sqlView', e)}>
              <SqlDatabaseRow onPress={() => openStageView()} />
              {subRing('sqlView')}
            </View>
          )}
          {/* 「デッキのページ」を学習画面に出すか。表示だけの設定で、requests.get() の取得は変わらない */}
          {block.language === 'python' && isPro && pyPageList.length > 0 && !isPreview && (
            <View style={[styles.initSqlSection, { borderTopColor: theme.colors.border }]} onLayout={(e) => onSubLayoutEvent('pyPagesShow', e)}>
              {subRing('pyPagesShow')}
              <View style={styles.initSqlHeader}>
                <View style={{ width: theme.fontSize.sm }} />
                <Text style={{ color: '#C9C9C9', fontSize: theme.fontSize.sm, fontWeight: '600', flexShrink: 1 }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                  {t('editor.pyPagesShowLabel')}
                </Text>
                <Pressable onPress={() => setShowPyPagesShowInfo((v) => !v)} hitSlop={8}>
                  <Ionicons
                    name={showPyPagesShowInfo ? 'information-circle' : 'information-circle-outline'}
                    size={Math.max(theme.fontSize.sm, 18)}
                    color="#9CA3AF"
                  />
                </Pressable>
                <View style={{ flex: 1 }} />
                <AppSwitch
                  value={deckPagesShown(block)}
                  onValueChange={(v) => onChange(deckPagesShownPatch(block, v))}
                  thumbColor="#FFF"
                  style={styles.execSwitch}
                />
              </View>
              {showPyPagesShowInfo && (
                <View style={styles.blockInfoBox}>
                  <Text style={{ color: '#9CA3AF', fontSize: theme.fontSize.xs, lineHeight: 16 }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                    {t('editor.pyPagesShowHint')}
                  </Text>
                </View>
              )}
            </View>
          )}
          {/* html ブロック：実行前プレビューに本文も描画するか（土台に書き足して完成させる出題向け）。
              既定 OFF＝「表示結果を予想させる」出題の答えを先に見せない。Pro 機能のため非Proでは非表示 */}
          {block.language === 'html' && isPro && !isPreview && (
            <View style={[styles.initSqlSection, { borderTopColor: theme.colors.border }]} onLayout={(e) => onSubLayoutEvent('previewInit', e)}>
              {subRing('previewInit')}
              <View style={styles.initSqlHeader}>
                {/* 状態はスイッチが示すのでアイコンは置かない。幅だけ残して折りたたみの行とラベルの書き出しをそろえる */}
                <View style={{ width: theme.fontSize.sm }} />
                <Text style={{ color: '#C9C9C9', fontSize: theme.fontSize.sm, fontWeight: '600', flexShrink: 1 }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                  {t('editor.previewInitLabel')}
                </Text>
                {/* 説明は ⓘ で開閉（既定は閉じる）。理由は DeckStagePicker のコメント参照。 */}
                <Pressable onPress={() => setShowPreviewInitInfo((v) => !v)} hitSlop={8}>
                  <Ionicons
                    name={showPreviewInitInfo ? 'information-circle' : 'information-circle-outline'}
                    size={Math.max(theme.fontSize.sm, 18)}
                    color="#9CA3AF"
                  />
                </Pressable>
                <View style={{ flex: 1 }} />
                <AppSwitch
                  value={!!block.previewInit}
                  onValueChange={(v) => onChange({ previewInit: v })}
                  thumbColor="#FFF"
                  style={styles.execSwitch}
                />
              </View>
              {showPreviewInitInfo && (
                <View style={styles.blockInfoBox}>
                  <Text style={{ color: '#9CA3AF', fontSize: theme.fontSize.xs, lineHeight: 16 }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                    {t('editor.previewInitHint')}
                  </Text>
                </View>
              )}
            </View>
          )}

          {/* 058：実行結果の先頭の位置を測る目印（高さ 0＝レイアウトを変えない） */}
          <View onLayout={(e) => onOutputLayout?.(e.nativeEvent.layout.y)} />
          <View onLayout={(e) => onSubLayoutEvent('output', e)}>
          <ExecutionOutput
            result={result}
            liveLogs={liveLogs}
            htmlSource={htmlSource}
            baseUrl={baseUrl}
            previewMode={previewMode}
            previewSource={previewSource}
            runNonce={runNonce}
            staticPreview={canStaticPreview}
            staticBody={staticBody}
            onClear={clear}
            onMessage={handleMessage}
            onExpand={canExpand ? () => { setExpandVisible(true); setPreviewOpen(true); } : undefined}
            deckImages={deckHtmlImages}
            proStageHint={stageDroppedByPro}
            pyPagesProHint={pyPagesDroppedByPro}
            keyTrigger={outputKeyTrigger}
            collapsible={!isPreview}
            onPreviewFrameChange={onPreviewFrameChange}
            previewFocused={focusedSub === 'output'}
          />
          </View>
        </>
      )}

      {isPro && (block.language === 'sql' || isWebLang) && (
        <PageViewerModal
          page={stageViewPage}
          kind={block.language === 'sql' ? 'sql' : 'html'}
          sqlBlockInit={isPreview || stageViewOpen === 'block' ? undefined : (block.sqlInit ?? '')}
          sqlDeckInit={stageViewOpen === 'block' ? resolveDeckStageSql(deckSqlStages, block) : undefined}
          onClose={closeStageView}
          deckImages={deckHtmlImages}
          editDeckId={isPreview ? undefined : deckId}
        />
      )}
      <InteractivePreviewModal
        visible={expandVisible}
        onClose={() => { setExpandVisible(false); setPreviewOpen(false); }}
        language={block.language}
        body={block.content}
        previewBody={staticBody ?? ''}
        initialRan={execActive}
        stages={stages}
        deckImages={deckHtmlImages}
      />

      {/* 言語選択モーダル（開いたら入力中の欄のカーソルを外す＝残すと J/K が入力欄に入る。閉じたら戻す） */}
      <Modal visible={langModalShown} transparent animationType="none" onDismiss={restoreAfterAlert}>
        <Animated.View style={{ flex: 1, opacity: langFade }}>
        <Pressable style={[styles.overlay, bandAvoid]} onPress={() => setLangModalVisible(false)}>
          <View style={[styles.langModal, { backgroundColor: theme.colors.surface, width: Math.max(220, width * 0.5) }]}>
            <Text style={[styles.langModalTitle, { color: theme.colors.text, fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>{t('editor.selectLanguage')}</Text>
            <ScrollView ref={langKeysScrollRef} {...langKeysScrollProps}>
              {LANGUAGES.map((lang, i) => (
                <TouchableOpacity
                  key={lang}
                  onLayout={(e) => {
                    langKeysOnRowLayout(i, e);
                    if (block.language === lang) selectedLangYRef.current = e.nativeEvent.layout.y;
                  }}
                  style={[styles.langOption, block.language === lang && { backgroundColor: theme.colors.primaryLight }]}
                  onPress={() => {
                    selectLanguage(lang);
                    setLangModalVisible(false);
                  }}
                >
                  <Text
                    style={[
                      styles.langOptionText,
                      { color: theme.colors.textSecondary, fontSize: theme.fontSize.md },
                      block.language === lang && { color: theme.colors.primary, fontWeight: '600' },
                    ]}
                    maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                  >
                    {LANG_LABELS[lang]}
                  </Text>
                  {block.language === lang && (
                    <Ionicons name="checkmark" size={theme.fontSize.lg} color={theme.colors.primary} />
                  )}
                  <PickerFocusRing focused={langKeysFocusedIndex === i} />
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        </Pressable>
        </Animated.View>
      </Modal>
      <Animated.View
        style={[StyleSheet.absoluteFill, { opacity: flashAnim, backgroundColor: theme.colors.primaryLight, borderRadius: 10 }]}
        pointerEvents="none"
      />
      <InfoModal
        visible={proModalVisible}
        title={t('code.proTitle')}
        message={t('code.proMessage')}
        onClose={() => setProModalVisible(false)}
      />
    </View>
  );
}

/** 本文の入力欄の上下の余白（カーソル追従の計算でも使う） */
const CODE_INPUT_PADDING_V = 12;
/** 土台・初期化SQLの欄の上下の余白（同上） */
const INIT_INPUT_PADDING_V = 8;
/** 058：コードの編集中、本文の欄の下に出る記号パレットのぶん（カーソルの行と一緒に見せる） */
export const CODE_PALETTE_ALLOWANCE = 56;
/** 土台・初期化SQLの最後の行を入力中に、欄の下に続けて見せるぶん（記号パレット＋次の項目の見出しの頭） */
const INIT_BELOW_ALLOWANCE = 96;

const styles = StyleSheet.create({
  container: {
    borderRadius: 10,
    borderWidth: 1,
    overflow: 'hidden',
  },
langBtn: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  langText: { color: '#9CDCFE', fontWeight: '600' },
  langChevron: { color: '#9CDCFE' },
  headerRight: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8 },
  execLabel: { color: '#9E9E9E' },
  // 044: デッキ土台の選択チップ（土台が2つ以上のときだけ出る）
  stageChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 6 },
  stageChip: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4, maxWidth: 160 },
  execSwitch: { transform: [{ scaleX: 0.85 }, { scaleY: 0.85 }], alignSelf: 'center' },
  runBtn: {
    backgroundColor: '#1976D2',
    borderRadius: 6,
    paddingHorizontal: 14,
    paddingVertical: 7,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  runBtnText: { color: '#FFF', fontWeight: '600' },
  codeArea: {
    position: 'relative',
  },
  codeCopyBtn: {
    position: 'absolute',
    top: 8,
    right: 8,
    padding: 4,
    backgroundColor: 'rgba(0,0,0,0.4)',
    borderRadius: 4,
  },
  codeInput: {
    paddingHorizontal: 14,
    paddingVertical: CODE_INPUT_PADDING_V,
    color: '#D4D4D4',
    fontFamily: 'monospace',
    minHeight: 100,
    minWidth: '100%',
    lineHeight: 22,
  },
  initSqlSection: {
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  initSqlHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 6,
  },
  // 説明ボックス（DeckStagePicker の infoBox と同寸法・同色。暗い面に合わせた半透明）
  blockInfoBox: { backgroundColor: 'rgba(0,0,0,0.25)', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8 },
  initSqlDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    marginLeft: 2,
  },
  initSqlInput: {
    fontFamily: 'monospace',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: INIT_INPUT_PADDING_V,
    minHeight: 70,
    lineHeight: 20,
  },
  // 土台のフォーカス外ハイライト表示（入力欄と同じ枠。タップで編集に入る。内容は上詰め）
  initSqlDisplay: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    minHeight: 70,
  },
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  langModal: {
    borderRadius: 12,
    padding: 16,
    width: 220,
    gap: 4,
    maxHeight: 400,
  },
  langModalTitle: {
    fontWeight: '700',
    marginBottom: 8,
    textAlign: 'center',
  },
  langOption: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 10, paddingHorizontal: 12, borderRadius: 8 },
  langOptionText: {},
  // 058：J/K で止まっている土台・初期化の項目の青枠（セクションの内側に重ねる＝レイアウトを変えない）
  subRing: { position: 'absolute', top: 2, bottom: 2, left: 2, right: 2, borderWidth: 2, borderRadius: 8 },
  collapsedPreview: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    lineHeight: 20,
    color: '#9E9E9E',
    fontFamily: 'monospace',
  },
  codeEmptyPrompt: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 56,
    lineHeight: 22,
    fontStyle: 'italic',
  },
});
