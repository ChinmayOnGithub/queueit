type QueueItem = { id: string; text: string; status: 'pending' | 'sending' | 'completed' | 'failed' };
type QueueState = { status: 'idle' | 'running' | 'paused' | 'stopped' | 'completed' | 'blocked'; items: QueueItem[]; currentIndex: number; message?: string; updatedAt: number };
const KEY = 'queueit.state';
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
let active = false;
let sentCurrent = false;
let pauseAfterCurrent = false;
let stopAfterCurrent = false;
let loopPromise: Promise<void> | null = null;

async function readState(): Promise<QueueState> {
  const stored = await browser.storage.local.get(KEY);
  return (stored[KEY] as QueueState | undefined) ?? { status: 'idle', items: [], currentIndex: 0, updatedAt: Date.now() };
}
async function writeState(state: QueueState) {
  state.updatedAt = Date.now();
  await browser.storage.local.set({ [KEY]: state });
}
function stopButton(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-testid="stop-button"], button[aria-label="Stop generating"], button[aria-label="Stop"]');
}
function composer(): HTMLElement | null {
  return document.querySelector<HTMLElement>('#prompt-textarea[contenteditable="true"], textarea#prompt-textarea, [contenteditable="true"][data-testid="prompt-textarea"]');
}
function sendButton(): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>('button[data-testid="send-button"]');
}
function assistantMessages(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-message-author-role="assistant"]'));
}
function setComposer(el: HTMLElement, value: string) {
  el.focus();
  if (el instanceof HTMLTextAreaElement) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    setter?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    el.replaceChildren(document.createTextNode(value));
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
  }
}
async function waitUntilReady(): Promise<boolean> {
  for (let i = 0; i < 360; i++) {
    if (!active) return false;
    const input = composer();
    const hasDraft = !!input?.textContent?.trim() || (input instanceof HTMLTextAreaElement && !!input.value.trim());
    if (input && !stopButton() && !hasDraft) return true;
    await sleep(500);
  }
  return false;
}
async function deliver(item: QueueItem): Promise<'completed' | 'blocked' | 'paused'> {
  if (!(await waitUntilReady())) return active ? 'blocked' : 'paused';
  const input = composer();
  const send = sendButton();
  if (!input || !send || send.disabled) return 'blocked';
  const hasDraft = !!input.textContent?.trim() || (input instanceof HTMLTextAreaElement && !!input.value.trim());
  if (hasDraft) return 'blocked';
  const before = assistantMessages().length;
  setComposer(input, item.text);
  await sleep(200);
  const currentSend = sendButton();
  if (!currentSend || currentSend.disabled) return 'blocked';
  currentSend.click();
  sentCurrent = true;
  let sawGeneration = false;
  let stableText = '';
  let stableSince = 0;
  for (let i = 0; i < 720; i++) {
    if (!active) return 'paused';
    if (stopButton()) sawGeneration = true;
    const messages = assistantMessages();
    const last = messages[messages.length - 1];
    const text = last?.innerText?.trim() ?? '';
    if (sawGeneration && !stopButton() && messages.length > before && text.length > 0) {
      if (text !== stableText) { stableText = text; stableSince = Date.now(); }
      else if (Date.now() - stableSince >= 1800) return 'completed';
    } else {
      stableText = '';
      stableSince = 0;
    }
    await sleep(500);
  }
  return 'blocked';
}
async function runQueue() {
  if (loopPromise) return loopPromise;
  active = true;
  sentCurrent = false;
  pauseAfterCurrent = false;
  stopAfterCurrent = false;
  loopPromise = (async () => {
    try {
      let state = await readState();
      while (active && state.currentIndex < state.items.length) {
        const index = state.currentIndex;
        const item = state.items[index];
        if (!item) break;
        item.status = 'sending';
        state.status = 'running';
        state.message = 'Waiting for ChatGPT to be ready…';
        await writeState(state);
        const result = await deliver(item);
        state = await readState();
        if (result === 'paused') break;
        if (result === 'blocked') {
          item.status = 'failed';
          state.status = 'blocked';
          state.message = 'Queue paused: send or completion could not be confirmed. Check ChatGPT before retrying.';
          await writeState(state);
          break;
        }
        item.status = 'completed';
        state.currentIndex = index + 1;
        sentCurrent = false;
        if (stopAfterCurrent || pauseAfterCurrent) {
          state.status = stopAfterCurrent ? 'stopped' : 'paused';
          state.message = stopAfterCurrent ? 'Stopped after the current response. Pending prompts were kept.' : 'Paused after the current response.';
          await writeState(state);
          active = false;
          break;
        }
        state.message = '';
        await writeState(state);
      }
      state = await readState();
      if (active && state.currentIndex >= state.items.length) {
        state.status = 'completed';
        state.message = 'All prompts completed.';
        await writeState(state);
      } else if (!active && state.status === 'running') {
        state.status = 'paused';
        state.message = 'Paused by you.';
        await writeState(state);
      }
    } finally {
      active = false;
      loopPromise = null;
    }
  })();
  return loopPromise;
}
export default defineContentScript({
  matches: ['https://chatgpt.com/*'],
  main() {
    void readState().then(async state => {
      if (state.status === 'running') {
        const item = state.items[state.currentIndex];
        if (item && item.status !== 'completed') item.status = 'failed';
        state.status = 'blocked';
        state.message = 'Queue was interrupted by a tab or extension reload. Check ChatGPT before retrying to avoid a duplicate.';
        await writeState(state);
      }
    });
    browser.runtime.onMessage.addListener(async (message: { type: string }) => {
      if (message.type === 'QUEUEIT_START') {
        const state = await readState();
        if (!state.items.length) return { ok: false, error: 'Add at least one prompt first.' };
        if (state.status === 'blocked') return { ok: false, error: 'Check the current ChatGPT conversation before retrying.' };
        state.status = 'running';
        state.message = 'Queue started.';
        await writeState(state);
        if (loopPromise) await loopPromise;
        void runQueue();
        return { ok: true };
      }
      if (message.type === 'QUEUEIT_PAUSE' || message.type === 'QUEUEIT_STOP') {
        const state = await readState();
        if (sentCurrent) {
          if (message.type === 'QUEUEIT_STOP') stopAfterCurrent = true;
          else pauseAfterCurrent = true;
          state.status = 'running';
          state.message = message.type === 'QUEUEIT_STOP' ? 'Stop requested. Waiting for the current response to finish safely.' : 'Pause requested. Waiting for the current response to finish safely.';
        } else {
          active = false;
          state.status = message.type === 'QUEUEIT_STOP' ? 'stopped' : 'paused';
          state.message = message.type === 'QUEUEIT_STOP' ? 'Stopped. Pending prompts were kept.' : 'Paused by you.';
        }
        await writeState(state);
        return { ok: true };
      }
      if (message.type === 'QUEUEIT_STATUS') return { ok: true, state: await readState() };
      if (message.type === 'QUEUEIT_RETRY') {
        const state = await readState();
        if (state.status !== 'blocked') return { ok: false, error: 'Queue is not blocked.' };
        const item = state.items[state.currentIndex];
        if (!item) return { ok: false, error: 'There is no blocked prompt to retry.' };
        item.status = 'pending';
        state.status = 'paused';
        state.message = 'Check ChatGPT. Resume only if the prompt was not sent.';
        await writeState(state);
        return { ok: true };
      }
      return undefined;
    });
  },
});
