import { useEffect, useState } from 'react';

type Item = { id: string; text: string; status: 'pending' | 'sending' | 'completed' | 'blocked' };
type State = { status: string; items: Item[]; currentIndex: number; message?: string };
const KEY = 'queueit.state';
const empty: State = { status: 'idle', items: [], currentIndex: 0 };

export default function App() {
  const [queue, setQueue] = useState<State>(empty);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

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

  async function command(type: string, payload: Record<string, string> = {}) {
    setError('');
    setBusy(true);
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      const url = tab?.url ?? '';
      if (!tab?.id || !(url.startsWith('https://chatgpt.com/') || url.startsWith('https://chat.openai.com/'))) {
        setError('Open ChatGPT in the active tab to manage this queue.');
        return;
      }
      const result = await browser.tabs.sendMessage(tab.id, { type, ...payload });
      if (result?.error) setError(result.error);
      await refresh();
    } catch {
      setError('QueueIt could not reach this ChatGPT tab. Reload the tab and try again.');
    } finally {
      setBusy(false);
    }
  }

  function beginEdit(item: Item) {
    setEditing(item.id);
    setDraft(item.text);
  }
  async function saveEdit(id: string) {
    if (!draft.trim()) return;
    await command('QUEUEIT_EDIT', { id, text: draft.trim() });
    setEditing(null);
  }

  const running = queue.status === 'running';
  const remaining = queue.items.some(item => item.status !== 'completed');
  const pending = queue.items.filter(item => item.status !== 'completed');

  return <main>
    <header>
      <div className="brand-mark">Q</div>
      <div className="brand-copy"><h1>QueueIt</h1><p>ChatGPT prompt queue</p></div>
      <span className={`status-dot ${running ? 'live' : ''}`} />
    </header>

    <section className="queue-section">
      <div className="section-heading"><h2>Queue</h2><span>{pending.length} remaining · {queue.items.length} total</span></div>
      {queue.items.length === 0 ? <div className="empty">No prompts queued. Type in ChatGPT while it responds and press Enter or Tab to queue the draft.</div> :
        <ol>{queue.items.map((item, index) => <li key={item.id}>
          <span className={`item-state ${item.status}`}>{item.status === 'completed' ? '✓' : index + 1}</span>
          <div className="item-copy">
            {editing === item.id
              ? <><textarea className="edit-input" value={draft} onChange={event => setDraft(event.target.value)} /><div className="item-actions"><button disabled={busy || !draft.trim()} onClick={() => void saveEdit(item.id)}>Save</button><button className="text-button" onClick={() => setEditing(null)}>Cancel</button></div></>
              : <><p>{item.text}</p><small>{item.status === 'sending' ? 'Waiting for response' : item.status}</small>{item.status !== 'sending' && <div className="item-actions"><button disabled={busy} onClick={() => beginEdit(item)}>Edit</button><button className="text-button" disabled={busy} onClick={() => void command('QUEUEIT_DELETE', { id: item.id })}>Delete</button></div>}</>}
          </div>
        </li>)}</ol>}
    </section>

    <div className="queue-status"><span className={`status-dot ${running ? 'live' : ''}`} /><strong>{queue.status === 'running' ? 'Running' : queue.status === 'paused' ? 'Paused' : queue.status === 'blocked' ? 'Needs review' : queue.status === 'completed' ? 'Completed' : 'Ready'}</strong></div>
    {queue.message && <p className={`message ${queue.status === 'blocked' ? 'warning' : ''}`}>{queue.message}</p>}
    {error && <p className="message warning">{error}</p>}

    <footer>
      {running
        ? <button className="secondary" disabled={busy} onClick={() => void command('QUEUEIT_PAUSE')}>Pause</button>
        : <button className="primary" disabled={busy || !remaining || queue.status === 'blocked'} onClick={() => void command('QUEUEIT_START')}>{queue.status === 'paused' ? 'Resume queue' : 'Start queue'}</button>}
      <button className="text-button" disabled={busy || !queue.items.length || !running} onClick={() => void command('QUEUEIT_STOP')}>Stop</button>
      {queue.status === 'blocked' && <button className="secondary" disabled={busy} onClick={() => void command('QUEUEIT_RETRY')}>Retry after checking</button>}
    </footer>
  </main>;
}
