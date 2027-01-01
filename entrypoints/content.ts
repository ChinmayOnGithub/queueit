import { acknowledgeQueueItem, canSubmitNextPrompt, classifySubmitObservation, firstUnfinishedIndex, isExactPromptMatch, normalizePrompt } from '../lib/delivery-contract';
type ItemStatus = 'pending' | 'approval' | 'processing' | 'sending' | 'completed' | 'blocked';
type QueueItem = { id: string; text: string; status: ItemStatus; reason?: string };
type TraceLevel = 'debug' | 'info' | 'warn' | 'error';
type TraceEntry = { at: number; level: TraceLevel; stage: string; message: string; elapsedMs?: number; meta?: Record<string, string | number | boolean | null> };
type QueueState = { status: 'idle' | 'running' | 'paused' | 'stopped' | 'completed' | 'blocked'; items: QueueItem[]; currentIndex: number; message?: string; updatedAt: number; conversationUrl?: string; inFlight?: { id: string; text: string; acknowledgedAt: number } };
const SETTINGS_KEY = 'queueit.settings';
let stateKey = 'queueit.state.unbound';
let themeMode: 'auto' | 'light' | 'dark' = 'auto';
let autoSend = true;
let boundTabId: number | null = null;
let boundUrl = location.href;
let initialized = false;
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
let state: QueueState = { status: 'idle', items: [], currentIndex: 0, updatedAt: Date.now() };
let traceEntries: TraceEntry[] = [];
let traceWrite: Promise<void> = Promise.resolve();
const TRACE_LIMIT = 400;
function trace(level: TraceLevel, stage: string, message: string, meta?: TraceEntry['meta'], elapsedMs?: number) {
  const entry: TraceEntry = { at: Date.now(), level, stage, message, ...(elapsedMs === undefined ? {} : { elapsedMs }), ...(meta ? { meta } : {}) };
  traceEntries.push(entry);
  if (traceEntries.length > TRACE_LIMIT) traceEntries.splice(0, traceEntries.length - TRACE_LIMIT);
  const key = `queueit.trace.tab.${boundTabId ?? 'fallback'}`;
  traceWrite = traceWrite.then(async () => { await browser.storage.local.set({ [key]: traceEntries }); }).catch(error => { console.error('[QueueIt] Trace persistence failed', error); });
  if (level === 'error') console.error('[QueueIt]', stage, message, meta ?? {});
  else if (level === 'warn') console.warn('[QueueIt]', stage, message, meta ?? {});
  else console.info('[QueueIt]', stage, message, meta ?? {});
  renderCards();
}
let running = false;
let pauseRequested = false;
let stopRequested = false;
let loop: Promise<void> | null = null;
const readinessWaiters = new Set<() => void>();
function wakeReadinessWaiters() { for (const wake of readinessWaiters) wake(); }
let host: HTMLElement | null = null;
let shadow: ShadowRoot | null = null;
let cards: HTMLElement | null = null;
let composerActions: HTMLElement | null = null;
let composerActionsForComposer: HTMLElement | null = null;
let queueitDispatching = false;
const nativeSendDisabledState = new WeakMap<HTMLElement, boolean>();
let observer: MutationObserver | null = null;
let refreshTimer = 0;
let routePromptOpen = false;
let routePromptElement: HTMLElement | null = null;
let observedConversationUrl = location.href;
let routeDecisionForUrl = '';


