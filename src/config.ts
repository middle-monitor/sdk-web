import { ConfigError, InvalidConfigValueError } from './errors';

export interface Config {
  endpoint: string;
  service: string;
  // The bundle ships this to every visitor: only a service token belongs here,
  // never an "mm_" org API key (an org key authenticates on the dashboard API).
  token?: string;
  // -1 = auto (10 %); 0.0-1.0 for an explicit rate. Applies to fetch/XHR spans
  // only — reported errors are never sampled out.
  tracesSampleRate: number;
  // Origins allowed to receive the W3C traceparent header. Same-origin requests
  // always get it; a cross-origin one only if it matches here, since a header
  // the target does not allow fails its CORS preflight.
  propagateTraceHeaderCorsUrls: (string | RegExp)[];
  // URLs the tracer must never instrument. Always holds the endpoint itself, or
  // exporting a span would trace the export and loop forever.
  ignoreUrls: (string | RegExp)[];
  captureGlobalErrors: boolean;
  // Timeout in milliseconds for exports and error submissions.
  timeout: number;
}

export interface InitOptions {
  apiUrl?: string;
  service: string;
  token?: string;
  tracesSampleRate?: number;
  propagateTraceHeaderCorsUrls?: (string | RegExp)[];
  ignoreUrls?: (string | RegExp)[];
  captureGlobalErrors?: boolean;
  timeout?: number;
}

export const DEFAULT_API_URL = 'https://api.middlemonitor.io';
export const DEFAULT_TRACES_SAMPLE_RATE = 0.1;

export function newConfig(options: InitOptions): Config {
  if (!options?.service) {
    throw new ConfigError();
  }

  if (options.tracesSampleRate !== undefined) {
    const pct = options.tracesSampleRate;
    if (isNaN(pct) || pct < -1 || pct > 1) {
      throw new InvalidConfigValueError(
        `tracesSampleRate must be between -1 and 1, got ${options.tracesSampleRate}`,
      );
    }
  }

  const endpoint = (options.apiUrl || DEFAULT_API_URL).replace(/\/$/, '');

  return {
    endpoint,
    service: options.service,
    token: options.token,
    tracesSampleRate: options.tracesSampleRate ?? DEFAULT_TRACES_SAMPLE_RATE,
    propagateTraceHeaderCorsUrls: options.propagateTraceHeaderCorsUrls ?? [],
    ignoreUrls: [endpoint, ...(options.ignoreUrls ?? [])],
    captureGlobalErrors: options.captureGlobalErrors ?? true,
    timeout: options.timeout ?? 5000,
  };
}

export function resolveSampleRate(cfg: Config): number {
  return cfg.tracesSampleRate < 0 ? DEFAULT_TRACES_SAMPLE_RATE : cfg.tracesSampleRate;
}
