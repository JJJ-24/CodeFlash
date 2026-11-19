/// <reference types="node" />
/**
 * C++ の実行先（Wandbox と予備の Compiler Explorer）が今動いているかを確かめる。
 *
 * 実行: `npm run check:cpp`（リリースの前に流す）
 *
 * - Wandbox：アプリと同じ形（`hooks/useCodeExecution.ts` の `runCppViaWandbox`）で Hello World を送る
 * - Compiler Explorer：アプリの実コード（`lib/code-execution/cppFallback.ts`）をそのまま呼ぶ
 *   ＝送り方・結果の変換・User-Agent まで含めて確かめる
 *
 * 終了コード：Compiler Explorer も動かない（＝アプリで C++ がまったく実行できない）ときだけ 1。
 * Wandbox だけが止まっているときは 0（アプリは予備で実行できる）。
 *
 * ⚠️ どちらも無償の公開サービス。何度も続けて流さない（確かめたいときに1回）。
 */
/* eslint-disable @typescript-eslint/no-require-imports */
import * as nodePath from 'path';

import { installModuleStubs } from './db-harness';

const appVersion: string = require(nodePath.resolve(__dirname, '..', 'app.json')).expo.version;

// 開発用の確認だと分かるように版に印を付ける（運営者の記録でアプリの利用と見分けられる）
installModuleStubs({ 'expo-constants': { default: { expoConfig: { version: `${appVersion}-check` } } } });

const { runCppViaCompilerExplorer } = require('@/lib/code-execution/cppFallback');

const CODE = '#include <iostream>\nint main() { std::cout << "hi"; }';
const TIMEOUT_MS = 30_000;

async function checkWandbox(): Promise<string> {
  const resp = await fetch('https://wandbox.org/api/compile.json', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: CODE, compiler: 'gcc-13.2.0', 'compiler-option-raw': '-std=c++17\n-Wall' }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error(`HTTP ${resp.status}（${text.trim().slice(0, 80)}）`);
  const data = JSON.parse(text) as { status?: string; program_output?: string; compiler_error?: string };
  if (data.status !== '0' || data.program_output !== 'hi') {
    throw new Error(`実行結果が違う（status=${data.status} output=${JSON.stringify(data.program_output)} ${data.compiler_error ?? ''}）`);
  }
  return `実行できた（${data.program_output}）`;
}

async function checkCompilerExplorer(): Promise<string> {
  const data = await runCppViaCompilerExplorer(CODE, AbortSignal.timeout(TIMEOUT_MS));
  if (data.status !== '0' || data.program_output !== 'hi') {
    throw new Error(`実行結果が違う（status=${data.status} output=${JSON.stringify(data.program_output)}）`);
  }
  return `実行できた（${data.program_output}）`;
}

async function report(name: string, check: () => Promise<string>): Promise<boolean> {
  try {
    console.log(`${name.padEnd(18)}✓ ${await check()}`);
    return true;
  } catch (e) {
    console.log(`${name.padEnd(18)}✗ ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

async function main() {
  const [wandboxOk, ceOk] = await Promise.all([
    report('Wandbox', checkWandbox),
    report('Compiler Explorer', checkCompilerExplorer),
  ]);
  if (wandboxOk) console.log('\n→ ふだんどおり Wandbox で実行されます。');
  else if (ceOk) console.log('\n→ Wandbox が止まっています。アプリは予備の Compiler Explorer で実行します（Wandbox の3回の失敗を待つぶん遅い）。');
  else console.log('\n→ どちらも動いていません。アプリでは C++ を実行できず「サーバが混雑しています」と出ます。');
  process.exit(ceOk || wandboxOk ? 0 : 1);
}

main();
