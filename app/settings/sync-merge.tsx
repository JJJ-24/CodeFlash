import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { constants as KeyCommand } from 'react-native-key-command';

import { ConfirmModal, type ModalAction } from '@/components/ConfirmModal';
import { DeckIcon } from '@/components/DeckIcon';
import { EmptyState } from '@/components/EmptyState';
import { InfoContent } from '@/components/InfoContent';
import { InfoModal } from '@/components/InfoModal';
import { SettingsDetail } from '@/components/settings/SettingsDetail';
import { SettingsFocusRow } from '@/components/settings/settingsFocus';
import { settingsStyles as styles } from '@/components/settings/styles';

import { useLatestRef } from '@/hooks/useLatestRef';
import { type BackupDeckInfo, type BackupDiffCounts, inspectBackupReplace, listDecksInBackup, mergeDecksFromBackup } from '@/lib/sync/deckMerge';
import { syncErrorText } from '@/lib/sync/errorText';
import { type BackupKind, conflictExpiresAt } from '@/lib/sync/localBackups';
import { type LocalBackup, listLocalBackups, releaseConflictBackup, restoreFromLocalBackup, syncNow, syncNowManual, toSyncErrorCode } from '@/lib/sync/syncEngine';
import { sortDecks } from '@/lib/sortDecks';
import { FILTER_COLORS, useTheme, MAX_FONT_MULTIPLIER } from '@/lib/theme';
import { useSettingsStore } from '@/store/settings';
import { useSyncStore } from '@/store/sync';

type ModalConfig =
  | { kind: 'info'; title?: string; message: string; backOnClose?: boolean }
  | { kind: 'confirm'; title?: string; message: string; actions: ModalAction[] };

