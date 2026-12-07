import { Injectable } from '@nestjs/common';
import { AuthService, type Session } from '../auth/auth.service';
import { ADMIN_CONSENT, FEATURES, type Feature } from './features';

const ROOT = 'https://graph.microsoft.com';
const RETRYABLE = new Set([429, 503, 504]);
const MAX_RETRIES = 3;

/** Request body type of the global fetch, without depending on DOM typings. */
type FetchBody = NonNullable<NonNullable<Parameters<typeof fetch>[1]>['body']>;

export type Query = Record<string, string | number | boolean | undefined>;

export interface RequestOptions {
  query?: Query;
  /** JSON body. */
  body?: unknown;
  /** Binary body (uploads). */
  rawBody?: Uint8Array;
  headers?: Record<string, string>;
  beta?: boolean;
  /** Capability this call belongs to; used to explain a 403. */
  feature?: Feature;
  responseType?: 'json' | 'text';
}

export class GraphError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

@Injectable()
export class GraphService {
  constructor(private readonly auth: AuthService) {}

  me(): Promise<Session> {
    return this.auth.session();
  }

  buildUrl(path: string, query?: Query, beta = false): string {
    let url: string;
    if (/^https?:\/\//i.test(path)) {
      // The bearer token must never be sent anywhere but Graph.
      if (new URL(path).origin !== ROOT)
        throw new Error(`Refusing to call a non-Graph URL: ${path}`);
      url = path;
    } else {
      url = `${ROOT}/${beta ? 'beta' : 'v1.0'}${path.startsWith('/') ? '' : '/'}${path}`;
    }
    const qs = Object.entries(query ?? {})
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
      .join('&');
    return qs ? `${url}${url.includes('?') ? '&' : '?'}${qs}` : url;
  }

  async request<T = any>(
    method: string,
    path: string,
    opts: RequestOptions = {},
  ): Promise<T> {
    const url = this.buildUrl(path, opts.query, opts.beta);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...opts.headers,
    };
    let body: FetchBody | undefined;
    if (opts.rawBody) {
      body = opts.rawBody as FetchBody;
      headers['Content-Type'] ??= 'application/octet-stream';
    } else if (opts.body !== undefined) {
      body = JSON.stringify(opts.body);
      headers['Content-Type'] = 'application/json';
    }

    let forceRefresh = false;
    for (let attempt = 0; ; attempt++) {
      const token = await this.auth.getToken(forceRefresh);
      const res = await fetch(url, {
        method,
        body,
        headers: { ...headers, Authorization: `Bearer ${token}` },
      });

      if (res.status === 401 && !forceRefresh) {
        forceRefresh = true;
        continue;
      }
      if (RETRYABLE.has(res.status) && attempt < MAX_RETRIES) {
        const retryAfter = Number(res.headers.get('retry-after'));
        const seconds =
          Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter, 30)
            : 2 ** attempt;
        await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
        continue;
      }
      if (!res.ok) throw await this.toError(res, opts.feature);

      const text = await res.text();
      if (opts.responseType === 'text') return text as T;
      return (text ? JSON.parse(text) : undefined) as T;
    }
  }

  /** Follow `@odata.nextLink` until `max` items are collected. */
  async paged<T = any>(
    path: string,
    opts: RequestOptions = {},
    max = 200,
  ): Promise<T[]> {
    const items: T[] = [];
    let next: string | undefined = path;
    let pageOpts: RequestOptions = opts;
    while (next && items.length < max) {
      const page: any = await this.request('GET', next, pageOpts);
      items.push(...(page?.value ?? []));
      next = page?.['@odata.nextLink'];
      pageOpts = { headers: opts.headers, feature: opts.feature };
    }
    return items.slice(0, max);
  }

  private async toError(res: Response, feature?: Feature): Promise<GraphError> {
    const text = await res.text();
    let code = String(res.status);
    let message = text.slice(0, 500);
    try {
      const parsed = JSON.parse(text);
      code = parsed?.error?.code ?? code;
      message = parsed?.error?.message ?? message;
    } catch {
      // non-JSON error body; keep the raw text
    }
    let full = `Graph ${res.status} ${code}: ${message}`;
    if (res.status === 403) full += await this.scopeHint(feature);
    return new GraphError(res.status, code, full);
  }

  private async scopeHint(feature?: Feature): Promise<string> {
    const granted = await this.auth.session().then(
      (s) => s.scopes,
      () => [] as string[],
    );
    let hint = ` | Granted scopes: ${granted.join(', ') || '(none)'}.`;
    if (feature) {
      const needed = FEATURES[feature];
      const admin = needed.every((s) => ADMIN_CONSENT.has(s));
      hint +=
        ` To ${feature}, the sign-in needs one of: ${needed.join(', ')}` +
        (admin ? ' (requires tenant admin consent).' : '.') +
        ` Request it with \`app-mcp-microsoft-graph login --scopes ${needed[0]}\`.`;
    }
    return hint;
  }
}
