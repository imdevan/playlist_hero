import { watchPlaylistRequests } from '@/lib/playlist-requests';
import type { BackgroundMessage, ContentMessage, RefreshResult } from '@/lib/types';

export default defineBackground(() => {
  watchPlaylistRequests();

  // Toolbar icon opens the settings page.
  browser.action.onClicked.addListener(() => {
    void browser.runtime.openOptionsPage();
  });

  browser.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === 'install') void browser.runtime.openOptionsPage();
  });

  browser.runtime.onMessage.addListener((msg: BackgroundMessage, sender, sendResponse) => {
    switch (msg?.type) {
      case 'closeTab':
        if (sender.tab?.id != null) void browser.tabs.remove(sender.tab.id);
        return;
      case 'refreshPlaylists':
        refreshFromYouTubeTab().then(sendResponse);
        return true; // async response
    }
  });
});

/** Asks an open YouTube tab to fetch the user's playlists into the cache. */
async function refreshFromYouTubeTab(): Promise<RefreshResult> {
  const tabs = await browser.tabs.query({ url: 'https://www.youtube.com/*' });
  if (!tabs.length) {
    return { ok: false, error: 'Open youtube.com (signed in) in a tab, then try again.' };
  }
  let lastError = 'No YouTube tab responded. Reload a YouTube tab and try again.';
  // Prefer the most recently used tab.
  tabs.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  for (const tab of tabs) {
    if (tab.id == null) continue;
    try {
      const res = (await browser.tabs.sendMessage(tab.id, {
        type: 'refreshPlaylists',
      } satisfies ContentMessage)) as RefreshResult | undefined;
      if (res?.ok) return res;
      if (res) lastError = res.error;
    } catch {
      // Content script not injected in this tab (e.g. opened before install).
    }
  }
  return { ok: false, error: lastError };
}
