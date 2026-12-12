(() => {
  const one = (s, root=document) => root.querySelector(s);
  const all = s => [...document.querySelectorAll(s)];
  const locale = one('.locale');
  const alt = locale.href;
  const tabs = all('[role="tab"]');
  const show = (button, focus=false) => {
    for (const tab of tabs) {
      const active = tab===button;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
    }
    button.closest('.showcase').classList.add('switched');
    if (focus) button.focus({preventScroll:true});
    locale.href = alt+'#'+button.id;
  };
  tabs.forEach((tab,i)=>{
    tab.addEventListener('click',()=>show(tab));
    tab.addEventListener('keydown',e=>{
      const pos = {ArrowRight:i+1, ArrowLeft:i-1, Home:0, End:tabs.length-1}[e.key];
      if (pos===undefined) return;
      e.preventDefault();
      show(tabs[(pos+tabs.length)%tabs.length],true);
    });
  });
  const dialog = one('dialog'), canvas = one('.canvas'), img = one('img',canvas), zoom = one('.zoom');
  const scale = large => {
    canvas.classList.toggle('large',large);
    zoom.textContent=large?zoom.dataset.fit:zoom.dataset.zoom;
    canvas.scrollTo(0,0);
  };
  for (const link of all('[data-image]')) link.addEventListener('click',e=>{
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !dialog.showModal) return;
    e.preventDefault();
    const figure=link.closest('figure');
    one('.viewer-tools span').textContent=one('figcaption span',figure).textContent;
    img.src=link.href;
    img.alt=one('img',figure).alt;
    scale(false);
    dialog.showModal();
  });
  zoom.onclick = () => scale(!canvas.classList.contains('large'));
  img.onclick=zoom.onclick;
  one('.dismiss').onclick=()=>dialog.close();
  dialog.onclick=e=>{if(e.target===dialog) dialog.close();};
  dialog.onclose=()=>img.removeAttribute('src');
  for(const button of all('[data-copy]')){
    const label=one('span',button), original=label.textContent;
    let timer;
    button.onclick=async()=>{
      const quote=one('blockquote',button.closest('article, .prompt'));
      try {
        await navigator.clipboard.writeText(quote.textContent);
        label.textContent=document.body.dataset.copied;
      } catch {
        const range=document.createRange();
        range.selectNodeContents(quote);
        const selection=window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        label.textContent=document.body.dataset.error;
      }
      clearTimeout(timer);
      timer=setTimeout(()=>label.textContent=original,2000);
    };
  }
  const chapters=all('.chapter'), links=all('.toc a'), input=one('.search input'), menu=one('aside details');
  const mobile=matchMedia('(max-width: 840px)');
  const mark=()=>{
    const visible=chapters.filter(x=>!x.hidden);
    const active=visible.filter(x=>x.getBoundingClientRect().top<=138).at(-1) || visible[0];
    links.forEach(a=>{
      if (active && a.hash==='#'+active.id) a.setAttribute('aria-current','location');
      else a.removeAttribute('aria-current');
    });
    if (active && locale.hash!=='#'+active.id) {
      locale.href=alt+'#'+active.id;
      const current=one('.toc a[aria-current]');
      if(current && !mobile.matches){
        const nav=one('aside'), h=nav.getBoundingClientRect(), box=current.getBoundingClientRect();
        if(box.bottom>h.bottom || box.top<h.top)nav.scrollTop+=box.top-h.top-60;
      }
    }
  };
  const search=()=>{
    const value=input.value.trim().toLowerCase(), words=value.split(/\s+/);
    let found=0;
    chapters.forEach((chapter,i)=>{
      const text=chapter.textContent.toLowerCase();
      const match=words.every(w=>text.includes(w));
      chapter.hidden=links[i].hidden=!match;
      if (match)found++;
    });
    for(const h of all('.toc b')){
      let node=h.nextElementSibling;
      while(node?.matches('a[hidden]'))node=node.nextElementSibling;
      h.hidden=!node?.matches('a');
    }
    const result=one('.matches');
    result.textContent=!value?'':found?found+' '+result.dataset.found:result.dataset.none;
    one('.search button').hidden=!value;
    mark();
  };
  if(input){
    input.oninput=search;
    one('.search button').onclick=()=>{input.value='';search();input.focus();};
    const layout=()=>{menu.open=!mobile.matches;};
    layout();
    mobile.addEventListener('change',layout);
    links.forEach(a=>a.onclick=()=>{if(mobile.matches) menu.open=false;});
    let frame=0;
    addEventListener('scroll',()=>{if(!frame)frame=requestAnimationFrame(()=>{frame=0;mark();});},{passive:true});
    addEventListener('load',mark);
    mark();
  }
  const route=()=>{
    const target=document.getElementById(location.hash.slice(1));
    if(tabs.includes(target))show(target);
    if(target?.classList.contains('chapter') && target.hidden){
      input.value='';search();target.scrollIntoView();
    }
  };
  route();
  addEventListener('hashchange',route);
})();
