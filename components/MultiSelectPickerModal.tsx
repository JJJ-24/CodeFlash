import { Ionicons } from '@expo/vector-icons';
import { useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { HeaderGlassButton } from '@/components/GlassBackButton';
import { DoneFocusRing, useMultiSelectKeys } from '@/hooks/useMultiSelectKeys';
import { MAX_FONT_MULTIPLIER, useTheme } from '@/lib/theme';
import { useBandAvoidingStyle } from '@/components/HorizontalSafeAreaLayout';

export type PickerItem = { id: string; name: string; color?: string };

interface Props {
  visible: boolean;
  title: string;
  /** 先頭の「すべて」行の文言（検索の絞り込み用）。渡さなければ行を出さない（カード編集のタグ選択） */
  allLabel?: string;
  items: PickerItem[];
  selectedIds: string[];
  onToggle: (id: string) => void;
  /** 「すべて」行を押したとき（allLabel と組で渡す） */
  onClearAll?: () => void;
  onClose: () => void;
  /** スライドで閉じ終わったとき（検索欄へカーソルを戻す判定に使う） */
  onDismiss?: () => void;
}

const ALL_ID = '__all__';

/**
 * 複数選択のシート（検索のタグ絞り込み・カード編集のタグ選択〈056〉で共用）。
 * キーは `useMultiSelectKeys`（J/K＝行 → 最後に「完了」・Return＝フォーカス中のものを実行・Space＝選択/解除・Esc＝閉じる）。
 * 表示中のみ発火（`active`＝visible）。親画面は表示中に自分のキーを解除する。
 */
export function MultiSelectPickerModal({ visible, title, allLabel, items, selectedIds, onToggle, onClearAll, onClose, onDismiss }: Props) {
  const theme = useTheme();
  const bandAvoid = useBandAvoidingStyle();
  const sheetBottom = usePickerSheetBottom();
  const { t } = useTranslation();
  const allActive = selectedIds.length === 0;

  // 先頭に「すべて」行を含む1次元データ（キーボード操作のフォーカス対象）。
  const data = useMemo<PickerItem[]>(
    () => (allLabel != null ? [{ id: ALL_ID, name: allLabel }, ...items] : items),
    [allLabel, items],
  );
  const listRef = useRef<FlatList>(null);
  const { focusedIndex, setFocusedIndex, doneFocused } = useMultiSelectKeys({
    visible,
    count: data.length,
    onActivate: (i) => {
      const item = data[i];
      if (!item) return;
      if (item.id === ALL_ID) onClearAll?.(); else onToggle(item.id);
    },
    onClose,
    scrollTo: (i) => listRef.current?.scrollToIndex({ index: i, viewPosition: 0.5, animated: true }),
  });

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} onDismiss={onDismiss}>
      <Pressable style={[pickerStyles.overlay, bandAvoid]} onPress={onClose}>
        <Pressable style={[pickerStyles.sheet, sheetBottom, { backgroundColor: theme.colors.surface }]} onPress={() => {}}>
          <Text style={[pickerStyles.title, { color: theme.colors.text, fontSize: theme.fontSize.lg }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
            {title}
          </Text>
          <View style={pickerStyles.closeBtn}>
            <HeaderGlassButton icon="close" color={theme.colors.textSecondary} onPress={onClose} />
          </View>
          <FlatList
            ref={listRef}
            data={data}
            keyExtractor={(item) => item.id}
            contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 16 }}
            onScrollToIndexFailed={() => {}}
            renderItem={({ item, index }) => {
              const isAll = item.id === ALL_ID;
              const active = isAll ? allActive : selectedIds.includes(item.id);
              const focused = focusedIndex === index;
              return (
                <Pressable
                  style={[pickerStyles.item, { backgroundColor: active ? theme.colors.primaryLight : 'transparent', borderWidth: 2, borderColor: focused ? theme.colors.primary : 'transparent' }]}
                  onPress={() => { setFocusedIndex(index); if (isAll) { onClearAll?.(); } else { onToggle(item.id); } }}
                >
                  {item.color ? (
                    <View style={[pickerStyles.colorDot, { backgroundColor: active ? theme.colors.primary : item.color }]} />
                  ) : (
                    <View style={pickerStyles.colorDotPlaceholder} />
                  )}
                  <Text
                    style={[pickerStyles.itemName, { color: active ? theme.colors.primary : theme.colors.text, fontSize: theme.fontSize.md, fontWeight: active ? '600' : '400' }]}
                    numberOfLines={1}
                    maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}
                  >
                    {item.name}
                  </Text>
                  {active && !isAll && (
                    <Ionicons name="checkmark" size={20} color={theme.colors.primary} />
                  )}
                </Pressable>
              );
            }}
          />
          <Pressable style={[pickerStyles.cancel, { borderTopColor: theme.colors.border }]} onPress={onClose}>
            <Text style={{ color: theme.colors.primary, fontSize: theme.fontSize.md, fontWeight: '600' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
              {t('common.done')}
            </Text>
            <DoneFocusRing visible={doneFocused} />
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/**
 * 下からの選ぶシートの下端の余白＝端末の下の安全領域の分（Face ID の iPhone 34・iPad 20・ホームボタンの iPhone 0）。
 * 一番下の「完了」「キャンセル」がホームインジケーターに重ならないように。選ぶシートは全部これでそろえる
 * （かつて統計だけ 32 固定・ほかは 0 で、「完了」の下の高さが画面ごとに違った・2026-11-09）
 */
export function usePickerSheetBottom() {
  return { paddingBottom: useSafeAreaInsets().bottom };
}

/** 検索のデッキ絞り込みピッカー（`DeckMultiSelectPickerModal`）・統計のデッキ／期間の選択も同じ見た目で使う */
export const pickerStyles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingTop: 16,
    maxHeight: '65%',
  },
  title: {
    fontWeight: '700',
    paddingHorizontal: 16,
    // 右上の ✕ と重ならない
    paddingRight: 56,
    paddingBottom: 12,
  },
  // 右上の ✕（ガラスの丸）。シートは右上の ✕ で閉じる＝統計のシートと同じ（下の「完了」「キャンセル」は J/K の止まり先として残す）
  closeBtn: { position: 'absolute', top: 10, right: 16, zIndex: 1 },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 14,
    borderRadius: 8,
    gap: 10,
  },
  colorDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    flexShrink: 0,
  },
  colorDotPlaceholder: {
    width: 10,
    height: 10,
    flexShrink: 0,
  },
  itemName: {
    fontWeight: '500',
    flex: 1,
  },
  cancel: {
    paddingVertical: 16,
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
