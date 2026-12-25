/**
 * Plugin entry point integration tests.
 * Asserts the meta-delta one-shot invariant and the handleMessage delta shape
 * across consecutive emission ticks.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLUGIN } from '../constants/index.js';
import createPlugin from '../index.js';
import type { WeatherServiceStatus } from '../services/WeatherService.js';

// Stub WeatherService + NMEA2000PathMapper so emission-tick tests can supply
// synthetic data without making a real AccuWeather call. State lives in a
// hoisted object so individual tests can flip the stub between "no data yet"
// (the existing tests' assumption) and "data is available".
const { stubState } = vi.hoisted(() => ({
  stubState: {
    getCurrentWeatherData: (() => null) as () => unknown,
    formatStatusBanner: (() => 'Running, awaiting first update') as () => string,
    getDataAgeMs: (() => 1000) as () => number | null,
    getTickBanner: (() => ({
      kind: 'status' as const,
      message: 'Running, awaiting first update',
      stale: false,
    })) as () => { kind: 'status' | 'error'; message: string; stale: boolean },
    isDataStale: (() => false) as () => boolean,
    isApiKeyRejected: (() => false) as () => boolean,
  },
}));

vi.mock('../services/WeatherService.js', () => {
  class StubWeatherService {
    public formatStatusBanner = vi.fn(() => stubState.formatStatusBanner());
    public getCurrentWeatherData = vi.fn(() => stubState.getCurrentWeatherData());
    public getDataAgeMs = vi.fn(() => stubState.getDataAgeMs());
    public getTickBanner = vi.fn(() => stubState.getTickBanner());
    public isDataStale = vi.fn(() => stubState.isDataStale());
    public getRequestCountLast24h = vi.fn(() => 0);
    public isApiKeyRejected = vi.fn(() => stubState.isApiKeyRejected());
    // Typed against the real WeatherServiceStatus so an interface change
    // (new required field, renamed key) breaks the stub at compile time.
    public getServiceStatus = vi.fn(
      (): WeatherServiceStatus => ({
        state: 'running',
        lastUpdate: new Date(),
        updateCount: 1,
        errorCount: 0,
        hasWeatherData: true,
      })
    );
    public start = vi.fn();
    public stop = vi.fn(async () => {});
  }
  return { WeatherService: StubWeatherService };
});

vi.mock('../notifications/WeatherNotifier.js', () => {
  class StubWeatherNotifier {
    public evaluate = vi.fn(() => ({ transitions: [], commit: vi.fn() }));
    public markStale = vi.fn(() => ({ transitions: [], commit: vi.fn() }));
    public needsStaleMark = vi.fn(() => true);
    public clearAll = vi.fn(() => ({ transitions: [], commit: vi.fn() }));
    public reset = vi.fn();
    public getActiveCount = vi.fn(() => 0);
  }
  return { WeatherNotifier: StubWeatherNotifier };
});

vi.mock('../mappers/NMEA2000PathMapper.js', () => {
  class StubPathMapper {
    public mapToSignalKPaths = vi.fn(() => ({
      context: 'vessels.self',
      updates: [
        {
          timestamp: '2026-07-13T12:00:00.000Z',
          $source: 'accuweather',
          values: [{ path: 'environment.outside.temperature', value: 283.15 }],
        },
      ],
    }));
    public buildMetaDelta = vi.fn(() => ({
      context: 'vessels.self',
      updates: [{ meta: [{ path: 'environment.outside.temperature', value: { units: 'K' } }] }],
    }));
  }
  return { NMEA2000PathMapper: StubPathMapper };
});

const validKey = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6';

const baseSettings = {
  accuWeatherApiKey: validKey,
  updateFrequency: 5,
  emissionInterval: 1,
};

function buildMockApp(overrides: Record<string, unknown> = {}) {
  return {
    debug: vi.fn(),
    error: vi.fn(),
    handleMessage: vi.fn(),
    setPluginStatus: vi.fn(),
    setPluginError: vi.fn(),
    getSelfPath: vi.fn().mockReturnValue(undefined),
    streambundle: { getSelfStream: vi.fn() },
    ...overrides,
  };
}

/** Capture the routes the plugin registers without spinning up Express. */
function captureRoutes() {
  const routes = new Map<string, (req: unknown, res: unknown) => void>();
  const router = {
    get: vi.fn((path: string, handler: (req: unknown, res: unknown) => void) => {
      routes.set(`GET ${path}`, handler);
    }),
    post: vi.fn((path: string, handler: (req: unknown, res: unknown) => void) => {
      routes.set(`POST ${path}`, handler);
    }),
  };
  return { router, routes };
}

