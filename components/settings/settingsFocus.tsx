import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import type { GestureResponderEvent, LayoutChangeEvent, ScrollViewInstance, StyleProp, ViewStyle } from 'react-native';

import { useLatestRef } from '@/hooks/useLatestRef';
import { centeredScrollY } from '@/lib/scrollCenter';
import { EDITING_BORDER, useTheme } from '@/lib/theme';
import { useSettingsStore } from '@/store/settings';

import { settingsStyles } from './styles';

/**
 * 053：設定の詳細画面のキーボード操作。フォーカスできる1項目が受け取る操作。
 * 項目が持たない操作は渡さない（そのキーはその項目では何もしない）。
 */
export interface SettingsFocusHandlers {
  /** H・`,`・← */
  onLeft?: () => void;
  /** L・`.`・→ */
  onRight?: () => void;
  /** ⇧H・⇧`,`・⇧←（スライダーの大きい刻み）。渡さなければ何もしない */
  onLeftBig?: () => void;
  /** ⇧L・⇧`.`・⇧→ */
  onRightBig?: () => void;
  /** Return＝**開く・入る**（一覧・スライダー・シートを開く・折りたたみ開閉） */
  onActivate?: () => void;
  /** Space＝**スイッチの ON/OFF**（Phase 3 で Return と分けた＝1行が「開く」と「スイッチ」を両方持てる） */
  onToggle?: () => void;
  /** Delete（Backspace）＝削除（確認は呼び出し側で出す） */
  onDelete?: () => void;
  /** 1〜9（0 始まりの番号で渡す）。選択肢型の直接選択 */
  onSelect?: (index: number) => void;
  /** S（試聴） */
  onPreview?: () => void;
  /** セクションの見出し＝⇧J/⇧K の行き先 */
  section?: boolean;
}

export interface SettingsFocusRegistry {
  /** ⚠️ 位置（setLayout）とは別に持つ＝onLayout は登録の effect より先に届くことがあるため。 */
  register: (id: string, handlers: { current: SettingsFocusHandlers }) => () => void;
  /** y は親（`SettingsFocusGroup`）の中の位置。スクロール位置は `getOffset() + y`。 */
  setLayout: (id: string, y: number, h: number, getOffset: () => number) => void;
  focusedId: string | null;
  /** 055：項目を青枠の対象にする（入力欄にカーソルが入ったとき＝キー以外の経路でその項目へ移ったとき） */
  claim: (id: string) => void;
  /** 中の入力欄にカーソルが入っている項目（枠をオレンジにする） */
  editingId: string | null;
  setEditing: (id: string, editing: boolean) => void;
}

export const SettingsFocusContext = createContext<SettingsFocusRegistry | null>(null);

/** 親の、スクロールの中身から見た y を返す（`SettingsDetail` の直下＝0）。 */
const SettingsFocusOffsetContext = createContext<() => number>(() => 0);

/**
 * 白枠（`SettingsFocusGroup` の `frame`）の中の行が、自分の位置を枠へ届けるための窓口。
 * 枠が青枠を描く＝行ごとに白枠の端から端まで広げられる（行は自分の左右に何があるか知らない）。
 */
interface FrameApi {
  register: (id: string, getLayout: () => { y: number; h: number } | undefined) => () => void;
  /** フォーカス中の行の位置が変わった（折りたたみ・説明の開閉）＝枠を描き直す */
  relayout: () => void;
}
const FrameContext = createContext<FrameApi | null>(null);

/** 青枠を白枠の上下の縁へ吸着させる距離（白枠の上下の余白 14〈データ管理は 20〉＋少し）。これより離れていれば縁まで伸ばさない */
const FRAME_SNAP = 22;
/** 白枠の角丸（`settingsStyles.card`）。縁に吸着した側だけこの角丸にする */
const FRAME_RADIUS = 12;

/**
 * 子の項目に「自分の y」を渡す入れ物（カード・行のまとまり）。入れ子にできる。
 * ⚠️ 項目（`useSettingsFocusItem` の `onLayout` を当てる View）は、**いちばん近い
 * `SettingsFocusGroup`（無ければ `SettingsDetail`）の直接の子**に置く＝onLayout の y は親の中の位置なので、
 * 間に素の View を挟むと y がずれる。
 * 位置は onLayout でしか取らない（`measureLayout` は ScrollView の中身の座標とスクロール量の扱いが読みにくい）。
 */
