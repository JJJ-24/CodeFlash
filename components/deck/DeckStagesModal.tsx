import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { constants as KeyCommand } from 'react-native-key-command';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';

import { PageViewerModal } from '@/components/code/PageViewerModal';
import { HeaderGlassButton } from '@/components/GlassBackButton';
import { ConfirmDeleteModal } from '@/components/ConfirmDeleteModal';
import { InlineIconText } from '@/components/InfoContent';
import { SwipeToDeleteRow } from '@/components/SwipeToDeleteRow';
import { useLastNonNull } from '@/hooks/useLastNonNull';
import { SqlInitModal } from '@/components/SqlInitModal';
import { useListNavigation } from '@/hooks/useListNavigation';
import { generateId } from '@/lib/database/utils';
import { DECK_STAGE_NAME_MAX, DECK_STAGE_KEYS, type DeckStageKind } from '@/lib/deckStageLabels';
import { pagesFromDeckStages } from '@/lib/deckStages';
import { COPY_DONE_BG, COPY_DONE_COLOR, MAX_FONT_MULTIPLIER, useTheme } from '@/lib/theme';
import { KEY_DELETE_ANY, useKeyCommands } from '@/lib/useKeyCommands';
import { useSheetKeyboardLift } from '@/lib/useSheetKeyboardLift';
import type { DeckImage, DeckStage } from '@/types';
import { forgetAfterAlert, restoreAfterAlert, useOverlayFocus } from '@/lib/alertFocus';
import { useBandAvoidingStyle } from '@/components/HorizontalSafeAreaLayout';

interface Props {
  visible: boolean;
  stages: DeckStage[];
  onChange: (stages: DeckStage[]) => void;
  onClose: () => void;
  /** 何の土台の一覧か（044: HTML/CSS 土台 ／ 045: SQL 初期化）。文言だけが変わる */
  kind: DeckStageKind;
  /** **一覧の末尾だけ**に差し込む追加UI（HTML では 043 の画像ライブラリ）。
   *
   *  ⚠️ **編集面（`SqlInitModal`）には置かない。戻さないこと。** 2つの理由がある：
   *  ① 土台が0件だと編集面を開けず、画像ライブラリへ到達する手段がゼロになる（デッキ編集画面の
   *     行は画像があれば点灯するので「設定済みなのに開くと空」に見える。実際に報告された）
   *  ② iPhone でキーボードを出したまま編集面で一覧を展開すると、シートの高さ（約345pt）を
   *     一覧が食い尽くして**土台の入力欄が1行に潰れる**。狭い画面でキーボードと一覧は同居できない
   *
   *  画像ライブラリはデッキ単位のデータなので、デッキ単位の画面（この一覧）が本来の置き場所。
   *  土台を書きながらタグが要るときは、一覧でコピーしてから編集面を開く（土台テキストは
   *  `onChangeText` で親 state に即時反映されるので、閉じて開き直しても内容は失われない）。 */
  listFooter?: React.ReactNode;
  /** 中身を変えて閉じ切ったときに呼ぶ（カーソルを前の入力欄へ戻さないとき＝親が青枠をこの一覧の行へ移す） */
  onChangedAndDismissed?: () => void;
  /** 059：デッキの HTML 画像ライブラリ（ページを見る画面で `img://` を解決する。HTML のときだけ渡す） */
  deckImages?: DeckImage[];
}

/**
 * 044/045: デッキの土台の一覧モーダル。**HTML/CSS 土台と SQL 初期化で共用**する
 * （持ち方も操作も同じで、違うのは `kind` で切り替わる文言と、一覧に差し込む `listFooter` だけ）。
 * デッキ編集/新規作成の該当行と `H`（HTML）/`Q`（SQL）キーから開く。
 * 行をタップすると `SqlInitModal`（テキスト編集面）が上に開く2段構成。
 *
 * **土台の名前の編集は編集面のヘッダーで行う**。一覧は「見て・選んで・消す」に絞ってある
 * （当初はリストにキーボード追従を持ち込まないための判断でもあったが、043 の画像リネームで
 * 結局この一覧も追従が必要になったため、いまは「役割を分ける」ことだけが理由）。
 *
 * 先頭の土台には「既定」バッジを出す。ブロックが土台を選んでいない（`deckStageId` 未指定）
 * ときに使われるのが先頭だからで、**先頭を削除すると既定が次の土台にずれる**ため削除確認の
 * 文言も分けている。
 */
