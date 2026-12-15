/**
 * Adds a filter box to YouTube's native "Save to playlist" dialog.
 *
 * YouTube ships two versions of this dialog:
 *  - legacy Polymer: <ytd-add-to-playlist-renderer> with
 *    <ytd-playlist-add-to-option-renderer> rows
 *  - newer view-model: a sheet with <toggleable-list-item-view-model> rows
 * Both are handled by locating the row elements and enhancing their parent list.
 */

const LEGACY_ROW = 'ytd-playlist-add-to-option-renderer';
const NEW_ROW = 'toggleable-list-item-view-model';
export const ROW_SELECTOR = `${LEGACY_ROW}, ${NEW_ROW}`;

interface Enhanced {
  wrapper: HTMLDivElement;
  input: HTMLInputElement;
  empty: HTMLDivElement;
  wasVisible: boolean;
}

export interface SearchOptions {
  autofocus: () => boolean;
}

const enhanced = new Map<HTMLElement, Enhanced>();

function rowsOf(list: HTMLElement): HTMLElement[] {
  return [...list.children].filter((c): c is HTMLElement => c.matches(ROW_SELECTOR));
}

function rowTitle(row: HTMLElement): string {
  const titleEl = row.matches(LEGACY_ROW)
    ? row.querySelector('#label')
    : row.querySelector(
        '.yt-list-item-view-model__title, [class*="list-item-view-model__title"], [class*="title"]',
      );
  return (titleEl?.textContent ?? row.textContent ?? '').trim();
}

function rowClickTarget(row: HTMLElement): HTMLElement {
  const sel = row.matches(LEGACY_ROW)
    ? 'tp-yt-paper-checkbox, #checkbox'
    : '[role="checkbox"], [role="menuitemcheckbox"], button, [role="button"], .yt-list-item-view-model';
  return row.querySelector<HTMLElement>(sel) ?? row;
}

function normalize(s: string): string {
  return s.toLocaleLowerCase().normalize('NFKD').replace(/\p{Diacritic}/gu, '');
}

function visibleRows(list: HTMLElement): HTMLElement[] {
  return rowsOf(list).filter((r) => r.style.display !== 'none');
}

function applyFilter(list: HTMLElement, state: Enhanced) {
  const terms = normalize(state.input.value).split(/\s+/).filter(Boolean);
  let shown = 0;
  for (const row of rowsOf(list)) {
    const title = normalize(rowTitle(row));
    const match = terms.every((t) => title.includes(t));
    const display = match ? '' : 'none';
    // Only write on change: style mutations re-trigger our observer.
    if (row.style.display !== display) row.style.display = display;
    if (match) shown++;
  }
  const hideEmpty = shown > 0 || terms.length === 0;
  if (state.empty.hidden !== hideEmpty) state.empty.hidden = hideEmpty;
}

function createSearch(list: HTMLElement): Enhanced {
  const wrapper = document.createElement('div');
  wrapper.className = 'ph-search';

  const input = document.createElement('input');
  input.type = 'search';
  input.className = 'ph-search__input';
  input.placeholder = 'Search playlists…';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('aria-label', 'Search playlists');

  const empty = document.createElement('div');
  empty.className = 'ph-search__empty';
  empty.textContent = 'No matching playlists';
  empty.hidden = true;

  wrapper.append(input, empty);

  const state: Enhanced = { wrapper, input, empty, wasVisible: false };

  input.addEventListener('input', () => applyFilter(list, state));

  // Keep YouTube's single-key shortcuts (k, j, l, f, m, ...) from firing while typing.
  const stop = (e: Event) => e.stopPropagation();
  input.addEventListener('keyup', stop);
  input.addEventListener('keypress', stop);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const first = visibleRows(list)[0];
      if (first) rowClickTarget(first).click();
    } else if (e.key === 'Escape' && input.value) {
      e.preventDefault();
      input.value = '';
      applyFilter(list, state);
    } else if (e.key === 'Escape') {
      return; // let Escape close the dialog
    }
    e.stopPropagation();
  });

  return state;
}

function isVisible(el: HTMLElement): boolean {
  return el.isConnected && el.getClientRects().length > 0;
}

/** Whether a "Save to playlist" dialog is currently open. */
export function isSaveDialogOpen(): boolean {
  return [...document.querySelectorAll<HTMLElement>(ROW_SELECTOR)].some(isVisible);
}

function scan(opts: SearchOptions) {
  // Forget lists YouTube has removed.
  for (const [list, state] of enhanced) {
    if (!list.isConnected) {
      state.wrapper.remove();
      enhanced.delete(list);
    }
  }

  const lists = new Set<HTMLElement>();
  for (const row of document.querySelectorAll<HTMLElement>(ROW_SELECTOR)) {
    if (row.parentElement) lists.add(row.parentElement);
  }

  for (const list of lists) {
    let state = enhanced.get(list);
    if (!state) {
      state = createSearch(list);
      enhanced.set(list, state);
    }
    // (Re)insert if YouTube re-rendered around us.
    if (state.wrapper.nextElementSibling !== list) {
      list.parentElement?.insertBefore(state.wrapper, list);
    }

    const visible = isVisible(list);
    if (visible && !state.wasVisible) {
      // Dialog (re)opened: start fresh.
      state.input.value = '';
      if (opts.autofocus()) {
        // Wait a frame so YouTube's own focus handling runs first.
        requestAnimationFrame(() => state!.input.focus({ preventScroll: true }));
      }
    }
    state.wasVisible = visible;
    if (visible) applyFilter(list, state);
  }
}

/** Starts watching the page. Returns a function that stops and cleans up. */
export function startPlaylistSearch(opts: SearchOptions): () => void {
  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      scan(opts);
    });
  };

  const observer = new MutationObserver(schedule);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    // Legacy dialog is shown/hidden via attributes rather than DOM insertion.
    attributes: true,
    attributeFilter: ['hidden', 'aria-hidden', 'opened', 'style'],
  });
  schedule();

  return () => {
    observer.disconnect();
    for (const [list, state] of enhanced) {
      state.wrapper.remove();
      for (const row of rowsOf(list)) row.style.display = '';
    }
    enhanced.clear();
  };
}
