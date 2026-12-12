import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';

// The renderer bundles dependencies, so preserve their original notices separately.
export function thirdPartyNotices(root) {
  const packages = JSON.parse(readFileSync(join(root,'package-lock.json'),'utf8')).packages;
  const result = ['Tape desktop • Third-party notices','See also LICENSE and LICENSES.chromium.html in the Electron distribution.'];
  for(const [dir,entry] of Object.entries(packages)) {
    if(!dir || entry.dev) continue;
    const path=join(root,dir);
    // node-addon-api provides build-time headers. node-pty ships as a prebuilt binary.
    if(dir==='node_modules/node-addon-api' && !existsSync(path)) continue;
    if(!/^node_modules\/(?:[@a-zA-Z0-9_][\w.-]*\/?)+$/.test(dir))throw Error('Unexpected module path: '+dir);
    const files=readdirSync(path,{withFileTypes:true}).filter(f=>f.isFile() && /^(?:licen[cs]e|notice|copying)(?:\.|$|-)/i.test(f.name));
    if(!files.length) throw Error('Review missing license in '+dir);
    const pkg=JSON.parse(readFileSync(join(path,'package.json'),'utf8'));
    if(pkg.version!==entry.version) throw Error('Install from lockfile before packaging: '+dir);
    result.push('================ '+pkg.name+' '+pkg.version+' ================',
      ...files.map(f=>readFileSync(join(path,f.name),'utf8').trim()));
  }
  return result.join('\n\n')+'\n';
}
