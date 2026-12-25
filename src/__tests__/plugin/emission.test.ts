import { describe, expect, it, vi } from 'vitest';
import { MarinePathMapper } from '../../mappers/MarinePathMapper.js';
import { NMEA2000PathMapper } from '../../mappers/NMEA2000PathMapper.js';
import { WeatherNotifier } from '../../notifications/WeatherNotifier.js';
import { clearPublishedValues, emitWeatherTick } from '../../plugin/emission.js';
import type { PluginInstance } from '../../plugin/instance.js';
import { toSourceRef } from '../../utils/skDelta.js';
import { createMockWeatherData } from '../setup.js';

describe('emitWeatherTick', () => {
  it('retries failed alerts and stale markers, then restores a fresh warning once', () => {
    const notifier = new WeatherNotifier({
      enabled: true,
      wind: true,
      cold: false,
      heat: false,
      visibility: false,
      weather: false,
    });
    const weather = createMockWeatherData({
      beaufortScale: 9,
      timestamp: new Date(Date.now() - 75 * 60000).toISOString(),
    });
    let stale = false;
    const instance = {
      notifier,
      sourceRef: 'open-meteo',
      lastBanner: null,
      logger: vi.fn(),
      publishedPaths: new Map(),
      weatherService: {
        getCurrentWeatherData: () => weather,
        getDataAgeMs: () => 1000,
        getTickBanner: () => ({ kind: 'status', message: 'Running', stale }),
      },
      pathMapper: new NMEA2000PathMapper(toSourceRef('open-meteo')),
      metaEmitted: true,
    } as unknown as PluginInstance;
    const app = {
      setPluginStatus: vi.fn(),
      handleMessage: vi
        .fn()
        .mockImplementationOnce(() => {})
        .mockImplementationOnce(() => {
          throw new Error('offline');
        }),
    };
    const tick = () => emitWeatherTick(instance, app as never);
    expect(tick).toThrow('offline');
    expect(notifier.getActiveCount()).toBe(0);
    tick();
    expect(notifier.getActiveCount()).toBe(1);
    stale = true;
    app.handleMessage.mockClear().mockImplementationOnce(() => {
      throw new Error('offline');
    });
    expect(tick).toThrow('offline');
    tick();
    tick();
    expect(app.handleMessage).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(app.handleMessage.mock.calls[1])).toContain('data 75 min old');
    stale = false;
    app.handleMessage.mockClear();
    tick();
    tick();
    expect(app.handleMessage).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(app.handleMessage.mock.calls[1])).toContain('Bf9');
    expect(JSON.stringify(app.handleMessage.mock.calls[1])).not.toContain('min old');
  });

  it('withdraws missing optional readings once, including a move inland', () => {
    let weather = createMockWeatherData({ visibility: 600 });
    let marine: { timestamp: string; significantWaveHeight?: number } = {
      timestamp: weather.timestamp,
      significantWaveHeight: 1,
    };
    const instance = {
      lastBanner: null,
      logger: vi.fn(),
      publishedPaths: new Map(),
      weatherService: {
        getCurrentWeatherData: () => weather,
        getCurrentMarineData: () => marine,
        isMarineDataStale: () => false,
        getTickBanner: () => ({ kind: 'status', message: 'Running', stale: false }),
      },
      pathMapper: new NMEA2000PathMapper(toSourceRef('open-meteo')),
      marinePathMapper: new MarinePathMapper(),
      metaEmitted: true,
      marineMetaEmitted: true,
    } as unknown as PluginInstance;
    const app = { setPluginStatus: vi.fn(), handleMessage: vi.fn() };
    const tick = () => emitWeatherTick(instance, app as never);
    tick();
    weather = createMockWeatherData();
    marine = { timestamp: weather.timestamp };
    app.handleMessage.mockClear();
    tick();
    tick();
    expect(app.handleMessage).toHaveBeenCalledTimes(3);
    const updates = app.handleMessage.mock.calls.map((call) => call[1].updates[0]);
    expect(updates[0]).toMatchObject({
      $source: 'open-meteo',
      values: expect.arrayContaining([{ path: 'environment.weather.visibility', value: null }]),
    });
    expect(updates[1]).toMatchObject({
      $source: 'open-meteo-marine',
      values: [{ path: 'environment.water.waves.significantHeight', value: null }],
    });
    expect(updates[2].values).not.toContainEqual(expect.objectContaining({ value: null }));
  });

  it('keeps emitting marine data while atmospheric mapping fails', () => {
    const weather = { temperature: 293.15 };
    const marine = { timestamp: '2026-08-04T12:00:00.000Z', significantWaveHeight: 1.2 };
    const marineDelta = {
      context: 'vessels.self',
      updates: [
        {
          $source: 'open-meteo-marine',
          values: [{ path: 'environment.water.waves.significantHeight', value: 1.2 }],
        },
      ],
    };
    const marineMeta = {
      context: 'vessels.self',
      updates: [{ meta: [{ path: 'environment.water.waves.significantHeight', value: {} }] }],
    };
    const instance = {
      weatherService: {
        getCurrentWeatherData: () => weather,
        getCurrentMarineData: () => marine,
        getTickBanner: () => ({ kind: 'status', message: 'Running', stale: false }),
        isDataStale: () => false,
        isMarineDataStale: () => false,
      },
      pathMapper: {
        mapToSignalKPaths: vi.fn(() => {
          throw new Error('mapper failed');
        }),
      },
      marinePathMapper: {
        mapToSignalKPaths: vi.fn(() => marineDelta),
        buildMetaDelta: vi.fn(() => marineMeta),
      },
      notifier: null,
      logger: Object.assign(vi.fn(), { redact: (value: string) => value }),
      cachedDelta: null,
      cachedWeatherDataRef: null,
      cachedMarineDelta: null,
      cachedMarineDataRef: null,
      marineMetaEmitted: false,
      metaEmitted: false,
      lastBanner: null,
      publishedPaths: new Map(),
    } as unknown as PluginInstance;
    const app = {
      handleMessage: vi.fn(),
      setPluginStatus: vi.fn(),
      setPluginError: vi.fn(),
    };

    emitWeatherTick(instance, app as never);
    emitWeatherTick(instance, app as never);

    expect(app.setPluginError).toHaveBeenCalledTimes(1);
    expect(app.setPluginStatus).not.toHaveBeenCalled();
    expect(instance.pathMapper?.mapToSignalKPaths).toHaveBeenCalledTimes(1);
    expect(instance.marinePathMapper?.mapToSignalKPaths).toHaveBeenCalledTimes(1);
    expect(app.handleMessage).toHaveBeenCalledTimes(3);
    expect(app.handleMessage.mock.calls.filter((call) => call[1] === marineDelta)).toHaveLength(2);

    clearPublishedValues(instance, app as never);
    expect(app.handleMessage).toHaveBeenCalledTimes(4);
    expect(app.handleMessage.mock.calls[3]?.[1]).toMatchObject({
      updates: [
        {
          $source: 'open-meteo-marine',
          values: [{ path: 'environment.water.waves.significantHeight', value: null }],
        },
      ],
    });
  });
});
