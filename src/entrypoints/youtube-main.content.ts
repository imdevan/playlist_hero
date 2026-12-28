import {
  BRIDGE_SOURCE,
  REMOVE_BUTTONS_ATTR,
  type BridgeEnvelope,
  type BridgeEvent,
  type BridgePlaylist,
  type BridgeRequest,
  type PlaylistEditEvent,
  type VideoRemovedEvent,
} from '@/lib/bridge';
import { svgIcon } from '@/lib/icon';

/**
 * Runs in YouTube's own JS world. Talks to YouTube's InnerTube API with the
 * signed-in user's session (the same endpoints the native "Save" dialog uses).
 */
export default defineContentScript({
  matches: ['https://www.youtube.com/*'],
  world: 'MAIN',
  runAt: 'document_start',
  main() {
    watchPlaylistEdits();
    renderRemoveButtons();
    window.addEventListener('message', async (event) => {
      if (event.source !== window) return;
      const msg = event.data as BridgeEnvelope;
      if (!msg || msg.source !== BRIDGE_SOURCE || msg.dir !== 'req' || !msg.request) return;

      const reply = (data: Partial<BridgeEnvelope>) =>
        window.postMessage(
          { source: BRIDGE_SOURCE, dir: 'res', id: msg.id, ...data } satisfies BridgeEnvelope,
          location.origin,
        );

      try {
        reply({ ok: true, result: await handle(msg.request) });
      } catch (err) {
        reply({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    });
  },
});

/**
 * Wraps the page's fetch to report playlist edits YouTube's own Save dialog
 * makes, once the server has answered. Lets the content script know a save
 * really happened without re-querying (which can lag behind).
 */
function watchPlaylistEdits() {
  const origFetch = window.fetch;
  window.fetch = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
    let endpoint: string | undefined;
    let body: Request | RequestInit['body'];
    try {
      const url = input instanceof Request ? input.url : String(input);
      endpoint = url.match(/\/youtubei\/v1\/([^?]*playlist[^?]*)/)?.[1];
      // Clone before fetching: fetch consumes the request's body, and a used
      // request can't be cloned. A body in `init` overrides the request's own.
      if (endpoint) body = init?.body ?? (input instanceof Request ? input.clone() : undefined);
    } catch {
      endpoint = undefined; // never break the page's request
    }
    const promise = origFetch.call(this, input, init);
    if (endpoint) void report(endpoint, body, promise);
    return promise;
  } as typeof fetch;
}

async function report(
  endpoint: string,
  requestBody: Request | RequestInit['body'],
  promise: Promise<Response>,
) {
  try {
    // Clone the response as soon as it arrives: once the page has read it, it
    // can't be cloned, and reading the request body may take longer than that.
    const [raw, res] = await Promise.all([
      readBody(requestBody),
      promise.then((r) => r.clone()),
    ]);
    const body = raw ? JSON.parse(raw) : {};
    const addedVideoIds: string[] = (body.actions ?? [])
      .filter((a: any) => a?.action === 'ACTION_ADD_VIDEO' && a.addedVideoId)
      .map((a: any) => a.addedVideoId);
    // "New playlist" in the Save dialog creates it with the video already in.
    const creates = endpoint === 'playlist/create' && body.videoIds?.length > 0;
    let ok = res.ok;
    let created: PlaylistEditEvent['created'];
    if (ok && (addedVideoIds.length || creates)) {
      const data = await res.json().catch(() => null);
      if (data?.status && data.status !== 'STATUS_SUCCEEDED') ok = false;
      if (creates && data?.playlistId) created = { id: data.playlistId, title: textOf(body.title) };
    }
    const event: BridgeEvent = {
      kind: 'playlistEdit',
      endpoint,
      ok,
      playlistId: body.playlistId,
      addedVideoIds,
      created,
    };
    window.postMessage({ source: BRIDGE_SOURCE, dir: 'evt', id: '', event } satisfies BridgeEnvelope, location.origin);
  } catch {
    /* ignore: diagnostics only */
  }
}

/** The request body as text. YouTube's own requests are usually gzipped. */
async function readBody(body: Request | RequestInit['body']): Promise<string | undefined> {
  if (body == null || typeof body === 'string') return body ?? undefined;
  const bytes = new Uint8Array(await (body instanceof Request ? body : new Response(body)).arrayBuffer());
  const gzipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (!gzipped) return new TextDecoder().decode(bytes);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

async function handle(req: BridgeRequest): Promise<unknown> {
  switch (req.kind) {
    case 'ping':
      return 'pong';
    case 'getPlaylists':
      return getPlaylists(req.videoId);
    case 'addToPlaylist':
      return addToPlaylist(req.videoId, req.playlistId);
    case 'openSaveDialog':
      return openSaveDialog(req.videoId);
    case 'openSaveSheet':
      return openSaveSheet(req.videoId);
  }
}

/**
 * Asks YouTube's app shell to run the same command its "Save" button runs,
 * which opens the native "Save to playlist" dialog. Language-independent and
 * works even when the Save button is tucked into the overflow menu.
 */
function openSaveDialog(videoId: string): boolean {
  if (location.pathname.startsWith('/shorts/')) return openShortsSaveSheet();
  const app = document.querySelector('ytd-app');
  if (!app) return false;
  app.dispatchEvent(
    new CustomEvent('yt-action', {
      bubbles: true,
      composed: true,
      detail: {
        actionName: 'yt-service-request',
        args: [app, { addToPlaylistServiceEndpoint: { videoId } }],
        returnValue: [],
      },
    }),
  );
  return true;
}

/**
 * Shorts ignore `addToPlaylistServiceEndpoint`, and tapping their Save button
 * saves straight to "Saved Shorts". The playlist sheet is the button's
 * long-press command, so run that through YouTube's command executor,
 * dispatched from the button so the sheet is anchored next to it.
 */
function openShortsSaveSheet(): boolean {
  const bar = activeShortsActionBar();
  if (!bar) return false;
  for (const toggle of bar.querySelectorAll<HTMLElement>('toggle-button-view-model')) {
    const data = (toggle as any).data ?? (toggle as any).__data;
    const command =
      data?.defaultButtonViewModel?.buttonViewModel?.onLongPress?.innertubeCommand ??
      data?.toggledButtonViewModel?.buttonViewModel?.onLongPress?.innertubeCommand;
    if (!isAddToPlaylistSheet(command)) continue;
    runCommand(command, toggle.querySelector('button') ?? toggle);
    return true;
  }
  return false;
}

/** Runs a YouTube command as if `anchor` had been clicked; sheets open next to it. */
function runCommand(command: unknown, anchor: Element) {
  anchor.dispatchEvent(
    new CustomEvent('yt-action', {
      bubbles: true,
      composed: true,
      detail: {
        actionName: 'yt-command-executor-command',
        args: [{ commandExecutorCommand: { commands: [command] } }, anchor],
        optionalAction: false,
        returnValue: [],
      },
    }),
  );
}

/**
 * Runs the command behind "Save to playlist" in a suggested video's own ⋮
 * menu, which opens YouTube's newer save sheet next to that menu button.
 */
function openSaveSheet(videoId: string): boolean {
  const card = document
    .querySelector(`yt-lockup-view-model a[href*="v=${CSS.escape(videoId)}"]`)
    ?.closest('yt-lockup-view-model');
  if (!card) return false;
  // The panel's params are a protobuf message holding only the video ID:
  // field 111 { field 1: id }.
  const id = `\x0a${String.fromCharCode(videoId.length)}${videoId}`;
  const params = encodeURIComponent(
    btoa(`\xfa\x06${String.fromCharCode(id.length)}${id}`).replace(/\+/g, '-').replace(/\//g, '_'),
  );
  const command = {
    showSheetCommand: {
      panelLoadingStrategy: { requestTemplate: { panelId: 'PAadd_to_playlist', params } },
    },
  };
  runCommand(command, card.querySelector('.ytLockupMetadataViewModelMenuButton button') ?? card);
  return true;
}

function isAddToPlaylistSheet(command: any): boolean {
  return command?.showSheetCommand?.panelLoadingStrategy?.requestTemplate?.panelId === 'PAadd_to_playlist';
}

/** The action bar of the Short in view (several stay rendered while scrolling). */
function activeShortsActionBar(): HTMLElement | null {
  const mid = window.innerHeight / 2;
  let best: HTMLElement | null = null;
  let bestDist = Infinity;
  for (const bar of document.querySelectorAll<HTMLElement>('reel-action-bar-view-model')) {
    const r = bar.getBoundingClientRect();
    if (!r.height) continue;
    const dist = Math.abs(r.top + r.height / 2 - mid);
    if (dist < bestDist) {
      bestDist = dist;
      best = bar;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// InnerTube helpers

interface YtCfg {
  get?: (key: string) => unknown;
  data_?: Record<string, unknown>;
}

function cfg<T = unknown>(key: string): T | undefined {
  const yt = (window as unknown as { ytcfg?: YtCfg }).ytcfg;
  if (!yt) return undefined;
  return (yt.get?.(key) ?? yt.data_?.[key]) as T | undefined;
}

function getCookie(name: string): string | undefined {
  for (const part of document.cookie.split('; ')) {
    const eq = part.indexOf('=');
    if (part.slice(0, eq) === name) return decodeURIComponent(part.slice(eq + 1));
  }
  return undefined;
}

async function sha1Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(input));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function authorizationHeader(): Promise<string> {
  const ts = Math.floor(Date.now() / 1000);
  const origin = location.origin;
  const hash = async (secret: string) => `${ts}_${await sha1Hex(`${ts} ${secret} ${origin}`)}`;

  const parts: string[] = [];
  const sapisid = getCookie('SAPISID') ?? getCookie('__Secure-3PAPISID');
  if (sapisid) parts.push(`SAPISIDHASH ${await hash(sapisid)}`);
  const p1 = getCookie('__Secure-1PAPISID');
  if (p1) parts.push(`SAPISID1PHASH ${await hash(p1)}`);
  const p3 = getCookie('__Secure-3PAPISID');
  if (p3) parts.push(`SAPISID3PHASH ${await hash(p3)}`);

  if (!parts.length) throw new Error('Not signed in to YouTube');
  return parts.join(' ');
}

async function innertube<T = any>(endpoint: string, body: Record<string, unknown>): Promise<T> {
  const context = cfg<Record<string, unknown>>('INNERTUBE_CONTEXT');
  if (!context) throw new Error('YouTube config not loaded yet, try again');

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: await authorizationHeader(),
    'X-Origin': location.origin,
    'X-Goog-AuthUser': String(cfg('SESSION_INDEX') ?? '0'),
    'X-Youtube-Client-Name': String(cfg('INNERTUBE_CONTEXT_CLIENT_NAME') ?? '1'),
    'X-Youtube-Client-Version': String(cfg('INNERTUBE_CLIENT_VERSION') ?? ''),
  };
  const pageId = cfg<string>('DELEGATED_SESSION_ID');
  if (pageId) headers['X-Goog-PageId'] = pageId; // brand accounts

  const apiKey = cfg<string>('INNERTUBE_API_KEY');
  const url = `/youtubei/v1/${endpoint}?prettyPrint=false${apiKey ? `&key=${apiKey}` : ''}`;

  const res = await fetch(url, {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify({ context, ...body }),
  });
  if (!res.ok) throw new Error(`YouTube API error ${res.status}`);
  return res.json();
}

function textOf(node: any): string {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.simpleText) return node.simpleText;
  if (Array.isArray(node.runs)) return node.runs.map((r: any) => r.text).join('');
  if (typeof node.content === 'string') return node.content;
  return '';
}

/** Walks the response looking for playlist option entries (format-tolerant). */
function collectPlaylists(root: unknown): BridgePlaylist[] {
  const out = new Map<string, BridgePlaylist>();
  const visit = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(visit);
    if (typeof node.playlistId === 'string' && 'containsSelectedVideos' in node) {
      out.set(node.playlistId, {
        id: node.playlistId,
        title: textOf(node.title) || node.playlistId,
        containsVideo: node.containsSelectedVideos === 'ALL',
      });
      return;
    }
    for (const value of Object.values(node)) visit(value);
  };
  visit(root);
  return [...out.values()];
}

async function getPlaylists(videoId: string): Promise<BridgePlaylist[]> {
  const data = await innertube('playlist/get_add_to_playlist', {
    videoIds: [videoId],
    excludeWatchLater: false,
  });
  const playlists = collectPlaylists(data);
  if (!playlists.length) throw new Error('Could not read your playlists');
  return playlists;
}

async function addToPlaylist(videoId: string, playlistId: string): Promise<true> {
  const data = await innertube('browse/edit_playlist', {
    playlistId,
    actions: [{ addedVideoId: videoId, action: 'ACTION_ADD_VIDEO' }],
  });
  if (data?.status && data.status !== 'STATUS_SUCCEEDED') {
    throw new Error(`Save failed (${data.status})`);
  }
  return true;
}

// ---------------------------------------------------------------------------
// Trash buttons on playlist rows

/** Rows of a playlist page, and of the playlist panel next to a video. */
const PLAYLIST_ROW = 'ytd-playlist-video-renderer, ytd-playlist-panel-video-renderer';
const REMOVE_BUTTON = 'ph-remove';
/** Set on a row we hid after removing its video; holds that video's id. */
const REMOVED_ATTR = 'data-ph-removed';

const TRASH_PATH = 'M11 17H9V8h2v9zm4-9h-2v9h2V8zm4-4v1h-1v16H6V5H5V4h4V3h6v1h4zm-2 1H7v15h10V5z';

interface RemoveEndpoint {
  playlistId: string;
  actions: { action: string; setVideoId?: string; removedVideoId?: string }[];
}

/** Polymer keeps a renderer's data on `.data` (older builds: `__data.data`). */
function rowData(row: Element): any {
  return (row as any).data ?? (row as any).__data?.data;
}

/**
 * The "Remove from playlist" command in the row's own ⋮ menu. YouTube puts it
 * there only when the user can edit the playlist, so its presence decides
 * whether the row gets a trash button.
 */
function findRemoveEndpoint(row: Element, data: any): RemoveEndpoint | null {
  return menuRemoveEndpoint(data) ?? panelRemoveEndpoint(row, data);
}

/**
 * Watch-page playlist panel: its rows' ⋮ menus don't carry the remove command,
 * but the panel says whether the playlist is editable and each row has the
 * id of its playlist entry, which is all the remove request needs.
 */
function panelRemoveEndpoint(row: Element, data: any): RemoveEndpoint | null {
  const setVideoId = data?.playlistSetVideoId;
  if (!setVideoId || !row.matches('ytd-playlist-panel-video-renderer')) return null;
  const panel = rowData(row.closest('ytd-playlist-panel-renderer') ?? row);
  if (!panel?.isEditable || !panel.playlistId) return null;
  return { playlistId: panel.playlistId, actions: [{ action: 'ACTION_REMOVE_VIDEO', setVideoId }] };
}

/** Menu lookups by row data object: rows keep theirs until YouTube recycles them. */
const menuEndpointCache = new WeakMap<object, RemoveEndpoint | null>();

function menuRemoveEndpoint(data: any): RemoveEndpoint | null {
  if (!data || typeof data !== 'object') return null;
  if (menuEndpointCache.has(data)) return menuEndpointCache.get(data)!;
  const found = walkMenu(data);
  menuEndpointCache.set(data, found);
  return found;
}

function walkMenu(data: any): RemoveEndpoint | null {
  let found: RemoveEndpoint | null = null;
  const visit = (node: any) => {
    if (found || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(visit);
    const edit = node.playlistEditEndpoint;
    if (
      edit?.playlistId &&
      Array.isArray(edit.actions) &&
      edit.actions.some((a: any) => a?.action === 'ACTION_REMOVE_VIDEO')
    ) {
      found = { playlistId: edit.playlistId, actions: edit.actions };
      return;
    }
    for (const value of Object.values(node)) visit(value);
  };
  visit(data?.menu);
  return found;
}

/**
 * The smallest element that can hold playlist rows on the current page, or
 * null if there is none. Away from playlists, only the miniplayer can: it
 * shows the playlist's panel when expanded, and doesn't change while unused.
 */
function playlistRowsRoot(): Element | null {
  const { pathname, search } = location;
  const hasRows =
    pathname === '/playlist' || (pathname === '/watch' && new URLSearchParams(search).has('list'));
  return hasRows ? document.body : document.querySelector('ytd-miniplayer');
}

/**
 * Adds trash buttons to playlist rows while the content script has enabled
 * them (it sets REMOVE_BUTTONS_ATTR on <html>). Only rows touched by a
 * mutation are re-checked: YouTube mutates the page every frame during
 * playback, so rescanning every row each time is far too expensive.
 */
function renderRemoveButtons() {
  const dirty = new Set<HTMLElement>();
  let fullScan = false;
  let scheduled = false;
  const flush = () => {
    scheduled = false;
    const rows = fullScan ? document.querySelectorAll<HTMLElement>(PLAYLIST_ROW) : dirty;
    for (const row of rows) if (row.isConnected) syncRow(row);
    dirty.clear();
    fullScan = false;
  };
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(flush);
  };
  const scanAll = () => {
    fullScan = true;
    schedule();
  };

  const observer = new MutationObserver((records) => {
    if (fullScan) return;
    for (const record of records) {
      // A change inside a row (e.g. a recycled row re-rendering).
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      const row = target?.closest<HTMLElement>(PLAYLIST_ROW);
      if (row) dirty.add(row);
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches(PLAYLIST_ROW)) dirty.add(node as HTMLElement);
        else for (const r of node.querySelectorAll<HTMLElement>(PLAYLIST_ROW)) dirty.add(r);
      }
    }
    if (dirty.size) schedule();
  });

  let observed: Element | null = null;
  const sync = () => {
    const enabled = document.documentElement.hasAttribute(REMOVE_BUTTONS_ATTR);
    const target = enabled ? playlistRowsRoot() : null;
    if (target === observed) return;
    // Leftover buttons are hidden by CSS while the attribute is unset.
    observer.disconnect();
    dirty.clear();
    observed = target;
    if (!target) return;
    observer.observe(target, { childList: true, subtree: true });
    scanAll();
  };

  document.addEventListener('yt-navigate-finish', () => {
    sync();
    // YouTube swaps data into recycled rows on navigation without always
    // touching the DOM we observe.
    if (observed) scanAll();
  });
  new MutationObserver(sync).observe(document.documentElement, {
    attributes: true,
    attributeFilter: [REMOVE_BUTTONS_ATTR],
  });
  if (document.body) sync();
  else document.addEventListener('DOMContentLoaded', sync, { once: true });
}

function syncRow(row: HTMLElement) {
  const data = rowData(row);
  const removable = !!findRemoveEndpoint(row, data);

  // A recycled row now showing another video: undo our hiding.
  const removedId = row.getAttribute(REMOVED_ATTR);
  if (removedId && removedId !== data?.videoId) {
    row.removeAttribute(REMOVED_ATTR);
    row.style.display = '';
  }

  const menu = row.querySelector<HTMLElement>(':scope #menu');
  const existing = row.querySelector<HTMLButtonElement>(`.${REMOVE_BUTTON}`);
  if (!removable || !menu) {
    existing?.remove();
    return;
  }
  if (existing && existing.parentElement === menu) return;
  existing?.remove();

  const button = document.createElement('button');
  button.type = 'button';
  button.className = REMOVE_BUTTON;
  button.title = 'Remove from playlist';
  button.setAttribute('aria-label', 'Remove from playlist');
  button.append(svgIcon(TRASH_PATH));
  button.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    void removeRow(row, button);
  });
  menu.prepend(button);
}

