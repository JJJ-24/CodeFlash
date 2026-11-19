import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Animated, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { useBandAvoidingStyle } from '@/components/HorizontalSafeAreaLayout';
import { PickerFocusRing, usePickerRowStyle } from '@/components/settings/pickerRow';
import { usePickerKeys } from '@/components/settings/usePickerKeys';
import type { SearchDateKind } from '@/lib/database/cards';
import { MAX_FONT_MULTIPLIER, useTheme } from '@/lib/theme';

/** 日付の種類の表示名（一覧の行・検索画面の絞り込みの表示で共用） */
export const SEARCH_DATE_KIND_LABEL_KEYS: Record<SearchDateKind, string> = {
  studied: 'card.searchStudiedDate',
  due: 'card.searchDateDue',
  created: 'card.searchDateCreated',
};

const ITEMS: (SearchDateKind | null)[] = [null, 'studied', 'due', 'created'];

/**
 * 065 Phase 2：検索の日付の絞り込みの種類（絞り込まない／学習した日／復習予定日／作成日）を選ぶ一覧。
 * カレンダーのアイコン・絞り込みの表示の種類の部分・R キーから開く。
 * 先頭の「絞り込まない」は解除の手段（キーだけで解除できるように＝絞り込みの表示の × と同じ）。
 * 中央ダイアログの規約どおり `animationType="none"`＋JS フェード（`SpeechAutoModal` と同じ作り）。
 */
export function SearchDateKindModal({ visible, value, onSelect, onClose, onDismiss }: {
  visible: boolean;
  value: SearchDateKind | null;
  onSelect: (kind: SearchDateKind | null) => void;
  onClose: () => void;
  /** 閉じ終わったとき（裏の入力欄のカーソルを戻す＝`restoreAfterAlert`） */
  onDismiss?: () => void;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const bandAvoid = useBandAvoidingStyle();

  const [fade] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!visible) return;
    fade.setValue(0);
    Animated.timing(fade, { toValue: 1, duration: 150, useNativeDriver: true }).start();
  }, [visible, fade]);

  // 検索欄がある画面の上に出す＝iPad では矢印を登録しない（入力中のカーソル移動を奪わない）
  const { focusedIndex, scrollRef, scrollProps, onRowLayout } = usePickerKeys({
    visible, items: ITEMS, value, onPick: onSelect, onClose, arrows: false,
  });
  const { selectedBg, labelStyle } = usePickerRowStyle();
  const rowStyle = {
    flexDirection: 'row' as const, alignItems: 'center' as const, gap: 10,
    paddingHorizontal: 16, paddingVertical: 12,
    borderBottomWidth: 1, borderBottomColor: theme.colors.border,
  };

  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose} onDismiss={onDismiss}>
      <Animated.View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', opacity: fade, ...bandAvoid }}>
        {/* 背景（タップで閉じる）は一覧の祖先にせず兄弟として背面に敷く（CLAUDE.md の「余白タップの配置ルール」） */}
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} />
        <View style={{ backgroundColor: theme.colors.surface, borderRadius: 12, maxHeight: '75%', overflow: 'hidden', marginHorizontal: 24 }}>
          <View style={{ padding: 16, borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
            <Text style={{ color: theme.colors.text, fontSize: theme.fontSize.lg, fontWeight: '700' }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
              {t('card.searchDateKindTitle')}
            </Text>
          </View>
          <ScrollView ref={scrollRef} {...scrollProps}>
            {ITEMS.map((kind, i) => (
              <Pressable
                key={kind ?? 'none'}
                onPress={() => { onSelect(kind); onClose(); }}
                style={[rowStyle, selectedBg(kind === value)]}
                onLayout={(e) => onRowLayout(i, e)}
              >
                <Text style={{ flex: 1, ...labelStyle(kind === value), fontSize: theme.fontSize.md }} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
                  {t(kind ? SEARCH_DATE_KIND_LABEL_KEYS[kind] : 'card.searchDateKindNone')}
                </Text>
                {kind === value && <Ionicons name="checkmark" size={theme.fontSize.lg} color={theme.colors.primary} />}
                <PickerFocusRing focused={focusedIndex === i} />
              </Pressable>
            ))}
          </ScrollView>
        </View>
      </Animated.View>
    </Modal>
  );
}