export function SettingsFocusGroup({ children, style, frame, bleed = 6 }: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  /**
   * 白枠そのもの（`settingsStyles.card`）に付ける。中の行（入れ子の Group の中も含む）の青枠を
   * **白枠の左右の縁いっぱい**に描く（デッキ/タグの編集画面と同じ見え方）。
   * 上下は行から `bleed` まで・隣の行との中間まで広げ、白枠の上下の縁に近ければ縁まで伸ばす。
   */
  frame?: boolean;
  /**
   * 青枠を行の上下へ広げる上限。既定 6＝白枠の `gap: 12` の半分＝行どうしがちょうど接する。
   * ⚠️ 大きくしすぎない＝行のあいだに説明・注記などフォーカスしない中身があると、青枠がそこへ食い込む。
   * 行のあいだに区切り線しか無い白枠（データ管理）だけ大きくして区切り線まで届かせる。
   */
  bleed?: number;
}) {
  const parentOffset = useContext(SettingsFocusOffsetContext);
  const yRef = useRef(0);
  const getOffset = useCallback(() => parentOffset() + yRef.current, [parentOffset]);
  const theme = useTheme();
  const ctx = useContext(SettingsFocusContext);
  const rowsRef = useRef(new Map<string, () => { y: number; h: number } | undefined>());
  const [height, setHeight] = useState(0);
  const [, setTick] = useState(0);
  const frameApi = useMemo<FrameApi>(() => ({
    register: (id, getLayout) => {
      rowsRef.current.set(id, getLayout);
      return () => { rowsRef.current.delete(id); };
    },
    relayout: () => setTick((n) => n + 1),
  }), []);

  let ring: ReactNode = null;
  const focusedId = ctx?.focusedId ?? null;
  // ⚠️ 青枠の位置はレンダー中に、行の位置の登録簿（rowsRef）から計算する＝登録簿は変わるたびに relayout で描き直しを頼む作り
  //    （位置は onLayout で届く＝state にすると行の数だけ描き直しが増える）。ref をレンダー中に読むのはここだけ（docs/062 Phase 5）
  /* eslint-disable react-hooks/refs */
  if (frame && focusedId && rowsRef.current.has(focusedId)) {
    const base = getOffset();
    const rows = [...rowsRef.current.entries()]
      .map(([id, get]) => ({ id, l: get() }))
      .filter((e): e is { id: string; l: { y: number; h: number } } => e.l !== undefined)
      .map((e) => ({ id: e.id, top: e.l.y - base, bottom: e.l.y - base + e.l.h }))
      .sort((a, b) => a.top - b.top);
    const i = rows.findIndex((r) => r.id === focusedId);
    if (i !== -1) {
      const r = rows[i];
      const prev = rows[i - 1];
      const next = rows[i + 1];
      let top = Math.max(r.top - bleed, prev ? (prev.bottom + r.top) / 2 : -Infinity);
      let bottom = Math.min(r.bottom + bleed, next ? (r.bottom + next.top) / 2 : Infinity);
      const snapTop = !prev && r.top <= FRAME_SNAP;
      const snapBottom = !next && height > 0 && height - r.bottom <= FRAME_SNAP;
      if (snapTop) top = 0;
      if (snapBottom) bottom = height;
      ring = (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute', left: 0, right: 0, top, height: bottom - top,
            borderWidth: 2, borderColor: ctx?.editingId === focusedId ? EDITING_BORDER : theme.colors.primary,
            borderTopLeftRadius: snapTop ? FRAME_RADIUS : 0, borderTopRightRadius: snapTop ? FRAME_RADIUS : 0,
            borderBottomLeftRadius: snapBottom ? FRAME_RADIUS : 0, borderBottomRightRadius: snapBottom ? FRAME_RADIUS : 0,
          }}
        />
      );
    }
  }
  /* eslint-enable react-hooks/refs */

  const content = (
    <SettingsFocusOffsetContext.Provider value={getOffset}>
      {children}
    </SettingsFocusOffsetContext.Provider>
  );
  return (
    <View
      style={style}
      onLayout={(e) => {
        yRef.current = e.nativeEvent.layout.y;
        if (frame) setHeight(e.nativeEvent.layout.height);
      }}
    >
      {frame ? <FrameContext.Provider value={frameApi}>{content}</FrameContext.Provider> : content}
      {ring}
    </View>
  );
}

