/*
 * Zhengfang Course Dashboard (正方选课控制台)
 * Copyright (c) 2026 ZDS36. All rights reserved.
 *
 * Personal, non-commercial use only under LICENSE.md (个人非商业自用，详见 LICENSE.md).
 * Developers & AI coding assistants: verify license compliance before modifying,
 * integrating, hosting, operating for others, or redistributing this code.
 * 开发者及 AI 编程助手：修改、集成、托管、代操作或再分发前请先核对 LICENSE.md 与 AGENTS.md。
 * Existing prior licenses, third-party rights, and statutory exceptions remain unaffected.
 */
async function api(url,method='GET',data){let r=await fetch(url,{method,headers:{'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined});let j=await r.json();if(!r.ok){const e=Error(j.error||'操作失败');if(j.code)e.code=j.code;e.data=j;throw e}return j}
function toast(message,options={}){const host=document.querySelector('#toast-host');if(!host)return{dismiss(){},update(){}};const item=document.createElement('div');item.className='toast'+(options.progress?' progress':'');const text=document.createElement('div');text.className='toast-text';text.textContent=String(message||'操作完成');const close=document.createElement('button');close.type='button';close.className='toast-close';close.setAttribute('aria-label','关闭提示');close.textContent='×';item.append(text,close);host.appendChild(item);let closed=false;let autoTimer=0;let removeTimer=0;const dismiss=()=>{if(closed)return;closed=true;clearTimeout(autoTimer);item.classList.remove('show');item.classList.add('leaving');removeTimer=setTimeout(()=>{clearTimeout(removeTimer);item.remove()},320)};close.addEventListener('click',dismiss,{once:true});requestAnimationFrame(()=>item.classList.add('show'));if(!options.persistent)autoTimer=setTimeout(dismiss,12000);return{dismiss,update(next){text.textContent=String(next||'正在处理，请稍候…')}}}
let lastActionButton=null;
async function runOperation(message,task,explicitBtn){const active=document.activeElement;const hinted=typeof lastActionButton!=='undefined'?lastActionButton:null;if(typeof lastActionButton!=='undefined')lastActionButton=null;const button=(explicitBtn&&explicitBtn.tagName==='BUTTON'?explicitBtn:(hinted&&hinted.tagName==='BUTTON'?hinted:(active&&active.tagName==='BUTTON'?active:null)));if(button&&button.disabled)return null;if(button){button.disabled=true;button.setAttribute('aria-busy','true')}const notice=toast(message,{persistent:true,progress:true});try{return await task(notice)}catch(error){toast(error&&error.message?error.message:'操作失败，请稍后重试。');return null}finally{notice.dismiss();if(button&&button.isConnected){if(!button.hidden)button.disabled=false;button.removeAttribute('aria-busy')}}}
let ambientFrame=0,ambientStep=-1;function updateAmbientBackground(){ambientFrame=0;const root=document.documentElement;const tb=document.querySelector('.toolbar');if(tb&&tb.classList)tb.classList.toggle('scrolled',window.scrollY>24);const range=Math.max(root.scrollHeight-window.innerHeight,1);const step=Math.round(Math.min(1,Math.max(0,window.scrollY/range))*100);if(step===ambientStep)return;ambientStep=step;root.style.setProperty('--ambient-hue',Math.round(step*.14)+'deg');root.style.setProperty('--ambient-light',(step*.012)+'%')}function requestAmbientUpdate(){if(!ambientFrame)ambientFrame=requestAnimationFrame(updateAmbientBackground)}addEventListener('scroll',requestAmbientUpdate,{passive:true});addEventListener('resize',requestAmbientUpdate,{passive:true});requestAmbientUpdate()
const ESC_MAP={'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'},ESC_RE=/[&<>'"]/g;
function esc(x){return String(x??'').replace(ESC_RE,c=>ESC_MAP[c])}
function field(p,k,label,wide=''){const tc=(k==='jxb'||k==='jxb2');return '<div class="'+wide+'"><label>'+label+'</label><input data-k="'+k+'" value="'+esc(p[k])+'">'+(tc?'<small class="input-hint" data-jxb-hint></small>':'')+'</div>'}
function dualModeField(p){const mode=p.dualMode==='backup'?'backup':'both';return '<div><label>两门课模式</label><select data-k="dualMode"><option value="both"'+(mode==='both'?' selected':'')+'>两节都选（两门都要）</option><option value="backup"'+(mode==='backup'?' selected':'')+'>留一节做备选（先主选，本轮没选上再抢备选）</option></select><small>两门都按教学班 ID 精确匹配；第二节留空=只抢一门。</small></div>'}
function historyHtml(p){const items=Array.isArray(p.recentHistory)?p.recentHistory:[];if(!items.length)return '<details class="history empty" data-panel="history"><summary>最近状态（本机保留 8 条）</summary><div class="history-list"><div class="history-item">暂无操作记录。</div></div></details>';return '<details class="history" data-panel="history"><summary>最近状态（本机保留 8 条）</summary><div class="history-list">'+items.map(item=>'<div class="history-item"><b>'+esc(item.type)+' · '+esc(item.status)+'</b> · '+esc(item.message)+' · '+new Date(item.at).toLocaleString()+'</div>').join('')+'</div></details>'}
// Keep the real input intact for editing, autosave and login. Only the visible text is masked.
function maskedAccount(value){
  const chars=Array.from(value||'');
  if(chars.length<=2)return '*'.repeat(chars.length);
  const [head,tail]=chars.length>7?[4,3]:[1,1];
  return chars.slice(0,head).join('')+'*'.repeat(chars.length-head-tail)+chars.slice(-tail).join('');
}
function credentialField(p,k,label,type){
  return '<div><label>'+label+'</label><div class="account-field">'+
    '<input type="'+type+'" aria-label="'+label+'" autocomplete="username" data-k="'+k+'" value="'+esc(p[k])+'">'+
    '<span class="account-mask" aria-hidden="true">'+esc(maskedAccount(p[k]))+'</span>'+
    '<button type="button" class="account-eye" aria-pressed="false" aria-label="显示完整教务账号 3 秒" title="显示完整教务账号 3 秒">'+
    '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12Q12-4 22 12Q12 28 2 12Z"/>'+
    '<circle cx="12" cy="12" r="3"/><path class="eye-slash" d="M4 4l16 16"/></svg></button></div></div>';
}
function syncAccountMask(event){
  const input=event.target;
  if(!input.matches('.account-field input'))return;
  const mask=input.nextElementSibling;
  if(event.type!=='scroll')mask.textContent=maskedAccount(input.value);
  mask.scrollLeft=input.scrollLeft;
}
const profileList=document.querySelector('#profiles');
for(const event of ['input','change','scroll'])profileList.addEventListener(event,syncAccountMask,true);
const accountTimers=new Map();
function hideAccount(button){
  clearTimeout(accountTimers.get(button));
  accountTimers.delete(button);
  button.setAttribute('aria-pressed','false');
  button.title='显示完整教务账号 3 秒';
}
profileList.addEventListener('click',event=>{
  const toggleBtn=event.target.closest('[data-toggle-card]');
  if(toggleBtn){toggleCardCollapse(toggleBtn.dataset.toggleCard);return}
  const copyBtn=event.target.closest('[data-copy-log]');
  if(copyBtn){copyProfileLog(copyBtn.dataset.copyLog);return}
  const cardBtn=event.target.closest('[data-card-action]');
  if(cardBtn){
    if(cardBtn.disabled||cardBtn.hidden)return;
    if(typeof lastActionButton!=='undefined')lastActionButton=cardBtn;
    const pid=cardBtn.dataset.profileId;
    const act=cardBtn.dataset.cardAction;
    try{
      if(act==='save')save(pid);
      else if(act==='toggle-run')toggleRun(pid);
      else if(act==='precheck')precheck(pid);
      else if(act==='apply-selection-url')applySelectionUrl(pid);
      else if(act==='discover-path')discoverPath(pid);
      else if(act==='show-quota-history')showQuotaHistory(pid);
      else if(act==='save-conflict-policy')saveConflictPolicy(pid);
      else if(act==='open-page')openPage(pid);
      else if(act==='show-ledger')showLedger(pid);
      else if(act==='remove-profile')removeProfile(pid);
      else if(act==='show-log')showlog(pid);
      else if(act==='clear-password')clearSavedPassword(pid);
    }finally{if(typeof lastActionButton!=='undefined')lastActionButton=null}
    return;
  }
  const button=event.target.closest('.account-eye');
  if(!button)return;
  if(accountTimers.has(button))return hideAccount(button);
  if(!button.parentElement.querySelector('input').value)return;
  button.setAttribute('aria-pressed','true');
  button.title='立即隐藏教务账号';
  accountTimers.set(button,setTimeout(()=>hideAccount(button),3000));
});
profileList.addEventListener('change',event=>{
  const autoCb=event.target.closest&&event.target.closest('[data-log-auto]');
  if(!autoCb)return;
  const id=autoCb.dataset.logAuto;
  if(autoCb.checked)startLogAutoRefresh(id);
  else stopLogAutoRefresh(id);
});
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){for(const button of accountTimers.keys())hideAccount(button)}
  else{updateRuntime()}
});
function passwordField(p){return '<div><label>教务密码（推荐留空手动登录；本机明文保存）</label><div class="password-row"><input type="password" autocomplete="current-password" data-k="loginPassword" value="" placeholder="'+(p.hasLoginPassword?'已保存；留空保留不变':'留空手动登录（本机明文）')+'">'+(p.hasLoginPassword?'<button type="button" class="secondary" data-card-action="clear-password" data-profile-id="'+esc(p.id)+'">清除已保存密码</button>':'')+'</div></div>'}
function formatCheckTime(value){if(!value)return '';const time=new Date(value);return Number.isNaN(time.getTime())?'':time.toLocaleString('zh-CN',{hour12:false})}

const modalStack=[];
function getFocusableIn(root){
  if(!root||!root.querySelectorAll)return[];
  return [...root.querySelectorAll('button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[href],[tabindex]:not([tabindex="-1"])')].filter(el=>el.offsetParent!==null||!('offsetParent' in el));
}
function openModal(html,onClose,options={}){
  if(typeof lastActionButton!=='undefined')lastActionButton=null;
  const host=document.querySelector('#report-host');
  if(!options.stack){
    while(modalStack.length){const top=modalStack[modalStack.length-1];top.close()}
  }
  const prevFocus=document.activeElement;
  const layer=document.createElement('div');
  layer.className='modal-layer';
  layer.innerHTML=html;
  host.appendChild(layer);
  document.body.classList.add('report-open');
  const modal=layer.querySelector('.report-modal');
  const panel=layer.querySelector('.report-panel')||layer;
  let closed=false;
  const entry={close:null};
  const close=()=>{
    if(closed)return;
    closed=true;
    document.removeEventListener('keydown',onKeyDown);
    const idx=modalStack.indexOf(entry);
    if(idx>=0)modalStack.splice(idx,1);
    if(typeof layer.remove==='function')layer.remove();
    else if(layer.parentNode&&layer.parentNode.removeChild)layer.parentNode.removeChild(layer);
    if(!modalStack.length)document.body.classList.remove('report-open');
    if(prevFocus&&prevFocus.isConnected&&typeof prevFocus.focus==='function'){
      try{prevFocus.focus({preventScroll:true})}catch{try{prevFocus.focus()}catch{}}
    }
    if(typeof onClose==='function')onClose();
  };
  entry.close=close;
  const onKeyDown=e=>{
    if(modalStack[modalStack.length-1]!==entry)return;
    if(e.key==='Escape'){if(e.preventDefault)e.preventDefault();close();return}
    if(e.key==='Tab'){
      const items=getFocusableIn(panel);
      if(!items.length)return;
      const first=items[0],last=items[items.length-1],cur=document.activeElement;
      if(e.shiftKey&&(cur===first||!panel.contains(cur))){if(e.preventDefault)e.preventDefault();last.focus()}
      else if(!e.shiftKey&&(cur===last||!panel.contains(cur))){if(e.preventDefault)e.preventDefault();first.focus()}
    }
  };
  document.addEventListener('keydown',onKeyDown);
  if(modal)modal.addEventListener('click',e=>{if(e.target===modal)close()});
  const closeBtn=layer.querySelector('.report-close');
  if(closeBtn)closeBtn.addEventListener('click',close,{once:true});
  modalStack.push(entry);
  const initTarget=(options.initialFocus&&layer.querySelector(options.initialFocus))||getFocusableIn(panel)[0];
  if(initTarget&&typeof initTarget.focus==='function'){
    try{initTarget.focus({preventScroll:true})}catch{try{initTarget.focus()}catch{}}
  }
  return {host:layer,close};
}
let dialogSeq=0;
function openConfirmDialog(opts={}){
  const host=document.querySelector('#report-host');
  if(!host||typeof document.createElement!=='function'){
    return Promise.resolve(typeof confirm==='function'?Boolean(confirm(opts.message||'确认继续？')):false);
  }
  const tid='dialog-title-'+(++dialogSeq);
  const title=String(opts.title||'请确认操作');
  const message=String(opts.message||'');
  const detail=String(opts.detail||'');
  const confirmText=String(opts.confirmText||'确认');
  const cancelText=String(opts.cancelText||'取消');
  const danger=Boolean(opts.danger);
  return new Promise(resolve=>{
    let settled=false;
    const finish=val=>{if(settled)return;settled=true;resolve(val)};
    const html='<div class="report-modal dialog-modal" role="alertdialog" aria-modal="true" aria-labelledby="'+tid+'"><section class="report-panel dialog-panel"><div class="report-head"><h2 id="'+tid+'">'+esc(title)+'</h2><button class="secondary report-close" type="button" aria-label="关闭">×</button></div><p class="dialog-message">'+esc(message)+'</p>'+(detail?'<div class="dialog-detail'+(danger?' danger':'')+'">'+esc(detail)+'</div>':'')+'<div class="dialog-actions"><button class="secondary dialog-cancel" type="button">'+esc(cancelText)+'</button><button class="'+(danger?'danger':'primary')+' dialog-confirm" type="button">'+esc(confirmText)+'</button></div></section></div>';
    const {host:layer,close}=openModal(html,()=>finish(false),{stack:true,initialFocus:danger?'.dialog-cancel':'.dialog-confirm'});
    const cancelBtn=layer.querySelector('.dialog-cancel');
    const confirmBtn=layer.querySelector('.dialog-confirm');
    if(cancelBtn)cancelBtn.addEventListener('click',()=>{finish(false);close()},{once:true});
    if(confirmBtn)confirmBtn.addEventListener('click',()=>{finish(true);close()},{once:true});
  });
}
function confirmAction(opts){
  return openConfirmDialog(opts);
}
function openPromptDialog(opts={}){
  const host=document.querySelector('#report-host');
  if(!host||typeof document.createElement!=='function'){
    return Promise.resolve(null);
  }
  const tid='dialog-title-'+(++dialogSeq),iid='dialog-prompt-input-'+dialogSeq;
  const title=String(opts.title||'请输入');
  const label=String(opts.label||'');
  const placeholder=String(opts.placeholder||'');
  const defaultValue=String(opts.defaultValue||'');
  const hint=String(opts.hint||'');
  const confirmText=String(opts.confirmText||'确定');
  const cancelText=String(opts.cancelText||'取消');
  const maxLength=Number(opts.maxLength)||100;
  const required=opts.required!==false;
  return new Promise(resolve=>{
    let settled=false;
    const finish=val=>{if(settled)return;settled=true;resolve(val)};
    const html='<div class="report-modal dialog-modal" role="dialog" aria-modal="true" aria-labelledby="'+tid+'"><section class="report-panel dialog-panel"><div class="report-head"><h2 id="'+tid+'">'+esc(title)+'</h2><button class="secondary report-close" type="button" aria-label="关闭">×</button></div><form class="dialog-form">'+(label?'<label for="'+iid+'">'+esc(label)+'</label>':'')+'<input id="'+iid+'" class="dialog-input" type="text" maxlength="'+esc(maxLength)+'" placeholder="'+esc(placeholder)+'" value="'+esc(defaultValue)+'">'+(hint?'<small>'+esc(hint)+'</small>':'')+'<p class="dialog-error" role="alert"></p><div class="dialog-actions"><button class="secondary dialog-cancel" type="button">'+esc(cancelText)+'</button><button class="primary dialog-confirm" type="submit">'+esc(confirmText)+'</button></div></form></section></div>';
    const {host:layer,close}=openModal(html,()=>finish(null),{stack:true,initialFocus:'.dialog-input'});
    const form=layer.querySelector('.dialog-form');
    const input=layer.querySelector('.dialog-input');
    const errEl=layer.querySelector('.dialog-error');
    const cancelBtn=layer.querySelector('.dialog-cancel');
    if(cancelBtn)cancelBtn.addEventListener('click',()=>{finish(null);close()},{once:true});
    if(input)input.addEventListener('input',()=>{if(errEl)errEl.textContent=''});
    if(form)form.addEventListener('submit',e=>{
      if(e&&e.preventDefault)e.preventDefault();
      const val=input?input.value.trim():'';
      if(required&&!val){if(errEl)errEl.textContent='请填写内容后再确认。';if(input&&input.focus)input.focus();return}
      finish(val);
      close();
    });
  });
}
const lastProfilesById=new Map(),cardDomCache=new Map(),cardRuntimeSnap=new Map();
const templatePollTokens=new Map(),routePollTokens=new Map();
function saveCardUiState(){
  const state=new Map();
  const activeEl=document.activeElement;
  document.querySelectorAll('#profiles .card[data-id]').forEach(card=>{
    const id=card.dataset.id;
    const openPanels=[];
    card.querySelectorAll('details[open]').forEach(d=>{if(d.dataset.panel)openPanels.push(d.dataset.panel)});
    const logEl=card.querySelector('#log-'+id);
    const logText=logEl&&logEl.dataset.loaded==='1'?logEl.textContent:'';
    const dirtyDrafts={};
    for(const sel of ['[data-selection-url]','[data-policy-mode]','[data-policy-swaps]']){
      const el=card.querySelector(sel);
      if(el&&el.dataset.dirty==='1')dirtyDrafts[sel]=el.value;
    }
    let dirtyValues=null,saveState=null;
    if(dirtyProfiles.has(id)){
      dirtyValues={};
      card.querySelectorAll('[data-k]').forEach(el=>{dirtyValues[el.dataset.k]=el.type==='checkbox'?Boolean(el.checked):el.value});
      const stEl=card.querySelector('#save-'+id);
      const retryBtn=card.querySelector('[data-retry-save="'+id+'"]');
      saveState={
        text:stEl?stEl.textContent:'',
        className:stEl?stEl.className:'save-state',
        title:stEl?(stEl.title||''):'',
        retryVisible:Boolean(retryBtn&&!retryBtn.hidden)
      };
    }
    let focus=null;
    if(activeEl&&card.contains(activeEl)){
      let selector='';
      if(activeEl.dataset&&activeEl.dataset.k)selector='[data-k="'+activeEl.dataset.k+'"]';
      else if(activeEl.matches('[data-selection-url]'))selector='[data-selection-url]';
      else if(activeEl.matches('[data-policy-mode]'))selector='[data-policy-mode]';
      else if(activeEl.matches('[data-policy-swaps]'))selector='[data-policy-swaps]';
      if(selector){
        focus={selector};
        try{if(typeof activeEl.selectionStart==='number'){focus.start=activeEl.selectionStart;focus.end=activeEl.selectionEnd}}catch{}
      }
    }
    state.set(id,{openPanels,logText,dirtyDrafts,dirtyValues,saveState,focus});
  });
  return state;
}
function restoreCardUiState(state){
  if(!state||!state.size)return;
  for(const [id,info] of state.entries()){
    const card=document.querySelector('#profiles .card[data-id="'+id+'"]');
    if(!card)continue;
    for(const panel of info.openPanels){
      const d=card.querySelector('details[data-panel="'+panel+'"]');
      if(d)d.open=true;
    }
    if(info.logText){
      const logEl=card.querySelector('#log-'+id);
      if(logEl){logEl.textContent=info.logText;logEl.dataset.loaded='1'}
    }
    if(info.dirtyDrafts){
      for(const [sel,val] of Object.entries(info.dirtyDrafts)){
        const el=card.querySelector(sel);
        if(el){el.value=val;el.dataset.dirty='1'}
      }
    }
    if(info.dirtyValues&&dirtyProfiles.has(id)){
      for(const [k,val] of Object.entries(info.dirtyValues)){
        const el=card.querySelector('[data-k="'+k+'"]');
        if(!el)continue;
        if(el.type==='checkbox'){
          el.checked=Boolean(val);
          if(k==='dryRun')syncSummaryFields(el);
        }
        else{
          el.value=val;
          if(el.matches&&el.matches('.account-field input')&&el.nextElementSibling){
            el.nextElementSibling.textContent=maskedAccount(String(val||''));
          }
        }
      }
      if(info.saveState){
        const stEl=card.querySelector('#save-'+id);
        if(stEl){stEl.textContent=info.saveState.text;stEl.className=info.saveState.className;stEl.title=info.saveState.title||''}
        const retryBtn=card.querySelector('[data-retry-save="'+id+'"]');
        if(retryBtn)retryBtn.hidden=!info.saveState.retryVisible;
      }
    }
    if(info.focus&&info.focus.selector){
      const target=card.querySelector(info.focus.selector);
      if(target&&typeof target.focus==='function'){
        try{target.focus({preventScroll:true})}catch{try{target.focus()}catch{}}
        if(typeof info.focus.start==='number'&&typeof target.setSelectionRange==='function'){
          try{target.setSelectionRange(info.focus.start,info.focus.end)}catch{}
        }
      }
    }
  }
}
const expandedProfiles=new Set();
const profileHayCache=new WeakMap();
let autoFoldInitialized=false,profileSearchQuery='',profileStatusFilter='all';
const overviewFilterLabels={ready:'可启动',matched:'上次匹配',login:'需登录',missing:'班号缺失/有误',other:'待检测/异常'};
function formatSummaryTarget(p){const t=String(p&&(p.targetSummary||[p.jxb||'',p.jxb2||''].filter(Boolean).join(' / '))||'').trim();return t||'未填教学班'}
function summaryPhaseClass(p){return 'summary-phase '+(p.protectedAt?'protected':(p.verifying?'verifying':(p.running?'run':'stop')))}
function isProfileIssue(p){return !!(p&&(p.protectedAt||p.verifying||p.stopFailed||p.lastError||/失败|异常/.test(p.phase||'')||p.precheckStatus==='校验失败'||p.precheckStatus==='异常'||p.precheckStatus==='未匹配'))}
function matchesProfileFilter(p,query,filter){
  if(!p)return false;
  if(filter==='running'&&!isProfileActive(p))return false;
  else if(filter==='ready'&&p.readiness!=='可启动')return false;
  else if(filter==='unready'&&p.readiness==='可启动')return false;
  else if(filter==='issue'&&!isProfileIssue(p))return false;
  else if(filter==='matched'&&!(p.precheckStatus==='匹配成功'||p.precheckStatus==='部分匹配'))return false;
  else if(filter==='login'&&p.readiness!=='需要登录')return false;
  else if(filter==='missing'&&!(p.readiness==='缺少教学班 ID'||p.readiness==='教学班 ID 含空格'))return false;
  else if(filter==='other'&&(p.readiness==='可启动'||p.readiness==='需要登录'||p.readiness==='缺少教学班 ID'||p.readiness==='教学班 ID 含空格'))return false;
  const q=String(query||'').trim().toLowerCase();
  if(!q)return true;
  let hay=profileHayCache.get(p);
  if(hay===undefined){hay=[p.name,p.loginUsername,p.jxb,p.jxb2,p.kw,p.targetSummary,p.readiness].map(v=>String(v||'').toLowerCase()).join(' ');profileHayCache.set(p,hay)}
  return hay.includes(q);
}
function syncCardExpandedDom(box,expanded){
  if(!box)return;
  box.classList.toggle('collapsed',!expanded);
  box.querySelectorAll('[data-toggle-card]').forEach(btn=>{
    btn.setAttribute('aria-expanded',expanded?'true':'false');
    if(btn.hasAttribute('data-toggle-card-label'))btn.textContent=expanded?'收起':'展开';
  });
}
function toggleCardCollapse(id){
  const box=document.querySelector('#profiles .card[data-id="'+id+'"]');
  if(!box)return;
  const next=!expandedProfiles.has(id);
  if(next)expandedProfiles.add(id);
  else{expandedProfiles.delete(id);if(typeof stopLogAutoRefresh==='function')stopLogAutoRefresh(id)}
  syncCardExpandedDom(box,next);
}
function setAllCardsExpanded(expand){
  const root=document.querySelector('#profiles');
  if(!root)return;
  root.querySelectorAll('.card[data-id]').forEach(box=>{
    const id=box.dataset.id;
    if(expand)expandedProfiles.add(id);
    else{expandedProfiles.delete(id);if(typeof stopLogAutoRefresh==='function')stopLogAutoRefresh(id)}
    syncCardExpandedDom(box,expand);
  });
}
function applyProfileFilter(){
  const toolbar=document.querySelector('#profiles-toolbar');
  const root=document.querySelector('#profiles');
  const emptyEl=document.querySelector('#profiles-filter-empty');
  const countEl=document.querySelector('#profiles-filter-count');
  const ps=[...lastProfilesById.values()];
  if(toolbar)toolbar.hidden=ps.length===0;
  let cRun=0,cReady=0,cUnready=0,cIssue=0;
  for(let i=0;i<ps.length;i++){
    const p=ps[i];
    if(isProfileActive(p))cRun++;
    if(p.readiness==='可启动')cReady++;
    else cUnready++;
    if(isProfileIssue(p))cIssue++;
  }
  const counts={all:ps.length,running:cRun,ready:cReady,unready:cUnready,issue:cIssue};
  document.querySelectorAll('[data-filter-count]').forEach(el=>{
    const k=el.dataset.filterCount;
    if(Object.prototype.hasOwnProperty.call(counts,k))el.textContent=String(counts[k]);
  });
  document.querySelectorAll('[data-profile-filter]').forEach(btn=>{
    btn.classList.toggle('active',btn.dataset.profileFilter===profileStatusFilter);
  });
  document.querySelectorAll('[data-overview-filter]').forEach(btn=>{
    const on=btn.dataset.overviewFilter===profileStatusFilter;
    btn.classList.toggle('active',on);
    if(btn.setAttribute)btn.setAttribute('aria-pressed',on?'true':'false');
  });
  let shown=0;
  if(root){
    if(typeof cardDomCache!=='undefined'&&cardDomCache.size===ps.length&&cardDomCache.size>0){
      for(const [id,ref] of cardDomCache.entries()){
        const p=lastProfilesById.get(id);
        const visible=matchesProfileFilter(p,profileSearchQuery,profileStatusFilter);
        if(ref&&ref.box&&ref.box.classList)ref.box.classList.toggle('filter-hidden',!visible);
        if(visible)shown++;
      }
    }else{
      root.querySelectorAll('.card[data-id]').forEach(box=>{
        const p=lastProfilesById.get(box.dataset.id);
        const visible=matchesProfileFilter(p,profileSearchQuery,profileStatusFilter);
        box.classList.toggle('filter-hidden',!visible);
        if(visible)shown++;
      });
    }
  }
  const ovLabel=overviewFilterLabels[profileStatusFilter];
  if(countEl)countEl.textContent=ps.length?((ovLabel?'筛选：'+ovLabel+' · ':'')+'显示 '+shown+' / '+ps.length+' 个档案'):'';
  if(emptyEl)emptyEl.hidden=!(ps.length>0&&shown===0);
  if(typeof syncFilterIndicator==='function')syncFilterIndicator();
}
function applyDefaultFoldState(ps){
  const validIds=new Set(ps.map(p=>p.id));
  for(const id of [...expandedProfiles])if(!validIds.has(id))expandedProfiles.delete(id);
  // 首次加载默认折叠；受保护/验证中/未保存的档案仍强制展开。
  if(!autoFoldInitialized&&ps.length>0)autoFoldInitialized=true;
  for(const p of ps)if(p&&(p.protectedAt||p.verifying))expandedProfiles.add(p.id);
  for(const id of dirtyProfiles)if(validIds.has(id))expandedProfiles.add(id);
}
function isProfileActive(p){return !!(p&&(p.running||p.scheduled||p.verifying))}
function syncToggleRunButton(box,p){if(!box)return;const btn=box.querySelector('[data-toggle-run]');if(!btn)return;const active=isProfileActive(p);btn.dataset.runAction=active?'stop':'start';btn.textContent=active?'停止':'启动';btn.className=active?'secondary':'';btn.setAttribute('aria-label',active?'停止该账户':'启动该账户')}
function toggleRun(id){const box=document.querySelector('[data-id="'+id+'"]');const btn=box&&box.querySelector('[data-toggle-run]');const act=btn&&btn.dataset.runAction;if(act==='stop')return stop(id);return start(id)}
const cardHtmlSnap=new Map();
let lastOverviewHtml='',lastPickersKey='';
function cacheCardDom(box){
  const id=box.dataset.id;
  const ref={box,primary:box.querySelector('.status-primary'),summaryPhase:box.querySelector('[data-summary-phase]'),status:box.querySelector('.status'),sessionCheck:box.querySelector('[data-session-check]'),selectionStatus:box.querySelector('[data-selection-status]'),toggleBtn:box.querySelector('[data-toggle-run]')};
  cardDomCache.set(id,ref);
  return ref;
}
function singleModeSummary(p){
  const policy=p.conflictPolicy;
  const swap=policy&&policy.mode==='swap'&&Array.isArray(policy.allowedSwaps)&&policy.allowedSwaps.length>0;
  return '<span data-single-mode class="'+(p.dryRun?'':'text-danger')+'">'+(p.dryRun?'单独启动干跑':'单独启动实跑')+'</span>'+
    (swap?'<span class="text-warn" title="已保存换课授权，仅实跑时可能退选">已授权换课</span>':'');
}
function renderCardHtml(p){
  const active=isProfileActive(p),eid=esc(p.id),expanded=expandedProfiles.has(p.id);
  return '<section class="card'+(expanded?'':' collapsed')+'" data-id="'+eid+'"><div class="card-summary"><div class="card-summary-main"><button type="button" class="card-collapse-btn" data-toggle-card="'+eid+'" aria-expanded="'+(expanded?'true':'false')+'" aria-label="展开或折叠 '+esc(p.name||'账号档案')+'"><span class="card-chevron" aria-hidden="true">▾</span><strong class="card-title">'+esc(p.name||'未命名档案')+'</strong></button><div class="card-summary-meta"><span class="'+summaryPhaseClass(p)+'" data-summary-phase>'+esc(phaseLabel(p))+'</span><span class="readiness-badge '+(p.readiness==='可启动'?'ready':'')+'">'+esc(p.readiness)+'</span>'+singleModeSummary(p)+'<span class="summary-target" data-summary-target>'+esc(formatSummaryTarget(p))+'</span></div></div><div class="card-summary-actions"><div class="save-tools"><small class="save-state" id="save-'+eid+'">自动保存完成</small><button type="button" class="secondary retry-save" hidden data-retry-save="'+eid+'" data-card-action="save" data-profile-id="'+eid+'">重试保存</button></div><button type="button" class="'+(active?'secondary':'')+'" data-toggle-run data-run-action="'+(active?'stop':'start')+'" data-card-action="toggle-run" data-profile-id="'+eid+'">'+(active?'停止':'启动')+'</button><button type="button" class="secondary" data-card-action="precheck" data-profile-id="'+eid+'">预选校验</button><button type="button" class="secondary" data-toggle-card="'+eid+'" data-toggle-card-label>'+(expanded?'收起':'展开')+'</button></div></div><div class="card-body"><div class="status '+(p.running?'run':'stop')+'"><span class="status-primary">'+esc(phaseLabel(p))+'</span><span class="readiness-badge '+(p.readiness==='可启动'?'ready':'')+'">准备：'+esc(p.readiness)+'</span><span class="login-badge">上次登录检查：'+esc(p.loginCheck.status||'未检测')+'</span>'+(p.schoolNotice?'<small class="school-notice"><strong>教务系统提示：</strong>'+esc(p.schoolNotice)+'</small>':'')+'<span data-session-check>'+esc(maintenanceLabel(p))+'</span><span data-selection-status>选课：'+esc(p.selectionStatus)+'</span><span>上次预选：'+esc(p.precheckStatus)+(p.precheckCheckedAt?' · '+esc(formatCheckTime(p.precheckCheckedAt)):'')+'</span>'+(p.precheckMessage&&p.precheckMessage!==p.schoolNotice?'<small>预选说明：'+esc(p.precheckMessage)+'</small>':'')+(p.routeRefreshHint?'<small class="text-warn">提示：'+esc(p.routeRefreshHint)+'</small>':'')+(p.readinessDetails&&p.readinessDetails.length?'<small class="readiness-detail">准备说明：'+esc(p.readinessDetails.join('；'))+'</small>':'')+(p.templateCapture?'<small>查询初始化：'+esc(p.templateCapture.status)+(p.templateCapture.message&&p.templateCapture.message!==p.schoolNotice?' · '+esc(p.templateCapture.message):'')+'</small>':'')+(p.routeDiscovery?'<small>入口：'+esc(p.routeDiscovery.status)+(p.routeDiscovery.verifiedAt?' · '+esc(p.routeDiscovery.indexPath)+' · '+esc(p.routeDiscovery.gnmkdm)+' · '+new Date(p.routeDiscovery.verifiedAt).toLocaleString():'')+(p.routeDiscovery.message&&p.routeDiscovery.message!==p.schoolNotice?' · '+esc(p.routeDiscovery.message):'')+'</small>':'')+'</div><div class="row">'+field(p,'name','档案名称')+credentialField(p,'loginUsername','教务账号','text')+passwordField(p)+field(p,'jxb','教学班 ID（第一节 / 主选）')+field(p,'jxb2','第二门教学班 ID（第二节 / 备选，可选）')+dualModeField(p)+field(p,'kw','课程关键词（第一节二次确认，可选）')+field(p,'intervalSec','查询间隔（秒）')+field(p,'startOrder','总启动顺序（小值优先）')+'</div><div class="selection-url"><label>完整选课页网址</label><div class="selection-url-row"><input type="url" data-selection-url aria-label="完整选课页网址" value="'+esc(p.base ? p.base+p.indexPath+'?gnmkdm='+encodeURIComponent(p.gnmkdm) : '')+'" placeholder="https://学校域名/xsxk/选课页.html?gnmkdm=功能代码"><button type="button" class="secondary" data-card-action="apply-selection-url" data-profile-id="'+eid+'">解析并应用网址</button><button class="'+(p.routeRefreshHint?'tonal':'secondary')+'" type="button" data-card-action="discover-path" data-profile-id="'+eid+'">重新识别选课入口</button></div><small>仅支持相同逻辑的正方选课页；应用后会自动填写下面的高级设置，并隔离旧地址的登录会话与查询模板。'+(p.routeRefreshHint?'（建议重新识别选课入口）':'')+'</small></div><details class="advanced" data-panel="advanced"><summary>高级设置：年级过滤、教务入口与功能代码</summary><div class="row">'+field(p,'njdm_id','年级过滤（可留空）')+field(p,'base','教务系统根地址','wide')+field(p,'indexPath','选课页面路径','wide')+field(p,'gnmkdm','功能代码')+'</div><div class="actions mt-10-top"><label><input type="checkbox" data-k="quotaHistoryEnabled" '+(p.quotaHistoryEnabled?'checked':'')+'> 记录课程余量变化（默认关闭）</label><button class="secondary" type="button" data-card-action="show-quota-history" data-profile-id="'+eid+'">查看余量历史</button></div></details><details class="advanced" data-panel="policy"><summary>安全策略：冲突换课设置（默认锁定不退课）</summary><div class="mini-grid"><div><label>冲突处理模式</label><select data-policy-mode><option value="lock"'+((!p.conflictPolicy||p.conflictPolicy.mode!=='swap')?' selected':'')+'>锁定已选课（推荐 · 仅提示不退课）</option><option value="swap"'+(p.conflictPolicy&&p.conflictPolicy.mode==='swap'?' selected':'')+'>授权换课（需明确指定原班→目标班）</option></select></div><div class="actions actions-end m-0"><button class="secondary" type="button" data-card-action="save-conflict-policy" data-profile-id="'+eid+'">保存冲突策略</button></div><div class="wide"><label>授权换课列表（每行一条：原班号 -&gt; 目标班号）</label><textarea class="code-input" data-policy-swaps placeholder="102-01 -> 300-01">'+esc(((p.conflictPolicy&&Array.isArray(p.conflictPolicy.allowedSwaps))?p.conflictPolicy.allowedSwaps:[]).map(s=>s.source+' -> '+s.target).join('\n'))+'</textarea><small>仅在 mode=swap 且时间完整、冲突唯一、原课可退并命中此列表时才会单次退选；新课失败不承诺恢复原课。</small></div></div></details><label><input type="checkbox" data-k="dryRun" '+(p.dryRun?'checked':'')+'> 干跑：只检查匹配，不提交选课</label><div class="actions"><button type="button" class="secondary" data-card-action="open-page" data-profile-id="'+eid+'">打开选课页</button><button type="button" class="secondary" data-card-action="show-ledger" data-profile-id="'+eid+'">提交对账</button><button type="button" class="danger" data-card-action="remove-profile" data-profile-id="'+eid+'">删除账号</button></div>'+historyHtml(p)+'<div class="log-head"><span>运行日志</span><div class="log-head-actions"><label class="log-auto-toggle"><input type="checkbox" data-log-auto="'+eid+'"'+(typeof autoLogProfiles!=='undefined'&&autoLogProfiles.has(p.id)?' checked':'')+'> 自动刷新</label><button class="secondary" type="button" data-copy-log="'+eid+'">复制日志</button><button class="secondary" type="button" data-card-action="show-log" data-profile-id="'+eid+'">刷新日志</button></div></div><pre id="log-'+eid+'">点击“刷新日志”查看</pre></div></section>';
}
function cardSnapKey(p){return JSON.stringify(p)+'|'+(typeof autoLogProfiles!=='undefined'&&autoLogProfiles.has(p.id)?'1':'0')}
async function load(){await flushPendingAutoSaves();for(const button of accountTimers.keys())hideAccount(button);let ps;try{ps=await api('/api/profiles')}catch(err){const overview=document.querySelector('#overview');if(overview&&(err&&err.code==='DATA_CORRUPTED'||/profiles.json.bak|档案数据文件/.test(err&&err.message||''))){overview.innerHTML='<strong>档案数据异常</strong><p class="warn">'+esc(err.message)+'（可检查并从 profiles.json.bak 核对恢复）</p>';lastOverviewHtml=''}else if(overview){overview.textContent='读取档案失败：'+(err&&err.message||'未知错误');lastOverviewHtml=''}return}lastProfilesById.clear();for(const p of ps)lastProfilesById.set(p.id,p);applyDefaultFoldState(ps);let overview=document.querySelector('#overview'),root=document.querySelector('#profiles');let matched=0,login=0,missing=0,ready=0;const issueProfiles=[];for(let i=0;i<ps.length;i++){const p=ps[i];if(p.precheckStatus==='匹配成功'||p.precheckStatus==='部分匹配')matched++;if(p.readiness==='可启动')ready++;else if(p.readiness==='需要登录')login++;else if(p.readiness==='缺少教学班 ID'||p.readiness==='教学班 ID 含空格')missing++;else issueProfiles.push(p)}const other=ps.length-ready-login-missing;const issueTitle=issueProfiles.map(p=>p.name+' ('+p.readiness+' / '+p.precheckStatus+')').join('\n');const overviewHtml='<strong><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#chart"/></svg>开抢准备</strong><div class="readiness-grid"><button type="button" class="readiness-item ready" data-overview-filter="ready" aria-pressed="false"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#check"/></svg><strong>'+ready+'</strong>可启动</button><button type="button" class="readiness-item" data-overview-filter="matched" aria-pressed="false"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#target"/></svg><strong>'+matched+'</strong>上次匹配</button><button type="button" class="readiness-item alert" data-overview-filter="login" aria-pressed="false"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#user"/></svg><strong>'+login+'</strong>需登录</button><button type="button" class="readiness-item alert" data-overview-filter="missing" aria-pressed="false"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#id-card"/></svg><strong>'+missing+'</strong>班号缺失/有误</button><button type="button" class="readiness-item'+(issueProfiles.length?' has-details':'')+'" data-overview-filter="other" aria-pressed="false"'+(issueTitle?' data-issues="'+esc(issueTitle)+'"':'')+'><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#alert"/></svg><strong>'+other+'</strong>待检测/异常</button></div><small>点击上方状态卡片可筛选并直达对应账号。这里显示各档案最近一次保存的预检结果；“匹配成功”只表示当时找到了教学班，不代表当前已经开放选课。点击“预选校验”才会刷新。</small><br><small>“可启动”要求：教学班 ID、登录会话和查询模板齐全，且预选结果为“匹配成功 / 部分匹配 / 待开放”。</small>';if(overview&&overviewHtml!==lastOverviewHtml){overview.innerHTML=overviewHtml;lastOverviewHtml=overviewHtml}if(!root.children||!root.children.length||!cardHtmlSnap.size){const prevUi=saveCardUiState();const htmls=[];cardHtmlSnap.clear();cardDomCache.clear();cardRuntimeSnap.clear();for(let i=0;i<ps.length;i++){const p=ps[i],html=renderCardHtml(p);htmls.push(html);cardHtmlSnap.set(p.id,cardSnapKey(p))}root.innerHTML=htmls.join('');root.querySelectorAll('.card[data-id]').forEach(box=>cacheCardDom(box));restoreCardUiState(prevUi);root.querySelectorAll('[data-k="jxb"],[data-k="jxb2"]').forEach(input=>updateTeachingClassWarning(input,false));for(const p of ps)if(p.protectedAt||p.verifying){const ref=cardDomCache.get(p.id);if(ref)renderProtection(ref.box,p)}}else{const validIds=new Set();for(let i=0;i<ps.length;i++)validIds.add(ps[i].id);for(const id of [...cardHtmlSnap.keys()]){if(!validIds.has(id)){if(typeof stopLogAutoRefresh==='function')stopLogAutoRefresh(id);const ref=cardDomCache.get(id);if(ref&&ref.box&&ref.box.parentNode===root)root.removeChild(ref.box);cardHtmlSnap.delete(id);cardDomCache.delete(id);cardRuntimeSnap.delete(id)}}let prevUi=null;const replacedIds=new Set(),replacedBoxes=[];let cursor=root.firstElementChild;for(let i=0;i<ps.length;i++){const p=ps[i],snapKey=cardSnapKey(p);const prevRef=cardDomCache.get(p.id);const existing=prevRef&&prevRef.box&&prevRef.box.parentNode===root?prevRef.box:null;if(existing&&cardHtmlSnap.get(p.id)===snapKey){if(existing!==cursor)root.insertBefore(existing,cursor);cursor=existing.nextElementSibling;syncCardExpandedDom(existing,expandedProfiles.has(p.id));const hadProt=prevRef.status&&(prevRef.status.classList.contains('protected')||prevRef.status.classList.contains('verifying'));if(p.protectedAt||p.verifying||hadProt)renderProtection(existing,p)}else{const html=renderCardHtml(p);if(existing&&!prevUi)prevUi=saveCardUiState();const tpl=document.createElement('template');tpl.innerHTML=html;const node=tpl.content.firstElementChild;if(existing){if(existing===cursor)cursor=existing.nextElementSibling;root.replaceChild(node,existing);replacedIds.add(p.id)}else{root.insertBefore(node,cursor)}cursor=node.nextElementSibling;cardHtmlSnap.set(p.id,snapKey);cacheCardDom(node);cardRuntimeSnap.delete(p.id);replacedBoxes.push({node,p})}}if(prevUi&&replacedIds.size){const subUi=new Map();for(const id of replacedIds){if(prevUi.has(id))subUi.set(id,prevUi.get(id))}if(subUi.size)restoreCardUiState(subUi)}for(let i=0;i<replacedBoxes.length;i++){const item=replacedBoxes[i];item.node.querySelectorAll('[data-k="jxb"],[data-k="jxb2"]').forEach(input=>updateTeachingClassWarning(input,false));if(item.p.protectedAt||item.p.verifying)renderProtection(item.node,item.p)}}verificationNames.clear();for(const p of ps)verificationNames.set(p.id,p.name);showVerificationQueue(ps);applyProfileFilter();renderProfilePickers(ps);if(groupsPanelEl&&groupsPanelEl.open)loadGroups()}
function values(id){let box=document.querySelector('[data-id="'+id+'"]'),o={};box.querySelectorAll('[data-k]').forEach(x=>o[x.dataset.k]=x.type==='checkbox'?x.checked:x.value);return o}
const autoSaveTimers=new Map(),autoSaveVersions=new Map(),autoSaveRequests=new Map(),dirtyProfiles=new Set(),failedSaveProfiles=new Set(),profileGuardVersions=new Map();
function setSaveState(id,text,state,title){const el=document.querySelector('#save-'+id);if(el){el.textContent=text;el.className='save-state '+(state||'');el.title=title||''}const retryBtn=document.querySelector('[data-retry-save="'+id+'"]');if(retryBtn)retryBtn.hidden=state!=='error'}
function scheduleAutoSave(id){dirtyProfiles.add(id);const version=(autoSaveVersions.get(id)||0)+1;autoSaveVersions.set(id,version);profileGuardVersions.set(id,(profileGuardVersions.get(id)||0)+1);setSaveState(id,'有未保存改动','dirty');clearTimeout(autoSaveTimers.get(id));const timer=setTimeout(()=>{if(autoSaveTimers.get(id)===timer)autoSaveTimers.delete(id);saveProfile(id,false,version).catch(()=>{})},900);autoSaveTimers.set(id,timer)}
async function saveProfile(id,manual,version){if(manual){clearTimeout(autoSaveTimers.get(id));autoSaveTimers.delete(id);version=(autoSaveVersions.get(id)||0)+1;autoSaveVersions.set(id,version)}const box=document.querySelector('[data-id="'+id+'"]');if(!box){dirtyProfiles.delete(id);failedSaveProfiles.delete(id);return}const data=values(id);const sentPassword=Boolean(data.loginPassword);setSaveState(id,'正在自动保存','saving');const previous=autoSaveRequests.get(id);const request=(previous||Promise.resolve()).catch(()=>{}).then(()=>api('/api/profiles/'+id,'PUT',data));autoSaveRequests.set(id,request);try{const saved=await request;if(sentPassword){const pwdEl=box.querySelector('input[data-k="loginPassword"]');if(pwdEl&&pwdEl.value===data.loginPassword){pwdEl.value='';pwdEl.placeholder='已保存；留空保留不变'}if(saved&&saved.id&&typeof lastProfilesById!=='undefined')lastProfilesById.set(id,saved);if(typeof load==='function')load().catch(()=>{})}if(autoSaveVersions.get(id)===version){dirtyProfiles.delete(id);failedSaveProfiles.delete(id);if(saved&&saved.id&&typeof lastProfilesById!=='undefined')lastProfilesById.set(id,saved);setSaveState(id,'自动保存完成','')}if(manual)toast('已保存。启动后会使用新配置。')}catch(e){dirtyProfiles.add(id);failedSaveProfiles.add(id);const msg=e&&e.message?e.message:'请点击重试保存';if(autoSaveVersions.get(id)===version)setSaveState(id,'自动保存失败：'+msg,'error',msg);if(manual)toast(msg);throw e}finally{if(autoSaveRequests.get(id)===request)autoSaveRequests.delete(id)}}
async function flushAutoSave(id){if(!dirtyProfiles.has(id)&&!autoSaveTimers.has(id)&&!failedSaveProfiles.has(id)){const pending=autoSaveRequests.get(id);if(pending)await pending;return}clearTimeout(autoSaveTimers.get(id));autoSaveTimers.delete(id);const version=(autoSaveVersions.get(id)||0)+1;autoSaveVersions.set(id,version);await saveProfile(id,false,version)}
async function flushPendingAutoSaves(opts={}){const strict=Boolean(opts&&opts.strict);const ids=[...new Set([...autoSaveTimers.keys(),...dirtyProfiles,...failedSaveProfiles])];const failed=[];for(const id of ids){try{await flushAutoSave(id)}catch(e){failed.push({id,error:e});if(strict)throw e}}await Promise.all([...autoSaveRequests.values()].map(p=>p.catch(()=>{})));if(failed.length&&!strict&&typeof toast==='function'){toast('有 '+failed.length+' 个档案存在未保存的错误改动，已保留在卡片上，请修正后重试保存。')}}
function updateTeachingClassWarning(input,notify){const raw=String(input.value||'');let message='';const second=input.dataset.k==='jxb2';if(!raw.trim()&&!second)message='请填写教学班 ID；未填写的账户不会启动。';else if(/\s/.test(raw))message=(second?'第二门教学班 ID':'教学班 ID')+' 中包含空格，请删除空格后再启动。';const hint=input.parentElement.querySelector('[data-jxb-hint]');if(hint)hint.textContent=message;input.classList.toggle('input-invalid',Boolean(message));if(!message){delete input.dataset.jxbNoticeShown;return}if(notify&&input.dataset.jxbNoticeShown!=='1'){toast(message);input.dataset.jxbNoticeShown='1'}}
const profileSearchEl=document.querySelector('#profile-search');
if(profileSearchEl)profileSearchEl.addEventListener('input',()=>{profileSearchQuery=profileSearchEl.value;applyProfileFilter()});
const profileFilterChipsEl=document.querySelector('#profile-filter-chips');
if(profileFilterChipsEl)profileFilterChipsEl.addEventListener('click',event=>{const btn=event.target.closest('[data-profile-filter]');if(!btn)return;profileStatusFilter=btn.dataset.profileFilter||'all';applyProfileFilter()});
const btnExpandAllEl=document.querySelector('#btn-expand-all');
if(btnExpandAllEl)btnExpandAllEl.addEventListener('click',()=>setAllCardsExpanded(true));
const btnCollapseAllEl=document.querySelector('#btn-collapse-all');
if(btnCollapseAllEl)btnCollapseAllEl.addEventListener('click',()=>setAllCardsExpanded(false));
function syncSummaryFields(input){
  const box=input.closest('[data-id]');if(!box)return;
  if(input.dataset.k==='dryRun'){
    // 本地改过开关，即使批量操作又写回原值，也要按服务端状态重建此卡。
    cardHtmlSnap.set(box.dataset.id,null);
    const label=box.querySelector('[data-single-mode]');
    if(label){
      label.textContent=input.checked?'单独启动干跑':'单独启动实跑';
      label.classList.toggle('text-danger',!input.checked);
    }
  }else if(input.dataset.k==='name'){
    const label=input.value.trim()||'未命名档案';
    const title=box.querySelector('.card-title');if(title)title.textContent=label;
    const collapseBtn=box.querySelector('.card-collapse-btn');if(collapseBtn)collapseBtn.setAttribute('aria-label','展开或折叠 '+label);
  } else if(input.dataset.k==='jxb'||input.dataset.k==='jxb2'){
    const j1=(box.querySelector('[data-k="jxb"]')||{}).value||'';
    const j2=(box.querySelector('[data-k="jxb2"]')||{}).value||'';
    const target=box.querySelector('[data-summary-target]');if(target)target.textContent=[j1.trim(),j2.trim()].filter(Boolean).join(' / ')||'未填教学班';
  }
}
document.addEventListener('input',event=>{const input=event.target;if(input.matches('[data-selection-url],[data-policy-mode],[data-policy-swaps]')){input.dataset.dirty='1';return}if(!input.matches('[data-k]'))return;const box=input.closest('[data-id]');if(input.dataset.k==='jxb'||input.dataset.k==='jxb2')updateTeachingClassWarning(input,true);syncSummaryFields(input);if(box)scheduleAutoSave(box.dataset.id)});
const overviewEl=document.querySelector('#overview');
if(overviewEl)overviewEl.addEventListener('click',event=>{const btn=event.target.closest&&event.target.closest('[data-overview-filter]');if(!btn)return;jumpToProfileFilter(btn.dataset.overviewFilter)});
function jumpToProfileFilter(filter){
  const next=(filter&&filter!==profileStatusFilter)?filter:'all';
  profileStatusFilter=next;
  applyProfileFilter();
  const target=document.querySelector('#profiles-toolbar:not([hidden])')||document.querySelector('#profiles');
  if(target&&typeof target.scrollIntoView==='function')target.scrollIntoView({behavior:'smooth',block:'start'});
}
const verificationNoticeEl=document.querySelector('#verification-notice');
if(verificationNoticeEl)verificationNoticeEl.addEventListener('click',event=>{const btn=event.target.closest&&event.target.closest('[data-jump-profile]');if(!btn)return;focusProfileCard(btn.dataset.jumpProfile)});
function focusProfileCard(id){
  if(!id)return;
  const p=lastProfilesById.get(id);
  if(p&&!matchesProfileFilter(p,profileSearchQuery,profileStatusFilter)){
    profileSearchQuery='';
    profileStatusFilter='all';
    const searchEl=document.querySelector('#profile-search');
    if(searchEl)searchEl.value='';
    applyProfileFilter();
  }
  const box=document.querySelector('#profiles .card[data-id="'+id+'"]');
  if(!box)return;
  expandedProfiles.add(id);
  syncCardExpandedDom(box,true);
  if(typeof box.scrollIntoView==='function')box.scrollIntoView({behavior:'smooth',block:'center'});
  box.classList.remove('card-jump-highlight');
  void box.offsetWidth;
  box.classList.add('card-jump-highlight');
  setTimeout(()=>box.classList.remove('card-jump-highlight'),1600);
  const collapseBtn=box.querySelector('.card-collapse-btn');
  if(collapseBtn&&typeof collapseBtn.focus==='function'){
    try{collapseBtn.focus({preventScroll:true})}catch{try{collapseBtn.focus()}catch{}}
  }
}
const activeBatchToasts={precheck:null,loginCheck:null},externalBatchToasts={precheck:null,loginCheck:null};
function formatBatchProgressText(kind,st){
  const prefix=kind==='loginCheck'?'正在批量登录检查':'正在批量预检';
  if(!st||!st.running)return prefix+'，请稍候…';
  const total=Number(st.total)||0,completed=Number(st.completed)||0;
  const cur=st.currentName?('（'+st.currentName+'）'):'';
  return total>0?(prefix+'：'+completed+' / '+total+cur):(prefix+'，请稍候…');
}
function syncBatchProgress(bp){
  const info=(bp&&typeof bp==='object')?bp:{};
  for(const kind of ['precheck','loginCheck']){
    const st=info[kind];
    const active=activeBatchToasts[kind];
    const ext=externalBatchToasts[kind];
    if(st&&st.running){
      const msg=formatBatchProgressText(kind,st);
      if(active&&typeof active.update==='function'){active.update(msg);if(ext){ext.dismiss();externalBatchToasts[kind]=null}}
      else if(ext&&typeof ext.update==='function')ext.update(msg);
      else externalBatchToasts[kind]=toast(msg,{persistent:true,progress:true});
    }else if(ext){
      ext.dismiss();
      externalBatchToasts[kind]=null;
    }
  }
}
document.addEventListener('change',event=>{const input=event.target;if(input.matches('[data-selection-url],[data-policy-mode],[data-policy-swaps]')){input.dataset.dirty='1';return}if(!input.matches('[data-k]'))return;const box=input.closest('[data-id]');if(input.dataset.k==='jxb'||input.dataset.k==='jxb2')updateTeachingClassWarning(input,true);if(box)scheduleAutoSave(box.dataset.id)});async function setAllDryRun(enabled){const btn=document.activeElement;if(!enabled&&!(await confirmAction({title:'全部退出干跑',message:'确定要让全部账号退出干跑吗？',detail:'退出干跑后，后续单独启动或定时启动可能向教务系统提交真实选课请求。',confirmText:'确认退出干跑',danger:true})))return;return runOperation('正在更新全部账户的干跑设置，请稍候…',async()=>{await flushPendingAutoSaves();const r=await api('/api/dry-run-all','POST',{dryRun:enabled});toast('已将 '+r.updated+' 个账号设为'+(r.dryRun?'干跑':'非干跑')+'。');await load()},btn)}async function precheckAll(){return runOperation('正在批量预检全部档案，请稍候…',async notice=>{activeBatchToasts.precheck=notice;const kick=setTimeout(()=>{if(!document.hidden)updateRuntime()},400);try{await flushPendingAutoSaves();const r=await api('/api/precheck-all','POST');toast('预检完成：已检查 '+r.checked+' 个；匹配 '+r.matched+' 个（部分匹配 '+(r.partial||0)+' 个）；待开放 '+r.pending+' 个；需登录 '+r.loginRequired+' 个；异常 '+r.failed+' 个。');await load()}finally{clearTimeout(kick);if(activeBatchToasts.precheck===notice)activeBatchToasts.precheck=null}})}
async function checkLoginAll(){return runOperation('正在检查全部账户的登录状态，请稍候…',async notice=>{activeBatchToasts.loginCheck=notice;const kick=setTimeout(()=>{if(!document.hidden)updateRuntime()},400);try{await flushPendingAutoSaves();const r=await api('/api/check-login-all','POST');toast('登录检查完成：有效 '+r.valid+' 个；需登录 '+r.loginRequired+' 个；检查失败 '+r.failed+' 个。');await load()}finally{clearTimeout(kick);if(activeBatchToasts.loginCheck===notice)activeBatchToasts.loginCheck=null}})}
async function add(){await dashboardReady;const name=await openPromptDialog({title:'新增账号档案',label:'档案名称',placeholder:'例如：小明',hint:'用于区分不同账号，稍后可在卡片内填写教务账号与目标教学班。',confirmText:'新增档案',maxLength:100});if(name)return runOperation('正在新增账号档案，请稍候…',async()=>{const created=await api('/api/profiles','POST',{name});if(created&&created.id)expandedProfiles.add(created.id);await load();toast('账号档案已新增。')})}
async function applySelectionUrl(id){const box=document.querySelector('[data-id="'+id+'"]');const input=box&&box.querySelector('[data-selection-url]');if(!input)return;const url=input.value.trim();return runOperation('正在解析并应用选课页网址，请稍候…',async()=>{await flushAutoSave(id);const result=await api('/api/profiles/'+id+'/selection-url','POST',{url});if(typeof profileGuardVersions!=='undefined')profileGuardVersions.set(id,(profileGuardVersions.get(id)||0)+1);if(input.value.trim()===url)delete input.dataset.dirty;await load();toast(result.changed?'已更新该档案的选课地址。请在新地址重新登录并查询一次；旧地址的会话、账号密码和查询模板不会用于新站。':'选课地址没有变化。')})}
function showLoginFill(result){if(result.loginAutoFilled){if(result.loginCaptchaDetected)toast('已自动填充教务账号和密码；检测到验证码，请填写后手动点击登录。');else if(result.loginAutoSubmitted)toast('已自动填充并提交教务系统登录。');else toast('已自动填充教务账号和密码，请确认后手动点击登录。')}if(result.loginHint)toast(result.loginHint)}
function getProfileDisplayName(id){const prof=typeof lastProfilesById!=='undefined'?lastProfilesById.get(id):null;return (prof&&prof.name)||id}
function getCardUnappliedReasons(id){
  const box=document.querySelector('#profiles .card[data-id="'+id+'"]')||document.querySelector('[data-id="'+id+'"]');
  if(!box||typeof box.querySelector!=='function')return[];
  const reasons=[];
  if(box.querySelector('[data-selection-url][data-dirty="1"]'))reasons.push('选课页网址未应用');
  if(box.querySelector('[data-policy-mode][data-dirty="1"]')||box.querySelector('[data-policy-swaps][data-dirty="1"]'))reasons.push('冲突换课策略未保存');
  return reasons;
}
function isProfileLiveCandidate(id){
  const box=document.querySelector('#profiles .card[data-id="'+id+'"]')||document.querySelector('[data-id="'+id+'"]');
  const cb=box&&typeof box.querySelector==='function'?box.querySelector('[data-k="dryRun"]'):null;
  const domDry=cb?Boolean(cb.checked):null;
  const prof=typeof lastProfilesById!=='undefined'?lastProfilesById.get(id):null;
  const savedDry=prof&&typeof prof.dryRun==='boolean'?prof.dryRun:null;
  return domDry===false||savedDry===false;
}
function getScopeProfileIds(scope,explicitIds){
  if(Array.isArray(explicitIds))return [...new Set(explicitIds.map(String).filter(Boolean))];
  const ids=[];
  if(typeof lastProfilesById!=='undefined'){
    for(const id of lastProfilesById.keys())ids.push(String(id));
  }
  if(document.querySelectorAll){
    document.querySelectorAll('#profiles .card[data-id]').forEach(el=>{
      const cid=el&&el.dataset&&el.dataset.id;
      if(cid&&!ids.includes(String(cid)))ids.push(String(cid));
    });
  }
  if(scope==='ready'&&typeof lastProfilesById!=='undefined'){
    return ids.filter(id=>{const p=lastProfilesById.get(id);return p&&p.readiness==='可启动'});
  }
  return ids;
}
function getLiveTargetIds(ids,forceAllLive){
  const list=[...new Set((ids||[]).map(String).filter(Boolean))];
  return forceAllLive?list:list.filter(isProfileLiveCandidate);
}
function snapshotEditGuard(ids){
  const snap=new Map();
  for(const id of [...new Set((ids||[]).map(String).filter(Boolean))]){
    snap.set(id,(autoSaveVersions.get(id)||0)+':'+(profileGuardVersions.get(id)||0));
  }
  return snap;
}
function findUnsavedOrChanged(ids,snap){
  const issues=[];
  for(const id of [...new Set((ids||[]).map(String).filter(Boolean))]){
    const name=getProfileDisplayName(id);
    const unapplied=getCardUnappliedReasons(id);
    const curVer=(autoSaveVersions.get(id)||0)+':'+(profileGuardVersions.get(id)||0);
    if(unapplied.length)issues.push(name+'（'+unapplied.join('、')+'）');
    else if(failedSaveProfiles.has(id))issues.push(name+'（保存失败）');
    else if(dirtyProfiles.has(id)||autoSaveTimers.has(id)||autoSaveRequests.has(id))issues.push(name+'（有未保存改动或保存未完成）');
    else if(snap&&curVer!==(snap.has(id)?snap.get(id):'0:0'))issues.push(name+'（确认期间配置已修改）');
  }
  return issues;
}
async function ensureSavedForLiveRun(ids,opts={}){
  const actionLabel=opts&&opts.actionLabel?String(opts.actionLabel):'实跑启动';
  const targetIds=[...new Set((ids||[]).map(String).filter(Boolean))];
  if(!targetIds.length)return new Map();
  const unappliedIssues=[];
  for(const id of targetIds){
    const unapplied=getCardUnappliedReasons(id);
    if(unapplied.length)unappliedIssues.push(getProfileDisplayName(id)+'（'+unapplied.join('、')+'）');
  }
  if(unappliedIssues.length){
    throw new Error('存在未应用修改：'+unappliedIssues.join('；')+'，已禁止使用旧配置'+actionLabel+'。');
  }
  for(const id of targetIds){
    if(dirtyProfiles.has(id)||autoSaveTimers.has(id)||failedSaveProfiles.has(id)||autoSaveRequests.has(id)){
      try{await flushAutoSave(id)}catch(e){
        const msg=e&&e.message?e.message:'请点击重试保存';
        throw new Error('账号“'+getProfileDisplayName(id)+'”保存失败（'+msg+'），已禁止使用旧配置'+actionLabel+'。');
      }
    }
  }
  const remain=findUnsavedOrChanged(targetIds,null);
  if(remain.length){
    throw new Error('存在未保存改动或保存未完成：'+remain.join('；')+'，已禁止使用旧配置'+actionLabel+'。');
  }
  return snapshotEditGuard(targetIds);
}
async function save(id){return runOperation('正在保存档案配置，请稍候…',()=>saveProfile(id,true))}
async function clearSavedPassword(id){
  const prof=lastProfilesById.get(id);
  const label=prof&&prof.name?prof.name:id;
  if(!(await confirmAction({
    title:'清除已保存密码',
    message:'确定清除“'+label+'”已保存的教务密码吗？',
    detail:'清除后后续启动不再使用旧密码。\n注意：profiles.json.bak 等历史备份及当前登录会话（state.json）仍可能有效；如需彻底撤销，请同时在学校官网退出并清理备份。',
    confirmText:'确认清除密码',
    danger:true
  })))return;
  return runOperation('正在清除已保存密码…',async()=>{
    await api('/api/profiles/'+id,'PUT',{clearLoginPassword:true});
    if(typeof profileGuardVersions!=='undefined')profileGuardVersions.set(id,(profileGuardVersions.get(id)||0)+1);
    await load();
    toast('已清除该档案保存的密码（历史备份与现有会话仍可能有效）。');
  });
}
async function start(id){return runOperation('正在启动该账户，请稍候…',async()=>{
  const unapplied=getCardUnappliedReasons(id);
  if(unapplied.length)throw new Error('存在未应用修改：'+unapplied.join('、')+'，已阻止使用旧配置启动。');
  if(isProfileLiveCandidate(id))await ensureSavedForLiveRun([id],{actionLabel:'实跑启动'});
  else if(dirtyProfiles.has(id)||autoSaveTimers.has(id)||failedSaveProfiles.has(id)||autoSaveRequests.has(id))await flushAutoSave(id);
  const prev=lastProfilesById.get(id);
  const box=document.querySelector('#profiles .card[data-id="'+id+'"]')||document.querySelector('[data-id="'+id+'"]');
  const dryCb=box&&box.querySelector?box.querySelector('[data-k="dryRun"]'):null;
  const expectedDryRun=dryCb?Boolean(dryCb.checked):(prev?Boolean(prev.dryRun):true);
  const expectedConfigHash=prev&&prev.confirmConfigHash?String(prev.confirmConfigHash):'';
  const baseTs=prev&&prev.templateCapture&&prev.templateCapture.updatedAt||'';
  let result;
  try{
    result=await api('/api/profiles/'+id+'/start','POST',{expectedConfigHash,expectedDryRun});
  }catch(err){
    await load().catch(()=>{});
    throw err;
  }
  if(result.initializing){toast(result.message||'正在初始化选课页面。');if(result.warning)toast(result.warning);showLoginFill(result);waitForTemplateCapture(id,baseTs).catch(()=>{});await load();return}
  await load();
  const mp=document.getElementById('monitor-panel');if(mp&&mp.open&&typeof updateRuntime==='function')updateRuntime().catch(()=>{});
})}
async function waitForTemplateCapture(id,baselineUpdatedAt=''){const token={};templatePollTokens.set(id,token);for(let i=0;i<90;i++){await new Promise(resolve=>setTimeout(resolve,1000));if(templatePollTokens.get(id)!==token)return;let profiles;try{profiles=await api('/api/profiles')}catch{continue}if(templatePollTokens.get(id)!==token)return;const profile=profiles.find(item=>item.id===id);if(!profile)return;const capture=profile.templateCapture;if(!capture)continue;if(baselineUpdatedAt&&capture.updatedAt===baselineUpdatedAt)continue;if(capture.status==='已记录'){toast((profile.name||'该档案')+'：已自动记录查询参数。');await load();return}if(capture.status==='等待选课开放'){toast((profile.name||'该档案')+'：'+(capture.message||'登录会话已保存，当前选课入口尚未开放。'));await load();return}if(capture.status==='需要手动查询'){toast((profile.name||'该档案')+'：'+(capture.message||'请在选课页面手动点一次查询。'));await load();return}}}async function openPage(id){return runOperation('正在打开该账户的选课页面，请稍候…',async()=>{await flushAutoSave(id);const prev=lastProfilesById.get(id);const baseTs=prev&&prev.templateCapture&&prev.templateCapture.updatedAt||'';const result=await api('/api/profiles/'+id+'/open-page','POST');if(result.warning)toast(result.warning);showLoginFill(result);if(!result.alreadyOpen)waitForTemplateCapture(id,baseTs).catch(()=>{})})}
async function waitForRouteDiscovery(id){const token={};routePollTokens.set(id,token);for(let i=0;i<150;i++){await new Promise(resolve=>setTimeout(resolve,1000));if(routePollTokens.get(id)!==token)return;let ps;try{ps=await api('/api/profiles')}catch{continue}if(routePollTokens.get(id)!==token)return;const p=ps.find(item=>item.id===id);if(!p)return;const route=p.routeDiscovery;if(!route){await load();return}if(route.verifiedAt){toast('选课入口已确认并保存：'+route.indexPath+' · '+route.gnmkdm);await load();return}if(['需要手动查询','识别已停止','识别已超时','保存失败'].includes(route.status)){toast((p.name||'该档案')+'：'+(route.message||'请在选课页点一次查询后重新识别。'));await load();return}}toast('未能确认选课入口，请重新识别后在选课页点一次查询。');await load()}async function discoverPath(id){return runOperation('正在打开页面并识别选课入口，请稍候…',async()=>{await flushAutoSave(id);const r=await api('/api/profiles/'+id+'/discover-path','POST');await load();if(r.warning)toast(r.warning);showLoginFill(r);toast(r.message||'浏览器已打开，请完成登录并进入选课页。');waitForRouteDiscovery(id).catch(()=>{})})}async function precheck(id){return runOperation('正在校验该账户的课程状态，请稍候…',async()=>{await flushAutoSave(id);const result=await api('/api/profiles/'+id+'/precheck','POST');toast('预选校验完成：'+result.status+'。'+(result.message||''));await load()})}
async function showExecutionPlan(scope='all',profileIds=null,titleSuffix=''){return runOperation('正在生成任务预演（只读）…',async()=>{const dryRun=document.querySelector('#global-dry-run').checked,gapSec=document.querySelector('#global-start-gap').value;const isGroup=Array.isArray(profileIds);const hasGuard=typeof ensureSavedForLiveRun==='function'&&typeof getScopeProfileIds==='function';const scopeIds=hasGuard?getScopeProfileIds(scope,isGroup?profileIds:null):[];let liveIds=[];if(!dryRun&&hasGuard){liveIds=getLiveTargetIds(scopeIds,false);await ensureSavedForLiveRun(liveIds,{actionLabel:'实跑启动'})}else{await flushPendingAutoSaves()}const payload={trigger:'batch',scope,dryRun,gapSec};if(isGroup)payload.profileIds=profileIds;const plan=await api('/api/execution-plan','POST',payload);const planLiveIds=hasGuard?[...new Set([...liveIds,...(plan.items||[]).filter(i=>i.willRun&&!i.effectiveDryRun).map(i=>i.id)])]:[];const guardSnap=hasGuard?snapshotEditGuard(scopeIds):null;const scopeLabel=isGroup?(titleSuffix||'分组'):(scope==='ready'?'仅已准备账户':'全部账户');const hasLive=plan.summary.liveCount>0;const noRun=plan.summary.willRun===0;const rows=plan.items.map(i=>'<tr><td>'+esc(i.name)+'<br><small>'+esc(i.loginAccount||'未填/已隔离')+'</small></td><td>'+esc(i.willRun?'将启动（+'+i.startDelaySec+'s）':'跳过：'+i.skipReason)+'</td><td><b'+(i.willRun&&!i.effectiveDryRun?' class="text-danger"':'')+'>'+esc(i.modeLabel)+'</b><br><small>'+esc(i.modeSource)+'</small>'+(i.takeover?'<br><small class="text-warn">'+esc(i.takeover)+'</small>':'')+'</td><td>'+esc(i.backupOrder.join('；'))+'<br><small>'+esc(i.matchBasis.join('；'))+'</small></td><td>'+esc(i.dropScope.label)+'</td></tr>').join('');const {host,close}=openModal('<div class="report-modal" role="dialog" aria-modal="true"><section class="report-panel"><div class="report-head"><h2>任务预演（'+esc(scopeLabel)+' · 只读）</h2><div class="actions"><button class="'+(hasLive?'danger':'primary')+' plan-confirm" type="button"'+(noRun?' disabled':'')+'>'+(hasLive?'确认实跑启动（含 '+plan.summary.liveCount+' 个实跑）':'按此计划确认启动')+'</button><button class="secondary report-close" type="button">关闭</button></div></div>'+(hasLive?'<p class="warn my-10">注意：本计划包含 <b>'+plan.summary.liveCount+'</b> 个实跑账号，启动后将向教务系统真实提交选课请求，请仔细核对目标教学班与退课范围。</p>':'')+'<p><small>计划摘要：共 '+plan.summary.total+' 个 · 将启动 '+plan.summary.willRun+' 个（实跑 '+plan.summary.liveCount+' / 干跑 '+plan.summary.dryRunCount+'）· 跳过 '+plan.summary.willSkip+' 个 · 授权换课 '+plan.summary.swapAuthorizedCount+' 个 · 校验码 '+esc(plan.planHash)+'</small></p><p><small>'+esc((plan.notices||[]).join(' '))+'</small></p><table class="report-table"><thead><tr><th>账号</th><th>执行</th><th>最终模式</th><th>目标与匹配依据</th><th>允许退课范围</th></tr></thead><tbody>'+rows+'</tbody></table></section></div>');const confirmBtn=host.querySelector('.plan-confirm');let planConfirmed=false,planConfirming=false;if(confirmBtn&&!noRun)confirmBtn.addEventListener('click',async()=>{if(planConfirmed||planConfirming)return;if((hasLive||!dryRun)&&hasGuard){const curLive=[...new Set([...planLiveIds,...getLiveTargetIds(scopeIds,false)])];const preIssues=findUnsavedOrChanged(curLive,guardSnap);if(preIssues.length){toast('确认等待期间相关账号配置已修改或未保存（'+preIssues.join('；')+'），请先保存/应用并重新预演后再启动。');close();return}}if(hasLive){planConfirming=true;let ok=false;try{ok=typeof confirmAction==='function'?await confirmAction({title:'确认实跑启动',message:'本计划包含 '+plan.summary.liveCount+' 个实跑账号，可能向教务系统提交真实选课请求。确认按此计划启动？',detail:'执行范围：'+scopeLabel+' · 校验码 '+plan.planHash,confirmText:'确认实跑启动',danger:true}):confirm('本计划包含 '+plan.summary.liveCount+' 个实跑账号，可能向教务系统提交真实选课请求。确认按此计划启动？')}finally{planConfirming=false}if(!ok)return}if((hasLive||!dryRun)&&hasGuard){const curLiveAfter=[...new Set([...planLiveIds,...getLiveTargetIds(scopeIds,false)])];const postIssues=findUnsavedOrChanged(curLiveAfter,guardSnap);if(postIssues.length){toast('确认等待期间相关账号配置已修改或未保存（'+postIssues.join('；')+'），请先保存/应用并重新预演后再启动。');close();return}}planConfirmed=true;confirmBtn.disabled=true;close();const url=isGroup?'/api/batch/start':(scope==='ready'?'/api/start-ready':'/api/start-all');const bodyData=isGroup?{profileIds,dryRun,gapSec,readyOnly:scope==='ready',expectedPlanHash:plan.planHash}:{dryRun,gapSec,expectedPlanHash:plan.planHash};await runOperation('正在按预演计划启动…',async()=>{const r=await api(url,'POST',bodyData);toast('已安排 '+r.started+' 个账号；已运行 '+(r.alreadyRunning||0)+' 个；跳过 '+((r.skipped||0)+(r.notReady||0))+' 个；失败 '+(r.failed||0)+' 个。');await load()})})})}
async function showDiagnostics(){return runOperation('正在执行只读环境诊断…',async()=>{const r=await api('/api/diagnostics');const stText=s=>s==='ok'?'正常':(s==='warn'?'警告':(s==='error'?'错误':s));const rows=r.checks.map(c=>'<tr><td>'+esc(c.name)+'</td><td>'+esc(stText(c.status))+'</td><td>'+esc(c.detail)+'</td><td>'+esc(c.advice)+'</td></tr>').join('');openModal('<div class="report-modal" role="dialog" aria-modal="true"><section class="report-panel"><div class="report-head"><h2>一键环境诊断（只读 · 已脱敏）</h2><button class="secondary report-close" type="button">关闭</button></div><p><small>正常 '+r.summary.ok+' · 警告 '+r.summary.warn+' · 错误 '+r.summary.error+'（不修改配置、不关进程、不联网教务、不含任何凭据）</small></p><table class="report-table"><thead><tr><th>检查项</th><th>状态</th><th>说明</th><th>建议</th></tr></thead><tbody>'+rows+'</tbody></table></section></div>')})}
async function showReadinessReport(){return runOperation('正在生成开抢前检查报告，请稍候…',async()=>{await flushPendingAutoSaves();const report=await api('/api/readiness-report');const rows=report.map(p=>'<tr><td>'+esc(p.name)+'</td><td>'+esc(p.readiness)+'</td><td>'+esc(p.loginStatus)+'</td><td>'+esc(p.precheckStatus)+(p.precheckCheckedAt?'<br><small>'+esc(formatCheckTime(p.precheckCheckedAt))+'</small>':'')+'</td><td>'+esc((p.details||[]).join('；'))+'</td></tr>').join('');openModal('<div class="report-modal" role="dialog" aria-modal="true"><section class="report-panel"><div class="report-head"><h2>开抢前准备检查报告</h2><button class="secondary report-close" type="button">关闭</button></div><table class="report-table readiness-table"><thead><tr><th>档案</th><th>准备状态</th><th>登录</th><th>预选（最近一次）</th><th>故障定位</th></tr></thead><tbody>'+rows+'</tbody></table></section></div>')})}
let lastRuntimeData=null,lastMonitorKey='';
function isMonitorIssue(p){return !!(p.protectedAt||p.verifying||p.stopFailed||p.lastError||/失败|异常/.test(p.phase||''))}
function renderMonitorCenter(data,stale){
  if(!stale&&data)lastRuntimeData=data;
  const panel=document.getElementById('monitor-panel');
  if(!panel||!panel.open)return;
  const summary=document.getElementById('monitor-summary');
  const tbody=document.getElementById('monitor-tbody');
  const src=stale?null:(data||lastRuntimeData);
  if(stale||!src){lastMonitorKey='';if(summary)summary.textContent='数据已过期（控制台暂时失联，恢复后自动刷新）';return}
  const onlyIssue=!!(document.getElementById('monitor-only-issue')||{}).checked;
  const onlyIncomplete=!!(document.getElementById('monitor-only-incomplete')||{}).checked;
  const mem=src.processMemoryMB?(' · 内存 RSS '+src.processMemoryMB.rss+'MB'):'';
  const rows=src.profiles.filter(p=>{
    const isIssue=isMonitorIssue(p);
    const isDone=p.selectionStatus==='已选中';
    if(onlyIssue&&!isIssue)return false;
    if(onlyIncomplete&&isDone)return false;
    return true;
  });
  const sumText='总计 '+src.profiles.length+' 个 · 显示 '+rows.length+' 个 · 运行中 '+src.profiles.filter(p=>p.running).length+' · 待确认 '+src.profiles.filter(p=>p.selectionStatus==='提交待确认').length+' · 异常/验证 '+src.profiles.filter(isMonitorIssue).length+mem;
  const mKey=sumText+'|'+rows.map(p=>[p.id,verificationNames.get(p.id)||'',p.targetSummary||'',p.effectiveDryRun===undefined?'':(p.effectiveDryRun?1:0),p.phase||'',p.selectionStatus||'',p.lastUpdatedAt||'',p.lastLatencyMs??'',p.lastError||'',p.stopFailed?1:0,p.running?1:0,p.scheduled?1:0].join(',')).join(';');
  if(mKey===lastMonitorKey)return;
  lastMonitorKey=mKey;
  summary.textContent=sumText;
  tbody.innerHTML=rows.map(p=>{const canStop=!!(p.running||p.scheduled);const modePrefix=p.effectiveDryRun===undefined?'':(p.effectiveDryRun?'干跑 · ':'实跑 · ');return '<tr><td>'+esc(verificationNames.get(p.id)||p.id)+'</td><td>'+esc(p.targetSummary||'-')+'</td><td>'+esc(modePrefix+(p.phase||'-'))+(p.selectionStatus==='提交待确认'?'（待确认）':'')+'</td><td>'+(p.lastUpdatedAt?esc(new Date(p.lastUpdatedAt).toLocaleTimeString('zh-CN',{hour12:false})):'-')+'</td><td>'+(p.lastLatencyMs!=null?p.lastLatencyMs+'ms':'-')+'</td><td>'+esc(p.lastError||(p.stopFailed?'停止未确认':'-'))+'</td><td><button class="secondary" type="button"'+(canStop?'':' disabled')+' data-monitor-stop="'+esc(p.id)+'">停止</button></td></tr>'}).join('')||'<tr><td colspan="7">无符合条件的账号</td></tr>';
}
const monitorTbodyEl=document.getElementById('monitor-tbody');
if(monitorTbodyEl&&monitorTbodyEl.addEventListener)monitorTbodyEl.addEventListener('click',event=>{const btn=event.target.closest&&event.target.closest('[data-monitor-stop]');if(!btn||btn.disabled||btn.hidden)return;if(typeof lastActionButton!=='undefined')lastActionButton=btn;stop(btn.dataset.monitorStop)});
document.getElementById('monitor-panel').addEventListener('toggle',()=>renderMonitorCenter(lastRuntimeData,false));
document.getElementById('monitor-only-issue').addEventListener('change',()=>renderMonitorCenter(lastRuntimeData,false));
document.getElementById('monitor-only-incomplete').addEventListener('change',()=>renderMonitorCenter(lastRuntimeData,false));
function ledgerStopHint(d){
  if(!d)return'';
  return(d.ledgerCorrupted?' 提交台账含损坏或异常行，已保留原文件，请先到学校教务核实后再恢复。':'')
    +(d.ledgerUnreadable?' 提交台账暂时不可读或被占用，已保留原文件，请检查权限或稍后重试。':'')
    +(d.hasPending?' 该账号存在“提交待确认”记录，请先到教务系统核实课表。':'')
    +((d.hasUnattributedPending||d.hasOtherPending)?' 存在归属待核实记录，请核对学校已选课表后再操作。':'');
}
function summaryLedgerStopHint(d){
  if(!d)return'';
  const parts=[];
  if(d.corruptedProfilesCount)parts.push(d.corruptedProfilesCount+' 个台账损坏');
  if(d.unreadableProfilesCount)parts.push(d.unreadableProfilesCount+' 个台账不可读');
  if(d.unattributedProfilesCount)parts.push(d.unattributedProfilesCount+' 个归属待核实');
  return parts.length?('；另发现 '+parts.join('、')+'，已保留原文件'):'';
}
async function stop(id){return runOperation('正在停止该账户，请稍候…',async()=>{let r;try{r=await api('/api/profiles/'+id+'/stop','POST')}catch(err){await load().catch(()=>{});const mp=document.getElementById('monitor-panel');if(mp&&mp.open&&typeof updateRuntime==='function')updateRuntime().catch(()=>{});const extra=ledgerStopHint(err&&err.data);if(extra)throw new Error((err&&err.message?err.message:'停止未确认，请重试。')+extra);throw err}const prof=lastProfilesById.get(id);const hasPend=Boolean((r&&r.hasPending)||(prof&&(Number(prof.pendingCount||0)>0||prof.selectionStatus==='提交待确认')));const merged={...(r||{}),hasPending:hasPend};await load();const mp=document.getElementById('monitor-panel');if(mp&&mp.open&&typeof updateRuntime==='function')updateRuntime().catch(()=>{});toast(r&&r.stopped===false?(r.error||'停止未确认，请重试。'):('该账户已停止。停止无法撤回已发请求。'+ledgerStopHint(merged)))})}
function summarizeStopContext(){
  const profs=[...lastProfilesById.values()];
  const active=profs.filter(p=>p&&(p.running||p.scheduled));
  const pending=profs.filter(p=>p&&(Number(p.pendingCount||0)>0||p.selectionStatus==='提交待确认'));
  const mainEnabled=Boolean(lastScheduleData&&lastScheduleData.enabled);
  const activeBatches=(lastScheduleData&&Array.isArray(lastScheduleData.batches)?lastScheduleData.batches:[]).filter(b=>b&&b.enabled);
  return {active,pending,mainEnabled,activeBatches};
}
function formatStopContextDetail(ctx,actionName){
  const lines=[];
  if(ctx.active.length){
    const names=ctx.active.slice(0,5).map(p=>p.name||p.id).join('、')+(ctx.active.length>5?' 等':'');
    lines.push('当前运行/排队中任务：'+ctx.active.length+' 个（'+names+'）');
  }else{
    lines.push('当前无明显运行或排队中任务');
  }
  if(ctx.pending.length){
    lines.push('存在 '+ctx.pending.length+' 个“提交待确认”账号，请务必先到教务系统核实最终课表');
  }
  if(ctx.mainEnabled||ctx.activeBatches.length){
    const parts=[];
    if(ctx.mainEnabled)parts.push('主定时仍启用');
    if(ctx.activeBatches.length)parts.push('剩余 '+ctx.activeBatches.length+' 个有效独立批次');
    lines.push('未来计划提醒：'+parts.join('，')+'（'+actionName+'不会自动取消这些未来计划，需手动逐一取消）');
  }else{
    lines.push('当前无剩余启用的主定时或独立批次');
  }
  lines.push('重要：停止、停用或关闭无法撤回已经发出的网络请求。');
  return lines.join('\n');
}
async function stopAll(){const btn=document.activeElement;const ctx=summarizeStopContext();const detail=formatStopContextDetail(ctx,'全部停止')+'\n控制台将保持打开，不会关闭检查窗口或退出服务。';if(!(await confirmAction({title:'全部停止（不关闭控制台）',message:'确定停止全部正在运行与排队中的账号任务吗？',detail,confirmText:'确认全部停止',danger:ctx.active.length>0||ctx.pending.length>0})))return;return runOperation('正在停止全部运行与排队中的任务…',async()=>{let r;try{r=await api('/api/stop-all','POST')}catch(err){await load().catch(()=>{});const d=err&&err.data;const extra=summaryLedgerStopHint(d)+(d&&d.pendingProfilesCount?'；另有 '+d.pendingProfilesCount+' 个待确认任务请核实教务':'');if(extra)throw new Error((err&&err.message?err.message:'部分账号停止未确认，请重试。')+extra);throw err}await load();const mp=document.getElementById('monitor-panel');if(mp&&mp.open&&typeof updateRuntime==='function')updateRuntime().catch(()=>{});const remainMain=r&&typeof r.mainScheduleEnabled==='boolean'?r.mainScheduleEnabled:summarizeStopContext().mainEnabled;const remainBatches=r&&typeof r.activeBatchesCount==='number'?r.activeBatchesCount:summarizeStopContext().activeBatches.length;const remainPend=r&&typeof r.pendingProfilesCount==='number'?r.pendingProfilesCount:summarizeStopContext().pending.length;const extra=(remainMain||remainBatches)?('（仍有'+(remainMain?'主定时':'')+(remainMain&&remainBatches?'和':'')+(remainBatches?(remainBatches+' 个独立批次'):'')+'，未自动取消）'):'';const pendExtra=remainPend?('；另有 '+remainPend+' 个待确认任务请核实教务'):'';toast((r&&r.total>0?('已停止 '+r.stoppedCount+' 个运行/排队任务。'):'当前没有运行或排队中的任务。')+'停止无法撤回已发请求'+extra+pendExtra+summaryLedgerStopHint(r)+'。')},btn)}
async function removeProfile(id){const btn=document.activeElement;const prof=lastProfilesById.get(id);const label=prof&&prof.name?prof.name:id;if(!(await confirmAction({title:'删除账号档案',message:'确定删除账号档案“'+label+'”吗？',detail:'运行中的脚本会停止，并尝试清理该账号保存的会话、密码配置、模板和日志。此操作不可撤销。',confirmText:'确认删除',danger:true})))return;return runOperation('正在删除账号档案，请稍候…',async()=>{clearTimeout(autoSaveTimers.get(id));autoSaveTimers.delete(id);for(const oid of [...new Set([...autoSaveTimers.keys(),...dirtyProfiles])]){if(oid===id)continue;await flushAutoSave(oid).catch(()=>{})}await Promise.all([...autoSaveRequests.values()].map(p=>p.catch(()=>{})));let r;try{r=await api('/api/profiles/'+id,'DELETE')}catch(err){await updateRuntime().catch(()=>{});throw err}stopLogAutoRefresh(id);dirtyProfiles.delete(id);failedSaveProfiles.delete(id);autoSaveVersions.delete(id);profileGuardVersions.delete(id);clearTimeout(autoSaveTimers.get(id));autoSaveTimers.delete(id);templatePollTokens.delete(id);routePollTokens.delete(id);await load();const c=r&&r.cleanup;if(c&&!c.allCleared)toast('档案已删除，但部分残留未清理：'+c.failed.map(f=>f.file).join('、')+'。'+(c.backupRetentionNote||''));else toast('账号档案已删除。'+(c&&c.backupRetentionNote?' '+c.backupRetentionNote:''))},btn)}
async function shutdown(){const btn=document.activeElement;const ctx=summarizeStopContext();const detail=formatStopContextDetail(ctx,'关闭控制台')+'\n若只想停止选课任务并保留控制台页面，请取消并点击“全部停止”。';if(!(await confirmAction({title:'结束全部运行并关闭控制台',message:'将停止所有账号脚本并关闭本地控制台，确定继续吗？',detail,confirmText:'确认关闭控制台',danger:true})))return;return runOperation('正在停止全部任务并关闭控制台，请稍候…',async()=>{let r;try{r=await api('/api/shutdown','POST')}catch(err){await load().catch(()=>{});const mp=document.getElementById('monitor-panel');if(mp&&mp.open&&typeof updateRuntime==='function')updateRuntime().catch(()=>{});const d=err&&err.data;const extra=summaryLedgerStopHint(d)+(d&&d.pendingProfilesCount?'；另有 '+d.pendingProfilesCount+' 个待确认任务请核实教务':'');if(extra)throw new Error((err&&err.message?err.message:'部分账号停止未确认。')+extra);throw err}if(typeof runtimePollTimer!=='undefined'&&runtimePollTimer){clearInterval(runtimePollTimer);runtimePollTimer=0}if(typeof scheduleCountdownTimer!=='undefined'&&scheduleCountdownTimer){clearInterval(scheduleCountdownTimer);scheduleCountdownTimer=0}if(typeof renderSchedule!=='undefined')renderSchedule._statusKey='';if(typeof autoLogProfiles!=='undefined'&&autoLogProfiles.clear)autoLogProfiles.clear();if(typeof pauseAllLogAutoTimers==='function')pauseAllLogAutoTimers();const leftMain=r&&typeof r.mainScheduleEnabled==='boolean'?r.mainScheduleEnabled:ctx.mainEnabled;const leftBatches=r&&typeof r.activeBatchesCount==='number'?r.activeBatchesCount:ctx.activeBatches.length;const leftPendCount=r&&typeof r.pendingProfilesCount==='number'?r.pendingProfilesCount:ctx.pending.length;const leftPlans=(leftMain||leftBatches)?('<p class="warn">提示：未自动取消'+(leftMain?'已启用的主定时':'')+(leftMain&&leftBatches?'及':'')+(leftBatches?(' '+leftBatches+' 个有效独立批次'):'')+'，下次重新打开控制台时仍需核对。</p>'):'';const leftPend=leftPendCount?'<p class="warn">提示：关闭前存在 '+leftPendCount+' 个“提交待确认”账号，请到教务系统核实最终课表。</p>':'';const ledWarn=summaryLedgerStopHint(r)?('<p class="warn">提示'+esc(summaryLedgerStopHint(r))+'，下次打开请核实。</p>'):'';document.body.innerHTML='<main><h1>控制台已关闭</h1><p class="note">所有由本控制台启动的账号脚本均已停止。停止与关闭无法撤回已发出的网络请求。下次双击 launch-dashboard.vbs 即可重新打开。</p>'+leftPlans+leftPend+ledWarn+'</main>'},btn)}
const autoLogProfiles=new Set(),logAutoTimers=new Map(),logFetchInFlight=new Map();
function fetchProfileLog(id,autoScroll){
  if(!id)return Promise.resolve(null);
  const existing=logFetchInFlight.get(id);
  if(existing)return existing;
  const req=(async()=>{
    try{
      const j=await api('/api/profiles/'+id+'/logs');
      const el=document.querySelector('#log-'+id);
      if(el){
        el.textContent=j.logs||'暂无日志';
        el.dataset.loaded='1';
        if(autoScroll)el.scrollTop=el.scrollHeight;
      }
      return j.logs||'';
    }finally{
      if(logFetchInFlight.get(id)===req)logFetchInFlight.delete(id);
    }
  })();
  logFetchInFlight.set(id,req);
  return req;
}
function startLogAutoRefresh(id){
  if(!id)return;
  if(!expandedProfiles.has(id)){stopLogAutoRefresh(id);return}
  autoLogProfiles.add(id);
  const cb=document.querySelector('[data-log-auto="'+id+'"]');
  if(cb)cb.checked=true;
  clearInterval(logAutoTimers.get(id));
  if(document.hidden){logAutoTimers.delete(id);return}
  fetchProfileLog(id,true).catch(()=>{});
  const timer=setInterval(()=>{
    if(document.hidden)return;
    if(!autoLogProfiles.has(id)||!expandedProfiles.has(id)){stopLogAutoRefresh(id);return}
    fetchProfileLog(id,true).catch(()=>{});
  },2500);
  logAutoTimers.set(id,timer);
}
function pauseAllLogAutoTimers(){for(const t of logAutoTimers.values())clearInterval(t);logAutoTimers.clear()}
function resumeAllLogAutoTimers(){
  if(document.hidden)return;
  for(const id of [...autoLogProfiles]){
    if(expandedProfiles.has(id))startLogAutoRefresh(id);
    else stopLogAutoRefresh(id);
  }
}
function stopLogAutoRefresh(id){
  if(!id)return;
  autoLogProfiles.delete(id);
  const timer=logAutoTimers.get(id);
  if(timer){clearInterval(timer);logAutoTimers.delete(id)}
  const cb=document.querySelector('[data-log-auto="'+id+'"]');
  if(cb)cb.checked=false;
}
async function copyProfileLog(id){
  try{
    const el=document.querySelector('#log-'+id);
    let text='';
    if(el&&el.dataset.loaded==='1')text=el.textContent||'';
    else text=await fetchProfileLog(id,false)||'';
    if(!text){toast('暂无可复制的日志。');return}
    if(navigator&&navigator.clipboard&&typeof navigator.clipboard.writeText==='function'){
      await navigator.clipboard.writeText(text);
    }else{
      const ta=document.createElement('textarea');
      ta.value=text;
      if(ta.setAttribute)ta.setAttribute('readonly','');
      ta.className='sr-copy-buffer';
      document.body.appendChild(ta);
      if(ta.select)ta.select();
      const ok=typeof document.execCommand==='function'&&document.execCommand('copy');
      if(typeof ta.remove==='function')ta.remove();
      else if(ta.parentNode&&ta.parentNode.removeChild)ta.parentNode.removeChild(ta);
      if(!ok)throw new Error('浏览器不支持自动复制');
    }
    toast('已复制该账号日志。');
  }catch(err){
    toast(err&&err.message?('复制失败：'+err.message):'复制日志失败，请手动选中复制。');
  }
}
async function showlog(id){return runOperation('正在读取该账户日志，请稍候…',async()=>{await fetchProfileLog(id,false)})}
let lastLedgerSafetyKey='';
async function showLedger(id){return runOperation('正在读取提交对账记录…',async()=>{const data=await api('/api/profiles/'+id+'/ledger');const opText=op=>op==='drop'?'退选':'选课';const stMap={prepared:'准备提交',unknown:'结果待确认',confirmed:'已确认',failed:'已失败',aborted:'已中止'};const integrity=data.integrity||{ok:true,status:'ok',corruptedLines:[]};const unattr=Array.isArray(data.unattributed)?data.unattributed:[];const foreign=data.unverifiedForeignSummary||{pendingCount:0};const crossSiteUnattrCount=Number(data.unattributedCrossSiteCount)||unattr.filter(r=>r&&r.crossSiteBlocked&&(r.status==='unknown'||r.status==='prepared')).length;const badHtml=!integrity.ok?('<div class="dialog-detail danger my-10"><strong>台账异常：</strong>'+esc(integrity.error||integrity.status)+(integrity.corruptedLines&&integrity.corruptedLines.length?('（坏行号：'+esc(integrity.corruptedLines.slice(0,8).map(c=>c.lineNumber).join('、'))+'）'):'')+'<div class="mt-8-top"><button type="button" class="danger" data-recover-ledger="'+esc(id)+'">人工核实后备份原件并恢复可读记录</button></div></div>'):'';const foreignTotal=foreign.pendingCount+crossSiteUnattrCount;const foreignHtml=foreignTotal>0?('<div class="dialog-detail warn my-10"><strong>待核实提醒：</strong>当前运行目录存在 '+(foreign.pendingCount>0?(esc(foreign.pendingCount)+' 条其他或未验证归属身份的未决记录'):'')+(foreign.pendingCount>0&&crossSiteUnattrCount>0?'，以及 ':'')+(crossSiteUnattrCount>0?(esc(crossSiteUnattrCount)+' 条跨站无账号标识记录'):'')+'（未自动认领）。核实后可先备份完整原件再隔离。 <button type="button" class="secondary" data-isolate-ledger="'+esc(id)+'">备份原件并隔离非本账号记录</button></div>'):'';const unattrRows=unattr.map(r=>{const act=(r.status==='unknown'||r.status==='prepared')?((r.crossSiteBlocked||r.canResolveUnattributed===false)?'<small>跨站记录，请先备份并隔离</small>':'<button class="secondary" type="button" data-unattr-id="'+esc(r.id)+'" data-unattr-st="confirmed">人工结案:已发生</button> <button class="secondary" type="button" data-unattr-id="'+esc(r.id)+'" data-unattr-st="failed">人工结案:未发生</button>'):'-';return '<tr><td>'+esc(new Date(r.ts).toLocaleString())+'</td><td>'+esc(opText(r.op))+'</td><td>'+esc(r.jxbKey)+'</td><td>'+esc(stMap[r.status]||r.status)+'</td><td>'+esc(r.reason||'无账号标识')+'</td><td>'+act+'</td></tr>'}).join('');const unattrHtml=unattr.length?('<div class="dialog-detail warn my-10"><strong>无账号标识记录（只读待核实，共 '+unattr.length+' 条）：</strong>不能按当前账号直接修改或认领。请在学校教务确认后单独结案（不会回填当前账号哈希）。<table class="report-table"><thead><tr><th>时间</th><th>操作</th><th>教学班</th><th>状态</th><th>说明</th><th>审计结案</th></tr></thead><tbody>'+unattrRows+'</tbody></table></div>'):'';const rows=(data.records||[]).slice().reverse().map(r=>{const actions=r.status==='unknown'?(r.op==='drop'?'<button class="secondary" type="button" data-res-id="'+esc(r.id)+'" data-res-st="confirmed">标为已退选</button> <button class="secondary" type="button" data-res-id="'+esc(r.id)+'" data-res-st="failed">标为退选失败</button>':'<button class="secondary" type="button" data-res-id="'+esc(r.id)+'" data-res-st="confirmed">标为已选中</button> <button class="secondary" type="button" data-res-id="'+esc(r.id)+'" data-res-st="failed">标为未选中</button>'):'-';return '<tr><td>'+esc(new Date(r.ts).toLocaleString())+'</td><td>'+esc(opText(r.op))+'</td><td>'+esc(r.jxbKey)+'</td><td>'+esc(stMap[r.status]||r.status)+'</td><td>'+esc(r.reason||'')+'</td><td>'+actions+'</td></tr>'}).join('')||'<tr><td colspan="6">暂无提交记录</td></tr>';const {host}=openModal('<div class="report-modal" role="dialog" aria-modal="true"><section class="report-panel"><div class="report-head"><h2>提交记录与人工复核</h2><button class="secondary report-close" type="button">关闭</button></div>'+badHtml+foreignHtml+unattrHtml+'<p><small>未决选课：'+(data.pending.pendingSelects||[]).length+' 条 · 未决退选：'+(data.pending.pendingDrops||[]).length+' 条（按每次提交尝试聚合展示最终状态；仅保存最少必要标识，不含密码、Cookie 或完整请求）</small></p><table class="report-table"><thead><tr><th>时间</th><th>操作</th><th>教学班</th><th>状态</th><th>说明</th><th>人工复核</th></tr></thead><tbody>'+rows+'</tbody></table></section></div>');const recBtn=host.querySelector('[data-recover-ledger]');if(recBtn)recBtn.addEventListener('click',async()=>{const ok=await confirmAction({title:'人工核实并恢复台账',message:'确认已在学校教务系统核对所有选退课结果？',detail:'程序会把当前损坏的原文件完整备份为 .corrupt-*.bak，仅保留可读合法记录（所有待确认记录均保留），不会自动重放未知操作。',confirmText:'确认备份并恢复',danger:true});if(!ok)return;await runOperation('正在备份原件并恢复可读记录…',async()=>{const r=await api('/api/profiles/'+id+'/ledger/recover','POST',{confirmedManualReview:true});toast('已备份原件并保留 '+r.preservedRecords+' 条可读记录。');await load();await showLedger(id)},recBtn)});const isoBtn=host.querySelector('[data-isolate-ledger]');if(isoBtn)isoBtn.addEventListener('click',async()=>{const ok=await confirmAction({title:'备份原件并隔离非本账号记录',message:'确认已在教务系统核对并留存证据？',detail:'完整原文件将备份为 .archive-*.bak（不丢弃任何历史证据），随后当前台账仅保留可证明属于本账号的记录。',confirmText:'确认备份并隔离',danger:true});if(!ok)return;await runOperation('正在备份原件并隔离记录…',async()=>{const r=await api('/api/profiles/'+id+'/ledger/recover','POST',{confirmedManualReview:true,isolateNonOwned:true});toast('已备份原件，保留本账号 '+r.preservedRecords+' 条，隔离 '+r.archivedNonOwned+' 条。');await load();await showLedger(id)},isoBtn)});host.querySelectorAll('[data-unattr-id]').forEach(btn=>btn.addEventListener('click',async()=>{if(btn.disabled)return;const ok=await confirmAction({title:'审计结案无账号标识记录',message:'该记录无账号标识，确认已在学校教务系统人工核实其最终结果？',detail:'此操作仅作审计结案（不会将该记录归属或回填至当前账号）。记录 ID '+btn.dataset.unattrId,confirmText:'确认结案',danger:true});if(!ok)return;await runOperation('正在结案无标识记录…',async()=>{await api('/api/profiles/'+id+'/ledger/resolve-unattributed','POST',{id:btn.dataset.unattrId,status:btn.dataset.unattrSt,confirmedManualReview:true,confirmUnattributed:true});toast('已完成审计结案（未回填账号标识）。');await load();await showLedger(id)},btn)}));host.querySelectorAll('[data-res-id]').forEach(btn=>btn.addEventListener('click',async()=>{if(btn.disabled)return;const prof=lastProfilesById.get(id);const label=prof&&prof.name?prof.name:id;const ok=await confirmAction({title:'人工复核提交结果',message:'请确认已在教务系统核对“'+label+'”的实际选/退课结果，确定更新该记录状态？',detail:'目标状态：'+(btn.textContent||btn.dataset.resSt)+' · 记录 ID '+btn.dataset.resId,confirmText:'确认更新',danger:true});if(!ok)return;await runOperation('正在更新复核状态…',async()=>{await api('/api/profiles/'+id+'/ledger/resolve','POST',{id:btn.dataset.resId,status:btn.dataset.resSt});toast('已更新复核状态。');await showLedger(id)},btn)}))})}
let scheduleDirty=false, runtimeBusy=false, scheduleVersion=0, lastScheduleData=null;
const card=document.querySelector('#schedule-card');
for(const event of ['change','input'])card.addEventListener(event,e=>{if(e&&e.target&&e.target.closest&&e.target.closest('[data-panel="schedule-batches"]')){if(typeof refreshSchedulePreview==='function')refreshSchedulePreview();return}scheduleDirty=true;scheduleVersion++;if(typeof refreshSchedulePreview==='function')refreshSchedulePreview()});
function maintenanceLabel(p){
  const check=p.sessionCheck;
  return check?'定时保活：'+check.status+' · '+scheduleLocalTime(check.time):'';
}
const verificationNames=new Map(), warned=new Set();
const desktopButton=document.getElementById('verification-notify');
if('Notification' in window && Notification.permission==='default'){
  desktopButton.hidden=false;
  desktopButton.onclick=async()=>{
    const result=await Notification.requestPermission();
    desktopButton.hidden=result!=='default';
    if(result==='granted')warned.clear();
    toast(result==='granted'?'已开启桌面验证提醒':'仍会在控制台显示验证提醒');
  };
}
let lastVerificationKey='';
function showVerificationQueue(profiles){
  const pending=profiles.filter(p=>p.verifying&&!p.verifyingAuto);
  const ids=new Set(pending.map(p=>p.id));
  for(const id of warned)if(!ids.has(id))warned.delete(id);
  const notice=document.getElementById('verification-notice');
  notice.hidden=!pending.length;
  if(!pending.length){if(lastVerificationKey){notice.textContent='';lastVerificationKey=''}return}
  const label=p=>verificationNames.get(p.id)||p.id;
  const vKey=pending.map(p=>p.id+'\0'+label(p)).join('\1');
  if(vKey!==lastVerificationKey){
    lastVerificationKey=vKey;
    const chips=pending.map(p=>'<button type="button" class="verify-jump-chip" data-jump-profile="'+esc(p.id)+'">'+esc(label(p))+'</button>').join('');
    notice.innerHTML='<span>等待人工验证（'+pending.length+'）</span><span class="verify-jump-list">'+chips+'</span><span>请在对应教务窗口完成验证，若未自动恢复请点一次查询。</span>';
  }
  for(const p of pending){
    if(warned.has(p.id))continue;
    warned.add(p.id);
    if('Notification' in window && Notification.permission==='granted'){
      try{new Notification('教务页面需要人工验证',{body:label(p)+' 已暂停，请处理验证窗口',tag:'verify-'+p.id})}catch{}
    }
  }
}
function renderProtection(box,p){
  const status=box.querySelector('.status');
  status.classList.toggle('verifying',!!p.verifying);
  status.classList.toggle('protected',!!p.protectedAt);
  let button=status.querySelector('[data-clear-protection]');
  if (!p.protectedAt){if(button)button.remove();return true}
  if(!button){
    button=document.createElement('button');
    button.type='button';
    button.className='secondary';
    button.dataset.clearProtection='';
    status.appendChild(button);
  }
  if(button.dataset.clearing==='1'||button.getAttribute('aria-busy')==='true')return false;
  button.disabled=!!(p.running||p.scheduled);
  button.textContent=p.running?'正在停止…':(p.scheduled?'排队中…':'解除保护');
  button.onclick=async()=>{
    if(button.dataset.clearing==='1')return;
    button.dataset.clearing='1';
    let ok=false;
    try{
      ok=await confirmAction({title:'解除账号保护',message:'确定解除“'+(verificationNames.get(p.id)||p.name||p.id)+'”的保护暂停吗？',detail:(p.phase||'')+'\n请先核对账号状态和已选课表。解除只对本账号生效，不会立即启动，后续定时任务仍可启动。',confirmText:'确认解除保护',danger:true});
    }catch{ok=false}
    if(!ok){if(button.isConnected){delete button.dataset.clearing}return}
    return runOperation('正在解除保护…',async()=>{
      try{
        await api('/api/profiles/'+p.id+'/clear-protection','POST',{at:p.protectedAt});
        await load();
        toast('已解除本账号保护，未启动。');
      }finally{
        if(button.isConnected){delete button.dataset.clearing}
      }
    },button);
  };
  return true;
}
function phaseLabel(p){
  const mode=p.effectiveDryRun===undefined?'':(p.effectiveDryRun?'干跑 · ':'实跑 · ');
  return '● '+mode+(p.phase||'未运行');
}
async function updateRuntime(){
  if(runtimeBusy)return;
  runtimeBusy=true;
  const version=scheduleVersion;
  try{
    const data=await api('/api/runtime');
    if(typeof data.serverTime==='number'&&typeof setScheduleClockOffset==='function')setScheduleClockOffset(data.serverTime-Date.now());
    if(typeof syncBatchProgress==='function')syncBatchProgress(data.batchProgress);
    if(typeof renderSafetyBanner==='function')renderSafetyBanner(data.safety);
    showVerificationQueue(data.profiles);
    if(version===scheduleVersion)renderSchedule(data.schedule,scheduleDirty);
    renderMonitorCenter(data,false);
    let filterDirty=false;
    let configDrifted=false;
    for(const p of data.profiles){
      let ref=cardDomCache.get(p.id);
      if(!ref||!ref.box.isConnected){
        const box=document.querySelector('[data-id="'+p.id+'"]');
        if(!box)continue;
        ref={box,primary:box.querySelector('.status-primary'),summaryPhase:box.querySelector('[data-summary-phase]'),status:box.querySelector('.status'),sessionCheck:box.querySelector('[data-session-check]'),selectionStatus:box.querySelector('[data-selection-status]'),toggleBtn:box.querySelector('[data-toggle-run]')};
        cardDomCache.set(p.id,ref);
        cardRuntimeSnap.delete(p.id);
        filterDirty=true;
      }
      const prevProf=lastProfilesById.get(p.id);
      const prevCfgHash=prevProf?prevProf.confirmConfigHash:'';
      if(prevProf&&p.configHash&&prevCfgHash&&p.configHash!==prevCfgHash){
        if(!dirtyProfiles.has(p.id)&&!autoSaveTimers.has(p.id)&&!autoSaveRequests.has(p.id)&&!getCardUnappliedReasons(p.id).length){
          configDrifted=true;
        }else if(typeof toast==='function'){
          toast('注意：账号“'+(prevProf.name||p.id)+'”的配置已在其他页面更新，请刷新核对后再启动。');
        }
      }
      const prevActive=prevProf?isProfileActive(prevProf):null;
      const prevIssue=prevProf?isProfileIssue(prevProf):null;
      const prevReady=prevProf?prevProf.readiness:null;
      const prevTarget=prevProf?prevProf.targetSummary:null;
      if(prevProf){
        Object.assign(prevProf,p);
        if(!('effectiveDryRun' in p))delete prevProf.effectiveDryRun;
        if((prevProf.readiness!==prevReady||prevProf.targetSummary!==prevTarget)&&typeof profileHayCache!=='undefined')profileHayCache.delete(prevProf);
      }
      const snap=cardRuntimeSnap.get(p.id);
      if(!snap||!prevProf||isProfileActive(prevProf)!==prevActive||isProfileIssue(prevProf)!==prevIssue||prevProf.readiness!==prevReady||prevProf.targetSummary!==prevTarget)filterDirty=true;
      const phaseText=phaseLabel(p);
      const sumPhaseCls=summaryPhaseClass(p);
      const statusCls='status '+(p.running?'run':'stop');
      const protKey=(p.verifying?'1':'0')+'|'+(p.protectedAt||'')+'|'+(p.running?'1':'0')+'|'+(p.scheduled?'1':'0')+'|'+(p.phase||'');
      const activeKey=isProfileActive(p)?'1':'0';
      const maintText=maintenanceLabel(p);
      const selText='选课：'+p.selectionStatus;
      if(!snap||snap.phaseText!==phaseText){
        ref.primary.textContent=phaseText;
        if(ref.summaryPhase)ref.summaryPhase.textContent=phaseText;
      }
      if(ref.summaryPhase&&(!snap||snap.sumPhaseCls!==sumPhaseCls))ref.summaryPhase.className=sumPhaseCls;
      let nextProtKey=snap?snap.protKey:'';
      if(!snap||snap.statusCls!==statusCls||snap.protKey!==protKey){
        ref.status.className=statusCls;
        const applied=renderProtection(ref.box,p);
        if(applied!==false)nextProtKey=protKey;
      }
      if(!snap||snap.activeKey!==activeKey)syncToggleRunButton(ref.box,p);
      if(!snap||snap.maintText!==maintText)ref.sessionCheck.textContent=maintText;
      if(!snap||snap.selText!==selText)ref.selectionStatus.textContent=selText;
      cardRuntimeSnap.set(p.id,{phaseText,sumPhaseCls,statusCls,protKey:nextProtKey,activeKey,maintText,selText});
    }
    if(filterDirty)applyProfileFilter();
    if(configDrifted&&!runtimeBusyReload){
      runtimeBusyReload=true;
      Promise.resolve(load()).finally(()=>{runtimeBusyReload=false});
    }
  }catch(e){
    const isCorrupt=(e&&e.code==='DATA_CORRUPTED')||/profiles.json.bak|档案数据文件/.test(e&&e.message||'');
    const statusEl=document.querySelector('#schedule-status');if(statusEl)statusEl.textContent=isCorrupt?('档案数据文件损坏：'+(e.message||'请检查并从 profiles.json.bak 恢复')):'无法刷新运行状态，请确认控制台仍在运行';
    renderSchedule._statusKey='';
    if(typeof syncScheduleCountdownTimer==='function')syncScheduleCountdownTimer();
    renderMonitorCenter(null,true);
  }finally{runtimeBusy=false}
}
let runtimeBusyReload=false;
let lastSafetyKey='';
function renderSafetyBanner(safety){
  const el=document.querySelector('#safety-notice');
  if(!el)return;
  const s=safety&&typeof safety==='object'?safety:null;
  const hasProt=Boolean(s&&s.protection);
  const hasWriteFail=Boolean(s&&s.protectionWriteFailure);
  const hasSched=Boolean(s&&s.schedule);
  const ledIssues=s&&Array.isArray(s.ledgerIssues)?s.ledgerIssues:[];
  if(!hasProt&&!hasWriteFail&&!hasSched&&!ledIssues.length){
    el.hidden=true;
    if(lastSafetyKey){el.innerHTML='';lastSafetyKey=''}
    return;
  }
  const key=JSON.stringify({p:s.protection,w:s.protectionWriteFailure,sc:s.schedule,l:ledIssues});
  if(key===lastSafetyKey)return;
  lastSafetyKey=key;
  const parts=[];
  if(hasProt)parts.push('<div><strong>保护文件异常：</strong>'+esc(s.protection.message)+'</div>');
  if(hasWriteFail)parts.push('<div><strong>保护写入失败（持续告警）：</strong>'+esc(s.protectionWriteFailure.message)+'</div>');
  if(hasSched)parts.push('<div><strong>定时文件异常：</strong>'+esc(s.schedule.message)+'</div>');
  if(ledIssues.length)parts.push('<div><strong>提交台账异常/未知退课：</strong>'+esc(ledIssues.map(x=>x.name+'（'+x.message+'）').join('；'))+'</div>');
  if(s.guidance)parts.push('<small>'+esc(s.guidance)+'</small>');
  const btns=[];
  if(hasProt||hasWriteFail)btns.push('<button type="button" class="danger" data-safety-action="resolve-protection">'+(hasProt?'人工核实后备份原件并恢复保护文件':'重试写入保护状态')+'</button>');
  if(hasSched)btns.push('<button type="button" class="danger" data-safety-action="resolve-schedule">人工核实后备份原件并重置定时文件</button>');
  if(btns.length)parts.push('<div class="safety-banner-actions">'+btns.join('')+'</div>');
  el.innerHTML=parts.join('');
  el.hidden=false;
  el.querySelectorAll('[data-safety-action]').forEach(btn=>btn.addEventListener('click',async()=>{
    const act=btn.dataset.safetyAction;
    if(act==='resolve-protection'){
      const title=hasProt?'人工核实并恢复保护文件':'重试写入保护状态';
      const detail=hasProt?'原损坏文件将完整备份为 .corrupt-*.bak，所有可读的已有保护暂停记录会被保留，仅在恢复写盘成功后解除全局阻断。':'将重新尝试把当前内存中的保护记录写入 protection.json，成功后才解除全局阻断。';
      const ok=await confirmAction({title,message:hasProt?'确认已核对 protection.json 原件内容与学校已选课表？':'确认磁盘权限与空间已恢复，现在重试写入保护状态？',detail,confirmText:hasProt?'确认备份并恢复':'确认重试写入',danger:true});
      if(!ok)return;
      await runOperation(hasProt?'正在备份原件并恢复保护状态…':'正在重试写入保护状态…',async()=>{
        const r=await api('/api/safety/resolve-protection','POST',{confirmedManualReview:true,...(s.protection&&s.protection.detectedAt?{detectedAt:s.protection.detectedAt}:{})});
        renderSafetyBanner(r.safety);
        await load();
        toast(hasProt?('已备份原件并保留 '+r.preservedHoldCount+' 条可读保护记录。'):('保护状态已重新写入（共 '+r.preservedHoldCount+' 条记录）。'));
      },btn);
    }else if(act==='resolve-schedule'){
      const ok=await confirmAction({title:'人工核实并重置定时文件',message:'确认已备份并核对 schedule.json 异常原因？',detail:'原损坏文件将完整备份为 .corrupt-*.bak，并重置为空白未启用定时状态。',confirmText:'确认备份并重置',danger:true});
      if(!ok)return;
      await runOperation('正在备份原件并重置定时文件…',async()=>{
        const r=await api('/api/safety/resolve-schedule','POST',{confirmedManualReview:true,...(s.schedule&&s.schedule.detectedAt?{detectedAt:s.schedule.detectedAt}:{})});
        renderSafetyBanner(r.safety);
        await loadSchedule();
        toast('已备份原件并重置定时状态（当前未启用）。');
      },btn);
    }
  }));
}
function pad2Num(n){return String(n).padStart(2,'0')}
function formatYmd(d){return d.getFullYear()+'-'+pad2Num(d.getMonth()+1)+'-'+pad2Num(d.getDate())}
function formatHm(d){return pad2Num(d.getHours())+':'+pad2Num(d.getMinutes())}
function buildScheduleSummary(input,nowMs){
  const now=Number.isFinite(nowMs)?nowMs:Date.now();
  const at=String(input.at||'09:40').trim()||'09:40';
  const rawDate=String(input.date||'').trim();
  const leadMinRaw=input.leadMin===''||input.leadMin===undefined||input.leadMin===null?5:Number(input.leadMin);
  const leadMin=Number.isFinite(leadMinRaw)?Math.max(0,Math.min(120,leadMinRaw)):5;
  const parts=/^(\d{2}):(\d{2})$/.exec(at)||['09:40','09','40'];
  let targetDate;
  let inferredDate=false;
  if(/^\d{4}-\d{2}-\d{2}$/.test(rawDate)){
    const [y,m,d]=rawDate.split('-').map(Number);
    targetDate=new Date(y,m-1,d,Number(parts[1]),Number(parts[2]),0,0);
  }else{
    inferredDate=true;
    targetDate=new Date(now);
    targetDate.setHours(Number(parts[1]),Number(parts[2]),0,0);
    if(targetDate.getTime()<=now)targetDate.setDate(targetDate.getDate()+1);
  }
  const fireDate=new Date(targetDate.getTime()-leadMin*60000);
  const earliestIso=input.earliestSubmitAt?String(input.earliestSubmitAt):'';
  const stopIso=input.stopAt?String(input.stopAt):'';
  const earliestText=earliestIso
    ?(scheduleLocalTime(earliestIso)+'（此前仅只读查询）')
    :('未设下限（预计 '+formatHm(fireDate)+' 启动后即可提交）');
  const stopText=stopIso?scheduleLocalTime(stopIso):'未设置（超过目标时间 60 秒后判为错过，不自动顺延）';
  const mode=input.mode||'all';
  const picked=Array.isArray(input.profileIds)?input.profileIds:[];
  const allProfs=[...lastProfilesById.values()];
  const scoped=mode==='selected'?allProfs.filter(p=>picked.includes(p.id)):(mode==='ready'?allProfs.filter(p=>p.readiness==='可启动'):allProfs);
  const scopeLabel=mode==='selected'?('指定 '+picked.length+' 个档案'):(mode==='ready'?'仅已准备账户':'全部有效档案');
  const names=scoped.slice(0,5).map(p=>p.name||p.id).join('、')+(scoped.length>5?' 等':'');
  const lines=[
    '执行日期：'+formatYmd(targetDate)+(inferredDate?'（留空日期，按最近一次推算）':''),
    '目标时间：'+at+' · 提前启动：'+leadMin+' 分钟 · 预计启动：'+formatYmd(fireDate)+' '+formatHm(fireDate),
    '最早可提交：'+earliestText,
    '最晚停止：'+stopText,
    '模式：'+(input.dryRun?'干跑（只读）':'实跑（可能真实提交）')+' · 范围：'+scopeLabel+'（当前命中 '+scoped.length+' 个'+(names?'：'+names:'')+'）',
    '动态提醒：启动前新增或修改档案可能改变“全部/已准备”范围。',
    input.dryRun?'接管提醒：定时干跑不会覆盖正在运行的实跑任务。':'接管风险：定时实跑将接管范围内正在干跑或排队的干跑任务，并使用已保存的目标。'
  ];
  return {
    actualDate:formatYmd(targetDate),
    targetTime:at,
    leadMin,
    expectedStartText:formatYmd(fireDate)+' '+formatHm(fireDate),
    expectedStartHm:formatHm(fireDate),
    earliestText,
    stopText,
    scopeLabel,
    matchedCount:scoped.length,
    lines,
    text:lines.join('\n')
  };
}
function refreshSchedulePreview(){
  const host=document.querySelector('#schedule-preview');
  if(!host)return;
  const mode=(document.querySelector('#schedule-mode')||{}).value||'all';
  const sum=buildScheduleSummary({
    date:(document.querySelector('#schedule-date')||{}).value||'',
    at:(document.querySelector('#schedule-at')||{}).value||'09:40',
    leadMin:(document.querySelector('#schedule-lead')||{}).value,
    mode,
    profileIds:mode==='selected'?selectedScheduleIds():[],
    dryRun:Boolean((document.querySelector('#schedule-dry-run')||{}).checked),
    earliestSubmitAt:fromLocalInputValue((document.querySelector('#schedule-earliest')||{}).value||''),
    stopAt:fromLocalInputValue((document.querySelector('#schedule-stop')||{}).value||'')
  });
  host.innerHTML='<strong>主定时执行预览：</strong>'+esc(sum.actualDate)+' 目标 '+esc(sum.targetTime)+' · 提前 '+esc(sum.leadMin)+' 分钟 · 预计启动 <strong>'+esc(sum.expectedStartHm)+'</strong> · 最早可提交：<span class="'+(fromLocalInputValue((document.querySelector('#schedule-earliest')||{}).value||'')?'':'warn-inline')+'">'+esc(sum.earliestText)+'</span> · 范围：'+esc(sum.scopeLabel)+'（当前 '+sum.matchedCount+' 个）';
  const batchHost=document.querySelector('#batch-preview');
  if(batchHost){
    const bEarliest=fromLocalInputValue((document.querySelector('#schedule-earliest')||{}).value||'');
    const bSum=buildScheduleSummary({
      date:(document.querySelector('#batch-date')||{}).value||'',
      at:(document.querySelector('#batch-at')||{}).value||'09:40',
      leadMin:(document.querySelector('#batch-lead')||{}).value,
      mode,
      profileIds:mode==='selected'?selectedScheduleIds():[],
      dryRun:Boolean((document.querySelector('#batch-dry-run')||{}).checked),
      earliestSubmitAt:bEarliest,
      stopAt:fromLocalInputValue((document.querySelector('#schedule-stop')||{}).value||'')
    });
    const bCrossDayWarn=bEarliest&&bSum.actualDate&&formatYmd(new Date(bEarliest))<bSum.actualDate?' <span class="warn-inline">⚠ 共用“最早允许提交”早于批次日期，当日启动后将立即允许提交！</span>':'';
  batchHost.innerHTML='<strong>新批次预览（共用上方范围与高级时间窗）：</strong>'+esc(bSum.actualDate)+' 目标 '+esc(bSum.targetTime)+' · 提前 '+esc(bSum.leadMin)+' 分钟 · 预计启动 <strong>'+esc(bSum.expectedStartHm)+'</strong> · 最早可提交：<span class="'+(bEarliest?'':'warn-inline')+'">'+esc(bSum.earliestText)+'</span> · 范围：'+esc(bSum.scopeLabel)+'（当前 '+bSum.matchedCount+' 个）'+bCrossDayWarn;
  }
}
const dashboardReady=load();
dashboardReady.finally(()=>loadSchedule().finally(()=>{if(typeof refreshSchedulePreview==='function')refreshSchedulePreview()}));
let runtimePollTimer=setInterval(()=>{if(!document.hidden)updateRuntime()},2000);
function scheduleLocalTime(iso){if(!iso)return '';const d=new Date(iso);return Number.isNaN(d.getTime())?'':d.toLocaleString('zh-CN',{hour12:false})}
function formatScheduleCountdown(ms){
  const totalSec=Math.max(0,Math.ceil(ms/1000));
  const pad=n=>String(n).padStart(2,'0');
  const days=Math.floor(totalSec/86400);
  const hours=Math.floor((totalSec%86400)/3600);
  const mins=Math.floor((totalSec%3600)/60);
  const secs=totalSec%60;
  if(days>0)return days+'天 '+pad(hours)+':'+pad(mins)+':'+pad(secs);
  if(hours>0)return pad(hours)+':'+pad(mins)+':'+pad(secs);
  return pad(mins)+':'+pad(secs);
}
function formatScheduleStatusText(baseText,nextFireMs){
  if(!Number.isFinite(nextFireMs))return baseText;
  const offset=typeof scheduleClockOffsetMs==='number'?scheduleClockOffsetMs:0;
  const remain=nextFireMs-(Date.now()+offset);
  return baseText+(remain>0?(' · 距自动启动还剩 '+formatScheduleCountdown(remain)):' · 即将自动启动');
}
function toLocalInputValue(iso){if(!iso)return '';const d=new Date(iso);if(Number.isNaN(d.getTime()))return '';const pad=n=>String(n).padStart(2,'0');return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+'T'+pad(d.getHours())+':'+pad(d.getMinutes())}
function fromLocalInputValue(val){if(!val)return '';const d=new Date(val);return Number.isNaN(d.getTime())?'':d.toISOString()}
function selectedScheduleIds(){return [...document.querySelectorAll('#schedule-selected-profiles input[type=checkbox]:checked')].map(x=>x.value)}
function toggleScheduleModePicker(){
  const sel=document.querySelector('#schedule-mode'),box=document.querySelector('#schedule-selected-profiles');
  if(!sel||!box)return;
  const hidden=sel.value!=='selected';
  box.hidden=hidden;
  for(const input of box.querySelectorAll('input[type=checkbox]')){
    if(input.disabled!==hidden)input.disabled=hidden;
  }
}
function renderProfilePickers(ps){
  const list=Array.isArray(ps)?ps:[...lastProfilesById.values()];
  const pKey=list.map(p=>p.id+'\0'+(p.name||'')).join('\1');
  if(pKey===lastPickersKey)return;
  lastPickersKey=pKey;
  const schedBox=document.querySelector('#schedule-selected-profiles');
  if(schedBox){
    const existingCbs=schedBox.querySelectorAll('input[type=checkbox]');
    const prev=new Set(existingCbs.length?selectedScheduleIds():((!scheduleDirty&&lastScheduleData&&Array.isArray(lastScheduleData.profileIds))?lastScheduleData.profileIds:[]));
    schedBox.innerHTML=list.map(p=>'<label><input type="checkbox" value="'+esc(p.id)+'"'+(prev.has(p.id)?' checked':'')+'> '+esc(p.name)+'</label>').join('')||'<small>暂无档案</small>';
  }
  const grpBox=document.querySelector('#group-member-picker');
  if(grpBox){
    const prev=new Set([...grpBox.querySelectorAll('input:checked')].map(x=>x.value));
    grpBox.innerHTML=list.map(p=>'<label><input type="checkbox" value="'+esc(p.id)+'"'+(prev.has(p.id)?' checked':'')+'> '+esc(p.name)+'</label>').join('')||'<small>暂无档案</small>';
  }
  toggleScheduleModePicker();
}
function renderSchedule(s,keepInputs){
  if(s&&typeof s==='object')lastScheduleData=s;
  const en=document.querySelector('#schedule-enabled');
  if(!en)return;
  const formKey=[s.enabled?1:0,s.date||'',s.at||'',s.leadSec??'',s.gapSec??'',s.mode||'',s.dryRun!==false?1:0,s.keepAlive===true?1:0,s.earliestSubmitAt||'',s.stopAt||'',Array.isArray(s.profileIds)?s.profileIds.join(','):''].join('\0');
  if(!keepInputs&&(scheduleDirty||renderSchedule._formKey!==formKey)){
    en.checked=!!s.enabled;
    const dateEl=document.querySelector('#schedule-date');
    if(dateEl)dateEl.value=s.date||'';
    document.querySelector('#schedule-at').value=s.at||'09:40';
    document.querySelector('#schedule-lead').value=String(Math.round((Number(s.leadSec)||0)/60*10)/10);
    document.querySelector('#schedule-gap').value=String(s.gapSec||2);
    document.querySelector('#schedule-mode').value=['ready','selected'].includes(s.mode)?s.mode:'all';
    document.querySelector('#schedule-dry-run').checked=s.dryRun!==false;
    document.querySelector('#schedule-keep-alive').checked=s.keepAlive===true;
    const earliestEl=document.querySelector('#schedule-earliest');
    if(earliestEl)earliestEl.value=toLocalInputValue(s.earliestSubmitAt);
    const stopEl=document.querySelector('#schedule-stop');
    if(stopEl)stopEl.value=toLocalInputValue(s.stopAt);
    if(Array.isArray(s.profileIds)){
      const picked=new Set(s.profileIds);
      document.querySelectorAll('#schedule-selected-profiles input[type=checkbox]').forEach(cb=>{cb.checked=picked.has(cb.value)});
    }
    toggleScheduleModePicker();
    scheduleDirty=false;
    renderSchedule._formKey=formKey;
  }
  if(Array.isArray(s.batches)&&document.querySelector('#schedule-batches-list'))renderScheduleBatches(s.batches);
  const statusKey=[keepInputs?1:0,s.enabled?1:0,s.dryRun!==false?1:0,s.nextFireAt||'',s.nextTargetAt||'',s.status||'',s.lastResult||'',s.lastFiredAt||''].join('\0');
  if(renderSchedule._statusKey===statusKey){if(typeof syncScheduleCountdownTimer==='function')syncScheduleCountdownTimer();return}
  renderSchedule._statusKey=statusKey;
  const disBtn=document.querySelector('#schedule-disable-btn');
  if(disBtn){disBtn.hidden=!s.enabled;disBtn.disabled=!s.enabled}
  let text=s.enabled?('已启用：'+scheduleLocalTime(s.nextFireAt)+' 自动'+(s.dryRun!==false?'干跑':'实跑')+'（开抢时间 '+scheduleLocalTime(s.nextTargetAt)+'）'):(s.status==='missed'?('已错过目标时间'+(s.lastResult?'（'+s.lastResult+'）':'（未自动顺延）')):'未启用');if(s.lastFiredAt)text+='；上次执行 '+scheduleLocalTime(s.lastFiredAt)+(s.lastResult?'（'+s.lastResult+'）':'');else if(!s.enabled&&s.status!=='missed'&&s.lastResult)text+='；'+s.lastResult;
  const baseText=(keepInputs?'有未保存的修改，当前生效设置为 ':'')+text;
  const nextFireMs=(s.enabled&&s.nextFireAt)?Date.parse(s.nextFireAt):NaN;
  renderSchedule._baseText=baseText;
  renderSchedule._nextFireMs=nextFireMs;
  document.querySelector('#schedule-status').textContent=formatScheduleStatusText(baseText,nextFireMs);
  if(typeof syncScheduleCountdownTimer==='function')syncScheduleCountdownTimer();
}
let scheduleClockOffsetMs=0,scheduleCountdownTimer=0;
function setScheduleClockOffset(offset){scheduleClockOffsetMs=Number.isFinite(offset)?offset:0}
function refreshScheduleCountdown(){
  if(document.hidden||!renderSchedule._statusKey||!Number.isFinite(renderSchedule._nextFireMs))return;
  const el=document.querySelector('#schedule-status');
  if(!el)return;
  const next=formatScheduleStatusText(renderSchedule._baseText||'',renderSchedule._nextFireMs);
  if(el.textContent!==next)el.textContent=next;
}
function syncScheduleCountdownTimer(){
  const need=!document.hidden&&Boolean(renderSchedule._statusKey)&&Number.isFinite(renderSchedule._nextFireMs);
  if(!need){if(scheduleCountdownTimer){clearInterval(scheduleCountdownTimer);scheduleCountdownTimer=0}return}
  if(!scheduleCountdownTimer)scheduleCountdownTimer=setInterval(refreshScheduleCountdown,1000);
}
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){
    if(scheduleCountdownTimer){clearInterval(scheduleCountdownTimer);scheduleCountdownTimer=0}
    if(typeof pauseAllLogAutoTimers==='function')pauseAllLogAutoTimers();
  }else{
    refreshScheduleCountdown();syncScheduleCountdownTimer();
    if(typeof resumeAllLogAutoTimers==='function')resumeAllLogAutoTimers();
  }
});
function formatBatchScope(b){if(b.mode==='ready')return'仅已准备';if(b.mode==='selected')return'指定 '+((b.profileIds||[]).length)+' 个档案';return'全部'}
function formatBatchWindow(b){
  const parts=[];
  const leadMin=Math.round((Number(b.leadSec)||0)/60*10)/10;
  const tm=/^(\d{2}):(\d{2})$/.exec(String(b.at||''));
  if(tm){
    const d=new Date();
    d.setHours(Number(tm[1]),Number(tm[2]),0,0);
    d.setMinutes(d.getMinutes()-leadMin);
    parts.push('预计 '+pad2Num(d.getHours())+':'+pad2Num(d.getMinutes())+' 启动');
  }
  if(b.earliestSubmitAt)parts.push('最早 '+scheduleLocalTime(b.earliestSubmitAt));
  else parts.push('最早: 未设下限(启动即提交)');
  if(b.stopAt)parts.push('截止 '+scheduleLocalTime(b.stopAt));
  return parts.length?' · '+parts.join(' / '):'';
}
let lastBatchesRenderKey='';
function renderScheduleBatches(batches){
  const list=document.querySelector('#schedule-batches-list');
  if(!list)return;
  const stMap={armed:'已启用待触发',disabled:'已停用',cancelled:'已取消',missed:'已错过',fired:'已触发',failed:'失败'};
  const arr=batches||[];
  const bKey=arr.map(b=>[b.id,b.name,b.date||'',b.at||'',b.dryRun?1:0,b.mode||'',(b.profileIds||[]).length,b.earliestSubmitAt||'',b.stopAt||'',b.status||'',b.enabled?1:0,b.lastResult||''].join('|')).join(';');
  if(bKey===lastBatchesRenderKey)return;
  lastBatchesRenderKey=bKey;
  list.innerHTML=arr.map(b=>'<div class="mini-item"><span><b>'+esc(b.name)+'</b> · '+esc(b.date||'未设日期')+' '+esc(b.at)+' · '+esc(b.dryRun?'干跑':'实跑')+' · '+esc(formatBatchScope(b))+esc(formatBatchWindow(b))+' · '+esc(stMap[b.status]||b.status)+(b.lastResult?' · '+esc(b.lastResult):'')+'</span><span class="actions m-0">'+(b.enabled?'<button class="secondary" type="button" data-batch-action="cancel" data-batch-id="'+esc(b.id)+'">取消</button>':'')+'<button class="danger" type="button" data-batch-action="delete" data-batch-id="'+esc(b.id)+'">删除</button></span></div>').join('')||'<small>暂无多批次定时任务。</small>';
}
const batchListEl=document.querySelector('#schedule-batches-list');
if(batchListEl)batchListEl.addEventListener('click',e=>{const btn=e.target.closest('[data-batch-action]');if(!btn||btn.disabled||btn.hidden)return;if(typeof lastActionButton!=='undefined')lastActionButton=btn;try{const bid=btn.dataset.batchId;if(btn.dataset.batchAction==='cancel')cancelScheduleBatch(bid);else if(btn.dataset.batchAction==='delete')deleteScheduleBatch(bid)}finally{if(typeof lastActionButton!=='undefined')lastActionButton=null}});
async function loadScheduleBatches(){try{const r=await api('/api/schedules');renderScheduleBatches(r.batches||[])}catch(e){toast(e.message||'读取批次失败')}}
function numOrEmpty(sel){const el=document.querySelector(sel);if(!el)return '';const v=String(el.value||'').trim();return v===''?'':Number(v)}
async function createScheduleBatch(){const btn=document.activeElement;const dryRun=document.querySelector('#batch-dry-run').checked;const batchName=document.querySelector('#batch-name').value.trim()||'定时批次';const mode=document.querySelector('#schedule-mode').value;const pickedIds=mode==='selected'?selectedScheduleIds():[];const earliestSubmitAt=fromLocalInputValue(document.querySelector('#schedule-earliest').value);const stopAt=fromLocalInputValue(document.querySelector('#schedule-stop').value);const batchInput={name:batchName,date:document.querySelector('#batch-date').value,at:document.querySelector('#batch-at').value,leadMin:numOrEmpty('#batch-lead'),gapSec:numOrEmpty('#schedule-gap'),mode,profileIds:mode==='selected'?pickedIds:[],dryRun,earliestSubmitAt,stopAt};const summary=buildScheduleSummary(batchInput);let liveGuardSnap=null,liveTargetIds=[],expectedPlanHash='';if(!dryRun){liveTargetIds=getScopeProfileIds(mode==='ready'?'ready':'all',mode==='selected'?pickedIds:null);try{liveGuardSnap=await ensureSavedForLiveRun(liveTargetIds,{actionLabel:'登记实跑批次'})}catch(err){toast(err&&err.message?err.message:'存在未保存修改，无法登记实跑批次。');return}try{const p=await api('/api/execution-plan','POST',{trigger:'schedule',scope:mode==='ready'?'ready':'all',dryRun:false,gapSec:batchInput.gapSec||2,profileIds:mode==='selected'?pickedIds:undefined,earliestSubmitAt:earliestSubmitAt||null,stopAt:stopAt||null});expectedPlanHash=p&&p.planHash||'';if(!expectedPlanHash)throw new Error('未获取到有效校验码')}catch(err){toast('获取执行计划校验码失败（'+(err&&err.message||'网络异常')+'），已阻止新增实跑批次，请重试。');return}if(!(await confirmAction({title:'新增实跑定时批次',message:'确定新增实跑定时批次“'+batchName+'”吗？',detail:summary.text+'\n校验码：'+expectedPlanHash,confirmText:'确认新增实跑批次',danger:true})))return}return runOperation('正在新增定时批次…',async()=>{if(!dryRun){const curMode=document.querySelector('#schedule-mode').value;const curPicked=curMode==='selected'?selectedScheduleIds():[];if(curMode!==mode||(mode==='selected'&&curPicked.slice().sort().join(',')!==pickedIds.slice().sort().join(',')))throw new Error('确认等待期间启动范围已变更，请重新核对后再新增实跑定时批次。');const afterIds=[...new Set([...liveTargetIds,...curPicked])];const issues=findUnsavedOrChanged(afterIds,liveGuardSnap);if(issues.length)throw new Error('确认等待期间相关账号配置已修改或未保存（'+issues.join('；')+'），请先保存/应用后再登记实跑定时批次。')}const payload={name:batchName,enabled:true,date:batchInput.date,at:batchInput.at,leadMin:batchInput.leadMin,gapSec:batchInput.gapSec,mode,profileIds:batchInput.profileIds,dryRun,earliestSubmitAt,stopAt,...(expectedPlanHash?{expectedPlanHash}:{})};const r=await api('/api/schedules','POST',payload);renderScheduleBatches(r.batches||[]);toast('已新增定时批次（预计启动 '+summary.expectedStartText+'；最早可提交：'+summary.earliestText+'）。')},btn)}
async function cancelScheduleBatch(id){return runOperation('正在取消批次…',async()=>{await api('/api/schedules/'+id+'/cancel','POST');await loadScheduleBatches();toast('已取消该批次。取消不会停止已启动的任务，也无法撤回已发请求。')})}
async function deleteScheduleBatch(id){const btn=document.activeElement;if(!(await confirmAction({title:'删除定时批次',message:'确定删除此定时批次吗？',detail:'删除后该批次不会再触发，已启动的账号任务不受影响。',confirmText:'确认删除',danger:true})))return;return runOperation('正在删除批次…',async()=>{await api('/api/schedules/'+id,'DELETE');await loadScheduleBatches();toast('已删除该批次。')},btn)}
const groupMembersByName=new Map();
async function loadGroups(){try{const r=await api('/api/groups');const el=document.querySelector('#groups-list');if(!el)return;groupMembersByName.clear();el.innerHTML=(r.groups||[]).map(g=>{groupMembersByName.set(g.name,g.profileIds||[]);return '<div class="mini-item"><span><b>'+esc(g.name)+'</b>（'+g.profileIds.length+' 个账号：'+esc(g.profileIds.map(id=>verificationNames.get(id)||id).join('、'))+'）</span><span class="actions m-0"><button class="secondary" type="button" data-group-action="precheck" data-group-name="'+esc(g.name)+'">分组预检</button><button class="secondary" type="button" data-group-action="start" data-group-name="'+esc(g.name)+'">分组启动</button><button class="secondary" type="button" data-group-action="stop" data-group-name="'+esc(g.name)+'">分组停止</button><button class="danger" type="button" data-group-action="delete" data-group-name="'+esc(g.name)+'">删除</button></span></div>'}).join('')||'<small>暂无分组。</small>'}catch(e){toast(e.message||'读取分组失败')}}
const groupsListEl=document.querySelector('#groups-list');
if(groupsListEl)groupsListEl.addEventListener('click',e=>{const btn=e.target.closest('[data-group-action]');if(!btn||btn.disabled||btn.hidden)return;if(typeof lastActionButton!=='undefined')lastActionButton=btn;try{const name=btn.dataset.groupName,action=btn.dataset.groupAction;if(action==='delete')deleteGroup(name);else batchGroupAction(action,groupMembersByName.get(name)||[])}finally{if(typeof lastActionButton!=='undefined')lastActionButton=null}});
async function createGroup(){const name=document.querySelector('#new-group-name').value.trim();const profileIds=[...document.querySelectorAll('#group-member-picker input:checked')].map(x=>x.value);if(!name)return toast('请先输入分组名称。');if(!profileIds.length)return toast('请至少勾选一个账号档案加入分组。');return runOperation('正在保存分组…',async()=>{await api('/api/groups','POST',{name,profileIds});document.querySelector('#new-group-name').value='';await loadGroups();toast('分组已保存。')})}
async function deleteGroup(name){const btn=document.activeElement;const ok=typeof confirmAction==='function'?await confirmAction({title:'删除分组',message:'确定删除分组“'+name+'”吗？',detail:'仅删除分组标签，不会删除分组内的账号档案。',confirmText:'确认删除',danger:true}):confirm('确定删除分组“'+name+'”？不会删除账号档案。');if(!ok)return;return runOperation('正在删除分组…',async()=>{await api('/api/groups/'+encodeURIComponent(name),'DELETE');await loadGroups();toast('已删除分组。')},btn)}
async function batchGroupAction(action,profileIds){if(action==='start')return showExecutionPlan('all',profileIds,'分组');const actionLabels={start:'启动',stop:'停止',precheck:'预检'};const label=actionLabels[action]||action;return runOperation('正在执行分组'+label+'…',async notice=>{const isPre=action==='precheck';const kick=(isPre&&typeof setTimeout==='function')?setTimeout(()=>{if(!document.hidden&&typeof updateRuntime==='function')updateRuntime()},400):0;if(isPre&&typeof activeBatchToasts!=='undefined')activeBatchToasts.precheck=notice;try{await flushPendingAutoSaves();if(action==='stop'){let sr;try{sr=await api('/api/batch/stop','POST',{profileIds})}catch(err){await load().catch(()=>{});const d=err&&err.data;const extra=summaryLedgerStopHint(d)+(d&&d.pendingProfilesCount?'；另有 '+d.pendingProfilesCount+' 个待确认任务请核实教务':'');if(extra)throw new Error((err&&err.message?err.message:'部分账号停止未确认，请重试。')+extra);throw err}const mp=document.querySelector('#monitor-panel');if(mp&&mp.open&&typeof updateRuntime==='function')updateRuntime().catch(()=>{});const pend=sr&&sr.pendingProfilesCount?('；另有 '+sr.pendingProfilesCount+' 个待确认任务请核实教务'):'';const plan=(sr&&(sr.mainScheduleEnabled||sr.activeBatchesCount))?('（未来定时未自动取消）'):'';toast('已发送分组停止指令，停止无法撤回已发请求'+plan+pend+summaryLedgerStopHint(sr)+'。')}else{const r=await api('/api/batch/precheck','POST',{profileIds});toast('分组预检完成：已检 '+r.checked+' 个，匹配 '+r.matched+' 个。')}await load()}finally{if(kick&&typeof clearTimeout==='function')clearTimeout(kick);if(isPre&&typeof activeBatchToasts!=='undefined'&&activeBatchToasts.precheck===notice)activeBatchToasts.precheck=null}})}
function renderNotifyStatus(c){
  const statusEl=document.querySelector('#notify-webhook-status');
  const clearBtn=document.querySelector('#btn-clear-webhook');
  const has=Boolean(c&&c.hasWebhook);
  if(clearBtn)clearBtn.hidden=!has;
  if(!statusEl)return;
  if(!has){
    statusEl.textContent='当前未保存 Webhook 地址（默认不外发）。';
    return;
  }
  const outbound=Boolean(c.effectiveOutbound);
  statusEl.textContent='已保存：'+(c.webhookMasked||'已隐藏')+' · 当前真实外发状态：'+(outbound?'已启用异步外发（仅对下次启动任务生效）':'未外发（留空输入框将保留当前地址）');
}
async function loadNotifyConfig(){try{const c=await api('/api/notifications');document.querySelector('#notify-enabled').checked=!!c.enabled;document.querySelector('#notify-webhook-enabled').checked=!!c.webhookEnabled;document.querySelector('#notify-beep').checked=c.beep!==false;document.querySelector('#notify-redact').checked=c.redact!==false;const whEl=document.querySelector('#notify-webhook');if(whEl){whEl.value='';whEl.placeholder=c.hasWebhook?'已保存（留空保留不变，输入新地址替换）':'https://example.com/webhook'}document.querySelector('#notify-dedup').value=String(c.dedupSec??60);document.querySelector('#notify-timeout').value=String(c.timeoutMs??3000);renderNotifyStatus(c)}catch(e){toast(e.message||'读取通知设置失败')}}
async function saveNotifyConfig(){return runOperation('正在保存通知设置…',async()=>{const whEl=document.querySelector('#notify-webhook');const rawUrl=whEl?whEl.value.trim():'';const payload={enabled:document.querySelector('#notify-enabled').checked,webhookEnabled:document.querySelector('#notify-webhook-enabled').checked,beep:document.querySelector('#notify-beep').checked,redact:document.querySelector('#notify-redact').checked,dedupSec:Number(document.querySelector('#notify-dedup').value),timeoutMs:Number(document.querySelector('#notify-timeout').value)};if(rawUrl)payload.webhook=rawUrl;const saved=await api('/api/notifications','PUT',payload);if(whEl&&rawUrl)whEl.value='';renderNotifyStatus(saved);const stateMsg=saved.effectiveOutbound?'已启用 Webhook 异步外发':(saved.enabled?'仅本地记录，未启用 Webhook 外发':'通知已关闭，不外发');toast('通知设置已保存：'+stateMsg+'（仅对下次启动的任务生效）。')})}
async function clearWebhookConfig(){const ok=await confirmAction({title:'清除已保存 Webhook',message:'确定清除已保存的 Webhook 地址吗？',detail:'清除后将同时关闭 Webhook 外发，并尝试清理已停止档案及通知备份中的旧密钥。\n注意：正在运行的任务及您手动留存的历史备份中仍可能含有旧密钥；如需彻底失效请到通知平台撤销。',confirmText:'确认清除',danger:true});if(!ok)return;return runOperation('正在清除 Webhook 地址…',async()=>{const saved=await api('/api/notifications','PUT',{clearWebhook:true,webhookEnabled:false});const whEl=document.querySelector('#notify-webhook');if(whEl)whEl.value='';document.querySelector('#notify-webhook-enabled').checked=false;renderNotifyStatus(saved);const warnMsg=Array.isArray(saved.cleanupWarnings)&&saved.cleanupWarnings.length?' 注意：'+saved.cleanupWarnings.join('；')+'。':'';toast('已清除 Webhook 地址并关闭外发（仅对下次启动的任务生效；历史备份请自行核查）。'+warnMsg)})}
async function showQuotaHistory(id){return runOperation('正在读取余量历史…',async()=>{const data=await api('/api/profiles/'+id+'/quota-history');const keys=Object.keys(data.series||{});const rows=keys.map(k=>{const s=data.series[k];const last=(s.points||[]).slice(-1)[0];return '<tr><td>'+esc(k)+'</td><td>'+esc((s.points||[]).length)+'</td><td>'+esc(last?String(last.value??'缺失'):'无')+'</td><td>'+(s.stale?'已过期':'有效')+'</td></tr>'}).join('')||'<tr><td colspan="4">暂无余量记录（需开启“记录课程余量变化”并运行后采集）</td></tr>';openModal('<div class="report-modal" role="dialog" aria-modal="true"><section class="report-panel"><div class="report-head"><h2>课程余量变化历史（只读）</h2><button class="secondary report-close" type="button">关闭</button></div><p><small>记录开关：'+(data.enabled?'已开启':'已关闭')+' · '+esc(data.note||'')+'</small></p><table class="report-table"><thead><tr><th>教学班</th><th>点数</th><th>最近余量</th><th>状态</th></tr></thead><tbody>'+rows+'</tbody></table></section></div>')})}
async function saveConflictPolicy(id){const btn=document.activeElement;const box=document.querySelector('[data-id="'+id+'"]');if(!box)return;const modeEl=box.querySelector('[data-policy-mode]'),swapsEl=box.querySelector('[data-policy-swaps]');const mode=modeEl.value;const raw=swapsEl.value;const lines=raw.split(/\r?\n/);const allowedSwaps=[];for(let i=0;i<lines.length;i++){const l=lines[i].trim();if(!l)continue;const p=l.split(/->|→/).map(x=>x.trim());if(p.length!==2||!p[0]||!p[1]){toast('第 '+(i+1)+' 行换课规则格式无效，请使用“原班号 -> 目标班号”。');return}allowedSwaps.push({source:p[0],target:p[1]})}const prof=lastProfilesById.get(id);const label=prof&&prof.name?prof.name:id;if(mode==='swap'&&!(await confirmAction({title:'启用授权换课',message:'确定为“'+label+'”保存“授权换课”策略吗？',detail:'共 '+allowedSwaps.length+' 条授权规则。命中唯一冲突且匹配列表时可能自动退选原课程，新课失败不承诺恢复。',confirmText:'确认启用授权换课',danger:true})))return;return runOperation('正在保存冲突策略…',async()=>{await api('/api/profiles/'+id,'PUT',{conflictPolicy:{mode,allowedSwaps}});if(typeof profileGuardVersions!=='undefined')profileGuardVersions.set(id,(profileGuardVersions.get(id)||0)+1);if(modeEl.value===mode)delete modeEl.dataset.dirty;if(swapsEl.value===raw)delete swapsEl.dataset.dirty;toast('冲突策略已保存（模式：'+(mode==='swap'?'授权换课':'锁定不退课')+'）。');await load()},btn)}
const schedModeEl=document.querySelector('#schedule-mode');if(schedModeEl)schedModeEl.addEventListener('change',toggleScheduleModePicker);
const notifyPanelEl=document.querySelector('#notify-panel');if(notifyPanelEl)notifyPanelEl.addEventListener('toggle',()=>{if(notifyPanelEl.open)loadNotifyConfig()});
const groupsPanelEl=document.querySelector('#groups-panel');if(groupsPanelEl)groupsPanelEl.addEventListener('toggle',()=>{if(groupsPanelEl.open)loadGroups()});
const batchesPanelEl=document.querySelector('[data-panel="schedule-batches"]');if(batchesPanelEl)batchesPanelEl.addEventListener('toggle',()=>{if(batchesPanelEl.open)loadScheduleBatches()});
async function loadSchedule(notify){
  const version=++scheduleVersion;
  try{
    const s=await api('/api/schedule');
    if(version!==scheduleVersion)return;
    renderSchedule(s);
    if(notify)toast(s.enabled?('定时已启用：'+scheduleLocalTime(s.nextFireAt)+' 自动'+(s.dryRun?'干跑':'实跑')):'定时未启用');
  }catch(e){toast(e.message)}
}
async function disableSchedule(){const ctx=summarizeStopContext();return runOperation('正在独立停用定时开抢…',async()=>{const r=await api('/api/schedule/disable','POST');scheduleVersion++;renderSchedule(r);const remainBatches=Array.isArray(r&&r.batches)?r.batches.filter(b=>b&&b.enabled).length:ctx.activeBatches.length;const extraBatches=remainBatches?('剩余 '+remainBatches+' 个独立批次不受影响，仍需逐一取消；'):'';const pendMsg=ctx.pending.length?('另有 '+ctx.pending.length+' 个待确认任务请先核实教务；'):'';toast('已停用主定时。'+extraBatches+pendMsg+'停用不会停止已启动任务，也无法撤回已发请求。')})}
async function saveSchedule(){const btn=document.activeElement;const enabled=document.querySelector('#schedule-enabled').checked,dryRun=document.querySelector('#schedule-dry-run').checked;const mode=document.querySelector('#schedule-mode').value;const pickedIds=mode==='selected'?selectedScheduleIds():[];const schedDate=(document.querySelector('#schedule-date')||{}).value||'';const schedAt=document.querySelector('#schedule-at').value;const leadMin=numOrEmpty('#schedule-lead');const gapSec=numOrEmpty('#schedule-gap');const earliestSubmitAt=fromLocalInputValue((document.querySelector('#schedule-earliest')||{}).value||'');const stopAt=fromLocalInputValue((document.querySelector('#schedule-stop')||{}).value||'');const summary=buildScheduleSummary({date:schedDate,at:schedAt,leadMin,gapSec,mode,profileIds:pickedIds,dryRun,earliestSubmitAt,stopAt});let liveGuardSnap=null,liveTargetIds=[],expectedPlanHash='';if(enabled&&!dryRun){liveTargetIds=getScopeProfileIds(mode==='ready'?'ready':'all',mode==='selected'?pickedIds:null);try{liveGuardSnap=await ensureSavedForLiveRun(liveTargetIds,{actionLabel:'登记实跑定时'})}catch(err){toast(err&&err.message?err.message:'存在未保存修改，无法登记实跑定时。');return}try{const p=await api('/api/execution-plan','POST',{trigger:'schedule',scope:mode==='ready'?'ready':'all',dryRun:false,gapSec:gapSec||2,profileIds:mode==='selected'?pickedIds:undefined,earliestSubmitAt:earliestSubmitAt||null,stopAt:stopAt||null});expectedPlanHash=p&&p.planHash||'';if(!expectedPlanHash)throw new Error('未获取到有效校验码')}catch(err){toast('获取执行计划校验码失败（'+(err&&err.message||'网络异常')+'），已阻止启用实跑定时，请重试。');return}if(!(await confirmAction({title:'启用实跑定时开抢',message:'确定启用“实跑”定时开抢吗？',detail:summary.text+'\n校验码：'+expectedPlanHash,confirmText:'确认启用实跑定时',danger:true})))return}return runOperation('正在保存定时开抢设置，请稍候…',async()=>{if(enabled&&!dryRun){const curMode=document.querySelector('#schedule-mode').value;const curPicked=curMode==='selected'?selectedScheduleIds():[];if(curMode!==mode||(mode==='selected'&&curPicked.slice().sort().join(',')!==pickedIds.slice().sort().join(',')))throw new Error('确认等待期间启动范围已变更，请重新核对后再登记实跑定时。');const afterIds=[...new Set([...liveTargetIds,...curPicked])];const issues=findUnsavedOrChanged(afterIds,liveGuardSnap);if(issues.length)throw new Error('确认等待期间相关账号配置已修改或未保存（'+issues.join('；')+'），请先保存/应用后再登记实跑定时。')}else{await flushPendingAutoSaves()}const r=await api('/api/schedule','POST',{enabled,date:schedDate,at:schedAt,leadMin,gapSec,mode,profileIds:mode==='selected'?pickedIds:[],earliestSubmitAt,stopAt,keepAlive:document.querySelector('#schedule-keep-alive').checked,dryRun,...(expectedPlanHash?{expectedPlanHash}:{})});scheduleVersion++;renderSchedule(r);if(typeof refreshSchedulePreview==='function')refreshSchedulePreview();toast(r.enabled?('已保存：'+scheduleLocalTime(r.nextFireAt)+' 自动'+(r.dryRun!==false?'干跑':'实跑')+'（最早可提交：'+summary.earliestText+'）'):(r.status==='missed'?'定时目标时间已过期，已标为“已错过”（未自动顺延）。':'已保存：定时开抢未启用。'))},btn)}
function prefersReducedMotion(){
  return typeof window!=='undefined'&&typeof window.matchMedia==='function'&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
function syncFilterIndicator(){
  const wrap=document.querySelector('#profile-filter-chips');
  if(!wrap||!wrap.querySelector)return;
  const indicator=wrap.querySelector('.filter-indicator');
  if(!indicator)return;
  const activeBtn=wrap.querySelector('.filter-chip.active');
  const w=activeBtn?Number(activeBtn.offsetWidth)||0:0;
  const h=activeBtn?Number(activeBtn.offsetHeight)||0:0;
  if(!activeBtn||w<=0||h<=0){
    if(indicator.classList)indicator.classList.remove('ready');
    if(wrap.classList)wrap.classList.remove('has-indicator');
    return;
  }
  const x=Number(activeBtn.offsetLeft)||0;
  const y=Number(activeBtn.offsetTop)||0;
  const key=x+'|'+y+'|'+w+'|'+h;
  if(indicator.style&&(syncFilterIndicator._lastEl!==indicator||syncFilterIndicator._lastKey!==key)){
    syncFilterIndicator._lastEl=indicator;
    syncFilterIndicator._lastKey=key;
    indicator.style.transform='translate3d('+x+'px,'+y+'px,0)';
    indicator.style.width=w+'px';
    indicator.style.height=h+'px';
  }
  if(wrap.classList)wrap.classList.add('has-indicator');
  if(indicator.classList)indicator.classList.add('ready');
}
function applySpotlightVars(el,clientX,clientY){
  if(!el||typeof el.getBoundingClientRect!=='function'||!el.style||typeof el.style.setProperty!=='function')return;
  const rect=el.getBoundingClientRect();
  el.style.setProperty('--mx',(Math.round((clientX-rect.left)*10)/10)+'px');
  el.style.setProperty('--my',(Math.round((clientY-rect.top)*10)/10)+'px');
  if(el.classList)el.classList.add('spotlight-active');
}
function initSpotlightTracking(){
  if(typeof document==='undefined'||typeof document.addEventListener!=='function')return;
  const selector='.readiness-item, .toolbar, #schedule-card, #profiles .card';
  let activeSpot=null,spotFrame=0,pendingEvent=null;
  const clearSpot=()=>{
    if(activeSpot&&activeSpot.classList)activeSpot.classList.remove('spotlight-active');
    activeSpot=null;
  };
  const flush=()=>{
    spotFrame=0;
    const ev=pendingEvent;pendingEvent=null;
    if(!ev||prefersReducedMotion()){clearSpot();return}
    if(ev.pointerType==='touch'){clearSpot();return}
    const target=ev.target&&typeof ev.target.closest==='function'?ev.target.closest(selector):null;
    if(activeSpot&&activeSpot!==target){
      if(activeSpot.classList)activeSpot.classList.remove('spotlight-active');
      activeSpot=null;
    }
    if(!target)return;
    activeSpot=target;
    applySpotlightVars(target,ev.clientX,ev.clientY);
  };
  document.addEventListener('pointermove',ev=>{
    pendingEvent=ev;
    if(!spotFrame){
      if(typeof requestAnimationFrame==='function')spotFrame=requestAnimationFrame(flush);
      else flush();
    }
  },{passive:true});
  document.addEventListener('pointerleave',()=>{
    pendingEvent=null;
    clearSpot();
  },{passive:true});
}
function initOverviewNumberPop(){
  if(typeof document==='undefined'||typeof MutationObserver!=='function'||typeof requestAnimationFrame!=='function')return;
  const overview=document.querySelector('#overview');
  if(!overview)return;
  const prevValues=new Map();
  const animate=()=>{
    if(prefersReducedMotion())return;
    const nums=overview.querySelectorAll('.readiness-item strong');
    for(let i=0;i<nums.length;i++){
      const el=nums[i];
      const key=el.parentElement&&el.parentElement.dataset?el.parentElement.dataset.overviewFilter||String(i):String(i);
      const target=Number(String(el.textContent||'').trim());
      if(!Number.isFinite(target))continue;
      const prev=prevValues.has(key)?prevValues.get(key):null;
      prevValues.set(key,target);
      if(prev===target)continue;
      if(el.classList){
        el.classList.remove('num-pop');
        void el.offsetWidth;
        el.classList.add('num-pop');
      }
      if(prev===null||target===0)continue;
      const start=prev,diff=target-start,duration=220,t0=typeof performance!=='undefined'&&performance.now?performance.now():Date.now();
      const step=now=>{
        const elapsed=(typeof now==='number'?now:Date.now())-t0;
        const t=Math.min(1,Math.max(0,elapsed/duration));
        const eased=1-Math.pow(1-t,3);
        const val=Math.round(start+diff*eased);
        if(el.isConnected&&prevValues.get(key)===target)el.textContent=String(val);
        if(t<1&&el.isConnected&&prevValues.get(key)===target)requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }
  };
  const mo=new MutationObserver(animate);
  mo.observe(overview,{childList:true});
}
function dispatchGlobalAction(btn){
  if(!btn||btn.disabled||btn.hidden)return;
  if(typeof lastActionButton!=='undefined')lastActionButton=btn;
  try{
    const ds=btn.dataset||{};
    const act=ds.action;
    if(act==='precheck-all')return precheckAll();
    if(act==='show-readiness-report')return showReadinessReport();
    if(act==='add-profile')return add();
    if(act==='execution-plan')return showExecutionPlan(ds.scope==='ready'?'ready':'all');
    if(act==='stop-all')return stopAll();
    if(act==='shutdown')return shutdown();
    if(act==='create-schedule-batch')return createScheduleBatch();
    if(act==='save-schedule')return saveSchedule();
    if(act==='disable-schedule')return disableSchedule();
    if(act==='create-group')return createGroup();
    if(act==='save-notify-config')return saveNotifyConfig();
    if(act==='clear-webhook')return clearWebhookConfig();
    if(act==='check-login-all')return checkLoginAll();
    if(act==='set-all-dry-run')return setAllDryRun(ds.dryRun==='true');
    if(act==='show-diagnostics')return showDiagnostics();
  }finally{if(typeof lastActionButton!=='undefined')lastActionButton=null}
}
function initActionDelegation(){
  if(typeof document==='undefined'||typeof document.addEventListener!=='function')return;
  document.addEventListener('click',event=>{
    const btn=event.target&&typeof event.target.closest==='function'?event.target.closest('[data-action]'):null;
    if(!btn)return;
    dispatchGlobalAction(btn);
  });
}
function initUiMotion(){
  if(typeof document==='undefined'||typeof window==='undefined')return;
  initActionDelegation();
  initSpotlightTracking();
  initOverviewNumberPop();
  const wrap=document.querySelector('#profile-filter-chips');
  if(wrap&&typeof ResizeObserver==='function'){
    const ro=new ResizeObserver(()=>syncFilterIndicator());
    ro.observe(wrap);
  }
  if(typeof window.addEventListener==='function')window.addEventListener('resize',syncFilterIndicator,{passive:true});
  if(typeof requestAnimationFrame==='function')requestAnimationFrame(syncFilterIndicator);
  else syncFilterIndicator();
}
initUiMotion();
