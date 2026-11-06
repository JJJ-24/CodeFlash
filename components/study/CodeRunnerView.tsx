import { Ionicons } from "@expo/vector-icons";
import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useLayoutEffect } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  type TextInputInstance,
  type ViewInstance,
} from "react-native";

import { useTranslation } from "react-i18next";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { runOnJS } from "react-native-reanimated";

import { ExecutionOutput, type OutputKeyTrigger } from "@/components/code/ExecutionOutput";
import { InteractivePreviewModal } from "@/components/code/InteractivePreviewModal";
import { RUN_STOP_BG, RunButtonIcon } from "@/components/code/RunButtonIcon";
import { normalizeCodeText } from '@/lib/editor/codeInput';
import { SymbolPalette } from "@/components/code/SymbolPalette";
import { SyntaxHighlightedCode } from "@/components/study/SyntaxHighlightedCode";
import { InfoModal } from "@/components/InfoModal";
import { useCodeExecution } from "@/hooks/useCodeExecution";
import { useInsertPair } from "@/hooks/useInsertPair";
import { LANG_LABELS, PRO_LANGUAGES } from "@/lib/code-execution/constants";
import { useProStore } from "@/store/pro";
import { mentionsRequests } from "@/lib/code-execution/pyRequestsShim";
import { deckPagesShown, sqlViewInits } from "@/lib/codeBlockStops";
import { pagesFromDeckStages, resolveDeckStageHtml, resolveDeckStageSql } from "@/lib/deckStages";
import { useFlipSuppress, type PyPagesNav } from "@/lib/FlipSuppressContext";
import { isBlurKeepingEdit, markEditHeld } from "@/lib/alertFocus";
import { useInteractivePreview } from "@/lib/InteractivePreviewContext";
import { PageViewerModal } from "@/components/code/PageViewerModal";
import { PyPagesList } from "@/components/code/PyPagesList";
import { SqlDatabaseRow } from "@/components/code/SqlDatabaseRow";
import { useLatestRef } from "@/hooks/useLatestRef";
import { useTheme, MAX_FONT_MULTIPLIER, CODE_STATE_HEADERS, COPY_DONE_COLOR, COPY_DONE_BG } from "@/lib/theme";
import type { CodeBlock, DeckImage, DeckStage } from "@/types";

interface Props {
  block: CodeBlock;
  editable?: boolean;
  editedContent?: string;
  onContentChange?: (text: string) => void;
  onEditFocus?: () => void;
  onEditBlur?: () => void;
  onEditRequest?: () => void;
  onSelectRequest?: () => void;
  onRunRequest?: () => void;
  exitEditTrigger?: number;
  runTrigger?: number;
  editTrigger?: number;
  /** 編集を最後のカーソル位置のまま再開する（ショートカット一覧・アラートをキャンセルで閉じたとき。BlocksView が渡す）。
   *  editTrigger は実行結果も消すので別にしてある（カード編集の CodeBlockItem の restoreTrigger と同じ） */
  restoreTrigger?: number;
  /** 058：実行結果の先頭の位置（ブロックの上端から見た y）。実行後のスクロールでエラーを先に見せるため */
  onOutputLayout?: (y: number) => void;
  /** 058：⌘R＝編集中でもカーソルを残したまま実行（結果は編集中でも出す） */
  runKeepEditTrigger?: number;
  /** 058：プレビュー枠のキー操作（V・⇧F・⇧R）。`undefined`＝選ばれていない */
  outputTrigger?: OutputKeyTrigger | null;
  isSelected?: boolean;
  onRunStart?: () => void;
  /** 同じ BlocksView 内の別ブロックが編集中かどうか */
  anotherBlockEditing?: boolean;
  /** 実行ボタン経由での編集終了時にキーボードフォーカスを強制復元するコールバック */
  onForceKeyboardFocus?: () => void;
  /** デッキ共通の SQL 初期化（SQL ブロック実行時に本体の前に流す。ブロック固有 sqlInit の前に積まれる） */
  deckSqlStages?: DeckStage[];
  /** 044: デッキの HTML/CSS 土台の一覧。ブロックは deckStageId で1つを選ぶ（未指定＝先頭） */
  deckHtmlStages?: DeckStage[];
  /** デッキの HTML 画像ライブラリ（043）。本文/土台の `img://name` を data URI へ解決する */
  deckHtmlImages?: DeckImage[];
}

