/**
 * window.postMessage protocol between the isolated content script (which can
 * use extension APIs) and the MAIN-world script (which can read YouTube's
 * `ytcfg` and call its internal API with the page's credentials).
 */
export const BRIDGE_SOURCE = 'playlist-hero';

export type BridgeRequest =
  | { kind: 'ping' }
  | { kind: 'getPlaylists'; videoId: string }
  | { kind: 'addToPlaylist'; videoId: string; playlistId: string }
  | { kind: 'openSaveDialog'; videoId: string }
  | { kind: 'openSaveSheet'; videoId: string };

export interface BridgePlaylist {
  id: string;
  title: string;
  /** Whether the requested video is already in this playlist. */
  containsVideo: boolean;
}

export interface BridgeEnvelope {
  source: typeof BRIDGE_SOURCE;
  /** req/res: request-response pairs; evt: unsolicited events from the page. */
  dir: 'req' | 'res' | 'evt';
  id: string;
  request?: BridgeRequest;
  ok?: boolean;
  result?: unknown;
  error?: string;
  event?: BridgeEvent;
}

export type BridgeEvent = PlaylistEditEvent | VideoRemovedEvent;

/** A playlist edit made by YouTube's own UI or by us (seen by wrapping the page's fetch). */
export interface PlaylistEditEvent {
  kind: 'playlistEdit';
  endpoint: string;
  ok: boolean;
  playlistId?: string;
  addedVideoIds: string[];
  /** Set when a playlist was created with a video in it. */
  created?: { id: string; title: string };
}

/**
 * Progress of a removal started with the page script's trash button: pending
 * as soon as the row is hidden, then done or error once YouTube answers.
 */
export interface VideoRemovedEvent {
  kind: 'videoRemoved';
  state: 'pending' | 'done' | 'error';
  title: string;
  error?: string;
}

/** Attribute on <html> the content script sets while trash buttons are enabled. */
export const REMOVE_BUTTONS_ATTR = 'data-ph-remove-buttons';
