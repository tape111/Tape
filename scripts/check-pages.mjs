import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {readFile,readdir,lstat} from 'node:fs/promises';
import {join,dirname,resolve,relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chapters} from '../site/content.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const out=join(root,'dist-pages');
const pages=['index','guide','privacy','terms'].flatMap(page=>[page+'.html','en/'+page+'.html']);
const images=['chat','lead','meeting'].flatMap(mode=>['zh','en'].map(lang=>mode+'-'+lang+'.webp'));
const allowed=new Set([...pages,...images.map(name=>'assets/screens/'+name),'assets/pages.css','assets/pages.js','assets/tape-mark.svg']);
for(const name of await readdir(out,{recursive:true})){
  const stat=await lstat(join(out,name));
  if(stat.isDirectory())continue;
  assert.ok(stat.isFile() && allowed.has(name.split(sep).join('/')),'Unexpected output: '+name);
}
for(const file of allowed)assert.ok((await lstat(join(out,file))).isFile(),file);

// These are recorded UI states from the reviewed, isolated desktop captures.
const catalog=JSON.parse(await readFile(join(root,'assets/screens/catalog.json'),'utf8'));
assert.deepEqual(catalog.map(x=>x.file).sort(),images.sort());
for(const shot of catalog){
  const bytes=await readFile(join(out,'assets/screens',shot.file));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),shot.sha256,'Review and register the replacement screenshot: '+shot.file);
  assert.deepEqual([shot.width,shot.height],[3198,2000]);
  if(shot.file.startsWith('lead-')){
    assert.equal(shot.columns,3);
    assert.deepEqual(shot.tracks,['completed','completed','completed','completed','running','queued']);
  }
}
const html=new Map(await Promise.all(pages.map(async file=>[file,await readFile(join(out,file),'utf8')])));
const {version,repository}=JSON.parse(await readFile(join(root,'package.json'),'utf8'));
const repo=repository.url.replace(/\.git$/, '');
const release=repo+'/releases/download/v'+version+'/Tape-'+version+'-win-x64-setup.exe';
for(const [page,source] of html){
  assert.doesNotMatch(source,/undefined|<video|tape-workflows|[A-Z]:[\\/]Users[\\/]|\b127\.0\.0\.1:\d+|file:\/\//i);
  const ids=[...source.matchAll(/\sid="([^"]+)"/g)].map(match=>match[1]);
  assert.equal(ids.length,new Set(ids).size,'Duplicate anchor in '+page);
  const companion = 'https://github.com/tape111/Tape-Plugin';
  const showCompanion = /(?:index|guide)\.html$/.test(page);
  assert.equal(source.includes('href="'+companion+'"'), showCompanion, 'Check sibling project link on '+page);
  for(const [,url] of source.matchAll(/\s(?:href|src)="([^"]+)"/g)){
    if(showCompanion && url===companion)continue;
    if(url===release && process.env.TAPE_PUBLISHED_VERSION===version)continue;
    const [local,id]=url.split('#');
    const target=local?relative(out,resolve(out,dirname(page),local)).split(sep).join('/'):page;
    assert.ok(allowed.has(target),'Unexpected link '+url+' on '+page);
    if(id)assert.ok(html.get(target)?.includes('id="'+id+'"'),'Missing link target '+url);
  }
  if(page.endsWith('index.html')){
    assert.match(source, page.startsWith('en/') ? /without a Tape account/ : /无需注册 Tape 账号/);
    assert.equal(source.includes('href="'+release+'"'), process.env.TAPE_PUBLISHED_VERSION===version, 'Wrong download target for '+page);
    const security = source.match(/<section [^>]*id="security"[\s\S]*?<\/section>/)?.[0];
    assert.ok(security, 'Missing account security section on '+page);
    assert.equal((security.match(/<article>/g) || []).length, 3);
    assert.ok(security.includes('href="./privacy.html"'));
    assert.match(security, page.startsWith('en/') ? /sign-in tokens/ : /登录令牌/);
    assert.match(security, page.startsWith('en/') ? /AI reviewer/ : /AI 审核/);
    assert.match(security, page.startsWith('en/') ? /Revoke access/ : /撤销授权/);
  }
  if(page.endsWith('guide.html')){
    assert.match(source, page.startsWith('en/') ? /Local account \(recommended\)/ : /本机账号（推荐）/);
    assert.match(source, page.startsWith('en/') ? /Isolated Tape profile/ : /Tape 独立环境/);
    for (const id of chapters)assert.ok(ids.includes(id),'Missing section: '+id);
  }
  if(/(guide|index)\.html$/.test(page)){
    const lang=page.startsWith('en/')?'en':'zh';
    for (const mode of ['chat','meeting','lead'])assert.ok(source.includes('assets/screens/'+mode+'-'+lang+'.webp'));
  }
}
console.log('Checked '+pages.length+' pages, links and '+catalog.length+' approved captures.');
