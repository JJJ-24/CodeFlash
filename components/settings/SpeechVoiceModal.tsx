import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Animated, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import {
  getVoicesForLanguage,
  previewVoice,
  speechLanguageLabel,
  stopSpeech,
  voiceSampleText,
  type SpeechVoice,
} from '@/lib/speech';
import { MAX_FONT_MULTIPLIER, useTheme } from '@/lib/theme';
import { useSettingsStore } from '@/store/settings';

import { usePickerKeys } from './usePickerKeys';
import { useReadyFade } from './useReadyFade';
import { useBandAvoidingStyle } from '@/components/HorizontalSafeAreaLayout';
import { PickerFocusRing, usePickerRowStyle } from '@/components/settings/pickerRow';

interface Props {
  visible: boolean;
  /** どの言語の声を選ぶか（BCP-47） */
  language: string;
  /** 選択中の identifier。未選択（＝端末の既定に任せる）なら null */
  value: string | null;
  /** 同じ文字体系で並んでいる言語コード（説明文の言語名から**不要な地域を省く**ために使う）。
   *  ⚠️ 呼び出し元の行と同じ一覧を渡す＝行が「英語」なのに説明文だけ「英語（アメリカ）」になるのを防ぐ。 */
  peers?: readonly string[];
  onSelect: (identifier: string | null) => void;
  onClose: () => void;
}

/**
 * 050 Phase 3：ある言語を読む**声**を選ぶモーダル。
 *
 * iOS 設定（アクセシビリティ → 読み上げコンテンツ → 声）で英語に選べる声は**1つだけ**で、
 * しかもそれを変えるとアプリの読み上げも巻き添えになる。ここで選べばアプリ内だけで決まる。
 *
 * ⚠️ 一覧の先頭に**「自動」**を置く（言語と違い、声は**選択を取り消せる必要がある**）。
 * ⚠️ 選ぶのは `identifier` で**端末固有**。別端末では存在しないことがあるので、
 * 読み上げ側は `filterKnownVoices` で実在するものだけを使う。
 */
