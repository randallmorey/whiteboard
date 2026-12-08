import Service from '@ember/service';
import { Fetch, RequestManager } from '@warp-drive/core';
import { CLIENT_ID } from 'whiteboard-frontend/utils/client-id';
import type { Path, PathChanges } from 'whiteboard-frontend/utils/drawing';

/**
 * A whiteboard, as stored.
 */
export interface Whiteboard {
  id: string;
  slug: string;
}

/**
 * A path, as stored.
 */
export interface StoredPath extends Path {
  whiteboardId: string;
}

/**
 * @param error - what a request failed with
 * @returns the response's status; `0` if there was no usable response
 */
export function statusOf(error: unknown): number {
  const status = error instanceof Error && 'status' in error && error.status;
  return typeof status === 'number' ? status : 0;
}

/**
 * The header that says which tab a path write came from, so the API doesn't
 * tell that tab about it (see `CLIENT_ID`).
 */
export const CLIENT_ID_HEADER = 'X-Client-Id';

/**
 * The API (see `docs/api.md`), one method per endpoint this app uses.
 * It uses WarpDrive's transport without its store, as the editor's live SVG
 * is the source of truth, so there's nothing to cache.
 *
 * Path writes carry this tab's `CLIENT_ID`.  Methods reject with
 * the failure's status (see `statusOf`).
 */
export default class ApiService extends Service {
  /**
   * Only the transport, so nothing needs to be JSON:API.
   */
  private manager = new RequestManager().use([Fetch]);

  /**
   * @returns the new whiteboard, with a slug the server made up
   */
  createWhiteboard(): Promise<Whiteboard> {
    return this.request('POST', '/api/whiteboards', {});
  }

  /**
   * @param slug - the whiteboard's
   * @returns the whiteboard
   */
  findWhiteboard(slug: string): Promise<Whiteboard> {
    return this.request('GET', `/api/whiteboards/${encodeURIComponent(slug)}`);
  }

  /**
   * @param slug - the whiteboard's
   * @returns its paths, bottom to top
   */
  listPaths(slug: string): Promise<StoredPath[]> {
    return this.request(
      'GET',
      `/api/whiteboards/${encodeURIComponent(slug)}/paths`,
    );
  }

  /**
   * For a change another tab made (see `ChangesService`).
   *
   * @param id - the path's
   * @returns the path, as stored now
   */
  findPath(id: string): Promise<StoredPath> {
    return this.request('GET', `/api/paths/${encodeURIComponent(id)}`);
  }

  /**
   * Safe to repeat, as the client makes up the ID.
   *
   * @param path - the new path
   */
  async createPath(path: StoredPath): Promise<void> {
    await this.request('POST', '/api/paths', path, true);
  }

  /**
   * @param id - the path's
   * @param changes - the fields to change
   */
  async updatePath(id: string, changes: PathChanges): Promise<void> {
    await this.request('PATCH', `/api/paths/${id}`, changes, true);
  }

  /**
   * @param id - the path's
   */
  async deletePath(id: string): Promise<void> {
    await this.request('DELETE', `/api/paths/${id}`, undefined, true);
  }

  /**
   * @param method - the HTTP method
   * @param url - the same-origin URL
   * @param body - sent as JSON, if given
   * @param isPathWrite - whether to say which tab sent it (see `CLIENT_ID`)
   * @returns the response's body; `null` for a 204
   */
  private async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    body?: object,
    isPathWrite = false,
  ): Promise<T> {
    const headers = new Headers(body && { 'Content-Type': 'application/json' });
    if (isPathWrite) headers.set(CLIENT_ID_HEADER, CLIENT_ID);
    const { content } = await this.manager.request<T>({
      method,
      url,
      headers,
      ...(body && { body: JSON.stringify(body) }),
    });
    return content;
  }
}
