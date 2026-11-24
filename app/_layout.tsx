import '@/lib/i18n';
import * as Network from 'expo-network';
import { DarkTheme, DefaultTheme, router, Stack, ThemeProvider, useSegments } from 'expo-router';
import { SQLiteProvider, useSQLiteContext } from 'expo-sqlite';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Animated, AppState, StyleSheet, Text, useColorScheme, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { ConfirmModal } from '@/components/ConfirmModal';
import { hasOpenAlert, onAlertsClosed } from '@/lib/alertFocus';
import { horizontalSafeAreaLayout } from '@/components/HorizontalSafeAreaLayout';
import { cleanupCacheLeftovers } from '@/lib/cacheCleanup';
import { migrateDbIfNeeded } from '@/lib/database/schema';
import { purgeExpiredTrash } from '@/lib/database/trash';
import { cleanupOrphanImages } from '@/lib/image';
import { cancelAllScheduledNotifications, cancelBreakEndNotification, scheduleFromDb, syncBreakEndNotification, updateBadgeCount } from '@/lib/notifications';
import { refreshTrial } from '@/lib/proTrial';
import { initializePurchases, restoreProStatus } from '@/lib/purchases';
import { syncNoticeText } from '@/lib/sync/errorText';
import { cleanupLocalBackups, listLocalBackups, triggerBackgroundUpload, triggerForegroundSync } from '@/lib/sync/syncEngine';
import { useSettingsSyncBridge } from '@/lib/settingsSync';
import { useTheme } from '@/lib/theme';
import { useProStore } from '@/store/pro';
import { useSettingsStore } from '@/store/settings';
import { useSyncStore } from '@/store/sync';
import { useThemeStore } from '@/store/theme';

initializePurchases();

