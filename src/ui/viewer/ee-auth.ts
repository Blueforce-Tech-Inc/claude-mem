/**
 * BlueCortex EE tenant adaptation (ee branch only).
 *
 * Standalone mode is untouched: when no X-API-Key is stored nothing is injected
 * and every request behaves exactly as upstream. When a key exists it is added
 * as an X-API-Key header to same-origin /api/** fetches and to the streaming
 * /stream request. Credentials are never placed in URLs — the EE backend is
 * header/cookie-only and rejects credentials in query strings with 403.
 *
 * The key lives exclusively in sessionStorage — never localStorage, never URLs,
 * never cookies.
 */

const EE_KEY_STORAGE = 'cortex_tenant_api_key';

export function readEeKey(): string {
  try {
    return sessionStorage.getItem(EE_KEY_STORAGE) || '';
  } catch {
    return '';
  }
}

export function writeEeKey(key: string): void {
  sessionStorage.setItem(EE_KEY_STORAGE, key.trim());
}

export function clearEeKey(): void {
  sessionStorage.removeItem(EE_KEY_STORAGE);
}

interface EeWindow {
  fetch: typeof window.fetch;
  EventSource: typeof EventSource;
  __eeAuthInstalled?: boolean;
}

function sameOriginApi(url: string): boolean {
  try {
    const parsed = new URL(url, window.location.origin);
    return parsed.origin === window.location.origin && parsed.pathname.startsWith('/api/');
  } catch {
    return false;
  }
}