function makeRes() {
  const body: { json?: unknown; status?: number } = {};
  const res = {
    json: vi.fn((payload: unknown) => {
      body.json = payload;
      return res;
    }),
    status: vi.fn((code: number) => {
      body.status = code;
      return res;
    }),
  };
  return { res, body };
}

/**
 * Restore stubState to the no-data baseline. Runs in `beforeEach` of every
 * describe block that mutates stubState so a thrown test cannot leak its
 * customised stubs into the next test (and the next describe). Five mutable
 * fields means one missed reset is otherwise easy to introduce.
 */
function resetStubState(): void {
  stubState.getCurrentWeatherData = () => null;
  stubState.formatStatusBanner = () => 'Running, awaiting first update';
  stubState.getDataAgeMs = () => 1000;
  stubState.getTickBanner = () => ({
    kind: 'status',
    message: 'Running, awaiting first update',
    stale: false,
  });
  stubState.isDataStale = () => false;
}

describe('plugin entry: meta delta is shipped exactly once per lifetime', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetStubState();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not emit a meta delta when there is no weather data yet', async () => {
    const app = buildMockApp();
    const plugin = createPlugin(app as never);

    await plugin.start(baseSettings, () => {});
    // Advance several emission ticks: still no upstream weather data, so no
    // delta and no meta should have been shipped.
    await vi.advanceTimersByTimeAsync(5000);
    expect(app.handleMessage).not.toHaveBeenCalled();

    await plugin.stop();
  });

  it('ships meta delta once after weather data arrives, then only value deltas', async () => {
    const app = buildMockApp();
    const plugin = createPlugin(app as never);

    await plugin.start(baseSettings, () => {});

    const snapshot = { temperature: 283.15 };
    stubState.getCurrentWeatherData = () => snapshot;
    await vi.advanceTimersByTimeAsync(2000);

    const calls = app.handleMessage.mock.calls;
    const metaCalls = calls.filter(
      (call) =>
        Array.isArray(call[1]?.updates) &&
        call[1].updates.some((u: { meta?: unknown }) => u.meta !== undefined)
    );
    expect(metaCalls).toHaveLength(1);

    await plugin.stop();
  });

  it('exposes plugin id and display name via PLUGIN constants', () => {
    const app = buildMockApp();
    const plugin = createPlugin(app as never);

    expect(plugin.id).toBe(PLUGIN.NAME);
    expect(plugin.name).toBe(PLUGIN.DISPLAY_NAME);
    expect(typeof plugin.start).toBe('function');
    expect(typeof plugin.stop).toBe('function');
  });

  it('declares a provider picker and a key field without a blocking minLength', () => {
    // The key is now optional: a keyless Open-Meteo install must be able to
    // submit a blank key, so the schema carries NO minLength (which would
    // reject a blank submission at the form layer). The key is instead enforced
    // at runtime by validateConfiguration, but only when the provider is
    // AccuWeather. The schema must expose the provider picker defaulting to the
    // keyless source, plus the Open-Meteo base-URL field.
    const app = buildMockApp();
    const plugin = createPlugin(app as never);

    const schema = plugin.schema?.() as {
      properties?: {
        weatherProvider?: { type?: string; enum?: string[]; default?: string };
        accuWeatherApiKey?: { type?: string; minLength?: number };
        openMeteoBaseUrl?: { type?: string };
      };
    };
    expect(schema).toBeDefined();
    expect(schema.properties?.weatherProvider?.type).toBe('string');
    expect(schema.properties?.weatherProvider?.enum).toContain('open-meteo');
    expect(schema.properties?.weatherProvider?.default).toBe('open-meteo');
    expect(schema.properties?.accuWeatherApiKey?.type).toBe('string');
    expect(schema.properties?.accuWeatherApiKey?.minLength).toBeUndefined();
    expect(schema.properties?.openMeteoBaseUrl?.type).toBe('string');
  });

  // Regression: prior code only called setPluginStatus once at start (when
  // lastUpdate was still null, so the banner said "awaiting first update")
  // and never refreshed it on successful emission ticks. Banner stayed stuck.
  //
  // With the v1.4.3 dedupe in setBanner, the live banner string is pushed
  // exactly once when it changes from the "awaiting" string to the "last
  // update" string; identical subsequent ticks within the same minute are
  // dropped. This test asserts the transition still lands, without asserting
  // a per-tick re-push that the dedupe now correctly suppresses.
  it('refreshes the status banner when weather data first arrives', async () => {
    // Step 1: plugin starts with no weather data yet (the resetStubState
    // baseline). The first banner push therefore says "awaiting first update".
    const app = buildMockApp();
    const plugin = createPlugin(app as never);

    await plugin.start(baseSettings, () => {});
    const awaitingCalls = app.setPluginStatus.mock.calls.length;
    expect(awaitingCalls).toBeGreaterThanOrEqual(1);
    expect(app.setPluginStatus.mock.calls[awaitingCalls - 1]?.[0]).toBe(
      'Running, awaiting first update'
    );

    // Step 2: weather data lands and the banner format flips. The next
    // emission tick must re-push with the new "last update" string because
    // the message changed (dedupe key changed too).
    stubState.getCurrentWeatherData = () => ({ temperature: 283.15 });
    stubState.getTickBanner = () => ({
      kind: 'status',
      message: 'Running, last update just now (1 update)',
      stale: false,
    });

    await vi.advanceTimersByTimeAsync(3500);

    const lastCall = app.setPluginStatus.mock.calls[app.setPluginStatus.mock.calls.length - 1];
    expect(lastCall?.[0]).toBe('Running, last update just now (1 update)');
    // Exactly one extra setPluginStatus call (the transition); subsequent
    // identical ticks must not flap the banner.
    expect(app.setPluginStatus.mock.calls.length).toBe(awaitingCalls + 1);

    await plugin.stop();
  });

  it('preserves the provider observation timestamp across cached rebroadcasts', async () => {
    stubState.getCurrentWeatherData = () => ({ temperature: 283.15 });
    const app = buildMockApp();
    const plugin = createPlugin(app as never);

    await plugin.start(baseSettings, () => {});
    await vi.advanceTimersByTimeAsync(3500);

    const valueUpdates = app.handleMessage.mock.calls
      .map((call) => call[1]?.updates?.[0])
      .filter((update) => Array.isArray(update?.values));
    expect(valueUpdates.length).toBeGreaterThanOrEqual(3);
    expect(new Set(valueUpdates.map((update) => update.timestamp))).toEqual(
      new Set(['2026-07-13T12:00:00.000Z'])
    );

    await plugin.stop();
  });
});

