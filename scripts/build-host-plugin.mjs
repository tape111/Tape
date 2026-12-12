import { mkdirSync, copyFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { build } from './esbuild-runtime.mjs';

const root = resolve(import.meta.dirname, '..');
const catalog = resolve(root, 'dist-release/tape-host-local');
const plugin = resolve(catalog, 'plugins/tape');
for (const name of ['plugin.json', 'skills/tape-review/SKILL.md', 'skills/tape-review/agents/openai.yaml']) {
  mkdirSync(dirname(resolve(plugin, name)), { recursive: true });
  copyFileSync(resolve(root, 'plugins/tape', name), resolve(plugin, name));
}
await build({ entryPoints: [resolve(root, 'src/plugin/review.ts')], bundle: true, target:'node22',
  format: 'esm', platform:'node', external:['electron','node-pty'],
  outfile: resolve(plugin, 'skills/tape-review/scripts/review.mjs') });
mkdirSync(resolve(catalog,'.agents/plugins'),{recursive:true});
writeFileSync(resolve(catalog,'.agents/plugins/marketplace.json'), JSON.stringify({
  name:'tape-local', plugins:[{name:'tape', source:{source:'local',path:'./plugins/tape'},
    policy:{installation:'AVAILABLE',authentication:'ON_INSTALL'}, category:'Productivity'}],
},null,2));
console.log(catalog);
