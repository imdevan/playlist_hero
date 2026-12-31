import { defineConfig } from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-svelte'],
  // `npm run dev` only builds/watches (load .output/chrome-mv3-dev unpacked in
  // your own profile). `npm run dev:browser` lets WXT launch a fresh browser.
  webExt: {
    disabled: process.env.WXT_OPEN_BROWSER !== '1',
  },
  manifest: {
    name: 'Playlist Hero',
    description:
      'Searchable YouTube "Save to playlist" dialog and hotkeys to save videos to specific playlists.',
    // webRequest only observes playlist edits (see lib/playlist-requests.ts).
    permissions: ['storage', 'webRequest'],
    host_permissions: ['https://www.youtube.com/*'],
    action: { default_title: 'Playlist Hero settings' },
  },
});
