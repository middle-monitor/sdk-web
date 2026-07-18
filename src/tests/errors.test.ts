import { describe, it, expect } from 'vitest';
import {
  MiddleMonitorError,
  ConfigError,
  InvalidConfigValueError,
  UnsupportedEnvironmentError,
} from '../errors';

describe('MiddleMonitorError', () => {
  // Subclassing a built-in breaks instanceof once the class is transpiled down,
  // which would silently defeat every catch block below.
  it('survives instanceof so host apps can catch SDK errors by type', () => {
    expect(new MiddleMonitorError('boom')).toBeInstanceOf(Error);
    expect(new MiddleMonitorError('boom')).toBeInstanceOf(MiddleMonitorError);
  });

  it('carries its own name, so a caught error is identifiable in a log', () => {
    const err = new MiddleMonitorError('boom');
    expect(err.name).toBe('MiddleMonitorError');
    expect(err.message).toBe('boom');
  });
});

describe('ConfigError', () => {
  it('names the two fields without which nothing can be sent', () => {
    expect(new ConfigError().message).toBe('apiUrl and service required');
  });

  it('accepts a detail so the caller learns which field is wrong', () => {
    expect(new ConfigError('service required').message).toBe('service required');
  });

  it('is a MiddleMonitorError: one catch covers every SDK failure', () => {
    expect(new ConfigError()).toBeInstanceOf(MiddleMonitorError);
  });
});

describe('InvalidConfigValueError', () => {
  // Extends ConfigError rather than the base: code that already handles bad
  // config keeps working when a value is out of range, without a new catch.
  it('is caught by a handler that only knows about ConfigError', () => {
    const err = new InvalidConfigValueError('tracesSampleRate must be between -1 and 1, got 5');
    expect(err).toBeInstanceOf(ConfigError);
    expect(err.name).toBe('InvalidConfigValueError');
  });
});

describe('UnsupportedEnvironmentError', () => {
  it('points at the server package, the actual fix when it is thrown', () => {
    const err = new UnsupportedEnvironmentError();
    expect(err.message).toContain('@middle-monitor/sdk');
    expect(err).toBeInstanceOf(MiddleMonitorError);
  });
});
