<script lang="ts">
  import { onMount } from 'svelte';
  import { hasModifier } from '@/lib/hotkey';
  import { DEFAULT_SETTINGS, getSettings, playlistCacheItem, settingsItem } from '@/lib/storage';
  import type { BackgroundMessage, Binding, PlaylistCache, RefreshResult, Settings } from '@/lib/types';
  import HotkeyInput from './HotkeyInput.svelte';

  let settings = $state<Settings>(structuredClone(DEFAULT_SETTINGS));
  let cache = $state<PlaylistCache>({ playlists: [], updatedAt: 0 });
  let loaded = $state(false);
  let refreshing = $state(false);
  let refreshMessage = $state<{ text: string; error: boolean } | null>(null);
  let savedFlash = $state(false);

  onMount(() => {
    (async () => {
      settings = await getSettings();
      cache = await playlistCacheItem.getValue();
      loaded = true;
    })();
    return playlistCacheItem.watch((v) => (cache = v));
  });

  // Autosave shortly after the last change. Every write notifies all YouTube
  // tabs, so opening the page or undoing a change writes nothing.
  const SAVE_DELAY_MS = 300;
  let savedJson: string | null = null; // what storage holds; null until loaded
  let unsaved: Settings | null = null;
  let saveTimer: ReturnType<typeof setTimeout>;
  let flashTimer: ReturnType<typeof setTimeout>;

  $effect(() => {
    const snapshot = $state.snapshot(settings);
    if (!loaded) return;
    const json = JSON.stringify(snapshot);
    savedJson ??= json;
    clearTimeout(saveTimer);
    unsaved = json === savedJson ? null : snapshot;
    if (unsaved) saveTimer = setTimeout(save, SAVE_DELAY_MS);
  });

  /** Writes pending changes now, if any. */
  function save() {
    clearTimeout(saveTimer);
    if (!unsaved) return;
    const snapshot = unsaved;
    unsaved = null;
    savedJson = JSON.stringify(snapshot);
    void settingsItem.setValue(snapshot).then(() => {
      savedFlash = true;
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => (savedFlash = false), 1200);
    });
  }

  const comboCounts = $derived(
    settings.bindings.reduce<Record<string, number>>((acc, b) => {
      if (b.combo) acc[b.combo] = (acc[b.combo] ?? 0) + 1;
      return acc;
    }, {}),
  );

  function addBinding() {
    settings.bindings.push({
      id: crypto.randomUUID(),
      combo: '',
      playlistId: '',
      playlistTitle: '',
      closeTab: false,
    });
  }

  function removeBinding(id: string) {
    settings.bindings = settings.bindings.filter((b) => b.id !== id);
  }

  function choosePlaylist(binding: Binding, playlistId: string) {
    binding.playlistId = playlistId;
    binding.playlistTitle = cache.playlists.find((p) => p.id === playlistId)?.title ?? playlistId;
  }

  async function refreshPlaylists() {
    refreshing = true;
    refreshMessage = null;
    try {
      const res = (await browser.runtime.sendMessage({
        type: 'refreshPlaylists',
      } satisfies BackgroundMessage)) as RefreshResult;
      refreshMessage = res.ok
        ? { text: `Loaded ${res.count} playlists.`, error: false }
        : { text: res.error, error: true };
    } catch (err) {
      refreshMessage = { text: String(err), error: true };
    } finally {
      refreshing = false;
    }
  }

  function formatTime(ts: number) {
    return ts ? new Date(ts).toLocaleString() : 'never';
  }
</script>

<!-- Don't lose a change made just before the page is hidden or closed. -->
<svelte:document onvisibilitychange={() => document.visibilityState === 'hidden' && save()} />
<svelte:window onpagehide={save} />

