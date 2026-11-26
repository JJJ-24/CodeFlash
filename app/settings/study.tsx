import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, Text, View } from 'react-native';

import { AppSwitch } from '@/components/AppSwitch';
import { CollapsibleSectionTitle, useCollapsibleChevron } from '@/components/CollapsibleSectionTitle';
import { ConfirmModal } from '@/components/ConfirmModal';
import { InfoContent } from '@/components/InfoContent';
import { SettingsDetail } from '@/components/settings/SettingsDetail';
import { SettingsFocusBarrier, SettingsFocusCard, SettingsFocusGroup, SettingsFocusRow, stepOption, type SettingsFocusHandlers } from '@/components/settings/settingsFocus';
import { SPEECH_AUTO_LABEL_KEYS, SpeechAutoModal } from '@/components/settings/SpeechAutoModal';
import { SPEECH_SCRIPT_LABEL_KEYS, SpeechLanguageModal } from '@/components/settings/SpeechLanguageModal';
import { SpeechVoiceModal } from '@/components/settings/SpeechVoiceModal';
import { nudgeStepValue, ValueSliderModal } from '@/components/settings/ValueSliderModal';
import { TimerSliderModal, type TimerSliderKey } from '@/components/settings/TimerSliderModal';
import {
  CONFIGURABLE_SCRIPTS,
  getConfigurableScriptLanguages,
  getCachedVoicesByLanguage,
  getVoicesForLanguage,
  SCRIPT_DEFAULT_LANGS,
  SPEECH_RATE_MAX,
  SPEECH_RATE_MIN,
  SPEECH_RATE_PRESETS,
  SPEECH_RATE_STEP,
  clampSpeechRate,
  previewVoice,
  speechLanguageLabel,
  speechRateLabel,
  stopSpeech,
  voiceSampleText,
  type SpeechScript,
  type SpeechVoice,
} from '@/lib/speech';
import { getAllSchedules, toggleScheduleEnabled, updateSchedule } from '@/lib/database/notifications';
import type { NotificationSchedule } from '@/types';
import { settingsStyles as styles } from '@/components/settings/styles';

import { requestPermission, scheduleFromDb } from '@/lib/notifications';
import { useSQLiteContext } from 'expo-sqlite';
import { useTheme, MAX_FONT_MULTIPLIER } from '@/lib/theme';
import { useProStore } from '@/store/pro';
import {
  FSRS_PRESET_RETENTION,
  FSRS_RETENTION_MAX,
  FSRS_RETENTION_MIN,
  STUDY_TIMER_BREAK_MINUTES_MAX,
  STUDY_TIMER_BREAK_MINUTES_MIN,
  STUDY_TIMER_CYCLES_MAX,
  STUDY_TIMER_CYCLES_MIN,
  STUDY_TIMER_ELEMENT_MODES,
  STUDY_GOAL_COUNT_MIN,
  STUDY_GOAL_SLIDER_MAX,
  STUDY_TIMER_MINUTES_MAX,
  STUDY_TIMER_MINUTES_MIN,
  useSettingsStore,
  type FsrsPreset,
  type StudyTimerElementMode,
  type StudyTimerEndBehavior,
  type StudyGoalReachedBehavior,
} from '@/store/settings';

/** 読み上げ設定で「その他の文字体系」に畳む文字体系（ラテン・漢字は常時表示するので除く）。 */
const OTHER_SPEECH_SCRIPTS = CONFIGURABLE_SCRIPTS.filter((s) => s !== 'latin' && s !== 'han');

