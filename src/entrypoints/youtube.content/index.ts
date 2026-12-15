import './style.css';
import { comboFromEvent, isEditableTarget } from '@/lib/hotkey';
import { DEFAULT_SETTINGS, getSettings, playlistCacheItem, settingsItem } from '@/lib/storage';
import type { BackgroundMessage, Binding, ContentMessage, RefreshResult, Settings } from '@/lib/types';
import { addToPlaylist, getPlaylists, openSaveDialog } from './bridge-client';
import { isSaveDialogOpen, ROW_SELECTOR, startPlaylistSearch } from './search';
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
        const binding = settings.bindings.find((b) => b.combo === combo);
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

  if (!binding.playlistId) {
    await chooseWithDialog(videoId, binding, settings, notify);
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

    if (binding.closeTab) closeTabSoon(settings);
  } catch (err) {
    notify(`Save failed: ${err instanceof Error ? err.message : err}`, 'error');
  }
}

type Notify = (msg: string, kind: 'info' | 'success' | 'error') => void;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function closeTabSoon(settings: Settings) {
  setTimeout(() => {
    void browser.runtime.sendMessage({ type: 'closeTab' } satisfies BackgroundMessage);
  }, Math.max(0, settings.closeDelayMs));
}

async function waitFor(check: () => boolean, timeoutMs: number): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (check()) return true;
    await sleep(100);
  }
  return check();
}

/** Fallback: click the page's own Save button (English labels only). */
function clickSaveButton(): boolean {
  const buttons = document.querySelectorAll<HTMLElement>(
    'ytd-watch-metadata button, ytd-reel-video-renderer[is-active] button, #actions button',
  );
  const btn = [...buttons].find(
    (b) =>
      b.getClientRects().length > 0 &&
      /save|playlist/i.test(b.getAttribute('aria-label') || b.textContent || ''),
  );
  btn?.click();
  return !!btn;
}

/** "Choose a playlist" hotkey: open YouTube's Save dialog and let the user pick. */
async function chooseWithDialog(videoId: string, binding: Binding, settings: Settings, notify: Notify) {
  // Snapshot which playlists already hold the video, so we can tell when the
  // user adds it to a new one. Started before the dialog opens so it can't
  // race the user's first click.
  const baseline = binding.closeTab
    ? getPlaylists(videoId).then((ps) => new Set(ps.filter((p) => p.containsVideo).map((p) => p.id)))
    : null;
  baseline?.catch(() => {}); // handled where awaited

  try {
    if (!isSaveDialogOpen()) {
      await openSaveDialog(videoId);
      let opened = await waitFor(isSaveDialogOpen, 1500);
      if (!opened && clickSaveButton()) opened = await waitFor(isSaveDialogOpen, 1500);
      if (!opened) {
        notify('Could not open the "Save to playlist" dialog', 'error');
        return;
      }
    }
  } catch (err) {
    notify(`Could not open playlists: ${err instanceof Error ? err.message : err}`, 'error');
    return;
  }

  if (baseline) closeAfterSelection(videoId, baseline, settings, notify);
}

let disarmPrevious: (() => void) | null = null;

/**
 * While the Save dialog is open, waits for the user to add the video to a
 * playlist, then closes the tab. Toggling a playlist off doesn't count.
 */
function closeAfterSelection(
  videoId: string,
  baseline: Promise<Set<string>>,
  settings: Settings,
  notify: Notify,
) {
  disarmPrevious?.();
  let checking = false;
  let done = false;

  const check = async () => {
    if (checking || done) return;
    checking = true;
    try {
      const before = await baseline;
      // Give YouTube time to commit the change server-side.
      for (const delay of [500, 1000, 1500]) {
        await sleep(delay);
        if (done) return;
        const added = (await getPlaylists(videoId)).find((p) => p.containsVideo && !before.has(p.id));
        if (added) {
          done = true;
          stop();
          notify(`Saved to "${added.title}"`, 'success');
          closeTabSoon(settings);
          return;
        }
      }
    } catch (err) {
      console.debug('[Playlist Hero] could not verify save', err);
    } finally {
      checking = false;
    }
  };

  const onClick = (e: MouseEvent) => {
    const inRow = e.composedPath().some((n) => n instanceof Element && n.matches(ROW_SELECTOR));
    if (inRow) void check();
  };

  // Disarm once the dialog is gone and nothing is left to verify.
  const poll = setInterval(() => {
    if (!checking && !isSaveDialogOpen()) stop();
  }, 500);

  function stop() {
    done = true;
    clearInterval(poll);
    document.removeEventListener('click', onClick, true);
    if (disarmPrevious === stop) disarmPrevious = null;
  }

  document.addEventListener('click', onClick, true);
  disarmPrevious = stop;
}
