import { useEffect, useState } from 'react';

type ThemeMode = 'auto' | 'light' | 'dark';
type Settings = { theme: ThemeMode; autoSend: boolean };
type TraceEntry = { at: number; level: 'debug' | 'info' | 'warn' | 'error'; stage: string; message: string; elapsedMs?: number; meta?: Record<string, unknown> };
const KEY = 'queueit.settings';
const defaults: Settings = { theme: 'auto', autoSend: true };
const REPO = 'https://github.com/ChinmayOnGithub/queueit';
const CHROME_ZIP = 'https://github.com/ChinmayOnGithub/queueit/releases/download/latest-build/queueit-0.1.0-chrome.zip';
const FIREFOX_ZIP = 'https://github.com/ChinmayOnGithub/queueit/releases/download/latest-build/queueit-0.1.0-firefox.zip';

export default function App() {
  const [settings, setSettings] = useState<Settings>(defaults);
  const [site, setSite] = useState('Open ChatGPT in a tab to start queuing prompts.');
  const [saved, setSaved] = useState(false);
  const [pageTheme, setPageTheme] = useState<'light' | 'dark'>('light');
  const [trace, setTrace] = useState<TraceEntry[]>([]);
  const [diagnosticStatus, setDiagnosticStatus] = useState('No delivery trace loaded.');
  const [tabId, setTabId] = useState<number | null>(null);
  const [activeTab, setActiveTab] = useState<'settings' | 'about' | 'diagnostics'>('settings');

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
          const diagnostics = await browser.tabs.sendMessage(tab.id, { type: 'QUEUEIT_GET_DIAGNOSTICS' }) as { trace?: TraceEntry[]; state?: { status?: string; message?: string } };
          if (diagnostics?.trace) { setTrace(diagnostics.trace.slice(-100).reverse()); setDiagnosticStatus(`${diagnostics.state?.status ?? 'unknown'} · ${diagnostics.state?.message ?? 'Queue state loaded'}`); }
        } catch (error) { setDiagnosticStatus(`Cannot read page diagnostics. Reload the ChatGPT tab. ${String(error)}`); }
      } else setSite('Open ChatGPT in a tab to start queuing prompts.');
    });
  }, []);

  useEffect(() => { document.documentElement.dataset.theme = settings.theme === 'auto' ? pageTheme : settings.theme; }, [settings.theme, pageTheme]);

  useEffect(() => {
    if (tabId === null) return;
    const key = `queueit.trace.tab.${tabId}`;
    const listener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === 'local' && changes[key]) {
        const entries = changes[key].newValue;
        if (Array.isArray(entries)) setTrace((entries as TraceEntry[]).slice(-100).reverse());
      }
    };
    browser.storage.onChanged.addListener(listener);
    return () => browser.storage.onChanged.removeListener(listener);
  }, [tabId]);

  async function updateSettings(patch: Partial<Settings>) {
    const next = { ...settings, ...patch };
    setSettings(next);
    await browser.storage.local.set({ [KEY]: next });
    setSaved(true);
    window.setTimeout(() => setSaved(false), 1400);
  }

  async function copyDiagnostics() {
    const payload = JSON.stringify({ exportedAt: new Date().toISOString(), tabId, extension: 'QueueIt', events: trace }, null, 2);
    try {
      await navigator.clipboard.writeText(payload);
      setDiagnosticStatus('Diagnostics copied to clipboard.');
    } catch {
      const field = document.createElement('textarea');
      field.value = payload;
      field.style.position = 'fixed';
      field.style.opacity = '0';
      document.body.appendChild(field);
      field.select();
      const copied = document.execCommand('copy');
      field.remove();
      setDiagnosticStatus(copied ? 'Diagnostics copied to clipboard.' : 'Copy failed. Use Export JSON instead.');
    }
  }

  function exportDiagnostics() {
    const payload = { exportedAt: new Date().toISOString(), tabId, extension: 'QueueIt', trace };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = `queueit-diagnostics-${Date.now()}.json`; anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <main>
    <header>
      <div className="brand-mark" aria-hidden="true">Q</div>
      <div className="brand-copy"><h1>QueueIt</h1><p>Prompt queue</p></div>
      <span className="version">0.1.0</span>
    </header>
    <section className="status-panel" role="status"><span className="status-dot" /><p>{site}</p></section>
    <nav className="tabs" aria-label="QueueIt sections">
      <button className={activeTab === 'settings' ? 'active' : ''} onClick={() => setActiveTab('settings')} aria-current={activeTab === 'settings' ? 'page' : undefined}>Settings</button>
      <button className={activeTab === 'about' ? 'active' : ''} onClick={() => setActiveTab('about')} aria-current={activeTab === 'about' ? 'page' : undefined}>About</button>
      <button className={activeTab === 'diagnostics' ? 'active' : ''} onClick={() => setActiveTab('diagnostics')} aria-current={activeTab === 'diagnostics' ? 'page' : undefined}>Diagnostics</button>
    </nav>

    {activeTab === 'settings' && <div className="tab-content">
      <section className="settings-section">
        <div className="section-heading"><h2>Appearance</h2></div>
        <label htmlFor="theme">Theme</label>
        <select id="theme" value={settings.theme} onChange={event => void updateSettings({ theme: event.target.value as ThemeMode })}>
          <option value="auto">Match ChatGPT</option><option value="light">Light</option><option value="dark">Dark</option>
        </select>
        <p className="help">Use the ChatGPT theme or set a fixed theme for QueueIt.</p>
      </section>
      <section className="settings-section">
        <div className="section-heading"><h2>Queue behaviour</h2></div>
        <div className="setting-row"><div><strong>Automatic sending</strong><p>Send the next prompt when ChatGPT finishes its reply.</p></div><button type="button" role="switch" aria-checked={settings.autoSend} aria-label="Automatic sending" className={`switch ${settings.autoSend ? 'on' : ''}`} onClick={() => void updateSettings({ autoSend: !settings.autoSend })}><span /></button></div>
        <p className="help">Turn this off to review and approve each prompt before it is sent.</p>
      </section>
      <p className="saved" aria-live="polite">{saved ? 'Settings saved' : 'Settings are saved on this device.'}</p>
    </div>}

    {activeTab === 'about' && <div className="tab-content">
      <section className="settings-section">
        <h2>Queue prompts without the busywork.</h2>
        <p className="help">Add prompts to a queue in ChatGPT. QueueIt sends them one at a time and waits for each reply before moving on.</p>
      </section>
      <section className="settings-section">
        <h2>How to use</h2>
        <ol className="steps"><li>Open a ChatGPT conversation.</li><li>Open QueueIt from your browser toolbar.</li><li>Add prompts to the queue in the ChatGPT page.</li><li>Choose automatic sending or approve each prompt.</li><li>If you switch chats, choose whether to move, keep, or discard the remaining queue.</li></ol>
      </section>
      <section className="settings-section">
        <h2>Get QueueIt</h2>
        <a className="download-link" href={CHROME_ZIP} target="_blank" rel="noreferrer">Download for Chrome <span>ZIP ↗</span></a>
        <a className="download-link" href={FIREFOX_ZIP} target="_blank" rel="noreferrer">Download for Firefox <span>ZIP ↗</span></a>
        <p className="help">Download the ZIP, extract it, then load the extracted extension folder as an unpacked extension in your browser. These are build packages, not store installs.</p>
        <a className="text-link" href={REPO} target="_blank" rel="noreferrer">View source and report issues on GitHub ↗</a>
      </section>
    </div>}

    {activeTab === 'diagnostics' && <div className="tab-content diagnostics">
      <div className="section-heading"><h2>Delivery diagnostics</h2><span>{trace.filter(entry => entry.level === 'error' && /^(delivery\\.|queue\\.)/.test(entry.stage)).length} errors · {trace.length} events</span></div>
      <p className="help" aria-live="polite">{diagnosticStatus}</p>
      <div className="diagnostic-actions"><button type="button" onClick={() => void copyDiagnostics()} disabled={!trace.length}>Copy all</button><button type="button" onClick={exportDiagnostics} disabled={!trace.length}>Export JSON</button><button type="button" onClick={() => { setTrace([]); setDiagnosticStatus('View cleared. Stored trace remains available in the chat tab.'); }}>Clear view</button></div>
      <div className="trace-list" aria-live="polite">{trace.length ? trace.slice(0, 250).map((entry, index) => <article className={`trace-entry trace-${entry.level}`} key={`${entry.at}-${index}`}><div><strong>{entry.stage}</strong><time>{new Date(entry.at).toLocaleTimeString()}</time></div><p>{entry.message}</p>{entry.meta && <pre>{JSON.stringify(entry.meta, null, 2)}</pre>}{entry.elapsedMs !== undefined && <small>{entry.elapsedMs} ms</small>}</article>) : <p className="help">No trace events yet. Queue a prompt to collect a delivery trace.</p>}</div>
    </div>}
    <footer><span>QueueIt · Runs locally in your browser</span><span>{saved ? 'Saved' : ''}</span></footer>
  </main>;
}
