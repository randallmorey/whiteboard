import Service from '@ember/service';
import { Fetch, RequestManager } from '@warp-drive/core';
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
 * The API (see `docs/api.md`), one method per endpoint this app uses.
 * It uses WarpDrive's transport without its store, as the editor's live SVG
 * is the source of truth, so there's nothing to cache.
 *
 * Methods reject with the failure's status (see `statusOf`).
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
   * Safe to repeat, as the client makes up the ID.
   *
   * @param path - the new path
   */
  async createPath(path: StoredPath): Promise<void> {
    await this.request('POST', '/api/paths', path);
  }

  /**
   * @param id - the path's
   * @param changes - the fields to change
   */
  async updatePath(id: string, changes: PathChanges): Promise<void> {
    await this.request('PATCH', `/api/paths/${id}`, changes);
  }

  /**
   * @param id - the path's
   */
  async deletePath(id: string): Promise<void> {
    await this.request('DELETE', `/api/paths/${id}`);
  }

  /**
   * @param method - the HTTP method
   * @param url - the same-origin URL
   * @param body - sent as JSON, if given
   * @returns the response's body; `null` for a 204
   */
  private async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    body?: object,
  ): Promise<T> {
    const { content } = await this.manager.request<T>({
      method,
      url,
      headers: new Headers(body && { 'Content-Type': 'application/json' }),
      ...(body && { body: JSON.stringify(body) }),
    });
    return content;
  }
}
