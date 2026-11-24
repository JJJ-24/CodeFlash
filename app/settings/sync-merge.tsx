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
import { InfoModal } from '@/components/InfoModal';
import { SettingsDetail } from '@/components/settings/SettingsDetail';
import { SettingsFocusGroup, SettingsFocusRow } from '@/components/settings/settingsFocus';
import { settingsStyles as styles } from '@/components/settings/styles';

import { type BackupDeckInfo, type BackupDiffCounts, inspectBackupReplace, listDecksInBackup, mergeDecksFromBackup } from '@/lib/sync/deckMerge';
import { syncErrorText } from '@/lib/sync/errorText';
import { conflictExpiresAt } from '@/lib/sync/localBackups';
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
  const [backup, setBackup] = useState<LocalBackup | null>(null);
  /** どの時点の一覧か（切り替えの途中に前の時点の一覧を出さない・選択を作り直す判定） */
  const [loaded, setLoaded] = useState<{ timestamp: number; decks: BackupDeckInfo[] } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pickerOpen, setPickerOpen] = useState(false);
  const [showSame, setShowSame] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [modal, setModal] = useState<ModalConfig | null>(null);
  const [processing, setProcessing] = useState(false);
  const deckSortOrder = useSettingsStore((s) => s.deckSortOrder);

  const decks = loaded && backup && loaded.timestamp === backup.timestamp ? loaded.decks : null;
  // ホームのデッキ並び順を反映（manual はバックアップ内の自然順を維持）
  const sortedDecks = useMemo(() => sortDecks(decks ?? [], deckSortOrder), [decks, deckSortOrder]);
  const diffDecks = useMemo(() => sortedDecks.filter(hasDiff), [sortedDecks]);
  const sameDecks = useMemo(() => sortedDecks.filter((d) => !hasDiff(d)), [sortedDecks]);
  const selectedDecks = diffDecks.filter((d) => selected.has(d.id));
  const allSelected = diffDecks.length > 0 && selectedDecks.length === diffDecks.length;

  /** 別枠（上書きされる前）をふつうの分に変える。時点は同じなので、一覧と選択はそのまま */
  async function release(target: LocalBackup) {
    const next = await releaseConflictBackup(target);
    setBackups((prev) => prev?.map((b) => (b.timestamp === target.timestamp ? next : b)) ?? prev);
    setBackup((prev) => (prev?.timestamp === target.timestamp ? next : prev));
  }

  function failLoad() {
    setModal({ kind: 'info', title: t('sync.restoreSectionTitle'), message: t('sync.mergeLoadError'), backOnClose: true });
  }

  const loadBackups = useEffectEvent(() => {
    listLocalBackups().then((list) => {
      setBackups(list);
      if (list.length === 0) return;
      // ⚠️ 指定の時点が無いときに別の時点を開かない＝上書きの直前だと思って違う時点を戻してしまう
      const target = ts ? list.find((b) => String(b.timestamp) === ts) : list[0];
      if (target) setBackup(target);
      else failLoad();
    }, () => { setBackups([]); });
  });
  useEffect(() => { loadBackups(); }, []);

  // 差分の読み込み：時点を切り替えたとき・データが変わったとき（取り込みの後・同期で入れ替わった後）
  const loadSeqRef = useRef(0);
  const loadDecks = useEffectEvent((target: LocalBackup) => {
    const seq = ++loadSeqRef.current;
    const keepSelection = loaded?.timestamp === target.timestamp;
    listDecksInBackup(db, target.path).then((list) => {
      if (seq !== loadSeqRef.current) return;
      setLoaded({ timestamp: target.timestamp, decks: list });
      setSelected((prev) => new Set(
        list.filter((d) => (keepSelection ? hasDiff(d) && prev.has(d.id) : selectedByDefault(d))).map((d) => d.id),
      ));
      // 068 決定 A：上書きされた分に戻せる差分が無くなった＝同期設定の行を消す（取り込みの後・すべて置き換えの後も通る）
      if (target.conflict && !list.some(holdsConflict)) void release(target);
    }, () => { if (seq === loadSeqRef.current) failLoad(); });
  });
  useEffect(() => {
    if (backup) loadDecks(backup);
  }, [backup, dataRevision]);

  function confirmDismiss() {
    if (!backup?.conflict || processing) return;
    const target = backup;
    setModal({
      kind: 'confirm',
      title: t('sync.overwrittenDismiss'),
      message: t('sync.overwrittenDismissMessage'),
      actions: [{
        label: t('sync.overwrittenDismiss'),
        onPress: () => {
          setModal(null);
          void releaseConflictBackup(target).then(() => router.back());
        },
      }],
    });
  }

  function selectBackup(b: LocalBackup) {
    setPickerOpen(false);
    if (b.timestamp === backup?.timestamp) return;
    setShowSame(false);
    setBackup(b);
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

  // 合計は一覧の行の足し算（別に数えない＝行と食い違わない）。ゴミ箱のデッキは既定では戻さないので入れない
  const totalLabels = diffText(
    (['sync.mergeDiffReview', 'sync.mergeDiffLog', 'sync.mergeDiffContent', 'sync.mergeDiffCard', 'sync.mergeDiffTag'] as const).map((key, i) => ({
      key,
      count: diffDecks.reduce((n, d) => (d.trash ? n : n + restorableItems(d)[i].count), 0),
    })),
  );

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
      await mergeDecksFromBackup(db, backup.path, ids, { restoreOrder });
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
      const diff = await inspectBackupReplace(db, target.path);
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
      const backedUp = await restoreFromLocalBackup(db, target.path);
      // 置き換える前の分が増え、古い分が消えている
      setBackups(await listLocalBackups().catch(() => backups));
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
  const multiple = (backups?.length ?? 0) > 1;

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

  function renderDeck(deck: BackupDeckInfo) {
    const isSelected = selected.has(deck.id);
    const labels = deckDiffLabels(deck);
    return (
      // 053 Phase 4・068 F：Space と Return＝選択/解除
      <SettingsFocusRow key={deck.id} variant="card" onActivate={() => toggleDeck(deck.id)} onToggle={() => toggleDeck(deck.id)}>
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
        {/* 復元する時点（複数あればタップで開いて切り替える） */}
        <SettingsFocusGroup style={[styles.card, { backgroundColor: theme.colors.surface }]} frame>
          <SettingsFocusRow onActivate={multiple ? () => setPickerOpen((v) => !v) : undefined}>
            <Pressable
              style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
              onPress={() => setPickerOpen((v) => !v)}
              disabled={!multiple}
              hitSlop={8}
            >
              <Text style={{ flex: 1, color: theme.colors.text, fontWeight: '600', fontSize: theme.fontSize.md }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                {t('sync.mergeBackupCaption', { datetime: formatDateTime(backup.timestamp) })}
              </Text>
              {multiple && (
                <Ionicons name={pickerOpen ? 'chevron-up' : 'chevron-down'} size={theme.fontSize.md} color={theme.colors.textSecondary} />
              )}
            </Pressable>
          </SettingsFocusRow>
          {pickerOpen && backups.map((b) => {
            const current = b.timestamp === backup.timestamp;
            return (
              <SettingsFocusRow key={b.name} onActivate={() => selectBackup(b)}>
                <Pressable
                  style={{
                    flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 8,
                    marginHorizontal: -8, paddingHorizontal: 8, paddingVertical: 6,
                    backgroundColor: current ? theme.colors.primaryLight : 'transparent',
                  }}
                  onPress={() => selectBackup(b)}
                >
                  <Text style={{ flex: 1, color: current ? theme.colors.primary : theme.colors.text, fontWeight: current ? '600' : '400', fontSize: theme.fontSize.md }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                    {formatDateTime(b.timestamp)}
                    {b.conflict && <Text style={{ color: FILTER_COLORS.due, fontSize: theme.fontSize.sm, fontWeight: '600' }}>{`  ${t('sync.overwrittenMark')}`}</Text>}
                  </Text>
                  {current && <Ionicons name="checkmark" size={18} color={theme.colors.primary} />}
                </Pressable>
              </SettingsFocusRow>
            );
          })}
          {backup.conflict && (
            <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
              <Text style={{ color: FILTER_COLORS.due, fontWeight: '600' }}>{t('sync.overwrittenMark')}</Text>
              {`  ${t('sync.overwrittenUntil', { until: formatDateTime(conflictExpiresAt(backup.timestamp)) })}`}
            </Text>
          )}
          {totalLabels.length > 0 && (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 10, rowGap: 2 }}>
              <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                {t('sync.mergeDiffLabel')}
              </Text>
              {totalLabels.map((label) => (
                <Text key={label} style={{ color: theme.colors.primary, fontSize: theme.fontSize.sm, fontWeight: '600' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                  {label}
                </Text>
              ))}
            </View>
          )}
        </SettingsFocusGroup>

        {decks === null ? (
          <View style={[styles.card, { backgroundColor: theme.colors.surface }]}>
            <ActivityIndicator color={theme.colors.primary} />
          </View>
        ) : decks.length === 0 ? (
          <EmptyState icon="albums-outline" title={t('sync.mergeEmpty')} />
        ) : (
          <>
            {diffDecks.length === 0 ? (
              <View style={{ paddingVertical: 16 }}>
                <Text style={[note, { textAlign: 'center' }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                  {t('sync.restoreNothing')}
                </Text>
              </View>
            ) : (
              <>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 }}>
                  <Text style={{ flexShrink: 1, color: theme.colors.textSecondary, fontWeight: '700', fontSize: theme.fontSize.md }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                    {t('sync.restoreDecksWithDiff', { count: diffDecks.length })}
                  </Text>
                  <Pressable onPress={() => setShowInfo((v) => !v)} hitSlop={8}>
                    <Ionicons
                      name={showInfo ? 'information-circle' : 'information-circle-outline'}
                      size={Math.max(theme.fontSize.lg, 20)}
                      color={theme.colors.textTertiary}
                    />
                  </Pressable>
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
                {diffDecks.map(renderDeck)}
              </>
            )}

            {sameDecks.length > 0 && (
              <SettingsFocusRow variant="card" onActivate={() => setShowSame((v) => !v)}>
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

            {diffDecks.length > 0 && (
              <SettingsFocusRow variant="button" style={{ marginTop: 8 }} onActivate={confirmMerge}>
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

        {/* すべて置き換え：相手の端末の作業も消えるので、控えめに一番下へ（差分が無くても、並び・タグの外し・削除は戻せる） */}
        {decks !== null && (
          <SettingsFocusRow variant="button" style={{ marginTop: 12 }} onActivate={() => { void confirmReplace(); }}>
            {/* 塗らない＝勧めている「追加・上書き」より目立たせない */}
            <Pressable
              style={[styles.syncPrimaryButton, { paddingVertical: 11, borderWidth: 1, borderColor: theme.colors.danger }]}
              onPress={() => { void confirmReplace(); }}
            >
              <Text style={[styles.syncPrimaryButtonText, { color: theme.colors.danger, fontSize: theme.fontSize.md, textAlign: 'center', flexShrink: 1 }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                {t('sync.restoreReplaceButton')}
              </Text>
            </Pressable>
          </SettingsFocusRow>
        )}

        {/* 戻さない：要らない人に7日間出続けないように（068 決定 A）。戻せる差分が残っている「上書きされる前」の分だけ */}
        {backup.conflict && diffDecks.length > 0 && (
          <SettingsFocusRow variant="card" style={{ marginTop: 4 }} onActivate={confirmDismiss}>
            <Pressable style={{ alignItems: 'center', paddingVertical: 10 }} onPress={confirmDismiss}>
              <Text style={{ color: theme.colors.textSecondary, fontWeight: '600', fontSize: theme.fontSize.md }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                {t('sync.overwrittenDismiss')}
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
        if (!direct && showInfo && diffDecks.length > 0) { setShowInfo(false); return; }
        router.back();
      }}
    >
      {renderBody()}
    </SettingsDetail>
  );
}
