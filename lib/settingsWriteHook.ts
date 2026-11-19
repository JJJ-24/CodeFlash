/**
 * 064：設定の値が AsyncStorage へ書かれたことを、設定の同期（`lib/settingsSync.ts`）へ知らせる口。
 *
 * ストア（`store/settings.ts`・`store/theme.ts`）は設定を変えるたびに `emitSettingWritten` を呼ぶ。
 * 同期の側はここに聞き手を登録し、同期する項目なら DB（`app_settings`）にも書く。
 * ストアから同期の処理を直接 import しないのは循環を避けるため（同期の側がストアを読み直す）。
 *
 * `raw` は AsyncStorage に入った文字列そのもの。`null` は「キーを消した」（空の配列・マップ）。
 * ⚠️ 同期で DB から読んだ値を AsyncStorage へ書くときはここを通さない（DB へ書き戻してしまう）。
 */

type Listener = (key: string, raw: string | null) => void;

let listener: Listener | null = null;

export function onSettingWritten(fn: Listener): void {
  listener = fn;
}

export function emitSettingWritten(key: string, raw: string | null): void {
  listener?.(key, raw);
}
