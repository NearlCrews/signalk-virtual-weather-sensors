/**
 * Tests for the panelRoutes rate limiter.
 *
 * Focuses on the /api/test-key 429 path that is untested in index.test.ts:
 * once TEST_KEY_RATE_LIMIT requests arrive in the same minute-window, the
 * next call must receive 429 with the limiter message.
 *
 * The route function is imported directly so we can construct a minimal
 * PluginInstance stub without spinning up the full plugin lifecycle.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginInstance } from '../../plugin/instance.js';
import { PANEL_OPENAPI, registerPanelRoutes } from '../../plugin/panelRoutes.js';

import { RollingRequestWindow } from '../../services/quota/RollingRequestWindow.js';

// Build a minimal PluginInstance stub with only the fields panelRoutes reads.
function makeInstance(): PluginInstance {
  const window = new RollingRequestWindow();
  return {
    getRequestWindow: () => window,
    dailyApiQuota: 50,
    lifecycleController: null,
    emissionError: null,
    publishedPaths: new Map(),
    weatherService: null,
    pathMapper: null,
    marinePathMapper: null,
    cachedMarineDelta: null,
    cachedMarineDataRef: null,
    marineMetaEmitted: false,
    notifier: null,
    emissionTimer: null,
    state: 'stopped',
    startTime: null,
    logger: vi.fn(),
    cachedDelta: null,
    cachedWeatherDataRef: null,
    metaEmitted: false,
    weatherProviderRegistered: false,
    sourceRef: 'open-meteo' as import('@signalk/server-api').SourceRef,
    lastBanner: null,
  };
}

// Minimal express-shaped response builder.
function makeRes() {
  let capturedStatus: number | undefined;
  let capturedJson: unknown;
  const res = {
    status: vi.fn((code: number) => {
      capturedStatus = code;
      return res;
    }),
    json: vi.fn((payload: unknown) => {
      capturedJson = payload;
      return res;
    }),
    get capturedStatus() {
      return capturedStatus;
    },
    get capturedJson() {
      return capturedJson;
    },
  };
  return res;
}

// Minimal express-shaped router that captures handlers so tests can call them.
function makeRouter() {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const router = {
    get: vi.fn((path: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(`GET ${path}`, handler);
    }),
    post: vi.fn((path: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(`POST ${path}`, handler);
    }),
    getHandler(method: string, path: string) {
      return handlers.get(`${method} ${path}`);
    },
  };
  return router;
}

function setupTestKeyRoute() {
  const router = makeRouter();
  registerPanelRoutes(router as unknown as import('express').IRouter, makeInstance());
  const handler = router.getHandler('POST', '/api/test-key');
  if (!handler) throw new Error('POST /api/test-key handler not registered');
  return {
    handler,
    req: { body: { apiKey: 'A'.repeat(20) } },
  };
}

async function exhaustTestKeyWindow(
  handler: (...args: unknown[]) => unknown,
  req: { body: { apiKey: string } }
): Promise<void> {
  for (let i = 0; i < 3; i++) {
    const res = makeRes();
    await handler(req, res);
    expect(res.capturedStatus).not.toBe(429);
  }
}

describe('panelRoutes: /api/test-key rate limiter', () => {
  beforeEach(() => {
    // The route handler uses global fetch only when a valid key is submitted
    // and AccuWeatherService.verifyApiKey fires. We want all calls to get past
    // the length guard and hit the rate-limiter check, so the key must be at
    // least 20 chars. Stub fetch to avoid real network calls; it should never
    // be reached for over-limit requests, but if it is, we return a clean 401
    // so the test does not hang.
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        headers: new Headers({ 'content-length': '36' }),
        text: () => Promise.resolve('{"message":"invalid"}'),
      })
    );
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('charges even a failed key test and rejects further probes at the shared limit', async () => {
    const instance = makeInstance();
    instance.dailyApiQuota = 2;
    instance.getRequestWindow().tryAcquire(2);
    const router = makeRouter();
    registerPanelRoutes(router as never, instance);
    const handler = router.getHandler('POST', '/api/test-key');
    if (!handler) throw new Error('missing handler');
    const req = { body: { apiKey: 'A'.repeat(20) } };
    await handler(req, makeRes());
    expect(instance.getRequestWindow().countLast24h()).toBe(2);
    const res = makeRes();
    await handler(req, res);
    expect(res.capturedStatus).toBe(429);
    expect(fetch).toHaveBeenCalledTimes(1);
    const status = makeRes();
    router.getHandler('GET', '/api/status')?.({}, status);
    expect(status.capturedJson).toMatchObject({ quotaUsedLast24h: 2 });
  });

  it('returns 429 after TEST_KEY_RATE_LIMIT calls in the same minute window', async () => {
    // TEST_KEY_RATE_LIMIT is 3 (module-private constant in panelRoutes.ts).
    // registering once constructs fresh testKeyHits state because each
    // registerPanelRoutes call closes over a new local array.
    const { handler, req } = setupTestKeyRoute();
    // Fire TEST_KEY_RATE_LIMIT requests that should all succeed (or fail
    // with an AccuWeather error, never 429).
    await exhaustTestKeyWindow(handler, req);

    // The next request must be rate-limited.
    const res = makeRes();
    await handler(req, res);
    expect(res.capturedStatus).toBe(429);
    const payload = res.capturedJson as { ok: boolean; message: string };
    expect(payload.ok).toBe(false);
    expect(payload.message).toContain('Too many');
  });

  it('allows calls again after the window resets (1 minute elapses)', async () => {
    const { handler, req } = setupTestKeyRoute();
    await exhaustTestKeyWindow(handler, req);

    // At the exact 60-second boundary the oldest hit has expired.
    vi.advanceTimersByTime(60_000);

    // After the window clears, the next call must not be rate-limited.
    const res = makeRes();
    await handler(req, res);
    expect(res.capturedStatus).not.toBe(429);
  });
});

describe('panel REST OpenAPI document', () => {
  it('advertises the plugin route base and both panel operations', () => {
    expect(PANEL_OPENAPI.openapi).toBe('3.0.3');
    expect(PANEL_OPENAPI.servers).toEqual([{ url: '/plugins/signalk-virtual-weather-sensors' }]);
    expect(PANEL_OPENAPI.paths).toHaveProperty('/api/status.get');
    expect(PANEL_OPENAPI.paths).toHaveProperty('/api/test-key.post');
  });
});