/**
 * 項目を登録し、フォーカス中かどうかと、位置を控える `onLayout` を返す。
 * `SettingsDetail` の外（キー操作に対応していない画面）では何もしない（focused は常に false）。
 */
/** 行の中のボタンから、この行を青枠の対象にする（モーダルを開くボタンはタッチの終わりが届かないことがある＝`tapToClaim` の代わり） */
export const SettingsRowClaimContext = createContext<(() => void) | null>(null);

export function useSettingsFocusItem(handlers: SettingsFocusHandlers, claim = false) {
  const ctx = useContext(SettingsFocusContext);
  const getOffset = useContext(SettingsFocusOffsetContext);
  const id = useId();
  const handlersRef = useLatestRef(handlers);
  const register = ctx?.register;
  useEffect(() => {
    if (!register) return;
    return register(id, handlersRef);
  }, [register, id, handlersRef]);
  // 055：`claim` が true になったら、この項目を青枠の対象にする（入力欄にカーソルが入ったとき）。
  const claimFn = ctx?.claim;
  const setEditing = ctx?.setEditing;
  useEffect(() => {
    if (!setEditing) return;
    setEditing(id, claim);
    return () => setEditing(id, false);
  }, [claim, setEditing, id]);
  useEffect(() => {
    if (claim && claimFn) claimFn(id);
  }, [claim, claimFn, id]);
  const setLayout = ctx?.setLayout;
  /** 白枠（frame）へ渡す、スクロールの中身から見た位置。onLayout で控える */
  const layoutRef = useRef<{ y: number; h: number } | null>(null);
  const onLayout = (e: LayoutChangeEvent) => {
    layoutRef.current = { y: e.nativeEvent.layout.y, h: e.nativeEvent.layout.height };
    setLayout?.(id, e.nativeEvent.layout.y, e.nativeEvent.layout.height, getOffset);
  };
  const getAbsLayout = useCallback(() => {
    const l = layoutRef.current;
    return l ? { y: getOffset() + l.y, h: l.h } : undefined;
  }, [getOffset]);
  // 055：項目の中をタップしたら、その項目を青枠の対象にする（最後に触った場所からキー操作を続けられる）。
  // 中の部品（色の見本・スイッチ・入力欄など）のタップも拾えるよう、項目を包む View のタッチで判定する。
  // ⚠️ スクロールのために指を置いただけでは移さない＝ほとんど動かさずに離したとき（タップ）だけ。
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const tapToClaim = {
    onTouchStart: (e: GestureResponderEvent) => {
      touchStartRef.current = { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY };
    },
    onTouchEnd: (e: GestureResponderEvent) => {
      const s = touchStartRef.current;
      touchStartRef.current = null;
      if (!s || !claimFn) return;
      if (Math.abs(e.nativeEvent.pageX - s.x) < TAP_SLOP && Math.abs(e.nativeEvent.pageY - s.y) < TAP_SLOP) claimFn(id);
    },
    onTouchCancel: () => { touchStartRef.current = null; },
  };
  return { id, focused: ctx?.focusedId === id, onLayout, tapToClaim, getAbsLayout, claimSelf: () => claimFn?.(id) };
}

/** タップとみなす指の移動量の上限（pt）。これ以上動いたらスクロールとして扱い、青枠を移さない。 */
export const TAP_SLOP = 10;

/** フォーカス中の青枠。レイアウトを変えないよう絶対配置で重ねる（カードの角丸に合わせる）。 */
export function SettingsFocusRing({ visible }: { visible: boolean }) {
  const theme = useTheme();
  if (!visible) return null;
  return (
    <View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, { borderRadius: 12, borderWidth: 2, borderColor: theme.colors.primary }]}
    />
  );
}

/**
 * フォーカスできる設定カード（`settingsStyles.card` の見た目）。`onPress` を渡すとカード全体が押せる。
 * 中身は呼び出し側がそのまま書く＝既存のカードを包むだけで対応できる。
 */
export function SettingsFocusCard({ children, style, onPress, ...handlers }: SettingsFocusHandlers & {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  onPress?: () => void;
}) {
  const theme = useTheme();
  const { focused, onLayout, tapToClaim } = useSettingsFocusItem(handlers);
  const cardStyle = [settingsStyles.card, { backgroundColor: theme.colors.surface }, style];
  if (onPress) {
    return (
      <Pressable style={cardStyle} onPress={onPress} onLayout={onLayout} {...tapToClaim}>
        {children}
        <SettingsFocusRing visible={focused} />
      </Pressable>
    );
  }
  return (
    <View style={cardStyle} onLayout={onLayout} {...tapToClaim}>
      {children}
      <SettingsFocusRing visible={focused} />
    </View>
  );
}