function formatDateTime(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** ISO 文字列（UTC）をローカルの「YYYY-MM-DD HH:MM」に整形する。 */
function formatReviewDateTime(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return formatDateTime(d.getTime());
}

/** 日時の右に出すラベル＝置き換わったきっかけ（068 Phase 5）。ふつうの同期はラベルなし */
const KIND_LABEL_KEYS: Record<BackupKind, string | null> = {
  auto: null,
  overwritten: 'sync.overwrittenMark',
  force: 'sync.forceDownload',
  replace: 'sync.restoreShort',
  done: 'sync.restoreKindDone',
};

type DiffItem = { count: number; key: string };

/**
 * 「このデッキを追加・上書きすると何が戻るか」の件数。
 * 最終学習・最終編集の日時は端末をまたいで比べられる絶対値だが、**戻す価値があるか**は
 * 読み取れない（並べ替えとタグは日時をまったく動かさないので、時刻上は差が無いのに
 * 中身は違う、が起こる）。そこで現データと突き合わせた件数を出す。
 * ⚠️ 並び順（diffOrder）は**追加・上書きでは戻らない**のでここには入れない（別行で出す）。
 */
function restorableItems(deck: BackupDeckInfo): DiffItem[] {
  return [
    { count: deck.diffNewerReviews, key: 'sync.mergeDiffReview' },
    { count: deck.diffNewLogs, key: 'sync.mergeDiffLog' },
    { count: deck.diffNewerContents, key: 'sync.mergeDiffContent' },
    { count: deck.diffNewCards, key: 'sync.mergeDiffCard' },
    { count: deck.diffNewTags, key: 'sync.mergeDiffTag' },
  ];
}

/** 追加・上書きで戻るものがあるか（並び順だけの違いは含めない） */
const hasRestorable = (deck: BackupDeckInfo) => deck.diffDeckSettings > 0 || restorableItems(deck).some((i) => i.count > 0);
/** 一覧の「差分のあるデッキ」に入れるか（並び順だけ違うデッキも入れる＝「並び順も戻す」で戻せる） */
const hasDiff = (deck: BackupDeckInfo) => hasRestorable(deck) || deck.diffOrder > 0;
/** 最初から選ぶか：並び順だけ違うデッキは既定では何も戻らない・ゴミ箱のデッキは相手が消したもの（068 ④） */
const selectedByDefault = (deck: BackupDeckInfo) => hasRestorable(deck) && !deck.trash;
/** 「上書きされたデータがあります」を残すか：ゴミ箱のデッキだけなら残さない（削除より後の作業があれば残す） */
const holdsConflict = (deck: BackupDeckInfo) => hasDiff(deck) && (!deck.trash || deck.trash.newer);

/**
 * 068：データ復元。自動バックアップの差分を見て、選んだデッキをまとめて追加・上書きする（029 のデッキ別の復元を
 * まとめて選べるようにし、「すべて置き換え」も同じ画面に置いた）。
 *
 * - `ts`＝開く時点（「データが更新されました」から＝上書きの直前のバックアップ）。無ければ最新の時点
 * - 差分のあるデッキは最初から全部選択（並び順だけ違うデッキ・今のゴミ箱にあるデッキは選ばない）
 * - 取り込みの後は画面に残って差分を数え直す。**外しておいたデッキを選び直さない**
 */
export default function SyncRestoreScreen() {
  const { t } = useTranslation();
  const theme = useTheme();
  const db = useSQLiteContext();
  const router = useRouter();
  const { ts } = useLocalSearchParams<{ ts?: string }>();
  const { enabled: syncEnabled, bumpDataRevision } = useSyncStore();
  const dataRevision = useSyncStore((s) => s.dataRevision);

  const [backups, setBackups] = useState<LocalBackup[] | null>(null);
  const [pointTs, setPointTs] = useState<number | null>(null);
  /** 時点ごとのデッキと差分（最初から全部の時点を数える＝068 Phase 5）。まだ数えていない時点は undefined */
  const [points, setPoints] = useState<Record<number, BackupDeckInfo[] | 'error' | undefined>>({});
  /** `selected` がどの時点のどの一覧に対するものか（選択を作り直す判定） */
  const [selectedFor, setSelectedFor] = useState<{ ts: number; decks: BackupDeckInfo[] } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showSame, setShowSame] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [showPointInfo, setShowPointInfo] = useState(false);
  const [modal, setModal] = useState<ModalConfig | null>(null);
  const [processing, setProcessing] = useState(false);
  const deckSortOrder = useSettingsStore((s) => s.deckSortOrder);

  const backup = backups?.find((b) => b.timestamp === pointTs) ?? null;
  const point = pointTs === null ? undefined : points[pointTs];
  const decks = point === undefined || point === 'error' ? null : point;
  // 時点を切り替えた＝選択を作り直す／同じ時点を数え直した＝残っている差分のうち、選んでいたものだけ残す
  if (decks && pointTs !== null && (selectedFor?.ts !== pointTs || selectedFor.decks !== decks)) {
    const keep = selectedFor?.ts === pointTs;
    setSelectedFor({ ts: pointTs, decks });
    setSelected((prev) => new Set(
      decks.filter((d) => (keep ? hasDiff(d) && prev.has(d.id) : selectedByDefault(d))).map((d) => d.id),
    ));
  }
  // ホームのデッキ並び順を反映（manual はバックアップ内の自然順を維持）
  const sortedDecks = useMemo(() => sortDecks(decks ?? [], deckSortOrder), [decks, deckSortOrder]);
  const diffDecks = useMemo(() => sortedDecks.filter(hasDiff), [sortedDecks]);
  const sameDecks = useMemo(() => sortedDecks.filter((d) => !hasDiff(d)), [sortedDecks]);
  const selectedDecks = diffDecks.filter((d) => selected.has(d.id));
  const allSelected = diffDecks.length > 0 && selectedDecks.length === diffDecks.length;

  function failLoad(backOnClose: boolean) {
    setModal({ kind: 'info', title: t('sync.restoreSectionTitle'), message: t('sync.mergeLoadError'), backOnClose });
  }

  /**
   * その時点のファイルを**今の**一覧から探す（無ければ null）。
   * ⚠️ 覚えておいたパスを使わない＝同期の後の掃除で消える・「対応済み」で名前が変わることがあり、ATTACH は
   * 無いファイルを指すと空のファイルを作る（＝中身の無い時点が増える）。
   */
  function findBackup(timestamp: number): Promise<LocalBackup | null> {
    return listLocalBackups().then((list) => list.find((b) => b.timestamp === timestamp) ?? null);
  }

  /** 別枠（上書きあり）をふつうの分（対応済み）に変える。時点は同じなので、一覧と選択はそのまま */
  async function release(target: LocalBackup) {
    const next = await releaseConflictBackup(target);
    setBackups((prev) => prev?.map((b) => (b.timestamp === target.timestamp ? next : b)) ?? prev);
  }

  // 時点の一覧と差分の読み込み：画面を開いたとき・データが変わったとき（取り込みの後・同期で入れ替わった後）。
  // 選んでいる時点から1つずつ順番に数える。⚠️ 前の読み込みが途中なら、それが今の1つを終えてから始める
  //（名前の変更と重ならないように）。古い読み込みは番号を見て次へ進まない。
  const pointTsRef = useLatestRef(pointTs);
  const loadSeqRef = useRef(0);
  const loadChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const loadPoint = useEffectEvent((timestamp: number, seq: number): Promise<unknown> => {
    if (seq !== loadSeqRef.current) return Promise.resolve();
    return findBackup(timestamp).then((target) => {
      if (!target) return;
      return listDecksInBackup(db, target.path).then((list) => {
        if (seq !== loadSeqRef.current) return;
        setPoints((prev) => ({ ...prev, [timestamp]: list }));
        // 068 決定 A：上書きされた分に戻せる差分が無くなった＝同期設定の行を消す（取り込みの後・すべて置き換えの後も通る）
        if (target.kind === 'overwritten' && !list.some(holdsConflict)) return release(target);
      });
    }).catch(() => {
      if (seq !== loadSeqRef.current) return;
      setPoints((prev) => ({ ...prev, [timestamp]: 'error' }));
      if (timestamp === pointTsRef.current) failLoad(true);
    });
  });
  const loadAll = useEffectEvent(() => {
    const seq = ++loadSeqRef.current;
    loadChainRef.current = loadChainRef.current.then(listLocalBackups).then((list) => {
      if (seq !== loadSeqRef.current) return;
      setBackups(list);
      if (list.length === 0) return;
      const has = (timestamp: number | null) => list.some((b) => b.timestamp === timestamp);
      let current = pointTsRef.current;
      if (current === null) {
        // ⚠️ 指定の時点が無いときに別の時点を開かない＝上書きの直前だと思って違う時点を戻してしまう
        current = ts ? Number(ts) : list[0].timestamp;
        if (!has(current)) { failLoad(true); return; }
        setPointTs(current);
      } else if (!has(current)) {
        // 開いている間に、同期の後の掃除で消えた
        current = list[0].timestamp;
        setPointTs(current);
      }
      const order = [current, ...list.map((b) => b.timestamp).filter((timestamp) => timestamp !== current)];
      return order.reduce<Promise<unknown>>((p, timestamp) => p.then(() => loadPoint(timestamp, seq)), Promise.resolve());
    }).catch(() => { setBackups((prev) => prev ?? []); });
  });
  useEffect(() => { loadAll(); }, [dataRevision]);

  function confirmDismiss() {
    if (backup?.kind !== 'overwritten' || processing) return;
    const target = backup;
    setModal({
      kind: 'confirm',
      title: t('sync.overwrittenDismiss'),
      message: t('sync.overwrittenDismissMessage'),
      actions: [{
        label: t('sync.overwrittenDismiss'),
        onPress: () => {
          setModal(null);
          void findBackup(target.timestamp).then((b) => (b ? releaseConflictBackup(b) : null)).then(() => router.back());
        },
      }],
    });
  }

  function selectBackup(b: LocalBackup) {
    if (b.timestamp === pointTs) return;
    if (points[b.timestamp] === 'error') { failLoad(false); return; }
    setShowSame(false);
    setPointTs(b.timestamp);
  }

  function toggleDeck(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  function toggleAll() {
    setSelected(allSelected ? new Set() : new Set(diffDecks.map((d) => d.id)));
  }

  function diffText(items: DiffItem[]): string[] {
    return items.filter((i) => i.count > 0).map((i) => t(i.key, { count: i.count }));
  }

  function deckDiffLabels(deck: BackupDeckInfo): string[] {
    const labels = diffText(restorableItems(deck));
    // デッキ自身（名前・アイコン・土台・読み上げ）は件数ではなく有無だけを示す
    if (deck.diffDeckSettings > 0) labels.push(t('sync.mergeDiffDeckSettings'));
    return labels;
  }

  /**
   * 時点の「戻せる差分」。合計は一覧の行の足し算（別に数えない＝行と食い違わない）。ゴミ箱のデッキは既定では
   * 戻さないので入れない。既定で戻るものが無ければ、残る違い（並び順・ゴミ箱のデッキ）か「なし」を淡く出す
   * ＝「なし」なのに下に「差分あり」がある、にしない。
   */
  function pointDiff(list: BackupDeckInfo[]): { labels: string[]; muted: boolean } {
    const diffs = list.filter(hasDiff);
    const labels = diffText(
      (['sync.mergeDiffReview', 'sync.mergeDiffLog', 'sync.mergeDiffContent', 'sync.mergeDiffCard', 'sync.mergeDiffTag'] as const).map((key, i) => ({
        key,
        count: diffs.reduce((n, d) => (d.trash ? n : n + restorableItems(d)[i].count), 0),
      })),
    );
    if (diffs.some((d) => !d.trash && d.diffDeckSettings > 0)) labels.push(t('sync.mergeDiffDeckSettings'));
    if (labels.length > 0) return { labels, muted: false };
    const order = diffs.reduce((n, d) => n + (d.trash ? 0 : d.diffOrder), 0);
    if (order > 0) return { labels: [t('sync.mergeDiffOrder', { count: order })], muted: true };
    return { labels: [t(diffs.some((d) => d.trash) ? 'sync.restoreInTrash' : 'sync.restoreDiffEmpty')], muted: true };
  }

  function confirmMerge() {
    if (selectedDecks.length === 0) return;
    const restorable = selectedDecks.some(hasRestorable);
    const orderDiff = selectedDecks.some((d) => d.diffOrder > 0);
    const trashCount = selectedDecks.filter((d) => d.trash).length;
    // 既定（塗り）は加算の追加・上書き。並び順の復元は**この端末の現在の並びを上書きする**のでゴーストの副次選択肢。
    // ⚠️ 並び順だけ違うデッキしか選んでいないときは、押しても何も戻らない「追加・上書き」を出さない
    const actions: ModalAction[] = [];
    if (restorable) actions.push({ label: t('sync.mergeConfirm'), onPress: () => doMerge(false) });
    if (orderDiff) actions.push({ label: t('sync.mergeConfirmOrder'), secondary: restorable, onPress: () => doMerge(true) });
    setModal({
      kind: 'confirm',
      title: t('sync.restoreSectionTitle'),
      message:
        t('sync.mergeConfirmMessage', { count: selectedDecks.length }) +
        (trashCount > 0 ? `\n\n${t('sync.mergeConfirmTrashNote', { count: trashCount })}` : '') +
        (orderDiff ? `\n\n${t('sync.mergeConfirmOrderNote')}` : ''),
      actions,
    });
  }

  async function doMerge(restoreOrder: boolean) {
    if (!backup) return;
    const ids = selectedDecks.map((d) => d.id);
    setModal(null);
    setProcessing(true);
    try {
      const target = await findBackup(backup.timestamp);
      if (!target) { failLoad(false); return; }
      await mergeDecksFromBackup(db, target.path, ids, { restoreOrder });
      // フォーカス中の学習/統計/ホーム/カード一覧へ即反映（この画面の差分も数え直す）。
      bumpDataRevision();
      // マージで localVersion が進むので、同期が有効なら相手端末へも反映する。
      if (syncEnabled) {
        try { await syncNow(db, 'auto'); } catch { /* 反映失敗は致命的でない。次回同期で再試行 */ }
      }
      setModal({ kind: 'info', title: t('sync.restoreSectionTitle'), message: t('sync.mergeSuccess', { count: ids.length }) });
    } catch (e) {
      setModal({ kind: 'info', title: t('sync.syncError'), message: syncErrorText(toSyncErrorCode(e), t) });
    } finally {
      setProcessing(false);
    }
  }

  // ---- すべて置き換え ----

  function replaceCountLabels(c: BackupDiffCounts): string[] {
    return diffText([
      { count: c.decks, key: 'sync.mergeDiffDecks' },
      { count: c.cards, key: 'sync.mergeDiffCard' },
      { count: c.contents, key: 'sync.mergeDiffContent' },
      { count: c.reviews, key: 'sync.mergeDiffReview' },
      { count: c.logs, key: 'sync.mergeDiffLog' },
      { count: c.tags, key: 'sync.mergeDiffTag' },
    ]);
  }

  /**
   * 置き換えの確認文に差分を挟む。**破壊的な操作なので「失うもの」が主役**
   * （日時だけでは何が消えるか分からないまま実行することになる）。
   * 差分が出せなかった場合（古いバックアップ・読み取り失敗）は黙って日時だけに戻す
   * ＝復元そのものは実行できるべきなので、ここで操作を止めない。
   */
  async function buildReplaceDiffText(target: LocalBackup): Promise<string> {
    try {
      const file = await findBackup(target.timestamp);
      if (!file) return '';
      const diff = await inspectBackupReplace(db, file.path);
      const restore = replaceCountLabels(diff.restore);
      const lose = replaceCountLabels(diff.lose);
      if (restore.length === 0 && lose.length === 0) return `\n\n${t('sync.restoreDiffNone')}`;
      const sep = t('sync.diffSeparator');
      const lines: string[] = [];
      if (restore.length > 0) lines.push(t('sync.restoreDiffRestore', { items: restore.join(sep) }));
      if (lose.length > 0) lines.push(t('sync.restoreDiffLose', { items: lose.join(sep) }));
      return `\n\n${lines.join('\n')}\n${t('sync.restoreDiffNote')}`;
    } catch {
      return '';
    }
  }

  async function confirmReplace() {
    if (!backup || processing) return;
    const target = backup;
    const text = await buildReplaceDiffText(target);
    setModal({
      kind: 'confirm',
      title: t('sync.restoreShort'),
      message: t('sync.restoreConfirmMessage', { datetime: formatDateTime(target.timestamp) }) + text + `\n\n${t('sync.restoreConfirmTail')}`,
      actions: [{ label: t('sync.restoreConfirm'), destructive: true, onPress: () => doReplace(target) }],
    });
  }

  async function doReplace(target: LocalBackup) {
    setModal(null);
    setProcessing(true);
    try {
      const file = await findBackup(target.timestamp);
      if (!file) { failLoad(false); return; }
      const backedUp = await restoreFromLocalBackup(db, file.path);
      // 時点の一覧も読み直す（置き換える前の分が増え、古い分が消えている）
      bumpDataRevision();
      if (syncEnabled) {
        try { await syncNowManual(db, 'auto'); } catch { /* 反映失敗は致命的でない。次回同期で再試行 */ }
      }
      setModal({ kind: 'info', title: t('sync.restoreShort'), message: t('sync.restoreSuccess') + (backedUp ? `\n\n${t('sync.restoreSuccessBackup')}` : '') });
    } catch (e) {
      setModal({ kind: 'info', title: t('sync.syncError'), message: syncErrorText(toSyncErrorCode(e), t) });
    } finally {
      setProcessing(false);
    }
  }

  function onModalClose() {
    const backOnClose = modal?.kind === 'info' && modal.backOnClose;
    setModal(null);
    if (backOnClose) router.back();
  }

  const overlay = (
    <>
      {processing && (
        <View
          style={{ ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.35)' }}
          onStartShouldSetResponder={() => true}
          onMoveShouldSetResponder={() => true}
        >
          <View style={{ backgroundColor: theme.colors.surface, paddingVertical: 24, paddingHorizontal: 32, borderRadius: 16, alignItems: 'center' }}>
            <ActivityIndicator color={theme.colors.primary} size="large" />
            <Text style={{ marginTop: 12, color: theme.colors.text, fontSize: theme.fontSize.md }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
              {t('sync.mergeProcessing')}
            </Text>
          </View>
        </View>
      )}
      {modal?.kind === 'info' && (
        <InfoModal visible title={modal.title} message={modal.message} onClose={onModalClose} />
      )}
      {modal?.kind === 'confirm' && (
        <ConfirmModal
          visible
          title={modal.title}
          message={modal.message}
          actions={modal.actions}
          onClose={() => setModal(null)}
        />
      )}
    </>
  );

  const shortcutSections = [
    { title: t('shortcut.catFocus'), items: [
      { key: 'J / K', descKey: 'shortcut.focusNextPrev' },
      { key: '⇧J / ⇧K', descKey: 'shortcut.sectionNextPrev' },
      { key: 'Space', descKey: 'shortcut.toggleCheck' },
      { key: 'Return', descKey: 'shortcut.settingActivateMerge' },
    ] },
    { title: t('shortcut.catNavigate'), items: [
      { key: 'B', descKey: 'shortcut.back' },
    ] },
    { title: t('shortcut.catOther'), items: [
      { key: 'A', descKey: 'shortcut.selectAll' },
      { key: 'ESC', descKey: 'shortcut.escCloseWindow' },
      { key: '?', descKey: 'shortcut.showShortcuts' },
    ] },
  ];

  const note = { color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, lineHeight: theme.fontSize.sm * 1.45 };
  const infoIcon = (open: boolean, toggle: () => void) => (
    <Pressable onPress={toggle} hitSlop={8}>
      <Ionicons
        name={open ? 'information-circle' : 'information-circle-outline'}
        size={Math.max(theme.fontSize.lg, 20)}
        color={theme.colors.textTertiary}
      />
    </Pressable>
  );
  const sectionTitle = { flexShrink: 1, color: theme.colors.textSecondary, fontWeight: '700', fontSize: theme.fontSize.md } as const;

  /** 今のゴミ箱にあるデッキ／戻さないカードの枚数（068 ④） */
  function renderTrash(deck: BackupDeckInfo) {
    const texts = [
      ...(deck.trash ? [t('sync.restoreInTrash')] : []),
      ...(deck.trashedCards > 0 ? [t('sync.restoreTrashedCards', { count: deck.trashedCards })] : []),
    ];
    return texts.map((text) => (
      <View key={text} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        <Ionicons name="trash-outline" size={theme.fontSize.sm} color={theme.colors.textSecondary} />
        <Text style={{ flexShrink: 1, color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
          {text}
        </Text>
      </View>
    ));
  }

  function renderDates(deck: BackupDeckInfo) {
    return (
      <View style={{ marginTop: 2 }}>
        {[
          deck.lastReviewDate
            ? t('sync.mergeLastReview', { date: formatReviewDateTime(deck.lastReviewDate) })
            : t('sync.mergeNeverStudied'),
          ...(deck.lastUpdatedAt ? [t('sync.mergeLastUpdated', { date: formatReviewDateTime(deck.lastUpdatedAt) })] : []),
        ].map((text) => (
          <Text key={text} style={{ color: theme.colors.textTertiary, fontSize: theme.fontSize.xs }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
            {text}
          </Text>
        ))}
      </View>
    );
  }

  function renderDeck(deck: BackupDeckInfo, section: boolean) {
    const isSelected = selected.has(deck.id);
    const labels = deckDiffLabels(deck);
    return (
      // 053 Phase 4・068 F：Space と Return＝選択/解除
      <SettingsFocusRow key={deck.id} variant="card" section={section} onActivate={() => toggleDeck(deck.id)} onToggle={() => toggleDeck(deck.id)}>
        <Pressable
          style={[styles.card, { backgroundColor: isSelected ? theme.colors.selectedRow : theme.colors.surface }]}
          onPress={() => toggleDeck(deck.id)}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: isSelected }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Ionicons
              name={isSelected ? 'checkmark-circle' : 'ellipse-outline'}
              size={22}
              color={isSelected ? theme.colors.primary : theme.colors.textTertiary}
            />
            <View style={{ flex: 1, gap: 2 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                {deck.iconName && <DeckIcon iconName={deck.iconName} colorHex={deck.colorHex} />}
                <Text style={{ flex: 1, fontWeight: '600', color: theme.colors.text, fontSize: theme.fontSize.md }} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                  {deck.name}
                </Text>
                <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                  {t('sync.mergeDeckCount', { count: deck.cardCount })}
                </Text>
              </View>
              {renderTrash(deck)}
              {/* 現データとの差分。戻せるものだけを並べ、並び順は既定では戻らないので別行にする。 */}
              {labels.length > 0 && (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 10, rowGap: 2, marginTop: 2 }}>
                  {labels.map((label) => (
                    <Text key={label} style={{ color: theme.colors.primary, fontSize: theme.fontSize.sm, fontWeight: '600' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                      {label}
                    </Text>
                  ))}
                </View>
              )}
              {deck.diffOrder > 0 && (
                <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                  {t('sync.mergeDiffOrder', { count: deck.diffOrder })}
                </Text>
              )}
              {renderDates(deck)}
            </View>
          </View>
        </Pressable>
      </SettingsFocusRow>
    );
  }

  /**
   * 復元時点のカード（日時・きっかけのラベル・戻せる差分・上書きありなら保管の日時）。
   * ⚠️ 選んでも高さを変えない＝差分も保管の日時も最初から出し、チェックマークの場所も空けておく（下の一覧が動かない）。
   */
  function renderPoint(b: LocalBackup, current: boolean) {
    const labelKey = KIND_LABEL_KEYS[b.kind];
    const detail = { color: theme.colors.textSecondary, fontSize: theme.fontSize.sm };
    const list = points[b.timestamp];
    const diff = Array.isArray(list) ? pointDiff(list) : { labels: [list === 'error' ? '—' : '…'], muted: true };
    return (
      <Pressable
        style={[styles.card, { backgroundColor: current ? theme.colors.selectedRow : theme.colors.surface, paddingVertical: 10 }]}
        onPress={() => selectBackup(b)}
        accessibilityRole="radio"
        accessibilityState={{ checked: current }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View style={{ flex: 1, gap: 2 }}>
            {/* 文字サイズが大きい・言葉が長い言語ではラベルを次の行へ送る */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 10 }}>
              {/* 数字の幅をそろえる＝カードごとにラベルの位置がずれない */}
              <Text style={{ color: current ? theme.colors.primary : theme.colors.text, fontWeight: current ? '600' : '400', fontSize: theme.fontSize.md, fontVariant: ['tabular-nums'] }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                {formatDateTime(b.timestamp)}
              </Text>
              {labelKey && (
                <Text
                  style={{
                    fontSize: theme.fontSize.sm,
                    color: b.kind === 'overwritten' ? FILTER_COLORS.due : theme.colors.textSecondary,
                    fontWeight: b.kind === 'overwritten' ? '600' : '400',
                  }}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
                >
                  {t(labelKey)}
                </Text>
              )}
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 10, rowGap: 2 }}>
              <Text style={detail} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                {t('sync.mergeDiffLabel')}
              </Text>
              {diff.labels.map((label) => (
                <Text key={label} style={diff.muted ? detail : { ...detail, color: theme.colors.primary, fontWeight: '600' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                  {label}
                </Text>
              ))}
            </View>
            {b.kind === 'overwritten' && (
              <Text style={detail} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                {t('sync.overwrittenUntil', { until: formatDateTime(conflictExpiresAt(b.timestamp)) })}
              </Text>
            )}
          </View>
          <Ionicons name="checkmark" size={22} color={theme.colors.primary} style={{ opacity: current ? 1 : 0 }} />
        </View>
      </Pressable>
    );
  }

  function renderBody() {
    if (backups === null || (backups.length > 0 && !backup)) {
      return (
        <View style={[styles.card, { backgroundColor: theme.colors.surface }]}>
          <ActivityIndicator color={theme.colors.primary} />
        </View>
      );
    }
    if (backups.length === 0 || !backup) {
      return <EmptyState icon="archive-outline" title={t('sync.restoreNone')} />;
    }
    return (
      <>
        {/* 復元時点：折りたたまずに全部並べ、どの時点に戻すものがあるかを見比べられるようにする（068 Phase 5） */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text style={sectionTitle} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
            {t('sync.restorePoints')}
          </Text>
          {infoIcon(showPointInfo, () => setShowPointInfo((v) => !v))}
        </View>
        {showPointInfo && (
          <View style={[styles.syncInfoBox, { backgroundColor: theme.colors.surface }]}>
            <InfoContent text={t('sync.restorePointsInfo')} />
          </View>
        )}
        {backups.map((b, i) => (
          <SettingsFocusRow key={b.timestamp} variant="card" section={i === 0} onActivate={() => selectBackup(b)}>
            {renderPoint(b, b.timestamp === backup.timestamp)}
          </SettingsFocusRow>
        ))}

        {decks === null ? (
          <View style={[styles.card, { backgroundColor: theme.colors.surface }]}>
            <ActivityIndicator color={theme.colors.primary} />
          </View>
        ) : decks.length === 0 ? (
          <EmptyState icon="albums-outline" title={t('sync.mergeEmpty')} />
        ) : (
          <>
            {diffDecks.length > 0 && (
              <>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 }}>
                  <Text style={sectionTitle} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                    {t('sync.restoreDecksWithDiff', { count: diffDecks.length })}
                  </Text>
                  {infoIcon(showInfo, () => setShowInfo((v) => !v))}
                  <View style={{ flex: 1 }} />
                  <Pressable onPress={toggleAll} hitSlop={8}>
                    <Text style={{ color: theme.colors.primary, fontWeight: '600', fontSize: theme.fontSize.sm }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                      {allSelected ? t('sync.restoreDeselectAll') : t('sync.restoreSelectAll')}
                    </Text>
                  </Pressable>
                </View>
                {showInfo && (
                  <View style={[styles.syncInfoBox, { backgroundColor: theme.colors.surface, gap: 8 }]}>
                    <Text style={note} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                      {t('sync.mergeInfo')}
                    </Text>
                    {/* 並び順の差分があるデッキが1つでもあるときだけ、戻せない理由と代わりの手段を出す */}
                    {diffDecks.some((d) => d.diffOrder > 0) && (
                      <Text style={note} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                        {t('sync.mergeDiffOrderNote')}
                      </Text>
                    )}
                    {sortedDecks.some((d) => d.trash || d.trashedCards > 0) && (
                      <Text style={note} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                        {t('sync.restoreTrashNote')}
                      </Text>
                    )}
                  </View>
                )}
                {diffDecks.map((deck, i) => renderDeck(deck, i === 0))}
              </>
            )}

            {sameDecks.length > 0 && (
              <SettingsFocusRow variant="card" section onActivate={() => setShowSame((v) => !v)}>
                <Pressable style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 8 }} onPress={() => setShowSame((v) => !v)} hitSlop={4}>
                  <Ionicons name={showSame ? 'chevron-down' : 'chevron-forward'} size={theme.fontSize.md} color={theme.colors.textSecondary} />
                  <Text style={{ color: theme.colors.textSecondary, fontWeight: '600', fontSize: theme.fontSize.sm }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                    {t('sync.restoreDecksNoDiff', { count: sameDecks.length })}
                  </Text>
                </Pressable>
              </SettingsFocusRow>
            )}
            {showSame && sameDecks.length > 0 && (
              <View style={[styles.card, { backgroundColor: theme.colors.surface }]}>
                {sameDecks.map((deck) => (
                  <View key={deck.id} style={{ gap: 2 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      {deck.iconName && <DeckIcon iconName={deck.iconName} colorHex={deck.colorHex} />}
                      <Text style={{ flex: 1, color: theme.colors.textSecondary, fontSize: theme.fontSize.md }} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                        {deck.name}
                      </Text>
                      <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                        {t('sync.mergeDeckCount', { count: deck.cardCount })}
                      </Text>
                    </View>
                    {renderTrash(deck)}
                    {renderDates(deck)}
                  </View>
                ))}
              </View>
            )}

            {/* ⇧J/⇧K：ボタンは1つのまとまり＝先頭のボタンだけが行き先（残りは J で送る） */}
            {diffDecks.length > 0 && (
              <SettingsFocusRow variant="button" section style={{ marginTop: 8 }} onActivate={confirmMerge}>
                <Pressable
                  style={[styles.syncPrimaryButton, { backgroundColor: theme.colors.primary, opacity: selectedDecks.length === 0 ? 0.4 : 1 }]}
                  onPress={confirmMerge}
                  disabled={selectedDecks.length === 0}
                >
                  <Text style={[styles.syncPrimaryButtonText, { fontSize: theme.fontSize.md, textAlign: 'center', flexShrink: 1 }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                    {t('sync.restoreMergeButton', { count: selectedDecks.length })}
                  </Text>
                </Pressable>
              </SettingsFocusRow>
            )}
          </>
        )}

        {/* 戻さない：要らない人に7日間出続けないように（068 決定 A）。戻せる差分が残っている「上書きあり」の分だけ */}
        {backup.kind === 'overwritten' && diffDecks.length > 0 && (
          <SettingsFocusRow variant="button" style={{ marginTop: 12 }} onActivate={confirmDismiss}>
            <Pressable
              style={[styles.syncPrimaryButton, { paddingVertical: 11, borderWidth: 1, backgroundColor: theme.colors.surface, borderColor: theme.colors.textTertiary }]}
              onPress={confirmDismiss}
            >
              <Text style={[styles.syncPrimaryButtonText, { color: theme.colors.textSecondary, fontSize: theme.fontSize.md, textAlign: 'center', flexShrink: 1 }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                {t('sync.overwrittenDismiss')}
              </Text>
            </Pressable>
          </SettingsFocusRow>
        )}

        {/* すべて置き換え：相手の端末の作業も消えるので、控えめに一番下へ（差分が無くても、並び・タグの外し・削除は戻せる） */}
        {decks !== null && (
          <SettingsFocusRow variant="button" section={diffDecks.length === 0} style={{ marginTop: 12 }} onActivate={() => { void confirmReplace(); }}>
            {/* 色で塗らない＝勧めている「追加・上書き」より目立たせない */}
            <Pressable
              style={[styles.syncPrimaryButton, { paddingVertical: 11, borderWidth: 1, backgroundColor: theme.colors.surface, borderColor: theme.colors.danger }]}
              onPress={() => { void confirmReplace(); }}
            >
              <Text style={[styles.syncPrimaryButtonText, { color: theme.colors.danger, fontSize: theme.fontSize.md, textAlign: 'center', flexShrink: 1 }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                {t('sync.restoreShort')}
              </Text>
            </Pressable>
          </SettingsFocusRow>
        )}
      </>
    );
  }

  return (
    <SettingsDetail
      title={t('sync.restoreSectionTitle')}
      overlay={overlay}
      shortcuts={shortcutSections}
      // 処理中は背後の項目操作を止める（ダイアログ＝アラートは表示中にキーを独占する＝054）
      blockNav={processing}
      extraKeys={[
        { input: 'a', handler: toggleAll },
        { input: 'a', modifierFlags: KeyCommand.keyModifierCommand, handler: toggleAll },
      ]}
      onBack={(direct) => {
        if (processing) return;
        if (!direct && (showPointInfo || (showInfo && diffDecks.length > 0))) { setShowPointInfo(false); setShowInfo(false); return; }
        router.back();
      }}
    >
      {renderBody()}
    </SettingsDetail>
  );
}
