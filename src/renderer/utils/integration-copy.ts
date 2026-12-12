import type { Locale, useUiCopy } from './locale';

export type UiMessage = [key: string, ...values: unknown[]];

const detailTemplates: ReadonlyArray<readonly [RegExp, string]> = [
  [/^已连接 @(.+)$/s, '已连接 @{0}'],
  [/^技能文件夹不存在：(.+)$/s, '技能文件夹不存在：{0}'],
  [/^插件文件夹不存在：(.+)$/s, '插件文件夹不存在：{0}'],
  [/^下载技能失败：HTTP (\d+)$/, '下载技能失败：HTTP {0}'],
  [/^命令可用：(.+)$/s, '命令可用：{0}'],
  [/^命令不存在或不在 PATH 中：(.+)$/s, '命令不存在或不在 PATH 中：{0}'],
  [/^HTTP (\d+)：(.+)$/s, 'HTTP {0}：{1}'],
  [/^HTTP 连接失败：(.+)$/s, 'HTTP 连接失败：{0}'],
];

/** Translate app-owned diagnostics while keeping paths and provider details intact. */
export function integrationDetail(ui: ReturnType<typeof useUiCopy>, message: string): string {
  const text = message.replace(/^Error invoking remote method '[^']+': (?:[\w]*Error: )?/, '');
  for (const [pattern, key] of detailTemplates) {
    const match = pattern.exec(text);
    if (match) return ui(key, ...match.slice(1));
  }
  return ui(text);
}

export function integrationDate(value: string, locale: Locale): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(locale);
}
