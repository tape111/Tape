import type { ComposerAttachment, FileDiffResult } from '../../shared/types';

export function createGitDiffAttachment(diff: Pick<FileDiffResult, 'workspacePath' | 'path' | 'diff' | 'binary'>): ComposerAttachment {
  return {
    id: crypto.randomUUID(),
    kind: 'git-diff',
    name: diff.path.split(/[\\/]/).at(-1) || diff.path,
    path: `${diff.workspacePath.replace(/[\\/]+$/, '')}/${diff.path}`,
    ...(diff.binary || !diff.diff ? {} : { excerpt: diff.diff.slice(0, 1600) }),
  };
}
