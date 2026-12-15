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
  | { kind: 'openSaveDialog'; videoId: string };

export interface BridgePlaylist {
  id: string;
  title: string;
  /** Whether the requested video is already in this playlist. */
  containsVideo: boolean;
}

export interface BridgeEnvelope {
  source: typeof BRIDGE_SOURCE;
  dir: 'req' | 'res';
  id: string;
  request?: BridgeRequest;
  ok?: boolean;
  result?: unknown;
  error?: string;
}
