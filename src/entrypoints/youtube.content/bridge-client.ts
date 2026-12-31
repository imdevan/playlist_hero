import {
  BRIDGE_SOURCE,
  type BridgeEnvelope,
  type BridgeEvent,
  type BridgePlaylist,
  type BridgeRequest,
  type VideoRemovedEvent,
} from '@/lib/bridge';
import type { ContentMessage, PlaylistEdit } from '@/lib/types';

const eventListeners = new Set<(e: BridgeEvent) => void>();
const pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let listening = false;

function listen() {
  if (listening) return;
  listening = true;
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const msg = event.data as BridgeEnvelope;
    if (!msg || msg.source !== BRIDGE_SOURCE) return;
    if (msg.dir === 'evt' && msg.event) {
      for (const cb of eventListeners) cb(msg.event);
      return;
    }
    if (msg.dir !== 'res') return;
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new Error(msg.error ?? 'Unknown error'));
  });
}

function send<T>(request: BridgeRequest, timeoutMs = 15000): Promise<T> {
  listen();
  const id = crypto.randomUUID();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('Timed out talking to YouTube'));
    }, timeoutMs);
    pending.set(id, {
      resolve: (v) => (clearTimeout(timer), resolve(v as T)),
      reject: (e) => (clearTimeout(timer), reject(e)),
    });
    window.postMessage(
      { source: BRIDGE_SOURCE, dir: 'req', id, request } satisfies BridgeEnvelope,
      location.origin,
    );
  });
}

let ready: Promise<void> | null = null;

/** Waits until the MAIN-world script answers. */
export function whenReady(): Promise<void> {
  ready ??= (async () => {
    for (let i = 0; i < 50; i++) {
      try {
        await send({ kind: 'ping' }, 200);
        return;
      } catch {
        /* not injected yet */
      }
    }
    ready = null;
    throw new Error('Playlist Hero page script did not load; reload the page');
  })();
  return ready;
}

export async function getPlaylists(videoId: string): Promise<BridgePlaylist[]> {
  await whenReady();
  return send({ kind: 'getPlaylists', videoId });
}

export async function addToPlaylist(videoId: string, playlistId: string): Promise<void> {
  await whenReady();
  await send({ kind: 'addToPlaylist', videoId, playlistId });
}

export async function openSaveDialog(videoId: string): Promise<void> {
  await whenReady();
  await send({ kind: 'openSaveDialog', videoId });
}

/** Opens YouTube's newer save sheet, for a suggested video beside the player. */
export async function openSaveSheet(videoId: string): Promise<void> {
  await whenReady();
  await send({ kind: 'openSaveSheet', videoId });
}

/**
 * Subscribes to playlist edits, YouTube's own and ours, as reported by the
 * background script. Returns unsubscribe.
 */
export function onPlaylistEdit(cb: (e: PlaylistEdit) => void): () => void {
  const listener = (msg: ContentMessage) => {
    if (msg?.type === 'playlistEdit') cb(msg.edit);
  };
  browser.runtime.onMessage.addListener(listener);
  return () => browser.runtime.onMessage.removeListener(listener);
}

/** Subscribes to removals made with the page script's trash buttons. */
export function onVideoRemoved(cb: (e: VideoRemovedEvent) => void): () => void {
  return onEvent((e) => e.kind === 'videoRemoved' && cb(e));
}

function onEvent(cb: (e: BridgeEvent) => void): () => void {
  listen();
  eventListeners.add(cb);
  return () => eventListeners.delete(cb);
}