/** Idempotent: safe to call on every App mount. */
export function installEeNetworkHooks(): void {
  const w = window as unknown as EeWindow;
  if (w.__eeAuthInstalled) return;
  w.__eeAuthInstalled = true;

  const originalFetch = w.fetch.bind(w);
  const patchedFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!sameOriginApi(url)) return originalFetch(input, init);

    const key = readEeKey();
    const nextInit: RequestInit = { ...init };
    // BFF SSO keeps the session in a same-origin HttpOnly cookie. Never
    // override an explicit caller choice, but make the default work for SSO.
    if (nextInit.credentials === undefined) nextInit.credentials = 'same-origin';
    const headers = new Headers(nextInit.headers || (input instanceof Request ? input.headers : undefined));
    if (key && !headers.has('X-API-Key')) headers.set('X-API-Key', key);
    nextInit.headers = headers;

    if (input instanceof Request) {
      // Re-wrap the Request so method/body/signal/credentials survive; only the
      // header set and the defaulted credentials are replaced.
      return originalFetch(new Request(input, nextInit));
    }
    return originalFetch(input, nextInit);
  };
  // Preserve the static members of the native fetch (e.g. fetch.preconnect).
  w.fetch = Object.assign(patchedFetch, originalFetch) as typeof window.fetch;

  const OriginalEventSource = w.EventSource;

  // --- Streaming EventSource over fetch -------------------------------------
  // EventSource cannot set request headers, so a key-authenticated same-origin
  // /stream connection is implemented with fetch + a spec-compliant SSE parser.
  const CONNECTING = 0;
  const OPEN = 1;
  const CLOSED = 2;
  const RECONNECT_DELAYS_MS = [1000, 2000, 5000];

  interface Boundary { index: number; length: number }

  function nextBoundary(buffer: string): Boundary | null {
    const found: Boundary[] = [];
    const lf = buffer.indexOf('\n\n');
    const crlf = buffer.indexOf('\r\n\r\n');
    const cr = buffer.indexOf('\r\r');
    if (lf >= 0) found.push({ index: lf, length: 2 });
    if (crlf >= 0) found.push({ index: crlf, length: 4 });
    if (cr >= 0) found.push({ index: cr, length: 2 });
    if (found.length === 0) return null;
    found.sort((a, b) => a.index - b.index);
    return found[0];
  }

  class FetchEventSource extends EventTarget {
    readonly CONNECTING = CONNECTING;
    readonly OPEN = OPEN;
    readonly CLOSED = CLOSED;
    readonly url: string;
    readonly withCredentials = true;
    readyState: number = CONNECTING;

    onopen: ((this: EventSource, ev: Event) => any) | null = null;
    onmessage: ((this: EventSource, ev: MessageEvent) => any) | null = null;
    onerror: ((this: EventSource, ev: Event) => any) | null = null;

    private readonly key: string;
    private controller: AbortController | null = null;
    private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    private attempt = 0;
    private explicitlyClosed = false;

    constructor(url: string, key: string) {
      super();
      this.url = url;
      this.key = key;
      void this.connect();
    }

    close(): void {
      if (this.explicitlyClosed) return;
      this.explicitlyClosed = true;
      this.readyState = CLOSED;
      if (this.reconnectTimer !== null) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.controller?.abort();
      this.controller = null;
    }

    private emit(type: 'open' | 'message' | 'error', event: Event): void {
      const self = this as unknown as EventSource;
      if (type === 'open') this.onopen?.call(self, event);
      else if (type === 'message') this.onmessage?.call(self, event as MessageEvent);
      else this.onerror?.call(self, event);
      this.dispatchEvent(event);
    }

    private handleFrame(frame: string): void {
      const dataLines: string[] = [];
      for (const raw of frame.split(/\r\n|\n|\r/)) {
        if (!raw || raw.startsWith(':')) continue; // ignore comments/blank lines
        const colon = raw.indexOf(':');
        if (colon < 0) {
          if (raw === 'data') dataLines.push('');
          continue;
        }
        const field = raw.slice(0, colon);
        let value = raw.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'data') dataLines.push(value);
      }
      if (dataLines.length === 0) return;
      this.emit('message', new MessageEvent('message', { data: dataLines.join('\n') }));
    }

    private scheduleReconnect(): void {
      if (this.explicitlyClosed) return;
      const delay = RECONNECT_DELAYS_MS[Math.min(this.attempt, RECONNECT_DELAYS_MS.length - 1)];
      this.attempt += 1;
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        void this.connect();
      }, delay);
    }

    private async connect(): Promise<void> {
      if (this.explicitlyClosed) return;
      this.readyState = CONNECTING;
      const controller = new AbortController();
      this.controller = controller;
      try {
        const response = await fetch(this.url, {
          headers: { 'X-API-Key': this.key, 'Accept': 'text/event-stream' },
          credentials: 'same-origin',
          signal: controller.signal,
        });
        if (!response.ok || !response.body) throw new Error(`SSE HTTP ${response.status}`);
        if (this.explicitlyClosed) return;
        this.attempt = 0;
        this.readyState = OPEN;
        this.emit('open', new Event('open'));

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (!this.explicitlyClosed) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let boundary: Boundary | null;
          while (!this.explicitlyClosed && (boundary = nextBoundary(buffer)) !== null) {
            const frame = buffer.slice(0, boundary.index);
            buffer = buffer.slice(boundary.index + boundary.length);
            this.handleFrame(frame);
          }
        }
      } catch {
        // A failed or aborted connection is handled below as a disconnect.
      } finally {
        if (this.controller === controller) this.controller = null;
      }
      if (this.explicitlyClosed) return;
      this.readyState = CLOSED;
      this.emit('error', new Event('error'));
      this.scheduleReconnect();
    }
  }

  // MUST be a class, not an arrow function: the application calls
  // `new EventSource(...)`. An arrow wrapper is not constructible and throws
  // "EventSource is not a constructor". A class also survives esbuild minification,
  // which is free to rewrite a plain function into an arrow.
  class PatchedEventSource extends EventTarget {
    constructor(url: string | URL, init?: EventSourceInit) {
      super();
      const target = url.toString();
      const key = readEeKey();
      try {
        const parsed = new URL(target, window.location.origin);
        if (key && parsed.origin === window.location.origin && parsed.pathname === '/stream') {
          // Key-authenticated stream: EventSource cannot set headers, so use the
          // fetch-backed implementation which injects X-API-Key.
          return new FetchEventSource(target, key) as unknown as PatchedEventSource;
        }
      } catch {
        // Fall through to the native EventSource for unusual URLs.
      }
      // No key (BFF SSO cookie or standalone CE): delegate to the native client.
      // Never append credentials to the URL.
      return new OriginalEventSource(target, {
        ...init,
        withCredentials: true,
      }) as unknown as PatchedEventSource;
    }
  }

  // Preserve the static constants callers may read off the global constructor.
  // Guard for non-browser environments where the native global is absent.
  const EventSourceWithStatics = Object.assign(PatchedEventSource, {
    CONNECTING: OriginalEventSource?.CONNECTING ?? CONNECTING,
    OPEN: OriginalEventSource?.OPEN ?? OPEN,
    CLOSED: OriginalEventSource?.CLOSED ?? CLOSED,
  });
  w.EventSource = EventSourceWithStatics as unknown as typeof EventSource;
}

/** True when the backend refused the request for missing/invalid credentials. */
export async function probeUnauthorized(): Promise<boolean> {
  try {
    const res = await fetch('/api/observations?limit=1', { credentials: 'same-origin' });
    // EE edge: 401 invalid key, 403 tenant_required when no key is presented.
    // Both mean "this deployment needs a tenant key or SSO session".
    return res.status === 401 || res.status === 403;
  } catch {
    return false;
  }
}

export interface EeSsoProbe {
  ssoEnabled: boolean;
  authenticated: boolean;
  tenantId?: string;
  subject?: string;
  role?: string;
}

/** Read the BFF SSO session; returns null when SSO is unavailable. */
export async function probeSsoSession(): Promise<EeSsoProbe | null> {
  try {
    const res = await fetch('/api/sso/session', { credentials: 'same-origin' });
    if (!res.ok) return null;
    const body: unknown = await res.json();
    if (typeof body !== 'object' || body === null) return null;
    const fields = body as Record<string, unknown>;
    const str = (value: unknown): string | undefined =>
      typeof value === 'string' && value.length > 0 ? value : undefined;
    return {
      ssoEnabled: (fields.sso_enabled ?? fields.ssoEnabled) === true,
      authenticated: fields.authenticated === true,
      tenantId: str(fields.tenant_id ?? fields.tenantId),
      subject: str(fields.subject),
      role: str(fields.role),
    };
  } catch {
    return null;
  }
}