<main>
  <header>
    <h1><img class="logo" src="/icon/48.png" alt="" width="32" height="32" />Playlist Hero</h1>
    <span class="saved" class:visible={savedFlash}>Saved</span>
  </header>

  <section>
    <div class="section-head">
      <div>
        <h2>Your playlists</h2>
        <p class="muted">
          {cache.playlists.length} cached · updated {formatTime(cache.updatedAt)}
        </p>
      </div>
      <button type="button" onclick={refreshPlaylists} disabled={refreshing}>
        {refreshing ? 'Refreshing…' : 'Refresh from YouTube'}
      </button>
    </div>
    {#if refreshMessage}
      <p class:error={refreshMessage.error} class:muted={!refreshMessage.error}>{refreshMessage.text}</p>
    {/if}
    {#if !cache.playlists.length}
      <p class="muted">
        Open <a href="https://www.youtube.com" target="_blank" rel="noreferrer">youtube.com</a> while
        signed in. Your playlists load automatically, or press refresh.
      </p>
    {/if}
  </section>

  <section>
    <div class="section-head">
      <div>
        <h2>Hotkeys</h2>
        <p class="muted">
          Press a hotkey on a video page to save the video to that playlist. With “Choose a
          playlist”, the hotkey opens YouTube's playlist selector instead, and “Close tab” closes the
          tab once you pick a playlist. Hotkeys don't fire while you're typing in a text field.
        </p>
      </div>
      <button type="button" class="primary" onclick={addBinding}>Add hotkey</button>
    </div>

    {#if settings.bindings.length}
      <table>
        <thead>
          <tr>
            <th>Hotkey</th>
            <th>Playlist</th>
            <th>Close tab after save</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {#each settings.bindings as binding (binding.id)}
            <tr>
              <td>
                <HotkeyInput bind:value={binding.combo} />
                {#if binding.combo && (comboCounts[binding.combo] ?? 0) > 1}
                  <div class="warn">Used by another hotkey</div>
                {:else if binding.combo && !hasModifier(binding.combo)}
                  <div class="warn">No modifier: may clash with YouTube's shortcuts</div>
                {/if}
              </td>
              <td>
                <select
                  value={binding.playlistId}
                  onchange={(e) => choosePlaylist(binding, e.currentTarget.value)}
                >
                  <option value="">Choose a playlist</option>
                  {#if binding.playlistId && !cache.playlists.some((p) => p.id === binding.playlistId)}
                    <option value={binding.playlistId}>{binding.playlistTitle} (not in cache)</option>
                  {/if}
                  {#each cache.playlists as playlist (playlist.id)}
                    <option value={playlist.id}>{playlist.title}</option>
                  {/each}
                </select>
              </td>
              <td class="center">
                <input type="checkbox" bind:checked={binding.closeTab} aria-label="Close tab after save" />
              </td>
              <td class="right">
                <button type="button" class="ghost" onclick={() => removeBinding(binding.id)}>Remove</button>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    {:else}
      <p class="muted empty">No hotkeys yet. Add one to save videos with a single key press.</p>
    {/if}
  </section>

  <section>
    <h2>Save dialog</h2>
    <label class="row">
      <input type="checkbox" bind:checked={settings.searchEnabled} />
      <span>Add a search box to YouTube's “Save to playlist” dialog</span>
    </label>
    <label class="row" class:disabled={!settings.searchEnabled}>
      <input type="checkbox" bind:checked={settings.searchAutofocus} disabled={!settings.searchEnabled} />
      <span>Focus the search box when the dialog opens (Enter toggles the first match)</span>
    </label>
  </section>

  <section>
    <h2>Playlists</h2>
    <label class="row">
      <input type="checkbox" bind:checked={settings.removeButtonEnabled} />
      <span>Show a trash button next to each video's “⋮” menu in your playlists</span>
    </label>
  </section>

  <section>
    <h2>Suggested videos</h2>
    <label class="row">
      <input type="checkbox" bind:checked={settings.sidebarButtonsEnabled} />
      <span>Show save buttons on the videos beside the player (most recent playlist, or choose one)</span>
    </label>
  </section>

  <section>
    <h2>Feedback</h2>
    <label class="row">
      <input type="checkbox" bind:checked={settings.showToast} />
      <span>Show a confirmation on the page after a hotkey save</span>
    </label>
    <label class="row">
      <span>Wait before closing the tab</span>
      <input type="number" min="0" max="5000" step="100" bind:value={settings.closeDelayMs} />
      <span class="muted">ms</span>
    </label>
  </section>
</main>

<style>
  main {
    max-width: 820px;
    margin: 0 auto;
    padding: 32px 24px 64px;
  }
  header {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 24px;
  }
  h1 {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 0;
    font-size: 24px;
  }
  .logo {
    display: block;
  }
  h2 {
    margin: 0 0 4px;
    font-size: 16px;
  }
  section {
    padding: 20px;
    margin-bottom: 16px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
  }
  .section-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 16px;
    margin-bottom: 12px;
  }
  .section-head p {
    margin: 0;
  }
  .saved {
    color: var(--success);
    font-size: 13px;
    opacity: 0;
    transition: opacity 200ms;
  }
  .saved.visible {
    opacity: 1;
  }
  table {
    width: 100%;
    border-collapse: collapse;
  }
  th {
    text-align: left;
    font-weight: 500;
    font-size: 12px;
    color: var(--muted);
    padding: 0 8px 8px;
  }
  td {
    padding: 8px;
    border-top: 1px solid var(--border);
    vertical-align: top;
  }
  td select {
    width: 100%;
  }
  .center {
    text-align: center;
  }
  .right {
    text-align: right;
  }
  .warn {
    margin-top: 4px;
    font-size: 12px;
    color: var(--warn);
  }
  .error {
    color: var(--danger);
  }
  .empty {
    margin: 0;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 0;
  }
  .row input[type='number'] {
    width: 90px;
  }
  .disabled {
    opacity: 0.5;
  }
</style>
