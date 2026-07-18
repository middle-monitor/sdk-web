import { describe, it, expect } from 'vitest';
import { newConfig, resolveSampleRate, DEFAULT_API_URL, DEFAULT_TRACES_SAMPLE_RATE } from '../config';
import { ConfigError, InvalidConfigValueError } from '../errors';

describe('newConfig', () => {
  it('requires a service, since the backend rejects a report without one', () => {
    expect(() => newConfig({ service: '' })).toThrow(ConfigError);
  });

  it('defaults to the public api when no apiUrl is given', () => {
    expect(newConfig({ service: 'shop-web' }).endpoint).toBe(DEFAULT_API_URL);
  });

  it('strips a trailing slash so built URLs never double up', () => {
    expect(newConfig({ service: 'shop-web', apiUrl: 'https://api.example.com/' }).endpoint).toBe(
      'https://api.example.com',
    );
  });

  it('always ignores its own endpoint, or exporting a span would trace the export', () => {
    const cfg = newConfig({ service: 'shop-web', apiUrl: 'https://api.example.com' });
    expect(cfg.ignoreUrls).toContain('https://api.example.com');
  });

  it('keeps caller-supplied ignoreUrls alongside the endpoint', () => {
    const cfg = newConfig({
      service: 'shop-web',
      apiUrl: 'https://api.example.com',
      ignoreUrls: [/analytics/],
    });
    expect(cfg.ignoreUrls).toHaveLength(2);
    expect(cfg.ignoreUrls[0]).toBe('https://api.example.com');
  });

  it('never propagates traceparent cross-origin unless asked, to not break their CORS', () => {
    expect(newConfig({ service: 'shop-web' }).propagateTraceHeaderCorsUrls).toEqual([]);
  });

  it('rejects a sample rate outside -1..1', () => {
    expect(() => newConfig({ service: 'shop-web', tracesSampleRate: 2 })).toThrow(
      InvalidConfigValueError,
    );
    expect(() => newConfig({ service: 'shop-web', tracesSampleRate: -2 })).toThrow(
      InvalidConfigValueError,
    );
  });

  it('accepts 0 as an explicit "trace nothing" rather than falling back to the default', () => {
    const cfg = newConfig({ service: 'shop-web', tracesSampleRate: 0 });
    expect(cfg.tracesSampleRate).toBe(0);
    expect(resolveSampleRate(cfg)).toBe(0);
  });

  it('captures global errors unless the host app opts out', () => {
    expect(newConfig({ service: 'shop-web' }).captureGlobalErrors).toBe(true);
    expect(newConfig({ service: 'shop-web', captureGlobalErrors: false }).captureGlobalErrors).toBe(
      false,
    );
  });
});

describe('resolveSampleRate', () => {
  it('maps the -1 auto rate onto the default', () => {
    const cfg = newConfig({ service: 'shop-web', tracesSampleRate: -1 });
    expect(resolveSampleRate(cfg)).toBe(DEFAULT_TRACES_SAMPLE_RATE);
  });
});
