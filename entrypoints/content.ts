type ItemStatus = 'pending' | 'sending' | 'completed' | 'blocked';
type QueueItem = { id: string; text: string; status: ItemStatus };
type QueueState = { status: 'idle' | 'running' | 'paused' | 'stopped' | 'completed' | 'blocked'; items: QueueItem[]; currentIndex: number; message?: string; updatedAt: number };
const KEY = 'queueit.state';
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
let state: QueueState = { status: 'idle', items: [], currentIndex: 0, updatedAt: Date.now() };
let running = false;
let pauseRequested = false;
let stopRequested = false;
let loop: Promise<void> | null = null;
let panelRoot: HTMLElement | null = null;
let panelHost: HTMLElement | null = null;
let draftBox: HTMLTextAreaElement | null = null;

async function persist() { state.updatedAt = Date.now(); await browser.storage.local.set({ [KEY]: state }); render(); }
function findComposer(): HTMLElement | null {
  return document.querySelector<HTMLElement>('#prompt-textarea, [data-testid="prompt-textarea"], form [contenteditable="true"][role="textbox"], form textarea');
}
function readComposer(el: HTMLElement): string { return el instanceof HTMLTextAreaElement ? el.value : (el.innerText || el.textContent || ''); }
function writeComposer(el: HTMLElement, value: string) {
  el.focus();
  if (el instanceof HTMLTextAreaElement) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    setter?.call(el, value);
  } else {
    el.replaceChildren();
    if (value) el.append(document.createTextNode(value));
  }
  el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
}
function stopButton(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-testid="stop-button"], [data-testid*="stop" i], button[aria-label*="stop" i], button[title*="stop" i]');
}
function sendButton(): HTMLButtonElement | null {
  const composer=findComposer(); const form=composer?.closest('form'); return form?.querySelector<HTMLButtonElement>('button[data-testid*="send" i], button[aria-label*="send" i], button[type="submit"]') ?? document.querySelector<HTMLButtonElement>('[data-testid*="send" i], button[aria-label*="send" i]');
}
function assistantMessages(): HTMLElement[] { return Array.from(document.querySelectorAll<HTMLElement>('[data-message-author-role="assistant"]')); }
function isGenerating() { return !!stopButton() || !!document.querySelector('[data-testid*="streaming" i]'); }
function statusLabel() {
  if (state.status === 'running') return 'Running';
  if (state.status === 'paused') return 'Paused';
  if (state.status === 'blocked') return 'Needs your check';
  if (state.status === 'completed') return 'Completed';
  return 'Ready';
}
function render() {
  if (!panelRoot) return;
  const count = state.items.length;
  const done = state.items.filter(x => x.status === 'completed').length;
  panelRoot.innerHTML = `
    <style>
      *{box-sizing:border-box} .qi{font:13px/1.45 Inter,Roboto,system-ui,sans-serif;color:var(--text);background:var(--surface);height:100%;display:flex;flex-direction:column}
      .top{display:flex;align-items:center;gap:9px;padding:14px 14px 12px;border-bottom:1px solid var(--line)}
      .mark{width:28px;height:28px;border-radius:9px;background:#6750a4;color:#fff;display:grid;place-items:center;font-weight:750}
      .brand{font-size:14px;font-weight:700}.sub{font-size:11px;color:var(--muted)}.spacer{flex:1}
      .close{border:0;background:transparent;color:var(--muted);font-size:20px;cursor:pointer}
      .body{padding:13px;display:flex;flex-direction:column;gap:12px;min-height:0;flex:1}
      .status{display:flex;align-items:center;gap:7px;color:var(--muted);font-size:11px}.dot{width:7px;height:7px;border-radius:50%;background:#888}.dot.live{background:#2e8b57}
      textarea{width:100%;min-height:88px;resize:vertical;border:1px solid var(--line);border-radius:12px;padding:10px;background:var(--input);color:var(--text);font:inherit;outline:none}
      textarea:focus{border-color:#6750a4}.actions{display:flex;gap:7px;align-items:center}
      button{font:600 12px Inter,Roboto,system-ui,sans-serif;border:0;border-radius:999px;padding:9px 13px;cursor:pointer}
      button:disabled{opacity:.4;cursor:not-allowed}.primary{background:#6750a4;color:white}.tonal{background:var(--tonal);color:var(--text)}.plain{background:transparent;color:var(--muted)}
      .listhead{display:flex;justify-content:space-between;align-items:center;font-weight:650;font-size:12px}
      .list{overflow:auto;min-height:0;flex:1}.empty{padding:22px 8px;text-align:center;color:var(--muted);font-size:12px;border:1px dashed var(--line);border-radius:12px}
      .item{display:flex;align-items:flex-start;gap:8px;padding:10px 0;border-bottom:1px solid var(--line)}
      .num{width:21px;height:21px;border-radius:50%;background:var(--tonal);display:grid;place-items:center;font-size:10px;flex:none}
      .copy{flex:1;min-width:0;overflow-wrap:anywhere}.prompt{font-size:12px;white-space:pre-wrap;max-height:54px;overflow:hidden}.meta{font-size:10px;color:var(--muted);margin-top:3px}
      .itembtn{padding:2px 5px;background:transparent;color:var(--muted);font-size:15px}
      .note{font-size:11px;color:var(--muted);background:var(--tonal);padding:9px;border-radius:9px}
      .bottom{padding:11px 13px;border-top:1px solid var(--line);display:flex;gap:7px;flex-wrap:wrap}
    </style>
    <div class="qi">
      <div class="top"><div class="mark">Q</div><div><div class="brand">QueueIt</div><div class="sub">Prompt queue</div></div><div class="spacer"></div><button class="close" data-act="hide" title="Close">×</button></div>
      <div class="body">
        <div class="status"><span class="dot ${state.status === 'running' ? 'live' : ''}"></span><b>${statusLabel()}</b><span>·</span><span>${done} of ${count} complete</span></div><div class="sub" data-page-status>Checking ChatGPT…</div>
        <textarea id="qi-draft" placeholder="Add a follow-up prompt…"></textarea>
        <div class="actions"><button class="primary" data-act="add">Add to queue</button><span class="sub">Tip: press Tab in ChatGPT's composer while it is responding.</span></div>
        <div class="listhead"><span>Up next</span><span class="sub">${count} prompts</span></div>
        <div class="list">${count ? state.items.map((item, i) => `<div class="item"><span class="num">${item.status === 'completed' ? '✓' : i + 1}</span><div class="copy"><div class="prompt">${escapeHtml(item.text)}</div><div class="meta">${item.status}</div></div><button class="itembtn" data-act="up" data-id="${item.id}" title="Move up" ${i === 0 || state.status === 'running' ? 'disabled' : ''}>↑</button><button class="itembtn" data-act="down" data-id="${item.id}" title="Move down" ${i === count - 1 || state.status === 'running' ? 'disabled' : ''}>↓</button><button class="itembtn" data-act="delete" data-id="${item.id}" title="Delete" ${state.status === 'running' ? 'disabled' : ''}>×</button></div>`).join('') : '<div class="empty">Your queued prompts will show here.</div>'}</div>
        ${state.message ? `<div class="note">${escapeHtml(state.message)}</div>` : ''}
      </div>
      <div class="bottom">
        ${state.status === 'running' ? '<button class="tonal" data-act="pause">Pause after this response</button>' : '<button class="primary" data-act="start" ${!state.items.some(x=>x.status!=="completed") || state.status==="blocked" ? "disabled" : ""}>${state.status==="paused" ? "Resume queue" : "Start queue"}</button>'}
        <button class="plain" data-act="stop" ${!count ? 'disabled' : ''}>Stop</button>
        ${state.status === 'blocked' ? '<button class="tonal" data-act="retry">I checked — retry</button>' : ''}
        <button class="plain" data-act="clear" ${state.status==='running' || !count ? 'disabled' : ''}>Clear</button>
      </div>
    </div>`;
  const draft = panelRoot.querySelector<HTMLTextAreaElement>('#qi-draft');
  if (draft && draftBox) draft.value = draftBox.value;
  draftBox = draft;
  panelRoot.querySelectorAll<HTMLElement>('[data-act]').forEach(el => el.addEventListener('click', () => {
    const action = el.dataset.act, id = el.dataset.id;
    if (action === 'hide') { panelHost?.setAttribute('data-open','false'); return; }
    if (action === 'add' && draftBox?.value.trim()) { addPrompt(draftBox.value.trim()); return; }
    if (action === 'start') { void startQueue(); return; }
    if (action === 'pause') { pauseRequested=true; state.message='Pause requested. The current response will finish; no next prompt will be sent.'; void persist(); return; }
    if (action === 'stop') { stopRequested=true; state.message='Stop requested. The current response will finish; remaining prompts will be saved.'; void persist(); return; }
    if (action === 'clear') { state={status:'idle',items:[],currentIndex:0,updatedAt:Date.now()}; void persist(); return; }
    if (action === 'retry') { const item=state.items[state.currentIndex]; if(item){item.status='pending';state.status='paused';state.message='Review ChatGPT and retry only if the prompt was not sent.';void persist();} return; }
    if ((action==='up'||action==='down'||action==='delete') && id) {
      const i=state.items.findIndex(x=>x.id===id); if(i<0)return;
      if(action==='delete') state.items.splice(i,1);
      else {const j=action==='up'?i-1:i+1;if(j<0||j>=state.items.length)return;[state.items[i],state.items[j]]=[state.items[j]!,state.items[i]!];}
      state.currentIndex=state.items.findIndex(x=>x.status!=='completed');if(state.currentIndex<0)state.currentIndex=state.items.length;void persist();
    }
  }));
}
function escapeHtml(value: string) { return value.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c] || c)); }
function addPrompt(text: string) {
  state.items.push({id:crypto.randomUUID(),text,status:'pending'});
  state.status=state.status==='completed'||state.status==='stopped'?'idle':state.status;
  state.message='Prompt added.';void persist();
  if(draftBox)draftBox.value='';
}
function mountPanel() {
  if(panelHost?.isConnected)return;
  if(!document.documentElement)return;
  panelHost=document.createElement('div');
  panelHost.id='queueit-host';
  panelHost.style.cssText='position:fixed;right:18px;bottom:18px;z-index:2147483647;font-family:system-ui;';
  const shadow=panelHost.attachShadow({mode:'open'});
  const style=document.createElement('style');
  style.textContent=`:host{color-scheme:light dark} .launcher{position:fixed;right:18px;bottom:18px;width:48px;height:48px;border-radius:16px;border:0;background:#6750a4;color:white;font:700 19px system-ui;box-shadow:0 4px 18px #0003;cursor:pointer} .panel{position:fixed;right:18px;bottom:76px;width:360px;height:min(620px,calc(100vh - 110px));border:1px solid var(--line);border-radius:18px;overflow:hidden;box-shadow:0 12px 40px #0003;display:none;background:var(--surface);--surface:#fff;--text:#1b1b1f;--muted:#696773;--line:#e5e1ec;--input:#faf9ff;--tonal:#eee8f8} .panel[data-open=true]{display:block} @media(prefers-color-scheme:dark){.panel{--surface:#242329;--text:#f1eff7;--muted:#b9b5c3;--line:#44414b;--input:#302e36;--tonal:#41394f}} @media(max-width:480px){.panel{right:8px;left:8px;width:auto;bottom:68px;height: min(620px,calc(100vh - 90px))}.launcher{right:12px;bottom:12px}}`;
  const launcher=document.createElement('button');launcher.className='launcher';launcher.textContent='Q';launcher.title='Open QueueIt';
  panelRoot=document.createElement('div');panelRoot.className='panel';panelRoot.setAttribute('data-open','false');
  launcher.addEventListener('click',()=>panelRoot?.setAttribute('data-open',panelRoot.getAttribute('data-open')==='true'?'false':'true'));
  shadow.append(style,panelRoot,launcher);document.documentElement.append(panelHost);render();
}
async function waitForReady():Promise<boolean>{
  for(let i=0;i<600;i++){if(!running||pauseRequested||stopRequested)return false;if(findComposer()&&!isGenerating()&&!readComposer(findComposer()!).trim())return true;await sleep(400);}
  return false;
}
async function processItem(item:QueueItem):Promise<'completed'|'not-sent'|'uncertain'>{
  if(!(await waitForReady()))return 'not-sent';
  const input=findComposer(),send=sendButton();if(!input||!send||send.disabled)return 'not-sent';
  if(readComposer(input).trim())return 'not-sent';
  const oldCount=assistantMessages().length;
  writeComposer(input,item.text);await sleep(150);
  const button=sendButton();if(!button||button.disabled)return 'not-sent';
  button.click();
  item.status='sending';state.message='Waiting for ChatGPT to finish…';await persist();
  let sawStart=false,lastText='',stableAt=0,observedNewAssistant=false;
  for(let i=0;i<900;i++){
    if(isGenerating())sawStart=true;
    const messages=assistantMessages();if(messages.length>oldCount)observedNewAssistant=true;
    const last=messages[messages.length-1];const text=last?.innerText?.trim()||'';
    if((sawStart||observedNewAssistant)&&!isGenerating()&&text){
      if(text!==lastText){lastText=text;stableAt=Date.now();}
      else if(Date.now()-stableAt>2200)return 'completed';
    }else{lastText='';stableAt=0;}
    await sleep(400);
  }
  return 'uncertain';
}
async function startQueue(){
  if(loop){return;}running=true;pauseRequested=false;stopRequested=false;state.status='running';state.message='Queue is running.';await persist();
  loop=(async()=>{
    try{
      while(running&&state.currentIndex<state.items.length){
        const item=state.items[state.currentIndex];if(!item)break;
        if(item.status==='completed'){state.currentIndex++;continue;}
        const result=await processItem(item);
        if(result!=='completed'){if(result==='not-sent'&&(pauseRequested||stopRequested)){state.status=stopRequested?'stopped':'paused';state.message='Paused before sending the next prompt.';item.status='pending';}else{item.status='blocked';state.status='blocked';state.message='Queue stopped because delivery or completion could not be confirmed. Check ChatGPT before retrying; QueueIt will not resend automatically.';}await persist();break;}
        item.status='completed';state.currentIndex++;await persist();
        if(pauseRequested||stopRequested){state.status=stopRequested?'stopped':'paused';state.message=stopRequested?'Stopped after the current response. Remaining prompts are saved.':'Paused after the current response.';await persist();break;}
      }
      if(running&&state.currentIndex>=state.items.length){state.status='completed';state.message='All prompts completed.';await persist();}
    }finally{running=false;loop=null;}
  })();
}
export default defineContentScript({
  matches:['https://chatgpt.com/*','https://chat.openai.com/*'],
  runAt:'document_idle',
  main(){
    const ensureMounted=()=>{if(document.documentElement)mountPanel();};
    ensureMounted();
    void browser.storage.local.get(KEY).then(data=>{const saved=data[KEY] as QueueState|undefined;if(saved){state=saved;if(state.status==='running'){state.status='blocked';state.message='Queue was interrupted by a reload. Check ChatGPT before retrying.';const item=state.items[state.currentIndex];if(item&&item.status!=='completed')item.status='blocked';void persist();}}}).catch(error=>{console.error('[QueueIt] Storage restore failed',error);if(state.message===undefined)state.message='Queue storage is unavailable; the panel is still active.';render();}); if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',ensureMounted,{once:true}); const observer=new MutationObserver(()=>{if(!panelHost?.isConnected)ensureMounted();}); if(document.documentElement)observer.observe(document.documentElement,{childList:true}); window.setTimeout(()=>observer.disconnect(),10000); window.setInterval(()=>{if(panelRoot){const el=panelRoot.querySelector<HTMLElement>('[data-page-status]');if(el)el.textContent=!findComposer()?'ChatGPT input not found':isGenerating()?'ChatGPT is responding':'ChatGPT is ready';}},1200);
    document.addEventListener('keydown',event=>{
      if(event.key!=='Tab'||event.shiftKey||event.ctrlKey||event.altKey||event.metaKey)return;
      const target=event.target as HTMLElement|null;
      if(!target||!target.matches('#prompt-textarea,[data-testid="prompt-textarea"],form [contenteditable="true"][role="textbox"],form textarea'))return;
      if(!isGenerating())return;
      const text=readComposer(target).trim();if(!text)return;
      event.preventDefault();event.stopPropagation();addPrompt(text);writeComposer(target,'');
      panelRoot?.setAttribute('data-open','true');
    },true);
  },
});