describe('plugin entry: emission-tick error branches (O6)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetStubState();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // Stale-data tick: the service reports an error banner and isDataStale, so
  // emitWeatherTick routes the error through setBanner and skips emission.
  // Banner precedence itself (quota over stale over status) is covered in
  // WeatherService.test.ts where getTickBanner lives.
  it('pushes the stale-data error banner once and skips emission while stale', async () => {
    stubState.getCurrentWeatherData = () => ({ temperature: 283.15 });
    // The tick reads the staleness the banner already carries, so the stub
    // reports it the same way the service does.
    stubState.getTickBanner = () => ({
      kind: 'error',
      message: 'Weather data stale: last update 15 minutes ago',
      stale: true,
    });
    stubState.isDataStale = () => true;

    const app = buildMockApp();
    const plugin = createPlugin(app as never);

    await plugin.start(baseSettings, () => {});
    // Multiple ticks at emissionInterval = 1 s: dedupe should reduce them
    // to a single setPluginError call with the staleness message.
    await vi.advanceTimersByTimeAsync(3500);

    const staleCalls = app.setPluginError.mock.calls.filter((call) =>
      String(call[0]).startsWith('Weather data stale:')
    );
    expect(staleCalls.length).toBe(1);
    expect(String(staleCalls[0]?.[0])).toContain('15 minutes ago');
    // Stale data must not keep broadcasting.
    expect(app.handleMessage).not.toHaveBeenCalled();

    await plugin.stop();
  });

  // Quota exhaustion gates fetches, not emission: the tick pushes the quota
  // error banner but keeps broadcasting the cached in-window data so NMEA2000
  // consumers do not drop the virtual sensor.
  it('pushes the quota-exhausted error banner and keeps emitting in-window data', async () => {
    stubState.getCurrentWeatherData = () => ({ temperature: 283.15 });
    stubState.getTickBanner = () => ({
      kind: 'error',
      message: 'AccuWeather daily quota reached (50/50 in last 24h). Fetches paused.',
    });
    stubState.isDataStale = () => false;

    const app = buildMockApp();
    const plugin = createPlugin(app as never);

    await plugin.start(baseSettings, () => {});
    await vi.advanceTimersByTimeAsync(3500);

    const quotaCalls = app.setPluginError.mock.calls.filter((call) =>
      String(call[0]).includes('AccuWeather daily quota reached')
    );
    expect(quotaCalls.length).toBeGreaterThanOrEqual(1);
    // Emission continues: the data is still inside the staleness window.
    expect(app.handleMessage).toHaveBeenCalled();

    await plugin.stop();
  });
});

