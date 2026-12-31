# Playlist Hero

Chrome extension (WXT + Svelte 5) for YouTube playlists.

- **Searchable save dialog:** adds a filter box to YouTube's own "Save to playlist" dialog. Type to filter, Enter toggles the first match, Shift+Enter opens "New playlist" with the search text as its title, Esc clears.
- **Hotkeys:** bind key combos to specific playlists. Pressing one on a video page (`/watch`, `/shorts`, `/live`) saves the video to that playlist. If you turn on **Close tab after save** for a hotkey, the tab closes after the save.
- **Quick remove:** a trash button next to each video's ⋮ menu in playlists you can edit (the playlist page and the playlist panel beside a video). One click removes the video. You can turn it off in settings.
- **Save suggested videos:** two small buttons on each video beside the player. The first saves it to the playlist you last saved to (hover to see which one); the second opens the save dialog for that video. You can turn them off in settings.
- **Settings page:** opens from the toolbar icon or the extension's Options link.

## Develop

```sh
npm install
npm run dev          # build + watch only; load .output/chrome-mv3-dev via "Load unpacked"
                     # in your own (signed-in) Chrome profile
npm run dev:browser  # WXT launches a fresh Chrome profile with the extension loaded
npm run build    # production build -> .output/chrome-mv3 (Load unpacked)
npm run zip      # store-ready zip
npm run release  # bump the version (patch by default) and zip; also: npm run release minor|major|1.2.3
npm run check    # svelte-check / TypeScript
```

## How it works

| File | Role |
| --- | --- |
| `src/entrypoints/youtube-main.content.ts` | Runs in YouTube's page world. Calls YouTube's internal API (`playlist/get_add_to_playlist`, `browse/edit_playlist`) with the signed-in session, the same way the native dialog does. |
| `src/entrypoints/youtube.content/` | Isolated content script: hotkeys, toast, dialog search, buttons on suggested videos, playlist cache. Uses `postMessage` to talk to the page-world script. |
| `src/entrypoints/background.ts` | Closes tabs after a save, relays "refresh playlists" from the settings page to an open YouTube tab. |
| `src/entrypoints/options/` | Svelte settings page. Changes save automatically to `chrome.storage.sync`. |

The playlist list for the settings page is cached from an open, signed-in YouTube tab. It refreshes about once an hour, on every hotkey save, and when you press **Refresh from YouTube**.