async function removeRow(row: HTMLElement, button: HTMLButtonElement) {
  if (button.disabled) return;
  // Read at click time: rows are recycled, so the data may have changed.
  const data = rowData(row);
  const endpoint = findRemoveEndpoint(row, data);
  const title = textOf(data?.title) || 'video';
  const videoId: string = data?.videoId ?? '';
  const emit = (event: VideoRemovedEvent) =>
    window.postMessage({ source: BRIDGE_SOURCE, dir: 'evt', id: '', event } satisfies BridgeEnvelope, location.origin);
  if (!endpoint) return emit({ kind: 'videoRemoved', state: 'error', title, error: 'this playlist cannot be edited' });

  // Optimistic: hide the row now, put it back if YouTube refuses.
  button.disabled = true;
  row.setAttribute(REMOVED_ATTR, videoId);
  row.style.display = 'none';
  emit({ kind: 'videoRemoved', state: 'pending', title });
  try {
    const res = await innertube('browse/edit_playlist', {
      playlistId: endpoint.playlistId,
      actions: endpoint.actions,
    });
    if (res?.status && res.status !== 'STATUS_SUCCEEDED') throw new Error(`status ${res.status}`);
    emit({ kind: 'videoRemoved', state: 'done', title });
  } catch (err) {
    // Only restore if the row wasn't recycled for another video meanwhile.
    if (row.getAttribute(REMOVED_ATTR) === videoId) {
      row.removeAttribute(REMOVED_ATTR);
      row.style.display = '';
    }
    emit({ kind: 'videoRemoved', state: 'error', title, error: err instanceof Error ? err.message : String(err) });
  } finally {
    button.disabled = false;
  }
}
