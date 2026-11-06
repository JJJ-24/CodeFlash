import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { AppSwitch } from '@/components/AppSwitch';
import { InlineIconText } from '@/components/InfoContent';
import { DECK_STAGE_KEYS, type DeckStageKind } from '@/lib/deckStageLabels';
import { MAX_FONT_MULTIPLIER, useTheme } from '@/lib/theme';
import type { DeckStage } from '@/types';

interface Props {
  /** デッキが持つ土台の一覧。0件なら選ぶ対象が無いので呼び出し側で描画しない */
  stages: DeckStage[];
  /** いま実際に積まれている土台の id。**「使わない」および解決できない参照は `null`** */
  activeStageId: string | null;
  /** 何の土台か（044: HTML/CSS 土台 ／ 045: SQL 初期化）。文言だけが変わる */
  kind: DeckStageKind;
  /** 「使わない」＝この土台を積まない（`noDeckHtmlInit`/`noDeckSqlInit` を true に） */
  onPickNone: () => void;
  /** 特定の土台を選ぶ */
  onPickStage: (stageId: string) => void;
  /** 既定（＝先頭の土台）に戻す。土台1つのトグルを ON にしたときに使う。
   *  **選択 id もクリアする**のが呼び出し側の責務（死んだ参照を残さないため） */
  onPickDefault: () => void;
  /** 渡すと目のボタンが出る（選んでいる土台の確認画面を開く）。土台を積まないブロックでは渡さない */
  onView?: () => void;
}

/**
 * 044/045: コードブロックが「どのデッキ土台を積むか」を選ぶ UI。
 * **HTML/CSS 土台と SQL 初期化で共用**する（違うのは `kind` で切り替わる文言だけ）。
 *
 * - **土台が1つのデッキでは ON/OFF トグル**（044/045 以前と見た目・操作が変わらない）
 * - **2つ以上あるときだけ**「使わない＋各土台」の横並びチップになる
 *
 * トグルの `value` は `!noDeckHtmlInit` ではなく **`activeStageId !== null`（解決結果）** を見る。
 * 土台2つ→片方を削除、の後に残る「死んだ参照」のブロックは実態が土台なしなので、ここで ON と
 * 表示すると「ONなのにプレビューが出ない」食い違いになる（044 Phase 3 で実際に踏んだ）。
 */
