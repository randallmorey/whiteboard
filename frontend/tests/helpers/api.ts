import { present } from 'whiteboard-frontend/tests/helpers';

/**
 * A path's `d`, as `docs/api.md` gives its grammar.
 */
export const D = (() => {
  const number = String.raw`-?\d{1,7}(?:\.\d{1,2})?`;
  const pair = `${number} ${number}`;
  return new RegExp(
    `^(?:M${pair}(?:(?:L${pair}|C${pair} ${pair} ${pair})+Z?|Z))+$`,
  );
})();

/**
 * A path's ID, as `docs/api.md` gives it.
 */
export const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * A request the app sent.
 */
export interface ApiRequest {
  /**
   * The method and URL, e.g. `GET /api/whiteboards/abc`.
   */
  call: string;
  /**
   * The parsed body, if any.
   */
  body?: unknown;
  /**
   * Its content type, if any.
   */
  contentType: string | null;
  /**
   * Its `X-Client-Id` header, only if it had one.
   */
  clientId?: string;
}

/**
 * An answer:  a status and what to send as JSON; or a body to send as it is,
 * as a proxy might; or `'offline'` for no response at all.
 */
export type ApiAnswer =
  { status: number; json?: unknown; text?: string } | 'offline';

/**
 * Answers a request.
 */
type Answerer = (request: ApiRequest) => ApiAnswer | Promise<ApiAnswer>;

/**
 * A stand-in for the network, so no test calls a real backend.
 */
export class ApiStub {
  /**
   * Every request, in order.
   */
  requests: ApiRequest[] = [];

  /**
   * How many requests are waiting for their answer.
   */
  inFlight = 0;

  /**
   * The most requests that ever waited at once.
   */
  mostInFlight = 0;

  /**
   * How requests are answered.
   *
   * @returns the answer
   */
  #answer: Answerer = () => NOT_FOUND;

  /**
   * Changes how requests are answered; until then, with a 404, as for any
   * unknown URL.
   *
   * @param answer - answers each request from now on
   */
  respond(answer: Answerer) {
    this.#answer = answer;
  }

  /**
   * @returns each request's method and URL
   */
  get calls(): string[] {
    return this.requests.map(({ call }) => call);
  }

  /**
   * Stands in for `window.fetch`.
   *
   * @param input - the URL
   * @param init - the rest of the request
   * @returns the response
   */
  fetch = async (
    input: RequestInfo | URL,
    init: RequestInit = {},
  ): Promise<Response> => {
    const { body, method } = init;
    if (typeof input !== 'string') throw new Error('Expected a URL string');
    const headers = new Headers(init.headers);
    const clientId = headers.get('x-client-id');
    const request: ApiRequest = {
      call: `${method} ${input}`,
      contentType: headers.get('content-type'),
      ...(typeof body === 'string' && { body: JSON.parse(body) as unknown }),
      ...(clientId !== null && { clientId }),
    };
    this.requests.push(request);
    this.inFlight++;
    this.mostInFlight = Math.max(this.mostInFlight, this.inFlight);
    try {
      const answer = await this.#answer(request);
      if (answer === 'offline') throw new TypeError('Failed to fetch');
      const { json, status, text } = answer;
      const content = json === undefined ? text : JSON.stringify(json);
      return new Response(content ?? null, { status });
    } finally {
      this.inFlight--;
    }
  };
}

/**
 * As the API answers for what doesn't exist.
 */
export const NOT_FOUND: ApiAnswer = {
  status: 404,
  json: { error: { code: 'not_found', message: 'Not found.' } },
};

/**
 * Replaces the network for each test.
 *
 * @param hooks - the module's
 * @returns gets the current test's stub
 */
export function setupApi(hooks: NestedHooks): () => ApiStub {
  let stub: ApiStub;
  const original = Object.getOwnPropertyDescriptor(window, 'fetch');

  hooks.beforeEach(function () {
    stub = new ApiStub();
    window.fetch = stub.fetch;
  });

  hooks.afterEach(function () {
    Object.defineProperty(window, 'fetch', present(original, 'fetch'));
  });

  return () => stub;
}

/**
 * An answer given by hand, for what happens meanwhile.
 */
export class Deferred<T> {
  /**
   * Resolves the promise.
   */
  resolve!: (value: T) => void;

  /**
   * Waits for `resolve`.
   */
  promise = new Promise<T>((resolve) => {
    this.resolve = resolve;
  });
}
