import { mentionsRequests } from '@/lib/code-execution/pyRequestsShim';
import { pagesFromDeckStages, resolveDeckStageSql } from '@/lib/deckStages';
import type { CodeBlock, DeckStage } from '@/types';

/**
 * 058：コードブロックの中で J/K が止まる「あったり無かったりする」項目。
 * 並びは画面の上から順（`CodeBlockItem` の描画順と同じ）。
 */
export type CodeSubStop = 'sqlInit' | 'sqlStage' | 'htmlInit' | 'htmlStage' | 'previewInit' | 'pyPages' | PyPageStop | 'pyPagesShow' | 'sqlView' | 'output';

/** 059：「デッキのページ」の一覧の i 番目の URL（一覧が**開いているときだけ**止まる） */
export type PyPageStop = `pyPage:${number}`;

/** 止まり先が「デッキのページ」の URL なら、その番号（それ以外は null） */
export function pyPageIndexOf(sub: CodeSubStop | null | undefined): number | null {
  if (!sub || !sub.startsWith('pyPage:')) return null;
  const n = Number(sub.slice('pyPage:'.length));
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/**
 * 「デッキのページ」の一覧を学習画面に出すか。明示の設定が無ければ本文に `requests` があるブロックだけ出す
 * ＝出力を見るだけのカードに無関係な行を出さず、今あるカードも編集せずに済む。
 * ⚠️ 判定に使うのは保存された本文（学習者の書き換えで一覧が出たり消えたりしない）。
 * ⚠️ 表示だけの判定＝実行には使わない（判定が外れても `requests.get()` は同じに動く）。
 */
export function deckPagesShown(block: Pick<CodeBlock, 'content' | 'showDeckPages'>): boolean {
  return block.showDeckPages ?? mentionsRequests(block.content);
}

/** 「学習画面に表示」の切り替え。自動と同じ向きなら設定を消す（＝スイッチを戻せば自動に戻る） */
export function deckPagesShownPatch(block: Pick<CodeBlock, 'content'>, shown: boolean): Pick<CodeBlock, 'showDeckPages'> {
  return { showDeckPages: shown === mentionsRequests(block.content) ? undefined : shown };
}

/**
 * SQL ブロックの実行前に流れる初期化SQL（デッキ → ブロックの順・空は除く）。学習者向けの「データベース」の行はこれがあるときだけ出す。
 */
export function sqlViewInits(block: CodeBlock, sqlStages: DeckStage[] | null | undefined): string[] {
  if (block.language !== 'sql') return [];
  return [resolveDeckStageSql(sqlStages, block), block.sqlInit ?? ''].filter((s) => s.trim() !== '');
}

/** 土台（HTML/CSS）を積む web 系の言語か */
export function isWebLanguage(language: string): boolean {
  return language === 'html' || language === 'javascript' || language === 'typescript' || language === 'css';
}

/**
 * 選択中のデッキ土台の id。選択 id 未指定なら先頭。
 * **「使わない」と、削除済みの id を指しているときは null**（効果としては土台なし）。
 */
export function activeDeckStageId(stages: DeckStage[], off: boolean | undefined, selectedId: string | undefined): string | null {
  if (off) return null;
  return stages.find((st) => st.id === (selectedId ?? stages[0]?.id))?.id ?? null;
}

/**
 * 058：そのブロックで表示されている止まり先（編集モード・折りたたみでないとき）。
 * ⚠️ 表示条件は `CodeBlockItem` の各セクションと同じにしておく（ずれると見えない項目に止まる／見える項目に止まらない）。
 */
export function codeBlockSubStops(
  block: CodeBlock,
  { isPro, htmlStages, sqlStages, pyPagesExpanded, hasPreviewFrame }: { isPro: boolean; htmlStages: DeckStage[]; sqlStages: DeckStage[]; pyPagesExpanded?: boolean; hasPreviewFrame?: boolean },
): CodeSubStop[] {
  if (!isPro) return [];
  const web = isWebLanguage(block.language);
  const sql = block.language === 'sql';
  const stops: CodeSubStop[] = [];
  // 本文から近い順＝強い順（ブロック → デッキ）。SQL も HTML/CSS も同じ並び
  if (sql) stops.push('sqlInit');
  if (sql && sqlStages.length > 0) stops.push('sqlStage');
  if (web) stops.push('htmlInit');
  if (web && htmlStages.length > 0) stops.push('htmlStage');
  if (block.language === 'html') stops.push('previewInit');
  // プレビューの枠（Return＝折りたたみの開閉）。⚠️ 編集モードだけ＝折りたためるのは編集モードだけなので（BlockEditor のプレビューの絞り込みから外れる）
  if (web && hasPreviewFrame) stops.push('output');
  // 059：Python の「デッキのページ」（URL 名の土台があるときだけ出る）。**一覧が開いているときだけ**中の URL にも止まる
  // ＝閉じていれば見出しで1回止まるだけ（ふだんの J の手数は増えない・053 の「折りたたんだ中身は飛ばす」と同じ）
  if (block.language === 'python') {
    const pages = pagesFromDeckStages(htmlStages);
    if (pages.length > 0) {
      stops.push('pyPages');
      if (pyPagesExpanded) pages.forEach((_, i) => stops.push(`pyPage:${i}`));
      stops.push('pyPagesShow');
    }
  }
  return stops;
}
