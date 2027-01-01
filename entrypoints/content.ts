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
let host: HTMLElement | null = null;
let shadow: ShadowRoot | null = null;
let cards: HTMLElement | null = null;
let composerActions: HTMLElement | null = null;
let observer: MutationObserver | null = null;
let refreshTimer = 0;
let hiddenStopButton: HTMLButtonElement | null = null;
let previousStopDisplay = '';

async function persist() {
  state.updatedAt = Date.now();
  await browser.storage.local.set({ [KEY]: state });
  renderCards();
}
function findComposer(): HTMLElement | null {
  const selectors = [
    '#prompt-textarea',
    '[data-testid="prompt-textarea"]',
    'form [contenteditable="true"][role="textbox"]',
    'form textarea',
  ];
  for (const selector of selectors) {
    const element = document.querySelector<HTMLElement>(selector);
    if (element && element.isConnected && !element.closest('#queueit-host')) return element;
  }
  return null;
}
function readComposer(element: HTMLElement): string {
  return element instanceof HTMLTextAreaElement ? element.value : (element.innerText || element.textContent || '');
}
function setComposer(element: HTMLElement, value: string) {
  element.focus();
  if (element instanceof HTMLTextAreaElement) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    setter?.call(element, value);
    element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: value ? 'insertText' : 'deleteContent' }));
    return;
  }
  const selection = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(element);
  selection?.removeAllRanges();
  selection?.addRange(range);
  if (value) {
    document.execCommand('insertText', false, value);
  } else {
    document.execCommand('delete', false);
  }
  element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: value ? 'insertText' : 'deleteContent', data: value || null }));
}
function composerForm(): HTMLElement | null {
  return findComposer()?.closest('form') ?? null;
}
function labeledButton(root: ParentNode | null, terms: string[]): HTMLButtonElement | null {
  if (!root) return null;
  const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('button'));
  return buttons.find(button => {
    const label = [button.getAttribute('aria-label'), button.getAttribute('title'), button.dataset.testid]
      .filter(Boolean).join(' ').toLowerCase();
    return terms.some(term => label.includes(term));
  }) ?? null;
}
function stopButton(): HTMLButtonElement | null {
  return labeledButton(composerForm(), ['stop']);
}
function sendButton(): HTMLButtonElement | null {
  const form = composerForm();
  return labeledButton(form, ['send']) ??
    form?.querySelector<HTMLButtonElement>('button[type="submit"]') ?? null;
}
function isGenerating(): boolean {
  if (stopButton()) return true;
  const composer = findComposer();
  const form = composer?.closest('form');
  return !!form?.querySelector('[data-testid*="stop" i], button[aria-label*="stop" i]');
}
function assistantMessages(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-message-author-role="assistant"]'));
}
function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
}
function statusText(item: QueueItem) {
  if (item.status === 'completed') return 'Sent';
  if (item.status === 'sending') return 'Waiting for response';
  if (item.status === 'blocked') return 'Needs review';
  return 'Queued';
}
function ensureHost() {
  if (host?.isConnected || !document.documentElement) return;
  host = document.createElement('div');
  host.id = 'queueit-host';
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483646;pointer-events:none;';
  shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = `
    :host{color-scheme:light dark;font-family:ui-sans-serif,-apple-system,system-ui,'Segoe UI',sans-serif}
    *{box-sizing:border-box}
    .queue-cards{position:fixed;right:18px;bottom:18px;display:flex;flex-direction:column;align-items:flex-end;gap:8px;max-width:min(340px,calc(100vw - 24px));pointer-events:none}
    .queue-card{pointer-events:auto;width:300px;max-width:100%;background:#ffffff;color:#0d0d0d;border:1px solid #e8e8e8;border-radius:16px;box-shadow:0 6px 24px #0002;overflow:hidden}
    .card-head{display:flex;align-items:center;gap:8px;padding:9px 11px;cursor:pointer;min-height:40px}
    .number{display:grid;place-items:center;width:22px;height:22px;border-radius:9999px;background:#f3f3f3;color:#0d0d0d;font-size:12px;flex:none}
    .summary{font-size:13px;line-height:18px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;min-width:0}
    .state{font-size:11px;color:#5d5d5d;white-space:nowrap}
    .expanded{display:none;border-top:1px solid #e8e8e8;padding:10px 12px;font-size:13px;line-height:19px;white-space:pre-wrap;overflow-wrap:anywhere;max-height:180px;overflow:auto}
    .queue-card[data-expanded=true] .expanded{display:block}
    .queue-card[data-current=true] .number{background:#e8f5ec;color:#00a240}
    .composer-actions{display:flex;align-items:center;gap:0;margin:0 6px 0 4px;border-radius:9999px;overflow:hidden;background:#0d0d0d;color:#fff;height:36px;box-shadow:0 1px 3px #0002;pointer-events:auto;flex:none}
    .composer-actions[hidden]{display:none}
    .action-main,.action-send{height:36px;border:0;background:transparent;color:#fff;font:600 13px/20px ui-sans-serif,-apple-system,system-ui,'Segoe UI',sans-serif;padding:0 13px;cursor:pointer}
    .action-main{border-right:1px solid #ffffff44}
    .action-send{padding:0 11px}
    .action-main:disabled,.action-send:disabled{opacity:.5;cursor:not-allowed}
    .hint{font-size:11px;color:#5d5d5d;padding:0 10px 5px}
    @media(prefers-color-scheme:dark){
      .queue-card{background:#212121;color:#fff;border-color:#414141}
      .number{background:#414141;color:#fff}
      .state{color:#cdcdcd}
      .expanded{border-color:#414141}
      .queue-card[data-current=true] .number{background:#153b25;color:#72d99a}
      .hint{color:#cdcdcd}
    }
    @media(max-width:520px){.queue-cards{right:8px;bottom:8px}.queue-card{width:min(300px,calc(100vw - 16px))}}
  `;
  cards = document.createElement('div');
  cards.className = 'queue-cards';
  shadow.append(style, cards);
  document.documentElement.append(host);
  if (!document.getElementById('queueit-composer-style')) {
    const pageStyle = document.createElement('style');
    pageStyle.id = 'queueit-composer-style';
    pageStyle.textContent = `
      #queueit-composer-actions{display:flex;align-items:center;gap:0;margin:0 6px 0 4px;border-radius:9999px;overflow:hidden;background:#0d0d0d;color:#fff;height:36px;box-shadow:0 1px 3px #0002;flex:none;z-index:3}
      #queueit-composer-actions[hidden]{display:none}
      #queueit-composer-actions button{height:36px;border:0;background:transparent;color:#fff;font:600 13px/20px ui-sans-serif,-apple-system,system-ui,'Segoe UI',sans-serif;padding:0 13px;cursor:pointer}
      #queueit-composer-actions .action-main{border-right:1px solid #ffffff44}
      #queueit-composer-actions .action-send{padding:0 11px}
      #queueit-composer-actions button:disabled{opacity:.5;cursor:not-allowed}
      @media(prefers-color-scheme:dark){#queueit-composer-actions{background:#fff;color:#0d0d0d}#queueit-composer-actions button{color:#0d0d0d}#queueit-composer-actions .action-main{border-color:#0003}}
    `;
    (document.head ?? document.documentElement).append(pageStyle);
  }
}
function renderCards() {
  if (!host?.isConnected) ensureHost();
  if (!cards) return;
  const visible = state.items.filter(item => item.status !== 'completed');
  cards.innerHTML = visible.map(item => {
    const index = state.items.indexOf(item);
    const current = item.status === 'sending' || index === state.currentIndex;
    const short = item.text.replace(/\s+/g, ' ').trim();
    return `<section class="queue-card" data-id="${item.id}" data-current="${current}">
      <div class="card-head" role="button" tabindex="0" aria-expanded="false">
        <span class="number">${index + 1}</span>
        <span class="summary">${escapeHtml(short)}</span>
        <span class="state">${statusText(item)}</span>
      </div>
      <div class="expanded">${escapeHtml(item.text)}</div>
    </section>`;
  }).join('');
  cards.querySelectorAll<HTMLElement>('.card-head').forEach(head => {
    const toggle = () => {
      const card = head.closest<HTMLElement>('.queue-card');
      if (!card) return;
      const expanded = card.dataset.expanded === 'true';
      card.dataset.expanded = String(!expanded);
      head.setAttribute('aria-expanded', String(!expanded));
    };
    head.addEventListener('click', toggle);
    head.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); }
    });
  });
  if (!visible.length) cards.innerHTML = '';
}
function restoreNativeStop() {
  if (hiddenStopButton?.isConnected) hiddenStopButton.style.display = previousStopDisplay;
  hiddenStopButton = null;
  previousStopDisplay = '';
}
function ensureComposerActions() {
  const form = composerForm();
  const composer = findComposer();
  if (!form || !composer) {
    composerActions?.remove();
    composerActions = null;
    return;
  }
  const generating = isGenerating();
  const typed = !!readComposer(composer).trim();
  if (!generating || !typed) {
    composerActions?.remove();
    composerActions = null;
    restoreNativeStop();
    return;
  }
  if (!composerActions?.isConnected) {
    composerActions = document.createElement('div');
    composerActions.id = 'queueit-composer-actions';
    composerActions.innerHTML = '<button class="action-main" type="button">Queue</button><button class="action-send" type="button" title="Stop current response and send this prompt">Send now</button>';
    const main = composerActions.querySelector<HTMLButtonElement>('.action-main')!;
    const sendNow = composerActions.querySelector<HTMLButtonElement>('.action-send')!;
    main.addEventListener('click', () => {
      const text = readComposer(composer).trim();
      if (!text) return;
      setComposer(composer, '');
      addPrompt(text, true);
    });
    sendNow.addEventListener('click', () => {
      const text = readComposer(composer).trim();
      if (!text) return;
      const stop = stopButton();
      if (!stop) return;
      setComposer(composer, '');
      stop.click();
      addPrompt(text, true);
      state.message = 'Stopping the current response. The prompt will send when ChatGPT is ready.';
      void persist();
    });
    const nativeStop = stopButton();
    if (nativeStop) {
      hiddenStopButton = nativeStop;
      previousStopDisplay = nativeStop.style.display;
      nativeStop.style.display = 'none';
    }
    const anchor = nativeStop?.parentElement ?? sendButton()?.parentElement ?? form;
    anchor.insertBefore(composerActions, nativeStop ?? null);
  }
  const nativeStop = stopButton();
  if (nativeStop && nativeStop !== hiddenStopButton) {
    restoreNativeStop();
    hiddenStopButton = nativeStop;
    previousStopDisplay = nativeStop.style.display;
    nativeStop.style.display = 'none';
  }
  const text = readComposer(composer).trim();
  const main = composerActions.querySelector<HTMLButtonElement>('.action-main');
  const sendNow = composerActions.querySelector<HTMLButtonElement>('.action-send');
  if (main) main.disabled = !text;
  if (sendNow) sendNow.disabled = !text || !stopButton();
}
function addPrompt(text: string, autoStart = false) {
  state.items.push({ id: crypto.randomUUID(), text, status: 'pending' });
  if (state.status === 'completed' || state.status === 'stopped') state.status = 'idle';
  state.currentIndex = state.items.findIndex(item => item.status !== 'completed');
  state.message = 'Prompt added.';
  void persist();
  if (autoStart && !loop) void startQueue();
}
async function waitForReady(): Promise<boolean> {
  for (let i = 0; i < 900; i++) {
    if (!running || pauseRequested || stopRequested) return false;
    const composer = findComposer();
    if (composer && !isGenerating() && !readComposer(composer).trim()) return true;
    await sleep(350);
  }
  return false;
}
async function processItem(item: QueueItem): Promise<'completed' | 'not-sent' | 'uncertain'> {
  if (!(await waitForReady())) return 'not-sent';
  const composer = findComposer();
  const send = sendButton();
  if (!composer || !send || send.disabled || readComposer(composer).trim()) return 'not-sent';
  const oldAssistantCount = assistantMessages().length;
  const oldLast = assistantMessages().at(-1)?.getAttribute('data-message-id') ?? '';
  setComposer(composer, item.text);
  await sleep(250);
  const updated = sendButton();
  if (!updated || updated.disabled || readComposer(composer).trim() !== item.text.trim()) return 'not-sent';
  item.status = 'sending';
  state.message = 'Prompt submitted. Waiting for ChatGPT to finish…';
  await persist();
  updated.click();
  let sawGeneration = false;
  let newAssistantSeen = false;
  let lastText = '';
  let stableAt = 0;
  for (let i = 0; i < 1200; i++) {
    if (isGenerating()) sawGeneration = true;
    const messages = assistantMessages();
    const last = messages.at(-1);
    const lastId = last?.getAttribute('data-message-id') ?? '';
    const lastContent = last?.innerText?.trim() ?? '';
    if (messages.length > oldAssistantCount || (lastId && lastId !== oldLast)) newAssistantSeen = true;
    if ((sawGeneration || newAssistantSeen) && !isGenerating() && lastContent) {
      if (lastContent !== lastText) { lastText = lastContent; stableAt = Date.now(); }
      else if (Date.now() - stableAt >= 1800) return 'completed';
    } else {
      lastText = '';
      stableAt = 0;
    }
    await sleep(350);
  }
  return 'uncertain';
}
async function startQueue() {
  if (loop) return;
  running = true;
  pauseRequested = false;
  stopRequested = false;
  state.status = 'running';
  state.message = 'Queue is running.';
  await persist();
  loop = (async () => {
    try {
      while (running && state.currentIndex < state.items.length) {
        const item = state.items[state.currentIndex];
        if (!item) break;
        if (item.status === 'completed') { state.currentIndex++; continue; }
        const result = await processItem(item);
        if (result !== 'completed') {
          if (result === 'not-sent' && (pauseRequested || stopRequested)) {
            state.status = stopRequested ? 'stopped' : 'paused';
            state.message = 'Queue paused before the next prompt was sent.';
            item.status = 'pending';
          } else {
            item.status = 'blocked';
            state.status = 'blocked';
            state.message = result === 'uncertain'
              ? 'ChatGPT delivery is unclear. Check the conversation before retrying; QueueIt will not resend automatically.'
              : 'ChatGPT was not ready or the composer was not safe to use. Your prompt was not sent.';
          }
          await persist();
          break;
        }
        item.status = 'completed';
        state.currentIndex++;
        await persist();
        if (pauseRequested || stopRequested) {
          state.status = stopRequested ? 'stopped' : 'paused';
          state.message = stopRequested ? 'Stopped after the current response.' : 'Paused after the current response.';
          await persist();
          break;
        }
      }
      if (running && state.currentIndex >= state.items.length) {
        state.status = 'completed';
        state.message = 'All queued prompts are complete.';
        await persist();
      }
    } finally {
      running = false;
      loop = null;
      renderCards();
    }
  })();
}
function handleCommand(type: string) {
  if (type === 'QUEUEIT_START') void startQueue();
  if (type === 'QUEUEIT_PAUSE') {
    pauseRequested = true;
    state.message = 'Pause requested. The current response will finish.';
    void persist();
  }
  if (type === 'QUEUEIT_STOP') {
    stopRequested = true;
    state.message = 'Stop requested. The current response will finish.';
    void persist();
  }
  if (type === 'QUEUEIT_RETRY') {
    const item = state.items[state.currentIndex];
    if (item && state.status === 'blocked') {
      item.status = 'pending';
      state.status = 'paused';
      state.message = 'Review ChatGPT first, then resume if the prompt was not sent.';
      void persist();
    }
  }
}
export default defineContentScript({
  matches: ['https://chatgpt.com/*', 'https://chat.openai.com/*'],
  runAt: 'document_idle',
  main() {
    ensureHost();
    void browser.storage.local.get(KEY).then(data => {
      const saved = data[KEY] as QueueState | undefined;
      if (saved) {
        state = saved;
        if (state.status === 'running') {
          state.status = 'blocked';
          const item = state.items[state.currentIndex];
          if (item && item.status !== 'completed') item.status = 'blocked';
          state.message = 'Queue was interrupted by a page reload. Check ChatGPT before retrying.';
          void persist();
        }
      }
      renderCards();
    }).catch(error => console.error('[QueueIt] Could not restore queue state', error));
    browser.runtime.onMessage.addListener((message: { type?: string }) => {
      if (message?.type?.startsWith('QUEUEIT_')) {
        handleCommand(message.type);
        return Promise.resolve({ ok: true });
      }
      return undefined;
    });
    const refresh = () => {
      ensureComposerActions();
    };
    observer = new MutationObserver(refresh);
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-label', 'disabled', 'data-testid'] });
    refreshTimer = window.setInterval(refresh, 700);
    document.addEventListener('keydown', event => {
      if (event.key !== 'Tab' || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      const composer = findComposer();
      if (!target || !composer || target !== composer || !isGenerating()) return;
      const text = readComposer(composer).trim();
      if (!text) return;
      event.preventDefault();
      event.stopPropagation();
      setComposer(composer, '');
      addPrompt(text, true);
    }, true);
    window.addEventListener('pagehide', () => {
      observer?.disconnect();
      window.clearInterval(refreshTimer);
      restoreNativeStop();
    }, { once: true });
  },
});