export default function StudySettingsScreen() {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const collapsibleIndent = useCollapsibleChevron().indent;
  const router = useRouter();
  const { isPro } = useProStore();
  const {
    fsrsDesiredRetention, setFsrsDesiredRetention,
    studyTimerEnabled, setStudyTimerEnabled,
    studyTimerMinutes, setStudyTimerMinutes,
    studyTimerRing, setStudyTimerRing,
    studyTimerTime, setStudyTimerTime,
    studyTimerEndBehavior, setStudyTimerEndBehavior,
    studyTimerBreakMinutes, setStudyTimerBreakMinutes,
    studyTimerCycles, setStudyTimerCycles,
    studyStartFullscreen, setStudyStartFullscreen,
    studyGoalEnabled, setStudyGoalEnabled,
    studyGoalCount, setStudyGoalCount,
    studyGoalReachedBehavior, setStudyGoalReachedBehavior,
    speechEnabled, setSpeechEnabled,
    speechRate, setSpeechRate,
    speechScriptLangs, setSpeechScriptLang,
    speechVoices, setSpeechVoice,
    speechNoMixedSwitch, setSpeechNoMixedSwitch,
    speechAuto, setSpeechAuto,
    studyCollapsedSections, toggleStudySection,
  } = useSettingsStore();
  // 052：自動読み上げの一覧モーダル（Pro）。
  const [speechAutoModal, setSpeechAutoModal] = useState(false);
  // 非 Pro は設定値が残っていても常に「オフ」＝適用側（session.tsx）の `isPro` ガードと同じ値を見せる
  //（体験終了後に「オンに見えるのに効かない」を作らない）。
  const effectiveSpeechAuto = isPro ? speechAuto : 'off';
  // 開いている言語ピッカー（null＝閉じている）。行は複数あるがモーダルは1つを使い回す。
  const [speechLangModal, setSpeechLangModal] = useState<SpeechScript | null>(null);
  // 「その他の文字体系」（キリル・アラビア・デーヴァナーガリー）の展開状態。
  const [speechOtherScriptsOpen, setSpeechOtherScriptsOpen] = useState(false);
  // 文字体系ごとに端末が持っている音声の言語。null＝未取得。**選択肢が2つ未満の行は出さない**
  // ための判定に使う（多くの端末でアラビア文字は ar-SA だけ＝選ばせる意味が無い）。
  const [scriptOptions, setScriptOptions] = useState<Partial<Record<SpeechScript, string[]>> | null>(null);
  useEffect(() => { getConfigurableScriptLanguages().then(setScriptOptions).catch(() => {}); }, []);
  // 050 Phase 3：声のピッカーを開いている言語（null＝閉じている）。
  // ⚠️ **どの文字体系の行から開いたか**も持つ＝説明文の言語名を行と同じ表記にするため
  //（同じ一覧に同じ言語が並ぶかで地域を出すか決めるので、並びの一覧が要る）。
  const [speechVoiceModal, setSpeechVoiceModal] = useState<{ language: string; script: SpeechScript } | null>(null);
  // 今表示している言語ごとの声の一覧。**声が2つ以上あるときだけ「声」の行を出す**ため。
  // ⚠️ **初期値は直近の取得結果**（同期）。空から始めると、この画面を開くたびに「声」の行が
  //    一拍おいて現れる（取得が非同期なため）。取得自体は下の useEffect が毎回やり直す。
  const [voicesByLang, setVoicesByLang] = useState<Record<string, SpeechVoice[]>>(getCachedVoicesByLanguage);
  const db = useSQLiteContext();
  const { notificationEnabled } = useSettingsStore();
  // 046: 目標の変更は未達成リマインダーの予約内容を変える（OFF なら予約自体を止める）。
  // 通知が有効なときだけ積み直す（無効なら予約は無いので何もしなくてよい）。
  const rescheduleGoalReminders = () => { if (notificationEnabled) scheduleFromDb(db).catch(() => {}); };

  // 046: 目標を切り替えたとき、未達成リマインダーのスケジュールをどう扱うかを確認する。
  // **目標 OFF ＝「未達成かどうか」を判定できない**ので、条件つきスケジュールは予約されない。
  // 放置すると「一覧では有効（✓）なのに絶対に鳴らない」という嘘の状態になるため、
  // ユーザーに2択で決めてもらう（自動で書き換えない＝身に覚えのない変化を起こさないため）。
  const [goalConflict, setGoalConflict] = useState<{ turningOn: boolean; targets: NotificationSchedule[] } | null>(null);

  async function handleGoalEnabledChange(v: boolean) {
    const schedules = await getAllSchedules(db).catch(() => [] as NotificationSchedule[]);
    // OFF: これから鳴らなくなる（有効かつ条件つき）／ON: 戻せる（無効かつ条件つき）
    const targets = schedules.filter((s) => s.onlyIfGoalUnmet && (v ? !s.enabled : s.enabled));

    // **OFF は矛盾を生むので、選択されるまで設定を適用しない**（トグルは ON のまま）。
    // ダイアログの出口がひとつでも「目標 OFF ＋ 条件つきスケジュールが有効」に着地すると、
    // それは「一覧では有効なのに絶対に鳴らない」＝このダイアログが防ごうとしている状態そのもの。
    // 閉じる＝キャンセル（何も変えない）にすることで、全ての出口が整合した状態に着地する
    // （削除確認・破棄確認・032 のアーカイブ済みデッキ学習と同じ「閉じる＝キャンセル」の流儀）。
    if (!v && targets.length > 0) { setGoalConflict({ turningOn: false, targets }); return; }

    setStudyGoalEnabled(v);
    // **ON は矛盾を生まない**ので先に適用してよい。あとに出すのは「オフになっている未達成通知を
    // 戻しますか？」という任意のお誘いで、閉じても「目標 ON・それらは OFF」で整合している。
    if (v && targets.length > 0) { setGoalConflict({ turningOn: true, targets }); return; }
    rescheduleGoalReminders();
  }

  const handleGoalCountChange = (v: number) => { setStudyGoalCount(v); rescheduleGoalReminders(); };

  /** 選択されたアクションを適用する。OFF 側はここで初めて目標の設定も確定させる。 */
  async function applyGoalConflict(mutate: (s: NotificationSchedule) => Promise<void>) {
    const conflict = goalConflict;
    setGoalConflict(null);
    if (!conflict) return;
    if (!conflict.turningOn) setStudyGoalEnabled(false);   // OFF はここで確定
    for (const s of conflict.targets) await mutate(s).catch(() => {});
    rescheduleGoalReminders();
  }

  /** ダイアログを閉じる（余白タップ・Esc）。**OFF 側は完全なキャンセル**＝目標も変えない。
   *  ON 側は「そのままにする」と同義（すでに整合しているので積み直しだけ行う）。 */
  function dismissGoalConflict() {
    const turningOn = goalConflict?.turningOn ?? false;
    setGoalConflict(null);
    if (turningOn) rescheduleGoalReminders();
  }
  // 各設定の情報 i アイコン。行ごとに独立して開閉する（同時に何個でも開ける）。
  // キー: general/cycles/break/ring/time/end/goal/goalReached/retention/speech/
  //       speechAuto/speechNoMixed/speechScriptOthers
  // ⚠️ 「1つだけ開く」方式に戻さないこと：別の行が閉じることで**タップした行が上へジャンプ**し、
  // 画面外の行のアイコンが勝手に outline へ戻る（見えないところで状態が変わる）。
  // iCloud同期（app/settings/sync.tsx）・データ管理（app/settings/data.tsx）とも同じ流儀。
  const [openInfos, setOpenInfos] = useState<Set<string>>(() => new Set());

  function handleFsrsPresetSelect(preset: FsrsPreset) {
    setFsrsDesiredRetention(FSRS_PRESET_RETENTION[preset]);
  }

  function handleFsrsRetentionChange(value: number) {
    setFsrsDesiredRetention(Math.round(value * 100) / 100);
  }

  // 繰り返し回数を 1→2以上 に変えた瞬間、休憩終了通知のために権限を fire-and-forget で要求する。
  // 未許可でも機能は完全動作（復帰時に即遷移）のため結果は見ない（039）。
  function handleCyclesChange(value: number) {
    if (studyTimerCycles <= 1 && value >= 2) requestPermission().catch(() => {});
    setStudyTimerCycles(value);
  }

  // 円/残り時間の表示モード（on/start/off）のラベル。
  const modeLabel = (m: StudyTimerElementMode) =>
    t(m === 'on' ? 'settings.studyTimerDisplayAlways'
      : m === 'start' ? 'settings.studyTimerDisplayStart'
      : 'settings.studyTimerDisplayOff');

  // セクション見出しの右に出す i アイコンと、その下に開くインライン説明ボックス。
  // ⚠️ **説明文は常時表示にせず必ずこの形にする**（このカードだけ常時表示にすると浮く）。
  const toggleInfo = (key: string) => setOpenInfos((cur) => {
    const next = new Set(cur);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const infoIcon = (key: string) => (
    <Ionicons
      name={openInfos.has(key) ? 'information-circle' : 'information-circle-outline'}
      size={Math.max(theme.fontSize.lg, 20)}
      color={theme.colors.textTertiary}
    />
  );
  // ⚠️ 中身は **`InfoContent` に通す**（素の `<Text>` で出すと `[見出し]` や `※` が記法として
  //    解釈されず、ただの文字として並ぶ）。実際 `settings.studyTimerInfo` の「[タイマーのタップ]」
  //    は見出しのつもりで書かれているのに、太字にならないまま出ていた。
  //    記法を持たない説明文は1行ずつ同じ大きさ・色（sm・textSecondary）で出るので見た目は変わらない。
  const infoBox = (key: string, textKey: string) =>
    openInfos.has(key) ? (
      <View style={[styles.syncInfoBox, { backgroundColor: theme.colors.background }]}>
        <InfoContent text={t(textKey)} />
      </View>
    ) : null;

  // セクションの折りたたみ（統計タブと同じ流儀・端末に永続化）。**タイトルタップ＝折りたたみ／
  // ⓘ タップ＝説明**で役割を分ける（統計と揃える）。
  // ⚠️ **説明ボックスは折りたたみガードの外に置く**＝閉じたままでも ⓘ で読めるようにするため。
  // 中に入れると「ⓘ は塗りに変わるのに何も出ない」＝押せるのに効かない状態になる。
  const collapsedSet = useMemo(() => new Set(studyCollapsedSections), [studyCollapsedSections]);
  const isCollapsed = (id: string) => collapsedSet.has(id);
  // 読み上げの文字体系（アルファベット・漢字）の開閉。最初は閉じる（頻繁には変えない設定のため）ので、
  // 同じ永続化の配列に**開いているもの**を `speechScript:<script>:open` として入れる（ほかの ID は閉じているもの）。
  // ⚠️ 閉じているものを入れる形にすると、今の利用者は配列に無い＝開いた状態で始まってしまう。
  const isScriptOpen = (script: SpeechScript) => collapsedSet.has(`speechScript:${script}:open`);
  const toggleScriptOpen = (script: SpeechScript) => toggleStudySection(`speechScript:${script}:open`);
  // 折りたたみ中だけ見出しの下に出す要約。⚠️ **実際に効いている値だけを書く**
  //（オフのセクションで設定値を出すと「オンに見えて効いていない」状態になる）。
  const goalSummary = studyGoalEnabled
    ? t('settings.studyGoalSummary', { count: studyGoalCount })
    : t('settings.sectionSummaryOff');
  const fsrsPreset = (['longTerm', 'standard', 'exam'] as FsrsPreset[])
    .find((preset) => FSRS_PRESET_RETENTION[preset] === fsrsDesiredRetention);
  const fsrsPercent = Math.round(fsrsDesiredRetention * 100);
  const fsrsSummary = fsrsPreset
    ? t('settings.fsrsSummaryPreset', {
        preset: t(({ exam: 'settings.fsrsPresetFocus', standard: 'settings.fsrsPresetStandard', longTerm: 'settings.fsrsPresetLongTerm' } as const)[fsrsPreset]),
        percent: fsrsPercent,
      })
    : t('settings.fsrsSummaryCustom', { percent: fsrsPercent });
  // 時間・セット数・休憩の組み合わせ（見出しの要約）
  const timerPlanSummary = studyTimerCycles < 2
    ? t('settings.studyTimerSummary', { minutes: studyTimerMinutes })
    : t(studyTimerBreakMinutes === 0 ? 'settings.studyTimerSummaryCyclesNoBreak' : 'settings.studyTimerSummaryCycles',
        { minutes: studyTimerMinutes, cycles: studyTimerCycles, break: studyTimerBreakMinutes });
  const timerSummary = !studyTimerEnabled ? t('settings.sectionSummaryOff') : timerPlanSummary;
  // 見出しの文字は各カードの sectionLabel（sm・600）のまま＝共通部品の既定（lg・700）を上書きする。
  const sectionTitleStyle = [styles.sectionLabel, { fontSize: theme.fontSize.sm }];

  // FSRS のプリセット（気楽/標準/集中＝保持率の昇順）。2026-11-21 から保持率の行と1フォーカス（読み上げの速度と同じ）＝1/2/3 で選ぶ
  const FSRS_PRESET_ORDER: FsrsPreset[] = ['longTerm', 'standard', 'exam'];

  const shortcutSections = [
    { title: t('shortcut.catFocus'), items: [
      { key: 'J / K', descKey: 'shortcut.focusNextPrev' },
      { key: '⇧J / ⇧K', descKey: 'shortcut.sectionNextPrev' },
      { key: 'Return', descKey: 'shortcut.settingActivateStudy' },
      { key: 'Space', descKey: 'shortcut.settingToggle' },
      { key: '1–3', descKey: 'shortcut.settingValueChoice' },
      { key: 'H / L', descKey: 'shortcut.settingValueNumber' },
      { key: '⇧H / ⇧L', descKey: 'shortcut.settingValueBig' },
      { key: 'S', descKey: 'shortcut.settingPreview' },
    ] },
    { title: t('shortcut.catNavigate'), items: [
      { key: 'B', descKey: 'shortcut.back' },
    ] },
    { title: t('shortcut.catOther'), items: [
      { key: 'ESC', descKey: 'shortcut.escCloseWindow' },
      { key: '?', descKey: 'shortcut.showShortcuts' },
    ] },
  ];
  // 画面の上に開くモーダルのキーは■見出しで画面のキーと分ける（統計と同じ2階層）。
  const shortcutGroups = [
    { title: t('settings.studySettings'), sections: shortcutSections },
    { title: t('shortcut.catPickerList'), sections: [
      { title: t('shortcut.catFocus'), items: [
        { key: 'J / K', descKey: 'shortcut.focusNextPrev' },
        { key: 'Return', descKey: 'shortcut.pickAndClose' },
        { key: 'S', descKey: 'shortcut.settingPreviewVoice' },
      ] },
    ] },
  ];

  // 046: 目標 ON/OFF に伴う未達成リマインダーの確認ダイアログ（無料機能なので非 Pro 分岐にも出す）。
  const goalConflictModal = (
    <ConfirmModal
      visible={goalConflict !== null}
      title={t(goalConflict?.turningOn ? 'settings.goalScheduleRestoreTitle' : 'settings.goalScheduleConflictTitle')}
      message={t(
        goalConflict?.turningOn ? 'settings.goalScheduleRestoreMessage' : 'settings.goalScheduleConflictMessage',
        { count: goalConflict?.targets.length ?? 0 }
      )}
      actions={goalConflict?.turningOn
        ? [
            { label: t('settings.goalScheduleRestore'), onPress: () => void applyGoalConflict((s) => toggleScheduleEnabled(db, s.id, true)) },
            { label: t('settings.goalScheduleKeep'), onPress: dismissGoalConflict },
          ]
        : [
            // 条件つきの指定は残したままスケジュールを止める＝目標を戻せば復元できる
            { label: t('settings.goalScheduleDisable'), onPress: () => void applyGoalConflict((s) => toggleScheduleEnabled(db, s.id, false)) },
            // 条件そのものを外して**普通のスケジュールに変える**（実行時に隠れた挙動をさせない）
            { label: t('settings.goalSchedulePlain'), onPress: () => void applyGoalConflict((s) => updateSchedule(db, { ...s, onlyIfGoalUnmet: false })) },
          ]}
      onClose={dismissGoalConflict}
    />
  );

  // ---- スライダーはダイアログで調整する（ページ上には置かない） ----------------
  //
  // iOS の `UIScrollView` は `touchesShouldCancelInContentView:` が **`UIControl` に対して
  // NO を返す**（`UIButton` だけが例外）。`UISlider` は `UIControl` なので、**スライダーの上で
  // 始まったタッチはスクロールに横取りされない**＝スクロールする面にスライダーがある限り、
  // 上下スワイプで値が変わる事故は原理的に避けられない（RN の props では変えられない）。
  // セクションの折りたたみ（938bcc6）は露出を減らしただけで、開いている間はまだ起きていた。
  // そこで**値の行だけをページに置き、調整は `ValueSliderModal`（スクロールしない面）で行う**。
  // 副次的に、1本あたり約70pt あったブロックが約30pt の行になり画面も大幅に短くなる。
  // ⚠️ **プリセットのセグメント（FSRS の 長期/標準/試験前・速度の 遅い/標準/速い）は
  // ページに残す**＝タップなのでスクロールと競合せず、「よく使う値はワンタップ／細かい調整は
  // ダイアログ」という切り分けになる。
  type SliderKey = 'goalCount' | 'speechRate' | 'retention' | 'timerMinutes' | 'cycles' | 'breakMinutes';
  const [sliderModal, setSliderModal] = useState<SliderKey | null>(null);

  /** スライダーの中身（キーごと）。⚠️ 書式は行と同じ関数を使い回す。
   *  `bigStep`＝053 の ⇧H/⇧L で動かす幅（範囲の約1/10）。 */
  const sliderConfigFor = (key: SliderKey) => {
    switch (key) {
      case 'goalCount': return {
        title: t('settings.studyGoalCount'),
        // ⚠️ 上限を超える保存値（インポート等で 999 まで入りうる）はスライダーの上限で頭打ちにする。
        value: Math.min(studyGoalCount, STUDY_GOAL_SLIDER_MAX),
        min: STUDY_GOAL_COUNT_MIN, max: STUDY_GOAL_SLIDER_MAX, step: 1, bigStep: 10,
        format: (v: number) => t('settings.studyGoalCountValue', { count: v }),
        onChange: handleGoalCountChange,
      };
      case 'speechRate': return {
        title: t('settings.speechRate'),
        value: speechRate,
        min: SPEECH_RATE_MIN, max: SPEECH_RATE_MAX, step: SPEECH_RATE_STEP, bigStep: 0.25,
        format: (v: number) => speechRateLabel(v, t),
        onChange: (v: number) => setSpeechRate(clampSpeechRate(v)),
      };
      case 'retention': return {
        title: t('settings.fsrsRetention'),
        value: fsrsDesiredRetention,
        min: FSRS_RETENTION_MIN, max: FSRS_RETENTION_MAX, step: 0.01, bigStep: 0.05,
        format: (v: number) => `${Math.round(v * 100)}%`,
        onChange: handleFsrsRetentionChange,
      };
      case 'timerMinutes': return {
        title: t('settings.studyTimerMinutes'),
        value: studyTimerMinutes,
        min: STUDY_TIMER_MINUTES_MIN, max: STUDY_TIMER_MINUTES_MAX, step: 1, bigStep: 5,
        format: (v: number) => t('settings.studyTimerMinutesValue', { n: v }),
        onChange: setStudyTimerMinutes,
      };
      case 'cycles': return {
        title: t('settings.studyTimerCycles'),
        value: studyTimerCycles,
        min: STUDY_TIMER_CYCLES_MIN, max: STUDY_TIMER_CYCLES_MAX, step: 1, bigStep: 2,
        format: (v: number) => t('settings.studyTimerCyclesValue', { n: v }),
        onChange: handleCyclesChange,
      };
      case 'breakMinutes': return {
        title: t('settings.studyTimerBreakMinutes'),
        value: studyTimerBreakMinutes,
        min: STUDY_TIMER_BREAK_MINUTES_MIN, max: STUDY_TIMER_BREAK_MINUTES_MAX, step: 1, bigStep: 5,
        format: (v: number) => (v === 0 ? t('settings.studyTimerBreakNone') : t('settings.studyTimerMinutesValue', { n: v })),
        onChange: setStudyTimerBreakMinutes,
      };
    }
  };
  const sliderConfig = sliderModal ? sliderConfigFor(sliderModal) : null;

  // 学習タイマーの3つ（時間・セット数・休憩）は1画面に並べて調整する（`TimerSliderModal`）。
  // `cyclesAtOpen`＝開いたときのセット数。休憩終了の通知の許可は、ダイアログを**閉じたとき**に
  // 1→2以上になっていれば求める（ドラッグ中に許可のダイアログが割り込まないように）。
  const [timerModal, setTimerModal] = useState<{ focus: TimerSliderKey; cyclesAtOpen: number } | null>(null);
  const isTimerKey = (key: SliderKey): key is TimerSliderKey =>
    key === 'timerMinutes' || key === 'cycles' || key === 'breakMinutes';
  const openSlider = (key: SliderKey) => {
    if (isTimerKey(key)) setTimerModal({ focus: key, cyclesAtOpen: studyTimerCycles });
    else setSliderModal(key);
  };
  const closeTimerModal = () => {
    if (timerModal && timerModal.cyclesAtOpen <= 1 && studyTimerCycles >= 2) requestPermission().catch(() => {});
    setTimerModal(null);
  };

  // ---- 053：キーボード操作（1段のフォーカス。docs/053「学習画面」） ----
  /** スライダーの行：H/L＝1目盛り・⇧H/⇧L＝大きく・Return/Space＝ダイアログを開く。
   *  ⚠️ 基準は**保存値そのもの**（目標枚数はスライダーの上限 100 を超えて保存されうる＝
   *  上限で頭打ちにした値から動かすと、L を押しただけで 500 → 100 に下がる）。 */
  const sliderKeys = (key: SliderKey): SettingsFocusHandlers => {
    const nudge = (dir: 1 | -1, big: boolean) => {
      const c = sliderConfigFor(key);
      const base = key === 'goalCount' ? studyGoalCount : c.value;
      const next = nudgeStepValue(base, dir, big ? c.bigStep : c.step, c.step, c.min, Math.max(c.max, base));
      if (next !== base) c.onChange(next);
    };
    return {
      onLeft: () => nudge(-1, false),
      onRight: () => nudge(1, false),
      onLeftBig: () => nudge(-1, true),
      onRightBig: () => nudge(1, true),
      onActivate: () => openSlider(key),
    };
  };
  /** 3択の行：H/L（端で止める）・1〜3。値が変わらなければ何もしない。 */
  const segmentKeys = <T,>(options: readonly T[], value: T, set: (v: T) => void): SettingsFocusHandlers => {
    const change = (v: T | undefined) => { if (v !== undefined && v !== value) set(v); };
    return {
      onLeft: () => change(stepOption(options, value, -1)),
      onRight: () => change(stepOption(options, value, 1)),
      onSelect: (i) => change(options[i]),
    };
  };
  /** セクションの見出し：Return/Space＝折りたたみ開閉・⇧J/⇧K の行き先。 */
  const sectionKeys = (id: string): SettingsFocusHandlers => ({ section: true, onActivate: () => toggleStudySection(id) });

  /** スライダーを開く値の行。**ラベル＋値＋シェブロン**で、行のどこをタップしても開く。
   *  ⚠️ ⓘ つきのラベルは Pressable を入れ子にする＝内側が先にタッチを取るので
   *  「ⓘ＝説明／それ以外＝調整」が両立する（声の行の ▶ と同じ流儀）。 */
  const sliderRow = (key: SliderKey, label: ReactNode, valueText: string) => (
    <Pressable
      style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
      onPress={() => openSlider(key)}
    >
      {label}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        <Text style={{ color: theme.colors.primary, fontSize: theme.fontSize.lg, fontWeight: '700' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
          {valueText}
        </Text>
        <Ionicons name="chevron-forward" size={theme.fontSize.lg} color={theme.colors.iconSubtle} />
      </View>
    </Pressable>
  );

  // 1日の目標枚数（046）。タイマー＝時間で区切る／こちら＝量で区切る、という対の関係。
  // **1日単位**なので、複数セッションに分けても今日の累計で判定する。
  // **無料機能**なので Pro ロック時の画面にも出す＝JSX を変数に切り出して両方の分岐から描画する
  // （FSRS・学習タイマーは Pro のまま）。
  const goalCard = (
      <SettingsFocusGroup frame style={[styles.card, { backgroundColor: theme.colors.surface }]}>
        <SettingsFocusRow {...sectionKeys('goal')}>
        <CollapsibleSectionTitle
          title={t('settings.studyGoal')}
          titleStyle={sectionTitleStyle}
          wrapStyle={styles.sectionTitleWrap}
          blankTapToggles
          collapsed={isCollapsed('goal')}
          onToggle={() => toggleStudySection('goal')}
          onInfo={() => toggleInfo('goal')}
          infoOpen={openInfos.has('goal')}
          summary={goalSummary}
        />
        </SettingsFocusRow>
        {infoBox('goal', 'settings.studyGoalInfo')}
        {!isCollapsed('goal') && (<>
        <SettingsFocusRow style={styles.notificationRow} onToggle={() => void handleGoalEnabledChange(!studyGoalEnabled)}>
          <Text style={[styles.notificationLabel, { color: theme.colors.text, fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
            {t('settings.studyGoalEnable')}
          </Text>
          <AppSwitch
            value={studyGoalEnabled}
            onValueChange={handleGoalEnabledChange}
          />
        </SettingsFocusRow>

        {studyGoalEnabled && (
          <SettingsFocusGroup style={{ gap: 6 }}>
            {/* スライダーは実用域（1〜100枚）だけを覆う。100 超は上限 999 まで設定値としては
                保持できるが、スライダーでは 100 で頭打ちになる（それ以上は刻みが粗くなり
                かえって合わせにくいため）。 */}
            <SettingsFocusRow {...sliderKeys('goalCount')}>
            {sliderRow('goalCount', (
              <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, fontWeight: '600', flexShrink: 1 }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                {t('settings.studyGoalCount')}
              </Text>
            ), t('settings.studyGoalCountValue', { count: studyGoalCount }))}
            </SettingsFocusRow>

            {/* 達成時の動作。タイマーの「終了時の動作」（alert/blink）と同じセグメント。
                **「なし」でも学習画面の残り枚数バッジは出る**ので、オンに見えて何も無い
                状態にはならない（説明文にもその1行を入れてある）。 */}
            <SettingsFocusRow
              style={{ gap: 6, paddingTop: 6 }}
              {...segmentKeys(['alert', 'pill', 'none'] as StudyGoalReachedBehavior[], studyGoalReachedBehavior, setStudyGoalReachedBehavior)}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, fontWeight: '600' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                  {t('settings.studyGoalReachedBehavior')}
                </Text>
                <Pressable onPress={() => toggleInfo('goalReached')} hitSlop={8}>{infoIcon('goalReached')}</Pressable>
              </View>
              <View style={[styles.segmented, { backgroundColor: theme.colors.background }]}>
                {(['alert', 'pill', 'none'] as StudyGoalReachedBehavior[]).map((behavior) => {
                  const active = behavior === studyGoalReachedBehavior;
                  return (
                    <Pressable
                      key={behavior}
                      style={[styles.segment, active && { backgroundColor: theme.colors.surface }]}
                      onPress={() => setStudyGoalReachedBehavior(behavior)}
                    >
                      <Text style={[
                        styles.segmentText,
                        { color: active ? theme.colors.primary : theme.colors.textSecondary, fontSize: theme.fontSize.sm },
                        active && styles.segmentTextActive,
                      ]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                        {t(behavior === 'alert'
                          ? 'settings.studyGoalReachedAlert'
                          : behavior === 'pill'
                            ? 'settings.studyGoalReachedPill'
                            : 'settings.studyGoalReachedNone')}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {infoBox('goalReached', 'settings.studyGoalReachedInfo')}
            </SettingsFocusRow>
          </SettingsFocusGroup>
        )}
        </>)}
      </SettingsFocusGroup>
  );

  // 読み上げ（049/050）。**無料機能**なので Pro ロック時の画面にも出す（目標枚数と同じ扱い）。
  // 言語は**文字体系ごと**に決まる。行を出すのは複数の言語が同じ文字を使う `CONFIGURABLE_SCRIPTS`
  // だけで、ハングル・タイ文字などは1対1なので出さない（選ばせる意味が無い）。詳細は docs/050。

  /** その文字体系の行を出すか。**端末が持っている選択肢が2つ未満なら出さない**
   *  （多くの端末でアラビア文字・デーヴァナーガリーは音声が1つ＝選ばせる意味が無い）。
   *  ⚠️ 未取得のあいだは出す側に倒す（行が消えて見えるちらつきを避ける）。
   *  ⚠️ **判定材料は端末の音声一覧だけにする**。「上書きが保存されていれば出す」という条件を
   *  足すと、選択肢が1つしかない行をタップしただけで上書きが保存されて行が居座り、しかも
   *  ピッカーには「既定に戻す」が無いので**解除できなくなる**（実際にそうなった）。
   *  隠れている行に上書きが残っていても、選べる音声が1つなら結果は同じなので害はない。 */
  const isScriptSelectable = (script: SpeechScript) =>
    scriptOptions === null || (scriptOptions[script]?.length ?? 0) >= 2;

  /** 「その他の文字体系」に実際に出す文字体系（選べないものは畳んだ中にも出さない）。 */
  const visibleOtherScripts = OTHER_SPEECH_SCRIPTS.filter(isScriptSelectable);

  /** その文字体系がいま読む言語（上書きが無ければ既定）。 */
  const langOf = (script: SpeechScript) => speechScriptLangs[script] ?? SCRIPT_DEFAULT_LANGS[script];

  /** 折りたたみ時の要約。**ラテン文字と漢字をどの言語で読むか**を出す（この画面でいちばん効く
   *  設定で、行としても常に見えている2つ。他の文字体系は端末に選択肢が2つ以上あるときだけ行が
   *  出るので要約には入れない）。⚠️ **地域名は出さない**（`peers` に空配列を渡す）＝
   *  「英語（アメリカ）/ 日本語」は見出し下の1行には長すぎる。 */
  const speechLangsSummary = `${speechLanguageLabel(langOf('latin'), t, [])} / ${speechLanguageLabel(langOf('han'), t, [])}`;
  const speechSummary = !speechEnabled
    ? t('settings.sectionSummaryOff')
    // 052：自動読み上げが効いているときだけ面を添える（オフなら従来どおり言語だけ）
    : effectiveSpeechAuto !== 'off'
      ? t('settings.speechSummaryWithAuto', { langs: speechLangsSummary, mode: t(SPEECH_AUTO_LABEL_KEYS[effectiveSpeechAuto]) })
      : speechLangsSummary;

  /** 速度の試聴に使う言語。**いまこの設定で実際に読まれる言語**のうち、アプリの表示言語と
   *  一致するものを選ぶ（無ければラテン文字の言語）。速さの判断は何語でもできるが、
   *  自分が読める言語で聞けたほうが速いか遅いか分かりやすいため。
   *  ⚠️ 対応表は持たない＝比較は接頭辞（`ja-JP` と `ja`）だけで行う。 */
  const speechPreviewLang = (() => {
    const ui = i18n.language.split('-')[0].toLowerCase();
    const langs = [langOf('han'), langOf('latin'), ...visibleOtherScripts.map(langOf)];
    return langs.find((l) => l.split('-')[0].toLowerCase() === ui) ?? langOf('latin');
  })();

  // 表示中の言語について声の一覧を読む（言語を変えたら読み直す）。
  // ⚠️ **声が1つしか無い言語では「声」の行を出さない**（言語の行と同じ規則）。
  const shownLangs = [langOf('latin'), langOf('han'), ...visibleOtherScripts.map(langOf)];
  const shownLangsKey = shownLangs.join(',');
  useEffect(() => {
    let alive = true;
    Promise.all(shownLangsKey.split(',').map(async (lang) => [lang, await getVoicesForLanguage(lang)] as const))
      .then((pairs) => { if (alive) setVoicesByLang(Object.fromEntries(pairs)); })
      .catch(() => {});
    return () => { alive = false; };
  }, [shownLangsKey]);

  /** 速度の試聴。**選んである声・いまの速度**そのままで短いサンプルを読む
   *  （速さは数字では分からないので、その場で聞けないとスライダーを詰められない）。 */
  const previewSpeechRate = () => {
    previewVoice({
      text: voiceSampleText(speechPreviewLang, voicesByLang[speechPreviewLang]?.[0]?.name ?? speechPreviewLang),
      language: speechPreviewLang,
      voice: speechVoices[speechPreviewLang],
      rate: speechRate,
    });
  };
  // ⚠️ 画面を離れたら必ず止める（試聴の途中で戻ると喋り続けるため。声のピッカーと同じ規則）。
  useEffect(() => stopSpeech, []);

  /** 文字体系1つぶんの設定＝**見出し（文字体系の名前）＋インデントした行**（言語・声・声を分ける）。
   *  言語の値は「上書きが無ければ既定」を出す（＝実際に読まれる言語）。
   *  ⚠️ **説明の ⓘ は置かない**＝タップして開くピッカーの上部に同じ文言が出るため
   *  （行に置くと二重になり、行の中に入れ子の Pressable ができて誤タップの余地も増える）。
   *  アルファベット・漢字（`collapsible`）は見出しを開閉の行にする（2026-11-26・頻繁には変えない設定のため）。
   *  閉じているときは見出しの右に言語名だけを出す。「その他の文字」の中は今のまま開いた形
   *  （見出しと言語名を同じ行に並べると長い組み合わせが収まらない＝下の注意。入れ子の折りたたみも避ける）。 */
  const speechScriptRow = (script: SpeechScript, collapsible = false) => {
    const open = !collapsible || isScriptOpen(script);
    return (
    <SettingsFocusGroup key={script} style={{ gap: 2 }}>
      {collapsible ? (
        // 開閉の行。開閉の印は先頭（「その他の文字」の行と同じ規則）。⚠️ 閉じた行だけは見出しと言語名を
        // 同じ行に並べる＝アルファベット・漢字は名前が短いので収まるが、念のため言語名は1行で「…」に縮める。
        <SettingsFocusRow onActivate={() => toggleScriptOpen(script)}>
        <Pressable style={[styles.dataRow, { gap: 6, marginBottom: open ? 6 : 0 }]} onPress={() => toggleScriptOpen(script)}>
          <Ionicons
            name={open ? 'chevron-down' : 'chevron-forward'}
            size={theme.fontSize.md}
            color={theme.colors.textSecondary}
          />
          <Text
            style={[styles.dataRowTitle, { flexShrink: 0, color: theme.colors.text, fontSize: theme.fontSize.md }]}
            maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
          >
            {t(SPEECH_SCRIPT_LABEL_KEYS[script] ?? 'settings.speechScriptLatin')}
          </Text>
          {!open && (
            <Text
              style={{ flex: 1, textAlign: 'right', color: theme.colors.primary, fontSize: theme.fontSize.sm, fontWeight: '700' }}
              numberOfLines={1}
              maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
            >
              {speechLanguageLabel(langOf(script), t, scriptOptions?.[script] ?? [])}
            </Text>
          )}
        </Pressable>
        </SettingsFocusRow>
      ) : (
        <>
        {/* ⚠️ **文字体系の名前と言語名を同じ行に置かない**＝「デーヴァナーガリー文字」と
            「スウェーデン語（スウェーデン）」が1行に収まらず、`dataRowText` が `flex:1`
            （＝残り幅にだけ収まる）なので見出しが折り返し、値ははみ出して切れる。
            文字サイズを大きくすると必ず起きるので、見出しを独立した行にして幅の取り合いを無くす。 */}
        {/* 見出しの下だけ間を空ける（gap 2＋6＝8）。子の行どうしは 2 のまま＝ひとまとまりに見せる。
            ⚠️ 詰めると、白枠いっぱいの青枠（上下へ 6 広がる＝`SettingsFocusGroup` の `bleed`）が見出しにくっつく */}
        <Text
          style={[styles.dataRowTitle, { color: theme.colors.text, fontSize: theme.fontSize.md, marginBottom: 6 }]}
          maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
        >
          {t(SPEECH_SCRIPT_LABEL_KEYS[script] ?? 'settings.speechScriptLatin')}
        </Text>
        </>
      )}
      {open && (<>
      {/* 子の行はインデントして「声」と同じ形（ラベル左・値右）に揃える。
          ⚠️ ラベルは**専用キー**（英語は `Lang`＝隣の `Voice`/`Speed` と長さを揃える）。
          表示設定のアプリ言語（`settings.language`＝「表示言語」/`Display Language`）とは別物。 */}
      <SettingsFocusRow onActivate={() => setSpeechLangModal(script)}>
      <Pressable style={[styles.dataRow, { paddingLeft: 16 }]} onPress={() => setSpeechLangModal(script)}>
        <View style={styles.dataRowText}>
          <Text style={[styles.dataRowTitle, { color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
            {t('settings.speechLanguage')}
          </Text>
        </View>
        <Text style={{ color: theme.colors.primary, fontSize: theme.fontSize.sm, fontWeight: '700' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
          {/* 地域は同じ言語が2つ以上並ぶときだけ出す（ピッカーの一覧と同じ判定にする）。
              ⚠️ **一覧の取得前は `[]`（＝地域なし）で描く**＝取得を待つあいだだけ地域つきにすると、
              解決後に縮んでちらつくうえ、その一瞬だけ行が溢れる。単独の言語が大多数なので
              `[]` の方が最終結果と一致しやすく、外れても短い側なので幅を壊さない。 */}
          {speechLanguageLabel(langOf(script), t, scriptOptions?.[script] ?? [])}
        </Text>
        <Ionicons name="chevron-forward" size={theme.fontSize.lg} color={theme.colors.iconSubtle} />
      </Pressable>
      </SettingsFocusRow>
      {speechVoiceRow(langOf(script), script)}
      {/* 「声を分ける」は「言語」「声」の後ろ（2026-11-26）＝漢字と「言語」「声」の並びがそろい、
          基本の設定の後ろに例外（混在文では分けない）が来る。ⓘ を開いても「声」の行を押し下げない。 */}
      {/* 「声を分ける」（保存値は「声を分けない」）はラテン文字にしか意味が無いので latin の行にだけ出す。
          ⚠️ 英語だけのカードには効かない（`resolveSpeechSegments` が混在文だけに適用する）ので、
          ⓘ の説明で**効かない場面まで書く**＝書かないと「オンにしたのに効かない＝壊れている」に見える。 */}
      {script === 'latin' && (
        <>
          <SettingsFocusRow style={[styles.notificationRow, { paddingLeft: 16 }]} onToggle={() => setSpeechNoMixedSwitch(!speechNoMixedSwitch)}>
            {/* ⓘ はアイコンだけで開く（ラベルのタップには何も持たせない＝アプリ全体の規約。CLAUDE.md の UI パターン） */}
            <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Text
                style={[styles.dataRowTitle, { flexShrink: 1, color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }]}
                maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
              >
                {t('settings.speechSwitchVoices')}
              </Text>
              <Pressable onPress={() => toggleInfo('speechNoMixed')} hitSlop={8}>{infoIcon('speechNoMixed')}</Pressable>
            </View>
            {/* ⚠️ 表示は「声を分ける」＝保存値（`speechNoMixedSwitch`＝分けない）の**逆**（2026-11-26）。
                既定で ON に見せるための表示だけの反転＝保存値の意味は変えない（iCloud 同期で古い版の
                端末と同じ値を共有するため。値を作り直すと意味が食い違う）。 */}
            <AppSwitch
              value={!speechNoMixedSwitch}
              onValueChange={(on) => setSpeechNoMixedSwitch(!on)}
            />
          </SettingsFocusRow>
          {/* 説明は子の行に合わせてインデントする。⚠️ 閉じているときに空の View を残さない
              （親が `gap` を持つので、中身が無くても隙間だけ空いてしまう）。 */}
          {openInfos.has('speechNoMixed') && (
            <SettingsFocusBarrier style={{ paddingLeft: 16 }}>
              {infoBox('speechNoMixed', 'settings.speechSwitchVoicesHint')}
            </SettingsFocusBarrier>
          )}
        </>
      )}
      </>)}
    </SettingsFocusGroup>
    );
  };

  /** その言語を読む声の行。**声が1つしか無いと分かったら**引っ込める（選ぶ意味が無いため）。
   *  言語行と同じく ⓘ は置かない（声ピッカーの上部に同じ文言が出る）。 */
  const speechVoiceRow = (language: string, script: SpeechScript) => {
    const list = voicesByLang[language];
    // ⚠️ **未取得（undefined）のあいだは出す側に倒す**＝言語の行（`isScriptSelectable`）と同じ規則。
    //    ここだけ「無ければ出さない」にしていたため、画面を開くたびに行が一拍おいて現れていた。
    //    取得できて「1つ以下」と分かったときだけ消える。
    if (list && list.length < 2) return null;
    const selected = list?.find((v) => v.identifier === speechVoices[language]);
    // 未取得のうちは、上書きが保存されている言語だけ**名前が分からない**ので空にする
    // （「自動」と出すと一瞬だけ違う値を見せることになる）。上書きが無ければ結果は「自動」で確定。
    const valueText = selected ? selected.name
      : !list && speechVoices[language] ? ''
      : t('settings.speechVoiceAuto');
    return (
      <SettingsFocusRow onActivate={() => setSpeechVoiceModal({ language, script })}>
      <Pressable style={[styles.dataRow, { paddingLeft: 16 }]} onPress={() => setSpeechVoiceModal({ language, script })}>
        <View style={styles.dataRowText}>
          <Text style={[styles.dataRowTitle, { color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
            {t('settings.speechVoice')}
          </Text>
        </View>
        <Text style={{ color: theme.colors.primary, fontSize: theme.fontSize.sm, fontWeight: '700' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
          {valueText}
        </Text>
        <Ionicons name="chevron-forward" size={theme.fontSize.lg} color={theme.colors.iconSubtle} />
      </Pressable>
      </SettingsFocusRow>
    );
  };

  const speechCard = (
      <SettingsFocusGroup frame style={[styles.card, { backgroundColor: theme.colors.surface }]}>
        {/* 説明は ⓘ に畳む（目標・タイマーの各カードと同じ形）。常時表示だとここだけ浮く。 */}
        <SettingsFocusRow {...sectionKeys('speech')}>
        <CollapsibleSectionTitle
          title={t('settings.speech')}
          titleStyle={sectionTitleStyle}
          wrapStyle={styles.sectionTitleWrap}
          blankTapToggles
          collapsed={isCollapsed('speech')}
          onToggle={() => toggleStudySection('speech')}
          onInfo={() => toggleInfo('speech')}
          infoOpen={openInfos.has('speech')}
          summary={speechSummary}
        />
        </SettingsFocusRow>
        {infoBox('speech', 'settings.speechHint')}
        {!isCollapsed('speech') && (<>
        <SettingsFocusRow style={styles.notificationRow} onToggle={() => setSpeechEnabled(!speechEnabled)}>
          <Text style={[styles.notificationLabel, { color: theme.colors.text, fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
            {t('settings.speechEnable')}
          </Text>
          <AppSwitch
            value={speechEnabled}
            onValueChange={setSpeechEnabled}
          />
        </SettingsFocusRow>

        {speechEnabled && (
          <>
            {/* 052：自動読み上げ（Pro）。行タップで4択（オフ／表面／裏面／両面）の一覧を開く。
                非 Pro は鍵アイコン＋値は常に「オフ」＋タップで paywall（デッキ編集の読み上げ行と同じ形）。
                ⚠️ 値の表示は `effectiveSpeechAuto`＝適用側と同じ判定を使う（保存値をそのまま出すと、
                体験終了後に「両面」と出ているのに読まれない＝オンに見えるのに効いていない状態になる）。 */}
            <SettingsFocusRow onActivate={() => { if (isPro) setSpeechAutoModal(true); else router.push('/paywall'); }}>
            <Pressable
              style={styles.dataRow}
              onPress={() => { if (isPro) setSpeechAutoModal(true); else router.push('/paywall'); }}
            >
              {/* ⚠️ ⓘ の Pressable は**アイコンだけ**に留める（「その他の文字体系」の行と同じ形）＝ラベルは
                  行の一部なのでタップで一覧が開く。「声を分ける」のようにラベルまで ⓘ に含めるのは、
                  行の残りがスイッチで、ラベルのタップに他の役目が無い行だけ。 */}
              <View style={[styles.dataRowText, { flexDirection: 'row', alignItems: 'center', gap: 6 }]}>
                <Text style={[styles.dataRowTitle, { flexShrink: 1, color: theme.colors.text, fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                  {t('settings.speechAuto')}
                </Text>
                <Pressable onPress={() => toggleInfo('speechAuto')} hitSlop={8}>
                  {infoIcon('speechAuto')}
                </Pressable>
              </View>
              <Text style={{ color: theme.colors.primary, fontSize: theme.fontSize.sm, fontWeight: '700' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                {t(SPEECH_AUTO_LABEL_KEYS[effectiveSpeechAuto])}
              </Text>
              {!isPro && <Ionicons name="lock-closed" size={theme.fontSize.sm} color={theme.colors.primary} />}
              <Ionicons name="chevron-forward" size={theme.fontSize.lg} color={theme.colors.iconSubtle} />
            </Pressable>
            </SettingsFocusRow>
            {infoBox('speechAuto', 'settings.speechAutoHint')}

            {/* 速度＝3択のプリセット＋値の行（FSRS の保持率と同じ形）。タップで決まる3つで
                足りる人はそれだけ、詰めたい人は値の行から 0.05 刻みのスライダーを開く。
                ⚠️ **▶ の試聴はここでは省略できない**＝保持率の「90%」と違って速度は
                聞かないと分からず、その場で確かめられないとスライダーを詰められない
                （声のピッカーまで開きに行く往復になる）。 */}
            {/* 053：速度は1フォーカスにまとめる＝H/L で 0.05 刻み・1/2/3 でプリセット・S で試聴 */}
            <SettingsFocusRow
              style={{ gap: 6 }}
              {...sliderKeys('speechRate')}
              onSelect={(i) => { const r = SPEECH_RATE_PRESETS[i]; if (r !== undefined && r !== speechRate) setSpeechRate(r); }}
              onPreview={previewSpeechRate}
            >
              {sliderRow('speechRate', (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 }}>
                  <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, fontWeight: '600', flexShrink: 1 }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                    {t('settings.speechRate')}
                  </Text>
                  {/* ▶ は行の内側の Pressable＝試聴が先に取る（行タップはダイアログ）。 */}
                  <Pressable onPress={previewSpeechRate} hitSlop={8} accessibilityLabel={t('settings.speechVoicePreview')}>
                    <Ionicons name="play-circle-outline" size={Math.max(theme.fontSize.lg, 22)} color={theme.colors.primary} />
                  </Pressable>
                </View>
              ), speechRateLabel(speechRate, t))}
              <View style={[styles.segmented, { backgroundColor: theme.colors.background }]}>
                {SPEECH_RATE_PRESETS.map((r, i) => {
                  const active = r === speechRate;
                  const labelKey = (['settings.speechRateSlow', 'settings.speechRateNormal', 'settings.speechRateFast'] as const)[i];
                  return (
                    <Pressable
                      key={r}
                      style={[styles.segment, active && { backgroundColor: theme.colors.surface }]}
                      onPress={() => setSpeechRate(r)}
                    >
                      <Text
                        style={[
                          styles.segmentText,
                          { color: active ? theme.colors.primary : theme.colors.textSecondary, fontSize: theme.fontSize.sm },
                          active && styles.segmentTextActive,
                        ]}
                        maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
                      >
                        {t(labelKey)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </SettingsFocusRow>

            {/* 050：文字体系ごとに言語を決める。ハングル・タイ文字などは1対1で決まるので
                行を出さない（選ばせる意味が無く設定画面が無駄に伸びる）。
                複数の言語が同じ文字を使うものだけ＝`CONFIGURABLE_SCRIPTS` を出す。 */}
            <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, fontWeight: '600' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
              {t('settings.speechScriptSection')}
            </Text>
            {speechScriptRow('latin', true)}
            {speechScriptRow('han', true)}

            {/* 端末に選択肢が2つ以上ある文字体系が1つも無ければ、この行ごと出さない */}
            {visibleOtherScripts.length > 0 && (
              <>
                <SettingsFocusRow onActivate={() => setSpeechOtherScriptsOpen((v) => !v)}>
                <Pressable style={[styles.dataRow, { gap: 6 }]} onPress={() => setSpeechOtherScriptsOpen((v) => !v)}>
                  {/* 開閉の印は先頭（末尾の `>` は「開く」行の印＝`CollapsibleSectionTitle` と同じ規則） */}
                  <Ionicons
                    name={speechOtherScriptsOpen ? 'chevron-down' : 'chevron-forward'}
                    size={theme.fontSize.md}
                    color={theme.colors.textSecondary}
                  />
                  <View style={[styles.dataRowText, { flexDirection: 'row', alignItems: 'center', gap: 6 }]}>
                    <Text style={[styles.dataRowTitle, { color: theme.colors.text, fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                      {t('settings.speechScriptOthers')}
                    </Text>
                    <Pressable onPress={() => toggleInfo('speechScriptOthers')} hitSlop={8}>
                      {infoIcon('speechScriptOthers')}
                    </Pressable>
                  </View>
                </Pressable>
                </SettingsFocusRow>
                {infoBox('speechScriptOthers', 'settings.speechScriptOthersHint')}
                {speechOtherScriptsOpen && visibleOtherScripts.map((s) => speechScriptRow(s))}
              </>
            )}
          </>
        )}
        </>)}
      </SettingsFocusGroup>
  );

  // 052：自動読み上げの一覧（アプリ設定側なので「アプリ設定に従う」の行は出さない）
  const speechAutoModalEl = (
    <SpeechAutoModal
      visible={speechAutoModal}
      value={speechAuto}
      onSelect={(mode) => { if (mode) setSpeechAuto(mode); }}
      onClose={() => setSpeechAutoModal(false)}
    />
  );

  const speechVoiceModalEl = (
    <SpeechVoiceModal
      visible={speechVoiceModal !== null}
      language={speechVoiceModal?.language ?? 'en-US'}
      peers={speechVoiceModal ? scriptOptions?.[speechVoiceModal.script] ?? [] : undefined}
      value={speechVoiceModal ? speechVoices[speechVoiceModal.language] ?? null : null}
      onSelect={(id) => { if (speechVoiceModal) setSpeechVoice(speechVoiceModal.language, id); }}
      onClose={() => setSpeechVoiceModal(null)}
    />
  );

  /** 数値スライダーのダイアログ。⚠️ **開いているときだけマウントする**＝閉じると config が
   *  null になるので、常時マウントだと閉じた瞬間に中身が空のダイアログを描くことになる。 */
  const sliderModalEl = (<>
    {sliderConfig && (
    <ValueSliderModal
      visible
      title={sliderConfig.title}
      value={sliderConfig.value}
      min={sliderConfig.min}
      max={sliderConfig.max}
      step={sliderConfig.step}
      bigStep={sliderConfig.bigStep}
      format={sliderConfig.format}
      onChange={sliderConfig.onChange}
      onClose={() => setSliderModal(null)}
    />
    )}
    {timerModal && (
      <TimerSliderModal
        initialFocus={timerModal.focus}
        summaryLines={studyTimerCycles < 2
          ? [t('settings.studyTimerSummary', { minutes: studyTimerMinutes }), '']
          : [t('settings.studyTimerPlanSets', { minutes: studyTimerMinutes, cycles: studyTimerCycles }),
             studyTimerBreakMinutes === 0
               ? t('settings.studyTimerPlanNoBreak')
               : t('settings.studyTimerPlanBreak', { break: studyTimerBreakMinutes })]}
        items={{
          timerMinutes: sliderConfigFor('timerMinutes'),
          // ⚠️ `handleCyclesChange` は通らない＝許可は閉じたときに求める（`closeTimerModal`）
          cycles: { ...sliderConfigFor('cycles'), onChange: setStudyTimerCycles },
          breakMinutes: sliderConfigFor('breakMinutes'),
        }}
        onClose={closeTimerModal}
      />
    )}
  </>);

  const speechLangModalScript = speechLangModal ?? 'latin';
  const speechLangModalEl = (
    <SpeechLanguageModal
      visible={speechLangModal !== null}
      script={speechLangModalScript}
      value={speechScriptLangs[speechLangModalScript] ?? SCRIPT_DEFAULT_LANGS[speechLangModalScript]}
      // null＝「上書きしない」はデッキ側だけの概念（`allowInherit` を渡していないので来ない）
      onSelect={(code) => { if (code) setSpeechScriptLang(speechLangModalScript, code); }}
      onClose={() => setSpeechLangModal(null)}
    />
  );

  // 全画面で開始（無料）。ⓘ はアイコンだけで開く（アプリ全体の規約）
  const fullscreenCard = (
    <SettingsFocusGroup frame style={[styles.card, { backgroundColor: theme.colors.surface }]}>
      <SettingsFocusRow style={styles.notificationRow} onToggle={() => setStudyStartFullscreen(!studyStartFullscreen)}>
        {/* 折りたためるカードの見出しと文字の開始位置をそろえる（見出しは先頭に開閉の印がある） */}
        <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: collapsibleIndent }}>
          <Text style={[styles.notificationLabel, { flex: 0, flexShrink: 1, color: theme.colors.text, fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
            {t('settings.studyStartFullscreen')}
          </Text>
          <Pressable onPress={() => toggleInfo('startFullscreen')} hitSlop={8}>{infoIcon('startFullscreen')}</Pressable>
        </View>
        <AppSwitch value={studyStartFullscreen} onValueChange={setStudyStartFullscreen} />
      </SettingsFocusRow>
      {infoBox('startFullscreen', 'settings.studyStartFullscreenInfo')}
    </SettingsFocusGroup>
  );

  // 非 Pro でも直接到達しうるので、ロック状態はここでも提示する（ペイウォールへ誘導）。
  if (!isPro) {
    return (
      <SettingsDetail
        title={t('settings.studySettings')}
        // 読み上げの言語/声のモーダルは自前で Esc を持つ＝開いている間はこの画面のキーを手放す
        // （両方が登録すると Esc でモーダルが閉じると同時に画面まで戻る）
        suspendKeys={speechLangModal !== null || speechVoiceModal !== null || speechAutoModal || sliderModal !== null || timerModal !== null}
        shortcutGroups={shortcutGroups}
        // 非 Pro でも目標枚数・読み上げ（ともに無料）の i アイコンが開けるので、
        // Pro 側と同じく「開いている説明があれば先に閉じる」を渡す
        // （目標 OFF の確認ダイアログ＝アラートは表示中にキーを独占する＝054 ので、ここでは閉じない）
        onBack={(direct) => {
          if (!direct && openInfos.size > 0) { setOpenInfos(new Set()); return; }
          router.back();
        }}
      >
        <SettingsFocusCard onPress={() => router.push('/paywall')} onActivate={() => router.push('/paywall')}>
          <View style={styles.proRow}>
            <View style={{ flex: 1, gap: 2 }}>
              <View style={styles.proTitleRow}>
                {/* 046: 画面タイトルと同じ「学習設定」だと、同じ画面に無料の目標枚数が並ぶため
                    何がロックされているのか伝わらない。ロック対象を具体名で示す。 */}
                <Text style={[styles.proTitle, { color: theme.colors.text, fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                  {t('settings.studyProLockTitle')}
                </Text>
                <Ionicons name="lock-closed" size={theme.fontSize.sm} color={theme.colors.primary} />
              </View>
              <Text style={[styles.proSubtitle, { color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                {t('settings.fsrsLockedSubtitle')}
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={theme.fontSize.lg} color={theme.colors.iconSubtle} />
          </View>
        </SettingsFocusCard>
        {fullscreenCard}
        {goalCard}
        {speechCard}
        {goalConflictModal}
        {speechLangModalEl}
        {speechVoiceModalEl}
        {speechAutoModalEl}
        {sliderModalEl}
      </SettingsDetail>
    );
  }

  return (
    <SettingsDetail
      title={t('settings.studySettings')}
      // 上（非 Pro 分岐）と同じ理由でモーダル表示中はキーを手放す
      suspendKeys={speechLangModal !== null || speechVoiceModal !== null || speechAutoModal || sliderModal !== null || timerModal !== null}
      shortcutGroups={shortcutGroups}
      onBack={(direct) => {
        if (!direct && openInfos.size > 0) { setOpenInfos(new Set()); return; }
        router.back();
      }}
    >
      {/* FSRSカスタマイズ */}
      <SettingsFocusGroup frame style={[styles.card, { backgroundColor: theme.colors.surface }]}>
        <SettingsFocusRow {...sectionKeys('fsrs')}>
        <CollapsibleSectionTitle
          title={t('settings.fsrs')}
          titleStyle={sectionTitleStyle}
          wrapStyle={styles.sectionTitleWrap}
          blankTapToggles
          collapsed={isCollapsed('fsrs')}
          onToggle={() => toggleStudySection('fsrs')}
          summary={fsrsSummary}
        />
        </SettingsFocusRow>
        {!isCollapsed('fsrs') && (<>
        {/* 目標保持率＋3択のプリセット（読み上げの速度と同じ形・2026-11-21）＝値の行が上・3択が下。
            1フォーカスにまとめる＝H/L で 1%・⇧H/⇧L で 5%・1/2/3 でプリセット・Return でダイアログ。
            ⓘ の説明は値の行のすぐ下（アイコンの近く）に開く */}
        <SettingsFocusRow
          style={{ gap: 6 }}
          {...sliderKeys('retention')}
          onSelect={(i) => { const p = FSRS_PRESET_ORDER[i]; if (p && p !== fsrsPreset) handleFsrsPresetSelect(p); }}
        >
          {sliderRow('retention', (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }}>
              <Text style={[styles.fsrsSubLabel, { color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, fontWeight: '600', flexShrink: 1 }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                {t('settings.fsrsRetention')}
              </Text>
              <Pressable onPress={() => toggleInfo('retention')} hitSlop={8}>{infoIcon('retention')}</Pressable>
            </View>
          ), `${Math.round(fsrsDesiredRetention * 100)}%`)}
          {infoBox('retention', 'settings.fsrsRetentionInfo')}
          <View style={[styles.segmented, { backgroundColor: theme.colors.background }]}>
            {FSRS_PRESET_ORDER.map((preset) => {
              const active = FSRS_PRESET_RETENTION[preset] === fsrsDesiredRetention;
              const labelKey = ({
                exam: 'settings.fsrsPresetFocus',
                standard: 'settings.fsrsPresetStandard',
                longTerm: 'settings.fsrsPresetLongTerm',
              } as const)[preset];
              return (
                <Pressable
                  key={preset}
                  style={[styles.segment, active && { backgroundColor: theme.colors.surface }]}
                  onPress={() => handleFsrsPresetSelect(preset)}
                >
                  <Text style={[
                    styles.segmentText,
                    { color: active ? theme.colors.primary : theme.colors.textSecondary, fontSize: theme.fontSize.sm },
                    active && styles.segmentTextActive,
                  ]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                    {t(labelKey)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </SettingsFocusRow>
        </>)}
      </SettingsFocusGroup>

      {/* 学習タイマー（036・Pro）。説明は常時表示せず、i アイコンのタップで展開（目標保持率と同じ流儀） */}
      <SettingsFocusGroup frame style={[styles.card, { backgroundColor: theme.colors.surface }]}>
        <SettingsFocusRow {...sectionKeys('timer')}>
        <CollapsibleSectionTitle
          title={t('settings.studyTimer')}
          titleStyle={sectionTitleStyle}
          wrapStyle={styles.sectionTitleWrap}
          blankTapToggles
          collapsed={isCollapsed('timer')}
          onToggle={() => toggleStudySection('timer')}
          onInfo={() => toggleInfo('general')}
          infoOpen={openInfos.has('general')}
          summary={timerSummary}
        />
        </SettingsFocusRow>
        {infoBox('general', 'settings.studyTimerInfo')}
        {!isCollapsed('timer') && (<>
        <SettingsFocusRow style={styles.notificationRow} onToggle={() => setStudyTimerEnabled(!studyTimerEnabled)}>
          <Text style={[styles.notificationLabel, { color: theme.colors.text, fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
            {t('settings.studyTimerEnable')}
          </Text>
          <AppSwitch
            value={studyTimerEnabled}
            onValueChange={setStudyTimerEnabled}
          />
        </SettingsFocusRow>

        {studyTimerEnabled && (
          <>
            {/* ⚠️ 「ラベル＋青い値」の行は**ラベル側に `flexShrink: 1`** を入れてある。入れないと
                どちらも縮まないため、翻訳が長い言語＋文字サイズ最大でラベルが値を画面外へ押し出す
                （スペイン語の「休憩」＝`Duración del descanso` で実際に起きた）。ⓘ つきのラベルは
                Pressable ごと縮ませないと中の Text が折り返せない。 */}
            {/* 時間（1〜60分） */}
            <SettingsFocusRow {...sliderKeys('timerMinutes')}>
            {sliderRow('timerMinutes', (
              <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, fontWeight: '600', flexShrink: 1 }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                {t('settings.studyTimerMinutes')}
              </Text>
            ), t('settings.studyTimerMinutesValue', { n: studyTimerMinutes }))}
            </SettingsFocusRow>

            {/* 繰り返し回数（039 ポモドーロ・1〜12回。1回＝従来の単発タイマー） */}
            <SettingsFocusRow style={{ gap: 6 }} {...sliderKeys('cycles')}>
              {sliderRow('cycles', (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }}>
                  <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, fontWeight: '600', flexShrink: 1 }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                    {t('settings.studyTimerCycles')}
                  </Text>
                  <Pressable onPress={() => toggleInfo('cycles')} hitSlop={8}>{infoIcon('cycles')}</Pressable>
                </View>
              ), t('settings.studyTimerCyclesValue', { n: studyTimerCycles }))}
              {infoBox('cycles', 'settings.studyTimerCyclesInfo')}
            </SettingsFocusRow>

            {/* 休憩時間（1〜30分）＋通知注記。繰り返し2回以上のときだけ意味を持つ */}
            {studyTimerCycles >= 2 && (
              <SettingsFocusRow style={{ gap: 6 }} {...sliderKeys('breakMinutes')}>
                {sliderRow('breakMinutes', (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }}>
                    <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, fontWeight: '600', flexShrink: 1 }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                      {t('settings.studyTimerBreakMinutes')}
                    </Text>
                    <Pressable onPress={() => toggleInfo('break')} hitSlop={8}>{infoIcon('break')}</Pressable>
                  </View>
                ), studyTimerBreakMinutes === 0
                  ? t('settings.studyTimerBreakNone')
                  : t('settings.studyTimerMinutesValue', { n: studyTimerBreakMinutes }))}
                {infoBox('break', 'settings.studyTimerBreakNotice')}
              </SettingsFocusRow>
            )}

            {/* 円の表示（常に / 開始時 / オフ） */}
            <SettingsFocusRow style={{ gap: 6 }} {...segmentKeys(STUDY_TIMER_ELEMENT_MODES, studyTimerRing, setStudyTimerRing)}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, fontWeight: '600' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                  {t('settings.studyTimerRingVisible')}
                </Text>
                <Pressable onPress={() => toggleInfo('ring')} hitSlop={8}>{infoIcon('ring')}</Pressable>
              </View>
              <View style={[styles.segmented, { backgroundColor: theme.colors.background }]}>
                {STUDY_TIMER_ELEMENT_MODES.map((mode) => {
                  const active = mode === studyTimerRing;
                  return (
                    <Pressable
                      key={mode}
                      style={[styles.segment, active && { backgroundColor: theme.colors.surface }]}
                      onPress={() => setStudyTimerRing(mode)}
                    >
                      <Text style={[
                        styles.segmentText,
                        { color: active ? theme.colors.primary : theme.colors.textSecondary, fontSize: theme.fontSize.sm },
                        active && styles.segmentTextActive,
                      ]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                        {modeLabel(mode)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {infoBox('ring', 'settings.studyTimerRingInfo')}
            </SettingsFocusRow>

            {/* 残り時間の表示（常に / 開始時 / オフ） */}
            <SettingsFocusRow style={{ gap: 6 }} {...segmentKeys(STUDY_TIMER_ELEMENT_MODES, studyTimerTime, setStudyTimerTime)}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, fontWeight: '600' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                  {t('settings.studyTimerShowTime')}
                </Text>
                <Pressable onPress={() => toggleInfo('time')} hitSlop={8}>{infoIcon('time')}</Pressable>
              </View>
              <View style={[styles.segmented, { backgroundColor: theme.colors.background }]}>
                {STUDY_TIMER_ELEMENT_MODES.map((mode) => {
                  const active = mode === studyTimerTime;
                  return (
                    <Pressable
                      key={mode}
                      style={[styles.segment, active && { backgroundColor: theme.colors.surface }]}
                      onPress={() => setStudyTimerTime(mode)}
                    >
                      <Text style={[
                        styles.segmentText,
                        { color: active ? theme.colors.primary : theme.colors.textSecondary, fontSize: theme.fontSize.sm },
                        active && styles.segmentTextActive,
                      ]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                        {modeLabel(mode)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {infoBox('time', 'settings.studyTimerTimeInfo')}
            </SettingsFocusRow>

            {/* 終了時の動作。046 の「達成時の動作」と同じ3択セグメント。
                **「なし」でも満円だけは残る**ので、円/残り時間を両方「なし」にしても
                時間切れの合図が画面から消えることはない（説明文にもその1行を入れてある）。 */}
            <SettingsFocusRow style={{ gap: 6 }} {...segmentKeys(['alert', 'blink', 'none'] as StudyTimerEndBehavior[], studyTimerEndBehavior, setStudyTimerEndBehavior)}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, fontWeight: '600' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                  {t('settings.studyTimerEndBehavior')}
                </Text>
                <Pressable onPress={() => toggleInfo('end')} hitSlop={8}>{infoIcon('end')}</Pressable>
              </View>
              <View style={[styles.segmented, { backgroundColor: theme.colors.background }]}>
                {(['alert', 'blink', 'none'] as StudyTimerEndBehavior[]).map((behavior) => {
                  const active = behavior === studyTimerEndBehavior;
                  return (
                    <Pressable
                      key={behavior}
                      style={[styles.segment, active && { backgroundColor: theme.colors.surface }]}
                      onPress={() => setStudyTimerEndBehavior(behavior)}
                    >
                      <Text style={[
                        styles.segmentText,
                        { color: active ? theme.colors.primary : theme.colors.textSecondary, fontSize: theme.fontSize.sm },
                        active && styles.segmentTextActive,
                      ]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                        {t(behavior === 'alert'
                          ? 'settings.studyTimerEndAlert'
                          : behavior === 'blink'
                            ? 'settings.studyTimerEndBlink'
                            : 'settings.studyTimerEndNone')}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {infoBox('end', 'settings.studyTimerEndInfo')}
            </SettingsFocusRow>
          </>
        )}
        </>)}
      </SettingsFocusGroup>

      {fullscreenCard}

      {goalCard}
      {speechCard}
      {goalConflictModal}
      {speechLangModalEl}
      {speechVoiceModalEl}
      {speechAutoModalEl}
      {sliderModalEl}
    </SettingsDetail>
  );
}