function RootStack() {
  const theme = useTheme();
  const baseNavTheme = theme.dark ? DarkTheme : DefaultTheme;
  const navigationTheme = {
    ...baseNavTheme,
    colors: {
      ...baseNavTheme.colors,
      primary:    theme.colors.primary,
      background: theme.colors.background,
      card:       theme.colors.chrome,
      text:       theme.colors.text,
      border:     theme.colors.border,
    },
  };
  const db = useSQLiteContext();
  const { notificationEnabled } = useSettingsStore();
  const syncHydrated = useSyncStore((s) => s.hydrated);
  const syncEnabled = useSyncStore((s) => s.enabled);
  const isPro = useProStore((s) => s.isPro);
  // 064：iCloud に同期する設定を DB（app_settings）とつなぐ。起動時と DB の入れ替えのたびに反映する
  useSettingsSyncBridge(db);

  useEffect(() => {
    // 067：先にゴミ箱の期限切れを消す（消えた行の画像を、続く画像の掃除で拾うため＝逆だと次の起動まで残る）。
    // 保持中の自動バックアップが参照する画像は温存する（029 案B）。
    purgeExpiredTrash(db)
      .catch(() => 0)
      .then(() => cleanupLocalBackups())
      .then(() => listLocalBackups())
      .then((backups) => cleanupOrphanImages(db, backups.map((b) => b.path)))
      .catch(() => {});
    // 書き出しと、ファイル選択・写真選択が残した一時ファイルを消す（lib/cacheCleanup.ts）。
    cleanupCacheLeftovers().catch(() => {});
    restoreProStatus().catch(() => {});
    // 休憩中（039）にアプリを終了した場合の残留通知を掃除する。タイマーはインメモリなので
    // 再起動で idle に戻るが、OS の予約通知は残り得る（cold start は AppState change が
    // 発火しないため active リスナーでは拾えない）。
    cancelBreakEndNotification();
  }, [db]);

  // Pro トライアルの期限再判定：起動時とフォアグラウンド復帰時に実効 isPro を更新する
  // （期限跨ぎ・別端末での体験開始（iCloud KV）・時計巻き戻しを反映）
  useEffect(() => {
    refreshTrial().catch(() => {});
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') refreshTrial().catch(() => {});
    });
    return () => sub.remove();
  }, []);

  // iCloud 同期の自動トリガー：起動／フォアグラウンド復帰でプル、バックグラウンド移行でアップ。
  // hydrated・enabled・実効Pro の変化で張り直す（無効時はリスナーを張らない）。判定は trigger 内でも再確認する。
  // isPro は実効値（purchased || trialActive）＝トライアル期限切れで自動同期も止まる（035）。
  useEffect(() => {
    if (!syncHydrated || !syncEnabled || !isPro) return;
    triggerForegroundSync(db);
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') triggerForegroundSync(db);
      else if (next === 'background') triggerBackgroundUpload(db);
    });
    // ネット接続が復帰したとき（アプリ起動中）に自動同期する。AppState は変化しないため、
    // 使用中にオフライン→オンラインへ戻っても、これが無いと次の前面復帰／背面化まで同期されない。
    // オフライン中に追加した変更を、接続が戻った時点でアップロードできる。
    //
    // 復帰判定は「到達性まで確定（isInternetReachable === true）」を条件にする。WiFi 接続直後は
    // 「つながったが到達性は未確定」という中間状態のイベントが来るため、ここで発火させると
    // 直後の同期判定がまだ offline と出て「接続したのにオフライン」バナーになってしまう。
    const isReachable = (st: Network.NetworkState) =>
      st.isConnected === true && st.isInternetReachable === true;
    let wasOnline = true;
    Network.getNetworkStateAsync()
      .then((st) => {
        wasOnline = isReachable(st);
      })
      .catch(() => {});
    const netSub = Network.addNetworkStateListener((state) => {
      const online = isReachable(state);
      // オフライン→オンラインへの遷移時だけ発火（triggerForegroundSync 側でスロットル・
      // 多重起動ガードも効くため、オンライン中の細かな変化で連発しても実害はない）。
      // 復帰経路ではオフライン案内バナーは出さない（過渡的な offline 判定での誤表示防止）。
      if (online && !wasOnline) triggerForegroundSync(db, { showOfflineNotice: false });
      wasOnline = online;
    });
    return () => {
      sub.remove();
      netSub.remove();
    };
  }, [db, syncHydrated, syncEnabled, isPro]);

  // アプリがフォアグラウンドに戻るたびに通知を再スケジュール（OS による消去に対応）。
  // どちらの分岐も cancel-all を含み、予約済みの休憩終了通知（039）まで巻き込んで消すため、
  // 完了後に syncBreakEndNotification() で「休憩中なら予約し直す」（休憩中でなければ掃除）。
  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        const reschedule = notificationEnabled
          ? scheduleFromDb(db)
          : cancelAllScheduledNotifications();
        reschedule
          .catch(() => {})
          .finally(() => { syncBreakEndNotification().catch(() => {}); });
        updateBadgeCount(db).catch(() => {});
      }
    });
    return () => sub.remove();
  }, [db, notificationEnabled]);

  // 047 Phase 0: **表示言語を変えたら通知を予約し直す**。
  // `scheduleNotificationAsync` は本文を**予約した時点で焼き込む**ので、あとから言語を変えても
  // 予約済みの通知は古い文言のまま発火する（「時刻を設定 → 言語を変更」の順で再現。逆順だと
  // 新しい言語で予約されるので気づけない）。フォアグラウンド復帰でも組み直されるが、
  // 復帰を挟まずに発火する場合があるのでここでも張り直す。
  // ⚠️ 上の復帰処理と**同じ組み合わせ**にすること（cancel-all を含むので、直後に
  //    syncBreakEndNotification() で休憩終了通知を復元する）。
  // ⚠️ 初回マウントでは走らせない（何も変わっていないのに cancel-all を挟むと、予約済みの
  //    休憩終了通知が一瞬消える）。`i18n.language` が実際に変わったときだけ動かす。
  const { i18n } = useTranslation();
  const prevLangRef = useRef(i18n.language);
  useEffect(() => {
    if (prevLangRef.current === i18n.language) return;
    prevLangRef.current = i18n.language;
    const reschedule = notificationEnabled
      ? scheduleFromDb(db)
      : cancelAllScheduledNotifications();
    reschedule
      .catch(() => {})
      .finally(() => { syncBreakEndNotification().catch(() => {}); });
  }, [i18n.language, notificationEnabled, db]);

  // 046: **iCloud のダウンロードで DB が入れ替わったら通知を組み直す**。
  // 未達成リマインダーは数日分を前倒し予約しておき、当日分が消えるのは「その端末で目標を達成した
  // 瞬間（cancelTodayGoalReminders）」と「scheduleFromDb が組み直すとき（達成済みなら当日分を
  // 予約しない）」の2経路しかない。別端末で達成したデータを取り込んでもどちらも走らないため、
  // 達成済みなのに当日分の予約が残って鳴っていた。
  // ⚠️ 復帰時の再スケジュール（上の AppState）では間に合わない：同期と再スケジュールは別々の
  //    リスナーで、後者は即座に DB を読むので、ダウンロード完了前の「まだ相手の学習が入っていない」
  //    DB を見て未達成と判断し、当日分を予約し直してしまう。取り込み完了まで待つ必要がある。
  // ⚠️ 上の2箇所と**同じ組み合わせ**にすること（cancel-all を含むので直後に syncBreakEndNotification()）。
  // ⚠️ dataRevision が実際に進んだときだけ動かす（初回マウントや notificationEnabled の変化で
  //    cancel-all を挟むと、予約済みの休憩終了通知が一瞬消える）。
  // バッジも同じ穴＝ダウンロードで due が変わっても次の前面復帰まで古い数字のままだった。
  const dataRevision = useSyncStore((s) => s.dataRevision);
  const prevRevRef = useRef(dataRevision);
  useEffect(() => {
    if (prevRevRef.current === dataRevision) return;
    prevRevRef.current = dataRevision;
    const reschedule = notificationEnabled
      ? scheduleFromDb(db)
      : cancelAllScheduledNotifications();
    reschedule
      .catch(() => {})
      .finally(() => { syncBreakEndNotification().catch(() => {}); });
    updateBadgeCount(db).catch(() => {});
  }, [dataRevision, notificationEnabled, db]);

  return (
    <ThemeProvider value={navigationTheme}>
    <Stack
      // 左右の safe area（iPhone Duo の右 84pt の帯）は各画面の中身をネイティブの SafeAreaView で包んで避ける。
      // `(tabs)` は包まない（タブの中身は app/(tabs)/_layout.tsx の screenLayout が包む）。詳細は components/HorizontalSafeAreaLayout.tsx
      screenLayout={horizontalSafeAreaLayout}
      screenOptions={{
        // 標準ヘッダーも本文の背景と同じ色（061 Phase 3・lib/theme の chrome）
        headerStyle: { backgroundColor: theme.colors.chrome },
        headerTintColor: theme.colors.text,
        headerShadowVisible: false,
        contentStyle: { backgroundColor: theme.colors.background },
        // iOS 26 のスクロール端のぼかしを切る。RN のパッチで全 ScrollView から切ってあるが、react-native-screens は
        // 画面の最初の ScrollView にこの値（既定 automatic）を当て直すのでこちらも指定する
        scrollEdgeEffects: { top: 'hidden', bottom: 'hidden', left: 'hidden', right: 'hidden' },
        headerBackTitle: '',
        headerBackButtonDisplayMode: 'minimal',
        // ステータスバー（時刻・電池・Wi-Fi）の文字色は画面ごとの指定（view controller）で決める（ダーク＝白／ライト＝黒）。
        // ⚠️ expo-status-bar の <StatusBar> / setStatusBarHidden・setStatusBarStyle は使わない：RN の実装は
        // UIApplication.setStatusBarHidden/Style（UIViewControllerBasedStatusBarAppearance = NO 前提の古い API）で、
        // iOS 27 SDK（UIScene）では効かない（060 で発見）。Info.plist は app.json で YES にしてある。
        // 隠すのも画面ごと（学習画面の `statusBarHidden`）
        statusBarStyle: theme.dark ? 'light' : 'dark',
      }}
    >
      <Stack.Screen name="(tabs)" options={{ headerShown: false, title: '' }} />
      <Stack.Screen name="deck/[id]" options={{ headerShown: false }} />
      <Stack.Screen name="deck/new" options={{ presentation: 'fullScreenModal', headerShown: false }} />
      <Stack.Screen name="deck/[id]/edit" options={{ presentation: 'fullScreenModal', headerShown: false }} />
      <Stack.Screen name="deck/[id]/card/new" options={{ presentation: 'fullScreenModal', headerShown: false }} />
      <Stack.Screen name="deck/[id]/card/[cardId]/edit" options={{ presentation: 'fullScreenModal', headerShown: false }} />
      <Stack.Screen name="tags/index" options={{ headerShown: false }} />
      <Stack.Screen name="tags/new" options={{ presentation: 'fullScreenModal', headerShown: false }} />
      <Stack.Screen name="tags/[tagId]/edit" options={{ presentation: 'fullScreenModal', headerShown: false }} />
      <Stack.Screen name="tags/[tagId]/cards" options={{ headerShown: false }} />
      {/* fullScreenGestureEnabled: false＝iOS 26 からの「本文のどこからでも右スワイプで戻る」を止める（左端からの戻るは残る）。
          既定（iOS 26 以上で true）のままだと、カードを勢いよく右へスワイプしたとき前のカードではなく一覧へ戻ってしまう
          （カード送りの横 Pan より先に iOS の戻るが反応する） */}
      <Stack.Screen
        name="study/session"
        options={{ headerShown: false, animation: 'fade', title: '', fullScreenGestureEnabled: false }}
      />
      <Stack.Screen name="search" options={{ headerShown: false, animation: 'none' }} />
      <Stack.Screen name="about" options={{ headerShown: false }} />
      <Stack.Screen name="settings/display" options={{ headerShown: false }} />
      <Stack.Screen name="settings/notifications" options={{ headerShown: false }} />
      <Stack.Screen name="settings/study" options={{ headerShown: false }} />
      <Stack.Screen name="settings/sync" options={{ headerShown: false }} />
      <Stack.Screen name="settings/sync-merge" options={{ headerShown: false }} />
      <Stack.Screen name="settings/data" options={{ headerShown: false }} />
      <Stack.Screen name="archive/index" options={{ headerShown: false }} />
      <Stack.Screen name="trash/index" options={{ headerShown: false }} />
      {/* 049 Phase 1a：読み上げの実測用（__DEV__ 限定・入口は設定タブ最下部）。判断後に画面ごと削除する */}
      {/* SDK 58 の Stack は iOS 26 以降で標準ヘッダーを既定で透明（Liquid Glass・内容がヘッダーの下に潜る）にする。
          paywall は標準ヘッダーを使う唯一の画面なので、従来の不透明なヘッダーに据え置く。 */}
      <Stack.Screen name="paywall" options={{ presentation: 'modal', headerTransparent: false }} />
    </Stack>
    </ThemeProvider>
  );
}

