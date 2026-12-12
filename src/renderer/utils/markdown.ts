/**
 * Safe URL transform for `react-markdown` v10+.
 *
 * `react-markdown`'s built-in `defaultUrlTransform` strips `file://` URLs and
 * Windows drive-letter paths (`D:/...` / `D:\...`) to `""`, turning local file
 * links into `<a href="">` which causes clicks to jump to the top of the page.
 *
 * This transform preserves `file://`, Windows drive paths, relative paths,
 * Tape deep links (`tape://`) and standard safe schemes while still blocking
 * dangerous schemes like `javascript:`, `vbscript:`, and `data:`.
 */
export function markdownUrlTransform(url: string): string {
  const trimmed = typeof url === 'string' ? url.trim() : '';
  if (!trimmed) return '';

  if (
    trimmed.startsWith('#') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../')
  ) {
    return trimmed;
  }

  // Windows absolute paths like `D:\dir\file.ts` or `C:/dir/file.md#L10-L20`.
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) {
    return trimmed;
  }

  const colonIdx = trimmed.indexOf(':');
  const firstDelimiterIdx = trimmed.search(/[/?#]/);
  if (colonIdx === -1 || (firstDelimiterIdx !== -1 && firstDelimiterIdx < colonIdx)) {
    return trimmed;
  }

  const scheme = trimmed.slice(0, colonIdx).toLowerCase();
  if (
    scheme === 'http' ||
    scheme === 'https' ||
    scheme === 'file' ||
    scheme === 'tape' ||
    scheme === 'mailto' ||
    scheme === 'irc' ||
    scheme === 'ircs' ||
    scheme === 'xmpp'
  ) {
    return trimmed;
  }

  return '';
}