export function CodeRunnerView({
  block,
  editable,
  editedContent,
  onContentChange,
  onEditFocus,
  onEditBlur,
  onEditRequest,
  onSelectRequest,
  onRunRequest,
  exitEditTrigger,
  runTrigger,
  editTrigger,
  restoreTrigger,
  runKeepEditTrigger,
  onOutputLayout,
  outputTrigger,
  isSelected,
  onRunStart,
  anotherBlockEditing,
  onForceKeyboardFocus,
  deckSqlStages,
  deckHtmlStages,
  deckHtmlImages,
}: Props) {
  const { t } = useTranslation();
  const theme = useTheme();
  const { suppress, pyNavRef, revealRect } = useFlipSuppress();
  const { setOpen: setPreviewOpen } = useInteractivePreview();
  const {
    result,
    liveLogs,
    htmlSource,
    baseUrl,
    previewMode,
    runNonce,
    isRunning,
    run,
    clear,
    handleMessage,
    reset,
    stop,
  } = useCodeExecution(onRunStart);
  const isPro = useProStore(s => s.isPro);
  // Web 系4言語（html / js・ts / css）で body 先頭に加算する HTML/CSS 土台（デッキ土台 → ブロック固有）。
  // 044: デッキ側はブロックの deckStageId で選ばれた1つ（未指定＝先頭・削除済み参照は積まない）。
  // html も 2026-08-08 からブロック土台を持つ（カード単位の「出題の前提」を置けるようにするため。
  // 土台＝実行前から見える前提／本文＝実行して初めて出る答え、という軸は 4 言語で共通）。
  // `noDeckHtmlInit` のブロックはデッキ共通の土台を積まない（土台が無関係なブロックで
  // 無関係なプレビューを出さないため。js/ts は土台が空になるのでコンソール実行に戻る）。
  // 土台は Pro 機能なので**非 Pro では積まない**（体験終了後や配布デッキで、土台つきの
  // js/ts を実行すると可視プレビューが出てしまい html/css の実行ゲートが素通しになる）。
  // 積まなければ js/ts は hasStage=false でコンソール実行に落ち、実行前プレビュー・
  // ソースタブ・⛶ も previewSource が空になるので自動的に消える。
  const htmlInits = useMemo(
    () => {
      // block 丸ごとではなく必要な2フィールドだけ渡す（useMemo の依存を最小に保つため）
      const deckStage = isPro
        ? resolveDeckStageHtml(deckHtmlStages, { deckStageId: block.deckStageId, noDeckHtmlInit: block.noDeckHtmlInit })
        : '';
      const blockStage = isPro ? (block.htmlInit ?? '') : '';
      return (block.language === 'html' || block.language === 'javascript' || block.language === 'typescript' || block.language === 'css')
        ? [deckStage, blockStage]
        : undefined;
    },
    [block.language, block.htmlInit, block.noDeckHtmlInit, block.deckStageId, deckHtmlStages, isPro],
  );
  // 059：Python の `requests.get()` に答えるページ（デッキの URL 名の土台）。土台は Pro 機能なので非 Pro では渡さない
  // （html/js の土台と同じ。実行は止めない＝Python 実行は無料機能）。
  const pyPages = useMemo(
    () => (block.language === 'python' && isPro ? pagesFromDeckStages(deckHtmlStages) : undefined),
    [block.language, deckHtmlStages, isPro],
  );
  // 一覧に出すページ（隠しているブロックでも `pyPages` は実行に渡す＝`requests.get()` は動く）
  const listedPyPages = pyPages && deckPagesShown(block) ? pyPages : undefined;
  // SQL：学習者もクエリを書く前に表の中身を確かめられる（読むだけ）。流れる初期化SQLがあるブロックだけ。SQL は言語自体が Pro 限定
  const sqlViewText = isPro ? sqlViewInits(block, deckSqlStages).join("\n\n") : "";
  // 「ソース」タブに出す土台テキスト（案a）。非空の土台だけを結合する。
  const previewSource = (htmlInits ?? []).filter((s) => s && s.trim() !== '').join('\n');
  const [isEditing, setIsEditing] = useState(false);
  // 058：⌘R で編集中に実行した＝編集中でも実行結果を出す（通常は編集中は結果を隠し、▶ で編集を抜けてから出す）。
  // 編集を始め直す・終えると戻す。
  const [showOutputWhileEditing, setShowOutputWhileEditing] = useState(false);
  // 編集を終えたら戻す（062 Phase 4：effect で直すと lint の set-state-in-effect＋描画の後に1コマ古い値が見える。前の値と比べてレンダー中に直す）
  const [prevIsEditing, setPrevIsEditing] = useState(isEditing);
  if (isEditing !== prevIsEditing) {
    setPrevIsEditing(isEditing);
    if (!isEditing) setShowOutputWhileEditing(false);
  }
  // 058：⌘R の実行中〜完了直後に入力欄のフォーカスが外れたら（実行の WebView がファーストレスポンダを取ることがある）、
  // 編集を終えずに入力欄へ戻す。実行が終わって少し待ったら解除する。
  const keepEditGuardRef = useRef(false);
  const keepEditGuardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [codeCopied, setCodeCopied] = useState(false);
  const [proModalVisible, setProModalVisible] = useState(false);
  const [expandVisible, setExpandVisible] = useState(false);
  // 059：「デッキのページ」一覧の開閉（既定は閉じる）
  const [showPyPages, setShowPyPages] = useState(false);
  // 学習画面の J/K の止まり先：「デッキのページ」の見出し／i 番目の URL（カード編集の止まり先と同じ。ブロックを離れたら捨てる）
  const [pyStop, setPyStop] = useState<"header" | number | null>(null);
  const [pyOpenTrigger, setPyOpenTrigger] = useState<{ index: number; n: number } | undefined>(undefined);
  const pyPagesRef = useRef<ViewInstance>(null);
  const [sqlViewOpen, setSqlViewOpen] = useState(false);
  const openSqlView = () => { setSqlViewOpen(true); setPreviewOpen(true); };
  if (!isSelected && pyStop !== null) setPyStop(null);
  const pyNavImplRef = useLatestRef<PyPagesNav>({
    move: (dir) => {
      const pages = listedPyPages ?? [];
      // SQL の「データベース」の行は見出しと同じ1か所だけ止まる
      const stops: ("header" | number)[] = sqlViewText ? ["header"] : pages.length > 0 ? ["header", ...(showPyPages ? pages.map((_, i) => i) : [])] : [];
      const here = pyStop === null ? -1 : stops.indexOf(pyStop);
      const nextIndex = here + dir;
      if (dir > 0 ? nextIndex >= stops.length : here === -1) return false;
      setPyStop(nextIndex < 0 ? null : stops[nextIndex]);
      return true;
    },
    enter: () => {
      if (pyStop === null) return false;
      if (sqlViewText) openSqlView();
      else if (pyStop === "header") setShowPyPages((v) => !v);
      else setPyOpenTrigger((p) => ({ index: pyStop, n: (p?.n ?? 0) + 1 }));
      return true;
    },
    view: () => {
      if (sqlViewText && pyStop !== null) { openSqlView(); return true; }
      if (typeof pyStop !== "number") return false;
      setPyOpenTrigger((p) => ({ index: pyStop, n: (p?.n ?? 0) + 1 }));
      return true;
    },
  });
  const hasPyPages = (listedPyPages?.length ?? 0) > 0 || !!sqlViewText;
  useEffect(() => {
    if (!isSelected || !hasPyPages) return;
    const nav: PyPagesNav = {
      move: (dir) => pyNavImplRef.current.move(dir),
      enter: () => pyNavImplRef.current.enter(),
      view: () => pyNavImplRef.current.view(),
    };
    pyNavRef.current = nav;
    return () => { if (pyNavRef.current === nav) pyNavRef.current = null; };
  }, [isSelected, hasPyPages, pyNavRef, pyNavImplRef]);
  useEffect(() => {
    if (pyStop === null) return;
    pyPagesRef.current?.measureInWindow((_x, y, _w, h) => revealRect(y, h));
  }, [pyStop, showPyPages, revealRect]);
  // 非 Pro のため土台を落として実行した js/ts か（＝Pro なら土台を積んだはずのブロック）。
  // 実行はブロックしない：JS 実行は無料機能で、デッキ共通土台は既定 ON かつ切る手段（noDeckHtmlInit）が
  // Pro 限定のため、止めると「土台のあるデッキでは console.log すら実行できない」逃げ場のない状態になる。
  // 代わりに結果パネルへ理由を1行出す（DOM を触るコードはそこで null 参照エラーになる）。
  const stageDroppedByPro =
    !isPro &&
    (block.language === 'javascript' || block.language === 'typescript') &&
    (resolveDeckStageHtml(deckHtmlStages, block).trim() !== '' || !!block.htmlInit?.trim());
  // 041: 全画面インタラクティブプレビューを開ける条件。html は常に、js/ts は土台がある時のみ（＝Web プレビュー対象）。Pro 限定。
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
  // 実行後にライブ実行する本文＝run() に渡すのと同じもの（学習者の編集を含む）
  const runBody = editable && editedContent !== undefined ? editedContent : block.content;
  // 059：非 Pro のためデッキのページを渡さずに実行した Python（`requests` を使うカードだけ。理由を結果パネルに1行出す）
  const pyPagesDroppedByPro =
    !isPro && block.language === 'python' && pagesFromDeckStages(deckHtmlStages).length > 0 && mentionsRequests(runBody);

  const stages = useMemo(() => (htmlInits ?? []).filter((s) => s && s.trim() !== ''), [htmlInits]);
  const codeInputRef = useRef<TextInputInstance>(null);
  // onBlur での二重実行防止フラグ（完了ボタン・▶実行ボタン押下時はtrueにセット）
  const intentionalExitRef = useRef(false);
  // パレットタップ中フラグ（onTouchStart でセット、onFocus でリセット）
  const paletteActiveRef = useRef(false);
  // isEditing の ref 版（RNGH worklet の stale closure 問題を回避するため、
  // setIsEditing と同時に同期更新する）
  const isEditingRef = useRef(false);
  // 別ブロックが編集中かどうかの ref 版（prop 変化時に useEffect で更新）
  const anotherBlockEditingRef = useRef(false);
  useEffect(() => { anotherBlockEditingRef.current = anotherBlockEditing ?? false; }, [anotherBlockEditing]);
  const { insertPair, selection, handleSelectionChange, initCursorPosition, restoreSelection } = useInsertPair(
    editedContent ?? block.content,
    onContentChange ?? (() => {}),
    codeInputRef,
  );

  // 062：下のトリガーの effect は「トリガーが変わったときだけ」動かす＝トリガー以外の値は useEffectEvent で今の値を読む
  const resetExecution = useEffectEvent(() => { reset(); });
  // BlocksView の key は添字＝同じ部品が次のカードへ使い回される。前のカードのカーソル位置を持ち越さない
  const resetCursor = useEffectEvent(() => { initCursorPosition((editedContent ?? block.content).length); });
  useEffect(() => {
    resetExecution();
    isEditingRef.current = false;
    resetCursor();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- トリガーを受けて、入力欄の focus/blur と順番を守りながら変える（レンダー中へ移すと順番が逆になる・docs/062 Phase 4）
    setIsEditing(false);
  }, [block.content]);

  useEffect(() => {
    if (!block.executable) resetExecution();
  }, [block.executable]);

  // 編集を始めたら入力欄へ。カーソルは入力欄を作る前に restoreSelection で渡した最後の位置（テキストブロックと同じ）
  useEffect(() => {
    if (!isEditing) return;
    const timer = setTimeout(() => codeInputRef.current?.focus(), 50);
    return () => clearTimeout(timer);
  }, [isEditing]);

  // 下で宣言する handleRun（最新版）を持つ ref。上の effect から handleRun を直接参照しない＝宣言より前の参照になり、
  // React Compiler が handleRun のメモ化を保てない（062 Phase 2）。effect が走る時点では同じレンダーの handleRun が入っている
  const handleRunRef = useRef<((keepEditing?: boolean) => void) | null>(null);

  const runIfExecutable = useEffectEvent((keepEditing?: boolean) => {
    if (block.executable) handleRunRef.current?.(keepEditing);
  });
  useEffect(() => {
    if (runTrigger) runIfExecutable();
  }, [runTrigger]);

  useEffect(() => {
    if (runKeepEditTrigger) runIfExecutable(true);
  }, [runKeepEditTrigger]);

  // 実行が終わったら少し待ってガードを外す（完了直後の WebView の描画でもフォーカスが動くため）
  useEffect(() => {
    if (isRunning || !keepEditGuardRef.current) return;
    keepEditGuardTimerRef.current = setTimeout(() => { keepEditGuardRef.current = false; }, 800);
    return () => { if (keepEditGuardTimerRef.current) clearTimeout(keepEditGuardTimerRef.current); };
  }, [isRunning]);
  useEffect(() => { if (!isEditing) keepEditGuardRef.current = false; }, [isEditing]);

  const startEditFromTrigger = useEffectEvent(() => {
    if (editable && !isEditingRef.current) {
      restoreSelection();
      isEditingRef.current = true;
      onEditRequest?.();
      setIsEditing(true);
      clear();
      onEditFocus?.();
    }
  });
  useEffect(() => {
    if (editTrigger) startEditFromTrigger();
  }, [editTrigger]);

  const resumeEdit = useEffectEvent(() => {
    // 編集を続けたまま（ショートカット一覧）なら入力欄へ戻すだけ（カーソル位置は入力欄が覚えている）
    if (isEditingRef.current) { codeInputRef.current?.focus(); return; }
    if (editable) {
      restoreSelection();
      isEditingRef.current = true;
      onEditRequest?.();
      setIsEditing(true);
      onEditFocus?.();
    }
  });
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- トリガーを受けて、入力欄の focus/blur と順番を守りながら変える（レンダー中へ移すと順番が逆になる・docs/062 Phase 4）
    if (restoreTrigger) resumeEdit();
  }, [restoreTrigger]);

  // 編集終了のみ（実行なし）- 完了ボタン・exitEditTrigger 用
  const handleEditEnd = useCallback(() => {
    isEditingRef.current = false;
    intentionalExitRef.current = true;
    setIsEditing(false);
    onEditBlur?.();
  }, [onEditBlur, setIsEditing]);

  // 外部からの強制終了（別ブロックが編集開始した時）
  const endEdit = useEffectEvent(() => { handleEditEnd(); });
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- トリガーを受けて、入力欄の focus/blur と順番を守りながら変える（レンダー中へ移すと順番が逆になる・docs/062 Phase 4）
    if (exitEditTrigger) endEdit();
  }, [exitEditTrigger]);

  // 編集開始/終了トグル - 編集ボタン用
  const handleEditToggle = useCallback(() => {
    if (isEditing) {
      suppress?.(); // Done タップ時にフリップを抑制
      handleEditEnd();
    } else {
      suppress?.(); // 編集開始タップがカードフリップに伝播しないよう抑制
      restoreSelection();
      isEditingRef.current = true;
      onEditRequest?.();
      setIsEditing(true);
      clear();
      onEditFocus?.();
    }
  }, [isEditing, handleEditEnd, clear, onEditFocus, onEditRequest, suppress, setIsEditing, restoreSelection]);

  // コード本体タップ - 編集画面と同じく、タップで入力モードへ入る。
  // 表示中（!isEditing）のみ呼ばれるが、念のためガードする。
  const handleCodeAreaTap = useCallback(() => {
    if (isEditingRef.current) return;
    handleEditToggle();
  }, [handleEditToggle]);

  // 実行 - ▶実行ボタン・r キー用
  // isEditingRef / anotherBlockEditingRef を使って stale closure を回避する。
  // 編集中の場合は編集終了 → 300ms 後に実行（keyboardRef の focus 復元を待つ）。
  const handleRun = useCallback((keepEditing = false) => {
    // 実行中にもう一度押したら中止（開始直後の誤操作は stop() 側で無視する）
    if (isRunning) {
      suppress?.(); // カードフリップを抑制
      stop();
      return;
    }
    if (PRO_LANGUAGES.includes(block.language) && !isPro) {
      setProModalVisible(true);
      return;
    }
    suppress?.(); // カードフリップを抑制
    // 058：⌘R は編集を抜けずに実行する（カーソルを残す）。結果は編集中でも出す
    const wasThisEditing = isEditingRef.current && !keepEditing;
    if (keepEditing && isEditingRef.current) {
      setShowOutputWhileEditing(true);
      keepEditGuardRef.current = true;
      if (keepEditGuardTimerRef.current) clearTimeout(keepEditGuardTimerRef.current);
      keepEditGuardTimerRef.current = null;
    }
    if (wasThisEditing) {
      isEditingRef.current = false;
      intentionalExitRef.current = true;
      setIsEditing(false);
      onEditBlur?.();
      // switchingCodeBlockRef ガードを迂回してキーボードフォーカスを確実に復元する
      onForceKeyboardFocus?.();
    }
    const anotherWasEditing = anotherBlockEditingRef.current;
    // 058：⌘R（編集を続けたまま実行）ではこの2つを呼ばない。編集中のブロックは既に選択中なので選び直す必要が無く、
    // 選び直すと学習画面が「相手の面の編集を終わらせる」処理でキーボードを閉じ、編集中フラグも倒してしまう
    //（カーソルが外れる・その後の ⌘. が「編集中」と分からず画面ごと戻る、の原因だった）。
    if (!keepEditing) {
      onRunRequest?.(); // 別ブロックが編集中なら終了させる
      onSelectRequest?.();
    }
    const content =
      editable && editedContent !== undefined ? editedContent : block.content;
    // 045: デッキ側は deckSqlStageId で選ばれた1つ（未指定＝先頭・削除済み参照は積まない）。
    // htmlInits と同じく **block 丸ごとではなく必要な2フィールドだけ**渡す（依存配列を最小に保つ）
    const sqlInits =
      block.language === 'sql'
        ? [
            resolveDeckStageSql(deckSqlStages, { deckSqlStageId: block.deckSqlStageId, noDeckSqlInit: block.noDeckSqlInit }),
            block.sqlInit ?? '',
          ]
        : undefined;
    if (wasThisEditing || anotherWasEditing) {
      // keyboard TextInput の focus 復元を待ってから WebView をマウントする
      setTimeout(() => run(content, block.language, sqlInits, htmlInits, deckHtmlImages, pyPages), 300);
    } else {
      run(content, block.language, sqlInits, htmlInits, deckHtmlImages, pyPages);
    }
  }, [
    isRunning,
    stop,
    isPro,
    suppress,
    editable,
    editedContent,
    block.content,
    block.language,
    block.sqlInit,
    block.deckSqlStageId,
    block.noDeckSqlInit,
    deckSqlStages,
    htmlInits,
    deckHtmlImages,
    pyPages,
    run,
    onEditBlur,
    onForceKeyboardFocus,
    onSelectRequest,
    onRunRequest,
    // 062：コンパイラがセッターも依存に数える（常に同じ関数なので足しても動きは変わらない）
    setIsEditing,
    setProModalVisible,
    setShowOutputWhileEditing,
  ]);

  // RNGH worklet の stale capture を防ぐための安定した ref パターン
  // handleRun は deps が変わるたびに再生成されるが、callHandleRun は常に同じ参照を保つ。
  // worklet は callHandleRun を capture するだけでよく、最新の handleRun は ref 経由で参照される。
  // （handleRunRef の宣言は上＝runTrigger の effect の前）
  // 最新版は描画が確定した直後に写す（062：レンダー中に ref へ書くと lint〈refs〉。呼ぶのはジェスチャー・effect＝その後）
  useLayoutEffect(() => { handleRunRef.current = handleRun; });
  const callHandleRun = useCallback(() => { handleRunRef.current?.(); }, []);

  // パレット onTouchStart: タッチ開始時点でフラグをセットし onBlur の誤終了を防ぐ
  // 200ms 後に自動リセット（onBlur タイマー 50ms より長く保持することで、
  // rAF 内の focus() → onFocus によるリセットより後まで true を維持できる）
  const handlePaletteTouchStart = useCallback(() => {
    paletteActiveRef.current = true;
    setTimeout(() => { paletteActiveRef.current = false; }, 200);
    suppress?.();
  }, [suppress]);

  const handleCodeCopy = useCallback(async () => {
    await Clipboard.setStringAsync(editedContent ?? block.content);
    setCodeCopied(true);
    setTimeout(() => setCodeCopied(false), 1000);
  }, [editedContent, block.content, setCodeCopied]);

  const editGesture = useMemo(
    () =>
      Gesture.Tap()
        .maxDistance(10)
        // eslint-disable-next-line react-hooks/refs -- ジェスチャーの組み立て（レンダー中のメソッドの連なり）に渡した関数を、コンパイラが「その場で呼ばれうる」と見なす誤検知。実際は指を離したとき runOnJS で呼ぶ（docs/062 Phase 5）
        .onEnd(() => runOnJS(handleEditToggle)()),
    [handleEditToggle],
  );

  const runGesture = useMemo(
    () =>
      Gesture.Tap()
        .maxDistance(10)
        // eslint-disable-next-line react-hooks/refs -- ジェスチャーの組み立て（レンダー中のメソッドの連なり）に渡した関数を、コンパイラが「その場で呼ばれうる」と見なす誤検知。実際は指を離したとき runOnJS で呼ぶ（docs/062 Phase 5）
        .onEnd(() => runOnJS(callHandleRun)()),
    [callHandleRun],
  );

  const copyGesture = useMemo(
    () =>
      Gesture.Tap()
        .maxDistance(10)
        .onEnd(() => runOnJS(handleCodeCopy)()),
    [handleCodeCopy],
  );

  // コード本体（表示中）タップで編集へ。editable のときだけ有効化し、
  // それ以外はタップを親の FlipCard へ通してカードを裏返せるようにする。
  const codeAreaGesture = useMemo(
    () =>
      Gesture.Tap()
        .maxDistance(10)
        .enabled(!!editable)
        // eslint-disable-next-line react-hooks/refs -- ジェスチャーの組み立て（レンダー中のメソッドの連なり）に渡した関数を、コンパイラが「その場で呼ばれうる」と見なす誤検知。実際は指を離したとき runOnJS で呼ぶ（docs/062 Phase 5）
        .onEnd(() => runOnJS(handleCodeAreaTap)()),
    [editable, handleCodeAreaTap],
  );

  return (
    <View
      style={[
        styles.container,
        { backgroundColor: theme.cardTheme.codeBackground },
        isEditing && { borderWidth: 2, borderColor: "#FB8C00" },
        // 実行中は編集中（⌘R）でも緑（カード編集と同じ）。終わればオレンジへ戻る
        isRunning && { borderWidth: 2, borderColor: "#43A047" },
        isSelected &&
          !isEditing &&
          !isRunning && { borderWidth: 2, borderColor: theme.colors.primary },
      ]}
    >
      {/* ヘッダー。編集中はボタン以外のどこをタップしても編集をやめるだけ（裏返さない）。
          ⚠️ 言語名だけを Pressable にしない＝ヘッダーの上下の余白がカードのタップになり、裏返っていた */}
      <Pressable
        style={[
          styles.header,
          isEditing && { backgroundColor: CODE_STATE_HEADERS[theme.dark ? 'dark' : 'light'].editing },
          isRunning && { backgroundColor: CODE_STATE_HEADERS[theme.dark ? 'dark' : 'light'].running },
          isSelected && !isEditing && !isRunning && { backgroundColor: CODE_STATE_HEADERS[theme.dark ? 'dark' : 'light'].focus },
        ]}
        onTouchStart={() => { if (isEditingRef.current) suppress?.(); }}
        onPress={() => { if (isEditingRef.current) handleEditEnd(); }}
      >
        <View style={styles.langLabelArea}>
          <Text style={[styles.langLabel, { fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
            {LANG_LABELS[block.language] ?? block.language}
          </Text>
        </View>

        <View style={styles.headerRight}>
          {editable && (
            <GestureDetector gesture={editGesture}>
              <TouchableOpacity
                style={[
                  styles.editBtn,
                  { paddingVertical: Math.round(theme.fontSize.xs * 0.58), paddingHorizontal: theme.fontSize.sm },
                  isEditing && styles.editBtnActive,
                ]}
                activeOpacity={0.7}
              >
                {isEditing ? (
                  <Ionicons name="checkmark-sharp" size={Math.round(theme.fontSize.lg)} color="#9CDCFE" />
                ) : (
                  <Ionicons name="pencil-sharp" size={Math.round(theme.fontSize.lg)} color="#9CDCFE" />
                )}
              </TouchableOpacity>
            </GestureDetector>
          )}

          {block.executable && (
            <GestureDetector gesture={runGesture}>
              <TouchableOpacity
                style={[
                  styles.runBtn,
                  { paddingVertical: Math.round(theme.fontSize.xs * 0.58), paddingHorizontal: Math.round(theme.fontSize.sm * 1.5) },
                  isRunning && { backgroundColor: RUN_STOP_BG },
                ]}
                activeOpacity={0.7}
              >
                <RunButtonIcon running={isRunning} size={Math.round(theme.fontSize.lg)} />
              </TouchableOpacity>
            </GestureDetector>
          )}
        </View>
      </Pressable>

      {/* コード表示 / 編集 */}
      <View style={styles.codeArea}>
        {editable && isEditing ? (
          <TextInput
            ref={codeInputRef}
            style={[styles.codeText, styles.codeInput, { fontSize: theme.fontSize.md, lineHeight: theme.fontSize.md * 1.57 }]}
            maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
            value={editedContent ?? block.content}
            selection={selection}
            onChangeText={(v) => onContentChange?.(normalizeCodeText(v))}
            onSelectionChange={handleSelectionChange}
            multiline
            autoCorrect={false}
            autoCapitalize="none"
            spellCheck={false}
            keyboardType="default"
            showSoftInputOnFocus={true}
            onFocus={() => {
              intentionalExitRef.current = false;
              // paletteActiveRef はここでリセットしない。
              // insertPair 内の focus() がこの onFocus を発火させるため、
              // ここでリセットすると onBlur タイマー（50ms）が発火する前に
              // paletteActiveRef が false になり handleEditEnd() が誤呼出しされる。
              // 代わりに handlePaletteTouchStart 内の 200ms タイマーでリセットする。
            }}
            onKeyPress={({ nativeEvent }) => {
              const { key } = nativeEvent;
              // 編集中に Tab キーが押された場合は onBlur での実行を抑制する
              if (key === "Tab") {
                intentionalExitRef.current = true;
              }
            }}
            onBlur={() => {
              // 外タップ等でフォーカスが外れた場合は編集終了のみ（実行しない）
              // 完了ボタン・▶実行ボタン・Tab キー経由は intentionalExitRef で防ぐ
              // パレットタップ経由は paletteActiveRef で防ぐ
              // （handlePaletteTouchStart の 200ms タイマーが onBlur の 50ms タイマーより
              //   長く paletteActiveRef=true を保持するため、onFocus によるリセットに依存しない）
              const keepEditing = isBlurKeepingEdit();
              if (keepEditing && isEditingRef.current) markEditHeld();
              setTimeout(() => {
                // ショートカット一覧を開くためにカーソルを外しただけ＝編集を続ける（閉じたら restoreTrigger で戻る）
                if (keepEditing && isEditingRef.current) {
                  intentionalExitRef.current = false;
                  return;
                }
                // 058：⌘R の実行でフォーカスを取られただけ＝編集は続けて入力欄へ戻す。
                // 戻すのは1回だけ＝その後の Esc・外タップ（本当に編集をやめたい操作）は従来どおり効かせる
                if (keepEditGuardRef.current && isEditingRef.current) {
                  keepEditGuardRef.current = false;
                  codeInputRef.current?.focus();
                  intentionalExitRef.current = false;
                  return;
                }
                if (!intentionalExitRef.current && !paletteActiveRef.current) {
                  handleEditEnd();
                }
                intentionalExitRef.current = false;
              }, 50);
            }}
          />
        ) : (
          <GestureDetector gesture={codeAreaGesture}>
            {/* alwaysBounceHorizontal={false}：コードが幅に収まっているときは横ドラッグを
                掴まない＝その上でもカード送りのスワイプ（useSwipeGesture）が通る。既定の true だと
                スクロールの余地が無くてもドラッグを取り、コード領域が横スワイプの死角になる。 */}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} alwaysBounceHorizontal={false}>
              <SyntaxHighlightedCode
                code={editedContent ?? block.content}
                language={block.language}
                wrap={false}
              />
            </ScrollView>
          </GestureDetector>
        )}
        <GestureDetector gesture={copyGesture}>
          <View style={[styles.codeCopyBtn, codeCopied && { backgroundColor: COPY_DONE_BG }]}>
            <Ionicons
              name={codeCopied ? "checkmark-sharp" : "copy-outline"}
              size={theme.fontSize.sm}
              color={codeCopied ? COPY_DONE_COLOR : "#4B5563"}
            />
          </View>
        </GestureDetector>
      </View>

      <SymbolPalette
        visible={isEditing}
        onInsertPair={insertPair}
        suppress={handlePaletteTouchStart}
        theme={theme}
      />

      {/* 059 Phase 3：Python ブロックの「デッキのページ」＝学習者がセレクタを書く前に HTML の構造を確かめる
          （本物のスクレイピングでブラウザの開発者ツールを開くのと同じ）。カード編集と同じ部品。Pro のときだけ・ページがあるときだけ・
          `requests` を使うブロックか、編集画面で表示にしたブロックだけ（deckPagesShown） */}
      {listedPyPages && listedPyPages.length > 0 && (
        <View ref={pyPagesRef} collapsable={false}>
          <PyPagesList
            pages={listedPyPages}
            expanded={showPyPages}
            onToggleExpanded={() => setShowPyPages((v) => !v)}
            deckImages={deckHtmlImages}
            onInteract={suppress}
            onViewerOpenChange={setPreviewOpen}
            headerFocused={pyStop === "header"}
            focusedIndex={typeof pyStop === "number" ? pyStop : null}
            openTrigger={pyOpenTrigger}
          />
        </View>
      )}

      {!!sqlViewText && (
        <View ref={pyPagesRef} collapsable={false}>
          <SqlDatabaseRow onPress={openSqlView} onInteract={suppress} focused={pyStop === "header"} />
        </View>
      )}
      {block.language === "sql" && isPro && (
        <PageViewerModal
          page={sqlViewOpen ? { url: t("editor.sqlDbLabel"), content: sqlViewText } : null}
          kind="sql"
          onClose={() => { setSqlViewOpen(false); setPreviewOpen(false); }}
        />
      )}

      {/* 058：実行結果の先頭の位置を測る目印（高さ 0＝レイアウトを変えない） */}
      <View onLayout={(e) => onOutputLayout?.(e.nativeEvent.layout.y)} />
      {(!isEditing || showOutputWhileEditing) && (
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
          onInteract={suppress}
          onClear={clear}
          onMessage={handleMessage}
          onExpand={canExpand ? () => { setExpandVisible(true); setPreviewOpen(true); } : undefined}
          deckImages={deckHtmlImages}
          proStageHint={stageDroppedByPro}
          pyPagesProHint={pyPagesDroppedByPro}
          keyTrigger={outputTrigger}
        />
      )}
      <InteractivePreviewModal
        visible={expandVisible}
        onClose={() => { setExpandVisible(false); setPreviewOpen(false); }}
        language={block.language}
        body={runBody}
        previewBody={staticBody ?? ''}
        initialRan={execActive}
        stages={stages}
        deckImages={deckHtmlImages}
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

const styles = StyleSheet.create({
  container: {
    borderRadius: 8,
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 8,
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  langLabelArea: {
    flex: 1,
    justifyContent: "center",
  },
  langLabel: {
    color: "#9CDCFE",
    fontWeight: "600",
  },
  editBtn: {
    borderRadius: 6,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderWidth: 1,
    borderColor: "#555",
    alignSelf: "stretch",
    justifyContent: "center",
  },
  editBtnActive: {
    backgroundColor: "#2A4A2A",
    borderColor: "#43A047",
  },
  runBtn: {
    backgroundColor: "#1976D2",
    borderRadius: 6,
    paddingHorizontal: 14,
    paddingVertical: 7,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  codeArea: {
    position: "relative",
  },
  codeCopyBtn: {
    position: "absolute",
    top: 8,
    right: 8,
    padding: 4,
    backgroundColor: "rgba(0,0,0,0.4)",
    borderRadius: 4,
  },
  codeText: {
    fontFamily: "monospace",
    color: "#D4D4D4",
    paddingHorizontal: 12,
    paddingBottom: 12,
    lineHeight: 22,
  },
  codeInput: {
    width: "100%",
    textAlignVertical: "top",
  },
});
