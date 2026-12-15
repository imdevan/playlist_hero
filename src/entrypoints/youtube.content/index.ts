import './style.css';
import { comboFromEvent, isEditableTarget } from '@/lib/hotkey';
import { DEFAULT_SETTINGS, getSettings, playlistCacheItem, settingsItem } from '@/lib/storage';
import type { BackgroundMessage, Binding, ContentMessage, RefreshResult, Settings } from '@/lib/types';
import { addToPlaylist, getPlaylists } from './bridge-client';
import { startPlaylistSearch } from './search';
import { toast } from './toast';
import { currentVideoId, FALLBACK_VIDEO_ID } from './video';

const CACHE_MAX_AGE_MS = 60 * 60 * 1000;

export default defineContentScript({
  matches: ['https://www.youtube.com/*'],
  runAt: 'document_idle',
  async main(ctx) {
    let settings: Settings = await getSettings();
    let stopSearch: (() => void) | null = null;

    const syncSearch = () => {
      if (settings.searchEnabled && !stopSearch) {
        stopSearch = startPlaylistSearch({ autofocus: () => settings.searchAutofocus });
      } else if (!settings.searchEnabled && stopSearch) {
        stopSearch();
        stopSearch = null;
      }
    };
    syncSearch();

    const unwatch = settingsItem.watch((value) => {
      settings = { ...DEFAULT_SETTINGS, ...value };
      syncSearch();
    });
    ctx.onInvalidated(() => {
      unwatch();
      stopSearch?.();
    });

    // --- Hotkeys -----------------------------------------------------------
    let busy = false;
    ctx.addEventListener(
      window,
      'keydown',
      (e) => {
        if (e.repeat || isEditableTarget(e.target)) return;
        const combo = comboFromEvent(e);
        if (!combo) return;
        const binding = settings.bindings.find((b) => b.combo === combo && b.playlistId);
        if (!binding) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (busy) return;
        busy = true;
        saveWithHotkey(binding, settings).finally(() => (busy = false));
      },
      { capture: true },
    );

    // --- Playlist cache for the settings page ------------------------------
    browser.runtime.onMessage.addListener((msg: ContentMessage, _sender, sendResponse) => {
      if (msg?.type !== 'refreshPlaylists') return;
      refreshPlaylistCache()
        .then((count): RefreshResult => ({ ok: true, count }))
        .catch((err: Error): RefreshResult => ({ ok: false, error: err.message }))
        .then(sendResponse);
      return true; // async response
    });

    const cache = await playlistCacheItem.getValue();
    if (Date.now() - cache.updatedAt > CACHE_MAX_AGE_MS) {
      refreshPlaylistCache().catch((err) => console.debug('[Playlist Hero] cache refresh failed', err));
    }
  },
});

async function refreshPlaylistCache(videoId = currentVideoId() ?? FALLBACK_VIDEO_ID): Promise<number> {
  const playlists = await getPlaylists(videoId);
  await playlistCacheItem.setValue({
    playlists: playlists.map(({ id, title }) => ({ id, title })),
    updatedAt: Date.now(),
  });
  return playlists.length;
}

async function saveWithHotkey(binding: Binding, settings: Settings) {
  const notify = (msg: string, kind: 'info' | 'success' | 'error') => {
    if (settings.showToast || kind === 'error') toast(msg, kind);
  };

  const videoId = currentVideoId();
  if (!videoId) {
    notify('Playlist Hero: no video on this page', 'error');
    return;
  }

  try {
    const playlists = await getPlaylists(videoId);
    // Keep the settings page's list fresh as a side effect.
    void playlistCacheItem.setValue({
      playlists: playlists.map(({ id, title }) => ({ id, title })),
      updatedAt: Date.now(),
    });

    const target = playlists.find((p) => p.id === binding.playlistId);
    const title = target?.title ?? binding.playlistTitle;
    if (!target) {
      notify(`Playlist "${binding.playlistTitle}" not found`, 'error');
      return;
    }

    if (target.containsVideo) {
      notify(`Already in "${title}"`, 'info');
    } else {
      await addToPlaylist(videoId, binding.playlistId);
      notify(`Saved to "${title}"`, 'success');
    }

    if (binding.closeTab) {
      setTimeout(() => {
        void browser.runtime.sendMessage({ type: 'closeTab' } satisfies BackgroundMessage);
      }, Math.max(0, settings.closeDelayMs));
    }
  } catch (err) {
    notify(`Save failed: ${err instanceof Error ? err.message : err}`, 'error');
  }
}
