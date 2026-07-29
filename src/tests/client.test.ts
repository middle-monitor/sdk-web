import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { trace, type Span } from '@opentelemetry/api';
import { BrowserClient, locationFromStack } from '../client';
import { newConfig } from '../config';

describe('locationFromStack', () => {
  it('reads file and line from a Chrome stack', () => {
    const stack = [
      'Error: boom',
      '    at checkout (https://shop.example.com/assets/app-4f2a.js:118:23)',
    ].join('\n');
    expect(locationFromStack(stack, 'fallback')).toEqual({
      file: 'https://shop.example.com/assets/app-4f2a.js',
      line: 118,
    });
  });

  it('reads file and line from a Firefox stack, whose format differs', () => {
    const stack = 'checkout@https://shop.example.com/assets/app-4f2a.js:118:23';
    expect(locationFromStack(stack, 'fallback')).toEqual({
      file: 'https://shop.example.com/assets/app-4f2a.js',
      line: 118,
    });
  });

  it('falls back to the page URL when a cross-origin script hides the stack', () => {
    expect(locationFromStack(undefined, 'https://shop.example.com/cart')).toEqual({
      file: 'https://shop.example.com/cart',
      line: 0,
    });
  });
});

describe('BrowserClient.submitError', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function client(overrides = {}) {
    return new BrowserClient(
      newConfig({ service: 'shop-web', apiUrl: 'https://api.example.com', token: 'svc_tok', ...overrides }),
    );
  }

  it('posts to the errors ingest endpoint with the service token', async () => {
    await client().submitError(new Error('boom'));

    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.example.com/api/v1/errors');
    expect(options.method).toBe('POST');
    expect(options.headers.Authorization).toBe('Bearer svc_tok');
  });

  it('sends every field the backend requires, or the report is rejected with a 400', async () => {
    await client().submitError(new Error('boom'));

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.name).toBeTruthy();
    expect(body.message).toBeTruthy();
    expect(body.file).toBeTruthy();
    expect(body.service).toBeTruthy();
  });

  it('uses keepalive so a crash still reports while the page unloads', async () => {
    await client().submitError(new Error('boom'));
    expect(fetchMock.mock.calls[0][1].keepalive).toBe(true);
  });

  it('prefers an explicit location over the parsed stack', async () => {
    await client().submitError(new Error('boom'), { file: 'CheckoutButton.tsx', line: 42 });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.file).toBe('CheckoutButton.tsx');
    expect(body.line).toBe(42);
  });

  it('swallows a failing report: monitoring must never break the host app', async () => {
    fetchMock.mockRejectedValue(new Error('network down'));
    await expect(client().submitError(new Error('boom'))).resolves.toBeUndefined();
  });

  it('reports even when tracing is fully sampled out: a dropped crash is a crash nobody sees', async () => {
    await client({ tracesSampleRate: 0 }).submitError(new Error('boom'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('omits Authorization when no token is set, rather than sending a bogus header', async () => {
    await client({ token: undefined }).submitError(new Error('boom'));
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBeUndefined();
  });

  // Without the trace id the Errors view cannot jump to the failing request,
  // which is the whole point of running the tracer alongside error reporting.
  it('attaches the active trace id so the error links to its trace', async () => {
    const span = {
      spanContext: () => ({ traceId: '4bf92f3577b34da6a3ce929d0e0e4736', spanId: '00f067aa0ba902b7', traceFlags: 1 }),
    } as unknown as Span;
    vi.spyOn(trace, 'getActiveSpan').mockReturnValue(span);

    await client().submitError(new Error('boom'));

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.trace_id).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
  });

  // A non-recording span carries all-zero ids; forwarding them would have the
  // backend index an error against a trace that does not exist.
  it('omits trace_id when the span context is not valid', async () => {
    const span = {
      spanContext: () => ({ traceId: '00000000000000000000000000000000', spanId: '0000000000000000', traceFlags: 0 }),
    } as unknown as Span;
    vi.spyOn(trace, 'getActiveSpan').mockReturnValue(span);

    await client().submitError(new Error('boom'));

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.trace_id).toBeUndefined();
  });

  it('omits trace_id outside any span, rather than sending an empty one', async () => {
    vi.spyOn(trace, 'getActiveSpan').mockReturnValue(undefined);

    await client().submitError(new Error('boom'));

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.trace_id).toBeUndefined();
  });
});

describe('BrowserClient lifecycle', () => {
  function client() {
    return new BrowserClient(
      newConfig({ service: 'shop-web', apiUrl: 'https://api.example.com', token: 'svc_tok' }),
    );
  }

  // flush() and shutdown() are wired to unload handlers, which fire whether or
  // not init() ever ran — a throw there would surface as a page error.
  it('flushes without a provider instead of throwing on an uninitialized client', async () => {
    await expect(client().flush()).resolves.toBeUndefined();
  });

  it('shuts down without a provider, so teardown is safe in any order', async () => {
    await expect(client().shutdown()).resolves.toBeUndefined();
  });

  // init() boots the real tracer provider and patches fetch/XHR globally, so it
  // runs here once and is torn down immediately to keep the suite isolated.
  it('boots a tracer and tears it down cleanly', async () => {
    const c = client();
    c.init();
    await expect(c.flush()).resolves.toBeUndefined();
    await expect(c.shutdown()).resolves.toBeUndefined();
  });

  it('ignores a second init, so a re-render does not stack instrumentations', async () => {
    const c = client();
    c.init();
    c.init();
    await c.shutdown();
  });
});