export function DeckStagePicker({ stages, activeStageId, kind, onPickNone, onPickStage, onPickDefault, onView }: Props) {
  const theme = useTheme();
  const { t } = useTranslation();
  const keys = DECK_STAGE_KEYS[kind];
  const multiple = stages.length > 1;
  const [showInfo, setShowInfo] = useState(false);
  // 土台が2つ以上：チップは閉じて始める。選んでいる土台は行の右に名前で出るので、閉じていても分かる
  const [expanded, setExpanded] = useState(false);
  const activeIndex = stages.findIndex((s) => s.id === activeStageId);
  const activeName = activeIndex < 0
    ? t('editor.deckStageNone')
    : stages[activeIndex].name.trim() || t(keys.defaultName, { n: activeIndex + 1 });

  return (
    <View style={[styles.section, { borderTopColor: theme.colors.border }]}>
      <Pressable style={styles.header} onPress={multiple ? () => setExpanded((v) => !v) : undefined} disabled={!multiple} hitSlop={6}>
        {/* 土台が1つならスイッチが状態を示すのでアイコンは置かない。幅だけ残して、折りたたみの行（先頭に ›）とラベルの書き出しをそろえる */}
        {multiple
          ? <Ionicons name={expanded ? 'chevron-down' : 'chevron-forward'} size={theme.fontSize.sm} color="#C9C9C9" />
          : <View style={{ width: theme.fontSize.sm }} />}
        <Text
          style={{ color: '#C9C9C9', fontSize: theme.fontSize.sm, fontWeight: '600', flexShrink: 1 }}
          maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
        >
          {t(multiple ? keys.pickerLabel : keys.toggleLabel)}
        </Text>
        {/* 説明は ⓘ で開閉（既定は閉じる）。この行はコードブロック1つごとに描画されるので、
            長文を常時出すとブロックの数だけ同じ説明が積み上がる。ラベル自体は何の設定かを
            表しているので、「なぜ・切ると何が起きるか」は必要なときだけ開けばよい。
            切った結果（プレビューが消える）は同じブロック内ですぐ目に見えるため、
            常時表示でなくても気づけないまま壊れることはない。 */}
        <Pressable onPress={() => setShowInfo((v) => !v)} hitSlop={8}>
          <Ionicons
            name={showInfo ? 'information-circle' : 'information-circle-outline'}
            size={Math.max(theme.fontSize.sm, 18)}
            color="#9CA3AF"
          />
        </Pressable>
        <View style={{ flex: 1 }} />
        {multiple && (
          <Text
            style={[styles.activeName, { color: activeIndex < 0 ? '#9CA3AF' : '#7FB3E8', fontSize: theme.fontSize.xs }]}
            numberOfLines={1}
            maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
          >
            {activeName}
          </Text>
        )}
        {onView && (
          <Pressable onPress={onView} hitSlop={8}>
            <Ionicons name="eye-outline" size={Math.round(theme.fontSize.md)} color="#C9C9C9" />
          </Pressable>
        )}
        {!multiple && (
          <AppSwitch
            value={activeStageId !== null}
            // ON に戻すときは宙に浮いた選択 id も消す（＝未指定＝先頭の土台に復帰）。
            // これが無いと、トグルを操作しても死んだ参照が残って土台が積まれない。
            onValueChange={(v) => (v ? onPickDefault() : onPickNone())}
            thumbColor="#FFF"
            style={styles.switch}
          />
        )}
      </Pressable>

      {multiple && expanded && (
        <View style={styles.chips}>
          {/* 「使わない」＝土台を積まない。土台を選ぶと同時に false へ戻す */}
          <Pressable
            onPress={onPickNone}
            style={[
              styles.chip,
              {
                borderColor: activeStageId === null ? '#1976D2' : '#3A3A3A',
                backgroundColor: activeStageId === null ? '#1976D233' : 'transparent',
              },
            ]}
          >
            <Text
              style={{ color: activeStageId === null ? '#7FB3E8' : '#9CA3AF', fontSize: theme.fontSize.xs }}
              maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
            >
              {t('editor.deckStageNone')}
            </Text>
          </Pressable>
          {stages.map((stage, i) => {
            const selected = activeStageId === stage.id;
            return (
              <Pressable
                key={stage.id}
                onPress={() => onPickStage(stage.id)}
                style={[
                  styles.chip,
                  {
                    borderColor: selected ? '#1976D2' : '#3A3A3A',
                    backgroundColor: selected ? '#1976D233' : 'transparent',
                  },
                ]}
              >
                <Text
                  style={{ color: selected ? '#7FB3E8' : '#9CA3AF', fontSize: theme.fontSize.xs }}
                  numberOfLines={1}
                  maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                >
                  {stage.name.trim() || t(keys.defaultName, { n: i + 1 })}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}

      {showInfo && (
        <View style={styles.infoBox}>
          <Text
            style={{ color: '#9CA3AF', fontSize: theme.fontSize.xs, lineHeight: 16 }}
            maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}
          >
            {t(multiple ? keys.pickerHint : keys.toggleHint)}
          </Text>
          {/* 目のボタンが出ているときだけ。開く画面が全画面と似ているので、それぞれ何のためのボタンかを書く */}
          {onView && (
            <View style={styles.viewHint}>
              <InlineIconText text={t(keys.viewHint)} color="#9CA3AF" iconColor="#C9C9C9" fontSize={theme.fontSize.xs} lineHeight={18} />
            </View>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  viewHint: { marginTop: 6 },
  activeName: { flexShrink: 1, maxWidth: '45%', marginRight: 6 },
  // CodeBlockItem の initSqlSection / initSqlHeader と同じ寸法（並べたときに段差が出ないように）
  section: { paddingHorizontal: 14, paddingTop: 8, paddingBottom: 10, borderTopWidth: StyleSheet.hairlineWidth },
  header: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 6 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 6 },
  // 説明ボックス。コードブロックは暗い面なので、背景は周囲と同じ暗い半透明にする
  // （theme.colors.background はライトテーマだと白く浮くため使わない）。
  infoBox: { backgroundColor: 'rgba(0,0,0,0.25)', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8 },
  chip: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4, maxWidth: 160 },
  switch: { transform: [{ scaleX: 0.85 }, { scaleY: 0.85 }], alignSelf: 'center' },
});
