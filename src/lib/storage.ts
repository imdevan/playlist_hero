import { storage } from '#imports';
import type { PlaylistCache, Settings } from './types';

export const DEFAULT_SETTINGS: Settings = {
  bindings: [],
  searchEnabled: true,
  searchAutofocus: true,
  removeButtonEnabled: true,
  showToast: true,
  closeDelayMs: 600,
};

export const settingsItem = storage.defineItem<Settings>('sync:settings', {
  fallback: DEFAULT_SETTINGS,
});

export const playlistCacheItem = storage.defineItem<PlaylistCache>('local:playlists', {
  fallback: { playlists: [], updatedAt: 0 },
});

export async function getSettings(): Promise<Settings> {
  // Merge with defaults so newly added settings get sane values.
  return { ...DEFAULT_SETTINGS, ...(await settingsItem.getValue()) };
}
