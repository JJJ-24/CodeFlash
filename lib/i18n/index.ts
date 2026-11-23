import { getLocales } from 'expo-localization';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

import en from '@/locales/en.json';
import es from '@/locales/es.json';
import ja from '@/locales/ja.json';
import pt from '@/locales/pt.json';
import zhHans from '@/locales/zh-Hans.json';
import zhHant from '@/locales/zh-Hant.json';

/**
 * 対応言語（047）＝**コード → その言語での言語名（自言語表記）**。
 * 言語を足すときは `locales/xx.json` を作り、上の import とここへ 1 行ずつ足すだけでよい。
 *
 * ⚠️ **端末言語の判定・設定の選択肢・言語名の表示は、すべてここが唯一の定義元**
 * （`store/settings.ts` の `resolveLanguage`／`LanguagePreference`、`LanguagePickerModal` が派生）
 * ＝ 2言語前提の `['ja','en'].includes(...)` を別の場所に書き足さないこと。
 * ⚠️ **言語名を翻訳ファイルに置かない**＝自言語表記はどの UI 言語でも同じ文字列なので、
 * `locales/*.json` に置くと言語数 × 対応言語数ぶん同じ値が並ぶ（実際そうなっていたので剥がした）。
 * `Intl.DisplayNames` は iOS の Hermes に無いため OS からも取れず、表を持つしかない。
 */
// ⚠️ 並びは表示言語の一覧の順＝iOS の言語の一覧と同じ順（日本語だけ先頭）。追加した順に足さない。
export const SUPPORTED_LANGUAGES = {
  ja: '日本語',
  en: 'English',
  'zh-Hans': '简体中文',
  'zh-Hant': '繁體中文',
  es: 'Español',
  pt: 'Português',
} as const;
export type SupportedLanguage = keyof typeof SUPPORTED_LANGUAGES;
export const SUPPORTED_LANGUAGE_CODES = Object.keys(SUPPORTED_LANGUAGES) as SupportedLanguage[];

export function isSupportedLanguage(code: string | undefined | null): code is SupportedLanguage {
  return !!code && code in SUPPORTED_LANGUAGES;
}

/**
 * 端末言語を対応言語へ解決した結果＝**「システム」を選んだときに実際に使われる言語**。
 * ⚠️ 起動時の `lng` と `store/settings.ts` の `resolveLanguage` の**両方がこれを呼ぶ**
 * （かつて同じ2行が2箇所に複製されていた）。
 */
export function resolveSystemLanguage(): SupportedLanguage {
  const locale = getLocales()[0];
  const code = locale?.languageCode ?? 'ja';
  if (code === 'zh') return isTraditionalChinese(locale) ? 'zh-Hant' : 'zh-Hans';
  return isSupportedLanguage(code) ? code : 'en';
}

/**
 * 中国語の端末が繁体字か。⚠️ **`languageCode` だけでは分からない**（簡体字も繁体字も `zh`）＝
 * 見ないと台湾・香港の端末に簡体字が出る。繁体字は `zh-Hant`（台湾の語彙）へ。
 * 文字体系（`Hans`/`Hant`）が取れなければ地域で判断する。
 */
function isTraditionalChinese(locale: { languageScriptCode?: string | null; regionCode?: string | null } | undefined): boolean {
  const script = locale?.languageScriptCode;
  if (script) return script === 'Hant';
  return ['TW', 'HK', 'MO'].includes(locale?.regionCode ?? '');
}

// eslint-disable-next-line import/no-named-as-default-member -- i18next の使い方どおり（既定のインスタンスのメソッド）
i18n.use(initReactI18next).init({
  resources: {
    ja: { translation: ja },
    en: { translation: en },
    es: { translation: es },
    'zh-Hans': { translation: zhHans },
    'zh-Hant': { translation: zhHant },
    pt: { translation: pt },
  },
  lng: resolveSystemLanguage(),
  fallbackLng: 'en',
  initImmediate: false,
  interpolation: { escapeValue: false },
});

export default i18n;
