/**
 * Adds two small buttons to each suggested video beside the player: save to
 * the most recently used playlist, and open the playlist picker.
 */
import { svgIcon } from '@/lib/icon';

const SIDEBAR = 'ytd-watch-next-secondary-results-renderer';
const CARD = 'yt-lockup-view-model';
const BUTTONS = 'ph-card-buttons';

const PLUS_PATH = 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z';
const PLAYLIST_ADD_PATH =
  'M14 10H3v2h11v-2zm0-4H3v2h11V6zm4 8v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zM3 16h7v-2H3v2z';

export interface SidebarOptions {
  /** Title of the most recently used playlist, if known. */
  recentTitle: () => string | undefined;
  saveToRecent: (videoId: string) => Promise<void>;
  choosePlaylist: (videoId: string) => Promise<void>;
}

/** The card's video, or null for mixes and playlists. */
function cardVideoId(card: Element): string | null {
  const link = card.querySelector<HTMLAnchorElement>('a[href*="/watch?"]');
  if (!link) return null;
  const params = new URL(link.href).searchParams;
  return params.has('list') ? null : params.get('v');
}

function createButton(
  card: Element,
  className: string,
  iconPath: string,
  tip: string,
  action: (videoId: string) => Promise<void>,
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `ph-card-button ${className}`;
  setTip(button, tip);
  button.append(svgIcon(iconPath, 18));
  button.addEventListener('click', () => {
    // Read at click time: YouTube reuses cards for other videos.
    const videoId = cardVideoId(card);
    if (!videoId || button.disabled) return;
    button.disabled = true;
    void action(videoId).finally(() => (button.disabled = false));
  });
  return button;
}

function setTip(button: HTMLElement, tip: string) {
  button.dataset.phTip = tip;
  button.setAttribute('aria-label', tip);
}

/** Starts adding buttons. `stop` removes them; `updateTips` re-reads the recent playlist. */
export function startSidebarButtons(opts: SidebarOptions) {
  const recentTip = () => {
    const title = opts.recentTitle();
    return title ? `Save to "${title}"` : 'Save to recent playlist (none yet, choose one)';
  };

  const syncCard = (card: Element) => {
    const existing = card.querySelector(`.${BUTTONS}`);
    if (!cardVideoId(card)) return existing?.remove();
    if (existing) return;
    const host = card.firstElementChild;
    if (!host) return;
    const group = document.createElement('div');
    group.className = BUTTONS;
    // Keep the card's own press and click handling out of it.
    for (const type of ['click', 'mousedown', 'pointerdown', 'touchstart']) {
      group.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
    }
    group.append(
      createButton(card, 'ph-card-recent', PLUS_PATH, recentTip(), opts.saveToRecent),
      createButton(card, 'ph-card-choose', PLAYLIST_ADD_PATH, 'Choose a playlist', opts.choosePlaylist),
    );
    host.append(group);
  };

  let observed: Element | null = null;
  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      observed?.querySelectorAll(CARD).forEach(syncCard);
    });
  };
  const observer = new MutationObserver(schedule);

  // The sidebar may not be rendered yet when a video page opens.
  const waiter = new MutationObserver(() => {
    if (document.querySelector(SIDEBAR)) sync();
  });

  function sync() {
    waiter.disconnect();
    const onVideo = location.pathname === '/watch';
    const target = onVideo ? document.querySelector(SIDEBAR) : null;
    if (onVideo && !target) waiter.observe(document.documentElement, { childList: true, subtree: true });
    if (target !== observed) {
      observer.disconnect();
      observed = target;
      // href: a reused card may change from a mix to a video, or back.
      if (target) {
        observer.observe(target, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });
      }
    }
    if (target) schedule();
  }

  document.addEventListener('yt-navigate-finish', sync);
  sync();

  return {
    updateTips() {
      const tip = recentTip();
      document.querySelectorAll<HTMLElement>('.ph-card-recent').forEach((b) => setTip(b, tip));
    },
    stop() {
      document.removeEventListener('yt-navigate-finish', sync);
      waiter.disconnect();
      observer.disconnect();
      observed = null;
      document.querySelectorAll(`.${BUTTONS}`).forEach((el) => el.remove());
    },
  };
}
