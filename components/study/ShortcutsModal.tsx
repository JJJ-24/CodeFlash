import type { TFunction } from 'i18next';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { NativeScrollEvent, NativeSyntheticEvent, ScrollViewInstance, ViewStyle } from 'react-native';
import { constants as KeyCommand } from 'react-native-key-command';

import { restoreAfterAlert, useAlertPresence } from '@/lib/alertFocus';
import { useTheme, MAX_FONT_MULTIPLIER } from '@/lib/theme';
import { useKeyCommands } from '@/lib/useKeyCommands';
import { useProStore } from '@/store/pro';
import { useBandAvoidingStyle } from '@/components/HorizontalSafeAreaLayout';

interface ShortcutItem {
  key: string;
  descKey: string;
  pro?: boolean;
}

interface ShortcutSection {
  title: string;
  items: ShortcutItem[];
}

// 2階層グループ（強調見出し＝グループ、その中にカテゴリー小見出し）。統計タブ（共通/評価別ランキング）で使う。
interface ShortcutGroup {
  title: string;
  sections: ShortcutSection[];
}

/** 画面側の定義（見出しは翻訳キーのまま持つ）。表示前に localizeSections で翻訳する。 */
export interface ShortcutSectionDef {
  titleKey: string;
  items: ShortcutItem[];
}

/** 見出しの翻訳キーを文言に変える（各画面の `sections` / `groups` に渡す前の共通の変換）。 */
export function localizeSections(sections: readonly ShortcutSectionDef[], t: TFunction): ShortcutSection[] {
  return sections.map((s) => ({ title: t(s.titleKey), items: s.items }));
}

interface Props {
  visible: boolean;
  onClose: () => void;
  sections?: ShortcutSection[];
  groups?: ShortcutGroup[];
  /** タイトル下に表示する副題（モードのある画面で「通常モード」「選択モード」等を示す）。 */
  subtitle?: string;
  maxHeight?: ViewStyle['maxHeight'];
}

