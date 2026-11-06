import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';

import { SqlTable } from '@/components/code/ExecutionOutput';
import { buildSqlDatabaseViewHtml, SQL_DB_ROW_LIMIT, SQL_SANDBOX_BASE_URL } from '@/lib/code-execution/sandbox';
import { MAX_FONT_MULTIPLIER, useTheme } from '@/lib/theme';
import type { SqlTableResult } from '@/lib/code-execution/types';

/** sql.js の読み込みも含めた上限（SQL の実行と同じ 30 秒） */
const LOAD_TIMEOUT_MS = 30000;

type DbTable = SqlTableResult & { name: string; total: number };
type DbState =
  | { status: 'loading' }
  | { status: 'done'; tables: DbTable[] }
  | { status: 'error'; message: string };

interface Props {
  /** 流す初期化SQL（デッキ → ブロック）。実行時と同じ順 */
  sqlInits: string[];
}

/**
 * 初期化SQLを流した直後のデータベースの中身を、テーブルごとに見せる（ページ画面の「データベース」タブ）。
 * 実行と同じ sql.js を隠した WebView で動かし、結果の表は実行結果と同じ部品で描く。
 * 中身が変わったら作り直す＝呼び出し側が `key` を変える。
 */
export function SqlDatabaseView({ sqlInits }: Props) {
  const { t } = useTranslation();
  const theme = useTheme();
  const html = useMemo(() => buildSqlDatabaseViewHtml(sqlInits), [sqlInits]);
  const [state, setState] = useState<DbState>({ status: 'loading' });

  // WebView の中の締切は sql.js の読み込みが詰まると動かないので、こちらで見張る
  useEffect(() => {
    const timer = setTimeout(() => {
      setState((prev) => (prev.status === 'loading' ? { status: 'error', message: t('editor.sqlDbLoadFailed') } : prev));
    }, LOAD_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [t]);

  function handleMessage(e: WebViewMessageEvent) {
    let message: { type?: string; tables?: DbTable[]; reason?: string; message?: string };
    try {
      message = JSON.parse(e.nativeEvent.data);
    } catch {
      return;
    }
    if (message.type === 'sqlDb') {
      setState({ status: 'done', tables: message.tables ?? [] });
    } else if (message.type === 'sqlDbError') {
      setState({
        status: 'error',
        message: message.reason === 'load'
          ? t('editor.sqlDbLoadFailed')
          : t('editor.sqlDbInitFailed', { message: message.message ?? '' }),
      });
    }
  }

  return (
    <View style={styles.root}>
      <View style={styles.hiddenWebView}>
        <WebView
          source={{ html, baseUrl: SQL_SANDBOX_BASE_URL }}
          onMessage={handleMessage}
          javaScriptEnabled
          originWhitelist={['*']}
          scrollEnabled={false}
          allowsInlineMediaPlayback={false}
          mixedContentMode="always"
        />
      </View>
      {state.status === 'loading' && (
        <View style={styles.center}>
          <ActivityIndicator color="#8B949E" />
        </View>
      )}
      {state.status === 'error' && (
        <View style={styles.center}>
          <Text style={[styles.message, { fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
            {state.message}
          </Text>
        </View>
      )}
      {state.status === 'done' && state.tables.length === 0 && (
        <View style={styles.center}>
          <Text style={[styles.message, { fontSize: theme.fontSize.sm }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.content}>
            {t('editor.sqlDbEmpty')}
          </Text>
        </View>
      )}
      {state.status === 'done' && state.tables.length > 0 && (
        <ScrollView contentContainerStyle={styles.content}>
          {state.tables.map((table) => (
            <View key={table.name} style={styles.table}>
              <Text style={[styles.tableName, { fontSize: theme.fontSize.md }]} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                {table.name}
              </Text>
              <SqlTable table={table} />
              {table.total > SQL_DB_ROW_LIMIT && (
                <Text style={[styles.truncated, { fontSize: theme.fontSize.xs }]} maxFontSizeMultiplier={MAX_FONT_MULTIPLIER.ui}>
                  {t('editor.sqlDbTruncated', { shown: SQL_DB_ROW_LIMIT, total: table.total })}
                </Text>
              )}
            </View>
          ))}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  hiddenWebView: { position: 'absolute', width: 0, height: 0, opacity: 0 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  message: { color: '#C9C9C9', textAlign: 'center', lineHeight: 20 },
  content: { padding: 12, paddingBottom: 48, gap: 20 },
  table: { gap: 6 },
  tableName: { color: '#E5E7EB', fontWeight: '700', fontFamily: 'monospace' },
  truncated: { color: '#8B949E' },
});
