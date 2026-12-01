/**
 * BlueCortex EE tenant adaptation (ee branch only).
 *
 * Standalone mode is untouched: when no X-API-Key is stored nothing is injected
 * and every request behaves exactly as upstream. When a key exists it is added
 * to same-origin /api/** fetches as an X-API-Key header and appended to /stream
 * EventSource URLs as ?api_key= (EventSource cannot set custom headers; the EE
 * gateway accepts the query parameter on GET /stream only).
 *
 * The key lives exclusively in sessionStorage — never localStorage, never URLs
 * outside the /stream query, never cookies.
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

function withApiKey(url: string): string {
  const key = readEeKey();
  if (!key) return url;
  try {
    const parsed = new URL(url, window.location.origin);
    if (parsed.origin !== window.location.origin) return url;
    if (parsed.pathname === '/stream') {
      // EventSource cannot carry custom headers; the EE edge accepts the key on
      // this one GET endpoint. Never logged, never persisted.
      parsed.searchParams.set('api_key', key);
      return parsed.toString();
    }
    return url;
  } catch {
    return url;
  }
}

interface EeWindow {
  fetch: typeof window.fetch;
  EventSource: typeof EventSource;
  __eeAuthInstalled?: boolean;
}

/** Idempotent: safe to call on every App mount. */
export function installEeNetworkHooks(): void {
  const w = window as unknown as EeWindow;
  if (w.__eeAuthInstalled) return;
  w.__eeAuthInstalled = true;

  const originalFetch = w.fetch.bind(w);
  const patchedFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const key = readEeKey();
    if (!key) return originalFetch(input, init);
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    // Same-origin /api/** only; never touch cross-origin requests.
    try {
      const parsed = new URL(url, window.location.origin);
      if (parsed.origin !== window.location.origin || !parsed.pathname.startsWith('/api/')) {
        return originalFetch(input, init);
      }
    } catch {
      return originalFetch(input, init);
    }
    const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
    if (!headers.has('X-API-Key')) headers.set('X-API-Key', key);
    if (input instanceof Request) {
      // Re-wrap the Request so method/body/signal/credentials survive; only the
      // header set is replaced.
      return originalFetch(new Request(input, { ...init, headers }));
    }
    const nextInit: RequestInit = { ...init, headers };
    return originalFetch(url, nextInit);
  };
  // Preserve the static members of the native fetch (e.g. fetch.preconnect).
  w.fetch = Object.assign(patchedFetch, originalFetch) as typeof window.fetch;

  const OriginalEventSource = w.EventSource;
  class EeEventSource extends OriginalEventSource {
    constructor(url: string | URL, eventSourceInitDict?: EventSourceInit) {
      super(withApiKey(url.toString()), eventSourceInitDict);
    }
  }
  w.EventSource = EeEventSource;
}

/** True when the backend refused the request for missing/invalid credentials. */
export async function probeUnauthorized(): Promise<boolean> {
  try {
    const res = await fetch('/api/observations?limit=1');
    // EE edge: 401 invalid key, 403 tenant_required when no key is presented.
    // Both mean "this deployment needs a tenant key".
    return res.status === 401 || res.status === 403;
  } catch {
    return false;
  }
}