/**
 * 同期の状況を画面のどこにいても短時間だけ知らせる控えめなバナー。
 * 自動同期の経路（起動／復帰／接続復帰）だけがセットする通知（store の noticeId）を見て表示する。
 * 手動同期の結果は設定画面のアラート＋赤字インラインに任せ、ここには出さない（多重通知を避ける）。
 * - 'error'（赤）: オンラインでの自動同期失敗など
 * - 'info'（控えめ）: オフライン起動で未同期の変更があるときの案内
 * pointerEvents="none" で操作は一切ブロックしない。画面下部に数秒だけ出して自動的に消える。
 */
function SyncNoticeBanner({ isDark }: { isDark: boolean }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const noticeId = useSyncStore((s) => s.noticeId);
  // 種別と内容は**ストアから直接読む**（state に写さない）。理由は下の副作用のコメント参照。
  const kind = useSyncStore((s) => s.noticeKind);
  const code = useSyncStore((s) => s.noticeCode);
  const [visible, setVisible] = useState(false);
  const [opacity] = useState(() => new Animated.Value(0));

  useEffect(() => {
    // noticeId が変化した瞬間に表示（同じ内容でも showNotice のたびに id が進むので再点灯する）。
    if (noticeId === 0) return; // 初期状態（まだ何も通知していない）
    // eslint-disable-next-line react-hooks/set-state-in-effect -- アニメーションと順番を守りながら変える（docs/062 Phase 4）
    setVisible(true);
    Animated.timing(opacity, { toValue: 1, duration: 200, useNativeDriver: true }).start();
    const timer = setTimeout(() => {
      Animated.timing(opacity, { toValue: 0, duration: 300, useNativeDriver: true }).start(
        ({ finished }) => {
          if (finished) setVisible(false);
        },
      );
    }, 4000);
    return () => clearTimeout(timer);
  }, [noticeId, opacity]);
  // ⚠️ **依存は `noticeId` だけにすること（`t` を入れない）**。`useTranslation` の `t` は
  // **言語を変えると別の関数になる**ので、依存に入れると「表示言語を変えるたびに前回の通知が
  // 再点灯する」（実際に「オフラインです…」が言語変更のたびに出た）。表示のきっかけは
  // 「新しい通知が来たとき」＝`noticeId` の変化だけであるべき。
  // そのため本文は state に写さず**描画時に組み立てる**＝`t` を副作用から追い出せるうえ、
  // 表示中に言語を変えれば文言も追従する。

  if (!visible || !kind || !code) return null;
  const text = syncNoticeText(code, t);
  // 案内（オフラインです…）は、数秒だけ出るほかの知らせ（アーカイブのピル・末尾へ移動中・目標達成）と同じ
  // テーマの反転色（背景＝text 色／文字＝background 色）。エラーは「失敗した」を色で伝えるので赤のまま
  const backgroundColor =
    kind === 'error'
      ? isDark ? '#5C1A16' : '#B3261E'
      : theme.colors.text;
  const textColor = kind === 'error' ? '#fff' : theme.colors.background;
  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: 'absolute',
        left: 16,
        right: 16,
        bottom: 96,
        opacity,
        backgroundColor,
        borderRadius: 12,
        paddingVertical: 12,
        paddingHorizontal: 16,
      }}
    >
      <Text style={{ color: textColor, fontSize: 14, lineHeight: 20 }}>{text}</Text>
    </Animated.View>
  );
}

