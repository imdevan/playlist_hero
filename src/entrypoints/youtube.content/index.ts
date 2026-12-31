import './style.css';
import { comboFromEvent, isEditableTarget } from '@/lib/hotkey';
import { DEFAULT_SETTINGS, getSettings, playlistCacheItem, recentPlaylistItem, settingsItem } from '@/lib/storage';
import type { BackgroundMessage, Binding, ContentMessage, Playlist, PlaylistEdit, RefreshResult, Settings } from '@/lib/types';
import { REMOVE_BUTTONS_ATTR, type BridgePlaylist } from '@/lib/bridge';
import { addToPlaylist, getPlaylists, onPlaylistEdit, onVideoRemoved, openSaveDialog, openSaveSheet } from './bridge-client';
import { isSaveDialogOpen, ROW_SELECTOR, startPlaylistSearch } from './search';
import { startSidebarButtons } from './sidebar';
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

    // The page script renders the trash buttons; CSS shows them only while
    // this attribute is set.
    const syncRemoveButtons = () =>
      document.documentElement.toggleAttribute(REMOVE_BUTTONS_ATTR, settings.removeButtonEnabled);
    syncRemoveButtons();
    let removing = 0;
    const unsubscribeRemoved = onVideoRemoved((e) => {
      if (e.state === 'pending') {
        removing++;
        toast(removing > 1 ? `Removing ${removing} videos…` : `Removing "${e.title}"…`, 'loading', 0);
        return;
      }
      removing = Math.max(0, removing - 1);
      if (e.state === 'error') toast(`Could not remove "${e.title}": ${e.error ?? 'unknown error'}`, 'error', 4000);
      else if (removing > 0) toast(`Removing ${removing} more…`, 'loading', 0);
      else toast(`Removed "${e.title}"`, 'success');
    });

    // --- Save buttons on suggested videos ----------------------------------
    let recent = await recentPlaylistItem.getValue();
    let sidebar: ReturnType<typeof startSidebarButtons> | null = null;
    const syncSidebar = () => {
      if (settings.sidebarButtonsEnabled && !sidebar) {
        sidebar = startSidebarButtons({
          recentTitle: () => recent?.title,
          saveToRecent: (videoId) => (recent ? saveToRecent(videoId, recent) : choosePlaylistFor(videoId)),
          choosePlaylist: choosePlaylistFor,
        });
      } else if (!settings.sidebarButtonsEnabled && sidebar) {
        sidebar.stop();
        sidebar = null;
      }
    };
    syncSidebar();
    const unwatchRecent = recentPlaylistItem.watch((value) => {
      recent = value;
      sidebar?.updateTips();
    });
    const unsubscribeEdits = onPlaylistEdit((e) => void rememberPlaylist(e));

    const unwatch = settingsItem.watch((value) => {
      settings = { ...DEFAULT_SETTINGS, ...value };
      syncSearch();
      syncRemoveButtons();
      syncSidebar();
    });
    ctx.onInvalidated(() => {
      unwatch();
      unwatchRecent();
      unsubscribeEdits();
      sidebar?.stop();
      unsubscribeRemoved();
      stopSearch?.();
      document.documentElement.removeAttribute(REMOVE_BUTTONS_ATTR);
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

    // Only a tab in view refreshes a stale cache, and it checks the age right
    // before fetching, so tabs opened together don't each refresh it.
    const refreshIfStale = async () => {
      const cache = await playlistCacheItem.getValue();
      if (Date.now() - cache.updatedAt > CACHE_MAX_AGE_MS) await refreshPlaylistCache();
    };
    let refreshQueued = false;
    const refreshWhenViewed = () => {
      if (refreshQueued || document.visibilityState !== 'visible') return;
      refreshQueued = true;
      ctx.requestIdleCallback(
        () => void refreshIfStale().catch((err) => console.debug('[Playlist Hero] cache refresh failed', err)),
        { timeout: 5000 },
      );
    };
    ctx.addEventListener(document, 'visibilitychange', refreshWhenViewed);
    refreshWhenViewed();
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

  // Stays up until one of the results below replaces it.
  if (settings.showToast) toast('Saving…', 'loading', 0);

  const target = { id: binding.playlistId, title: binding.playlistTitle };
  const result = await saveToPlaylist(videoId, target, notify);
  if (result === 'saved' && binding.closeTab) closeTabSoon(settings);
}

/** Saves the video unless it's already there, and reports the outcome. */
async function saveToPlaylist(
  videoId: string,
  playlist: Playlist,
  notify: Notify,
): Promise<'saved' | 'missing' | 'failed'> {
  try {
    const playlists = await getPlaylists(videoId);
    // Keep the settings page's list fresh as a side effect.
    void playlistCacheItem.setValue({
      playlists: playlists.map(({ id, title }) => ({ id, title })),
      updatedAt: Date.now(),
    });

    const target = playlists.find((p) => p.id === playlist.id);
    if (!target) {
      notify(`Playlist "${playlist.title}" not found`, 'error');
      return 'missing';
    }

    if (target.containsVideo) {
      notify(`Already in "${target.title}"`, 'info');
    } else {
      await addToPlaylist(videoId, target.id);
      notify(`Saved to "${target.title}"`, 'success');
    }

    return 'saved';
  } catch (err) {
    notify(`Save failed: ${err instanceof Error ? err.message : err}`, 'error');
    return 'failed';
  }
}

/** First button on a suggested video. */
async function saveToRecent(videoId: string, playlist: Playlist) {
  toast(`Saving to "${playlist.title}"…`, 'loading', 0);
  const result = await saveToPlaylist(videoId, playlist, toast);
  // Deleted, or from another account: the next click lets the user choose.
  if (result === 'missing') await recentPlaylistItem.setValue(null);
}

/** Second button on a suggested video: YouTube's Save dialog, with our search. */
async function choosePlaylistFor(videoId: string) {
  try {
    await openSaveSheet(videoId);
    if (await waitFor(isSaveDialogOpen, 4000)) return;
    // Accounts still on YouTube's older dialog.
    await openSaveDialog(videoId);
    if (!(await waitFor(isSaveDialogOpen, 3000))) toast('Could not open the "Save to playlist" dialog', 'error');
  } catch (err) {
    toast(`Could not open playlists: ${err instanceof Error ? err.message : err}`, 'error');
  }
}

/** Records the playlist a video was just saved to, however it was saved. */
async function rememberPlaylist(e: PlaylistEdit) {
  if (e.createdTitle !== undefined) return rememberCreated(e.addedVideoIds[0], e.createdTitle);
  const id = e.playlistId;
  if (!id) return;
  const cachedTitle = async () =>
    (await playlistCacheItem.getValue()).playlists.find((p) => p.id === id)?.title;
  let title = await cachedTitle();
  if (!title) {
    await refreshPlaylistCache().catch((err) => console.debug('[Playlist Hero] cache refresh failed', err));
    title = await cachedTitle();
  }
  await recentPlaylistItem.setValue({ id, title: title ?? 'recent playlist' });
}

/** The request that creates a playlist doesn't have its ID, so look it up. */
async function rememberCreated(videoId: string | undefined, title: string) {
  if (!videoId) return;
  for (const delay of [0, 500, 1000, 2000]) {
    await sleep(delay);
    try {
      const created = (await getPlaylists(videoId)).find((p) => p.containsVideo && p.title === title);
      if (created) return await recentPlaylistItem.setValue({ id: created.id, title: created.title });
    } catch (err) {
      console.debug('[Playlist Hero] could not look up the new playlist', err);
    }
  }
}

type Notify = (msg: string, kind: 'info' | 'success' | 'error') => void;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function closeTabSoon(settings: Settings) {
  setTimeout(() => {
    browser.runtime
      .sendMessage({ type: 'closeTab' } satisfies BackgroundMessage)
      .catch((err) => console.info('[Playlist Hero] close tab failed', err));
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

/**
 * Fallback: click the page's own Save button (English labels only). Not on
 * Shorts, where a tap saves to "Saved Shorts" instead of opening the dialog.
 */
function clickSaveButton(): boolean {
  if (location.pathname.startsWith('/shorts/')) return false;
  const buttons = document.querySelectorAll<HTMLElement>('ytd-watch-metadata button, #actions button');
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
  // Armed before the dialog opens, so even an instant pick is seen.
  const watcher = binding.closeTab ? closeAfterSelection(videoId, settings, notify) : null;

  try {
    if (!isSaveDialogOpen()) {
      await openSaveDialog(videoId);
      let opened = await waitFor(isSaveDialogOpen, 1500);
      if (!opened && clickSaveButton()) opened = await waitFor(isSaveDialogOpen, 1500);
      if (!opened) {
        watcher?.stop();
        notify('Could not open the "Save to playlist" dialog', 'error');
        return;
      }
    }
  } catch (err) {
    watcher?.stop();
    notify(`Could not open playlists: ${err instanceof Error ? err.message : err}`, 'error');
    return;
  }

  watcher?.dialogOpened();
}

const log = (...args: unknown[]) => console.info('[Playlist Hero]', ...args);

let disarmPrevious: (() => void) | null = null;

/** How long to keep listening after the dialog closes, for in-flight saves. */
const DISARM_GRACE_MS = 3000;

/**
 * Waits for the user to add the video to a playlist in the Save dialog, then
 * closes the tab. Toggling a playlist off doesn't count. Call `dialogOpened`
 * once the dialog is up, so it can disarm after the dialog closes.
 *
 * Primary signal: YouTube's own "add video" request (reported by the
 * background script), confirmed by checking that the playlist holds the video,
 * since YouTube can refuse an edit with a successful HTTP status. Fallback: on
 * each row click, poll YouTube for a playlist that holds the video but wasn't
 * in the baseline.
 */
function closeAfterSelection(videoId: string, settings: Settings, notify: Notify) {
  disarmPrevious?.();
  /** Identifies the current fallback loop; 0 when none is running. */
  let activeCheck = 0;
  let checks = 0;
  let done = false;
  let closedAt = 0;
  let poll: ReturnType<typeof setInterval> | undefined;

  // Playlists that already hold the video. Fetched while the dialog opens; if
  // the user picks before it arrives, it might include that pick, so it's
  // discarded and only the primary signal is used.
  let baseline: Set<string> | null = null;
  let picked = false;
  getPlaylists(videoId).then(
    (playlists) => {
      if (done) return;
      if (picked) return log('baseline discarded: a playlist was picked first');
      baseline = new Set(playlists.filter((p) => p.containsVideo).map((p) => p.id));
      log('baseline', [...baseline]);
    },
    (err) => log('baseline failed, relying on save events only', err),
  );

  const finish = async (playlistId: string, title?: string) => {
    if (done) return;
    stop();
    title ??= (await playlistCacheItem.getValue()).playlists.find((p) => p.id === playlistId)?.title;
    notify(title ? `Saved to "${title}"` : 'Saved', 'success');
    closeTabSoon(settings);
  };

  const unsubscribe = onPlaylistEdit((e) => {
    log('playlist request seen', e);
    if (done || !e.playlistId || !e.addedVideoIds.includes(videoId)) return;
    void check((p) => p.id === e.playlistId, [0, 400, 800, 1200, 1600, 2000, 3000]);
  });

  // Only one loop runs at a time: a new click or save restarts it.
  const check = async (isTarget: (p: BridgePlaylist) => boolean, delays: number[]) => {
    const id = (activeCheck = ++checks);
    try {
      for (const delay of delays) {
        await sleep(delay);
        if (done || activeCheck !== id) return;
        try {
          const playlists = await getPlaylists(videoId);
          const added = playlists.find((p) => p.containsVideo && isTarget(p));
          if (done || activeCheck !== id) return;
          log('check', added ? `added to "${added.title}"` : 'no new playlist yet');
          if (added) return void finish(added.id, added.title);
        } catch (err) {
          log('could not verify save', err);
        }
      }
    } finally {
      if (activeCheck === id) activeCheck = 0;
    }
  };

  const onClick = (e: MouseEvent) => {
    const inRow = e.composedPath().some((n) => n instanceof Element && n.matches(ROW_SELECTOR));
    log('click in dialog', inRow ? 'on a playlist row' : 'outside rows');
    if (!inRow || done) return;
    picked = true;
    const known = baseline;
    if (known) void check((p) => !known.has(p.id), [400, 800, 1200, 1600, 2000, 3000]);
  };

  // Disarm once the dialog has been gone a while and nothing is left to verify.
  const dialogOpened = () => {
    if (done) return;
    poll = setInterval(() => {
      if (isSaveDialogOpen()) {
        closedAt = 0;
        return;
      }
      closedAt ||= Date.now();
      if (!activeCheck && Date.now() - closedAt > DISARM_GRACE_MS) {
        log('dialog closed, disarmed');
        stop();
      }
    }, 500);
  };

  function stop() {
    done = true;
    clearInterval(poll);
    unsubscribe();
    document.removeEventListener('click', onClick, true);
    if (disarmPrevious === stop) disarmPrevious = null;
  }

  document.addEventListener('click', onClick, true);
  disarmPrevious = stop;
  log('armed: waiting for a playlist pick');
  return { dialogOpened, stop };
}
