export default defineBackground(() => {
  browser.runtime.onMessage.addListener((message, sender) => {
    if (message?.type === 'QUEUEIT_GET_TAB_CONTEXT') {
      return Promise.resolve({ tabId: sender.tab?.id ?? null });
    }
    return undefined;
  });
});