/** モーダルで開く画面のルートの末尾（`_layout` の Stack で presentation を指定している画面） */
const MODAL_ROUTE_TAILS = new Set(['new', 'edit', 'paywall']);
/** 出そうとしてから、出たと分かる（onShow）までの待ち */
const CONFLICT_PRESENT_TIMEOUT_MS = 1000;
/** 最初に出すまで・開いていたものが閉じてから出すまでの待ち（閉じるアニメーションの最中は iOS に拒まれる） */
const CONFLICT_SETTLE_MS = 600;
/** 拒まれたとき（数えていない Modal が開いている等）に出し直すまでの待ち */
const CONFLICT_RETRY_MS = 2000;

/**
 * 競合でこの端末のデータが別端末の版に置き換わったことを知らせるモーダル。
 * 重要かつ稀なイベントなので、自動で消えるバナーではなく、ユーザーが読み終えて自分で
 * 閉じるモーダルで提示する。store の conflictModalId（自動同期の download 経路だけが進める）を購読する。
 * 「データ復元へ」で、上書きの直前のバックアップを開いた復元画面へ（バックアップを作れなかったときは同期設定へ）。
 *
 * 068 ⑦：**出せるときまで待って出す**。この案内はアプリの一番外側から出すので、入力系の画面（全画面モーダル）・
 * Pro の案内・何かの Modal の上には出せない（iOS が黙って拒み、RN は「出した」と記録するので二度と出ない。しかも
 * キーを独占し続ける）。そこで「出す予定（pending）」と「実際に出た（presented）」を分け、Modal の onShow が来なければ
 * 取り下げて出し直す。入力系の画面の上では試さない（その上に復元画面を開くとシートになり崩れる）。
 */
