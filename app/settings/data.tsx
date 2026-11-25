import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import { useFocusEffect, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';

import { ConfirmModal, type ModalAction } from '@/components/ConfirmModal';
import { DeckPickerModal } from '@/components/DeckPickerModal';
import { InfoContent } from '@/components/InfoContent';
import { InfoModal } from '@/components/InfoModal';
import { SettingsDetail } from '@/components/settings/SettingsDetail';
import { SettingsFocusGroup, SettingsFocusRow } from '@/components/settings/settingsFocus';
import { settingsStyles as styles } from '@/components/settings/styles';

import { createDeck, getAllDecks } from '@/lib/database/decks';
import { getAllTags } from '@/lib/database/tags';
import { countTrash } from '@/lib/database/trash';
import { estimateExportSize, exportDatabase } from '@/lib/export';
import { importDatabase } from '@/lib/import';
import { rescheduleNotifications } from '@/lib/settingsSync';
import { exportDeckToTsv, hasTsvExportLoss, importTsv, inspectTsvExport, inspectTsvImport, pickTsvFile, type TsvExportLoss } from '@/lib/tsv';
import { useTheme, MAX_FONT_MULTIPLIER } from '@/lib/theme';
import { useDeckStore } from '@/store/decks';
import { useTagStore } from '@/store/tags';
import type { Deck } from '@/types';

type ModalConfig =
  | { kind: 'info'; title?: string; message: string }
  | { kind: 'confirm'; title?: string; message: string; actions: ModalAction[] };

type DataRowSpec = { title: string; info: string; onPress: () => void; showInfo: boolean; setShowInfo: (v: boolean) => void };

/**
 * データ管理の1行（タイトル＋ⓘ＋›、ⓘ の説明は行の中）。
 * ⚠️ 062：かつては画面の中の関数（renderRow）をレンダー中に呼んでいた＝ハンドラを関数に渡す形で React Compiler の
 *    lint〈refs〉の誤検知になった。コンポーネントにしても View の並びは同じ（SettingsFocusGroup の直接の子のまま）
 */
function DataRow({ row }: { row: DataRowSpec }) {
  const theme = useTheme();
  return (
    <SettingsFocusGroup>
      <SettingsFocusRow onActivate={row.onPress}>
      <Pressable style={styles.dataRow} onPress={row.onPress}>
        <Text style={[styles.dataRowTitle, { color: theme.colors.text, fontSize: theme.fontSize.md, flexShrink: 1 }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>{row.title}</Text>
        <Pressable onPress={() => row.setShowInfo(!row.showInfo)} hitSlop={8}>
          <Ionicons
            name={row.showInfo ? 'information-circle' : 'information-circle-outline'}
            size={Math.max(theme.fontSize.lg, 20)}
            color={theme.colors.textTertiary}
          />
        </Pressable>
        <View style={{ flex: 1 }} />
        <Ionicons name="chevron-forward" size={theme.fontSize.lg} color={theme.colors.iconSubtle} />
      </Pressable>
      {/* 説明は行の中＝青枠が説明ごと囲む（行のあいだに区切り線しか無いので、青枠を区切り線まで広げるため） */}
      {row.showInfo && (
        <View style={[styles.syncInfoBox, { backgroundColor: theme.colors.background }]}>
          <InfoContent text={row.info} />
        </View>
      )}
      </SettingsFocusRow>
    </SettingsFocusGroup>
  );
}

/**
 * 067：アーカイブ・ゴミ箱へ進む行（タイトル＋件数＋›）。説明はそれぞれの画面の ⓘ にあるのでここには持たない。
 * 件数は中身があるときだけ出す（開かなくても何か入っているか分かる）。
 */
function NavRow({ title, count, onPress }: { title: string; count: number; onPress: () => void }) {
  const theme = useTheme();
  return (
    <SettingsFocusGroup>
      <SettingsFocusRow onActivate={onPress}>
        <Pressable style={styles.dataRow} onPress={onPress}>
          <Text style={[styles.dataRowTitle, { color: theme.colors.text, fontSize: theme.fontSize.md, flexShrink: 1 }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>{title}</Text>
          <View style={{ flex: 1 }} />
          {count > 0 && (
            <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.md }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>{count}</Text>
          )}
          <Ionicons name="chevron-forward" size={theme.fontSize.lg} color={theme.colors.iconSubtle} />
        </Pressable>
      </SettingsFocusRow>
    </SettingsFocusGroup>
  );
}

export default function DataSettingsScreen() {
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const db = useSQLiteContext();
  const { decks, setDecks, addDeck } = useDeckStore();
  const { setTags } = useTagStore();
  const [loading, setLoading] = useState(false);
  const [modal, setModal] = useState<ModalConfig | null>(null);
  const [tsvDeckPickerVisible, setTsvDeckPickerVisible] = useState(false);
  const [tsvAction, setTsvAction] = useState<'export' | 'import' | null>(null);
  const pendingTsvUriRef = useRef<string | null>(null);

  const tsvProcessingRef = useRef(false);

  // 067：アーカイブ・ゴミ箱の件数（戻ってくるたびに数え直す＝その画面で解除・戻した結果を反映）
  const [archiveCount, setArchiveCount] = useState(0);
  const [trashCount, setTrashCount] = useState(0);
  useFocusEffect(
    useCallback(() => {
      db.getFirstAsync<{ n: number }>(
        'SELECT (SELECT COUNT(*) FROM decks WHERE archived = 1) + (SELECT COUNT(*) FROM cards WHERE archived = 1) AS n'
      )
        .then((r) => setArchiveCount(r?.n ?? 0))
        .catch(() => {});
      countTrash(db)
        .then((c) => setTrashCount(c.decks + c.cards))
        .catch(() => {});
    }, [db])
  );

  async function doExport(includeImages: boolean) {
    try {
      setLoading(true);
      await exportDatabase(db, includeImages);
    } catch {
      setModal({ kind: 'info', message: t('dataManagement.exportError') });
    } finally {
      setLoading(false);
    }
  }

  async function doExportWithSizeCheck(includeImages: boolean) {
    try {
      setLoading(true);
      const sizeBytes = await estimateExportSize(db, includeImages);
      setLoading(false);
      const WARN_BYTES = 80 * 1024 * 1024;
      const sizeMB = (sizeBytes / 1024 / 1024).toFixed(1);
      if (sizeBytes > WARN_BYTES) {
        setModal({ kind: 'confirm', title: t('dataManagement.exportLargeSizeTitle'), message: t('dataManagement.exportLargeSizeMessage', { size: sizeMB }), actions: [{ label: t('dataManagement.exportContinue'), onPress: () => { setModal(null); doExport(includeImages); } }] });
      } else {
        await doExport(includeImages);
      }
    } catch {
      setLoading(false);
      setModal({ kind: 'info', message: t('dataManagement.exportError') });
    }
  }

  function handleExport() {
    setModal({
      kind: 'confirm',
      title: t('dataManagement.exportImageTitle'),
      message: t('dataManagement.exportImageMessage'),
      actions: [
        { label: t('dataManagement.exportWithImages'), onPress: () => { setModal(null); doExportWithSizeCheck(true); } },
        { label: t('dataManagement.exportWithoutImages'), onPress: () => { setModal(null); doExportWithSizeCheck(false); } },
      ],
    });
  }

  async function handleTsvExport() {
    setModal({
      kind: 'confirm',
      title: t('dataManagement.tsvExportNoteTitle'),
      message: t('dataManagement.tsvExportNoteMessage'),
      actions: [{ label: t('dataManagement.exportContinue'), onPress: () => { setModal(null); setTsvAction('export'); setTsvDeckPickerVisible(true); } }],
    });
  }

  // 通常のデッキ選択フローへ進む（注意アラート → デッキ選択）
  function startTsvImportWithDeckPicker(message: string) {
    setModal({
      kind: 'confirm',
      title: t('dataManagement.tsvImportNoteTitle'),
      message,
      actions: [{ label: t('dataManagement.exportContinue'), onPress: () => { setModal(null); setTsvAction('import'); setTsvDeckPickerVisible(true); } }],
    });
  }

  async function handleTsvImport() {
    const uri = await pickTsvFile();
    if (!uri) return;
    pendingTsvUriRef.current = uri;

    let inspection: Awaited<ReturnType<typeof inspectTsvImport>>;
    try {
      inspection = await inspectTsvImport(db, uri);
    } catch {
      inspection = { kind: 'standard' };
    }

    if (inspection.kind === 'overwrite') {
      const { deckId, deckName } = inspection;
      setModal({
        kind: 'confirm',
        title: t('dataManagement.tsvImportNoteTitle'),
        message: t('dataManagement.tsvImportChoiceMessage'),
        actions: [
          {
            label: t('dataManagement.tsvImportOverwriteExisting'),
            onPress: () => setModal({
              kind: 'confirm',
              title: t('dataManagement.tsvImportOverwriteConfirmTitle'),
              message: t('dataManagement.tsvImportOverwriteConfirmMessage', { deck: deckName }),
              actions: [{ label: t('dataManagement.tsvImportOverwriteConfirmAction'), onPress: () => { setModal(null); runTsvImport(deckId); } }],
            }),
          },
          { label: t('dataManagement.tsvImportToOtherDeck'), onPress: () => { setModal(null); setTsvAction('import'); setTsvDeckPickerVisible(true); } },
        ],
      });
    } else if (inspection.kind === 'multiDeck') {
      startTsvImportWithDeckPicker(t('dataManagement.tsvImportMultiDeckMessage'));
    } else {
      startTsvImportWithDeckPicker(t('dataManagement.tsvImportNoteMessage'));
    }
  }

  async function runTsvImport(deckId: string) {
    if (tsvProcessingRef.current) return;
    tsvProcessingRef.current = true;
    const uri = pendingTsvUriRef.current;
    if (!uri) {
      tsvProcessingRef.current = false;
      return;
    }
    try {
      setLoading(true);
      const { created, updated } = await importTsv(db, uri, deckId);
      const [updatedDecks, updatedTags] = await Promise.all([getAllDecks(db), getAllTags(db)]);
      setDecks(updatedDecks);
      setTags(updatedTags);
      setModal({ kind: 'info', message: t('dataManagement.tsvImportSuccess', { created, updated }) });
    } catch {
      setModal({ kind: 'info', message: t('dataManagement.tsvImportError') });
    } finally {
      setLoading(false);
      pendingTsvUriRef.current = null;
      tsvProcessingRef.current = false;
    }
  }

  async function doTsvExport(deck: Deck) {
    if (tsvProcessingRef.current) return;
    tsvProcessingRef.current = true;
    try {
      setLoading(true);
      await exportDeckToTsv(db, deck.id, deck.name);
    } catch {
      setModal({ kind: 'info', message: t('dataManagement.exportError') });
    } finally {
      setLoading(false);
      tsvProcessingRef.current = false;
    }
  }

  /** TSV に載らない内容（デッキ/ブロックの初期化SQL・HTML土台・画像）を列挙した確認文を作る */
  function tsvLossMessage(loss: TsvExportLoss): string {
    const items: string[] = [];
    if (loss.deckSqlStages > 0) items.push(t('dataManagement.tsvLossDeckSqlStages', { count: loss.deckSqlStages }));
    if (loss.deckHtmlStages > 0) items.push(t('dataManagement.tsvLossDeckHtmlStages', { count: loss.deckHtmlStages }));
    if (loss.blockSqlInit > 0) items.push(t('dataManagement.tsvLossBlockSqlInit', { count: loss.blockSqlInit }));
    if (loss.blockHtmlInit > 0) items.push(t('dataManagement.tsvLossBlockHtmlInit', { count: loss.blockHtmlInit }));
    if (loss.images > 0) items.push(t('dataManagement.tsvLossImages', { count: loss.images }));
    if (loss.deckSpeech > 0) items.push(t('dataManagement.tsvLossDeckSpeech', { count: loss.deckSpeech }));
    return t('dataManagement.tsvExportLossMessage', { items: items.map((i) => `・${i}`).join('\n') });
  }

  async function handleTsvDeckSelected(deck: Deck) {
    setTsvDeckPickerVisible(false);
    if (tsvAction === 'export') {
      // TSV は本文テキストしか運べない。落ちるものが実際にあるデッキだけ確認を挟む
      // （該当が無ければ従来どおり無確認でシェアシートへ進む＝通常デッキで操作を増やさない）。
      let loss: TsvExportLoss | null = null;
      try {
        loss = await inspectTsvExport(db, deck);
      } catch {
        loss = null; // 検査に失敗してもエクスポート自体は妨げない
      }
      if (loss && hasTsvExportLoss(loss)) {
        setModal({
          kind: 'confirm',
          title: t('dataManagement.tsvExportLossTitle'),
          message: tsvLossMessage(loss),
          actions: [{ label: t('dataManagement.tsvExportAnyway'), onPress: () => { setModal(null); doTsvExport(deck); } }],
        });
        return;
      }
      await doTsvExport(deck);
    } else if (tsvAction === 'import') {
      await runTsvImport(deck.id);
    }
  }

  async function handleImport() {
    const result = await DocumentPicker.getDocumentAsync({ type: 'application/json' });
    if (result.canceled || result.assets.length === 0) return;
    const fileUri = result.assets[0].uri;

    const doImport = async (mode: 'merge' | 'replace') => {
      try {
        setLoading(true);
        await importDatabase(db, fileUri, mode);
        // 通知のスケジュールと ON/OFF も戻るので、予約を組み直す（以前は次にアプリを前面に戻すまで古い予約のままだった）
        rescheduleNotifications(db);
        const [importedDecks, importedTags] = await Promise.all([getAllDecks(db), getAllTags(db)]);
        setDecks(importedDecks);
        setTags(importedTags);
        setModal({ kind: 'info', message: t('dataManagement.importSuccess') });
      } catch (e) {
        const msg = e instanceof Error && e.message === 'INVALID_FORMAT'
          ? t('dataManagement.importInvalidFile')
          : t('dataManagement.importError');
        setModal({ kind: 'info', message: msg });
      } finally {
        setLoading(false);
      }
    };

    setModal({
      kind: 'confirm',
      title: t('dataManagement.importConfirmTitle'),
      message: t('dataManagement.importConfirmMessage'),
      actions: [
        { label: t('dataManagement.importMerge'), onPress: () => { setModal(null); doImport('merge'); } },
        {
          label: t('dataManagement.importReplace'),
          destructive: true,
          onPress: () => setModal({
            kind: 'confirm',
            title: t('dataManagement.importReplaceConfirmTitle'),
            message: t('dataManagement.importReplaceConfirmMessage'),
            actions: [{ label: t('dataManagement.importReplace'), destructive: true, onPress: () => { setModal(null); doImport('replace'); } }],
          }),
        },
      ],
    });
  }

  const [showExportInfo, setShowExportInfo] = useState(false);
  const [showImportInfo, setShowImportInfo] = useState(false);
  const [showTsvExportInfo, setShowTsvExportInfo] = useState(false);
  const [showTsvImportInfo, setShowTsvImportInfo] = useState(false);

  const rows: DataRowSpec[] = [
    { title: t('dataManagement.exportTitle'), info: t('dataManagement.exportInfo'), onPress: handleExport, showInfo: showExportInfo, setShowInfo: setShowExportInfo },
    { title: t('dataManagement.importTitle'), info: t('dataManagement.importInfo'), onPress: handleImport, showInfo: showImportInfo, setShowInfo: setShowImportInfo },
    { title: t('dataManagement.exportTsv'), info: t('dataManagement.exportTsvInfo'), onPress: handleTsvExport, showInfo: showTsvExportInfo, setShowInfo: setShowTsvExportInfo },
    { title: t('dataManagement.importTsv'), info: t('dataManagement.importTsvInfo'), onPress: handleTsvImport, showInfo: showTsvImportInfo, setShowInfo: setShowTsvImportInfo },
  ];

  // バックアップ(export)＋復元(import)、TSVエクスポート＋インポートを、それぞれ1カードに2行でまとめる
  const rowPairs = [[rows[0], rows[1]], [rows[2], rows[3]]];

  // 053 Phase 4：各行は Return だけ（専用キーは付けない＝文字キーは手が触れて押しうる。Return は右端で押し間違えにくい）

  const shortcutSections = [
    { title: t('shortcut.catFocus'), items: [
      { key: 'J / K', descKey: 'shortcut.focusNextPrev' },
      { key: 'Return', descKey: 'shortcut.settingActivateData' },
    ] },
    { title: t('shortcut.catNavigate'), items: [
      { key: 'B', descKey: 'shortcut.back' },
    ] },
    { title: t('shortcut.catOther'), items: [
      { key: 'ESC', descKey: 'shortcut.escCloseWindow' },
      { key: '?', descKey: 'shortcut.showShortcuts' },
    ] },
  ];

  const overlay = (
    <>
      <DeckPickerModal
        visible={tsvDeckPickerVisible}
        title={tsvAction === 'export' ? t('dataManagement.selectDeckForExport') : t('dataManagement.selectDeckForImport')}
        decks={decks}
        onSelect={handleTsvDeckSelected}
        onClose={() => setTsvDeckPickerVisible(false)}
        onCreateDeck={tsvAction === 'import' ? async (name) => {
          const deck = await createDeck(db, { name, description: '', language: 'ja' });
          addDeck(deck);
          return deck;
        } : undefined}
      />
      {loading && <View style={styles.loadingOverlay} onStartShouldSetResponder={() => true} onMoveShouldSetResponder={() => true} />}
      {modal?.kind === 'info' && (
        <InfoModal visible title={modal.title} message={modal.message} onClose={() => setModal(null)} />
      )}
      {modal?.kind === 'confirm' && (
        <ConfirmModal visible title={modal.title} message={modal.message} actions={modal.actions} onClose={() => setModal(null)} />
      )}
    </>
  );

  return (
    <SettingsDetail
      title={t('dataManagement.title')}
      overlay={overlay}
      // DeckPickerModal は自前で Esc を持つ＝開いている間はこの画面のキーを手放す
      suspendKeys={tsvDeckPickerVisible}
      shortcuts={shortcutSections}
      // 確認/情報ダイアログ（アラート）は表示中にキーを独占する（054）ので、ここでは止めない・閉じない
      onBack={(direct) => {
        if (tsvDeckPickerVisible) { setTsvDeckPickerVisible(false); return; }
        if (!direct && (showExportInfo || showImportInfo || showTsvExportInfo || showTsvImportInfo)) {
          setShowExportInfo(false); setShowImportInfo(false); setShowTsvExportInfo(false); setShowTsvImportInfo(false);
          return;
        }
        router.back();
      }}
    >
      {loading ? (
        <View style={[styles.card, { backgroundColor: theme.colors.surface }]}>
          <ActivityIndicator color={theme.colors.primary} />
        </View>
      ) : (
        <>
        {rowPairs.map((pair, i) => (
          // 上下の余白を区切り線までの距離（gap 12＋区切り線の余白 8＝20）とそろえる＝青枠の中で文字が上下の真ん中に来る
          <SettingsFocusGroup key={i} frame bleed={24} style={[styles.card, { backgroundColor: theme.colors.surface, paddingVertical: 20 }]}>
            <DataRow row={pair[0]} />
            <View style={{ height: 1, backgroundColor: theme.colors.border, marginVertical: 8 }} />
            <DataRow row={pair[1]} />
          </SettingsFocusGroup>
        ))}
        {/* 067：アーカイブとゴミ箱（押すと一覧の画面へ進む行＝ファイルを扱う上の行とは枠を分ける）。
            主役はバックアップなので一番下＝ゴミ箱が最後（2026-11-25） */}
        <SettingsFocusGroup frame bleed={24} style={[styles.card, { backgroundColor: theme.colors.surface, paddingVertical: 20 }]}>
          <NavRow title={t('archive.title')} count={archiveCount} onPress={() => router.push('/archive')} />
          <View style={{ height: 1, backgroundColor: theme.colors.border, marginVertical: 8 }} />
          <NavRow title={t('trash.title')} count={trashCount} onPress={() => router.push('/trash')} />
        </SettingsFocusGroup>
        </>
      )}
    </SettingsDetail>
  );
}