describe('plugin entry: registerWithRouter exposes panel REST endpoints', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetStubState();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('registers GET /api/status and POST /api/test-key', async () => {
    const app = buildMockApp();
    const plugin = createPlugin(app as never);
    await plugin.start(baseSettings, () => {});
    const { router, routes } = captureRoutes();
    plugin.registerWithRouter?.(router as never);

    expect(routes.has('GET /api/status')).toBe(true);
    expect(routes.has('POST /api/test-key')).toBe(true);

    await plugin.stop();
  });

  it('GET /api/status returns the live banner + counters once data has arrived', async () => {
    stubState.getCurrentWeatherData = () => ({ temperature: 283.15 });
    // The route reads the same banner the emission tick pushes, so the panel
    // and the admin banner cannot disagree about a quota pause or stale data.
    stubState.getTickBanner = () => ({
      kind: 'status' as const,
      message: 'Running, last update 0m ago (1 update)',
      stale: false,
    });
    stubState.getDataAgeMs = () => 30_000;

    const app = buildMockApp({
      registerWeatherProvider: vi.fn(),
      weatherApi: { unRegister: vi.fn() },
    });
    const plugin = createPlugin(app as never);
    await plugin.start(baseSettings, () => {});
    const { router, routes } = captureRoutes();
    plugin.registerWithRouter?.(router as never);

    const { res, body } = makeRes();
    const handler = routes.get('GET /api/status');
    if (!handler) throw new Error('status route not registered');
    handler({}, res);

    const payload = body.json as Record<string, unknown>;
    expect(payload.running).toBe(true);
    expect(payload.banner).toBe('Running, last update 0m ago (1 update)');
    expect(payload.lastUpdateMinutesAgo).toBe(0);
    expect(typeof payload.activeNotifications).toBe('number');
    expect(payload.weatherProviderRegistered).toBe(true);

    await plugin.stop();
  });

  it('redacts and limits provider errors in the live status response', async () => {
    const plugin = createPlugin(buildMockApp() as never);
    plugin.start(baseSettings, () => {});
    stubState.getTickBanner = () => ({
      kind: 'error',
      message: `Failed ${validKey} ${'x'.repeat(700)}`,
      stale: false,
    });
    const { router, routes } = captureRoutes();
    plugin.registerWithRouter?.(router as never);
    const { res, body } = makeRes();
    routes.get('GET /api/status')?.({}, res);
    const { banner } = body.json as { banner: string };
    expect(banner).not.toContain(validKey);
    expect(banner).toContain('[REDACTED]');
    expect(banner.length).toBeLessThanOrEqual(512);
    await plugin.stop();
  });

  it('GET /api/status reports running: false when the API key has been rejected', async () => {
    // Even though the lifecycle state is still `running`, a 401 response has
    // put the service in `key-rejected` and the update timer is cleared.
    // getTickBanner ranks that as an error, and the panel must reflect it as
    // not-running so the green indicator does not lie.
    stubState.getCurrentWeatherData = () => ({ temperature: 283.15 });
    stubState.getTickBanner = () => ({
      kind: 'error' as const,
      message: 'API key rejected: update key in plugin settings',
      stale: false,
    });
    stubState.isApiKeyRejected = () => true;

    const app = buildMockApp();
    const plugin = createPlugin(app as never);
    await plugin.start(baseSettings, () => {});
    const { router, routes } = captureRoutes();
    plugin.registerWithRouter?.(router as never);

    const { res, body } = makeRes();
    const handler = routes.get('GET /api/status');
    if (!handler) throw new Error('status route not registered');
    handler({}, res);

    const payload = body.json as Record<string, unknown>;
    expect(payload.running).toBe(false);
    expect(payload.banner).toBe('API key rejected: update key in plugin settings');

    // Restore the stub for following tests.
    stubState.isApiKeyRejected = () => false;
    await plugin.stop();
  });

  it('GET /api/status reports running: false and the paused banner while the quota is exhausted', async () => {
    // The lifecycle state is still `running`, but fetches are paused, so the
    // panel must not show a green indicator alongside the admin error banner.
    stubState.getCurrentWeatherData = () => ({ temperature: 283.15 });
    stubState.getTickBanner = () => ({
      kind: 'error' as const,
      message: 'AccuWeather daily quota reached (50/50 in last 24h), fetches paused',
      stale: false,
    });

    const app = buildMockApp();
    const plugin = createPlugin(app as never);
    await plugin.start(baseSettings, () => {});
    const { router, routes } = captureRoutes();
    plugin.registerWithRouter?.(router as never);

    const { res, body } = makeRes();
    const handler = routes.get('GET /api/status');
    if (!handler) throw new Error('status route not registered');
    handler({}, res);

    const payload = body.json as Record<string, unknown>;
    expect(payload.running).toBe(false);
    expect(payload.banner).toContain('daily quota reached');

    await plugin.stop();
  });

  it('POST /api/test-key rejects keys shorter than 20 characters with status 400', async () => {
    const app = buildMockApp();
    const plugin = createPlugin(app as never);
    await plugin.start(baseSettings, () => {});
    const { router, routes } = captureRoutes();
    plugin.registerWithRouter?.(router as never);

    const { res, body } = makeRes();
    const handler = routes.get('POST /api/test-key');
    if (!handler) throw new Error('test-key route not registered');
    handler({ body: { apiKey: 'short' } }, res);

    expect(body.status).toBe(400);
    const payload = body.json as { ok: boolean; message: string };
    expect(payload.ok).toBe(false);
    expect(payload.message).toContain('20 characters');

    await plugin.stop();
  });

  it('POST /api/test-key returns {ok:false} when AccuWeather rejects a long key with 401', async () => {
    // The route handler spins up a fresh AccuWeatherService inside testApiKey()
    // and calls verifyApiKey, which invokes the global fetch. Stubbing fetch
    // with a 401 response covers the full long-key-but-AccuWeather-rejects
    // path (the short-key test above only exercises the length guard).
    vi.useRealTimers(); // testApiKey uses a setTimeout-based delay in retry classification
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

    try {
      const app = buildMockApp();
      const plugin = createPlugin(app as never);
      await plugin.start(baseSettings, () => {});
      const { router, routes } = captureRoutes();
      plugin.registerWithRouter?.(router as never);

      const { res, body } = makeRes();
      const handler = routes.get('POST /api/test-key');
      if (!handler) throw new Error('test-key route not registered');
      // 20+ chars so the length guard passes and the real verifyApiKey runs.
      await handler({ body: { apiKey: 'A1B2C3D4E5F6G7H8I9J0' } }, res);

      const payload = body.json as { ok: boolean; message: string };
      expect(payload.ok).toBe(false);
      expect(payload.message).toMatch(/API_UNAUTHORIZED|Invalid API key/);
      // The length-guard path uses status 400; the verifyApiKey-failure path
      // returns 200 with {ok:false} so the panel renders the message inline.
      expect(body.status).toBeUndefined();

      await plugin.stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps a startup failure visible through the panel status route', async () => {
    const app = buildMockApp();
    const plugin = createPlugin(app as never);
    expect(() => plugin.start({ weatherProvider: 'accuweather' }, () => {})).toThrow(
      /API key is required/
    );

    const { router, routes } = captureRoutes();
    plugin.registerWithRouter?.(router as never);
    const handler = routes.get('GET /api/status');
    if (!handler) throw new Error('status route not registered');
    const { res, body } = makeRes();
    handler({}, res);

    const payload = body.json as Record<string, unknown>;
    expect(payload.running).toBe(false);
    expect(payload.banner).toContain('Startup failed');
    expect(payload.banner).toContain('API key is required');

    await plugin.stop();
  });
});

