import { useEffect, useState } from 'react';
type Item = { id: string; text: string; status: 'pending' | 'sending' | 'completed' | 'failed' };
type State = { status: string; items: Item[]; currentIndex: number; message?: string };
const KEY = 'queueit.state';
const empty: State = { status: 'idle', items: [], currentIndex: 0 };
export default function App() {
  const [queue, setQueue] = useState<State>(empty);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function refresh() {
    const data = await browser.storage.local.get(KEY);
    setQueue((data[KEY] as State | undefined) ?? empty);
  }
  useEffect(() => {
    void refresh();
    const listener = (changes: Record<string, { newValue?: unknown }>) => {
      if (changes[KEY]?.newValue) setQueue(changes[KEY].newValue as State);
    };
    browser.storage.onChanged.addListener(listener);
    return () => browser.storage.onChanged.removeListener(listener);
  }, []);
  async function save(items: Item[], status = 'idle') {
    const firstPending = items.findIndex(item => item.status !== 'completed');
    const next = { ...queue, items, status, currentIndex: firstPending < 0 ? items.length : firstPending, updatedAt: Date.now() };
    await browser.storage.local.set({ [KEY]: next });
    setQueue(next);
  }
  async function command(type: string) {
    setError(''); setBusy(true);
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id || !tab.url?.startsWith('https://chatgpt.com/')) {
        setError('Open a ChatGPT conversation in this tab first.'); return;
      }
      const result = await browser.tabs.sendMessage(tab.id, { type });
      if (result?.error) setError(result.error);
      await refresh();
    } catch {
      setError('Could not reach ChatGPT. Reload the ChatGPT tab and try again.');
    } finally { setBusy(false); }
  }
  const running = queue.status === 'running';
  const locked = running || queue.status === 'blocked';
  const remaining = queue.items.some(item => item.status !== 'completed');
  return <main>
    <header><div className="brand-mark">Q</div><div><h1>QueueIt</h1><p>Prompt queue for ChatGPT</p></div><span className={`status-dot ${running ? 'live' : ''}`} /></header>
    <section className="composer-card">
      <label htmlFor="prompt">Add a prompt</label>
      <textarea id="prompt" value={draft} onChange={e => setDraft(e.target.value)} placeholder="Write the next instruction…" rows={4} />
      <button className="primary full" disabled={!draft.trim() || locked} onClick={() => { void save([...queue.items, { id: crypto.randomUUID(), text: draft.trim(), status: 'pending' }], queue.status === 'completed' || queue.status === 'stopped' ? 'idle' : queue.status); setDraft(''); }}>Add to queue</button>
    </section>
    <section className="queue-section">
      <div className="section-heading"><h2>Queue</h2><span>{queue.items.length} prompts</span></div>
      {queue.items.length === 0 ? <div className="empty">Your prompts will appear here.</div> : <ol>
        {queue.items.map((item, index) => <li key={item.id}>
          <span className={`item-state ${item.status}`}>{item.status === 'completed' ? '✓' : index + 1}</span>
          <div className="item-copy"><p>{item.text}</p><small>{item.status}</small></div>
          {!locked && item.status !== 'completed' && <button className="icon-button" aria-label="Remove prompt" onClick={() => void save(queue.items.filter(x => x.id !== item.id))}>×</button>}
        </li>)}
      </ol>}
    </section>
    {queue.message && <p className={`message ${queue.status === 'blocked' ? 'warning' : ''}`}>{queue.message}</p>}
    {error && <p className="message warning">{error}</p>}
    <footer>
      {running ? <button className="secondary" disabled={busy} onClick={() => void command('QUEUEIT_PAUSE')}>Pause</button> :
        <button className="primary" disabled={busy || !remaining || queue.status === 'blocked'} onClick={() => void command('QUEUEIT_START')}>{queue.status === 'paused' ? 'Resume queue' : 'Start queue'}</button>}
      <button className="text-button" disabled={busy || !queue.items.length} onClick={() => void command('QUEUEIT_STOP')}>Stop</button>
      {queue.status === 'blocked' && <button className="secondary" disabled={busy} onClick={() => void command('QUEUEIT_RETRY')}>I checked — retry</button>}
      <button className="text-button" disabled={running || busy || !queue.items.length} onClick={() => void save([], 'idle')}>Clear</button>
    </footer>
    <p className="hint">Keep this ChatGPT tab open while the queue runs. QueueIt pauses if it cannot confirm a safe delivery.</p>
  </main>;
}
