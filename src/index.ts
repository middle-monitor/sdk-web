import { Config, InitOptions, newConfig } from './config';
import { BrowserClient, ErrorLocation } from './client';
import { UnsupportedEnvironmentError } from './errors';

let _client: BrowserClient | null = null;
let _detachGlobalHandlers: (() => void) | null = null;

// Anything can be thrown or rejected in JS, not just Error.
function toError(value: unknown, fallbackName: string): Error {
  if (value instanceof Error) return value;
  const error = new Error(typeof value === 'string' ? value : JSON.stringify(value));
  error.name = fallbackName;
  return error;
}

function attachGlobalHandlers(client: BrowserClient): () => void {
  const onError = (event: ErrorEvent) => {
    const error = event.error
      ? toError(event.error, 'Error')
      : toError(event.message, 'WindowError');
    // A cross-origin script gives no stack, only the event's own location.
    const location: Partial<ErrorLocation> | undefined = event.error
      ? undefined
      : { file: event.filename || window.location.href, line: event.lineno || 0 };
    client.submitError(error, location).catch(() => {});
  };

  const onRejection = (event: PromiseRejectionEvent) => {
    client.submitError(toError(event.reason, 'UnhandledRejection')).catch(() => {});
  };

  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);

  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
  };
}

export function init(options: InitOptions): void {
  if (typeof window === 'undefined') {
    throw new UnsupportedEnvironmentError();
  }
  if (_client) return;

  const cfg = newConfig(options);
  _client = new BrowserClient(cfg);
  _client.init();

  if (!cfg.token) {
    console.warn(`[Middle-Monitor] initialized without token: service=${cfg.service}`);
  }

  if (cfg.captureGlobalErrors) {
    _detachGlobalHandlers = attachGlobalHandlers(_client);
  }
}

export function getGlobalClient(): BrowserClient | null {
  return _client;
}

// The one hook every framework needs: wire it into the framework's own error
// handler, which swallows errors before they ever reach window.onerror.
export function captureError(error: unknown, location?: Partial<ErrorLocation>): void {
  _client?.submitError(toError(error, 'Error'), location).catch(() => {});
}

export function flush(): Promise<void> {
  return _client?.flush() ?? Promise.resolve();
}

export async function shutdown(): Promise<void> {
  _detachGlobalHandlers?.();
  _detachGlobalHandlers = null;
  await _client?.shutdown();
  _client = null;
}

export function _resetGlobalClientForTesting(): void {
  _detachGlobalHandlers?.();
  _detachGlobalHandlers = null;
  _client = null;
}

export type { Config, InitOptions } from './config';
export type { ErrorLocation } from './client';
export { newConfig, DEFAULT_API_URL, DEFAULT_TRACES_SAMPLE_RATE } from './config';
export { BrowserClient } from './client';
export {
  MiddleMonitorError,
  ConfigError,
  InvalidConfigValueError,
  UnsupportedEnvironmentError,
} from './errors';
