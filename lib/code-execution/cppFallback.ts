/**
 * C++ 実行の予備の実行先＝Compiler Explorer（godbolt.org）。
 *
 * Wandbox（`useCodeExecution` の `runCppViaWandbox`）がリトライしても失敗したときだけ呼ぶ。
 * 2026-11-19 に Wandbox が全コンパイラで HTTP 500 を返し続けたのがきっかけ。
 *
 * 運営者（Matt Godbolt）には 2026-11-19 にメールで確認し、了承をもらった。条件は
 * **アプリからの通信だと分かる User-Agent を付けること**だけ（回数制限は不要・問題があれば連絡をくれる）。
 * ⚠️ User-Agent は外さないこと（`USER_AGENT`）。
 *
 * 返り値は Wandbox の応答と同じ形（`CppRunData`）にそろえ、結果の表示は Wandbox と共通の処理に任せる
 * ＝どちらで実行されたかで見え方を変えない（ファイル名も Wandbox と同じ `prog.cc` に置き換える）。
 */

import Constants from 'expo-constants';

export const CPP_FALLBACK_ENABLED = true;

const COMPILER_EXPLORER_URL = 'https://godbolt.org/api/compiler/g132/compile'; // gcc 13.2＝Wandbox の gcc-13.2.0 と同じ

/** 運営者に頼まれた「アプリからの通信だと分かる」User-Agent（例：`CodeFlash/1.15.0 (iOS)`）。 */
const USER_AGENT = `CodeFlash/${Constants.expoConfig?.version ?? 'unknown'} (iOS)`;

/** Wandbox の `compile.json` の応答（必要な項目だけ）。予備の実行先もこの形で返す。 */
export type CppRunData = {
  status?: string;
  compiler_error?: string;
  program_output?: string;
  program_error?: string;
};

type CeLine = { text: string };
type CeResponse = {
  code?: number;
  didExecute?: boolean;
  timedOut?: boolean;
  stdout?: CeLine[];
  stderr?: CeLine[];
  buildResult?: { code?: number; stderr?: CeLine[] };
};

// コンパイラの診断に付く端末の色指定（ESC [ … m / K）。
const ANSI_PATTERN = /\x1b\[[0-9;]*[mK]/g;

function joinLines(lines: CeLine[] | undefined): string {
  return (lines ?? []).map((l) => l.text.replace(ANSI_PATTERN, '').replace(/<source>/g, 'prog.cc')).join('\n');
}

/**
 * Compiler Explorer でコンパイル・実行する。サーバ側の失敗（HTTP エラー・実行されなかった）は例外を投げる
 * ＝呼び出し元は Wandbox の失敗のまま扱う。abort は `AbortError` のまま伝わる。
 */
export async function runCppViaCompilerExplorer(code: string, signal: AbortSignal): Promise<CppRunData> {
  const resp = await fetch(COMPILER_EXPLORER_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': USER_AGENT },
    body: JSON.stringify({
      source: code,
      options: {
        userArguments: '-std=c++17 -Wall',
        executeParameters: { args: [], stdin: '' },
        compilerOptions: { executorRequest: true },
        filters: { execute: true },
        tools: [],
        libraries: [],
      },
      lang: 'c++',
      allowStoreCodeDebug: false,
    }),
    signal,
  });
  if (!resp.ok) throw new Error(`Compiler Explorer API error: ${resp.status}`);
  const data = (await resp.json()) as CeResponse;

  const buildFailed = (data.buildResult?.code ?? 0) !== 0;
  if (buildFailed) {
    // コンパイルエラー：stderr は「Build failed」だけなので出さない（Wandbox も実行結果は空）
    return { status: '1', compiler_error: joinLines(data.buildResult?.stderr) };
  }
  // ビルドは通ったのに実行されていない＝サーバ側の問題（コードの誤りではない）
  if (!data.didExecute) throw new Error('Compiler Explorer did not execute the program');

  const programError = joinLines(data.stderr);
  return {
    status: data.timedOut ? '-1' : String(data.code ?? 0),
    compiler_error: joinLines(data.buildResult?.stderr) || undefined,
    program_output: joinLines(data.stdout) || undefined,
    program_error: data.timedOut ? [programError, 'Timed out'].filter(Boolean).join('\n') : programError || undefined,
  };
}
