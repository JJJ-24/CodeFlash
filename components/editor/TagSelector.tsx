import { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSQLiteContext } from 'expo-sqlite';
import { useTranslation } from 'react-i18next';

import { useTheme, MAX_FONT_MULTIPLIER, themedFrameBorder } from '@/lib/theme';
import { resolveTagColor, contrastText } from '@/lib/tagColors';
import { getAllTags } from '@/lib/database/tags';
import { useTagStore } from '@/store/tags';

// 全角=2、半角=1 としてカウントし、上限14（全角7文字相当）で省略
// （学習画面の TagSheet でもチップ表示を揃えるため共用）
export function truncateTag(name: string): string {
  const LIMIT = 14;
  let width = 0;
  let i = 0;
  for (; i < name.length; i++) {
    width += name.charCodeAt(i) > 0x7e ? 2 : 1;
    if (width > LIMIT) break;
  }
  return i < name.length ? name.slice(0, i) + '…' : name;
}

interface Props {
  selectedTagIds: string[];
  onChange: (tagIds: string[]) => void;
}

export function TagSelector({ selectedTagIds, onChange }: Props) {
  const db = useSQLiteContext();
  const { tags, setTags } = useTagStore();
  const theme = useTheme();
  const { t } = useTranslation();

  useEffect(() => {
    if (tags.length === 0) {
      getAllTags(db).then(setTags);
    }
  }, [db, setTags, tags.length]);

  if (tags.length === 0) {
    return (
      <Text style={[styles.empty, { color: theme.colors.textTertiary, fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>{t('study.noTags')}</Text>
    );
  }

  function toggle(tagId: string) {
    if (selectedTagIds.includes(tagId)) {
      onChange(selectedTagIds.filter((id) => id !== tagId));
    } else {
      onChange([...selectedTagIds, tagId]);
    }
  }

  return (
    <View style={styles.list}>
      {tags.map((tag) => {
        const selected = selectedTagIds.includes(tag.id);
        const tagColor = resolveTagColor(tag.color, theme);
        // テーマ追従（__theme__）や色なしのタグは resolveTagColor が画面背景色を返すため、
        // 背景色ベースのチップでは枠線・ドットが溶けて見えなくなる。その場合は
        // モード切替アイコンの非選択枠と同じ themedFrameBorder（テーマごとの枠色）で縁取る。
        const blendsWithBackdrop = tagColor === theme.colors.background;
        const outline = themedFrameBorder(theme);
        return (
          <Pressable
            key={tag.id}
            style={[
              styles.chip,
              selected
                ? { backgroundColor: tagColor }
                : { backgroundColor: theme.colors.background, borderColor: tagColor, borderWidth: 1.5, opacity: 0.45 },
              blendsWithBackdrop && { borderColor: outline, borderWidth: 1.5 },
            ]}
            onPress={() => toggle(tag.id)}
          >
            {!selected && (
              <View style={[styles.dot, { backgroundColor: tagColor }, blendsWithBackdrop && { borderWidth: 1, borderColor: outline }]} />
            )}
            <Text style={[styles.chipText, { color: selected ? contrastText(tagColor) : theme.colors.text, fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
              {truncateTag(tag.name)}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 6,
    gap: 6,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  chipText: { fontWeight: '500' },
  empty: {},
});
