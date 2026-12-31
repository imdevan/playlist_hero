export interface Playlist {
  id: string;
  title: string;
}

export interface Binding {
  id: string;
  /** Normalized combo, e.g. "Alt+Shift+1". Empty = not set yet. */
  combo: string;
  /** Empty = "Choose a playlist": open YouTube's Save dialog instead. */
  playlistId: string;
  playlistTitle: string;
  /**
   * Close the tab after the video was saved. In "choose" mode, closes once
   * the user adds the video to a playlist in the dialog.
   */
  closeTab: boolean;
}

export interface Settings {
  bindings: Binding[];
  /** Inject a search box into YouTube's "Save to playlist" dialog. */
  searchEnabled: boolean;
  /** Focus the search box when the dialog opens. */
  searchAutofocus: boolean;
  /** Show a trash button on rows of playlists the user can edit. */
  removeButtonEnabled: boolean;
  /** Show save buttons on suggested videos beside the player. */
  sidebarButtonsEnabled: boolean;
  /** Show an on-page toast after a hotkey save. */
  showToast: boolean;
  /** Delay before closing the tab, so the toast is visible (ms). */
  closeDelayMs: number;
}

export interface PlaylistCache {
  playlists: Playlist[];
  updatedAt: number;
}

/** Messages sent to the background service worker. */
export type BackgroundMessage =
  | { type: 'closeTab' }
  | { type: 'refreshPlaylists' };

/** Messages sent from background to the YouTube content script. */
export type ContentMessage =
  | { type: 'refreshPlaylists' }
  | { type: 'playlistEdit'; edit: PlaylistEdit };

/**
 * A request, YouTube's own or ours, that adds videos to a playlist and got a
 * successful HTTP answer. YouTube can still have refused the edit.
 */
export interface PlaylistEdit {
  /** Unset when the request creates the playlist. */
  playlistId?: string;
  addedVideoIds: string[];
  /** Title of the playlist, when the request creates it. */
  createdTitle?: string;
}

export type RefreshResult =
  | { ok: true; count: number }
  | { ok: false; error: string };
