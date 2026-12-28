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
  create: HTMLButtonElement;
  clear: HTMLButtonElement;
  wasVisible: boolean;
  /** Rows changed since the last filter pass. */
  stale: boolean;
}

export interface SearchOptions {
  autofocus: () => boolean;
}

const enhanced = new Map<HTMLElement, Enhanced>();

/** Watches the popup container while search is running. */
let observer: MutationObserver | null = null;
let onMutations: (records: MutationRecord[]) => void = () => {};

/** Runs `write` without its DOM changes reaching our own observer. */
function unobserved(write: () => void) {
  // Changes YouTube made before ours still count.
  const earlier = observer?.takeRecords();
  if (earlier?.length) onMutations(earlier);
  write();
  observer?.takeRecords();
}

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
  state.stale = false;
  const terms = normalize(state.input.value).split(/\s+/).filter(Boolean);
  let shown = 0;
  for (const row of rowsOf(list)) {
    const title = normalize(rowTitle(row));
    const match = terms.every((t) => title.includes(t));
    const display = match ? '' : 'none';
    if (row.style.display !== display) row.style.display = display;
    if (match) shown++;
  }
  const hideEmpty = shown > 0 || terms.length === 0;
  if (state.empty.hidden !== hideEmpty) state.empty.hidden = hideEmpty;

  const hideCreate = !state.input.value.trim();
  if (state.create.hidden !== hideCreate) state.create.hidden = hideCreate;
  const hideClear = !state.input.value;
  if (state.clear.hidden !== hideClear) state.clear.hidden = hideClear;
}

/** Applies the search text, then refits the dialog to the rows left. */
function refilter(list: HTMLElement, state: Enhanced) {
  unobserved(() => {
    applyFilter(list, state);
    fitDialog(list);
  });
}

const TEXT_FIELD = 'textarea, input:not([type]), input[type="text"]';

/**
 * The dialog's "New playlist" button. Found by position rather than label so
 * it works in any language: both dialog versions put it after the list.
 */
function findCreateButton(list: HTMLElement): HTMLElement | null {
  const root =
    list.closest<HTMLElement>('ytd-add-to-playlist-renderer') ??
    list.closest<HTMLElement>('tp-yt-iron-dropdown, tp-yt-paper-dialog, [role="dialog"]');
  if (!root) return null;
  const candidates = root.querySelectorAll<HTMLElement>(
    'button, [role="button"], a#endpoint, ytd-compact-link-renderer a',
  );
  for (const el of candidates) {
    if (!isVisible(el) || el.closest(ROW_SELECTOR) || el.closest('.ph-search')) continue;
    if (list.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) return el;
  }
  return null;
}

/** Sets a field's value so YouTube's framework sees the change. */
function fillField(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, 'value')?.set?.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  field.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
}

/**
 * Shift+Enter: opens YouTube's "New playlist" form with the search text as
 * the title. The form is located as the first text field that wasn't on
 * screen before the button was clicked.
 */
