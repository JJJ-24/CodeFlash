import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Animated, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { SPEECH_AUTO_MODES, type SpeechAutoMode } from '@/lib/speech';
import { MAX_FONT_MULTIPLIER, useTheme } from '@/lib/theme';

import { usePickerKeys } from './usePickerKeys';
import { useBandAvoidingStyle } from '@/components/HorizontalSafeAreaLayout';
import { PickerFocusRing, usePickerRowStyle } from '@/components/settings/pickerRow';

interface Props {
  visible: boolean;
  /** 選択中の面。`null` は「アプリ設定に従う」（`allowInherit` のときだけ起こりうる） */
  value: SpeechAutoMode | null;
  onSelect: (mode: SpeechAutoMode | null) => void;
  onClose: () => void;
  /** 052 Phase 3：先頭に「アプリ設定に従う」行を出す（デッキ単位の上書きを**解除する手段**）。
   *  ⚠️ アプリ設定側では出さない＝戻す先が無い。 */
  allowInherit?: boolean;
  /** 「アプリ設定に従う」を選んだときに実際に効く面（行の右に薄く出す） */
  inheritValue?: SpeechAutoMode;
}

/** 面の表示名（設定画面の行・デッキ編集の要約と共用）。 */
export const SPEECH_AUTO_LABEL_KEYS: Record<SpeechAutoMode, string> = {
  off: 'settings.speechAutoOff',
  front: 'settings.speechAutoFront',
  back: 'settings.speechAutoBack',
  both: 'settings.speechAutoBoth',
};

/**
 * 052：自動読み上げの面（オフ／表面／裏面／両面）を選ぶモーダル。`SpeechLanguageModal` と同型で、
 * 学習設定（アプリ全体）とデッキ編集（上書き・`allowInherit`）の両方から使う。
 *
 * 4択なので `SegmentedCard`（3択固定）には収まらず、言語の行と同じ「行タップ → 一覧」にした。
 * 中央ダイアログの規約どおり `animationType="none"`＋JS フェード（iOS は VC のトランジション中に
 * タッチを配送しないため、`fade` のままだと開いた直後の操作が空振りする）。
 */
export function SpeechAutoModal({ visible, value, onSelect, onClose, allowInherit, inheritValue }: Props) {
  const { t } = useTranslation();
  const theme = useTheme();
  const bandAvoid = useBandAvoidingStyle();

  const [fade] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!visible) return;
    fade.setValue(0);
    Animated.timing(fade, { toValue: 1, duration: 150, useNativeDriver: true }).start();
  }, [visible, fade]);

  // 053：J/K・Return/Space（選んで閉じる）・Esc。表示中だけ担当する。
  const items: (SpeechAutoMode | null)[] = allowInherit ? [null, ...SPEECH_AUTO_MODES] : [...SPEECH_AUTO_MODES];
  const { focusedIndex: pickerFocused, scrollRef: pickerScrollRef, scrollProps: pickerScrollProps, onRowLayout } = usePickerKeys({ visible, items, value, onPick: onSelect, onClose });
  const { selectedBg, labelStyle } = usePickerRowStyle();

  const rowStyle = {
    flexDirection: 'row' as const, alignItems: 'center' as const, gap: 10,
    paddingHorizontal: 16, paddingVertical: 12,
    borderBottomWidth: 1, borderBottomColor: theme.colors.border,
  };

  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose}>
      <Animated.View
        style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', opacity: fade, ...bandAvoid }}
      >
        {/* 背景（タップで閉じる）は一覧の祖先にせず兄弟として背面に敷く（CLAUDE.md の「余白タップの配置ルール」） */}
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} />
        <View
          style={{ backgroundColor: theme.colors.surface, borderRadius: 12, maxHeight: '75%', overflow: 'hidden', marginHorizontal: 24 }}
        >
          <View style={{ padding: 16, borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
            <Text
              style={{ color: theme.colors.text, fontSize: theme.fontSize.lg, fontWeight: '700' }}
              maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
            >
              {t('settings.speechAuto')}
            </Text>
            <Text
              style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, marginTop: 4 }}
              maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
            >
              {t('settings.speechAutoHint')}
            </Text>
          </View>
          <ScrollView ref={pickerScrollRef} {...pickerScrollProps}>
            {/* デッキ側だけに出す「上書きしない」行。⚠️ これが無いとデッキの上書きを解除できない。 */}
            {allowInherit && (
              <Pressable onPress={() => { onSelect(null); onClose(); }} style={[rowStyle, selectedBg(value === null)]} onLayout={(e) => onRowLayout(0, e)}>
                <Text
                  style={{ flex: 1, ...labelStyle(value === null), fontSize: theme.fontSize.md }}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
                >
                  {t('deck.speechInherit')}
                </Text>
                {/* 実際にどの面が読まれるかを添える＝「従う」だけだと結果が分からない */}
                {inheritValue && (
                  <Text
                    style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }}
                    maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                  >
                    {t(SPEECH_AUTO_LABEL_KEYS[inheritValue])}
                  </Text>
                )}
                {value === null && (
                  <Ionicons name="checkmark" size={theme.fontSize.lg} color={theme.colors.primary} />
                )}
                <PickerFocusRing focused={pickerFocused === 0} />
              </Pressable>
            )}
            {SPEECH_AUTO_MODES.map((mode, i) => (
              <Pressable
                key={mode}
                onPress={() => { onSelect(mode); onClose(); }}
                style={[rowStyle, selectedBg(mode === value)]}
                onLayout={(e) => onRowLayout(allowInherit ? i + 1 : i, e)}
              >
                <Text
                  style={{ flex: 1, ...labelStyle(mode === value), fontSize: theme.fontSize.md }}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
                >
                  {t(SPEECH_AUTO_LABEL_KEYS[mode])}
                </Text>
                {mode === value && (
                  <Ionicons name="checkmark" size={theme.fontSize.lg} color={theme.colors.primary} />
                )}
                <PickerFocusRing focused={pickerFocused === (allowInherit ? i + 1 : i)} />
              </Pressable>
            ))}
          </ScrollView>
        </View>
      </Animated.View>
    </Modal>
  );
}
