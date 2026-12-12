import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement as h } from 'react';
import { renderToStaticMarkup as html } from 'react-dom/server';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ArrowRight, ArrowUp, ArrowUpRight, BookOpen, Copy, Expand, Languages, MessageSquare, PanelsTopLeft, Search, ShieldCheck, KeyRound, Send, UserRoundX, Users, X } from 'lucide-react';
import { languages, chapters } from '../site/content.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root,'dist-pages');
const read = file => readFile(join(root,file),'utf8');
const {version, repository} = JSON.parse(await read('package.json'));
const repo = repository.url.replace(/\.git$/, '');
if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(repo)) throw Error('Invalid GitHub repository URL');
const published = process.env.TAPE_PUBLISHED_VERSION;
if (published && published !== version) throw Error('Published version does not match this build.');
const live = published === version;
const icon = component => html(h(component,{size:18,strokeWidth:1.7,'aria-hidden':true}));
const arrow = icon(ArrowRight);
const num = i => String(i+1).padStart(2,'0');
const md = text => html(h(Markdown,{remarkPlugins:[remarkGfm],components:{
  table:({children})=>h('div',{className:'scroll',tabIndex:0},h('table',null,children))
}},text));
const engines = ['Antigravity','Codex','DeepSeek Harness','OpenCode','Claude Agent'];
await mkdir(join(out,'assets','screens'),{recursive:true});
await mkdir(join(out,'en'),{recursive:true});
for (const file of ['pages.css','pages.js','tape-mark.svg']) {
  await copyFile(join(root,file.endsWith('svg')?'assets':'site',file), join(out,'assets',file));
}
for(const [lang,t] of Object.entries(languages)) {
  const en = lang==='en', dir = en?join(out,'en'):out, assets = (en?'../':'./')+'assets/';
  const logo = `<a class="brand" href="./index.html" aria-label="Tape · ${t.home}"><img src="${assets}tape-mark.svg" width="35" height="35" alt="">Tape</a>`;
  const versionLabel = `<span class="edition">v${version} · ${t.note}${live?'':' · '+t.edition}</span>`;
  async function render(page,title,body) {
    const alt = (en?'../':'./en/')+page+'.html';
    const guide = page==='guide';
    await writeFile(join(dir,page+'.html'),`<!doctype html>
<html lang="${t.locale}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="description" content="${guide?t.guideIntro:t.summary}">
<title>${title}</title><link rel="icon" href="${assets}tape-mark.svg">
<link rel="alternate" hreflang="${en?'zh-CN':'en'}" href="${alt}">
<link rel="stylesheet" href="${assets}pages.css"><script defer src="${assets}pages.js"></script></head>
<body id="top" data-copied="${t.copied}" data-error="${t.error}">
<a class="skip" href="#main">${t.skip}</a>
<header><div class="wrap bar">${logo}<nav aria-label="Tape">
<a class="wide" href="./index.html#examples">${t.examples}</a><a class="wide" href="./index.html#engines">${t.engines}</a><a class="wide" href="./index.html#security">${t.security}</a>
<a href="./guide.html" ${guide?'aria-current="page"':''}>${icon(BookOpen)} ${t.guide}</a>
<a class="locale" lang="${en?'zh-CN':'en'}" href="${alt}">${icon(Languages)} ${t.switchTo}</a>
</nav></div></header>
${body}
<footer class="wrap">${logo}<a href="./guide.html">${t.guide}</a><a href="./privacy.html">${t.privacy}</a><a href="./terms.html">${t.terms}</a><a href="#top">${t.back} ${icon(ArrowUp)}</a></footer>
<dialog aria-label="${t.expand}"><div class="viewer-tools"><span></span><button class="zoom" data-fit="${t.fit}" data-zoom="${t.zoom}">${t.zoom}</button><button class="dismiss" aria-label="${t.close}">${icon(X)}</button></div><div class="canvas"><img alt=""></div></dialog>
</body></html>`);
  }
  for(const {id} of t.items){
    const file = id+'-'+lang+'.webp';
    await copyFile(join(root,'assets','screens',file),join(out,'assets','screens',file));
  }
  const figure = (item,guide=false) => {
    const src = assets+'screens/'+item.id+'-'+lang+'.webp';
    return `<figure><a data-image href="${src}" aria-label="${t.expand} · ${item.name}"><img alt="${item.alt}" width="3198" height="2000" ${guide?'loading="lazy"':item.id==='lead'?'fetchpriority="high"':''} src="${src}"></a>
    <figcaption><span>${item.name} · ${t.shot}</span><a data-image href="${src}">${icon(Expand)} ${t.expand}</a></figcaption></figure>`;
  };
  const copy = `<button data-copy aria-live="polite">${icon(Copy)}<span>${t.copy}</span></button>`;
  const companion = `<a class="companion" href="https://github.com/tape111/Tape-Plugin">${en?'Use Tape Plugin in Codex · Private':'在 Codex 中使用 Tape Plugin · 私有'} ${icon(ArrowUpRight)}</a>`;
  const cta = live?repo+'/releases/download/v'+version+'/Tape-'+version+'-win-x64-setup.exe':'./guide.html#start';
  await render('index','Tape · '+t.title.join(' '),`<main id="main">
  <section class="wrap hero">
   <div class="intro">${versionLabel}<h1>${t.title[0]}<br><em>${t.title[1]}</em></h1><p>${t.summary}</p>
    <a class="primary" href="${cta}">${live?t.download:t.start} ${arrow}</a><div>${companion}</div></div>
   <div class="showcase" id="modes">
    <div class="tabs" role="tablist" aria-label="${t.modes}">${t.items.map(({name,id},i)=>`<button role="tab" id="tab-${id}" aria-controls="panel-${id}" aria-selected="${i===2}" tabindex="${i===2?0:-1}">${icon([MessageSquare,Users,PanelsTopLeft][i])} ${name}</button>`).join('')}</div>
    ${t.items.map((item,i)=>`<section role="tabpanel" id="panel-${item.id}" aria-labelledby="tab-${item.id}" ${i===2?'':'hidden'}>${figure(item)}<p>${item.detail}</p></section>`).join('')}
   </div>
  </section>
  <section class="examples" id="examples"><div class="wrap">
   <div class="section-title"><h2>${t.exampleTitle}</h2><p>${t.exampleIntro}</p></div>
   <div class="steps">${t.items.map((item,i)=>`<article><span class="index">${num(i)} / ${item.name}</span><h3>${item.label}</h3>
     <blockquote>${item.prompt}</blockquote><div>${copy}<a href="./guide.html#${item.id}">${t.how} ${icon(ArrowUpRight)}</a></div></article>`).join('')}</div>
  </div></section>
  <section class="wrap engines" id="engines"><div><h2>${t.engineTitle}</h2><p>${t.engineBody}</p><a href="./guide.html#engines">${t.connect} ${arrow}</a></div>
    <ul>${engines.map((x,i)=>`<li>${x}${i===4?'<small>'+t.pending+'</small>':''}</li>`).join('')}</ul>
  </section>
  <section class="security" id="security" aria-labelledby="security-title">
    <div class="wrap security-layout">
      <div><span class="security-label">${icon(ShieldCheck)} ${t.security}</span>
        <h2 id="security-title">${t.securityTitle}</h2>
        <p>${t.securityIntro}</p>
        <a href="./privacy.html">${t.securityLink} ${arrow}</a>
      </div>
      <div class="security-topics">${t.securityItems.map(([title,body],i)=>`<article><span>${icon([KeyRound,Send,UserRoundX][i])}</span><div><h3>${title}</h3><p>${body}</p></div></article>`).join('')}</div>
    </div>
  </section></main>`);
  const source = await read(en?'docs/guide.en.md':'docs/guide.md');
  const parts = source.trim().replace(/\r/g,'').split(/^## /m).slice(1).map((s,i)=>{
    const [title,...lines]=s.split('\n');
    return {id:chapters[i], title, body:lines.join('\n')};
  });
  if(parts.length!==chapters.length || new Set(chapters).size!==parts.length)throw Error('Check guide sections for '+lang);
  const groupIdx = [0,4,7,11];
  const toc = parts.map(({title,id},i)=>`${groupIdx.includes(i)?'<b>'+t.groups[groupIdx.indexOf(i)]+'</b>':''}<a href="#${id}"><span>${num(i)}</span>${title}</a>`).join('');
  const articles = parts.map(({id,title,body},i)=>{
    const item=t.items.find(x=>x.id===id);
    return `<section class="chapter" id="${id}" tabindex="-1"><h2><a href="#${id}"><span>${num(i)}</span>${title}</a></h2>${md(body)}
      ${item?`<div class="prompt"><blockquote>${item.prompt}</blockquote>${copy}</div>${figure(item,true)}`:''}</section>`;
  }).join('');
  await render('guide',t.guideTitle,`<main class="wrap manual" id="main">
  <aside><details open><summary>${t.toc}</summary><nav class="toc" aria-label="${t.sections}">${toc}</nav></details></aside>
  <article class="body"><div class="guide-head">${versionLabel}<h1>${t.guideTitle}</h1><p>${t.guideIntro}</p>${companion}
  <div class="search">${icon(Search)}<input type="search" aria-label="${t.search}" placeholder="${t.search}"><button hidden>${t.clear}</button></div>
  <div class="matches" role="status" data-none="${t.empty}" data-found="${t.found}"></div></div>${articles}</article></main>`);
  for(const key of ['privacy','terms']){
    const content = (await read('docs/'+key+'.md')).split('<!-- en -->')[en?1:0];
    if(!content)throw Error('Missing '+key);
    await render(key,'Tape · '+t[key],`<main class="wrap body policy" id="main">${versionLabel}${md(content.replace(/\(guide(?:\.en)?\.md#[^)]+\)/g, '(./guide.html#engines)'))}</main>`);
  }
}
await import('./check-pages.mjs');
console.log('Built and checked the bilingual Tape site and guide in dist-pages/.');
