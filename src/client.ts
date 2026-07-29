import { Resource } from '@opentelemetry/resources';
import { SemanticResourceAttributes } from '@opentelemetry/semantic-conventions';
import { WebTracerProvider } from '@opentelemetry/sdk-trace-web';
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  TraceIdRatioBasedSampler,
} from '@opentelemetry/sdk-trace-base';
// -proto exporter: the backend OTLP endpoints only accept application/x-protobuf
// (backend/api/otlp_handlers.go rejects JSON with 415), matching the other SDKs.
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { FetchInstrumentation } from '@opentelemetry/instrumentation-fetch';
import { XMLHttpRequestInstrumentation } from '@opentelemetry/instrumentation-xml-http-request';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { trace, isSpanContextValid } from '@opentelemetry/api';

import { Config, resolveSampleRate } from './config';

export interface ErrorLocation {
  file: string;
  line: number;
}

const CHROME_FRAME = /at [^(]*\(?(https?:\/\/[^\s)]+?):(\d+):\d+\)?/;
const FIREFOX_FRAME = /@(https?:\/\/[^\s]+?):(\d+):\d+/;

// Browsers disagree on stack format, and a cross-origin script yields none at
// all ("Script error."). Falls back to the page URL so the report still points
// somewhere the backend accepts (it rejects an empty file).
export function locationFromStack(stack: string | undefined, fallback: string): ErrorLocation {
  for (const line of (stack ?? '').split('\n')) {
    const match = line.match(CHROME_FRAME) ?? line.match(FIREFOX_FRAME);
    if (match?.[1]) {
      return { file: match[1], line: parseInt(match[2], 10) };
    }
  }
  return { file: fallback, line: 0 };
}

export class BrowserClient {
  private config: Config;
  private provider: WebTracerProvider | null = null;
  private initialized = false;

  constructor(config: Config) {
    this.config = config;
  }

  init(): void {
    if (this.initialized) return;

    const headers: Record<string, string> = {};
    if (this.config.token) {
      headers['Authorization'] = `Bearer ${this.config.token}`;
    }

    const exporter = new OTLPTraceExporter({
      url: `${this.config.endpoint}/v1/traces`,
      headers,
      timeoutMillis: this.config.timeout,
    });

    // ParentBased: once the sampling decision is made it must hold for the whole
    // trace, so a sampled page never exports a half-empty chain.
    this.provider = new WebTracerProvider({
      resource: new Resource({
        [SemanticResourceAttributes.SERVICE_NAME]: this.config.service,
      }),
      sampler: new ParentBasedSampler({
        root: new TraceIdRatioBasedSampler(resolveSampleRate(this.config)),
      }),
    });
    this.provider.addSpanProcessor(new BatchSpanProcessor(exporter));
    this.provider.register({ propagator: new W3CTraceContextPropagator() });

    registerInstrumentations({
      instrumentations: [
        new FetchInstrumentation({
          ignoreUrls: this.config.ignoreUrls,
          propagateTraceHeaderCorsUrls: this.config.propagateTraceHeaderCorsUrls,
          clearTimingResources: true,
        }),
        new XMLHttpRequestInstrumentation({
          ignoreUrls: this.config.ignoreUrls,
          propagateTraceHeaderCorsUrls: this.config.propagateTraceHeaderCorsUrls,
        }),
      ],
    });

    this.initialized = true;
  }

  // Errors are never sampled out: the Errors view is the product surface users
  // rely on, and a dropped crash report is a crash nobody sees.
  async submitError(error: Error, location?: Partial<ErrorLocation>): Promise<void> {
    if (!error) return;

    const pageUrl = typeof window !== 'undefined' ? window.location.href : '';
    const resolved = locationFromStack(error.stack, pageUrl);

    const payload: Record<string, unknown> = {
      name: error.name || 'Error',
      message: error.message || String(error),
      file: location?.file || resolved.file,
      line: location?.line ?? resolved.line,
      service: this.config.service,
      timestamp: new Date().toISOString(),
      http_url: pageUrl,
    };

    // Validity matters: a non-recording span yields an all-zero id, which the
    // backend would index as a real trace that matches nothing.
    const spanContext = trace.getActiveSpan()?.spanContext();
    if (spanContext && isSpanContextValid(spanContext)) {
      payload.trace_id = spanContext.traceId;
    }

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.config.token) headers['Authorization'] = `Bearer ${this.config.token}`;

    try {
      await fetch(`${this.config.endpoint}/api/v1/errors`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        // keepalive: a crash is often the last thing a page does before unloading.
        keepalive: true,
      });
    } catch {
      // fire-and-forget: reporting must never break the host app
    }
  }

  async flush(): Promise<void> {
    await this.provider?.forceFlush();
  }

  async shutdown(): Promise<void> {
    if (this.provider) await this.provider.shutdown();
    this.initialized = false;
  }
}
