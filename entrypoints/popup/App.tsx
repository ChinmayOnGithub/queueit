import { useEffect, useState } from 'react';

type ThemeMode = 'auto' | 'light' | 'dark';
type Settings = { theme: ThemeMode; autoSend: boolean };
const KEY = 'queueit.settings';
const defaults: Settings = { theme: 'auto', autoSend: true };

export default function App() {
  const [settings, setSettings] = useState<Settings>(defaults);
  const [site, setSite] = useState('Open a ChatGPT tab to use QueueIt.');
  const [saved, setSaved] = useState(false);
  const [pageTheme, setPageTheme] = useState<'light' | 'dark'>('light');

  useEffect(() => {
    void browser.storage.local.get(KEY).then(data => {
      const value = data[KEY] as Partial<Settings> | undefined;
      setSettings({ theme: value?.theme === 'light' || value?.theme === 'dark' ? value.theme : 'auto', autoSend: value?.autoSend !== false });
    });
    void browser.tabs.query({ active: true, currentWindow: true }).then(async ([tab]) => {
      const url = tab?.url ?? '';
      if (tab?.id && (url.startsWith('https://chatgpt.com/') || url.startsWith('https://chat.openai.com/'))) {
        setSite('QueueIt is active in this ChatGPT tab.');
        try {
          const result = await browser.tabs.sendMessage(tab.id, { type: 'QUEUEIT_GET_THEME' }) as { theme?: 'light' | 'dark' };
          if (result?.theme) setPageTheme(result.theme);
        } catch { /* The page may need a reload after installing QueueIt. */ }
      } else {
        setSite('Open ChatGPT in a tab to start queuing prompts.');
      }
    });
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme === 'auto' ? pageTheme : settings.theme;
  }, [settings.theme, pageTheme]);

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
    <footer><span>QueueIt · Local storage only</span></footer>
  </main>;
}