export function SpeechVoiceModal({ visible, language, value, peers, onSelect, onClose }: Props) {
  const { t } = useTranslation();
  const theme = useTheme();
  const bandAvoid = useBandAvoidingStyle();
  const [voices, setVoices] = useState<SpeechVoice[]>([]);
  // 試聴は**読み上げ本体と同じ速度**で鳴らす（実際の聞こえ方で判断できるように）。
  const speechRate = useSettingsStore((s) => s.speechRate);

  // 開くたびに取り直す。取り直す前に空にする（062 Phase 4：effect の先頭で同期的に空にすると lint の set-state-in-effect＋描画の後に1コマ古い値が見える。レンダー中に直す）
  const loadKey = visible ? language : null;
  const [prevLoadKey, setPrevLoadKey] = useState<string | null>(null);
  /** 一覧が届いた読み込みの key（開くフェードを一覧が届いてから始めるため） */
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  if (loadKey !== prevLoadKey) {
    setPrevLoadKey(loadKey);
    if (loadKey !== null) { setVoices([]); setLoadedKey(null); }
  }
  useEffect(() => {
    if (!visible) return;
    getVoicesForLanguage(language).then((list) => { setVoices(list); setLoadedKey(language); });
  }, [visible, language]);

  // ⚠️ 閉じたら必ず止める（閉じたのに喋り続けるのを防ぐ）。アンマウント時も同じ。
  useEffect(() => {
    if (visible) return;
    stopSpeech();
  }, [visible]);
  useEffect(() => stopSpeech, []);

  /** その声で短いサンプルを鳴らす。`voice` 未指定＝端末の既定（「自動」行）。 */
  const preview = (voice?: SpeechVoice) => {
    previewVoice({
      // サンプル文が無い言語では名前を読む。「自動」行には名前が無いので先頭の声の名前で代用する。
      text: voiceSampleText(language, voice?.name ?? voices[0]?.name ?? language),
      language,
      voice: voice?.identifier,
      rate: speechRate,
    });
  };

  /** 行の**左端**に出す試聴ボタン。声を比べるときは連打するので、名前の長さで位置が動かない
   *  固定列にする（右端は選択状態＝チェックの場所として分ける）。
   *  ⚠️ 行の Pressable の内側に置く＝内側が先にタッチを取るので
   *  「試聴＝▶／選択＝行タップ」が両立する（ⓘ と同じ流儀）。 */
  const previewButton = (voice?: SpeechVoice) => (
    <Pressable
      onPress={() => preview(voice)}
      hitSlop={8}
      accessibilityLabel={t('settings.speechVoicePreview')}
    >
      <Ionicons name="play-circle-outline" size={Math.max(theme.fontSize.xl, 24)} color={theme.colors.primary} />
    </Pressable>
  );

  // 開くフェード。⚠️ 一覧が届いてから始める（空のまま見せると小さい箱が一瞬出てちらつく・useReadyFade）
  const fade = useReadyFade(visible, loadedKey === loadKey);

  // 053：J/K・Return/Space（選んで閉じる）・Esc・**S＝フォーカス中の声を試聴**（行の左端の ▶ と同じ）。
  // 表示中だけ担当する（非表示のあいだ登録を持たない）。試聴を Space にしないのは、聞き比べて
  // いるときに選ぶつもりのない声を選んでしまわないため。
  const items: (string | null)[] = [null, ...voices.map((v) => v.identifier)];
  const { focusedIndex: keysFocusedIndex, onRowLayout: keysOnRowLayout, scrollProps: keysScrollProps, scrollRef: keysScrollRef } = usePickerKeys({
    visible, items, value, onPick: onSelect, onClose,
    onPreview: (id) => preview(id === null ? undefined : voices.find((v) => v.identifier === id)),
  });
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
              {t('settings.speechVoice')}
            </Text>
            <Text
              style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.sm, marginTop: 4 }}
              maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
            >
              {t('settings.speechVoiceHint', { name: speechLanguageLabel(language, t, peers) })}
            </Text>
          </View>
          <ScrollView ref={keysScrollRef} {...keysScrollProps}>
            {/* 「自動」＝端末の既定に任せる（選択の取り消し） */}
            <Pressable onPress={() => { onSelect(null); onClose(); }} style={[rowStyle, selectedBg(value === null)]} onLayout={(e) => keysOnRowLayout(0, e)}>
              {previewButton()}
              <Text
                style={{ flex: 1, ...labelStyle(value === null), fontSize: theme.fontSize.md }}
                maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
              >
                {t('settings.speechVoiceAuto')}
              </Text>
              <View style={{ width: theme.fontSize.lg, alignItems: 'center' }}>
                {value === null && (
                  <Ionicons name="checkmark" size={theme.fontSize.lg} color={theme.colors.primary} />
                )}
              </View>
              <PickerFocusRing focused={keysFocusedIndex === 0} />
            </Pressable>
            {voices.map((v, i) => (
              <Pressable
                key={v.identifier}
                onPress={() => { onSelect(v.identifier); onClose(); }}
                style={[rowStyle, selectedBg(v.identifier === value)]}
                onLayout={(e) => keysOnRowLayout(i + 1, e)}
              >
                {previewButton(v)}
                <Text
                  style={{ flex: 1, ...labelStyle(v.identifier === value), fontSize: theme.fontSize.md }}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
                >
                  {v.name}
                </Text>
                {/* 強化版・プレミアム版はダウンロードが要るぶん音質が高い＝区別できるようにする */}
                {v.quality === 'Enhanced' && (
                  <Text
                    style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs }}
                    maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.label}
                  >
                    {t('settings.speechVoiceEnhanced')}
                  </Text>
                )}
                {/* チェックの有無で右端がずれないよう幅を固定する */}
                <View style={{ width: theme.fontSize.lg, alignItems: 'center' }}>
                  {v.identifier === value && (
                    <Ionicons name="checkmark" size={theme.fontSize.lg} color={theme.colors.primary} />
                  )}
                </View>
                <PickerFocusRing focused={keysFocusedIndex === i + 1} />
              </Pressable>
            ))}
            {/* 一覧の末尾に「増やし方」を置く。**ヘッダーではなく末尾**なのは、
                ①知りたくなるのは一覧を見て「これだけしかない」と気づいた瞬間で、
                  少ないときほど末尾がすぐ目に入る（多いときは増やす必要がない）
                ②ヘッダーに足すと、文字サイズを大きくしたときに固定の見出し部が伸びて
                  一覧そのものを圧迫する（シートは maxHeight 75% で頭打ちのため）。
                ⚠️ 文言は**言語ピッカーと共用の1キー**（`speechAddVoiceHint`）＝Apple が
                メニュー名を変えたときに直す場所を1つにする。 */}
            <Text
              style={{
                color: theme.colors.textTertiary, fontSize: theme.fontSize.xs, lineHeight: 18,
                paddingHorizontal: 16, paddingVertical: 12,
              }}
              maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
            >
              {t('settings.speechAddVoiceHint')}
            </Text>
          </ScrollView>
        </View>
      </Animated.View>
    </Modal>
  );
}