describe('plugin entry: values are cleared on stop', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetStubState();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const clearingDeltas = (app: ReturnType<typeof buildMockApp>) =>
    app.handleMessage.mock.calls
      .map((call) => call[1].updates[0])
      .filter((update) => update.values?.some((v: { value: unknown }) => v.value === null));

  it('sends null for every published path under the source that published it', async () => {
    stubState.getCurrentWeatherData = () => ({ temperature: 283.15 });
    const app = buildMockApp();
    const plugin = createPlugin(app as never);
    await plugin.start(baseSettings, () => {});
    await vi.advanceTimersByTimeAsync(3000);
    expect(clearingDeltas(app)).toEqual([]);

    await plugin.stop();
    expect(clearingDeltas(app)).toEqual([
      expect.objectContaining({
        $source: 'accuweather',
        values: [{ path: 'environment.outside.temperature', value: null }],
      }),
    ]);

    await plugin.stop();
    expect(clearingDeltas(app)).toHaveLength(1);
  });

  it('sends nothing when no value was ever published', async () => {
    const app = buildMockApp();
    const plugin = createPlugin(app as never);
    await plugin.start(baseSettings, () => {});
    await vi.advanceTimersByTimeAsync(3000);
    await plugin.stop();
    expect(clearingDeltas(app)).toEqual([]);
  });
});

