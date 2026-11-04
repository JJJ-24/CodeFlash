import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Animated, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { SUPPORTED_LANGUAGE_CODES, SUPPORTED_LANGUAGES, type SupportedLanguage } from '@/lib/i18n';
import { languageNameFont } from '@/lib/languageNameFont';
import { MAX_FONT_MULTIPLIER, useTheme } from '@/lib/theme';
import type { LanguagePreference } from '@/store/settings';
import { useBandAvoidingStyle } from '@/components/HorizontalSafeAreaLayout';
import { PickerFocusRing, usePickerRowStyle } from '@/components/settings/pickerRow';
import { usePickerKeys } from '@/components/settings/usePickerKeys';

interface Props {
  visible: boolean;
  value: LanguagePreference;
  onSelect: (v: LanguagePreference) => void;
  onClose: () => void;
  /** 'system' のときに実際に使われる言語（「システム」行の右に薄く出す）。 */
  resolved: SupportedLanguage;
}

/**
 * 047：表示言語を選ぶモーダル。**選択肢は `SUPPORTED_LANGUAGES` から作る**ので、
 * 言語を足してもこのファイルは触らない。
 *
 * セグメント（`SegmentedCard`）にしないのは、言語が増えるたびに区画が増えて破綻するため
 * （他の設定は3択固定で、言語だけが増え続ける）。「システム」を独立した部品ではなく
 * **一覧の先頭行**に置くのは、読み上げの言語（`SpeechLanguageModal` の「アプリ設定に従う」）と
 * 同じ流儀＝1つの設定を2つの部品で表さない。
 *
 * ⚠️ **Esc は表示中だけここが担当する**（読み上げの2モーダルと同じ流儀）。親の
 * `SettingsDetail` にも Esc があるので、**親側で `suspendKeys` を渡して手放してもらう**こと
 * ＝渡さないと `useKeyCommands` が登録ごとにリスナーを張る仕様上、両方のハンドラが発火して
 * 「モーダルを閉じる＋画面ごと戻る」になる。
 */
export function LanguagePickerModal({ visible, value, onSelect, onClose, resolved }: Props) {
  const { t } = useTranslation();
  const theme = useTheme();
  const bandAvoid = useBandAvoidingStyle();

  // 開くフェードは JS でやる（Modal は `animationType="none"`）。iOS は VC のトランジション中に
  // タッチを配送しないので、`fade` のままだと**開いた直後の操作が空振りする**（CLAUDE.md の
  // 中央ダイアログの項）。閉じるときは従来どおり即時。
  const [fade] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!visible) return;
    fade.setValue(0);
    Animated.timing(fade, { toValue: 1, duration: 150, useNativeDriver: true }).start();
  }, [visible, fade]);

  // 053：J/K（↑/↓）で行を移動・Return/Space で選んで閉じる（読み上げの一覧と同じ `usePickerKeys`）。
  // 開いたときのフォーカスは**いま選ばれている行**（どこから動かせばよいかが一目で分かる）。
  // 矢印は iPad でも登録する（入力欄が無い＝CLAUDE.md「編集が無い画面は両方で登録」）。
  const rows: LanguagePreference[] = ['system', ...SUPPORTED_LANGUAGE_CODES];
  const { focusedIndex, scrollRef, scrollProps, onRowLayout } = usePickerKeys({ visible, items: rows, value, onPick: onSelect, onClose });
  const pick = (v: LanguagePreference) => { onSelect(v); onClose(); };
  const { selectedBg, labelStyle } = usePickerRowStyle();

  const rowStyle = {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  };

  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose}>
      <Animated.View
        style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', opacity: fade, ...bandAvoid }}
      >
        {/* ⚠️ 背景（タップで閉じる）は一覧の**祖先にしない**＝兄弟として背面に敷く。祖先が JS
            レスポンダだと Fabric がスクロールのキャンセルを止め、行の隙間から始めたドラッグが
            滑らない（CLAUDE.md の「余白タップの配置ルール」）。
            ⚠️ 余白は overlay の padding ではなく**シートの marginHorizontal**で作る＝padding だと
            絶対配置の背景がその内側に収まり、外周24ptがタップで閉じなくなりうる。 */}
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} />
        <View
          style={{ backgroundColor: theme.colors.surface, borderRadius: 12, maxHeight: '75%', overflow: 'hidden', marginHorizontal: 24 }}
        >
          <View style={{ padding: 16, borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
            <Text
              style={{ color: theme.colors.text, fontSize: theme.fontSize.lg, fontWeight: '700' }}
              maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
            >
              {t('settings.language')}
            </Text>
          </View>
          <ScrollView ref={scrollRef} {...scrollProps}>
            {/* 「システム」は独立した部品ではなく一覧の先頭行。
                ⚠️ 実際に何語になるかを添える＝「システム」だけだと結果が分からない
                （読み上げの「アプリ設定に従う」行と同じ理由）。 */}
            <Pressable onPress={() => pick('system')} style={[rowStyle, selectedBg(value === 'system')]} onLayout={(e) => onRowLayout(0, e)}>
              <Text
                style={{ flex: 1, ...labelStyle(value === 'system'), fontSize: theme.fontSize.md }}
                maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
              >
                {t('settings.languageSystem')}
              </Text>
              <Text
                style={[{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }, languageNameFont(resolved)]}
                maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
              >
                {SUPPORTED_LANGUAGES[resolved]}
              </Text>
              {value === 'system' && (
                <Ionicons name="checkmark" size={theme.fontSize.lg} color={theme.colors.primary} />
              )}
              <PickerFocusRing focused={focusedIndex === 0} />
            </Pressable>
            {SUPPORTED_LANGUAGE_CODES.map((code, i) => (
              <Pressable key={code} onPress={() => pick(code)} style={[rowStyle, selectedBg(value === code)]} onLayout={(e) => onRowLayout(i + 1, e)}>
                <Text
                  style={[{ flex: 1, ...labelStyle(value === code), fontSize: theme.fontSize.md }, languageNameFont(code)]}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
                >
                  {/* 言語名は自言語表記（日本語 / English / Español）＝UI 言語によらず同じ。 */}
                  {SUPPORTED_LANGUAGES[code]}
                </Text>
                {value === code && (
                  <Ionicons name="checkmark" size={theme.fontSize.lg} color={theme.colors.primary} />
                )}
                <PickerFocusRing focused={focusedIndex === i + 1} />
              </Pressable>
            ))}
          </ScrollView>
        </View>
      </Animated.View>
    </Modal>
  );
}
