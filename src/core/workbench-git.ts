import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { GitOperation, RepositoryState, TreeInfo } from '../shared/desktop-tools';
import { getFileDiff } from './git-diff';
import { readJson, writeJsonAtomic } from './fsjson';

function git(cwd: string, args: string[], input?: string, raw=false): Promise<string> {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) Reflect.deleteProperty(env, key);
  return new Promise((accept, reject) => {
    const proc = execFile('git', ['--no-pager', '--literal-pathspecs', ...args], {
      cwd, env, timeout: args[0] === 'push' ? 90000 : 15000, windowsHide: true, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8',
    }, (error, stdout, stderr) => {
      if (error) reject(new Error((stderr || stdout || error.message).replace(/https?:\/\/[^/\s]+@/g, 'https://').slice(-900)));
      else accept(raw ? stdout : stdout.trimEnd());
    });
    proc.stdin?.on('error', () => {});
    proc.stdin?.end(input);
  });
}

function assertFile(root: string, path: string) {
  if (typeof path !== 'string' || !path || path.length > 4096 || /[\\:\0\r\n]/.test(path)) throw Error('Invalid Git path');
  let current = root;
  for (const part of path.split('/')) {
    if (!part || part === '.' || part === '..' || /^\.git[. ]*$/i.test(part)) throw Error('Invalid Git path');
    current = join(current, part);
    try {
      const info = lstatSync(current);
      if (info.isDirectory() && current === join(root,path)) throw Error('Select one file');
      if (info.isSymbolicLink()) throw Error('Linked paths cannot be changed here');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
}

export async function applyGitHunk(root: string, op: Extract<GitOperation, {kind:'hunk'}>) {
  assertFile(root, op.path);
  if (!['stage','unstage','discard'].includes(op.action) || !Number.isInteger(op.index) || op.index < 0) throw Error('Invalid hunk');
  const staged = op.action === 'unstage';
  const current = await getFileDiff(root, op.path, staged ? 'staged' : 'unstaged');
  if (current.binary || current.error || current.truncated || current.status !== 'modified' ||
      current.diff !== op.diff || current.diff.includes('\uFFFD')) throw Error('文件已变化或差异不完整，请刷新 / Refresh the diff');
  const [header, ...hunks] = current.diff.split(/(?=^@@ -\d)/m);
  if (!hunks[op.index] || !header.startsWith('diff --git ') || /^(?:old mode|new mode|rename |copy )/m.test(header)) throw Error('Unsupported hunk');
  // Never apply client supplied patch text. Build one patch from the fresh local diff.
  const args = ['apply', '--whitespace=nowarn', ...(op.action !== 'stage' ? ['--reverse'] : []),
    ...(op.action !== 'discard' ? ['--cached'] : []), '-'];
  await git(root, args, header + hunks[op.index]);
}

interface Context {
  dataDir: string;
  workspaceDir?: string;
  createChat: (path: string, title: string) => string;
  inUse: (path: string) => boolean;
  archive?: (id:string,path:string)=>void;
  preventRemoval?: (tree:TreeInfo)=>boolean;
  open: (url: string) => Promise<void>;
}
function remoteSlug(url: string) {
  return /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+)$/.exec(url)?.[1]?.replace(/\.git$/, '');
}
function files(output: string) { return output.split('\0').filter(Boolean); }
const repoLocks = new Set<string>();

export async function workbenchGit(workspace: string, op: GitOperation, ctx: Context) {
  const root = realpathSync.native(workspace);
  const top = realpathSync.native(await git(root, ['rev-parse','--show-toplevel']));
  if (root !== top) throw Error('请打开仓库根目录 / Open the repository root');
  const key = realpathSync.native(resolve(root, await git(root, ['rev-parse','--git-common-dir'])));
  const readOnly = ['git','checks','pullRequest'].includes(op.kind);
  if (!readOnly && repoLocks.has(key)) throw Error('Git operation in progress');
  if (!readOnly) repoLocks.add(key);
  try {
    const dir = ctx.workspaceDir ?? join(ctx.dataDir, 'worktrees');
    const registry = join(ctx.dataDir, 'worktrees.json');
    const all = () => readJson<(TreeInfo & {source:string})[]>(registry, []);
    const head = () => git(root, ['rev-parse','--verify','HEAD']).catch(() => '');
    const branch = () => git(root, ['symbolic-ref','--quiet','--short','HEAD']).catch(() => '');
    const tree = () => git(root, ['write-tree']);
    const origin = async () => remoteSlug(await git(root, ['remote','get-url','origin']).catch(() => ''));
    const tracked = () => all().filter(item => item.source === root && dirname(item.path) === dir && basename(item.path) === item.id);
    if (op.kind === 'git') {
      const [ref, sha, staged, changes, slug] = await Promise.all([branch(), head(),
        git(root,['diff','--cached','--name-only','-z','--no-renames']),
        git(root,['ls-files','-m','-d','-o','--exclude-standard','-z']), origin()]);
      const repo: RepositoryState = { branch:ref, head:sha, staged:files(staged), changes:[...new Set(files(changes))],
        tree:staged ? await tree() : '', origin:slug, trees:tracked() };
      return { repo };
    }
    if (op.kind === 'checks' || op.kind === 'pullRequest' || op.kind === 'comments') {
      const slug = await origin();
      const ref = await branch();
      const sha = await head();
      if (!slug || slug.split('/').some(s=>s==='.' || s==='..') || !ref || !sha) throw Error('需要 GitHub origin 和本地分支 / GitHub origin and branch required');
      if (op.kind === 'pullRequest') {
        await ctx.open('https://github.com/' + slug + '/compare/' + encodeURIComponent(ref) + '?expand=1');
        return { note: 'GitHub · ' + slug };
      }
      const api = async (path: string) => {
        const res = await fetch('https://api.github.com/repos/' + slug + path, { redirect:'error', signal:AbortSignal.timeout(12000) });
        if (!res.ok) throw Error('GitHub ' + res.status + ' · 仅支持公开仓库 / Public repositories only');
        return res.json();
      };
      if (op.kind === 'comments') {
        if (!Number.isSafeInteger(op.number) || op.number<1) throw Error('Invalid PR');
        const comments=await api('/pulls/'+op.number+'/comments?per_page=30');
        return {note:comments.map((c:{path:string;line:number;body:string;user?:{login:string}})=>
          [c.path,c.line,c.user?.login,c.body?.slice(0,2500)].join(' · ')).join('\n\n') || '0 comments'};
      }
      const [checks, pulls] = await Promise.all([api('/commits/' + sha + '/check-runs'), api('/pulls?head=' + encodeURIComponent(slug.split('/')[0]+':'+ref))]);
      return {note:[sha.slice(0,8), ...pulls.map((pr:{number:number; title:string})=>'PR #'+pr.number+' '+pr.title),
        ...checks.check_runs.map((check:{name:string;status:string;conclusion:string})=>check.name+' · '+(check.conclusion || check.status)),
        ...(!checks.total_count ? ['CI · 0'] : [])].join('\n')};
    }
    if (op.kind === 'file') {
      assertFile(root, op.path);
      if (op.action === 'stage') await git(root,['add','--',op.path]);
      else if (op.action === 'unstage') await git(root,await head() ? ['restore','--staged','--',op.path] : ['rm','--cached','--',op.path]);
      else throw Error('Unknown file operation');
    } else if (op.kind === 'hunk') {
      await applyGitHunk(root, op);
    } else if (op.kind === 'branch') {
      if (typeof op.branch !== 'string' || !/^[\p{L}\d_][\p{L}\d_./-]{0,119}$/u.test(op.branch)) throw Error('Invalid branch');
      await git(root, ['check-ref-format','--branch',op.branch]);
      await git(root, ['switch','-c',op.branch]);
    } else if (op.kind === 'commit') {
      if (typeof op.title !== 'string' || !op.title.trim() || op.title.length > 500 || /[\r\n\0]/.test(op.title)) throw Error('Invalid commit title');
      if (!op.tree || await tree() !== op.tree || await head() !== op.head) throw Error('暂存区已变化 / Refresh staged files');
      await git(root, ['commit','-m',op.title]);
    } else if (op.kind === 'push') {
      const pushUrl = await git(root, ['remote','get-url','--push','--all','origin']);
      if (!remoteSlug(pushUrl) || remoteSlug(pushUrl) !== op.origin || op.origin !== await origin() || !op.head || await head() !== op.head ||
          !op.branch || op.branch !== await branch()) throw Error('Check branch and GitHub origin');
      await git(root,['push','--no-follow-tags',pushUrl,op.head+':refs/heads/'+op.branch]);
    } else if (op.kind === 'isolate') {
      const base = await branch();
      if (!base || !await head()) throw Error('请先创建初始提交 / Commit a baseline first');
      if (typeof op.title !== 'string' || !op.title.trim() || op.title.length > 120) throw Error('Invalid title');
      mkdirSync(dir,{recursive:true});
      if (lstatSync(dir).isSymbolicLink()) throw Error('Invalid worktree folder');
      const id = randomUUID(), ref = 'tape/'+id, path = join(dir,id);
      await git(root,['worktree','add','-b',ref,path,'HEAD']);
      try {
        const sessionId = ctx.createChat(path, op.title.trim());
        writeJsonAtomic(registry,[...all(),{id,branch:ref,base,source:root,path,sessionId}]);
        return {sessionId};
      } catch (error) {
        // Leave the checkout intact if creating a chat or writing its registry failed.
        throw Error('Git 已创建工作树，请保留此路径 / Worktree created at '+path+' · '+String(error));
      }
    } else if (op.kind === 'integrate' || op.kind === 'removeTree' || op.kind === 'treePreview') {
      const item = tracked().find(t=>t.id===op.treeId);
      if (!item || !existsSync(item.path) || realpathSync.native(item.path) !== join(realpathSync.native(dir),item.id) || lstatSync(dir).isSymbolicLink() ||
          ctx.inUse(item.path) || await branch() !== item.base || await head() !== op.head ||
          await git(item.path,['symbolic-ref','--short','HEAD']) !== item.branch ||
          realpathSync.native(resolve(item.path, await git(item.path,['rev-parse','--git-common-dir']))) !== key)
        throw Error('工作树已变化或正忙 / Refresh worktrees and stop active tasks');
      if (await git(item.path,['status','--porcelain','-uall'])) throw Error('请先提交工作树改动 / Commit worktree changes first');
      const tip = await git(item.path,['rev-parse','HEAD']);
      const base=await git(root,['merge-base','HEAD',tip]);
      const changed=files(await git(root,['diff','--name-only','-z','--no-renames',base,tip]));
      const local=new Set(files(await git(root,['diff','--name-only','-z','--no-renames',base,'HEAD'])));
      if (op.kind==='treePreview') return {preview:{tip,files:changed,fastForward:base===op.head,conflicts:changed.filter(path=>local.has(path))}};
      if (op.tip!==tip) throw Error('工作树版本已变化 / Refresh the worktree');
      if (op.kind === 'integrate') {
        if (await git(root,['status','--porcelain'])) throw Error('请先处理主目录改动 / Clean the base workspace first');
        const ignored = new Set(files(await git(root,['ls-files','-o','-i','--exclude-standard','-z'])));
        const selected=op.paths ?? changed;
        if(!Array.isArray(selected) || selected.some(p=>!changed.includes(p)||ignored.has(p))) throw Error('检查所选路径或忽略文件 / Check selected or ignored files');
        for (const p of selected) assertFile(root,p);
        if(op.paths) {
          if(!selected.length || selected.length>80 || selected.some(p=>local.has(p)))throw Error('请选择无重叠的文件 / Select non-overlapping files');
          const patch=await git(root,['diff','--binary','--no-color','--no-ext-diff','--no-textconv','--no-renames',base,tip,'--',...selected],undefined,true);
          if(!patch || patch.includes('\uFFFD') || /^(?:new file mode|new mode) (?:120000|160000)/m.test(patch))throw Error('Unsupported diff');
          await git(root,['apply','--check','-'],patch);
          await git(root,['apply','-'],patch);
          return {note:'已应用至工作区，尚未提交 / Applied without committing'};
        }
        return {note:await git(root,['merge','--ff-only',tip])};
      }
      if (await git(item.path,['ls-files','-o','-i','--exclude-standard','-z'])) throw Error('存在忽略文件，保留工作树 / Ignored files present');
      await git(root,['merge-base','--is-ancestor',tip,'HEAD']);
      if (ctx.inUse(item.path) || ctx.preventRemoval?.(item)) throw Error('另一对话或默认工作区正在使用此目录 / Workspace is still in use');
      await git(root,['worktree','remove',item.path]);
      writeJsonAtomic(registry,all().filter(t=>t.id!==item.id));
      ctx.archive?.(item.sessionId,item.path);
    } else throw Error('Unknown Git action');
    return {note: 'OK'};
  } finally {
    if (!readOnly) repoLocks.delete(key);
  }
}
