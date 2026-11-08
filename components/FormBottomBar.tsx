import { Ionicons } from '@expo/vector-icons';
import { Keyboard, Pressable, StyleSheet, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BandColumn } from '@/components/BandColumn';
import { BAND_BUTTON_SIZE, useBandContent, useVerticalBand } from '@/components/HorizontalSafeAreaLayout';
import { useTheme } from '@/lib/theme';

/** 複製（アウトライン）の背景。削除・保存と同じくライト/ダークで変えない（ダークの surface だと chrome の上で沈んで見えた） */
const DUPLICATE_BG = '#FFFFFF';
const DUPLICATE_DISABLED_ICON = '#9E9E9E';

interface Props {
  /** 閉じる（左端の青い丸 ×）。ヘッダーの × と同じ関数を渡す（未保存なら破棄確認）。 */
  onClose: () => void;
  onSave: () => void;
  saveDisabled: boolean;
  /** 削除ボタン（ゴミ箱・danger）。編集画面のみ渡す。 */
  onDelete?: () => void;
  /** 複製ボタン（アウトライン）。カード編集のみ渡す。 */
  onDuplicate?: () => void;
  duplicateDisabled?: boolean;
  /** 水平パディング。デッキ/タグ＝20（既定）、カードエディタ＝16。 */
  horizontalPadding?: number;
}

/**
 * 入力系モーダル（デッキ/タグ/カードの新規・編集）共通の底部アクションバー。
 * 並び: 閉じる（青い丸）→ 削除（danger・任意）→ 複製（アウトライン・任意）→ 保存（primary）。
 * ボタンはアイコンのみ（言語/フォントサイズ非依存＝CLAUDE.md の方針）。
 *
 * 閉じるは他画面の左下フローティング「＜」（56pt の青い丸・left 20）と同じ形・ほぼ同じ位置に置く
 * ＝「左下の丸で抜ける」慣れがそのまま通じ、左下に削除（赤）が来て誤タップされるのも防ぐ。
 *
 * iPhone Duo の閉じた状態・開いた横向き（縦の帯がある）では、本文の下には描かず、同じボタンを丸にして
 * 帯に縦に並べる（061 Phase 4・Safari の閉じた状態と同じ）。閉じるは帯の上の定位置（Wi-Fi の下＝push 画面の「＜」と同じ位置）、
 * 削除 → 複製 → 保存は帯の下寄せ（横並びと同じ順）。
 * 画面キーボードが出ると帯の下のボタンは隠れるが、横並びのバーも同じくキーボードの下になる（ヘッダーの × ✓ は見えている）。
 */
export function FormBottomBar(props: Props) {
  const band = useVerticalBand();
  useBandContent(band ? <FormBandButtons {...props} /> : null);
  if (band) return null;
  return <FormBottomBarRow {...props} />;
}

function FormBandButtons({ onClose, onSave, saveDisabled, onDelete, onDuplicate, duplicateDisabled }: Props) {
  const theme = useTheme();
  return (
    <>
    {/* 帯のボタンの無いところのタップで入力のカーソルを外す（ヘッダーの余白と同じ。帯ではスクロールはしない） */}
    <Pressable style={StyleSheet.absoluteFill} onPress={() => Keyboard.dismiss()} accessible={false} />
    <BandColumn
      top={(
        <TouchableOpacity style={[styles.bandBtn, { backgroundColor: theme.colors.primary }]} onPress={onClose} hitSlop={6}>
          <Ionicons name="close" size={24} color="#FFF" />
        </TouchableOpacity>
      )}
    >
      {onDelete && (
        <TouchableOpacity style={[styles.bandBtn, { backgroundColor: theme.colors.danger }]} onPress={onDelete}>
          <Ionicons name="trash-outline" size={22} color="#FFF" />
        </TouchableOpacity>
      )}
      {onDuplicate && (
        <TouchableOpacity
          style={[styles.bandBtn, styles.actionBtnOutline, { borderColor: theme.colors.primary, backgroundColor: DUPLICATE_BG }, duplicateDisabled && styles.actionBtnDisabled]}
          onPress={onDuplicate}
          disabled={duplicateDisabled}
        >
          <Ionicons name="copy-outline" size={22} color={duplicateDisabled ? DUPLICATE_DISABLED_ICON : theme.colors.primary} />
        </TouchableOpacity>
      )}
      <TouchableOpacity
        style={[styles.bandBtn, { backgroundColor: theme.colors.primary }, saveDisabled && styles.actionBtnDisabled]}
        onPress={onSave}
        disabled={saveDisabled}
      >
        <Ionicons name="checkmark-sharp" size={22} color="#FFF" />
      </TouchableOpacity>
    </BandColumn>
    </>
  );
}

function FormBottomBarRow({ onClose, onSave, saveDisabled, onDelete, onDuplicate, duplicateDisabled, horizontalPadding = 20 }: Props) {
  const theme = useTheme();
  const { bottom: bottomInset } = useSafeAreaInsets();
  return (
    // 背景はヘッダー・タブバー・Duo の帯と同じ chrome（テーマの色）・本文との境目は細い線（chromeBorder）＝061 Phase 3 と同じ
    <View style={[styles.bottomBar, { backgroundColor: theme.colors.chrome, borderTopColor: theme.colors.chromeBorder, paddingHorizontal: horizontalPadding, paddingBottom: Math.max(bottomInset, 16) + 12 }]}>
      <TouchableOpacity style={[styles.closeBtn, { backgroundColor: theme.colors.primary }]} onPress={onClose} hitSlop={6}>
        <Ionicons name="close" size={28} color="#FFF" />
      </TouchableOpacity>
      {onDelete && (
        <TouchableOpacity style={[styles.actionBtn, { backgroundColor: theme.colors.danger }]} onPress={onDelete}>
          <Ionicons name="trash-outline" size={26} color="#FFF" />
        </TouchableOpacity>
      )}
      {onDuplicate && (
        <TouchableOpacity
          style={[styles.actionBtn, styles.actionBtnOutline, { borderColor: theme.colors.primary, backgroundColor: DUPLICATE_BG }, duplicateDisabled && styles.actionBtnDisabled]}
          onPress={onDuplicate}
          disabled={duplicateDisabled}
        >
          <Ionicons name="copy-outline" size={26} color={duplicateDisabled ? DUPLICATE_DISABLED_ICON : theme.colors.primary} />
        </TouchableOpacity>
      )}
      <TouchableOpacity
        style={[styles.actionBtn, { backgroundColor: theme.colors.primary }, saveDisabled && styles.actionBtnDisabled]}
        onPress={onSave}
        disabled={saveDisabled}
      >
        <Ionicons name="checkmark-sharp" size={26} color="#FFF" />
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  bottomBar: {
    flexDirection: 'row',
    gap: 12,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
  },
  closeBtn: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionBtn: {
    flex: 1,
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
  },
  actionBtnOutline: { borderWidth: 1.5 },
  // 帯のボタンの大きさ（48pt＝Safari と同じ）
  bandBtn: { width: BAND_BUTTON_SIZE, height: BAND_BUTTON_SIZE, borderRadius: BAND_BUTTON_SIZE / 2, alignItems: 'center', justifyContent: 'center' },
  actionBtnDisabled: { opacity: 0.5 },
});
