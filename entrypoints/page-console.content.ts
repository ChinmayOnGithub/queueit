// Observe ChatGPT page console errors from the main world and forward safe text to QueueIt's isolated content script.
export default defineContentScript({
  matches: ['https://chatgpt.com/*', 'https://chat.openai.com/*'],
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    const original = window.console.error.bind(window.console);
    const stringify = (value: unknown): string => {
      if (value instanceof Error) return `${value.name}: ${value.message}\\n${value.stack ?? ''}`;
      if (typeof value === 'string') return value;
      try { return JSON.stringify(value) ?? String(value); } catch { return String(value); }
    };
    window.console.error = (...args: unknown[]) => {
      try {
        window.postMessage({ source: 'queueit-page-console', type: 'error', args: args.map(stringify).slice(0, 12) }, '*');
      } catch { /* Logging must never affect ChatGPT. */ }
      original(...args);
    };
  },
});
