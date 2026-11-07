import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isLiquidGlassAvailable } from 'expo-glass-effect';
import { Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';

import { AppSwitch } from '@/components/AppSwitch';
import { LanguagePickerModal } from '@/components/settings/LanguagePickerModal';
import { SegmentedCard } from '@/components/settings/SegmentedCard';
import { SettingsDetail } from '@/components/settings/SettingsDetail';
import { SettingsFocusCard } from '@/components/settings/settingsFocus';
import { settingsStyles as styles } from '@/components/settings/styles';

import { resolveSystemLanguage, SUPPORTED_LANGUAGES } from '@/lib/i18n';
import { languageNameFont } from '@/lib/languageNameFont';
import { useTheme, MAX_FONT_MULTIPLIER } from '@/lib/theme';
import { CARD_THEME_NAMES, CARD_THEMES, FREE_CARD_THEMES, type CardThemeName } from '@/lib/theme/cardThemes';
import { useSettingsStore, type InitialFilterPreference } from '@/store/settings';
import { useThemeStore, type ColorSchemePreference, type FontSizePreference } from '@/store/theme';
import { useProStore } from '@/store/pro';

export default function DisplaySettingsScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const theme = useTheme();
  const { preference, setPreference, fontSizePreference, setFontSizePreference } = useThemeStore();
  const {
    initialFilterPreference, setInitialFilterPreference,
    keyboardShortcutsEnabled, setKeyboardShortcutsEnabled,
    liquidGlassEnabled, setLiquidGlassEnabled,
    cardThemePreference, setCardThemePreference,
    languagePreference, setLanguagePreference,
  } = useSettingsStore();
  const { isPro } = useProStore();
  const [langModal, setLangModal] = useState(false);

  // 「システム」を選んでいるときは**実際に使われる言語**まで出す（「システム」だけだと結果が分からない）。
  // 言語名の部分だけ言語ごとのフォントで描く（`languageNameFont`）＝「システム（简体中文）」の
  // 「システム（）」は UI 言語のまま。文言の型は翻訳側にあるので、言語名の位置で分けて組む。
  const systemLang = resolveSystemLanguage();
  const shownLang = languagePreference === 'system' ? systemLang : languagePreference;
  const NAME_MARK = '\u0000';
  const [labelBefore, labelAfter = ''] = languagePreference === 'system'
    ? t('settings.languageSystemResolved', { language: NAME_MARK }).split(NAME_MARK)
    : ['', ''];

  function handleCardThemeSelect(name: CardThemeName) {
    // 無料配色（default / paper）は常に選択可。それ以外は Pro 限定でペイウォールへ誘導。
    if (!FREE_CARD_THEMES.includes(name) && !isPro) {
      router.push('/paywall');
      return;
    }
    setCardThemePreference(name);
  }

  const palette = CARD_THEMES[theme.dark ? 'dark' : 'light'];

  // 053：カラーテーマの H/L。⚠️ 非 Pro は鍵付き（Pro 限定）を飛ばす＝タップでは paywall へ移るが、
  // 送るたびに paywall が開くとキー操作が成立しない。鍵付きへはタップで到達できる。端で止める。
  const swatchViewportWRef = useRef(0);
  function stepCardTheme(dir: 1 | -1) {
    const i = CARD_THEME_NAMES.indexOf(cardThemePreference);
    for (let j = i + dir; j >= 0 && j < CARD_THEME_NAMES.length; j += dir) {
      const name = CARD_THEME_NAMES[j];
      if (!isPro && !FREE_CARD_THEMES.includes(name)) continue;
      setCardThemePreference(name);
      // 選んだ見本が見えるよう、横スクロールをその見本が中央に来る位置へ。
      const x = j * SWATCH_ITEM_TOTAL_WIDTH - (swatchViewportWRef.current - SWATCH_ITEM_WIDTH) / 2;
      swatchScrollRef.current?.scrollTo({ x: Math.max(0, x), animated: true });
      return;
    }
  }

  const shortcutSections = [
    { title: t('shortcut.catFocus'), items: [
      { key: 'J / K', descKey: 'shortcut.focusNextPrev' },
      { key: '1–3', descKey: 'shortcut.settingValueChoice' },
      { key: 'Return', descKey: 'shortcut.settingActivate' },
      { key: 'Space', descKey: 'shortcut.settingToggle' },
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
    { title: t('settings.display'), sections: shortcutSections },
    { title: t('shortcut.catLanguagePicker'), sections: [
      { title: t('shortcut.catFocus'), items: [
        { key: 'J / K', descKey: 'shortcut.focusNextPrev' },
        { key: 'Return', descKey: 'shortcut.pickAndClose' },
      ] },
    ] },
  ];

  // 選択中テーマがスクロール領域の右半分にある場合、初期表示でその近くまで自動スクロール。
  // useState の init 関数でマウント時の値だけを使うことで、後続のタップ→再レンダリングでも
  // contentOffset の参照が変わらず、iOS の ScrollView がスクロール位置をリセットしない。
  const swatchScrollRef = useRef<ScrollViewInstance>(null);
  const SWATCH_ITEM_WIDTH = 104;
  const SWATCH_ITEM_TOTAL_WIDTH = SWATCH_ITEM_WIDTH + 8; // width + gap
  const [initialContentOffset] = useState(() => {
    const idx = CARD_THEME_NAMES.indexOf(cardThemePreference);
    const x = idx >= 3 ? (idx - 2) * SWATCH_ITEM_TOTAL_WIDTH : 0;
    return { x, y: 0 };
  });
  useEffect(() => {
    // Android フォールバック（iOS は contentOffset で位置済み）
    if (initialContentOffset.x > 0) {
      swatchScrollRef.current?.scrollTo({ ...initialContentOffset, animated: false });
    }
  }, [initialContentOffset]);

  return (
    <SettingsDetail
      title={t('settings.display')}
      // 言語ピッカーは自前で Esc を持つ＝開いている間はこの画面のキーを手放す
      suspendKeys={langModal}
      shortcutGroups={shortcutGroups}
    >
      <SegmentedCard
        label={t('settings.theme')}
        options={[
          { value: 'light' as ColorSchemePreference, label: t('settings.themeLight') },
          { value: 'dark' as ColorSchemePreference, label: t('settings.themeDark') },
          { value: 'system' as ColorSchemePreference, label: t('settings.themeSystem') },
        ]}
        value={preference}
        onChange={setPreference}
      />

      <SegmentedCard
        label={t('settings.fontSize')}
        options={[
          { value: 'small' as FontSizePreference, label: t('settings.fontSizeSmall') },
          { value: 'medium' as FontSizePreference, label: t('settings.fontSizeMedium') },
          { value: 'large' as FontSizePreference, label: t('settings.fontSizeLarge') },
        ]}
        value={fontSizePreference}
        onChange={setFontSizePreference}
      />

      <SegmentedCard
        label={t('settings.initialFilter')}
        info={t('settings.initialFilterInfo')}
        options={[
          { value: 'all' as InitialFilterPreference, label: t('common.all') },
          { value: 'review' as InitialFilterPreference, label: t('common.due') },
          { value: 'none' as InitialFilterPreference, label: t('settings.initialFilterNone') },
        ]}
        value={initialFilterPreference}
        onChange={setInitialFilterPreference}
      />

      {/* 言語はセグメントにしない＝対応言語が増えるたびに区画が増えて破綻するため
          （他の設定は3択固定）。現在の言語を出し、タップで一覧（先頭が「システム」）。
          ⚠️ **見出しと値は縦に積む**（1行に [見出し][値][>] を詰めない）＝`flex:1` の見出しが
          折り返して値が消えるため（フォントサイズ「大」＋長い言語名／訳語で顕在化する。読み上げ
          設定の文字体系の行と同じ理由）。この画面の他のカードと同じ「見出し → その下に
          コントロール」の形にも揃う。 */}
      <SettingsFocusCard onPress={() => setLangModal(true)} onActivate={() => setLangModal(true)}>
        <Text style={[styles.sectionLabel, { color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
          {t('settings.language')}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text style={{ flex: 1, color: theme.colors.primary, fontSize: theme.fontSize.md, fontWeight: '700' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
            {labelBefore}
            <Text style={languageNameFont(shownLang)}>{SUPPORTED_LANGUAGES[shownLang]}</Text>
            {labelAfter}
          </Text>
          <Ionicons name="chevron-forward" size={theme.fontSize.lg} color={theme.colors.iconSubtle} />
        </View>
      </SettingsFocusCard>

      <SettingsFocusCard onLeft={() => stepCardTheme(-1)} onRight={() => stepCardTheme(1)}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text style={[styles.sectionLabel, { color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
            {t('settings.colorTheme')}
          </Text>
          {!isPro && (
            <View style={[cardThemeStyles.proBadge, { backgroundColor: theme.colors.primary }]}>
              <Text style={{ color: '#FFF', fontSize: theme.fontSize.xs, fontWeight: '700' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                {t('pro.badge')}
              </Text>
            </View>
          )}
        </View>
        <ScrollView
          ref={swatchScrollRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={cardThemeStyles.swatchRow}
          contentOffset={initialContentOffset}
          onLayout={(e) => { swatchViewportWRef.current = e.nativeEvent.layout.width; }}
        >
          {CARD_THEME_NAMES.map((name) => {
            const p = palette[name];
            const isSelected = cardThemePreference === name;
            const isLocked = !FREE_CARD_THEMES.includes(name) && !isPro;
            return (
              <Pressable
                key={name}
                onPress={() => handleCardThemeSelect(name)}
                style={cardThemeStyles.swatchItem}
              >
                <View
                  style={[
                    cardThemeStyles.swatch,
                    { backgroundColor: p.background, borderColor: isSelected ? theme.colors.primary : p.border },
                    isSelected && cardThemeStyles.swatchSelected,
                  ]}
                >
                  {/* 内側にメモ背景プレビューを小さく描いてテーマ感を出す */}
                  <View style={[cardThemeStyles.swatchMemoStripe, { backgroundColor: p.memoBackground }]} />
                  {isSelected && (
                    <View style={[cardThemeStyles.swatchCheck, { backgroundColor: theme.colors.primary }]}>
                      <Ionicons name="checkmark-sharp" size={16} color="#FFF" />
                    </View>
                  )}
                  {isLocked && (
                    <View style={cardThemeStyles.swatchLock}>
                      <Ionicons name="lock-closed" size={14} color={theme.colors.primary} />
                    </View>
                  )}
                </View>
                <Text
                  style={{
                    color: isSelected ? theme.colors.primary : theme.colors.text,
                    fontSize: theme.fontSize.sm,
                    fontWeight: isSelected ? '700' : '500',
                    marginTop: 6,
                    textAlign: 'center',
                  }}
                  maxFontSizeMultiplier={theme.fontSize.md / theme.fontSize.sm}
                  numberOfLines={1}
                >
                  {t(`settings.colorThemeName.${name}`)}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </SettingsFocusCard>

      {/* ボタンの Liquid Glass。効かない iOS 26 より前の端末では行ごと出さない */}
      {isLiquidGlassAvailable() && (
        <SettingsFocusCard onToggle={() => setLiquidGlassEnabled(!liquidGlassEnabled)}>
          <Text style={[styles.sectionLabel, { color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
            {t('settings.liquidGlass')}
          </Text>
          <View style={styles.notificationRow}>
            <Text style={[styles.notificationLabel, { color: theme.colors.text, fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
              {t('settings.liquidGlassEnabled')}
            </Text>
            <AppSwitch value={liquidGlassEnabled} onValueChange={setLiquidGlassEnabled} />
          </View>
        </SettingsFocusCard>
      )}

      {/* 053：Space で切替（トグルは Space だけ＝Return は「開く」側）。⚠️ OFF にするとキー操作が全部止まる（戻すのはタップ）が、
          フォーカスした行で明示的に押しているので確認は挟まない（docs/053 の案 a）。 */}
      <SettingsFocusCard onToggle={() => setKeyboardShortcutsEnabled(!keyboardShortcutsEnabled)}>
        <Text style={[styles.sectionLabel, { color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
          {t('settings.keyboard')}
        </Text>
        <View style={styles.notificationRow}>
          <Text style={[styles.notificationLabel, { color: theme.colors.text, fontSize: theme.fontSize.md }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
            {t('settings.keyboardEnabled')}
          </Text>
          <AppSwitch
            value={keyboardShortcutsEnabled}
            onValueChange={setKeyboardShortcutsEnabled}
          />
        </View>
      </SettingsFocusCard>

      <LanguagePickerModal
        visible={langModal}
        value={languagePreference}
        onSelect={setLanguagePreference}
        onClose={() => setLangModal(false)}
        resolved={systemLang}
      />
    </SettingsDetail>
  );
}

const cardThemeStyles = StyleSheet.create({
  proBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  swatchRow: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 2,
    paddingBottom: 4,
  },
  swatchItem: {
    width: 104,
    alignItems: 'center',
  },
  swatch: {
    width: '100%',
    height: 76,
    borderRadius: 10,
    borderWidth: 1.5,
    overflow: 'hidden',
    position: 'relative',
  },
  swatchSelected: {
    borderWidth: 3,
  },
  swatchMemoStripe: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: '35%',
  },
  swatchCheck: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatchLock: {
    position: 'absolute',
    top: 4,
    left: 4,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(255,255,255,0.85)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