async function createPlaylistFrom(list: HTMLElement, title: string) {
  const button = findCreateButton(list);
  if (!button) {
    console.debug('[Playlist Hero] "New playlist" button not found');
    return;
  }
  const before = new Set([...document.querySelectorAll<HTMLElement>(TEXT_FIELD)].filter(isVisible));
  button.click();

  const end = Date.now() + 2000;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 50));
    const field = [
      ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(TEXT_FIELD),
    ].find((f) => isVisible(f) && !before.has(f) && !f.classList.contains('ph-search__input'));
    if (field) {
      if (title) fillField(field, title);
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
      return;
    }
  }
  console.debug('[Playlist Hero] "New playlist" title field not found');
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

  // Shift+Enter hint inside the box, before the clear button; also clickable.
  const create = document.createElement('button');
  create.type = 'button';
  create.className = 'ph-search__create';
  create.title = 'Create a playlist with this name (Shift+Enter)';
  create.hidden = true;
  const kbd = document.createElement('kbd');
  kbd.className = 'ph-search__kbd';
  kbd.textContent = '⇧';
  kbd.setAttribute('aria-label', 'Shift+Enter');
  create.append(kbd, 'to create');
  create.addEventListener('click', () => void createPlaylistFrom(list, input.value.trim()));

  // Our own clear button (the native one can't be placed after the hint).
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'ph-search__clear';
  clear.title = 'Clear (Esc)';
  clear.setAttribute('aria-label', 'Clear search');
  clear.textContent = '\u00d7';
  clear.hidden = true;

  const field = document.createElement('div');
  field.className = 'ph-search__field';
  field.append(input, create, clear);

  wrapper.append(field, empty);

  const state: Enhanced = { wrapper, input, empty, create, clear, wasVisible: false, stale: true };

  clear.addEventListener('click', () => {
    input.value = '';
    refilter(list, state);
    input.focus();
  });

  input.addEventListener('input', () => refilter(list, state));

  // Keep YouTube's single-key shortcuts (k, j, l, f, m, ...) from firing while typing.
  const stop = (e: Event) => e.stopPropagation();
  input.addEventListener('keyup', stop);
  input.addEventListener('keypress', stop);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.shiftKey) {
      e.preventDefault();
      void createPlaylistFrom(list, input.value.trim());
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const first = visibleRows(list)[0];
      if (first) rowClickTarget(first).click();
    } else if (e.key === 'Escape' && input.value) {
      e.preventDefault();
      input.value = '';
      refilter(list, state);
    } else if (e.key === 'Escape') {
      return; // let Escape close the dialog
    }
    e.stopPropagation();
  });

  return state;
}

const VIEWPORT_MARGIN = 12;
const FIT_ATTR = 'data-ph-fit';
const fitted = new Set<HTMLElement>();

function dialogParts(list: HTMLElement) {
  const dropdown = list.closest<HTMLElement>('tp-yt-iron-dropdown');
  const container = list.parentElement;
  if (!dropdown || !container) return null;
  // Nearest ancestor whose inline max-height is YouTube's viewport cap.
  let sheet: HTMLElement | null = null;
  for (let el = container.parentElement; el && el !== dropdown; el = el.parentElement) {
    if (el.style.maxHeight || el.hasAttribute(FIT_ATTR)) {
      sheet = el;
      break;
    }
  }
  return sheet ? { dropdown, container, sheet } : null;
}

function setVar(el: HTMLElement, name: string, px: number) {
  const value = `${Math.round(px)}px`;
  if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value);
  if (!el.hasAttribute(FIT_ATTR)) el.setAttribute(FIT_ATTR, '');
  fitted.add(el);
}

/**
 * YouTube caps the dialog's height to the space between its anchor (the Save
 * button) and the viewport edge. When the dialog opens while that button is
 * off-screen (e.g. via hotkey), that space is tiny or zero, and our search box
 * eats what's left, so the list collapses to a sliver. In that case, override
 * the cap and slide the dialog up so it fits the viewport. Overrides are
 * `!important` CSS (see style.css) because YouTube keeps re-applying its own
 * inline values. The height cap only ever grows, so filtering doesn't make
 * the dialog jump around.
 */
function fitDialog(list: HTMLElement) {
  const parts = dialogParts(list);
  if (!parts) return;
  const { dropdown, container, sheet } = parts;

  // YouTube's layout squeezes the content area (down to 0px) rather than
  // letting it overflow, so compare what its children need to what it got.
  let needed = 0;
  for (const child of container.children) needed += (child as HTMLElement).offsetHeight;
  const missing = needed - container.clientHeight;

  if (!sheet.hasAttribute(FIT_ATTR) && missing <= 1) return; // YouTube's layout is fine

  const avail = window.innerHeight - 2 * VIEWPORT_MARGIN;
  const current = sheet.getBoundingClientRect().height;
  const prev = parseFloat(sheet.style.getPropertyValue('--ph-max-height')) || 0;
  setVar(sheet, '--ph-max-height', Math.min(Math.max(prev, current + Math.max(0, missing)), avail));

  const rect = dropdown.getBoundingClientRect();
  const maxTop = window.innerHeight - VIEWPORT_MARGIN - rect.height;
  const prevTop = parseFloat(dropdown.style.getPropertyValue('--ph-top'));
  const top = Math.max(VIEWPORT_MARGIN, Math.min(Number.isNaN(prevTop) ? rect.top : prevTop, maxTop));
  setVar(dropdown, '--ph-top', top);
}

