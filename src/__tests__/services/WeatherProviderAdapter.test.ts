import type { Position } from '@signalk/server-api';
import { describe, expect, it, vi } from 'vitest';
import { PLUGIN } from '../../constants/index.js';
import type { ForecastCapableProvider } from '../../providers/WeatherProvider.js';
import type { WarningsService } from '../../services/WarningsService.js';
import { WeatherProviderAdapter } from '../../services/WeatherProviderAdapter.js';

const position: Position = { latitude: 51.5, longitude: -0.12 };

const provider: ForecastCapableProvider = {
  name: 'Stub',
  sourceRef: 'stub',
  forecastCapabilities: { hourlyHours: 12, dailyDays: 5 },
  fetchCurrentWeather: async () => ({}) as never,
  getRequestCount: () => 0,
  getRequestCountLast24h: () => 0,
  getObservation: vi.fn(
    async () => ({ date: '2026-06-17T12:00:00+00:00', type: 'observation' }) as never
  ),
  getHourlyForecast: vi.fn(
    async () =>
      [
        { date: '2026-06-17T12:00:00Z', type: 'point' },
        { date: '2026-06-17T13:00:00Z', type: 'point' },
        { date: '2026-06-17T14:00:00Z', type: 'point' },
      ] as never
  ),
  getDailyForecast: vi.fn(async () => [{ date: '2026-06-18T00:00:00Z', type: 'daily' }] as never),
};