/**
 * カードの**中の**1行をフォーカスできるようにする（学習設定など、カードに複数の設定が並ぶ画面）。
 * 中身をそのまま包むだけ（自身は素の View＝レイアウトは変えない）。青枠は行の外側へ少しはみ出して描く
 * （行はカードの内側の余白に接しているので、枠を行ぴったりにすると文字に触れて読みにくい）。
 */
export function SettingsFocusRow({ children, style, variant = 'row', ringRadius, claim, ...handlers }: SettingsFocusHandlers & {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  /**
   * `card`＝中身がカード1枚（通知のスケジュール行など）＝枠をカードの縁にぴったり重ねる。
   * `button`＝中身が塗りのボタン1つ（角丸10）＝枠をボタンの外側に少し離して描く（縁に重ねると同じ色で見えない。`ConfirmModal` のボタンと同じ）。
   * `fill`＝行がカードの端から端まで広がっている（デッキ/タグの新規・編集）＝枠を行ぴったりに重ね、角は `ringRadius`。
   */
  variant?: 'row' | 'card' | 'button' | 'fill';
  /** `fill` の角丸（上端・下端）。カードの先頭の行は上だけ・末尾の行は下だけ丸める（カードの角に合わせる） */
  ringRadius?: { top: number; bottom: number };
  /** 055：true になったらこの行を青枠の対象にする（中の入力欄にカーソルが入ったとき） */
  claim?: boolean;
}) {
  const theme = useTheme();
  const { id, focused, onLayout, tapToClaim, getAbsLayout, claimSelf } = useSettingsFocusItem(handlers, claim);
  const ringColor = claim ? EDITING_BORDER : theme.colors.primary;
  // 白枠（frame）の中の行は、青枠を白枠に描いてもらう（白枠の縁いっぱいに広げるため）。
  const frame = useContext(FrameContext);
  const inFrame = frame !== null && variant === 'row';
  const register = frame?.register;
  useEffect(() => {
    if (!register || variant !== 'row') return;
    return register(id, getAbsLayout);
  }, [register, variant, id, getAbsLayout]);
  // 描き直しは青枠が出ているときだけ（フォーカスが無ければ全行の onLayout で白枠を再描画しない）。
  // ⚠️ フォーカス中の行だけでなく**隣の行が動いたときも**描き直す＝青枠の上下は隣の行の位置から決まる。
  //    上の説明（`SettingsFocusBarrier`）を閉じると隣の行が詰まるが、その位置を拾わないと古い位置のまま枠が伸びる。
  const anyFocused = useContext(SettingsFocusContext)?.focusedId != null;
  const handleLayout = (e: LayoutChangeEvent) => {
    onLayout(e);
    if (inFrame && anyFocused) frame.relayout();
  };
  return (
    <View style={style} onLayout={handleLayout} {...tapToClaim}>
      <SettingsRowClaimContext.Provider value={claimSelf}>{children}</SettingsRowClaimContext.Provider>
      {focused && !inFrame && (
        <View
          pointerEvents="none"
          style={variant === 'card'
            ? { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, borderRadius: 12, borderWidth: 2, borderColor: ringColor }
            : variant === 'button'
            ? { position: 'absolute', top: -5, bottom: -5, left: -5, right: -5, borderRadius: 15, borderWidth: 2, borderColor: ringColor }
            : variant === 'fill'
            ? {
              position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, borderWidth: 2, borderColor: ringColor,
              borderTopLeftRadius: ringRadius?.top ?? 0, borderTopRightRadius: ringRadius?.top ?? 0,
              borderBottomLeftRadius: ringRadius?.bottom ?? 0, borderBottomRightRadius: ringRadius?.bottom ?? 0,
            }
            : {
              position: 'absolute', top: -5, bottom: -5, left: -8, right: -8,
              borderRadius: 8, borderWidth: 2, borderColor: ringColor,
            }}
        />
      )}
    </View>
  );
}

