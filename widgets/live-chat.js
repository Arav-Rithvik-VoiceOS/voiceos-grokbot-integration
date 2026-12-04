/* LiveChat: the live conversation in Arav's thread + show cards (refresh, earlier messages, lazy
   images, requests, choices, deferred messages, Open computer). Rows use the card's own markup. */
const LiveChat=(()=>{
 // The host gives a card 1000 requests for its whole life (VoiceOS 0.2.42+) (a reopened notch reloads the page, not the count), and
 // the in-place receipt's follow-ups share them. Automatic calls (refresh, images, deferred chunks, file polls)
 // stop at AUTO, the user's own actions at HARD; sends are never refused here, so they keep at least 20, usually 100.
 const END={completed:1,failed:1,cancelled:1,unknown:1},GAP=2e3,CAP=850,AUTO=900,HARD=980,LIMIT=1000;
 // requestState.ts's passive types that have nothing to do here. Connection prompts are passive too (no
 // attention badge), but they DO get Open: accounts connect only in Grok Bot's own window (CONNECT).
 const PASSIVE=/^(cursor-agent|bot-template-share)$/,CONNECT=/^(connectors?|listener-connect|scm-connect|onepassword-connect|team-access|slack-connect)$/;
 const DATA=/^data:image\/(png|jpeg|webp|gif);base64,/,UNSURE='The result is unconfirmed. Check Grok Bot before trying again.',OPEN='Open in Grok Bot';
 const PC='<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>';
 const DOC='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5"/></svg>';
 const h=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
 const fail=(msg,x)=>Object.assign(new Error(msg||'That didn’t go through.'),x);
 const num=v=>typeof v==='number'&&isFinite(v)?v:null,noop=()=>Promise.resolve();
 // Per document, so a reopened show-card pane reuses what it loaded.
 const IMG=new Map(),FULL=new Map(),keep=(m,k,v)=>{if(m.size>=32)m.delete(m.keys().next().value);m.set(k,v)};
 let anon=0;

 // Exact port of cards.ts chatStamp() / chatStamps(): a time only above the
 // first message, after a 15-minute gap, or on a new day, like Grok Bot.
 const GAPT=15*6e4,dayOf=ms=>{const d=new Date(ms);return new Date(d.getFullYear(),d.getMonth(),d.getDate()).getTime()};
 function chatStamp(ms,now){now=now||Date.now();const d=new Date(ms),time=d.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'}),days=Math.round((dayOf(now)-dayOf(ms))/864e5);
  if(days<=0)return 'Today '+time;if(days===1)return 'Yesterday '+time;if(days<7)return d.toLocaleDateString(undefined,{weekday:'long'})+' '+time;
  const same=d.getFullYear()===new Date(now).getFullYear();return d.toLocaleDateString(undefined,same?{month:'short',day:'numeric'}:{month:'short',day:'numeric',year:'numeric'})+', '+time}
 function chatStamps(list,now){let prev;return list.map(it=>{const ms=+it.timestampMs;if(typeof it.sys==='string'||!ms)return undefined;
  const show=prev===undefined||ms-prev>=GAPT||dayOf(ms)!==dayOf(prev);prev=ms;return show?chatStamp(ms,now):undefined})}
 // Exact port of cards.ts relTime() (the roster's "5m" labels).
 function relTime(ms){if(!ms)return '';const min=Math.floor((Date.now()-ms)/60000);if(min<1)return 'now';if(min<60)return min+'m';
  const hr=Math.floor(min/60);if(hr<24)return hr+'h';const day=Math.floor(hr/24);if(day===1)return 'Yesterday';
  if(day<7)return new Date(ms).toLocaleDateString(undefined,{weekday:'short'});return new Date(ms).toLocaleDateString(undefined,{month:'short',day:'numeric'})}

 function unpack(r){const t=r&&Array.isArray(r.content)&&r.content.find(b=>b&&b.type==='text');
  if(r&&r.isError)throw fail(t&&t.text||'Grok Bot could not complete this request.',{status:'failed'});
  if(r&&r.structuredContent)return r.structuredContent;
  if(t&&typeof t.text==='string'){try{return JSON.parse(t.text)}catch(_){throw fail(t.text,{status:'failed'})}}
  return r||{}}

 // One invoke queue per card document: the host rejects a second pending action, so the card's own sends wait
 // here too (queue). A turn ends on the host's terminal result, not on our timeout (the host may still be running
 // it); 150 s is only a backstop. The listener reads only its own 'lc_' requestIds.
 function bridge(o){let can=!!(o&&o.canInvoke),seq=0,chain=Promise.resolve();const wait=new Map(),ready=new Set();
  // A networked card has its own origin, so the count survives the notch's reloads there.
  const disk=location.protocol==='voiceos-widget:',use=(n=b.count+1)=>{b.count=Math.max(b.count,n);if(disk)try{localStorage.setItem('lc-used',String(b.count))}catch(_){}};
  const turn=go=>new Promise((ok,no)=>{chain=chain.then(()=>new Promise(free=>{const t=setTimeout(free,15e4),end=()=>{clearTimeout(t);free()};
   try{go(ok,no,end)}catch(e){end();no(e)}}))});
  // Refused before anything is posted: 'off' (no tools right now), 'auto' (automatic budget spent), 'hard' (card spent).
  const refuse=(why,no,end)=>{const msg=why==='off'?'Open this card again to reconnect to Grok Bot.':'Open a fresh Grok Bot card to continue.';end();no(fail(msg,{status:'failed',refused:why,error:msg}))};
  addEventListener('message',e=>{const m=e.data;if(e.source!==parent||!m||m.type!=='voiceos:toolResult'||!END[m.status])return;
   if(m.status==='failed'&&/action limit/i.test(m.error||''))use(LIMIT); // the host's budget is spent: ask no more
   const p=wait.get(m.requestId);if(!p)return;wait.delete(m.requestId);clearTimeout(p.t);p.end();const s=m.status;
   if(s!=='completed')return p.no(fail(s==='unknown'?UNSURE:m.error||(s==='cancelled'?'Cancelled.':''),{status:s,unknown:s==='unknown'}));
   if(m.resultOmitted)return p.no(fail('The result was too large for this card.',{status:'unknown',unknown:true}));
   try{const b=unpack(m.result);if(b&&b.ok===false)throw fail(b.message,{status:'failed'});p.ok(b||{})}catch(err){p.no(err)}});
  const b={count:0,refreshes:0,
   get canInvoke(){return can},
   set canInvoke(v){const was=can;can=!!v;if(can&&!was)ready.forEach(f=>{try{f()}catch(_){}})},
   onReady(f){ready.add(f);return()=>ready.delete(f)},
   // f posts the card's own invoke and settles on its terminal result.
   queue(f){return turn((ok,no,end)=>{if(!can)return refuse('off',no,end);use();Promise.resolve().then(f).then(ok,no).finally(end)})},
   // opt.auto: an automatic call, refused once AUTO is spent.
   call(name,args,opt){return turn((ok,no,end)=>{const auto=!!(opt&&opt.auto);
     if(!can)return refuse('off',no,end);if(b.count>=(auto?AUTO:HARD))return refuse(auto?'auto':'hard',no,end);
     use();const id='lc_'+Date.now().toString(36)+'_'+(++seq);
     // A timed-out call may already have acted: it rejects as unconfirmed and is never retried.
     const t=setTimeout(()=>no(fail(UNSURE,{status:'unknown',unknown:true})),(opt&&opt.timeoutMs)||6e4);
     wait.set(id,{ok,no,end,t});parent.postMessage({type:'voiceos:invokeTool',name,args:args||{},requestId:id},'*')})}};
  if(disk)try{b.count=+localStorage.getItem('lc-used')||0}catch(_){}
  return b}

 function mount(o){
  const br=o&&o.bridge,list=o&&o.list,T=(o&&o.target)||{},bot=T.id;
  if(!br||!list||!bot)return {refresh:noop,loadOlder:noop,openComputer:noop,destroy(){},hurry(){},addLocal:()=>'',setLocal(){},dropLocal(){},items:()=>[],nextBeforeSeq:()=>null};
  const say=(m,bad)=>{try{o.statusLine&&o.statusLine(m||'',!!bad)}catch(_){}};
  const rep=()=>{try{typeof report==='function'&&report()}catch(_){}};
  const key=(...a)=>bot+':'+a.join(':'),ui=new Map(),busyK=new Set(),bad=new Set();
  const norm=a=>{const seen=new Set();return (Array.isArray(a)?a:[]).filter(i=>i&&typeof i==='object').map(i=>{const {t,...r}=i;r.id=r.id==null?'lc-anon-'+(++anon):String(r.id);return r}).filter(i=>!seen.has(i.id)&&seen.add(i.id))};
  let items=norm(o.items),before=num(o.nextBeforeSeq),stick=true,dead=false,timer=0,busy=null,older=false,paused=false,erred=false,said=false,last=0,fast=-1;
  // o.onItems(items, before): the card's own copy for a reopened notch (VoiceOS rebuilds the card from its first HTML).
  const saved=()=>{try{o.onItems&&o.onItems(items.slice(),before)}catch(_){}};
  const el=(tag,cls,text)=>{const e=document.createElement(tag);e.className=cls;if(text)e.textContent=text;return e};
  const top=el('button','sys lc-older','Earlier messages'),end=el('div','sys lc-paused','Live updates paused. Open this conversation again to continue.');
  // Grok Bot's unread divider (line · label · line) above the first bot message newer than o.newSince (epoch ms).
  const since=num(o&&o.newSince),nl=el('div','lc-new');nl.setAttribute('role','separator');nl.setAttribute('aria-label','New messages');nl.innerHTML='<i></i><span>New messages</span><i></i>';
  // The bot's working row under the last message, like the Grok Bot app: its face
  // and what it is doing ("Finding today's date", "Typing…"), gone once it replies.
  const actRow=el('div','lc-act');actRow.setAttribute('role','status');actRow.setAttribute('aria-live','polite');
  let actOn='',actText=null,actWho=null,actOut=0,expectUntil=0,sentAt=0;
  // A group's members: a function, so a member the user just added counts at once.
  const members=()=>{const m=typeof T.members==='function'?T.members():T.members;return Array.isArray(m)?m:[]};
  function setAct(state,text,who){if(!o.renderActivity)return;text=text||'';who=who||(T.isGroup?members()[0]:bot);
   if(!state){if(!actOn)return;actOn='';actText=null;actRow.classList.add('lc-act-out');clearTimeout(actOut);actOut=setTimeout(()=>{if(!actOn){actRow.remove();actRow.classList.remove('lc-act-out');rep()}},280);return}
   clearTimeout(actOut);actRow.classList.remove('lc-act-out');
   if(!actOn){try{actRow.innerHTML=o.renderActivity(state,text,who)||''}catch(_){actRow.innerHTML=''}actOn=state;actText=text;actWho=who;draw();return}
   if(state===actOn&&text===actText&&who===actWho)return;
   // Another member took over: its own face, not the last one's.
   if(who!==actWho){actWho=who;actOn=state;actText=text;try{actRow.innerHTML=o.renderActivity(state,text,who)||''}catch(_){}rep();return}
   actOn=state;actText=text;
   try{o.updateActivity?o.updateActivity(actRow,state,text):(actRow.innerHTML=o.renderActivity(state,text)||'')}catch(_){}rep()}
  // Working until Grok Bot says otherwise; right after a send, until the reply lands.
  function actFrom(b,fresh){const ids=T.isGroup?members():[bot],rows=(b.bots||[]).filter(r=>ids.includes(r.id)),
    row=rows.find(r=>r.status==='thinking')||rows.find(r=>r.status==='working'),st=row&&row.status,who=row&&row.id;
   if(sentAt&&fresh.some(i=>i.from!=='me'&&typeof i.sys!=='string'&&+i.timestampMs>=sentAt-2e3))expectUntil=0;
   if(st==='thinking')return setAct('typing','',who);
   if(st==='working')return setAct('working',typeof row.activity==='string'?row.activity:'',who);
   setAct(Date.now()<expectUntil?'working':'','')}
  let pc=null;
  if(o.header&&!T.isGroup){pc=el('button','lc-pc');pc.title='View screen';pc.setAttribute('aria-label','View screen');pc.innerHTML=PC;
   const wm=o.header.querySelector('.mark');wm?wm.before(pc):o.header.append(pc);
   /* o.onScreen (show card) slides open the in-card screen pane; without it (thread card) fall back to
      opening the bot's computer in the big native window. */
   pc.addEventListener('click',()=>o.onScreen?o.onScreen():openComputer())}

  const view=it=>it.deferred&&FULL.get(key(it.id,it.deferred.version))||it;
  const st8=id=>{let u=ui.get(id);if(!u)ui.set(id,u={sel:new Set(),custom:'',v:0});return u};
  const link=(from,t)=>'<button class="sys lc-link '+from+'" data-lc-open>'+h(t)+'</button>';
  const mk=(m,f,i)=>key(m.id,Number.isInteger(f.index)?f.index:i),fs=m=>Array.isArray(m.media)?m.media:[];
  const word=s=>({dismissed:'Dismissed',expired:'Expired',denied:'Denied',failed:'Failed',cancelled:'Cancelled',unknown:'Status unavailable'}[s]||'Answered');
  const label=(c,a)=>String(a||'').split('\n').map(v=>{const x=(c.options||[]).find(x=>x.value===v||c.multiSelect&&String(x.value).replace(/\s*\n\s*/g,' ').trim()===v);return x?x.label||x.value:v}).filter(Boolean).join(', ');

  function media(m){return fs(m).map((f,i)=>{const k=mk(m,f,i),nm=h(f.name||'Attachment');
   if(f.kind!=='image')return '<button class="chip lc-file '+m.from+'" data-lc-open title="'+OPEN+'">'+DOC+'<span>'+nm+'</span></button>';
   if(IMG.has(k))return '<img class="lc-img '+m.from+'" src="'+h(IMG.get(k))+'" alt="'+nm+'">';
   if(bad.has(k))return link(m.from,'Image unavailable · '+OPEN);
   return '<div class="lc-img lc-ph '+m.from+'" data-lc-img="'+k.slice(k.lastIndexOf(':')+1)+'" role="img" aria-label="'+nm+'"><span>'+nm+'</span></div>'}).join('')}
  function choice(m){const c=m.choice;if(!c||typeof c!=='object')return '';const u=ui.get(m.id)||{},st=u.done?u.done.state:m.state||'pending',opts=Array.isArray(c.options)?c.options:[];
   let s='<div class="lc-card '+m.from+(st==='pending'?' lc-att':'')+'"><div class="lc-q"><span>'+h(c.prompt||'Choose an answer')+'</span></div>';
   if(st!=='pending'){const a=label(c,u.done?u.done.answer:m.answer);return s+'<div class="lc-ans">'+(st==='resolved'?'Answered'+(a?' · '+h(a):''):word(st))+'</div></div>'}
   const sel=u.sel||new Set(),off=u.busy||u.locked?' disabled':'';
   s+='<div class="lc-opts" role="group">'+opts.map((x,i)=>'<button class="lc-opt" data-lc-opt="'+i+'" aria-pressed="'+sel.has(i)+'"'+off+'><span class="lc-k">'+(c.multiSelect?(sel.has(i)?'✓':''):String.fromCharCode(65+i%26))+'</span><span class="lc-ot">'+h(x&&(x.label||x.value))+(x&&x.description?'<small>'+h(x.description)+'</small>':'')+'</span></button>').join('')+'</div>';
   if(c.allowCustom)s+='<input class="lc-in" data-lc-custom placeholder="Your answer" aria-label="Your answer" autocomplete="off" value="'+h(u.custom)+'"'+off+'>';
   return s+'<div class="lc-row">'+(c.multiSelect||c.allowCustom?'<button class="lc-btn pri" data-lc-send'+off+'>Send</button>':'')+'<button class="lc-btn" data-lc-dismiss'+off+'>Dismiss</button></div></div>'}
  function request(m){const r=m.request;if(!r||typeof r!=='object')return '';const pend=m.state==='pending';
   let s='<div class="lc-card '+m.from+(pend&&r.attention?' lc-att':'')+'"><div class="lc-q"><span>'+h(r.title||'Request')+'</span>'+(r.statusLabel?'<span class="chip">'+h(r.statusLabel)+'</span>':'')+'</div>';
   if(r.description)s+='<div class="lc-d">'+h(r.description)+'</div>';
   if(Array.isArray(r.details)&&r.details.length)s+='<dl class="lc-kv">'+r.details.slice(0,6).map(p=>'<dt>'+h(p&&p[0])+'</dt><dd>'+h(p&&p[1])+'</dd>').join('')+'</dl>';
   if(r.footer)s+='<div class="lc-f">'+h(r.footer)+'</div>';
   // Sign-ins and approvals finish in Grok Bot's own window: secrets never pass through VoiceOS, which logs tool calls.
   if(pend&&!(r.passive===true||PASSIVE.test(r.type||'')))s+='<div class="lc-row"><button class="lc-btn pri" data-lc-open="entry">'+OPEN+'</button>'+(/secret|credential|cookie/.test(r.type||'')?'<span class="lc-f">Sign in there, not here.</span>':CONNECT.test(r.type||'')?'<span class="lc-f">Connect it there.</span>':'')+'</div>';
   return s+'</div>'}
  function html(v,t){const m={...v,from:v.from==='me'?'me':'bot'};
   if(t)m.t=t;if(m.sys==='')return '';
   if(m.deferred){m.text=String(m.text||'').trim()+'…';delete m.html}
   let s='';try{s=o.renderItem(m)||''}catch(_){}
   if(typeof m.sys==='string')return s;
   return s+media(m)+choice(m)+request(m)+(m.deferred&&bad.has(key(m.id,m.deferred.version))?link(m.from,'This message did not load · '+OPEN):'')}
  // Everything a row's markup depends on except its time label, so draw() re-renders exactly the rows that changed.
  const sig=v=>JSON.stringify(v)+'|'+(ui.get(v.id)||{v:0}).v+(v.deferred&&bad.has(key(v.id,v.deferred.version))?'!':'')+fs(v).map((f,i)=>{const k=mk(v,f,i);return IMG.has(k)?'i':bad.has(k)?'x':'-'}).join('');

  // Pinned to the newest message until the user scrolls up (also true before the frame has any layout).
  const near=()=>list.scrollHeight-list.clientHeight-list.scrollTop<=24,bottom=()=>{list.scrollTop=list.scrollHeight};
  const onScroll=()=>{stick=near()},rsz=typeof ResizeObserver==='function'?new ResizeObserver(()=>{if(stick&&!dead)bottom()}):null;
  function anchor(){const y=list.getBoundingClientRect().top;for(const w of list.children){if(!w.dataset.lc)continue;const k=w.children;
   for(let i=0;i<k.length;i++){const r=k[i].getBoundingClientRect();if(r.bottom>y+1)return {id:w.dataset.lc,i,top:r.top}}}return null}
  function draw(mode){if(dead)return;
   const pin=stick,h0=list.scrollHeight,y0=list.scrollTop,a=mode?null:anchor();
   const old=new Map([...list.children].filter(n=>n.dataset.lc).map(n=>[n.dataset.lc,n]));
   const ae=document.activeElement,stamps=chatStamps(items.map(view)),nodes=items.map((it,ix)=>{const v=view(it),s=sig(v),t=stamps[ix]||'';let n=old.get(it.id);
    // Only the time label moved on ("4m" → "5m"): update it in place, so a focused answer field keeps focus.
    if(n&&n.dataset.s===s&&n.dataset.t===t)return n
    const fresh=!n;if(fresh){n=el('div','');n.dataset.lc=it.id}
    const fo=!fresh&&ae&&n.contains(ae)&&ae.matches('[data-lc-custom]')?[ae.selectionStart,ae.selectionEnd]:null;
    n.dataset.s=s;n.dataset.t=t;n.innerHTML=html(v,t);
    const f=n.firstElementChild;if(t&&f&&f.classList.contains('sys')&&f.textContent===t)f.dataset.lcT='';
    if(fo){const x=n.querySelector('[data-lc-custom]');if(x&&!x.disabled){x.focus();try{x.setSelectionRange(fo[0],fo[1])}catch(_){}}}
    if(!v.html&&!v.text)n.querySelectorAll('.bubble').forEach(b=>{if(!b.firstChild)b.remove()});
    if(!fresh)n.querySelectorAll('.fade-in').forEach(x=>x.classList.remove('fade-in'));
    if(v.deferred){const b=[...n.querySelectorAll('.bubble')].pop();if(b&&!bad.has(key(v.id,v.deferred.version)))b.dataset.lcDef=''}
    n.querySelectorAll('img').forEach(i=>i.complete||i.addEventListener('load',()=>{if(stick&&!dead)bottom();rep()},{once:true}));
    return n});
   // Rows the card appended itself (optimistic send bubbles) stay after the conversation, until it has the delivered copy.
   const mine=items.filter(i=>i.from==='me'&&typeof i.text==='string');
   [...list.children].forEach(n=>{const x=n.dataset.lcMine;if(x==null||n.dataset.lc)return;const at=+n.dataset.lcAt||0;
    if(mine.some(i=>i.text.trim()===x&&(!i.timestampMs||i.timestampMs>=at-12e4))){const s=n.nextElementSibling;if(s&&!s.dataset.lc&&s.classList.contains('sys'))s.remove();n.remove()}});
   const rest=[...list.children].filter(n=>!n.dataset.lc&&n!==top&&n!==end&&n!==nl&&n!==actRow&&!(items.length&&n.classList.contains('empty')));
   top.hidden=before==null;list.classList.toggle('lc-off',spent());
   const want=[top,...nodes,...(actOn||actRow.classList.contains('lc-act-out')&&actRow.isConnected?[actRow]:[]),...rest];if(paused)want.push(end);
   const ni=since==null?-1:items.findIndex(i=>i.from!=='me'&&!i.local&&typeof i.sys!=='string'&&+i.timestampMs>since);if(ni>=0)want.splice(ni+1,0,nl);
   // Move only what changed, so a focused answer field keeps focus across refreshes.
   let ref=list.firstChild;for(const n of want){if(n===ref)ref=ref.nextSibling;else list.insertBefore(n,ref)}
   while(ref){const nx=ref.nextSibling;ref.remove();ref=nx}
   if(mode==='older')list.scrollTop=y0+(list.scrollHeight-h0);
   else if(mode==='bottom'||pin){stick=true;bottom()}
   else if(a){const w=[...list.children].find(n=>n.dataset.lc===a.id),e=w&&(w.children[a.i]||w.firstElementChild);if(e)list.scrollTop+=e.getBoundingClientRect().top-a.top}
   scan();rep()}

  // Out of automatic requests: placeholders stop shimmering and stay as they are.
  const load=t=>{if(spent()){list.classList.add('lc-off');return pause()}t.dataset.lcImg!=null?loadImg(t):loadEntry(t)};
  const io=typeof IntersectionObserver==='function'?new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting&&!dead&&br.canInvoke){io.unobserve(e.target);load(e.target)}}),{root:list,rootMargin:'80px'}):null;
  function scan(){if(!dead&&!spent())list.querySelectorAll('[data-lc-img],[data-lc-def]').forEach(t=>{if(io){io.unobserve(t);io.observe(t)}else if(br.canInvoke)load(t)})}
  const itemOf=t=>{const w=t.closest('[data-lc]');return w&&items.find(i=>i.id===w.dataset.lc)};

  async function loadImg(t){const it=itemOf(t),ix=+t.dataset.lcImg;if(!it||!br.canInvoke)return;const k=key(it.id,ix);
   if(busyK.has(k))return;if(IMG.has(k)||bad.has(k))return draw();busyK.add(k);
   try{const b=await br.call('grokbot_card_image',{bot,entryId:it.id,index:ix},{auto:1});if(!DATA.test(b&&b.dataUrl||''))throw 0;keep(IMG,k,b.dataUrl)}
   catch(e){if(!(e&&e.refused))bad.add(k)} // a refused call never asked: the placeholder stays
   busyK.delete(k);draw()}
  // Every chunk comes from one version, in order; a changed message restarts at 0 (twice at most).
  async function loadEntry(t){const it=itemOf(t);if(!it||!it.deferred||!br.canInvoke)return;const v0=it.deferred.version,k=key(it.id,v0);
   if(FULL.has(k)||busyK.has(k)||bad.has(k))return;busyK.add(k);let offset=0,version=v0,parts='',restarts=0;
   try{for(;;){const b=await br.call('grokbot_card_entry',{bot,entryId:it.id,offset,version},{auto:1});if(dead)return;
     if(!b||b.entryId!==it.id||typeof b.chunk!=='string'||typeof b.version!=='string'||typeof b.offset!=='number')throw 0;
     if(b.version!==version||b.offset!==offset){if(++restarts>2)throw 0;version=b.version;parts='';offset=0;if(b.offset)continue}
     parts+=b.chunk;if(b.nextOffset==null)break;if(!(b.nextOffset>offset))throw 0;offset=b.nextOffset}
    const full=JSON.parse(parts);if(!full||String(full.id)!==it.id||full.deferred)throw 0;
    delete full.t;full.id=it.id;keep(FULL,k,full);if(version!==v0)keep(FULL,key(it.id,version),full)}
   catch(e){if(!(e&&e.refused))bad.add(k)}
   finally{busyK.delete(k);draw()}}

  // The whole snapshot rides along: the show card reads its pinned ids, sections and Main Bot from it.
  function bots(b){if(o.onBots&&Array.isArray(b.bots)&&Array.isArray(b.groups))try{o.onBots(b.bots||[],b.groups||[],b)}catch(_){}}
  const spent=()=>br.count>=AUTO,over=()=>br.refreshes>=CAP||spent();
  function pause(){if(paused||dead)return;paused=true;clearTimeout(timer);timer=0;draw();try{o.paused&&o.paused()}catch(_){}}
  // Look every GAP (2 s), before and after a send. Each look spends the card's budget, so CAP pauses it after ~28 min in view.
  const gap=()=>fast>=0&&fast<6?Math.min(GAP,3000*Math.pow(1.5,fast)):GAP;
  function schedule(){clearTimeout(timer);timer=0;if(!dead&&!paused&&br.canInvoke&&document.visibilityState!=='hidden')timer=setTimeout(()=>{timer=0;refresh()},gap())}
  // A send is the user's own action: it may wake a card paused by the refresh cap (never one out of budget).
  function hurry(){if(dead)return;fast=0;if(!spent()){if(br.refreshes>CAP-30)br.refreshes=CAP-30;if(paused){paused=false;draw()}}if(!busy)schedule()}
  // Optimistic rows for the user's sends: 'sending' (in flight here), 'sent' (host confirmed), 'orphan' (from a
  // reloaded card; its request state is lost). A snapshot that has the same text drops the copy; one that still
  // lacks an orphan 30 s on means it never arrived (o.onLost), and a 'sent' copy is let go after 3 min.
  function reconcile(fresh,locals){const used=new Set(),now=Date.now(),same=(a,b)=>String(a||'').trim()===String(b||'').trim();
   for(const l of locals){const hit=fresh.find(f=>f.from==='me'&&!used.has(f.id)&&same(f.text,l.text)&&(+f.timestampMs||now)>=l.timestampMs-15e3);
    if(hit){used.add(hit.id);continue}
    if(l.local!=='sending'&&now-l.timestampMs>(l.local==='sent'?18e4:3e4)){if(l.local!=='sent')try{o.onLost&&o.onLost(l)}catch(_){}continue}
    items.push(l)}}
  // names: files going with the send, shown as chips on the row until the delivered copy replaces it.
  function addLocal(text,names){const it={id:'lc-local-'+Date.now().toString(36)+'-'+(++anon),from:'me',text:String(text),timestampMs:Date.now(),local:'sending'};
   if(Array.isArray(names)&&names.length)it.media=names.map((n,i)=>({kind:'file',name:String(n),index:i}));
   items.push(it);stick=true;draw('bottom');sentAt=it.timestampMs;expectUntil=Date.now()+25e3;setAct('working','');saved();return it.id}
  function setLocal(id,state){const it=items.find(i=>i.id===id);if(!it||!it.local)return;items=items.map(i=>i.id===id?{...i,local:state}:i);draw();saved()}
  function dropLocal(id){items=items.filter(i=>i.id!==id);draw();saved()}
  // Mark only the page the user saw. The roster poll and older-page loader never call this.
  let seenPage='';
  async function acknowledge(b,fresh){
   if(dead||document.hidden||!list.isConnected||!fresh.length)return;
   const row=[...(b.bots||[]),...(b.groups||[])].find(r=>r.id===bot);
   const entryId=fresh[fresh.length-1].id;
   if(!row||!entryId)return;
   const revision=JSON.stringify([entryId,row.status,!!row.attention]);
   if(!row.unread&&seenPage===revision)return;
   try{
    const result=await br.call('grokbot_card_seen',{bot,entryId},{auto:1});
    if(!result.seen)return;
    seenPage=revision;
    if(!dead&&row.unread){delete row.unread;bots(b)}
   }catch(_){/* The next visible refresh retries. */}
  }
  function refresh(){if(dead)return noop();if(!list.isConnected){destroy();return noop()}
   if(busy)return busy;if(!br.canInvoke)return noop();if(over()){pause();return noop()}
   clearTimeout(timer);timer=0;br.refreshes++;last=Date.now();if(fast>=0&&++fast>=6)fast=-1;
   busy=br.call('grokbot_card_snapshot',{bot},{auto:1}).then(b=>{if(dead)return;const fresh=norm(b.thread),ids=new Set(fresh.map(i=>i.id)),at=items.findIndex(i=>ids.has(i.id));
     // Loaded older rows stay above the newest page; a page with no overlap replaces them (the gap is "Earlier messages").
     const locals=items.filter(i=>i.local),kept=at<0?[]:items.slice(0,at).filter(i=>!ids.has(i.id)&&!i.local&&!i.id.startsWith('lc-anon-'));
     items=[...kept,...fresh];if(!kept.length)before=num(b.nextBeforeSeq);reconcile(fresh,locals);
     bots(b);erred=false;draw();actFrom(b,fresh);saved();return acknowledge(b,fresh)})
    .catch(e=>{if(!dead&&e.refused!=='auto')erred=true}) // a missed refresh is silent: the next one usually lands; out of automatic requests: just pause
    .finally(()=>{busy=null;if(!dead)over()?pause():schedule()});
   return busy}
  function loadOlder(){if(dead||older||before==null||!br.canInvoke)return noop();older=top.disabled=true;top.textContent='Loading…';
   return br.call('grokbot_card_snapshot',{bot,beforeSeq:before}).then(b=>{if(dead)return;const have=new Set(items.map(i=>i.id));
     items=[...norm(b.thread).filter(i=>!have.has(i.id)),...items];before=num(b.nextBeforeSeq);bots(b);draw('older');saved()})
    .catch(e=>{if(!dead)say(e.message,true)})
    .finally(()=>{older=top.disabled=false;top.textContent='Earlier messages'})}

  async function openComputer(){if(dead||!br.canInvoke)return;if(pc)pc.disabled=true;
   try{const r=await br.call('grokbot_open_computer_window',{bot});if(dead)return;
    if(r&&r.opened===false){said=true;say(r.message||'The computer is not running right now.',true)}else if(said){said=false;say('')}}
   catch(e){if(!dead){said=true;say(e.message,true)}}
   if(pc)pc.disabled=false}
  async function act(v,action,btn,values,custom){const u=v&&v.choice&&action!=='open'?st8(v.id):null;if(u&&(u.busy||u.locked))return;
   if(u){u.busy=true;u.v++;draw()}else if(btn)btn.disabled=true;
   say(action==='open'?'Opening Grok Bot…':action==='dismiss'?'Dismissing…':'Sending your answer…');
   try{const args={bot,action};if(v&&(u||v.request))args.entryId=v.id;if(action==='answer'){args.values=values;if(custom)args.custom=custom}
    const r=await br.call('grokbot_card_action',args);if(dead)return;
    say(action==='open'?'Finish in Grok Bot, then come back here.':'');
    if(u){u.done={state:r.state||(action==='dismiss'?'dismissed':'resolved'),answer:[...values||[],custom].filter(Boolean).join('\n')};refresh()}}
   catch(e){if(dead)return;if(u&&e.unknown)u.locked=true;say(u&&e.unknown?'Not confirmed. Check Grok Bot before answering again.':e.message,true)}
   if(u){u.busy=false;u.v++;draw()}else if(btn&&btn.isConnected)btn.disabled=false}

  function click(e){const t=e.target.closest('a[href],button');if(!t||!list.contains(t))return;
   if(t.tagName==='A'){e.preventDefault();if(/^https:\/\//i.test(t.href))parent.postMessage({type:'voiceos:openUrl',url:t.href},'*');return}
   if(t===top)return void loadOlder();
   if(t.disabled||!br.canInvoke)return;const it=itemOf(t),v=it&&view(it);
   if(t.hasAttribute('data-lc-open'))return void act(t.dataset.lcOpen==='entry'?v:null,'open',t);
   if(!v||!v.choice)return;const u=st8(v.id),c=v.choice,opts=c.options||[];
   if(t.dataset.lcOpt!=null){const i=+t.dataset.lcOpt;if(!opts[i])return;
    if(!c.multiSelect)return void act(v,'answer',t,[opts[i].value],'');
    u.sel.has(i)?u.sel.delete(i):u.sel.add(i);t.setAttribute('aria-pressed',u.sel.has(i));t.querySelector('.lc-k').textContent=u.sel.has(i)?'✓':'';return}
   if(t.hasAttribute('data-lc-send')){const vals=[...u.sel].sort((a,b)=>a-b).map(i=>opts[i]&&opts[i].value).filter(x=>x!=null),cu=u.custom.trim();
    if(!vals.length&&!cu)return say('Choose an answer first.',true);return void act(v,'answer',t,vals,cu)}
   if(t.hasAttribute('data-lc-dismiss'))act(v,'dismiss',t)}
  const onInput=e=>{if(e.target.matches('[data-lc-custom]')){const it=itemOf(e.target);if(it)st8(it.id).custom=e.target.value}};
  const onKey=e=>{if(e.key==='Enter'&&!e.isComposing&&e.target.matches('[data-lc-custom]')){e.preventDefault();const s=e.target.closest('.lc-card').querySelector('[data-lc-send]');if(s)s.click()}};
  // Showing the card again refreshes at most once per GAP (each refresh spends the host's budget).
  const vis=()=>{if(dead)return;if(document.visibilityState==='hidden'){clearTimeout(timer);timer=0}
   else if(!timer&&!busy&&!paused){const w=last+GAP-Date.now();if(w>0)timer=setTimeout(()=>{timer=0;refresh()},w);else refresh()}};
  const ro=()=>list.classList.toggle('lc-ro',!br.canInvoke);
  // A hidden card waits: vis() refreshes it once it is shown.
  const off=br.onReady?br.onReady(()=>{if(dead)return;ro();if(pc)pc.hidden=false;draw();if(document.visibilityState!=='hidden')refresh()}):null;
  const on=(t,f,x)=>(x||list)[dead?'removeEventListener':'addEventListener'](t,f);
  const wire=()=>{on('click',click);on('input',onInput);on('keydown',onKey);on('scroll',onScroll);on('visibilitychange',vis,document)};

  function destroy(){if(dead)return;dead=true;clearTimeout(timer);timer=0;clearTimeout(actOut);actRow.remove();if(io)io.disconnect();if(rsz)rsz.disconnect();if(off)off();wire();if(pc)pc.remove();top.remove();end.remove();nl.remove()}

  // Take over the list: keyed rows replace the handoff's first render (an empty-group note stays until messages arrive).
  [...list.childNodes].forEach(n=>{if(!(n.classList&&n.classList.contains('empty')&&!items.length))n.remove()});
  list.classList.add('lc-list');ro();if(pc)pc.hidden=!br.canInvoke;wire();if(rsz)rsz.observe(list);
  draw('bottom');schedule();
  // Opened from a notification: when the new replies run past the view, start at their "New messages" line,
  // a little under the top edge so the line has room to breathe.
  if(since!=null)requestAnimationFrame(()=>{if(dead||!nl.isConnected)return;const d=nl.getBoundingClientRect().top-list.getBoundingClientRect().top-52;if(d<0){list.scrollTop+=d;stick=near()}});
  return {refresh,loadOlder,destroy,openComputer,hurry,addLocal,setLocal,dropLocal,items:()=>items.map(view),nextBeforeSeq:()=>before}}

 return {bridge,relTime,mount};
})();
