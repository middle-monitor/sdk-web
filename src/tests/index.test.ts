import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  init,
  captureError,
  flush,
  shutdown,
  getGlobalClient,
  _resetGlobalClientForTesting,
} from '../index';
import { ConfigError, UnsupportedEnvironmentError } from '../errors';

// jsdom rethrows an uncaught 'error' event at the runner unless its default
// action is canceled, which would fail the run for errors the test raised on purpose.
function dispatchWindowError(init: ErrorEventInit) {
  const swallow = (e: ErrorEvent) => e.preventDefault();
  window.addEventListener('error', swallow);
  try {
    window.dispatchEvent(new ErrorEvent('error', init));
  } finally {
    window.removeEventListener('error', swallow);
  }
}

describe('init', () => {
  let submitSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    init({ service: 'shop-web', apiUrl: 'https://api.example.com', token: 'svc_tok' });
    submitSpy = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(getGlobalClient()!, 'submitError').mockImplementation(submitSpy);
  });

  afterEach(async () => {
    await shutdown();
    _resetGlobalClientForTesting();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('refuses a config the backend would reject anyway', async () => {
    await shutdown();
    expect(() => init({ service: '' })).toThrow(ConfigError);
  });

  it('warns on a missing token: reports would land in the wrong org', async () => {
    await shutdown();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    init({ service: 'shop-web' });
    expect(warn).toHaveBeenCalled();
  });

  it('is idempotent, so a re-render or HMR reload does not double-report', () => {
    const first = getGlobalClient();
    init({ service: 'other', apiUrl: 'https://api.example.com' });
    expect(getGlobalClient()).toBe(first);
  });

  it('reports an uncaught error reaching window', () => {
    dispatchWindowError({ error: new Error('boom'), message: 'boom' });
    expect(submitSpy).toHaveBeenCalledTimes(1);
    expect(submitSpy.mock.calls[0][0].message).toBe('boom');
  });

  it('falls back to the event location when a cross-origin script hides the error object', () => {
    dispatchWindowError({
      message: 'Script error.',
      filename: 'https://cdn.example.com/x.js',
      lineno: 7,
    });
    expect(submitSpy.mock.calls[0][1]).toEqual({ file: 'https://cdn.example.com/x.js', line: 7 });
  });

  it('reports an unhandled promise rejection, the most common async crash', () => {
    const event = new Event('unhandledrejection') as PromiseRejectionEvent;
    Object.defineProperty(event, 'reason', { value: new Error('async boom') });
    window.dispatchEvent(event);
    expect(submitSpy).toHaveBeenCalledTimes(1);
  });

  it('turns a non-Error rejection into a report, since JS lets you reject anything', () => {
    const event = new Event('unhandledrejection') as PromiseRejectionEvent;
    Object.defineProperty(event, 'reason', { value: 'plain string' });
    window.dispatchEvent(event);
    expect(submitSpy.mock.calls[0][0].message).toBe('plain string');
  });

  // A rejected object would otherwise stringify to "[object Object]" and every
  // such rejection would collapse into a single fingerprint in the Errors view.
  it('serializes a rejected object so distinct payloads stay distinguishable', () => {
    const event = new Event('unhandledrejection') as PromiseRejectionEvent;
    Object.defineProperty(event, 'reason', { value: { code: 402, detail: 'card declined' } });
    window.dispatchEvent(event);
    expect(submitSpy.mock.calls[0][0].message).toBe('{"code":402,"detail":"card declined"}');
  });

  it('falls back to the page URL when the error event carries no filename', () => {
    dispatchWindowError({ message: 'Script error.' });
    expect(submitSpy.mock.calls[0][1]).toEqual({ file: window.location.href, line: 0 });
  });

  it('stops reporting after shutdown, so a torn-down app leaks no listeners', async () => {
    await shutdown();
    dispatchWindowError({ error: new Error('boom'), message: 'boom' });
    expect(submitSpy).not.toHaveBeenCalled();
  });
});

describe('captureGlobalErrors: false', () => {
  afterEach(async () => {
    await shutdown();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('leaves window handlers alone when the host app owns error handling', () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
    init({ service: 'shop-web', apiUrl: 'https://api.example.com', token: 't', captureGlobalErrors: false });
    const spy = vi.spyOn(getGlobalClient()!, 'submitError').mockResolvedValue(undefined);

    dispatchWindowError({ error: new Error('boom'), message: 'boom' });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('server-side rendering', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    _resetGlobalClientForTesting();
  });

  // SSR frameworks run the same bundle on the server, where the whole SDK
  // (window handlers, fetch instrumentation) has nothing to attach to. Failing
  // loudly at init beats reporting nothing and looking like it works.
  it('refuses to start without a window instead of half-initializing', () => {
    vi.stubGlobal('window', undefined);
    expect(() => init({ service: 'shop-web' })).toThrow(UnsupportedEnvironmentError);
  });
});

describe('captureError', () => {
  afterEach(async () => {
    await shutdown();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('does nothing before init rather than throwing inside a framework error handler', () => {
    expect(() => captureError(new Error('boom'))).not.toThrow();
  });

  it('is the hook a framework error boundary calls', () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
    init({ service: 'shop-web', apiUrl: 'https://api.example.com', token: 't' });
    const spy = vi.spyOn(getGlobalClient()!, 'submitError').mockResolvedValue(undefined);

    captureError(new Error('render failed'), { file: 'CheckoutButton.tsx', line: 42 });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]).toEqual({ file: 'CheckoutButton.tsx', line: 42 });
  });
});

describe('flush', () => {
  afterEach(async () => {
    await shutdown();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // Apps call flush() on unload without knowing whether init() ever ran, e.g.
  // when the token is missing in a preview build.
  it('resolves before init rather than rejecting on page unload', async () => {
    await expect(flush()).resolves.toBeUndefined();
  });

  it('delegates to the client once initialized', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
    init({ service: 'shop-web', apiUrl: 'https://api.example.com', token: 't' });
    const spy = vi.spyOn(getGlobalClient()!, 'flush').mockResolvedValue(undefined);

    await flush();
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