/**
 * 白枠（`SettingsFocusGroup` の `frame`）の青枠が**食い込んではいけない中身**（行の下に開く ⓘ の説明など）。
 * 白枠には「フォーカスしない行」として登録する＝青枠はこの中身とのあいだの中間で止まる。
 * 行どうしの間隔が詰まったまとまり（学習設定の文字体系＝`gap: 2`）では、説明を開くと次の行が遠のいて
 * 青枠が `bleed` の上限まで伸び、説明の上端に食い込んでいた（閉じているときは中間の 1pt で止まる）。
 * ⚠️ 置き場所は行と同じ＝**いちばん近い `SettingsFocusGroup` の直接の子**（onLayout の y をそのまま使うため）。
 */
export function SettingsFocusBarrier({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const getOffset = useContext(SettingsFocusOffsetContext);
  const frame = useContext(FrameContext);
  const id = useId();
  const layoutRef = useRef<{ y: number; h: number } | null>(null);
  const getAbsLayout = useCallback(() => {
    const l = layoutRef.current;
    return l ? { y: getOffset() + l.y, h: l.h } : undefined;
  }, [getOffset]);
  const register = frame?.register;
  const relayout = frame?.relayout;
  useEffect(() => {
    if (!register) return;
    // ⚠️ 外れたときに描き直さない＝この瞬間の隣の行はまだ古い位置（説明のぶん下）にあり、
    //    描き直すと青枠が一瞬そこまで伸びる。隣の行が詰まった onLayout で描き直される（`SettingsFocusRow`）。
    return register(id, getAbsLayout);
  }, [register, id, getAbsLayout]);
  return (
    <View
      style={style}
      onLayout={(e) => {
        layoutRef.current = { y: e.nativeEvent.layout.y, h: e.nativeEvent.layout.height };
        relayout?.();
      }}
    >
      {children}
    </View>
  );
}

/**
 * 055：J/K のフォーカス管理（053 の `SettingsDetail` から切り出し）。設定の詳細画面と、デッキ/タグの新規・編集画面で共用する。
 * 返り値の `registry` を `SettingsFocusContext.Provider` で子に渡し、ScrollView に `scrollRef`（呼び出し側の ref）・
 * `onLayout={onViewportLayout}`・`onContentSizeChange`・`onScroll` で `scrollYRef` を更新させる。キーの割り当ては呼び出し側が行う
 * （画面ごとに使えるキーが違うため＝デッキ画面は H が「HTML/CSS 土台」）。
 */
export function useFocusRegistry(scrollRef: RefObject<ScrollViewInstance | null>, scrollYRef: RefObject<number>) {
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const focusedIdRef = useLatestRef(focusedId);
  const handlersMap = useRef(new Map<string, { current: SettingsFocusHandlers }>());
  const layoutMap = useRef(new Map<string, { y: number; h: number; getOffset: () => number }>());
  const register = useCallback((id: string, handlers: { current: SettingsFocusHandlers }) => {
    handlersMap.current.set(id, handlers);
    return () => {
      handlersMap.current.delete(id);
      layoutMap.current.delete(id);
      if (focusedIdRef.current === id) setFocusedId(null);
    };
  }, [focusedIdRef]);
  const setLayout = useCallback((id: string, y: number, h: number, getOffset: () => number) => {
    layoutMap.current.set(id, { y, h, getOffset });
  }, []);
  /** スクロールの中身から見た位置（親の `SettingsFocusGroup` の位置を足す）。毎回計算し直す。 */
  const absLayout = (id: string) => {
    const l = layoutMap.current.get(id);
    return l ? { y: l.getOffset() + l.y, h: l.h } : undefined;
  };
  // 055：キー以外（入力欄にカーソル・タップ）で青枠を移すのは、キーボードショートカットが ON のときだけ
  //（OFF の人には青枠は意味が無く、タップのたびに枠が出ると邪魔になる）。
  const keyboardShortcutsEnabled = useSettingsStore((s) => s.keyboardShortcutsEnabled);
  const enabledRef = useLatestRef(keyboardShortcutsEnabled);
  const claim = useCallback((id: string) => { if (enabledRef.current) setFocusedId(id); }, [enabledRef]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const setEditing = useCallback((id: string, editing: boolean) => {
    setEditingId((cur) => (editing ? id : cur === id ? null : cur));
  }, []);
  // ショートカットを OFF にしたら（表示画面のキーボードのトグルなど）残っている青枠を消す
  // 062 Phase 4：effect で直すと描画の後に1コマ古い値が見える＋lint の set-state-in-effect。React の勧める「レンダー中に前の値と比べて直す」形
  if (!keyboardShortcutsEnabled && focusedId !== null) setFocusedId(null);
  const registry = useMemo<SettingsFocusRegistry>(() => ({ register, setLayout, focusedId, claim, editingId, setEditing }), [register, setLayout, focusedId, claim, editingId, setEditing]);

  const viewportHRef = useRef(0);
  const contentHRef = useRef(0);
  // 自動スクロール：フォーカスした項目を**画面の真ん中**へ送る（ホーム・カード一覧の J/K と同じ＝`centeredScrollY`）。
  // ⚠️ 位置は毎回 layoutMap から読む＝文字サイズの変更などでレイアウトが動いても最新の値で測る。
  function scrollIntoView(id: string) {
    const l = absLayout(id);
    if (!l) return;
    const y = centeredScrollY(l, viewportHRef.current, contentHRef.current, scrollYRef.current);
    if (y !== null) scrollRef.current?.scrollTo({ y, animated: true });
  }
  // 並び＝画面上の縦位置の順（条件つきで出る行があっても順序が崩れない）。ヌルサイクル。
  function orderedIds() {
    return [...handlersMap.current.keys()]
      .map((id) => ({ id, l: absLayout(id) }))
      .filter((e): e is { id: string; l: { y: number; h: number } } => e.l !== undefined)
      .sort((a, b) => a.l.y - b.l.y)
      .map((e) => e.id);
  }
  function moveFocus(dir: 1 | -1) {
    const ids = orderedIds();
    if (ids.length === 0) return;
    const cur = focusedIdRef.current;
    const i = cur === null ? -1 : ids.indexOf(cur);
    let next: string | null;
    if (dir > 0) next = i === -1 ? (cur === null ? ids[0] : null) : i === ids.length - 1 ? null : ids[i + 1];
    else next = i === -1 ? (cur === null ? ids[ids.length - 1] : null) : i === 0 ? null : ids[i - 1];
    setFocusedId(next);
    if (next !== null) scrollIntoView(next);
  }
  // ⇧J/⇧K：前後のセクション見出しへ（学習設定など、見出しを持つ画面）。
  // 基準は「いまフォーカスしている行の位置」＝セクションの中の行からでも次の見出しへ跳べる。
  // フォーカスが無ければ ⇧J＝最初の見出し／⇧K＝最後の見出し。
  // **端では反対の端の見出しへ巡回する**（J/K と同じく巡回＝最下部から ⇧J 1回で最上部へ）。
  // ⚠️ J/K と違い「フォーカスなし」は挟まない＝見出しへ跳ぶキーで何も無い状態に着いても意味が無い
  //   （外したいときは Esc）。
  function moveSection(dir: 1 | -1) {
    const ids = orderedIds();
    const isSection = (id: string) => handlersMap.current.get(id)?.current.section === true;
    const sections = ids.filter(isSection);
    if (sections.length === 0) return;
    const cur = focusedIdRef.current;
    const i = cur === null ? -1 : ids.indexOf(cur);
    let next: string | undefined;
    if (i === -1) next = dir > 0 ? sections[0] : sections[sections.length - 1];
    else if (dir > 0) next = ids.slice(i + 1).find(isSection) ?? sections[0];
    else next = ids.slice(0, i).reverse().find(isSection) ?? sections[sections.length - 1];
    if (next === cur) return;
    setFocusedId(next);
    scrollIntoView(next);
  }
  const focused = () => (focusedIdRef.current ? handlersMap.current.get(focusedIdRef.current)?.current : undefined);


  const onViewportLayout = (e: LayoutChangeEvent) => { viewportHRef.current = e.nativeEvent.layout.height; };
  /** ScrollView の `onContentSizeChange` に渡す（真ん中へ送るときの下端の上限に使う） */
  const onContentSizeChange = (_w: number, h: number) => { contentHRef.current = h; };
  return { registry, focusedIdRef, setFocusedId, moveFocus, moveSection, focused, onViewportLayout, onContentSizeChange };
}

/** 選択肢の左右：端で止める（循環しない＝053「選択肢の左右は端で止める」）。 */
export function stepOption<T>(options: readonly T[], value: T, dir: 1 | -1): T {
  const i = options.indexOf(value);
  if (i === -1) return options[0];
  return options[Math.min(options.length - 1, Math.max(0, i + dir))];
}