function ConflictRestoreModal() {
  const { t } = useTranslation();
  const conflictModalId = useSyncStore((s) => s.conflictModalId);
  const conflictBackupAt = useSyncStore((s) => s.conflictBackupAt);
  const segments = useSegments();
  const onModalRoute = MODAL_ROUTE_TAILS.has(segments[segments.length - 1] ?? '');
  const [pending, setPending] = useState(false);
  const [trying, setTrying] = useState(false);
  const [presented, setPresented] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // id が進んだら出す予定にする（0＝初期状態＝まだ一度も発火していない）（062 Phase 4：effect で直すと lint の set-state-in-effect＋描画の後に1コマ古い値が見える。前の値と比べてレンダー中に直す）
  const [prevConflictModalId, setPrevConflictModalId] = useState(conflictModalId);
  if (conflictModalId !== prevConflictModalId) {
    setPrevConflictModalId(conflictModalId);
    if (conflictModalId !== 0) { setPending(true); setAttempt(0); }
  }

  useEffect(() => {
    if (!pending || presented) return;
    if (trying) {
      // 出なかった＝取り下げて、少し後に出し直す
      const timer = setTimeout(() => { setTrying(false); setAttempt((n) => n + 1); }, CONFLICT_PRESENT_TIMEOUT_MS);
      return () => clearTimeout(timer);
    }
    if (onModalRoute) return;
    // アラート・一覧が開いていたら何もせず、閉じた知らせを待つ
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tryAfter = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => { if (!hasOpenAlert()) setTrying(true); }, ms);
    };
    const unsubscribe = onAlertsClosed(() => tryAfter(CONFLICT_SETTLE_MS));
    tryAfter(attempt === 0 ? CONFLICT_SETTLE_MS : CONFLICT_RETRY_MS);
    return () => { clearTimeout(timer); unsubscribe(); };
  }, [pending, presented, trying, onModalRoute, attempt]);

  function close() {
    setPending(false);
    setTrying(false);
    setPresented(false);
  }

  return (
    <ConfirmModal
      visible={trying}
      title={t('sync.conflictTitle')}
      message={t('sync.conflictOverwritten')}
      // 取り下げた後に遅れて届いた知らせは無視する（「出た」と記録すると、閉じているのに二度と出し直さない）
      onPresented={() => { if (trying) setPresented(true); }}
      actions={[
        {
          label: t('sync.conflictRestoreAction'),
          onPress: () => {
            close();
            if (conflictBackupAt != null) router.push({ pathname: '/settings/sync-merge', params: { ts: String(conflictBackupAt) } });
            else router.push('/settings/sync');
          },
        },
      ]}
      onClose={close}
    />
  );
}