/**
 * Drops our size/position overrides so YouTube's own layout applies again.
 * The dropdown is shared with YouTube's other popups, so this must run
 * whenever the Save dialog goes away.
 */
function unfitAll() {
  for (const el of fitted) {
    el.removeAttribute(FIT_ATTR);
    el.style.removeProperty('--ph-max-height');
    el.style.removeProperty('--ph-top');
  }
  fitted.clear();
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

  let anyVisible = false;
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
      state.stale = true;
      if (opts.autofocus()) {
        // Wait a frame so YouTube's own focus handling runs first.
        requestAnimationFrame(() => state!.input.focus({ preventScroll: true }));
      }
    }
    state.wasVisible = visible;
    if (visible) {
      anyVisible = true;
      if (state.stale) applyFilter(list, state);
      fitDialog(list);
    }
  }
  if (!anyVisible && fitted.size) unfitAll();
}

/**
 * YouTube renders its dialogs and sheets, including every version of the Save
 * dialog (Shorts too), inside this one element. It outlives navigations.
 */
const POPUP_CONTAINER = 'ytd-popup-container';

/**
 * Whether a mutation can affect a Save dialog. The popup container also hosts
 * YouTube's menus, tooltips and toasts, which don't need a scan.
 */
function isRelevant(record: MutationRecord): boolean {
  const target = record.target;
  // Inside or around a list we enhanced: rows changed, or the dialog was
  // shown, hidden, resized or re-rendered.
  for (const list of enhanced.keys()) {
    if (list.contains(target) || target.contains(list)) return true;
  }
  if (record.type !== 'childList') return false;
  for (const node of record.addedNodes) {
    if (node instanceof Element && (node.matches(ROW_SELECTOR) || node.querySelector(ROW_SELECTOR))) return true;
  }
  for (const node of record.removedNodes) {
    for (const list of enhanced.keys()) if (node.contains(list)) return true;
  }
  return false;
}

/** Starts watching the page. Returns a function that stops and cleans up. */
export function startPlaylistSearch(opts: SearchOptions): () => void {
  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      unobserved(() => scan(opts));
    });
  };

  onMutations = (records) => {
    // YouTube resizing the dialog around a list doesn't call for filtering it.
    for (const [list, state] of enhanced) {
      state.stale ||= records.some((r) => list.contains(r.target));
    }
    if (!scheduled && records.some(isRelevant)) schedule();
  };
  const popupObserver = new MutationObserver((records) => onMutations(records));
  observer = popupObserver;
  // Only the popup container is observed: the rest of the page changes
  // constantly (the player alone restyles itself during playback).
  const observePopups = (): boolean => {
    const container = document.querySelector(POPUP_CONTAINER);
    if (!container) return false;
    popupObserver.observe(container, {
      childList: true,
      subtree: true,
      // Legacy dialog is shown/hidden via attributes rather than DOM insertion.
      attributes: true,
      attributeFilter: ['hidden', 'aria-hidden', 'opened', 'style'],
    });
    schedule();
    return true;
  };

  // YouTube's app may not have rendered the container yet.
  const waiter = new MutationObserver(() => {
    if (observePopups()) waiter.disconnect();
  });
  if (!observePopups()) waiter.observe(document.documentElement, { childList: true, subtree: true });

  return () => {
    waiter.disconnect();
    popupObserver.disconnect();
    observer = null;
    for (const [list, state] of enhanced) {
      state.wrapper.remove();
      for (const row of rowsOf(list)) row.style.display = '';
    }
    enhanced.clear();
    unfitAll();
  };
}