async function persist() {
  state.updatedAt = Date.now();
  await browser.storage.local.set({ [stateKey]: state });
  renderCards();
}
function findComposer(): HTMLElement | null {
  const selectors = ['#prompt-textarea', '[data-testid="prompt-textarea"]', 'form [contenteditable="true"][role="textbox"]', 'form textarea'];
  for (const selector of selectors) {
    const element = document.querySelector<HTMLElement>(selector);
    if (element?.isConnected && !element.closest('#queueit-host')) return element;
  }
  return null;
}
function readComposer(element: HTMLElement): string {
  const value = element instanceof HTMLTextAreaElement ? element.value : (element.innerText || element.textContent || '');
  return value.replace(/\u00a0/g, ' ').trim();
}
function setComposer(element: HTMLElement, value: string) {
  element.focus();
  if (element instanceof HTMLTextAreaElement) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    setter?.call(element, value);
    element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: value ? 'insertText' : 'deleteContent', data: value || null }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }
  element.focus();
  const selection = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(element);
  selection?.removeAllRanges();
  selection?.addRange(range);
  document.execCommand('delete', false);
  if (value) document.execCommand('insertText', false, value);
  element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: value ? 'insertText' : 'deleteContent', data: value || null }));
}
function composerForm(): HTMLElement | null {
  return findComposer()?.closest('form') ?? null;
}
function findButton(root: ParentNode | null, selectors: string[], terms: string[]): HTMLButtonElement | null {
  if (!root) return null;
  for (const selector of selectors) {
    const match = root.querySelector<HTMLButtonElement>(selector);
    if (match) return match;
  }
  return Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(button => {
    const label = [button.getAttribute('aria-label'), button.getAttribute('title'), button.dataset.testid].filter(Boolean).join(' ').toLowerCase();
    return terms.some(term => label.includes(term));
  }) ?? null;
}
function isActionButtonVisible(button: HTMLButtonElement): boolean {
  if (!button.isConnected || button.disabled || button.getAttribute('aria-disabled') === 'true') return false;
  const rect = button.getBoundingClientRect();
  const style = getComputedStyle(button);
  return rect.width > 0 && rect.height > 0 && style.display !== 'none'
    && style.visibility !== 'hidden' && Number(style.opacity || '1') > 0.01;
}
function stopButton(): HTMLButtonElement | null {
  const form = composerForm();
  const selectors = ['button[data-testid="stop-button"]', 'button[data-test-id="stop-button"]', 'button[data-testid*="stop" i]', 'button[data-test-id*="stop" i]', 'button[aria-label*="stop" i]', 'button[title*="stop" i]'];
  const roots: ParentNode[] = form ? [form, document] : [document];
  for (const root of roots) {
    for (const selector of selectors) {
      const candidate = Array.from(root.querySelectorAll<HTMLButtonElement>(selector))
        .find(button => !button.closest('#queueit-host') && isActionButtonVisible(button));
      if (candidate) return candidate;
    }
  }
  return null;
}
function buttonLabel(button: HTMLButtonElement): string {
  return [button.getAttribute('aria-label'), button.getAttribute('title'), button.dataset.testid, button.innerText, button.textContent].filter(Boolean).join(' ').replace(/\\s+/g, ' ').trim().toLowerCase();
}
function sendButton(): HTMLButtonElement | null {
  const composer = findComposer();
  if (!composer) return null;
  const form = composer.closest('form');
  const roots: Array<{ name: string; root: ParentNode | null }> = [
    { name: 'composer-form', root: form },
    { name: 'composer-parent', root: form?.parentElement ?? composer.parentElement },
    { name: 'composer-region', root: composer.parentElement?.parentElement ?? null },
    { name: 'composer-grand-region', root: composer.parentElement?.parentElement?.parentElement ?? null },
    { name: 'document-fallback', root: document }
  ];
  const seen = new Set<HTMLElement>();
  const candidates: Array<{ element: HTMLElement; scope: string; score: number; label: string }> = [];
  for (const scope of roots) {
    if (!scope.root) continue;
    const found = scope.root.querySelectorAll<HTMLElement>('button, [role="button"], input[type="submit"]');
    for (const element of Array.from(found)) {
      if (seen.has(element) || !element.isConnected || element.closest('#queueit-host')) continue;
      seen.add(element);
      const label = [
        element.getAttribute('aria-label'), element.getAttribute('title'),
        element.getAttribute('data-testid'), element.getAttribute('data-test-id'), element.innerText, element.textContent,
        element instanceof HTMLInputElement ? element.value : ''
      ].filter(Boolean).join(' ').replace(/\\s+/g, ' ').trim().toLowerCase();
      if (/stop|voice|microphone|dictat|audio|record|attach|upload|search|menu/.test(label)) continue;
      const testId = (element.getAttribute('data-testid') ?? element.getAttribute('data-test-id') ?? '').toLowerCase();
      const explicitSend = testId === 'send-button' || /(^|\\b)(send|submit)(\\b|$)/.test(label) || /send|submit/.test(testId);
      const submit = element instanceof HTMLButtonElement && element.type === 'submit' || element instanceof HTMLInputElement && element.type === 'submit';
      if (!explicitSend && !submit) continue;
      if (element.closest('#queueit-composer-actions')) continue;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const visible = rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      const disabled = element instanceof HTMLButtonElement ? element.disabled || element.getAttribute('aria-disabled') === 'true' : element.getAttribute('aria-disabled') === 'true';
      const associated = !!form && (element.closest('form') === form || form.contains(element));
      const score = (explicitSend ? 100 : 20) + (associated ? 35 : 0) + (visible ? 10 : 0) + (!disabled ? 5 : 0) - (scope.name === 'document-fallback' && !associated ? 25 : 0);
      candidates.push({ element, scope: scope.name, score, label });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const chosen = candidates[0];
  trace('debug', 'delivery.send-discovery', chosen ? 'Send control candidate evaluated.' : 'No valid Send control found in expanded composer scopes.',
    { scopeCount: roots.length, candidates: candidates.length, candidateDetails: candidates.slice(0, 12).map(candidate => JSON.stringify({ scope: candidate.scope, tag: candidate.element.tagName, role: candidate.element.getAttribute('role'), label: candidate.label.slice(0, 120), testId: candidate.element.getAttribute('data-testid'), disabled: candidate.element.getAttribute('aria-disabled') === 'true' || ('disabled' in candidate.element && Boolean((candidate.element as HTMLButtonElement).disabled)), score: candidate.score })).join(' | '), composerTag: composer.tagName, composerRole: composer.getAttribute('role'), formFound: !!form });
  return chosen ? chosen.element as HTMLButtonElement : null;
}
type ConversationMessage = { node: HTMLElement; role: 'user' | 'assistant' };
function collectMessageNodes(selectors: string[]): HTMLElement[] {
  // Select one representation per message. Combining nested wrappers and their
  // inner content nodes creates duplicate logical turns and breaks ordering.
  for (const selector of selectors) {
    const nodes = Array.from(document.querySelectorAll<HTMLElement>(selector))
      .filter(node => node.isConnected && !node.closest('#queueit-host'));
    if (nodes.length) return [...new Set(nodes)];
  }
  return [];
}
function userMessages(): HTMLElement[] {
  // Prefer one marker family at a time; never merge nested user wrappers.
  return collectMessageNodes([
    '[data-message-author-role="user"]',
    '[data-user-message-bubble="true"]',
    '[data-chatgpt-search-unit-key$=":user"]',
    '[data-content-search-unit-key$=":user"]',
    '[data-thread-user-message-navigation-content]'
  ]);
}
function assistantMessages(): HTMLElement[] {
  const nodes = collectMessageNodes([
    '[data-message-author-role="assistant"]',
    '[data-chatgpt-search-unit-key$=":assistant"]',
    '[data-content-search-unit-key$=":assistant"]',
    '[data-markdown-text-style="assistant-message"]'
  ]);
  if (nodes.length) return nodes;
  // Some app-shell builds expose the speaker role on an h4 and the answer in
  // its sibling. Return the enclosing search unit/parent as one logical turn.
  const units = Array.from(document.querySelectorAll<HTMLElement>('[data-conversation-role="assistant"]'))
    .map(roleNode => roleNode.closest<HTMLElement>('[data-chatgpt-search-unit-key$=":assistant"], [data-content-search-unit-key$=":assistant"]') ?? roleNode.parentElement)
    .filter((node): node is HTMLElement => !!node?.isConnected && !node.closest('#queueit-host'));
  return [...new Set(units)];
}
function messageText(node: HTMLElement, role: 'user' | 'assistant'): string {
  const selectors = role === 'assistant'
    ? '[data-markdown-text-style="assistant-message"], .markdown.prose, .prose'
    : '[data-user-message-bubble="true"]';
  const content = node.matches(selectors) ? node : node.querySelector<HTMLElement>(selectors);
  return normalizePrompt(content?.innerText || content?.textContent || node.innerText || node.textContent || '');
}
function conversationMessages(): ConversationMessage[] {
  const users = userMessages().map(node => ({ node, role: 'user' as const }));
  const assistants = assistantMessages().map(node => ({ node, role: 'assistant' as const }));
  const messages = [...users, ...assistants];
  messages.sort((a, b) => {
    if (a.node === b.node) return 0;
    const position = a.node.compareDocumentPosition(b.node);
    if (position & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
    if (position & Node.DOCUMENT_POSITION_PRECEDING) return 1;
    return 0;
  });
  return messages;
}
function isGenerating(): boolean {
  // The composer submit control changes between send and stop modes on some
  // ChatGPT layouts; other layouts expose a separate Stop button.
  const composer = findComposer();
  const form = composer?.closest('form');
  const submit = form?.querySelector<HTMLButtonElement>('#composer-submit-button, button[data-testid="stop-button"], button[data-testid="send-button"]');
  if (submit && isActionButtonVisible(submit)) {
    const mode = [submit.dataset.testid, submit.getAttribute('data-test-id'), submit.getAttribute('aria-label'), submit.title].filter(Boolean).join(' ').toLowerCase();
    if (/stop|cancel generation/.test(mode)) return true;
  }
  return !!stopButton();
}
function hasUnansweredUserTurn(): boolean {
  const messages = conversationMessages();
  const lastUserIndex = messages.map(message => message.role).lastIndexOf('user');
  if (lastUserIndex < 0) return false;
  return !messages.slice(lastUserIndex + 1).some(message =>
    message.role === 'assistant' && !!messageText(message.node, 'assistant')
  );
}
function hasAssistantResponseForLatestUser(): boolean {
  const messages = conversationMessages();
  const lastUserIndex = messages.map(message => message.role).lastIndexOf('user');
  if (lastUserIndex < 0) return true;
  return messages.slice(lastUserIndex + 1).some(message =>
    message.role === 'assistant' && !!messageText(message.node, 'assistant')
  );
}
function hasBusyGenerationIndicator(): boolean {
  const selectors = ['[aria-busy="true"]', '[data-is-streaming="true"]', '[data-streaming="true"]', '[data-message-status="streaming"]', '[data-message-status="in_progress"]', '[data-testid*="streaming" i]'];
  for (const selector of selectors) {
    for (const node of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
      if (node.closest('#queueit-host')) continue;
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      if (rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden') return true;
    }
  }
  return false;
}
function findMatchingNewUserTurn(expected: string, previous: Map<HTMLElement, string>): HTMLElement | null {
  const normalizedExpected = normalizePrompt(expected);
  // Choose the newest exact match. Repeated prompts are valid queue entries;
  // substring matching or taking the first match can bind to an older turn.
  return userMessages().filter(node => {
    const text = messageText(node, 'user');
    return isExactPromptMatch(normalizedExpected, text)
      && (!previous.has(node) || normalizePrompt(previous.get(node) ?? '') !== text);
  }).at(-1) ?? null;
}
function assistantResponseForUser(userTurn: HTMLElement, previous: Map<HTMLElement, string>): { text: string; changed: boolean } {
  const turns = conversationMessages();
  const userIndex = turns.findIndex(message => message.role === 'user' && message.node === userTurn);
  if (userIndex < 0) return { text: '', changed: false };
  const following = turns.slice(userIndex + 1);
  const nextUserIndex = following.findIndex(message => message.role === 'user');
  const responseTurns = (nextUserIndex < 0 ? following : following.slice(0, nextUserIndex))
    .filter(message => message.role === 'assistant');
  const response = responseTurns.at(-1)?.node;
  const text = response ? messageText(response, 'assistant') : '';
  const changed = !!response && !!text && (!previous.has(response) || normalizePrompt(previous.get(response) ?? '') !== text);
  return { text, changed };
}
function waitForChatMutation(timeoutMs = 150): Promise<void> {
  return new Promise(resolve => {
    let settled = false;
    const finish = () => { if (settled) return; settled = true; observer.disconnect(); clearTimeout(timer); resolve(); };
    const observer = new MutationObserver(records => {
      if (records.some(record => !(record.target instanceof Element ? record.target : record.target.parentElement)?.closest('#queueit-host'))) finish();
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-busy', 'aria-label', 'data-testid', 'data-test-id', 'data-is-streaming', 'data-streaming', 'data-message-status', 'disabled'] });
    const timer = window.setTimeout(finish, timeoutMs);
  });
}
function visibleChatGPTErrors(): Array<{ kind: string; text: string }> {
  const selectors = [
    '[role="alert"]', '[data-testid*="error" i]', '[data-testid*="toast" i]',
    '[class*="toast" i]', '[class*="error" i]', '[class*="banner" i]'
  ];
  const nodes = new Set<HTMLElement>();
  for (const selector of selectors) {
    document.querySelectorAll<HTMLElement>(selector).forEach(node => {
      if (node.closest('#queueit-host')) return;
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      if (rect.width <= 0 || rect.height <= 0 || style.display === 'none' || style.visibility === 'hidden') return;
      nodes.add(node);
    });
  }
  const patterns: Array<[string, RegExp]> = [
    ['context-limit', /context (window|length|limit)|conversation is too long|start a new chat|too many messages|maximum context|token limit|ran out of context/i],
    ['rate-limit', /rate limit|too many requests|try again later|limit reached/i],
    ['network', /network error|connection (lost|error)|unable to connect|failed to fetch/i],
    ['server', /internal server error|something went wrong|server error|error generating response/i],
    ['policy-or-refusal', /can't help with that|cannot help with that|request was rejected|unable to comply/i]
  ];
  const results: Array<{ kind: string; text: string }> = [];
  for (const node of nodes) {
    const text = (node.innerText || node.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 500);
    if (!text) continue;
    const match = patterns.find(([, pattern]) => pattern.test(text));
    if (match) results.push({ kind: match[0], text });
  }
  return results.slice(0, 8);
}
function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
}
function statusText(item: QueueItem) {
  if (item.status === 'completed') return 'Sent';
  if (item.status === 'processing') return 'Sending';
  if (item.status === 'sending') return 'Processing';
  if (item.status === 'approval') return 'Awaiting approval';
  if (item.status === 'blocked') return 'Check delivery';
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
    :host{color-scheme:light;font-family:ui-sans-serif,-apple-system,system-ui,'Segoe UI',sans-serif}*{box-sizing:border-box}
    .queue-cards{position:fixed;right:18px;bottom:18px;display:flex;flex-direction:column;align-items:flex-end;gap:8px;max-width:min(360px,calc(100vw - 24px));pointer-events:none}.active-prompt{pointer-events:auto;display:flex;align-items:center;gap:8px;max-width:320px;padding:7px 11px;border:1px solid #e8e8e8;border-radius:999px;background:#f7f7f7;color:#555;font-size:11px;line-height:16px;box-shadow:0 2px 10px #0001}.active-prompt span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.active-prompt strong{color:#16834a}.active-dot{width:7px;height:7px;border-radius:50%;background:#22a06b;flex:none}
    .queue-card{pointer-events:auto;width:320px;max-width:100%;background:#fff;color:#0d0d0d;border:1px solid #e8e8e8;border-radius:16px;box-shadow:0 6px 24px #0002;overflow:hidden}
    .card-head{display:flex;align-items:center;gap:8px;padding:9px 11px;min-height:40px}
    .number{display:grid;place-items:center;width:22px;height:22px;border-radius:9999px;background:#f3f3f3;color:#0d0d0d;font-size:12px;flex:none}
    .summary{font-size:13px;line-height:18px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;min-width:0}
    .state{font-size:11px;color:#5d5d5d;white-space:nowrap}
    .expanded{display:none;border-top:1px solid #e8e8e8;padding:10px 12px;font-size:13px;line-height:19px;white-space:pre-wrap;overflow-wrap:anywhere;max-height:180px;overflow:auto}
    .queue-card[data-expanded=true] .expanded{display:block}
    .card-actions{display:flex;gap:12px;padding:0 12px 10px;justify-content:flex-end}
    .card-actions button,.edit-actions button{border:0;background:transparent;color:#5d5d5d;font:500 12px/18px ui-sans-serif,system-ui;cursor:pointer;padding:3px 2px}
    .card-actions button.delete{color:#b42318}
    .edit-box{display:none;padding:0 10px 10px}
    .queue-card[data-editing=true] .edit-box{display:block}
    .edit-box textarea{display:block;width:100%;min-height:84px;resize:vertical;border:1px solid #d8d8d8;border-radius:10px;padding:9px;font:13px/19px ui-sans-serif,system-ui;background:transparent;color:inherit}
    .edit-actions{display:flex;justify-content:flex-end;gap:12px;padding-top:6px}
    .edit-actions .save{font-weight:650;color:inherit}
    .queue-card[data-current=true] .number{background:#e8f5ec;color:#00a240}
    :host([data-theme=dark]) .queue-card{background:#212121;color:#fff;border-color:#414141}:host([data-theme=dark]) .number{background:#414141;color:#fff}:host([data-theme=dark]) .state,[data-theme=dark] .card-actions button{color:#cdcdcd}:host([data-theme=dark]) .expanded{border-color:#414141}:host([data-theme=dark]) .edit-box textarea{border-color:#555}:host([data-theme=dark]) .queue-card[data-current=true] .number{background:#153b25;color:#72d99a}
    @media(max-width:520px){.queue-cards{right:8px;bottom:8px}.queue-card{width:min(320px,calc(100vw - 16px))}}
  `;
  syncTheme();
  cards = document.createElement('div');
  cards.className = 'queue-cards';
  shadow.append(style, cards);
  document.documentElement.append(host);
  if (!document.getElementById('queueit-composer-style')) {
    const pageStyle = document.createElement('style');
    pageStyle.id = 'queueit-composer-style';
    pageStyle.textContent = `#queueit-composer-actions{display:flex;align-items:center;gap:0;margin:0 6px 0 4px;border-radius:9999px;overflow:hidden;background:#0d0d0d;color:#fff;height:36px;box-shadow:0 1px 3px #0002;flex:none;z-index:3}#queueit-composer-actions button{height:36px;border:0;background:transparent;color:#fff;font:600 13px/20px ui-sans-serif,-apple-system,system-ui,sans-serif;padding:0 13px;cursor:pointer}#queueit-composer-actions .action-main{border-right:1px solid #ffffff44}#queueit-composer-actions button:disabled{opacity:.5;cursor:not-allowed}[data-queueit-theme=dark] #queueit-composer-actions{background:#fff}[data-queueit-theme=dark] #queueit-composer-actions button{color:#0d0d0d}`;
    (document.head ?? document.documentElement).append(pageStyle);
  }
}
function renderCards() {
  if (!host?.isConnected) ensureHost();
  if (!cards) return;
  const visible = state.items.filter(item => item.status !== 'completed');
  const active = state.inFlight ? `<div class="active-prompt"><span class="active-dot"></span><span><strong>Processing</strong> · ${escapeHtml(state.inFlight.text.replace(/\\s+/g, ' ').trim())}</span></div>` : '';
  cards.innerHTML = active + visible.map(item => {
    const index = state.items.indexOf(item);
    const current = item.status === 'sending' || index === state.currentIndex;
    return `<section class="queue-card" data-id="${escapeHtml(item.id)}" data-current="${current}">
      <div class="card-head"><span class="number">${index + 1}</span><span class="summary">${escapeHtml(item.text.replace(/\s+/g, ' ').trim())}</span><span class="state">${statusText(item)}</span></div>
      <div class="expanded">${escapeHtml(item.text)}${item.reason ? `\n\n${escapeHtml(item.reason)}` : ''}</div>
      ${item.status === 'sending' || item.status === 'processing' ? '' : `<div class="card-actions">${item.status === 'approval' ? '<button data-action="approve">Approve & send</button>' : ''}${item.status === 'blocked' ? '<button data-action="retry">I checked — retry</button>' : ''}<button data-action="edit">Edit</button><button class="delete" data-action="delete">Delete</button></div><div class="edit-box"><textarea aria-label="Edit queued prompt">${escapeHtml(item.text)}</textarea><div class="edit-actions"><button data-action="cancel">Cancel</button><button class="save" data-action="save">Save</button></div></div>`}
    </section>`;
  }).join('');
  cards.querySelectorAll<HTMLElement>('.queue-card').forEach(card => {
    const item = state.items.find(entry => entry.id === card.dataset.id);
    if (!item) return;
    card.querySelector('.card-head')?.addEventListener('click', () => {
      if (card.dataset.editing === 'true') return;
      card.dataset.expanded = card.dataset.expanded === 'true' ? 'false' : 'true';
    });
    card.querySelectorAll<HTMLButtonElement>('[data-action]').forEach(button => button.addEventListener('click', event => {
      event.stopPropagation();
      const action = button.dataset.action;
      if (action === 'approve') approveItem(item.id);
      if (action === 'retry') retryItem(item.id);
      if (action === 'edit') { card.dataset.editing = 'true'; card.querySelector('textarea')?.focus(); }
      if (action === 'cancel') { card.dataset.editing = 'false'; }
      if (action === 'save') {
        const text = card.querySelector('textarea')?.value.trim() ?? '';
        if (!text) return;
        item.text = text;
        card.dataset.editing = 'false';
        void persist();
      }
      if (action === 'delete') deleteItem(item.id);
    }));
  });
}
function detectChatGPTTheme(): 'light' | 'dark' {
  const root = document.documentElement;
  const declared = `${root.getAttribute('data-theme') ?? ''} ${root.className}`.toLowerCase();
  if (declared.includes('dark')) return 'dark';
  if (declared.includes('light')) return 'light';
  const bg = getComputedStyle(document.body).backgroundColor || getComputedStyle(root).backgroundColor;
  const match = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (match) {
    const r = Number(match[1] ?? 0), g = Number(match[2] ?? 0), b = Number(match[3] ?? 0);
    if ((r*299+g*587+b*114)/1000 < 128) return 'dark';
  }
  return 'light';
}
function syncTheme() {
  const theme = themeMode === 'auto' ? detectChatGPTTheme() : themeMode;
  if (host) host.dataset.theme = theme;
  document.documentElement?.setAttribute('data-queueit-theme', theme);
}

function queueOwnsComposer(): boolean { return state.items.length > 0 || !!state.inFlight || running; }
function syncNativeSendLock(locked: boolean) {
  const button = sendButton();
  if (!button) return;
  if (locked) {
    if (!nativeSendDisabledState.has(button)) nativeSendDisabledState.set(button, button.disabled || button.getAttribute('aria-disabled') === 'true');
    button.disabled = true; button.setAttribute('aria-disabled', 'true'); button.setAttribute('data-queueit-locked', 'true');
    button.title = 'QueueIt is active. Add this prompt to the queue instead.';
  } else if (nativeSendDisabledState.has(button)) {
    const wasDisabled = nativeSendDisabledState.get(button) ?? false;
    button.disabled = wasDisabled;
    if (wasDisabled) button.setAttribute('aria-disabled', 'true'); else button.removeAttribute('aria-disabled');
    button.removeAttribute('data-queueit-locked'); nativeSendDisabledState.delete(button);
  }
}
function ensureComposerActions() {
  if (!initialized) return;
  const form = composerForm();
  const composer = findComposer();
  if (!form || !composer) { composerActions?.remove(); composerActions = null; composerActionsForComposer = null; return; }
  const generating = isGenerating();
  const queueLocked = queueOwnsComposer();
  syncNativeSendLock(queueLocked && !queueitDispatching);
  const typed = !!readComposer(composer);
  if (!(typed && (generating || queueLocked))) { composerActions?.remove(); composerActions = null; composerActionsForComposer = null; return; }
  if (!composerActions?.isConnected || composerActionsForComposer !== composer) {
    composerActions?.remove();
    composerActions = document.createElement('div');
    composerActionsForComposer = composer;
    composerActions.id = 'queueit-composer-actions';
    composerActions.innerHTML = '<button class="action-main" type="button">Queue</button>';
    const main = composerActions.querySelector<HTMLButtonElement>('.action-main')!;
    main.addEventListener('click', () => {
      const activeComposer = findComposer();
      if (!activeComposer) {
        trace('error', 'queue.capture-composer-missing', 'Queue was clicked, but the active ChatGPT composer could not be found.');
        return;
      }
      captureDraft(activeComposer);
    });
    const nativeStop = stopButton();
    const anchor = nativeStop?.parentElement ?? form;
    anchor.insertBefore(composerActions, nativeStop ?? null);
  }
  const hasText = !!readComposer(composer);
  composerActions.querySelector<HTMLButtonElement>('.action-main')!.disabled = !hasText;
}
function captureDraft(composer: HTMLElement) {
  if (!initialized) {
    trace('warn', 'queue.capture-not-initialized', 'Queue was clicked before QueueIt finished initializing.');
    return;
  }
  const activeComposer = findComposer();
  if (!composer.isConnected || composer !== activeComposer) {
    trace('warn', 'queue.capture-stale-composer', 'The composer changed before the Queue click was handled; the current composer will be used.', { clickedComposerConnected: composer.isConnected, activeComposerFound: !!activeComposer });
    if (!activeComposer) return;
    composer = activeComposer;
  }
  const text = readComposer(composer);
  if (!text) {
    trace('warn', 'queue.capture-empty', 'Queue was clicked, but the active composer contained no prompt text.', { composerConnected: composer.isConnected, composerTag: composer.tagName, composerRole: composer.getAttribute('role') });
    return;
  }
  setComposer(composer, '');
  const item = addPrompt(text);
  syncNativeSendLock(true);
  ensureComposerActions();
  state.message = 'Prompt added to queue.';
  trace('info', 'queue.prompt-captured', 'Prompt captured from the ChatGPT composer.', { itemId: item.id, promptLength: item.text.length, autoSend, conversation: state.conversationUrl ?? currentConversationUrl() });
  void persist();
  void startQueue();
}
function addPrompt(text: string): QueueItem {
  const item: QueueItem = { id: crypto.randomUUID(), text, status: autoSend ? 'pending' : 'approval' };
  state.items.push(item);
  if (state.status === 'completed' || state.status === 'stopped') state.status = 'idle';
  state.currentIndex = state.items.findIndex(item => item.status !== 'completed');
  state.message = autoSend ? 'Prompt added. Queue will send it when ChatGPT is ready.' : 'Prompt added. Approval is required before sending.';
  void persist();
  return item;
}
function approveItem(id: string) {
  const item = state.items.find(entry => entry.id === id);
  if (!item || item.status !== 'approval') return;
  item.status = 'pending';
  item.reason = undefined;
  state.status = 'paused';
  state.message = 'Prompt approved. Queue is starting.';
  void persist();
  void startQueue();
}
function retryItem(id: string) {
  const item = state.items.find(entry => entry.id === id);
  if (!item || item.status !== 'blocked') return;
  item.status = 'pending';
  item.reason = undefined;
  state.status = 'paused';
  state.message = 'Retry requested after manual delivery check.';
  recalculateIndex();
  void persist();
  void startQueue();
}
function recalculateIndex() {
  const activeIndex = state.items.findIndex(item => item.status === 'sending');
  // Keep strict FIFO. A blocked item is still unfinished and must be resolved
  // before any later prompt can run; never jump over it during retry/reorder.
  state.currentIndex = activeIndex >= 0 ? activeIndex : firstUnfinishedIndex(state.items.map(item => item.status));
}
function deleteItem(id: string) {
  const index = state.items.findIndex(item => item.id === id);
  const item = state.items[index];
  if (!item || item.status === 'sending' || item.status === 'processing') return;
  state.items.splice(index, 1);
  recalculateIndex();
  if (!state.items.length) { state.status = 'idle'; state.currentIndex = 0; state.message = 'Queue is empty.'; }
  else if (state.status === 'blocked' && state.items[state.currentIndex]?.status !== 'blocked') state.status = 'paused';
  state.message = 'Prompt removed. Queue order updated.';
  void persist();
}
function editItem(id: string, text: string) {
  const item = state.items.find(entry => entry.id === id);
  if (!item || item.status === 'sending' || item.status === 'processing' || !text.trim()) return;
  item.text = text.trim();
  if (item.status === 'blocked') { item.status = autoSend ? 'pending' : 'approval'; item.reason = undefined; if (state.status === 'blocked') state.status = 'paused'; }
  void persist();
}
function currentConversationUrl() { return `${location.origin}${location.pathname}`; }
function hasVisibleConversationTurns(): boolean {
  return userMessages().length > 0 || assistantMessages().length > 0;
}
function isExpectedConversationActive(expectedUrl: string): boolean {
  const current = currentConversationUrl();
  if (current === expectedUrl) return true;
  // ChatGPT temporary chats can briefly fall back to "/" while retaining the
  // active conversation DOM. Accept this transient route only while its turns
  // remain present; an empty new chat is never treated as the old conversation.
  try {
    const expected = new URL(expectedUrl);
    const actual = new URL(current);
    return expected.pathname.startsWith('/c/') && actual.pathname === '/' && hasVisibleConversationTurns();
  } catch { return false; }
}
function pendingQueueItems(): QueueItem[] {
  const queued = state.items.filter(item => item.status !== 'completed');
  return state.inFlight ? [{ id: state.inFlight.id, text: state.inFlight.text, status: 'sending' as const }, ...queued] : queued;
}
function closeRoutePrompt() {
  routePromptElement?.remove();
  routePromptElement = null;
  routePromptOpen = false;
}
function showConversationChangedPrompt(previousUrl: string, nextUrl: string) {
  if (routePromptOpen || routeDecisionForUrl === nextUrl) return;
  routePromptOpen = true;
  pauseRequested = true;
  wakeReadinessWaiters();
  trace('warn', 'queue.conversation-changed', 'ChatGPT navigated to a different conversation while this tab had queued prompts.', {
    previousConversation: previousUrl, newConversation: nextUrl,
    pendingItems: pendingQueueItems().length, running, currentIndex: state.currentIndex
  });
  state.status = 'paused';
  state.message = 'Chat changed. Choose whether to move this queue to the new conversation.';
  void persist();
  const panel = document.createElement('section');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-labelledby', 'queueit-route-title');
  panel.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;padding:20px;background:#0008;pointer-events:auto;font:14px/1.5 ui-sans-serif,system-ui,sans-serif;color:#171717;';
  panel.innerHTML = `<div style="width:min(440px,100%);background:#fff;border-radius:16px;padding:20px;box-shadow:0 16px 48px #0004">
    <div style="font-size:11px;font-weight:700;letter-spacing:.08em;color:#6b5a9b;text-transform:uppercase">QueueIt · Chat changed</div>
    <h2 id="queueit-route-title" style="font-size:19px;line-height:1.3;margin:8px 0">You opened a new chat</h2>
    <p style="margin:0 0 12px;color:#444">Your existing queue belongs to the previous conversation. Do you want to continue the remaining prompts in this new chat?</p>
    <p style="margin:0 0 18px;color:#666;font-size:12px">${pendingQueueItems().length} prompt(s) remain. QueueIt will not move any prompt that may already have been sent.</p>
    <div style="display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px">
      <button data-choice="discard" style="border:1px solid #ddd;border-radius:9px;background:#fff;padding:9px 12px;color:#8b2525;cursor:pointer">Discard queue</button>
      <button data-choice="stay" style="border:1px solid #ddd;border-radius:9px;background:#f7f7f7;padding:9px 12px;color:#222;cursor:pointer">Keep paused</button>
      <button data-choice="continue" style="border:0;border-radius:9px;background:#171717;padding:9px 13px;color:#fff;font-weight:600;cursor:pointer">Continue in new chat</button>
    </div>
  </div>`;
  routePromptElement = panel;
  (shadow ?? document.documentElement).append(panel);
  panel.querySelectorAll<HTMLButtonElement>('button[data-choice]').forEach(button => button.addEventListener('click', () => {
    const choice = button.dataset.choice;
    routeDecisionForUrl = nextUrl;
    closeRoutePrompt();
    if (choice === 'continue') {
      state.conversationUrl = nextUrl;
      state.status = 'paused';
      state.message = 'Queue moved to this conversation. Resume when ready.';
      pauseRequested = false;
      trace('info', 'queue.conversation-rebound', 'User chose to continue remaining prompts in the new conversation.', { conversation: nextUrl, pendingItems: pendingQueueItems().length });
      void persist();
      if (autoSend) {
        void (async () => {
          while (loop) await sleep(100);
          await startQueue();
        })();
      }
    } else if (choice === 'discard') {
      state.items = [];
      state.currentIndex = 0;
      state.status = 'idle';
      state.conversationUrl = nextUrl;
      state.message = 'Queue discarded after conversation change.';
      pauseRequested = false;
      trace('warn', 'queue.discarded', 'User discarded the queue after opening a different conversation.');
      void persist();
    } else {
      state.status = 'paused';
      state.message = 'Queue remains paused and bound to its previous conversation.';
      trace('info', 'queue.kept-paused', 'User chose not to move the queue to the new conversation.', { originalConversation: state.conversationUrl ?? '', currentConversation: nextUrl });
      void persist();
    }
  }));
  panel.querySelector<HTMLButtonElement>('[data-choice="continue"]')?.focus();
}
function handleConversationRouteChange() {
  const nextUrl = currentConversationUrl();
  if (nextUrl === observedConversationUrl) return;
  if (state.conversationUrl && isExpectedConversationActive(state.conversationUrl)) {
    trace('debug', 'lifecycle.route-transient', 'Ignored a transient ChatGPT route change because the original conversation turns are still present.', { savedConversation: state.conversationUrl, observedUrl: observedConversationUrl, nextUrl, visibleUserTurns: userMessages().length, visibleAssistantTurns: assistantMessages().length });
    observedConversationUrl = nextUrl;
    return;
  }
  const previousUrl = observedConversationUrl;
  observedConversationUrl = nextUrl;
  trace('debug', 'lifecycle.route-change', 'ChatGPT URL changed in this tab.', { previousUrl, nextUrl });
  const pending = pendingQueueItems();
  if (pending.length && state.conversationUrl && state.conversationUrl !== nextUrl) {
    if (running) { pauseRequested = true; wakeReadinessWaiters(); }
    showConversationChangedPrompt(state.conversationUrl || previousUrl, nextUrl);
    return;
  }
  if (!pending.length) {
    state.conversationUrl = nextUrl;
    routeDecisionForUrl = '';
    void persist();
  }
}

async function waitForReady(expectedUrl: string): Promise<boolean> {
  const startedAt = Date.now();
  const quietWindowMs = 250;
  return await new Promise<boolean>(resolve => {
    let settled = false;
    let quietSince = Date.now();
    let lastSignature = '';
    let lastWaitingSignature = '';
    let quietTimer = 0;
    let timeoutTimer = 0;
    let observer: MutationObserver;
    const wake = () => evaluate();
    const finish = (ready: boolean, reason: string) => {
      if (settled) return;
      settled = true;
      if (quietTimer) clearTimeout(quietTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      observer.disconnect();
      readinessWaiters.delete(wake);
      trace(ready ? 'info' : 'warn', ready ? 'delivery.ready-gate-open' : 'delivery.ready-gate-closed', reason, {
        elapsedMs: Date.now() - startedAt,
        generationActive: isGenerating(),
        busy: hasBusyGenerationIndicator(),
        unansweredUserTurn: hasUnansweredUserTurn(),
        assistantResponsePresent: hasAssistantResponseForLatestUser(),
        composerPresent: !!findComposer()
      }, Date.now() - startedAt);
      resolve(ready);
    };
    const evaluate = () => {
      if (settled) return;
      if (!running || pauseRequested || stopRequested || !isExpectedConversationActive(expectedUrl)) {
        finish(false, 'Readiness wait cancelled by queue control or conversation change.');
        return;
      }
      const composer = findComposer();
      const signals = {
        generationActive: isGenerating(),
        busy: hasBusyGenerationIndicator(),
        unansweredUserTurn: hasUnansweredUserTurn(),
        composerEmpty: !!composer && !readComposer(composer),
        assistantResponsePresent: hasAssistantResponseForLatestUser()
      };
      const signature = JSON.stringify({
        ...signals,
        lastUser: normalizePrompt(userMessages().at(-1)?.innerText || userMessages().at(-1)?.textContent || '').slice(-300),
        lastAssistant: normalizePrompt(assistantMessages().at(-1)?.innerText || assistantMessages().at(-1)?.textContent || '').slice(-500),
        composer: composer ? readComposer(composer) : '<missing>'
      });
      if (signature !== lastSignature) { lastSignature = signature; quietSince = Date.now(); }
      if (!canSubmitNextPrompt(signals)) {
        if (quietTimer) clearTimeout(quietTimer);
        quietTimer = 0;
        if (signature !== lastWaitingSignature) {
          lastWaitingSignature = signature;
          trace('debug', 'delivery.waiting-for-idle', 'Waiting for ChatGPT generation and the prior assistant turn to finish.', signals);
        }
        return;
      }
      const remaining = quietWindowMs - (Date.now() - quietSince);
      if (remaining <= 0) {
        finish(true, 'ChatGPT is idle, the prior user turn has an assistant response, and the composer is empty.');
        return;
      }
      if (quietTimer) clearTimeout(quietTimer);
      quietTimer = window.setTimeout(evaluate, remaining);
    };
    observer = new MutationObserver(records => {
      if (records.every(record => (record.target instanceof Element ? record.target : record.target.parentElement)?.closest('#queueit-host'))) return;
      evaluate();
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-busy', 'aria-label', 'data-testid', 'data-is-streaming', 'data-streaming', 'data-message-status', 'disabled'] });
    readinessWaiters.add(wake);
    timeoutTimer = window.setTimeout(() => finish(false, 'ChatGPT did not provide a confirmed idle state before the readiness timeout.'), 5 * 60 * 1000);
    evaluate();
  });
}
async function processItem(item: QueueItem): Promise<'completed' | 'not-sent' | 'uncertain'> {
  const startedAt = Date.now();
  item.status = 'processing';
  state.message = 'Preparing the next prompt for ChatGPT…';
  await persist();
  const expectedUrl = state.conversationUrl ?? currentConversationUrl();
  trace('info', 'delivery.prepare', 'Preparing queued prompt.', { itemId: item.id, prompt: normalizePrompt(item.text).slice(0, 240), promptLength: item.text.length, conversation: expectedUrl });
  if (!isExpectedConversationActive(expectedUrl)) { trace('error', 'delivery.conversation', 'Conversation changed before submission.', { expectedUrl, actualUrl: currentConversationUrl(), visibleUserTurns: userMessages().length, visibleAssistantTurns: assistantMessages().length }); return 'not-sent'; }
  const readyAt = Date.now();
  if (!(await waitForReady(expectedUrl))) { trace('warn', 'delivery.ready', 'Composer did not become ready before the wait ended.', { running, pauseRequested, stopRequested, composerFound: !!findComposer(), generating: isGenerating() }, Date.now() - readyAt); return 'not-sent'; }
  trace('debug', 'delivery.ready', 'Composer is ready.', { waitMs: Date.now() - readyAt });
  const composer = findComposer();
  const send = sendButton();
  if (!composer) { trace('error', 'delivery.composer', 'Composer element was not found.'); return 'not-sent'; }
  if (!send) { trace('error', 'delivery.send-control', 'Send button was not found.'); return 'not-sent'; }
  // ChatGPT disables Send while the composer is empty. This is expected before
  // writing the queued prompt, so only validate the control after setComposer().
  if (send.disabled) trace('debug', 'delivery.send-control', 'Send button is disabled before composer write; this is expected for an empty composer.');
  if (readComposer(composer)) { trace('warn', 'delivery.composer', 'Composer contains a user draft; refusing to overwrite it.'); return 'not-sent'; }
  // Snapshot both node identity and text before touching the composer. ChatGPT can
  // update/recycle a turn node in place, so a count-only check can miss a real send.
  const oldUserText = new Map<HTMLElement, string>(userMessages().map(node => [node, messageText(node, 'user')] as [HTMLElement, string]));
  const oldAssistantText = new Map<HTMLElement, string>(assistantMessages().map(node => [node, messageText(node, 'assistant')] as [HTMLElement, string]));
  const expectedPrompt = normalizePrompt(item.text);
  if (!expectedPrompt) return 'not-sent';
  trace('debug', 'delivery.composer-write', 'Writing prompt to composer.', { promptLength: item.text.length, composerTag: composer.tagName, composerRole: composer.getAttribute('role'), contentEditable: composer.isContentEditable, conversation: expectedUrl, userTurnsBefore: oldUserText.size, assistantTurnsBefore: oldAssistantText.size });
  setComposer(composer, item.text);
  await sleep(300);
  const composerText = readComposer(composer);
  let updated = sendButton();
  if (composerText !== item.text.trim()) { trace('error', 'delivery.composer-verify', 'Composer text did not match the queued prompt.', { expectedLength: item.text.trim().length, actualLength: composerText.length }); return 'not-sent'; }
  if (!updated) { trace('error', 'delivery.send-control', 'Send button disappeared after composer update.'); setComposer(composer, ''); return 'not-sent'; }
  // The saved disabled state may describe the empty composer from before the
  // queued text was written. Release this owned button from its QueueIt lock;
  // after the click, the lock captures ChatGPT's new (usually empty-composer) state.
  nativeSendDisabledState.delete(updated);
  updated.disabled = false;
  updated.removeAttribute('aria-disabled');
  updated.removeAttribute('data-queueit-locked');
  updated = sendButton();
  if (!updated || updated.disabled) { syncNativeSendLock(queueOwnsComposer()); trace('error', 'delivery.send-control', 'Send button remained disabled after QueueIt released its temporary lock.'); setComposer(composer, ''); return 'not-sent'; }
  trace('info', 'delivery.composer-verified', 'Composer text and send control verified.', { elapsedMs: Date.now() - startedAt });
  // A successful click is only an attempt. Do not acknowledge until the exact
  // prompt is visible in a user turn that is new or has changed since the snapshot.
  trace('info', 'delivery.submit-attempt', 'Dispatching click on ChatGPT send control.', { buttonTestId: updated.dataset.testid ?? null, buttonLabel: updated.getAttribute('aria-label'), buttonTitle: updated.title, buttonType: updated.type, disabled: updated.disabled, associatedWithComposerForm: updated.closest('form') === composer.closest('form'), promptLength: item.text.length });
  queueitDispatching = true;
  try { updated.click(); } finally { queueitDispatching = false; syncNativeSendLock(queueOwnsComposer()); }
  const submitAt = Date.now();
  let submittedUserTurn: HTMLElement | null = null;
  for (let i = 0; i < 80; i++) {
    submittedUserTurn = findMatchingNewUserTurn(expectedPrompt, oldUserText);
    if (submittedUserTurn) break;
    await sleep(250);
  }
  const submitted = !!submittedUserTurn;
  if (!submitted) {
    const composerAfter = findComposer();
    const remainingText = composerAfter ? readComposer(composerAfter) : '<composer-missing>';
    const observation = classifySubmitObservation({ clickDispatched: true, matchingUserTurn: false, composerEmpty: remainingText === '' });
    const pageErrors = visibleChatGPTErrors();
    trace(observation === 'ambiguous' ? 'error' : 'warn', 'delivery.ack-timeout', 'Send click was dispatched but no matching new user turn was observed.', { timeoutMs: Date.now() - submitAt, observation, composerAfter: remainingText === '' ? 'empty' : remainingText === '<composer-missing>' ? 'missing' : 'still-has-text', userTurnCountBefore: oldUserText.size, userTurnCountAfter: userMessages().length, visiblePageErrors: JSON.stringify(pageErrors), url: location.href });
    return observation === 'ambiguous' ? 'uncertain' : 'not-sent';
  }
  trace('info', 'delivery.acknowledged', 'Matching user turn observed in conversation.', { itemId: item.id, prompt: expectedPrompt.slice(0, 240), acknowledgementMs: Date.now() - submitAt, userTurnCount: userMessages().length });
  item.status = 'sending';
  const acknowledgement = acknowledgeQueueItem(state.items, item.id);
  if (!acknowledgement.acknowledged) {
    trace('error', 'queue.acknowledged-item-missing', 'ChatGPT accepted a prompt but its queue item was no longer present; preserving it for manual review.', { itemId: item.id });
    return 'uncertain';
  }
  state.items = acknowledgement.pending;
  state.currentIndex = 0;
  state.inFlight = { id: item.id, text: item.text, acknowledgedAt: Date.now() };
  state.message = 'Prompt accepted by ChatGPT. Waiting for its response before sending the next prompt…';
  await persist();
  trace('info', 'response.wait-start', 'Waiting for the assistant response to this exact prompt.', { itemId: item.id, prompt: expectedPrompt.slice(0, 240), baselineAssistantTurns: oldAssistantText.size });
  let responseSeen = false;
  let lastText = '';
  let stableAt = 0;
  for (let i = 0; i < 1800; i++) {
    const currentUrl = currentConversationUrl();
    if (currentUrl !== expectedUrl && isExpectedConversationActive(expectedUrl)) {
      // Preserve the queue binding across ChatGPT's temporary-chat route fallback.
    } else if (currentUrl !== expectedUrl) {
      if (expectedUrl.endsWith('/') && new URL(currentUrl).pathname.startsWith('/c/')) {
        state.conversationUrl = currentUrl;
        await persist();
      } else { trace('error', 'response.navigation', 'Conversation changed while waiting for the response.', { expectedUrl, actualUrl: currentUrl }); return 'uncertain'; }
    }
    // Only accept an assistant turn that follows the exact user message acknowledged above.
    // This prevents an older assistant response from completing the wrong queued item.
    const refreshedUserTurn = findMatchingNewUserTurn(expectedPrompt, oldUserText);
    if (refreshedUserTurn) submittedUserTurn = refreshedUserTurn;
    const response = submittedUserTurn ? assistantResponseForUser(submittedUserTurn, oldAssistantText) : { text: '', changed: false };
    const text = response.text;
    if (response.changed && text && !responseSeen) {
      responseSeen = true;
      trace('info', 'response.first-token', 'Assistant response for the acknowledged prompt appeared.', { itemId: item.id, userTurnText: expectedPrompt.slice(0, 160), responseLength: text.length });
    }
    const pageErrors = visibleChatGPTErrors();
    if (pageErrors.length) { trace('error', 'response.chatgpt-error', 'A visible ChatGPT error or limit message appeared during response generation.', { errors: JSON.stringify(pageErrors), responseSeen, assistantTurnCount: assistantMessages().length }); return 'uncertain'; }
    if (responseSeen && text && !isGenerating() && !hasBusyGenerationIndicator()) {
      if (text !== lastText) { lastText = text; stableAt = Date.now(); }
      else if (Date.now() - stableAt >= 250) { trace('info', 'response.completed', 'The matching assistant response is stable and ChatGPT reports no active generation or busy state.', { totalMs: Date.now() - startedAt, responseLength: text.length, generationActive: isGenerating(), busy: hasBusyGenerationIndicator() }); state.inFlight = undefined; state.message = state.items.length ? 'Response complete. Preparing the next queued prompt.' : 'All queued prompts are complete.'; await persist(); return 'completed'; }
    } else { lastText = ''; stableAt = 0; }
    await waitForChatMutation(150);
  }
  trace('error', 'response.timeout', 'Assistant response did not reach a confirmed completed state.', { timeoutMs: Date.now() - startedAt, responseSeen, generating: isGenerating(), busy: hasBusyGenerationIndicator(), userTurnConnected: !!submittedUserTurn?.isConnected, userTurnCount: userMessages().length, assistantTurnCount: assistantMessages().length, currentUserText: submittedUserTurn ? messageText(submittedUserTurn, 'user').slice(0, 180) : null, visiblePageErrors: JSON.stringify(visibleChatGPTErrors()), url: location.href });
  return 'uncertain';
}
async function startQueue() {
  if (loop || running) { trace('debug', 'queue.start', 'Ignored duplicate start request because the queue is already running.'); return; }
  trace('info', 'queue.start', 'Queue execution requested.', { itemCount: state.items.length, currentIndex: state.currentIndex, autoSend });
  if (state.conversationUrl && !isExpectedConversationActive(state.conversationUrl)) {
    trace('error', 'queue.start-blocked-conversation', 'Queue start was blocked because the active conversation does not match the queue binding.', { expectedUrl: state.conversationUrl, actualUrl: currentConversationUrl(), visibleUserTurns: userMessages().length, visibleAssistantTurns: assistantMessages().length, itemCount: state.items.length, currentIndex: state.currentIndex });
    state.status = 'blocked';
    state.message = 'This queue belongs to a different ChatGPT conversation. Return to that chat before resuming.';
    await persist();
    return;
  }
  state.conversationUrl ??= currentConversationUrl();
  if (state.currentIndex >= state.items.length || state.items[state.currentIndex]?.status === 'completed') recalculateIndex();
  trace('info', 'queue.worker-started', 'Queue worker accepted the start request.', { itemCount: state.items.length, currentIndex: state.currentIndex, currentItemId: state.items[state.currentIndex]?.id ?? null, currentItemStatus: state.items[state.currentIndex]?.status ?? null, conversation: state.conversationUrl });
  running = true;
  pauseRequested = false;
  stopRequested = false;
  loop = (async () => {
    try {
      state.status = 'running';
      state.message = 'Queue is running.';
      await persist();
      while (running && state.currentIndex < state.items.length) {
        const item = state.items[state.currentIndex];
        if (!item) break;
        if (item.status === 'completed') { state.currentIndex++; continue; }
        if (!autoSend && item.status === 'pending') {
          item.status = 'approval';
          state.status = 'paused';
          state.message = 'This prompt is waiting for your approval. Choose Approve & send on its card.';
          await persist();
          break;
        }
        if (item.status === 'approval') {
          state.status = 'paused';
          state.message = 'This prompt is waiting for your approval. Choose Approve & send on its card.';
          await persist();
          break;
        }
        if (item.status === 'blocked') {
          state.status = 'blocked';
          state.message = 'This prompt needs review before it can run. Edit it or use Retry after checking ChatGPT.';
          await persist();
          break;
        }
        const result = await processItem(item);
        if (result !== 'completed') {
          const acceptedButUnfinished = state.inFlight?.id === item.id;
          if (acceptedButUnfinished) {
            state.inFlight = undefined;
            if (!state.items.some(entry => entry.id === item.id)) state.items.unshift(item);
            state.currentIndex = 0;
          }
          if (result === 'not-sent' && (pauseRequested || stopRequested)) {
            item.status = 'pending';
            state.status = stopRequested ? 'stopped' : 'paused';
            state.message = 'Queue paused before the next prompt was sent.';
          } else {
            item.status = 'blocked';
            item.reason = result === 'uncertain'
              ? 'The prompt may have been sent, but QueueIt could not confirm the finished response. Check the chat before retrying.'
              : 'QueueIt could not confirm that ChatGPT accepted the prompt. Check whether it appears in the conversation before retrying.';
            state.status = 'blocked';
            state.message = result === 'uncertain'
              ? 'ChatGPT may have received this prompt, but completion was not confirmed. Check the conversation before retrying.'
              : 'QueueIt could not confirm that ChatGPT accepted the prompt. Check the composer and try again.';
          }
          trace('error', result === 'uncertain' ? 'delivery.uncertain' : 'delivery.failed', item.reason ?? 'Delivery failed without a detailed reason.', { itemId: item.id, result, acceptedButUnfinished });
          await persist();
          break;
        }
        trace('info', 'queue.item-complete', 'Queued prompt completed and removed from the queue.', { itemId: item.id, remainingBeforeRemoval: state.items.length - 1 });
        // The acknowledged prompt already left the pending list. Its response
        // was tracked separately as the one in-flight prompt; now the next item is first.
        state.currentIndex = 0;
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
        trace('info', 'queue.completed', 'All queued prompts completed.', { itemCount: state.items.length });
        await persist();
      }
    } catch (error) {
      const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      trace('error', 'queue.unhandled-failure', 'Queue execution threw an unexpected error.', { detail });
      state.status = 'blocked';
      state.message = `Queue stopped after an internal error: ${detail}`;
      await persist();
    } finally {
      running = false;
      loop = null;
      syncNativeSendLock(queueOwnsComposer());
      ensureComposerActions();
      renderCards();
      // A prompt can be added while the worker is in its final persistence await.
      // Its start request sees the old loop and returns, so drain any pending work
      // after releasing the worker lock instead of leaving the queue stranded.
      const pendingCount = state.items.filter(item => item.status === 'pending').length;
      if (autoSend && !pauseRequested && !stopRequested && state.status !== 'blocked' && pendingCount > 0) {
        trace('info', 'queue.worker-restart', 'Pending prompts remain after worker shutdown; restarting the queue worker.', { pendingCount, currentIndex: state.currentIndex });
        void startQueue();
      }
    }
  })();
}
function handleCommand(message: { type?: string; id?: string; text?: string }) {
  if (message.type === 'QUEUEIT_START') void startQueue();
  if (message.type === 'QUEUEIT_PAUSE') { pauseRequested = true; wakeReadinessWaiters(); state.message = 'Pause requested. Current response will finish.'; void persist(); }
  if (message.type === 'QUEUEIT_STOP') { stopRequested = true; wakeReadinessWaiters(); state.message = 'Stop requested. Current response will finish.'; void persist(); }
  if (message.type === 'QUEUEIT_DELETE' && message.id) deleteItem(message.id);
  if (message.type === 'QUEUEIT_EDIT' && message.id && message.text) editItem(message.id, message.text);
  if (message.type === 'QUEUEIT_RETRY') {
    const item = state.items[state.currentIndex];
    if (item) retryItem(item.id);
  }
}
export default defineContentScript({
  matches: ['https://chatgpt.com/*', 'https://chat.openai.com/*'],
  runAt: 'document_idle',
  main() {
    ensureHost();
    void (async () => {
      const context = await browser.runtime.sendMessage({ type: 'QUEUEIT_GET_TAB_CONTEXT' }) as { tabId?: number } | undefined;
      boundTabId = typeof context?.tabId === 'number' ? context.tabId : null;
      stateKey = `queueit.state.tab.${boundTabId ?? 'fallback'}`;
      const traceKey = `queueit.trace.tab.${boundTabId ?? 'fallback'}`;
      const traceData = await browser.storage.local.get(traceKey);
      traceEntries = Array.isArray(traceData[traceKey]) ? (traceData[traceKey] as TraceEntry[]).slice(-TRACE_LIMIT) : [];
      trace('info', 'lifecycle.initialized', 'QueueIt content script initialized.', { tabId: boundTabId, url: currentConversationUrl(), restoredTraceCount: traceEntries.length });
      const settingsData = await browser.storage.local.get(SETTINGS_KEY);
      const settings = settingsData[SETTINGS_KEY] as { theme?: 'auto' | 'light' | 'dark'; autoSend?: boolean } | undefined;
      themeMode = settings?.theme ?? 'auto';
      autoSend = settings?.autoSend !== false;
      syncTheme();
      const data = await browser.storage.local.get(stateKey);
      const saved = data[stateKey] as QueueState | undefined;
      if (saved) {
        state = saved;
        for (const item of state.items) {
          if (item.status === 'blocked' && !item.reason) item.reason = 'QueueIt could not confirm delivery. Check the conversation before retrying.';
        }
        if (state.inFlight) {
          const active = state.inFlight;
          if (!state.items.some(item => item.id === active.id)) state.items.unshift({ id: active.id, text: active.text, status: 'blocked', reason: 'ChatGPT accepted this prompt, but the tab reloaded before its response was confirmed. Check the conversation before retrying.' });
          else { const activeItem = state.items.find(item => item.id === active.id)!; activeItem.status = 'blocked'; activeItem.reason = 'ChatGPT accepted this prompt, but the tab reloaded before its response was confirmed. Check the conversation before retrying.'; }
          state.inFlight = undefined;
          state.currentIndex = 0;
          state.status = 'blocked';
          state.message = 'An accepted prompt was interrupted by a page reload. Check ChatGPT before retrying.';
          void persist();
        } else if (state.status === 'running') {
          state.status = 'blocked';
          const item = state.items[state.currentIndex];
          if (item && item.status !== 'completed') {
            item.status = 'blocked';
            item.reason = 'The tab reloaded while this prompt was in progress. Check the conversation before retrying to avoid sending it twice.';
          }
          state.message = 'Queue was interrupted by a page reload. Check ChatGPT before retrying.';
          void persist();
        }
      }
      initialized = true;
      observedConversationUrl = currentConversationUrl();
      if (state.conversationUrl && state.conversationUrl !== observedConversationUrl && pendingQueueItems().length) {
        trace('warn', 'lifecycle.restored-other-conversation', 'A saved queue belongs to a different conversation than the one currently open.', { savedConversation: state.conversationUrl, currentConversation: observedConversationUrl, pendingItems: pendingQueueItems().length });
        showConversationChangedPrompt(state.conversationUrl, observedConversationUrl);
      } else if (!state.conversationUrl) {
        state.conversationUrl = observedConversationUrl;
      }
      renderCards();
      ensureComposerActions();
      const resumable = state.items.some(item => item.status === 'pending' || item.status === 'approval');
      if (autoSend && resumable && state.status !== 'blocked' && isExpectedConversationActive(state.conversationUrl ?? currentConversationUrl())) {
        trace('info', 'queue.restore-resume', 'Resuming pending queue items after content-script initialization.', { itemCount: state.items.length, currentIndex: state.currentIndex, conversation: state.conversationUrl ?? currentConversationUrl() });
        void startQueue();
      }
    })().catch(error => { const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error); trace('error', 'lifecycle.restore-failed', 'Could not restore QueueIt state.', { detail }); });
    browser.storage.onChanged.addListener((changes: Record<string, { newValue?: unknown }>, areaName: string) => {
      if (areaName === 'local' && changes[SETTINGS_KEY]) {
        const settings = changes[SETTINGS_KEY].newValue as { theme?: 'auto' | 'light' | 'dark'; autoSend?: boolean } | undefined;
        themeMode = settings?.theme ?? 'auto';
        autoSend = settings?.autoSend !== false;
        syncTheme();
        if (autoSend) {
          for (const item of state.items) if (item.status === 'approval') item.status = 'pending';
          if (state.items.some(item => item.status === 'pending')) void startQueue();
        }
      }
    });
    window.addEventListener('error', event => {
      const message = event.message || 'Uncaught page error observed.';
      if (/ResizeObserver loop (completed with undelivered notifications|limit exceeded)/i.test(message)) {
        trace('debug', 'host-page.resize-observer', 'Ignored benign host-page ResizeObserver notification.', { filename: event.filename, line: event.lineno });
        return;
      }
      trace('warn', 'host-page.window-error', message, { filename: event.filename, line: event.lineno, column: event.colno });
    });
    window.addEventListener('unhandledrejection', event => trace('warn', 'host-page.unhandled-rejection', 'Unhandled promise rejection observed on the host page.', { reason: event.reason instanceof Error ? `${event.reason.name}: ${event.reason.message}` : String(event.reason) }));
    window.addEventListener('message', event => {
      if (event.source !== window || event.data?.source !== 'queueit-page-console' || event.data?.type !== 'error') return;
      trace('error', 'host-page.console-error', 'ChatGPT page console.error captured.', { args: Array.isArray(event.data.args) ? event.data.args.map((value: unknown) => String(value)).join(' ').slice(0, 1500) : 'Console error' });
    });
    browser.runtime.onMessage.addListener((message: { type?: string; id?: string; text?: string }) => {
      if (message?.type === 'QUEUEIT_GET_THEME') return Promise.resolve({ theme: detectChatGPTTheme() });
      if (message?.type === 'QUEUEIT_GET_DIAGNOSTICS') return Promise.resolve({ trace: traceEntries.slice(-250), state: { status: state.status, message: state.message, itemCount: state.items.length, currentIndex: state.currentIndex } });
      if (message?.type?.startsWith('QUEUEIT_')) { handleCommand(message); return Promise.resolve({ ok: true }); }
      return undefined;
    });
    observer = new MutationObserver(() => ensureComposerActions());
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-label', 'title', 'disabled', 'aria-disabled', 'aria-busy', 'data-testid', 'data-is-streaming', 'data-streaming', 'data-message-status', 'class', 'style'] });
    document.addEventListener('input', () => ensureComposerActions(), true);
    document.addEventListener('compositionend', () => ensureComposerActions(), true);
    refreshTimer = window.setInterval(() => { ensureComposerActions(); syncTheme(); handleConversationRouteChange(); }, 700);
    document.addEventListener('keydown', event => {
      if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.key !== 'Tab' && event.key !== 'Enter') return;
      const composer = findComposer();
      if (!initialized || !composer || !(event.target instanceof Node) || !composer.contains(event.target)) return;
      const text = readComposer(composer);
      if (!text || (!isGenerating() && !queueOwnsComposer())) return;
      event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation(); captureDraft(composer);
    }, true);
    document.addEventListener('submit', event => {
      const form = event.target;
      if (!initialized || !(form instanceof HTMLFormElement) || form !== composerForm() || !queueOwnsComposer() || queueitDispatching) return;
      event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation();
      const composer = findComposer(); if (composer && readComposer(composer)) captureDraft(composer);
      trace('info', 'queue.native-submit-blocked', 'Blocked native form submission because QueueIt owns the composer; prompt was routed into the queue.');
    }, true);
    document.addEventListener('click', event => {
      if (!initialized || queueitDispatching || !queueOwnsComposer()) return;
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>('button, [role="button"], input[type="submit"]') : null;
      if (!target || target.closest('#queueit-host')) return;
      const native = sendButton(); if (!native || target !== native) return;
      event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation();
      const composer = findComposer(); if (composer && readComposer(composer)) captureDraft(composer);
      trace('info', 'queue.native-send-blocked', 'Blocked a native Send click while QueueIt owns the composer.');
    }, true);
    window.addEventListener('pagehide', () => {
      observer?.disconnect();
      window.clearInterval(refreshTimer);
    }, { once: true });
  },
});
