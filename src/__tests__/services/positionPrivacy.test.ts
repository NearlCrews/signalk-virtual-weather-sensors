/**
 * `warn` and `error` lines go to the server log, which people paste into bug
 * reports, so a failure there must not carry the vessel's position.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AccuWeatherService } from '../../services/AccuWeatherService.js';
import { MetNoService } from '../../services/MetNoService.js';
import { OpenMeteoService } from '../../services/OpenMeteoService.js';
import { SignalKService } from '../../services/SignalKService.js';
import { WarningsService } from '../../services/WarningsService.js';
import { createMockFetchResponse } from '../setup.js';

const MIAMI = { latitude: 25.7743, longitude: -80.1937 };
const NORWAY = { latitude: 62.5123, longitude: 6.0456 };

const serverLog = (logger: ReturnType<typeof vi.fn>): string =>
  JSON.stringify(logger.mock.calls.filter(([level]) => level === 'warn' || level === 'error'));

describe('vessel position in the server log', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => createMockFetchResponse('no', { ok: false, status: 404 }))
    );
  });

  it.each([
    ['AccuWeather', MIAMI, (log: never) => new AccuWeatherService('test-api-key', log)],
    ['Met.no', NORWAY, (log: never) => new MetNoService(log)],
    ['Open-Meteo', MIAMI, (log: never) => new OpenMeteoService(log)],
  ])('stays out when a %s request fails', async (_name, location, create) => {
    const logger = vi.fn();
    await expect(create(logger as never).fetchCurrentWeather(location)).rejects.toThrow();
    expect(serverLog(logger)).toMatch(/Failed to fetch/);
    expect(serverLog(logger)).not.toMatch(/25\.77|80\.19|62\.51|6\.04/);
  });

  it.each([
    ['NWS', MIAMI],
    ['MetAlerts', NORWAY],
  ])('stays out when a %s request fails', async (_name, location) => {
    const logger = vi.fn();
    await expect(new WarningsService(logger).getWarnings(location)).rejects.toThrow();
    expect(serverLog(logger)).toMatch(/warnings fetch failed/);
    expect(serverLog(logger)).not.toMatch(/25\.77|80\.19|62\.51|6\.04/);
  });

  it('stays out when the reported position is invalid', () => {
    const logger = vi.fn();
    const app = {
      getSelfPath: (path: string) =>
        path === 'navigation.position'
          ? {
              value: { latitude: 125.7743, longitude: -80.1937 },
              timestamp: new Date().toISOString(),
              $source: 'gps',
            }
          : undefined,
    };
    new SignalKService(app as never, logger).getVesselNavigationData();
    expect(serverLog(logger)).toMatch(/Invalid position coordinates/);
    expect(serverLog(logger)).not.toMatch(/25\.77|80\.19/);
  });
});
