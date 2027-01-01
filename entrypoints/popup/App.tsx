import { useEffect, useState } from 'react';

type ThemeMode = 'auto' | 'light' | 'dark';
type Settings = { theme: ThemeMode; autoSend: boolean };
type TraceEntry = { at: number; level: 'debug' | 'info' | 'warn' | 'error'; stage: string; message: string; elapsedMs?: number; meta?: Record<string, unknown> };
const KEY = 'queueit.settings';
const defaults: Settings = { theme: 'auto', autoSend: true };

export default function App() {
  const [settings, setSettings] = useState<Settings>(defaults);
  const [site, setSite] = useState('Open a ChatGPT tab to use QueueIt.');
  const [saved, setSaved] = useState(false);
  const [pageTheme, setPageTheme] = useState<'light' | 'dark'>('light');
  const [trace, setTrace] = useState<TraceEntry[]>([]);
  const [diagnosticStatus, setDiagnosticStatus] = useState('No delivery trace loaded.');
  const [tabId, setTabId] = useState<number | null>(null);

  useEffect(() => {
    void browser.storage.local.get(KEY).then(data => {
      const value = data[KEY] as Partial<Settings> | undefined;
      setSettings({ theme: value?.theme === 'light' || value?.theme === 'dark' ? value.theme : 'auto', autoSend: value?.autoSend !== false });
    });
    void browser.tabs.query({ active: true, currentWindow: true }).then(async ([tab]) => {
      const url = tab?.url ?? '';
      if (tab?.id && (url.startsWith('https://chatgpt.com/') || url.startsWith('https://chat.openai.com/'))) {
        setTabId(tab.id);
        setSite('QueueIt is active in this ChatGPT tab.');
        try {
          const result = await browser.tabs.sendMessage(tab.id, { type: 'QUEUEIT_GET_THEME' }) as { theme?: 'light' | 'dark' };
          if (result?.theme) setPageTheme(result.theme);
          const diagnostics = await browser.tabs.sendMessage(tab.id, { type: 'QUEUEIT_GET_DIAGNOSTICS' }) as { trace?: TraceEntry[]; state?: { status?: string; message?: string; itemCount?: number; currentIndex?: number } };
          if (diagnostics?.trace) { setTrace(diagnostics.trace.slice(-100).reverse()); setDiagnosticStatus(`${diagnostics.state?.status ?? 'unknown'} · ${diagnostics.state?.message ?? 'Queue state loaded'}`); }
        } catch (error) { setDiagnosticStatus(`Cannot read page diagnostics. Reload the ChatGPT tab. ${String(error)}`); }
      } else {
        setSite('Open ChatGPT in a tab to start queuing prompts.');
      }
    });
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme === 'auto' ? pageTheme : settings.theme;
  }, [settings.theme, pageTheme]);

  useEffect(() => {
    if (tabId === null) return;
    const key = `queueit.trace.tab.${tabId}`;
    const refresh = () => {
      void browser.storage.local.get(key).then(data => {
        const entries = data[key];
        if (Array.isArray(entries)) setTrace((entries as TraceEntry[]).slice(-100).reverse());
      }).catch(error => setDiagnosticStatus(`Could not refresh diagnostics: ${String(error)}`));
    };
    refresh();
    const listener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === 'local' && changes[key]) {
        const entries = changes[key].newValue;
        if (Array.isArray(entries)) setTrace((entries as TraceEntry[]).slice(-100).reverse());
      }
    };
    browser.storage.onChanged.addListener(listener);
    return () => browser.storage.onChanged.removeListener(listener);
  }, [tabId]);

  function exportDiagnostics() {
    const payload = { exportedAt: new Date().toISOString(), tabId, extension: 'QueueIt', trace };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = `queueit-diagnostics-${Date.now()}.json`; anchor.click();
    URL.revokeObjectURL(url);
  }

  async function updateSettings(patch: Partial<Settings>) {
    const next = { ...settings, ...patch };
    setSettings(next);
    await browser.storage.local.set({ [KEY]: next });
    setSaved(true);
    window.setTimeout(() => setSaved(false), 1400);
  }

  return <main>
    <header>
      <div className="brand-mark">Q</div>
      <div className="brand-copy"><h1>QueueIt</h1><p>Prompt queue settings</p></div>
    </header>

    <section className="status-panel">
      <span className="status-dot" />
      <p>{site}</p>
    </section>

    <section className="settings-section">
      <div className="section-heading"><h2>Appearance</h2><span>ChatGPT page and queue cards</span></div>
      <label htmlFor="theme">Theme</label>
      <select id="theme" value={settings.theme} onChange={event => void updateSettings({ theme: event.target.value as ThemeMode })}>
        <option value="auto">Match ChatGPT</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
      <p className="help">Match ChatGPT reads the theme used by the current chat page. Light and Dark override it.</p>
      <p className="saved" aria-live="polite">{saved ? 'Settings saved' : 'Settings are saved on this device.'}</p>
    </section>

    <section className="settings-section">
      <div className="section-heading"><h2>Queue behaviour</h2></div>
      <label htmlFor="send-mode">When ChatGPT is ready</label>
      <select id="send-mode" value={settings.autoSend ? 'auto' : 'approval'} onChange={event => void updateSettings({ autoSend: event.target.value === 'auto' })}>
        <option value="auto">Send queued prompts automatically</option>
        <option value="approval">Ask me before each prompt</option>
      </select>
      <p className="help">Automatic mode sends each queued prompt as soon as the previous response finishes. Approval mode pauses before each queued prompt until you choose Approve &amp; send.</p>
      <p className="help">QueueIt still stops if it cannot confirm whether a prompt was sent. That safety check prevents duplicate messages.</p>
    </section>

    <section className="settings-section">
      <div className="section-heading"><h2>How queues work</h2></div>
      <p className="help">Each browser tab keeps its own queue. You can run queues in separate ChatGPT tabs at the same time. The popup only holds settings; prompt lists stay inside their chat tabs.</p>
    </section>
    <section className="settings-section diagnostics">
      <div className="section-heading"><h2>Delivery diagnostics</h2><span>{trace.filter(entry => entry.level === 'error' && /^(delivery\\.|queue\\.)/.test(entry.stage)).length} delivery errors · {trace.length} events</span></div>
      <p className="help" aria-live="polite">{diagnosticStatus}</p>
      <div className="diagnostic-actions"><button type="button" onClick={exportDiagnostics} disabled={!trace.length}>Export trace (.json)</button><button type="button" onClick={() => { setTrace([]); setDiagnosticStatus('View cleared. Stored trace remains available in the chat tab.'); }}>Clear view</button></div>
      <div className="trace-list" aria-live="polite">{trace.length ? trace.slice(0, 30).map((entry, index) => <article className={`trace-entry trace-${entry.level}`} key={`${entry.at}-${index}`}><div><strong>{entry.stage}</strong><time>{new Date(entry.at).toLocaleTimeString()}</time></div><p>{entry.message}</p>{entry.elapsedMs !== undefined && <small>{entry.elapsedMs} ms</small>}</article>) : <p className="help">No trace events yet. Queue a prompt to collect a delivery trace.</p>}</div>
    </section>
    <footer><span>QueueIt · Local storage only</span></footer>
  </main>;
}
