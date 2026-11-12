import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { constants as KeyCommand } from 'react-native-key-command';

import { MAX_FONT_MULTIPLIER, useTheme } from '@/lib/theme';
import { useKeyCommands } from '@/lib/useKeyCommands';
import { nudgeStepValue, SliderDialogFrame, SliderField } from '@/components/settings/ValueSliderModal';

/** 並べるスライダーの順番（ページの行の順と同じ）。 */
export type TimerSliderKey = 'timerMinutes' | 'cycles' | 'breakMinutes';
const ORDER: TimerSliderKey[] = ['timerMinutes', 'cycles', 'breakMinutes'];

export interface TimerSliderItem {
  title: string;
  value: number;
  min: number;
  max: number;
  step: number;
  /** ⇧H/⇧L で動かす幅。 */
  bigStep: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
}

interface Props {
  /** 開いたときにフォーカスする欄（タップ・Return した行）。 */
  initialFocus: TimerSliderKey;
  items: Record<TimerSliderKey, TimerSliderItem>;
  /**
   * 上に出す要約の2行（「25分 × 4回」／「休憩5分」）。1セットのときは2行目を空文字にする。
   * ⚠️ 1行にまとめない＝文字サイズ最大のスペイン語などで途中で折り返す。
   */
  summaryLines: [string, string];
  onClose: () => void;
}

/**
 * 学習タイマーの「時間・セット数・休憩」を1画面で調整するダイアログ。
 * 3つは組み合わせて1つの計画（25分×4セット・休憩5分）なので、1つずつ開くと他の2つを
 * 覚えたまま調整することになる。並べて、上の要約で組み合わせの結果を見せる。
 *
 * - キー：J/K（↑/↓）＝欄のフォーカス（循環・休憩が触れないときは飛ばす）、
 *   H/L・,/.・←/→＝1目盛り、⇧ つき＝大きく、Return/Esc＝閉じる（`ValueSliderModal` と同じ）。
 *   矢印は iPad でも登録する（入力欄が無い）。
 * - ⚠️ **休憩はセット数が1のときも消さずに淡くする**＝セット数を 1⇄2 でドラッグしている最中に
 *   欄が出たり消えたりすると、指の下のレイアウトが動く。触れない理由は注記で出す。
 * - ⚠️ 開いているときだけマウントする（`initialFocus` を初期値に使うため・閉じた瞬間に中身が空にならないため）。
 */
export function TimerSliderModal({ initialFocus, items, summaryLines, onClose }: Props) {
  const { t } = useTranslation();
  const theme = useTheme();
  const [focus, setFocus] = useState<TimerSliderKey>(initialFocus);

  const breakDisabled = items.cycles.value < 2;
  const isEnabled = (k: TimerSliderKey) => !(k === 'breakMinutes' && breakDisabled);

  const moveFocus = (dir: 1 | -1) => {
    let i = ORDER.indexOf(focus);
    for (let n = 0; n < ORDER.length; n++) {
      i = (i + dir + ORDER.length) % ORDER.length;
      if (isEnabled(ORDER[i])) { setFocus(ORDER[i]); return; }
    }
  };
  const move = (dir: 1 | -1, big: boolean) => {
    if (!isEnabled(focus)) return;
    const it = items[focus];
    const next = nudgeStepValue(it.value, dir, big ? it.bigStep : it.step, it.step, it.min, it.max);
    if (next !== it.value) it.onChange(next);
  };

  const shift = KeyCommand.keyModifierShift;
  useKeyCommands([
    { input: KeyCommand.keyInputEscape, handler: onClose },
    { input: KeyCommand.keyInputEnter, handler: onClose },
    { input: 'j', handler: () => moveFocus(1) },
    { input: KeyCommand.keyInputDownArrow, handler: () => moveFocus(1) },
    { input: 'k', handler: () => moveFocus(-1) },
    { input: KeyCommand.keyInputUpArrow, handler: () => moveFocus(-1) },
    { input: 'h', handler: () => move(-1, false) },
    { input: ',', handler: () => move(-1, false) },
    { input: KeyCommand.keyInputLeftArrow, handler: () => move(-1, false) },
    { input: 'l', handler: () => move(1, false) },
    { input: '.', handler: () => move(1, false) },
    { input: KeyCommand.keyInputRightArrow, handler: () => move(1, false) },
    { input: 'h', modifierFlags: shift, handler: () => move(-1, true) },
    { input: ',', modifierFlags: shift, handler: () => move(-1, true) },
    { input: KeyCommand.keyInputLeftArrow, modifierFlags: shift, handler: () => move(-1, true) },
    { input: 'l', modifierFlags: shift, handler: () => move(1, true) },
    { input: '.', modifierFlags: shift, handler: () => move(1, true) },
    { input: KeyCommand.keyInputRightArrow, modifierFlags: shift, handler: () => move(1, true) },
  ]);

  const field = (k: TimerSliderKey) => {
    const it = items[k];
    return (
      <SliderField
        key={k}
        layout="inline"
        label={it.title}
        value={it.value}
        min={it.min}
        max={it.max}
        step={it.step}
        format={it.format}
        onChange={it.onChange}
        focused={focus === k}
        onTouch={() => setFocus(k)}
        disabled={!isEnabled(k)}
        disabledNote={k === 'breakMinutes' ? t('settings.studyTimerBreakNeedsCycles') : undefined}
      />
    );
  };

  return (
    <SliderDialogFrame visible onClose={onClose}>
      <Text
        style={[styles.title, { color: theme.colors.textSecondary, fontSize: theme.fontSize.sm }]}
        numberOfLines={1}
        maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
      >
        {t('settings.studyTimerDialogTitle')}
      </Text>
      {/* ⚠️ 要約は常に2行の高さを取る（1セットでも2行目を空白で残す）＝セット数を 1⇄2 で
          ドラッグしている最中に要約の高さが変わると、指の下のスライダーが上下に動く。
          1行に収まらない長さは縮めて収める（折り返すと高さが変わる）。 */}
      {summaryLines.map((line, i) => (
        <Text
          key={i}
          style={[styles.summary, { color: theme.colors.primary, fontSize: theme.fontSize.lg }]}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.7}
          maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
        >
          {line || ' '}
        </Text>
      ))}
      <View style={styles.fields}>
        {field('timerMinutes')}
        {field('cycles')}
        {field('breakMinutes')}
      </View>
    </SliderDialogFrame>
  );
}

const styles = StyleSheet.create({
  title: { fontWeight: '600', textAlign: 'center' },
  summary: { fontWeight: '700', textAlign: 'center', marginTop: 2 },
  fields: { marginTop: 8 },
});
