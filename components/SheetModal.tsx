import { useEffect, useState, type ReactNode } from 'react';
import { Modal } from 'react-native';

interface Props {
  visible: boolean;
  /** シートの閉じるアニメーションの長さ。この時間が経ってから Modal を外す（外すと中身が一瞬で消えるため） */
  closeMs: number;
  /** Android の戻る */
  onRequestClose: () => void;
  children: ReactNode;
}

/**
 * 画面の中に重ねていた下からのシート（統計の学習の記録・ドーナツ・デッキ／期間の選択）を RN `Modal` に載せる入れ物。
 * 画面の中に重ねるだけだと、暗い覆いが本文にしかかからず、**ヘッダー・下のタブバー・Duo の帯が明るいまま押せた**
 * （開いたまま別のタブや検索へ移れて、戻るとシートが残っている）。ほかのシートと同じく全部を覆う（2026-11-09）。
 *
 * - 提示は `animationType="none"`＝VC のトランジションが無いので開いた直後からタッチが届く（CLAUDE.md「中央ダイアログ」と同じ理由）。
 *   シートのスライド・覆いのフェードは今までどおり各シートの JS のアニメーション。
 * - 閉じるときは `closeMs` 待ってから外す（すぐ外すとスライドアウトが見えない）。
 * - ⚠️ シートの中から出す `Modal`（ⓘ・ショートカット一覧）は **children の中**に置く（兄弟にすると2枚目が開かない）。
 * - ⚠️ 中身の入れ物に `useBandAvoidingStyle()` を当てる（Modal は Duo の帯まで覆う）。
 */
export function SheetModal({ visible, closeMs, onRequestClose, children }: Props) {
  const [shown, setShown] = useState(visible);
  if (visible && !shown) setShown(true);
  useEffect(() => {
    if (visible || !shown) return;
    const id = setTimeout(() => setShown(false), closeMs);
    return () => clearTimeout(id);
  }, [visible, shown, closeMs]);

  return (
    <Modal visible={shown} transparent animationType="none" onRequestClose={onRequestClose}>
      {children}
    </Modal>
  );
}
