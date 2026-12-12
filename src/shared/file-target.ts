const URL_WITH_METADATA = /^(?:file|https?):\/\//i;
const LINE_FRAGMENT = /#L(\d+)(?:-L?(\d+))?$/i;

/** Separate link metadata while preserving literal characters in local paths. */
export function splitFileTarget(target: string): { path: string; lineFragment?: RegExpMatchArray } {
  if (URL_WITH_METADATA.test(target)) {
    const splitAt = target.search(/[?#]/);
    if (splitAt < 0) return { path: target };
    const fragmentAt = target.indexOf('#', splitAt);
    const fragment = fragmentAt < 0 ? null : target.slice(fragmentAt).match(LINE_FRAGMENT);
    return {
      path: target.slice(0, splitAt),
      lineFragment: fragment?.index === 0 ? fragment : undefined,
    };
  }

  const lineFragment = target.match(LINE_FRAGMENT);
  return lineFragment ? { path: target.slice(0, lineFragment.index), lineFragment } : { path: target };
}