describe('Weather provider registration', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetStubState();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('registers synchronously and leaves deregistration to the host', async () => {
    const registerWeatherProvider = vi.fn();
    const unRegister = vi.fn();
    const app = buildMockApp({ registerWeatherProvider, weatherApi: { unRegister } });

    const plugin = createPlugin(app as never);
    await plugin.start({ accuWeatherApiKey: validKey }, () => {});

    expect(registerWeatherProvider).toHaveBeenCalledTimes(1);
    const provider = registerWeatherProvider.mock.calls[0]?.[0];
    expect(provider.name).toBe('AccuWeather');
    expect(provider.methods.pluginId).toBe('signalk-virtual-weather-sensors');

    await plugin.stop();
    expect(unRegister).not.toHaveBeenCalled();
  });

  it('cannot install a late timer after an immediate stop or a failed start', async () => {
    const registerWeatherProvider = vi.fn().mockImplementationOnce(() => {
      throw new Error(`registration failed for ${validKey}`);
    });
    const app = buildMockApp({ registerWeatherProvider });
    const plugin = createPlugin(app as never);
    expect(() => plugin.start(baseSettings, () => {})).toThrow(/registration failed/);
    expect(JSON.stringify(app.setPluginError.mock.calls)).not.toContain(validKey);
    expect(vi.getTimerCount()).toBe(0);

    expect(plugin.start(baseSettings, () => {})).toBeUndefined();
    expect(registerWeatherProvider).toHaveBeenCalledTimes(2);
    await plugin.stop();
    expect(vi.getTimerCount()).toBe(0);
    plugin.start(baseSettings, () => {});
    expect(registerWeatherProvider).toHaveBeenCalledTimes(3);
    await plugin.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts without throwing when registerWeatherProvider is absent (old server)', async () => {
    const app = buildMockApp({ registerWeatherProvider: undefined, weatherApi: undefined });
    const plugin = createPlugin(app as never);
    expect(() => plugin.start({ accuWeatherApiKey: validKey }, () => {})).not.toThrow();
    await plugin.stop();
  });

  it('registers the v2 weather provider on a default Open-Meteo install', async () => {
    // Open-Meteo is forecast-capable (implements ForecastCapableProvider), so
    // startServices must call registerWeatherProvider even without an AccuWeather
    // key. WeatherService is mocked at the module level, so no network call fires.
    const registerWeatherProvider = vi.fn();
    const unRegister = vi.fn();
    const app = buildMockApp({ registerWeatherProvider, weatherApi: { unRegister } });

    const plugin = createPlugin(app as never);
    await plugin.start({ weatherProvider: 'open-meteo' }, () => {});

    expect(registerWeatherProvider).toHaveBeenCalledTimes(1);
    const provider = registerWeatherProvider.mock.calls[0]?.[0];
    expect(provider.name).toBe('Open-Meteo');
    expect(provider.methods.pluginId).toBe('signalk-virtual-weather-sensors');

    // The /api/status endpoint must report weatherProviderRegistered: true.
    const { router, routes } = captureRoutes();
    plugin.registerWithRouter?.(router as never);

    const { res, body } = makeRes();
    const handler = routes.get('GET /api/status');
    if (!handler) throw new Error('status route not registered');
    handler({}, res);

    const payload = body.json as Record<string, unknown>;
    expect(payload.weatherProviderRegistered).toBe(true);

    await plugin.stop();
    expect(unRegister).not.toHaveBeenCalled();
  });

  it('registers the v2 weather provider on a Met.no install', async () => {
    // Met.no is forecast-capable after phase 2, so startServices must call
    // registerWeatherProvider. WeatherService is mocked at the module level, so no
    // network call fires; the registration gate runs against the real MetNoService.
    const registerWeatherProvider = vi.fn();
    const unRegister = vi.fn();
    const app = buildMockApp({ registerWeatherProvider, weatherApi: { unRegister } });

    const plugin = createPlugin(app as never);
    await plugin.start({ weatherProvider: 'met-no' }, () => {});

    expect(registerWeatherProvider).toHaveBeenCalledTimes(1);
    const provider = registerWeatherProvider.mock.calls[0]?.[0];
    expect(provider.name).toBe('Met.no');
    expect(provider.methods.pluginId).toBe('signalk-virtual-weather-sensors');

    // The /api/status endpoint must report weatherProviderRegistered: true.
    const { router, routes } = captureRoutes();
    plugin.registerWithRouter?.(router as never);

    const { res, body } = makeRes();
    const handler = routes.get('GET /api/status');
    if (!handler) throw new Error('status route not registered');
    handler({}, res);

    const payload = body.json as Record<string, unknown>;
    expect(payload.weatherProviderRegistered).toBe(true);

    await plugin.stop();
    expect(unRegister).not.toHaveBeenCalled();
  });

  it('registers the v2 weather provider with the merged name in merged mode', async () => {
    // In merged mode the injected provider is the MergingWeatherProvider, which is
    // forecast-capable by delegation, so startServices registers it. WeatherService
    // is mocked at the module level, so no network call fires.
    const registerWeatherProvider = vi.fn();
    const unRegister = vi.fn();
    const app = buildMockApp({ registerWeatherProvider, weatherApi: { unRegister } });

    const plugin = createPlugin(app as never);
    await plugin.start({ weatherProvider: 'open-meteo', weatherMode: 'merged' }, () => {});

    expect(registerWeatherProvider).toHaveBeenCalledTimes(1);
    const provider = registerWeatherProvider.mock.calls[0]?.[0];
    expect(provider.name).toContain('merged');
    expect(provider.methods.pluginId).toBe('signalk-virtual-weather-sensors');

    const { router, routes } = captureRoutes();
    plugin.registerWithRouter?.(router as never);

    const { res, body } = makeRes();
    const handler = routes.get('GET /api/status');
    if (!handler) throw new Error('status route not registered');
    handler({}, res);

    const payload = body.json as Record<string, unknown>;
    expect(payload.weatherProviderRegistered).toBe(true);

    await plugin.stop();
    expect(unRegister).not.toHaveBeenCalled();
  });

  it('honors a saved mergeProviders list on start instead of resetting to catalog order', async () => {
    // Regression: validateAndNormalizeSettings used to drop mergeProviders, so
    // every restart silently reset the operator's pick-and-order list to the
    // default (all providers). With a single selected provider the merge path
    // must degrade to single-source; under the dropped-field bug it would
    // build the full MergingWeatherProvider instead.
    const registerWeatherProvider = vi.fn();
    const unRegister = vi.fn();
    const app = buildMockApp({ registerWeatherProvider, weatherApi: { unRegister } });

    const plugin = createPlugin(app as never);
    await plugin.start(
      { weatherProvider: 'open-meteo', weatherMode: 'merged', mergeProviders: ['open-meteo'] },
      () => {}
    );

    expect(registerWeatherProvider).toHaveBeenCalledTimes(1);
    const provider = registerWeatherProvider.mock.calls[0]?.[0];
    expect(provider.name).toBe('Open-Meteo');
    expect(provider.name).not.toContain('merged');

    await plugin.stop();
  });
});

describe('plugin entry: banner reaches both surfaces before any data arrives', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetStubState();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('pushes the tick banner even when no weather data has ever arrived', async () => {
    // No usable GPS position, so the service never fetches and
    // getCurrentWeatherData() stays null. The tick used to short-circuit
    // before reading the banner, so the admin banner kept whatever start()
    // left while /api/status, which calls getTickBanner directly, reported
    // something else entirely.
    stubState.getCurrentWeatherData = () => null;
    stubState.getTickBanner = () => ({
      kind: 'error',
      message: 'Waiting for GPS position',
      stale: false,
    });

    const app = buildMockApp();
    const plugin = createPlugin(app as never);

    await plugin.start(baseSettings, () => {});
    await vi.advanceTimersByTimeAsync(3500);

    const positionCalls = app.setPluginError.mock.calls.filter(
      (call) => String(call[0]) === 'Waiting for GPS position'
    );
    expect(positionCalls.length).toBe(1);
    expect(app.handleMessage).not.toHaveBeenCalled();

    await plugin.stop();
  });
});