describe('WeatherProviderAdapter', () => {
  it('exposes a provider with name from the injected provider and pluginId', () => {
    const result = new WeatherProviderAdapter(provider).toProvider();
    expect(result.name).toBe('Stub');
    expect(result.methods.pluginId).toBe(PLUGIN.NAME);
  });

  it('maps point forecasts via the provider getHourlyForecast', async () => {
    const p = new WeatherProviderAdapter(provider).toProvider();
    const result = await p.methods.getForecasts(position, 'point');
    expect(provider.getHourlyForecast).toHaveBeenCalledWith({
      latitude: position.latitude,
      longitude: position.longitude,
    });
    expect(result).toHaveLength(3);
    expect(result[0]?.type).toBe('point');
  });

  it('respects maxCount for point forecasts', async () => {
    const p = new WeatherProviderAdapter(provider).toProvider();
    const result = await p.methods.getForecasts(position, 'point', { maxCount: 2 });
    expect(result).toHaveLength(2);
  });

  it('orders forecasts ascending before applying maxCount', async () => {
    const reversedProvider = {
      ...provider,
      getHourlyForecast: vi.fn(
        async () =>
          [
            { date: '2026-06-17T14:00:00Z', type: 'point' },
            { date: '2026-06-17T12:00:00Z', type: 'point' },
            { date: '2026-06-17T13:00:00Z', type: 'point' },
          ] as never
      ),
    };
    const p = new WeatherProviderAdapter(reversedProvider).toProvider();
    const result = await p.methods.getForecasts(position, 'point', { maxCount: 2 });
    expect(result.map((entry) => entry.date)).toEqual([
      '2026-06-17T12:00:00Z',
      '2026-06-17T13:00:00Z',
    ]);
  });

  it('honors startDate and a zero maxCount', async () => {
    const p = new WeatherProviderAdapter(provider).toProvider();
    const filtered = await p.methods.getForecasts(position, 'point', {
      startDate: '2026-06-17T13:00:00Z',
    });
    expect(filtered.map((entry) => entry.date)).toEqual([
      '2026-06-17T13:00:00Z',
      '2026-06-17T14:00:00Z',
    ]);
    await expect(p.methods.getForecasts(position, 'point', { maxCount: 0 })).resolves.toEqual([]);
  });

  it('spends no upstream calls on empty result sets', async () => {
    const getObservation = vi.fn(provider.getObservation);
    const getDailyForecast = vi.fn(provider.getDailyForecast);
    const getHourlyForecast = vi.fn(provider.getHourlyForecast);
    const { methods } = new WeatherProviderAdapter({
      ...provider,
      getObservation,
      getDailyForecast,
      getHourlyForecast,
    }).toProvider();
    const options = { maxCount: 0 };
    expect(await methods.getObservations(position, options)).toEqual([]);
    expect(await methods.getForecasts(position, 'daily', options)).toEqual([]);
    expect(await methods.getForecasts(position, 'point', options)).toEqual([]);
    for (const request of [getObservation, getDailyForecast, getHourlyForecast]) {
      expect(request).not.toHaveBeenCalled();
    }
  });

  it('rejects unsupported custom options and invalid positions', async () => {
    const p = new WeatherProviderAdapter(provider).toProvider();
    await expect(
      p.methods.getForecasts(position, 'point', { custom: { units: 'imperial' } })
    ).rejects.toThrow('Not supported!');
    await expect(p.methods.getObservations({ latitude: 91, longitude: 0 })).rejects.toThrow(
      'Invalid weather request position'
    );
  });
  it('validates request options before spending an upstream call', async () => {
    const getHourlyForecast = vi.fn(provider.getHourlyForecast);
    const p = new WeatherProviderAdapter({ ...provider, getHourlyForecast }).toProvider();
    await expect(
      p.methods.getForecasts(position, 'point', { startDate: 'not-a-date' })
    ).rejects.toThrow('startDate');
    expect(getHourlyForecast).not.toHaveBeenCalled();
  });

  it('rejects invalid provider record dates', async () => {
    const invalidProvider = {
      ...provider,
      getHourlyForecast: vi.fn(async () => [{ date: 'not-a-date', type: 'point' }] as never),
    };
    const p = new WeatherProviderAdapter(invalidProvider).toProvider();
    await expect(p.methods.getForecasts(position, 'point')).rejects.toThrow('invalid date');
  });

  it('maps daily forecasts via the provider getDailyForecast', async () => {
    const p = new WeatherProviderAdapter(provider).toProvider();
    const result = await p.methods.getForecasts(position, 'daily');
    expect(provider.getDailyForecast).toHaveBeenCalledWith({
      latitude: position.latitude,
      longitude: position.longitude,
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.type).toBe('daily');
  });

  it('maps a single observation, honoring the requested position', async () => {
    const p = new WeatherProviderAdapter(provider).toProvider();
    const result = await p.methods.getObservations(position);

    expect(provider.getObservation).toHaveBeenCalledWith({
      latitude: position.latitude,
      longitude: position.longitude,
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.type).toBe('observation');
  });

  it('throws Not supported! for warnings when no warnings service is wired', async () => {
    const p = new WeatherProviderAdapter(provider).toProvider();
    await expect(p.methods.getWarnings(position)).rejects.toThrow('Not supported!');
  });

  it('routes warnings to the warnings service, honoring the position', async () => {
    const warnings = {
      getWarnings: vi
        .fn()
        .mockResolvedValue([
          { startTime: 's', endTime: 'e', details: 'd', source: 'NWS', type: 'Gale Warning' },
        ]),
    } as unknown as WarningsService;
    const p = new WeatherProviderAdapter(provider, warnings).toProvider();

    const result = await p.methods.getWarnings(position);

    expect(warnings.getWarnings).toHaveBeenCalledWith({
      latitude: position.latitude,
      longitude: position.longitude,
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.type).toBe('Gale Warning');
  });

  it('rejects requests above the concurrency limit before calling the provider', async () => {
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const getObservation = vi.fn(async () => {
      await held;
      return { date: '2026-06-17T12:00:00Z', type: 'observation' } as never;
    });
    const limited = new WeatherProviderAdapter(
      { ...provider, getObservation },
      undefined,
      () => {},
      2
    ).toProvider();

    const first = limited.methods.getObservations(position);
    const second = limited.methods.getObservations(position);
    await expect(limited.methods.getObservations(position)).rejects.toThrow(
      'Weather provider is busy'
    );
    expect(getObservation).toHaveBeenCalledTimes(2);

    release?.();
    await Promise.all([first, second]);
  });

  it('rejects an invalid concurrency limit', () => {
    expect(() => new WeatherProviderAdapter(provider, undefined, () => {}, 0)).toThrow(
      'positive integer'
    );
  });
});