export default function RootLayout() {
  const hydrated = useThemeStore((s) => s.hydrated);
  const preference = useThemeStore((s) => s.preference);
  const colorScheme = useColorScheme();
  const isDark = preference === 'dark' || (preference === 'system' && colorScheme === 'dark');
  const surfaceColor = isDark ? '#1E1E1E' : '#FFFFFF';
  const textColor = isDark ? '#FFFFFF' : '#1A1A1A';
  const { t } = useTranslation();
  const syncStatus = useSyncStore((s) => s.status);
  const syncDirection = useSyncStore((s) => s.direction);
  const syncBlocking = useSyncStore((s) => s.blocking);
  // ユーザー操作の同期（blocking）は決定フェーズから全画面ブロック。
  // 自動同期は実際の転送（direction が立つ）中のみブロックし、リモート確認だけならチラつかせない。
  const showSyncOverlay = syncStatus === 'syncing' && (syncBlocking || syncDirection !== null);

  const syncOverlayText =
    syncDirection === 'upload' ? t('sync.syncingUpload')
    : syncDirection === 'download' ? t('sync.syncingDownload')
    : t('sync.syncing');

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: surfaceColor }}>
      <Suspense
        fallback={
          <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
            <ActivityIndicator />
          </View>
        }
      >
        <SQLiteProvider databaseName="codeflash.db" onInit={migrateDbIfNeeded}>
          {hydrated ? <RootStack /> : <View style={{ flex: 1, backgroundColor: surfaceColor }} />}
        </SQLiteProvider>
      </Suspense>
      {/* 同期中はアプリ全体をブロックして DB 書込み系の操作との競合を防ぐ。
          ダウンロード復元は ATTACH によるデータ入れ替え（接続を閉じない）に変更したため
          ツリーの unmount は発生しないが、入れ替え中の DB アクセス競合を避けるためブロックする。 */}
      <View
        pointerEvents={showSyncOverlay ? 'auto' : 'none'}
        style={[StyleSheet.absoluteFill, {
          justifyContent: 'center',
          alignItems: 'center',
          backgroundColor: isDark ? 'rgba(0,0,0,0.6)' : 'rgba(255,255,255,0.7)',
          opacity: showSyncOverlay ? 1 : 0,
        }]}
      >
        {showSyncOverlay && (
          <>
            <ActivityIndicator size="large" />
            <Text style={{ marginTop: 12, color: textColor, fontSize: 16 }}>{syncOverlayText}</Text>
          </>
        )}
      </View>
      <SyncNoticeBanner isDark={isDark} />
      <ConflictRestoreModal />
    </GestureHandlerRootView>
  );
}