export function ShortcutsModal({ visible, onClose, sections, groups, subtitle, maxHeight = '70%' }: Props) {
  const { t } = useTranslation();
  const theme = useTheme();
  const bandAvoid = useBandAvoidingStyle();
  const { isPro } = useProStore();

  // 開いたら、裏の入力欄のカーソルを外す（学習画面のコードブロック・検索欄・カード編集のブロックなど）。
  // 残すと入力欄がキーを受け取り続け、一覧の Esc・?・J/K が効かない（アイコンのタップで開いたときに起きる。
  // キーで開くときは入力中には開けないので元々外れている）。各画面の開く処理ではなくここに置く＝漏れない。
  // 一覧は見るだけで何も変えない＝閉じ方はいつもアラートの「キャンセル」と同じ＝閉じ切ったら元の編集へ戻す
  // （lib/alertFocus.ts の仕組みをそのまま使う。戻すのは onDismiss＝スライドで閉じ終わってから）。
  // keepEditing＝コードブロックの編集の見た目を残す（開くときに縮み、閉じたあと遅れて伸びるのを防ぐ）
  const shown = useAlertPresence(visible, { keepEditing: true });

  // 一覧が一画面に収まらないときキーボードでスクロールできるようにする。
  const scrollRef = useRef<ScrollViewInstance>(null);
  const offsetRef = useRef(0);
  const SCROLL_STEP = 220;
  const scrollBy = (d: number) =>
    scrollRef.current?.scrollTo({ y: Math.max(0, offsetRef.current + d), animated: true });

  // 表示中のキー：?（Shift+/）で閉じる、J/K・U/D・PgUp/PgDn・矢印でスクロール、
  // Home/End・⇧U/⇧D で最上部/最下部へ（useKeyCommands の ScrollKeySpec＝共通の8つ）。
  // Esc 閉じは各画面側（常時有効な Esc フック）が担当する。ここで Esc を登録すると、内容一致の
  // ネイティブ登録仕様により、閉じる際に各画面の常時 Esc フックの Esc まで巻き添え削除してしまうため入れない。
  // 一覧表示中は各画面側がメインキーを解除しているので、ここで同じ J/K/U/D 等を登録しても衝突しない。
  // 矢印は iPad のフォーカスエンジン予約を避けて iPhone のみ登録（J/K・U/D で代替可能）。
  useKeyCommands([
    { input: '/', modifierFlags: KeyCommand.keyModifierShift, handler: onClose },
    { input: 'j', handler: () => scrollBy(SCROLL_STEP) },
    { input: 'k', handler: () => scrollBy(-SCROLL_STEP) },
    { scroll: { scrollRef, scrollYRef: offsetRef, step: SCROLL_STEP } },
    ...(((Platform as any).isPad ? [] : [
      { input: KeyCommand.keyInputDownArrow, handler: () => scrollBy(SCROLL_STEP) },
      { input: KeyCommand.keyInputUpArrow, handler: () => scrollBy(-SCROLL_STEP) },
    ]) as { input: string; handler: () => void }[]),
  ], visible);

  function renderItem(item: ShortcutItem) {
    const locked = item.pro && !isPro;
    const rowOpacity = locked ? 0.4 : 1;
    return (
      <View key={`${item.key}-${item.descKey}`} style={[styles.row, { borderBottomColor: theme.colors.border, opacity: rowOpacity }]}>
        <View style={[styles.keyBadge, { backgroundColor: theme.colors.surface }, (Platform as any).isPad && styles.keyBadgePad]}>
          {/* 長いキー（Tab / ⇧Tab・U / D・PgUp/PgDn 等）はアプリ文字大で幅を超えるため、
              必要なときだけ自動縮小して切れないようにする（短いキーは通常サイズのまま）。 */}
          <Text
            style={{ fontFamily: 'monospace', fontSize: theme.fontSize.sm, color: theme.colors.text, textAlign: 'center', width: '100%' }}
            maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.5}
          >
            {item.key}
          </Text>
        </View>
        <Text style={{ flex: 1, color: theme.colors.text, fontSize: theme.fontSize.md }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
          {t(item.descKey)}
        </Text>
        {locked && (
          <View style={[styles.proBadge, { backgroundColor: theme.colors.primary }]}>
            <Text style={{ color: '#FFF', fontSize: theme.fontSize.xs, fontWeight: '700' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
              {t('shortcut.proBadge')}
            </Text>
          </View>
        )}
      </View>
    );
  }

  // 「フォーカス」「選択」のカテゴリーは見出しの下に対象の説明を出す（各行の「（フォーカス項目）」等を省くため）。
  // 見出しの文字列で判定する＝画面側のセクション定義に手を入れずに全画面へ効く。
  function sectionNote(title: string): string | null {
    if (title === t('shortcut.catFocus')) return t('shortcut.catFocusNote');
    if (title === t('shortcut.catSelected')) return t('shortcut.catSelectedNote');
    return null;
  }

  // first＝ヘッダーのすぐ下の分類名。上の線を引かない（ヘッダーの下の線と二重になる）
  function renderSectionHeader(title: string, separated = false, first = false) {
    const note = sectionNote(title);
    return (
      <View style={[styles.sectionHeader, { backgroundColor: theme.colors.surface, borderTopColor: theme.colors.border }, separated && styles.sectionHeaderSeparator, first && { borderTopWidth: 0 }]}>
        <Text style={{ color: theme.colors.primary, fontSize: theme.fontSize.sm, fontWeight: '700' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
          {title}
        </Text>
        {note != null && (
          <Text style={{ color: theme.colors.textSecondary, fontSize: theme.fontSize.xs, marginTop: 2 }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
            {note}
          </Text>
        )}
      </View>
    );
  }

  return (
    <Modal visible={shown} transparent animationType="slide" onRequestClose={onClose} onDismiss={restoreAfterAlert}>
      <View style={[styles.overlay, bandAvoid]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        {/* 見るだけの画面なので、統計の情報シート（学習の記録・ドーナツ・カードの統計）と同じ作り＝
            ヘッダーは chrome＋細い線・本文はテーマの色（background）・キーの枠と分類名の帯は白（surface）（2026-11-09）。
            分類名の帯を白にするのは、区切りをはっきりさせ、カードテーマの色の上で分類名の青が沈まないように */}
        <View style={[styles.sheet, { backgroundColor: theme.colors.background, maxHeight }]}>
          <View style={[styles.header, { backgroundColor: theme.colors.chrome, borderBottomColor: theme.colors.chromeBorder }]}>
            <Text style={[styles.title, { color: theme.colors.text, fontSize: theme.fontSize.lg }, subtitle != null && { paddingBottom: 4 }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
              {t('settings.keyboardShortcuts')}
            </Text>
            {subtitle != null && (
              <Text style={[styles.subtitle, { color: theme.colors.text, fontSize: theme.fontSize.sm, fontWeight: '800' }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                {`■ ${subtitle}`}
              </Text>
            )}
          </View>
          <ScrollView
            ref={scrollRef}
            onScroll={(e: NativeSyntheticEvent<NativeScrollEvent>) => { offsetRef.current = e.nativeEvent.contentOffset.y; }}
            scrollEventThrottle={16}
          >
            {groups ? (
              groups.map((group, groupIndex) => (
                <View key={group.title}>
                  <View style={[styles.groupHeader, groupIndex > 0 && styles.groupHeaderSeparator]}>
                    <Text style={{ color: theme.colors.text, fontSize: theme.fontSize.sm, fontWeight: '800' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                      {`■ ${group.title}`}
                    </Text>
                  </View>
                  {group.sections.map((section) => (
                    <View key={section.title}>
                      {renderSectionHeader(section.title)}
                      {section.items.map(renderItem)}
                    </View>
                  ))}
                </View>
              ))
            ) : sections ? (
              sections.map((section, sectionIndex) => (
                <View key={section.title}>
                  {renderSectionHeader(section.title, sectionIndex > 0, sectionIndex === 0)}
                  {section.items.map(renderItem)}
                </View>
              ))
            ) : null}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingBottom: 36,
  },
  header: {
    paddingTop: 16,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: {
    fontWeight: '700',
    paddingHorizontal: 20,
    paddingBottom: 12,
  },
  subtitle: {
    fontWeight: '700',
    paddingHorizontal: 20,
    paddingBottom: 12,
  },
  sectionHeader: {
    paddingHorizontal: 20,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  sectionHeaderSeparator: {
    marginTop: 8,
  },
  // 2階層グループ（統計）用：グループ見出しは「■ タイトル」の素テキスト（帯なし）。
  // カテゴリー小見出しは他画面と同じ sectionHeader（白の帯＋青文字）を流用する。
  groupHeader: {
    paddingHorizontal: 20,
    paddingTop: 14,
    paddingBottom: 4,
  },
  groupHeaderSeparator: {
    marginTop: 12,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 12,
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  keyBadge: {
    width: 110,
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  keyBadgePad: {
    width: 145,
  },
  proBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 4,
  },
});