export function DeckStagesModal({ visible, stages, onChange: onChangeProp, onClose, onChangedAndDismissed, kind, listFooter, deckImages }: Props) {
  // 開いたら裏の入力欄（デッキ名・説明）のカーソルを外し、何も変えずに閉じたら戻す（lib/alertFocus.ts）
  const shown = useOverlayFocus(visible, { keepEditing: true });
  const changedRef = useRef(false);
  const onChange = (next: DeckStage[]) => { forgetAfterAlert(); changedRef.current = true; onChangeProp(next); };
  function handleDismiss() {
    restoreAfterAlert();
    // 少し待つ＝閉じたあとに iOS が開く前の入力欄へフォーカスを戻すことがある。親はそれが終わるまで受け付けない
    if (changedRef.current) { changedRef.current = false; setTimeout(() => onChangedAndDismissed?.(), 300); }
  }
  const keys = DECK_STAGE_KEYS[kind];
  const theme = useTheme();
  const bandAvoid = useBandAvoidingStyle();
  const { t } = useTranslation();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<DeckStage | null>(null);
  const [showInfo, setShowInfo] = useState(false);
  /** 059：ページを見る画面で開いている土台（名前が URL の土台だけ。行のタップは編集なので、見るのは目のボタンと V キー） */
  const [viewingStage, setViewingStage] = useState<DeckStage | null>(null);
  // 閉じるアニメーションの間も同じ土台の種類で描く（JSON のページがプレビューへ切り替わって見えないように）
  const shownStage = useLastNonNull(viewingStage);
  const [copiedStageId, setCopiedStageId] = useState<string | null>(null);
  /** 編集面のゴミ箱で確定した土台。確認が閉じ切ってから消す＝確認と編集面を同時に閉じると iOS の提示状態が固着する */
  const deleteAfterConfirmRef = useRef<DeckStage | null>(null);
  // 編集面の確認をキャンセルしたら、閉じ切ってから入力欄へ戻す
  const editorCancelledRef = useRef(false);
  const [editorRefocus, setEditorRefocus] = useState(0);
  /** 一覧の ScrollView（キーボード表示時に末尾＝画像ライブラリへ送るために持つ）。 */
  const listRef = useRef<ScrollViewInstance>(null);

  const editingIndex = stages.findIndex((s) => s.id === editingId);
  const editingStage = editingIndex >= 0 ? stages[editingIndex] : null;

  /** 名前は空を許容するので、表示は「土台N」/「初期化N」で埋める（旧列から合成した土台も名前が空）。 */
  function displayName(stage: DeckStage, index: number): string {
    return stage.name.trim() || t(keys.defaultName, { n: index + 1 });
  }

  /** 一覧に出す1行プレビュー（最初の非空行）。土台の中身を開かずに見分けるためのもの。 */
  function previewLine(stage: DeckStage): string {
    const line = stage.content.split('\n').find((l) => l.trim() !== '');
    return line ? line.trim() : '';
  }

  function handleAdd() {
    const stage: DeckStage = { id: generateId(), name: '', content: '' };
    onChange([...stages, stage]);
    // 追加した直後は中身が空＝一覧に戻す意味がないので、そのまま編集面を開く
    setEditingId(stage.id);
  }

  /**
   * 編集面を閉じるときの後始末。**名前も中身も空なら、その土台は無かったことにする**
   * ＝＋を押して何も入力せずに閉じたときに、一覧へ空の行だけが残るのを防ぐ。
   *
   * 中身が空の土台は保存時に落とされる（`deck/new.tsx` / `deck/[id]/edit.tsx` の
   * `filter((s) => s.content.trim() !== '')`）ので、**空の行が見えるのはこの一覧だけ**
   * ＝実態とズレていた。デッキ編集画面の件数表示も変更ありの判定も同じフィルター通し。
   *
   * ⚠️ 条件を「中身が空」に広げないこと：既存の土台を書き直そうと全消しして閉じただけで
   * 行ごと消える（名前も失う）。両方空＝打った文字が1つも無いときだけなら失うものがない。
   */
  function closeEditor() {
    if (editingStage && editingStage.name.trim() === '' && editingStage.content.trim() === '') {
      onChange(stages.filter((s) => s.id !== editingStage.id));
    }
    setEditingId(null);
  }

  function handleDelete(stage: DeckStage) {
    onChange(stages.filter((s) => s.id !== stage.id));
    setPendingDelete(null);
  }

  /** 059：名前が URL の土台＝Python の requests.get() で取得できるページ（判定は実行側と同じ関数） */
  function isPageStage(stage: DeckStage): boolean {
    return kind === 'html' && pagesFromDeckStages([stage]).length > 0;
  }

  async function copyStageUrl(stage: DeckStage) {
    await Clipboard.setStringAsync(stage.name.trim());
    setCopiedStageId(stage.id);
    setTimeout(() => setCopiedStageId((cur) => (cur === stage.id ? null : cur)), 1000);
  }

  function handleConfirmDeleteDismissed() {
    if (editorCancelledRef.current) {
      editorCancelledRef.current = false;
      setEditorRefocus((n) => n + 1);
    }
    const stage = deleteAfterConfirmRef.current;
    if (!stage) return;
    deleteAfterConfirmRef.current = null;
    onChange(stages.filter((s) => s.id !== stage.id));
    setEditingId(null);
  }

  function updateStage(id: string, patch: Partial<DeckStage>) {
    onChange(stages.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }

  // 048: 土台のフォーカス（J/K のヌルサイクル・ID 追跡＝並びが変わっても同じ土台を指す）。
  // 末尾の追加ボタンも止まり先に入れる（カード編集の「ブロック追加」と同じ＝056）。
  const navKeys = [...stages.map((s) => s.id), ADD_KEY];
  const { focusedIndex, setFocusedIndex, moveFocus } = useListNavigation(navKeys, (k) => k);
  const focusedKey = focusedIndex != null ? navKeys[focusedIndex] ?? null : null;
  const focusedStage = focusedKey ? stages.find((s) => s.id === focusedKey) ?? null : null;
  const addFocused = focusedKey === ADD_KEY;
  /** 各行の Y 座標（フォーカス移動時に見える位置へ送るため）。追加ボタンは ADD_KEY で控える。 */
  const rowYRef = useRef<Record<string, number>>({});

  // 一覧を閉じたらフォーカスを捨てる（次に開いたとき前回の位置が残っていると驚く）。
  useEffect(() => {
    if (!visible) setFocusedIndex(null);
  }, [visible, setFocusedIndex]);

  // フォーカス行を見える位置へ。`useListNavigation` の自動スクロールは FlatList 用
  // （scrollToIndex）なので、ScrollView のこの一覧では行の実 Y を使って自前で送る。
  useEffect(() => {
    if (!focusedKey) return;
    const y = rowYRef.current[focusedKey];
    if (y != null) listRef.current?.scrollTo({ y: Math.max(0, y - 24), animated: true });
  }, [focusedKey]);

  // 048: 一覧のキー。編集面・削除確認が上に乗っている間は解除する（そちらが最上位になるため）。
  // 文字キーは実 TextInput（画像のリネーム欄）にカーソルがあると発火しない＝034 の住み分け。
  useKeyCommands([
    { input: 'j', handler: () => moveFocus('next') },
    { input: 'k', handler: () => moveFocus('prev') },
    { input: 'n', handler: handleAdd },
    // ⌘N = 同じ（新規作成・追加の OS 慣習。⌘付きはどの画面でも同じ意味＝CLAUDE.md「迷ったら⌘」）
    { input: 'n', modifierFlags: KeyCommand.keyModifierCommand, handler: handleAdd },
    { input: KeyCommand.keyInputEnter, handler: () => { if (addFocused) handleAdd(); else if (focusedStage) setEditingId(focusedStage.id); } },
    { input: KEY_DELETE_ANY, handler: () => { if (focusedStage) setPendingDelete(focusedStage); } },
    // 059：V＝フォーカス中の土台を確認画面で見る（中身があるときだけ。058 のプレビュー枠の V と同じ「見る」）
    { input: 'v', handler: () => { if (focusedStage?.content.trim()) setViewingStage(focusedStage); } },
  // 削除確認（アラート）は表示中にキーを独占する（054）ので、ここでは止めない・閉じない。
  // ページを見る画面が上に乗っている間も解除する（そちらの V/Esc が最上位）。
  ], visible && editingId === null && viewingStage === null);

  // Esc は階層ディスマス（編集面は自前の Esc に委譲 → フォーカス解除 → 一覧を閉じる）。
  // 親のデッキ編集画面は subModalOpen() でキーを止めているので、ここが最上位になる。
  useKeyCommands([
    {
      input: KeyCommand.keyInputEscape,
      handler: () => {
        if (!visible) return;
        if (editingId) return; // SqlInitModal 側の Esc が閉じる
        if (viewingStage) return; // PageViewerModal 側の Esc が閉じる
        if (focusedIndex != null) { setFocusedIndex(null); return; }
        onClose();
      },
    },
  ]);

  // 位置と高さは共通フックへ（SqlInitModal と同じ規則）。**キーボード追従は必須**：一覧の末尾に
  // 差す 043 の画像ライブラリには名前のリネーム入力があり、固定の持ち上げ量だとキーボードに隠れる。
  const { sheetLift, sheetMaxHeight, keyboardVisible } = useSheetKeyboardLift();

  // キーボードが出たら一覧を末尾までスクロールする。このシートで入力欄を持つのは
  // listFooter（画像ライブラリのリネーム）だけで、それは常に末尾にあるため、
  // 「末尾へ送る＝入力欄を見える位置へ出す」が成立する。
  // ⚠️ 上に土台の編集面・ページ画面が乗っているときのキーボードはそちらのもの＝この一覧は動かさない。
  //   動かすと閉じた後も末尾へ送ったままになり、説明（ⓘ）を開いていると先頭の土台が説明の下に潜って見えた（2026-11-07）
  const scrollToEndForKeyboard = useEffectEvent(() => {
    if (editingId !== null || viewingStage !== null) return;
    listRef.current?.scrollToEnd({ animated: true });
  });
  useEffect(() => {
    if (keyboardVisible) scrollToEndForKeyboard();
  }, [keyboardVisible]);

  const deleteMessage = (() => {
    if (!pendingDelete) return '';
    const index = stages.findIndex((s) => s.id === pendingDelete.id);
    const name = displayName(pendingDelete, index < 0 ? 0 : index);
    // 先頭を消すと「既定」が次の土台にずれる＝土台を選んでいないカードの見え方が変わる。
    // 残りが無いなら単に土台なしになるので通常文言でよい。
    return index === 0 && stages.length > 1
      ? t(keys.deleteFirstConfirm, { name })
      : t(keys.deleteConfirm, { name });
  })();

  return (
    <Modal visible={shown} transparent animationType="slide" onRequestClose={onClose} onDismiss={handleDismiss}>
      {/* Modal は別の VC なので、一覧のスワイプにはこの中にもルートが要る */}
      <GestureHandlerRootView style={[styles.overlay, bandAvoid]}>
        <Pressable style={styles.closeArea} onPress={onClose} />
        <View style={[styles.sheet, { backgroundColor: theme.colors.surface, maxHeight: sheetMaxHeight }]}>
            <View style={styles.header}>
              {/* 説明は ⓘ で開閉する（既定は閉じる）。常時表示だと文字が多く、
                  シートの縦は貴重なため。設定画面の SegmentedCard と同じ形に揃えてある。 */}
              <View style={styles.titleLine}>
                <Text
                  style={[styles.title, { color: theme.colors.text, fontSize: theme.fontSize.lg }]}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                >
                  {t(keys.title)}
                </Text>
                <Pressable onPress={() => setShowInfo((v) => !v)} hitSlop={8}>
                  <Ionicons
                    name={showInfo ? 'information-circle' : 'information-circle-outline'}
                    size={Math.max(theme.fontSize.lg, 20)}
                    color={theme.colors.textTertiary}
                  />
                </Pressable>
              </View>
              {/* 追加は一覧の末尾の横長ボタン（右上の丸い＋は小さく閉じるボタンの隣で押し間違えやすかった）。
                  閉じるのは ✕（中の変更はその場で反映され、保存はデッキ編集の役目＝確定の ✓ ではない。他のシートと同じ） */}
              <HeaderGlassButton icon="close" color={theme.colors.textSecondary} onPress={onClose} />
            </View>

            {showInfo && (
              <View style={[styles.infoBox, { backgroundColor: theme.colors.background }]}>
                <InlineIconText
                  text={t(keys.listHint)}
                  color={theme.colors.textSecondary}
                  iconColor={theme.colors.primary}
                  fontSize={theme.fontSize.sm}
                  lineHeight={20}
                />
              </View>
            )}

            {/* 土台の行と listFooter（043 の画像ライブラリ）は同じ ScrollView に入れる。
                **土台が0件でも listFooter は出す**：ここが画像ライブラリの唯一の入口なので、
                出さないと到達手段がゼロになる（listFooter の項参照）。 */}
            <ScrollView ref={listRef} keyboardShouldPersistTaps="handled">
              {stages.length === 0 ? (
                <Text
                  style={[styles.empty, { color: theme.colors.textTertiary, fontSize: theme.fontSize.md }]}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                >
                  {t(keys.listEmpty)}
                </Text>
              ) : (
                stages.map((stage, index) => {
                  const preview = previewLine(stage);
                  // 059：名前が URL の土台＝Python の requests.get() で取得できるページ（判定は実行側と同じ関数）
                  const isPage = isPageStage(stage);
                  return (
                    // 余白はスワイプ領域の外（SwipeToDeleteRow の containerStyle）。行の高さの位置はこの外側で測る
                    <View key={stage.id} onLayout={(e) => { rowYRef.current[stage.id] = e.nativeEvent.layout.y; }}>
                    <SwipeToDeleteRow onDelete={() => setPendingDelete(stage)} containerStyle={styles.rowContainer}>
                    <View
                      style={[
                        styles.row,
                        { backgroundColor: theme.colors.background, borderColor: theme.colors.inputBorder },
                        // フォーカス枠はカード一覧・タグ管理と同じ「primary（青）＋ borderWidth 2」に揃える
                        focusedStage?.id === stage.id && { borderWidth: 2, borderColor: theme.colors.primary },
                      ]}
                    >
                      <Pressable style={styles.rowMain} onPress={() => setEditingId(stage.id)}>
                        <View style={styles.rowTitleLine}>
                          {isPage && <Ionicons name="globe-outline" size={Math.max(theme.fontSize.md, 16)} color={theme.colors.primary} />}
                          <Text
                            style={{ color: theme.colors.text, fontSize: theme.fontSize.md, fontWeight: '600', flexShrink: 1 }}
                            numberOfLines={1}
                            ellipsizeMode={isPage ? 'middle' : 'tail'}
                            maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                          >
                            {displayName(stage, index)}
                          </Text>
                          {index === 0 && (
                            <View style={[styles.badge, { backgroundColor: theme.colors.primaryLight }]}>
                              <Text
                                style={{ color: theme.colors.primary, fontSize: theme.fontSize.xs, fontWeight: '700' }}
                                maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                              >
                                {t('deck.stageDefaultBadge')}
                              </Text>
                            </View>
                          )}
                        </View>
                        <Text
                          style={[styles.preview, { color: preview ? theme.colors.textSecondary : theme.colors.textTertiary, fontSize: theme.fontSize.xs }]}
                          numberOfLines={1}
                          maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
                        >
                          {preview || t('deck.stageEmptyBody')}
                        </Text>
                      </Pressable>
                      {/* URL のコピー（コードに書くため。タイトルの欄を全選択しなくて済むように） */}
                      {isPage && (
                        <Pressable onPress={() => void copyStageUrl(stage)} hitSlop={6} style={[styles.rowBtn, styles.rowCopy, copiedStageId === stage.id && { backgroundColor: COPY_DONE_BG }]}>
                          <Ionicons name={copiedStageId === stage.id ? 'checkmark-sharp' : 'copy-outline'} size={20} color={copiedStageId === stage.id ? COPY_DONE_COLOR : theme.colors.primary} />
                        </Pressable>
                      )}
                      {/* 確認画面を開く（行のタップは編集を開くので、見るのはこのボタンだけ）。中身が無ければ見るものが無い */}
                      {!!stage.content.trim() && (
                        <Pressable onPress={() => setViewingStage(stage)} hitSlop={6} style={styles.rowBtn}>
                          <Ionicons name="eye-outline" size={20} color={theme.colors.primary} />
                        </Pressable>
                      )}
                      <Ionicons name="chevron-forward" size={20} color={theme.colors.textSecondary} />
                    </View>
                    </SwipeToDeleteRow>
                    </View>
                  );
                })
              )}
              {/* 追加ボタン：土台の行と同じ幅・角丸の横長。枠は点線＝既にある土台ではなく
                  「これから作る行」だと区別する（カード編集の「＋ ブロックを追加」と同じ見せ方）。
                  土台が0件でも出す（空の案内のすぐ下＝何をすればよいかが一目で分かる）。 */}
              <Pressable
                onPress={handleAdd}
                onLayout={(e) => { rowYRef.current[ADD_KEY] = e.nativeEvent.layout.y; }}
                style={[
                  styles.addBtn,
                  { borderColor: theme.colors.iconSubtle },
                  addFocused && { borderStyle: 'solid', borderWidth: 2, borderColor: theme.colors.primary },
                ]}
              >
                <Text
                  style={{ color: theme.colors.textTertiary, fontSize: theme.fontSize.md }}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
                >
                  {t(keys.addButton)}
                </Text>
              </Pressable>
              {listFooter}
            </ScrollView>
        </View>
        {/* 持ち上げた分の隙間を**シートと同じ色で塗る**（marginBottom の代わり）。透明のままだと
            親のデッキ編集画面の保存/削除ボタンが暗幕越しに透けて「押せそう」に見えるため。
            親から FormBottomBar を消す方式は、レイアウトが縮んで裏の ScrollView 位置がずれるので不可。
            ここはモーダル内に1枚敷くだけなので親のレイアウトには影響しない。 */}
        <View style={{ height: sheetLift, backgroundColor: theme.colors.surface }} />

        {/* ⚠️ 下の2つは**この Modal の中**に置くこと（兄弟にしてはいけない）。
            iOS は「すでに modal を提示している VC」からもう1枚を提示できず、兄弟に置くと
            2枚目の presentation が黙って失敗する（編集面も削除確認も開かないうえ、提示状態が
            固着して閉じた後もデッキ編集画面がタップを受け付けなくなる）。
            入れ子なら一覧シートの VC から提示されるので正しく重なる（043 の HtmlImageLibrary が
            SqlInitModal の中に確認モーダルを持っているのと同じ形）。 */}

        {/* 土台1つ分のテキスト編集面。名前もここで編集する（タイトルが入力欄になる） */}
        <SqlInitModal
          visible={editingStage !== null}
          value={editingStage?.content ?? ''}
          onChangeText={(v) => editingStage && updateStage(editingStage.id, { content: v })}
          onClose={closeEditor}
          title={editingStage?.name ?? ''}
          onTitleChange={(v) => editingStage && updateStage(editingStage.id, { name: v })}
          titlePlaceholder={editingStage ? t(keys.defaultName, { n: editingIndex + 1 }) : undefined}
          titleMaxLength={DECK_STAGE_NAME_MAX[kind]}
          hint={t(keys.editorHint)}
          placeholder={t(keys.editorPlaceholder)}
          onDelete={() => editingStage && setPendingDelete(editingStage)}
          restoreFocusTrigger={editorRefocus}
        >
          {/* 編集面のゴミ箱の確認（編集面の上に出すのでこの中に置く） */}
          <ConfirmDeleteModal
            visible={pendingDelete !== null && editingId !== null}
            message={deleteMessage}
            onConfirm={() => { deleteAfterConfirmRef.current = pendingDelete; setPendingDelete(null); }}
            onClose={() => { editorCancelledRef.current = true; setPendingDelete(null); }}
            onDismissed={handleConfirmDeleteDismissed}
          />
        </SqlInitModal>

        {/* 土台の確認画面（この Modal の中に置く＝上の注意と同じ）。URL の土台は Python のページとして開く＝リンクで移れる。
            デッキ編集は保存前の入力も見せる（ここでは鉛筆を出さない＝行のタップが編集） */}
        <PageViewerModal
          page={viewingStage ? { url: displayName(viewingStage, stages.findIndex((s) => s.id === viewingStage.id)), content: viewingStage.content } : null}
          kind={shownStage && isPageStage(shownStage) ? 'page' : kind}
          pages={shownStage && isPageStage(shownStage) ? pagesFromDeckStages(stages) : undefined}
          onClose={() => setViewingStage(null)}
          deckImages={deckImages}
        />

        <ConfirmDeleteModal
          visible={pendingDelete !== null && editingId === null}
          message={deleteMessage}
          onConfirm={() => pendingDelete && handleDelete(pendingDelete)}
          onClose={() => setPendingDelete(null)}
        />
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  closeArea: { flex: 1 },
  sheet: {
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingTop: 12,
    paddingHorizontal: 16,
    paddingBottom: 16,
  },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 12 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 },
  title: { fontWeight: '700', flexShrink: 1 },
  // 説明ボックス（設定画面の syncInfoBox と同じ見た目：背景色は theme.colors.background＝
  // 土台の行と同じ色で、カードテーマにも追従する）。
  infoBox: { borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 12 },
  hint: { lineHeight: 20 },
  empty: { paddingVertical: 24, textAlign: 'center' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  rowContainer: { marginBottom: 8 },
  rowMain: { flex: 1, gap: 2 },
  rowTitleLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  badge: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4 },
  preview: { fontFamily: 'monospace' },
  rowBtn: { padding: 4 },
  rowCopy: { borderRadius: 4 },
  addBtn: {
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
    marginBottom: 8,
  },
});

/** J/K の止まり先として追加ボタンを指すキー（土台の id は generateId なので衝突しない） */
const ADD_KEY = '__add__';
