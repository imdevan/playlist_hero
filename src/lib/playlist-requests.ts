import type { ContentMessage, PlaylistEdit } from './types';

const API = 'https://www.youtube.com/youtubei/v1/';

/** The parts of a webRequest body we use. */
interface EditRequestBody {
  error?: string;
  raw?: { bytes?: ArrayBuffer }[];
}

/**
 * Reports playlist edits to the tab that made them, once YouTube has answered.
 * Lets the content script know a save was made in YouTube's own Save dialog.
 *
 * This observes requests from the background on purpose. Don't wrap the page's
 * `fetch` instead: ad blockers do that, and YouTube can detect it.
 */
export function watchPlaylistRequests() {
  const filter = {
    urls: [`${API}browse/edit_playlist*`, `${API}playlist/create*`],
  };
  const pending = new Map<string, Promise<PlaylistEdit | null>>();

  browser.webRequest.onBeforeRequest.addListener(
    (details) => {
      if (details.tabId >= 0) {
        const edit = parseEdit(details.requestBody as EditRequestBody | null | undefined);
        pending.set(details.requestId, edit);
      }
      return undefined;
    },
    filter,
    ['requestBody'],
  );
  browser.webRequest.onErrorOccurred.addListener((details) => {
    pending.delete(details.requestId);
  }, filter);
  browser.webRequest.onCompleted.addListener((details) => {
    const parsed = pending.get(details.requestId);
    pending.delete(details.requestId);
    if (!parsed || details.statusCode < 200 || details.statusCode >= 300) return;
    void parsed.then(async (edit) => {
      if (!edit) return;
      await browser.tabs
        .sendMessage(details.tabId, { type: 'playlistEdit', edit } satisfies ContentMessage, {
          frameId: details.frameId,
        })
        .catch(() => {
          /* no content script in that tab */
        });
    });
  }, filter);
}

/** The videos a request adds, or null if it adds none or can't be read. */
async function parseEdit(requestBody: EditRequestBody | null | undefined): Promise<PlaylistEdit | null> {
  try {
    const text = await readBody(requestBody);
    if (!text) return null;
    const body = JSON.parse(text);
    // "New playlist" in the Save dialog creates it with the video already in.
    if (body.videoIds?.length) return { addedVideoIds: body.videoIds, createdTitle: titleOf(body.title) };
    const addedVideoIds: string[] = (body.actions ?? [])
      .filter((a: any) => a?.action === 'ACTION_ADD_VIDEO' && a.addedVideoId)
      .map((a: any) => a.addedVideoId);
    if (!body.playlistId || !addedVideoIds.length) return null;
    return { playlistId: body.playlistId, addedVideoIds };
  } catch (err) {
    console.debug('[Playlist Hero] could not read a playlist request', err);
    return null;
  }
}

/** The request body as text. YouTube's own requests are usually gzipped. */
async function readBody(requestBody: EditRequestBody | null | undefined): Promise<string | undefined> {
  const parts = (requestBody?.raw ?? []).flatMap((part) => (part.bytes ? [part.bytes] : []));
  if (!parts.length) return undefined;
  const blob = new Blob(parts);
  const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
  const gzipped = head[0] === 0x1f && head[1] === 0x8b;
  if (!gzipped) return blob.text();
  return new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).text();
}

function titleOf(title: any): string {
  if (typeof title === 'string') return title;
  return title?.simpleText ?? title?.runs?.map((r: any) => r.text).join('') ?? '';
}
