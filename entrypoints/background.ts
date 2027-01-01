export default defineBackground(() => {
  console.info('[QueueIt][background] service worker initialized');
  browser.runtime.onInstalled.addListener(details => {
    console.info('[QueueIt][background] extension lifecycle', { reason: details.reason, previousVersion: details.previousVersion ?? null });
  });
  browser.runtime.onMessage.addListener((message, sender) => {
    if (message?.type === 'QUEUEIT_GET_TAB_CONTEXT') {
      return Promise.resolve({ tabId: sender.tab?.id ?? null });
    }
    return undefined;
  });

  browser.tabs.onRemoved.addListener(tabId => {
    void browser.storage.local.remove([`queueit.state.tab.${tabId}`, `queueit.trace.tab.${tabId}`]).catch(error => console.error('[QueueIt][background] tab cleanup failed', { tabId, error }));
  });
});
