/** Returns the ID of the video on the current page, if any. */
export function currentVideoId(): string | null {
  const url = new URL(location.href);
  if (url.pathname === '/watch') return url.searchParams.get('v');
  const m = url.pathname.match(/^\/(?:shorts|live)\/([\w-]{11})/);
  return m?.[1] ?? null;
}

/** Any public video works to list playlists when not on a watch page. */
export const FALLBACK_VIDEO_ID = 'jNQXAC9IVRw';
