import { expect, it, vi } from 'vitest';
import { readAdvisories } from '../../constants/notifications-shared.js';
import { Advisories, compareInstruments, PressureHistory } from '../../notifications/Advisories.js';
import { createMockWeatherData } from '../setup.js';

const ago = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();

it('interpolates a three-hour baseline, replaces duplicate times and resets across gaps', () => {
  const history = new PressureHistory();
  const now = Date.now();
  const observe = (minutes: number, pressure: number) =>
    history.observe(
      createMockWeatherData({ timestamp: new Date(now - minutes * 60000).toISOString(), pressure })
    );
  expect(observe(300, 0)).toBeUndefined();
  expect(observe(200, 101000)).toBeUndefined();
  expect(observe(200, 101100)).toBeUndefined();
  expect(observe(160, 100900)).toBeUndefined();
  expect(observe(170, 101200)).toBeUndefined();
  observe(100, 100800);
  observe(40, 100700);
  expect(observe(0, 100650)).toBe(-350);
  expect(observe(0, 100600)).toBe(-400);
  const gap = new PressureHistory();
  gap.observe(createMockWeatherData({ timestamp: ago(180) }));
  expect(gap.observe(createMockWeatherData({ timestamp: ago(0) }))).toBeUndefined();
});

it('ignores stale and model sources and uses a fresh comparable instrument when the model has priority', () => {
  const data = createMockWeatherData({ temperature: 288, windSpeed: 10, pressure: 101000 });
  const app = {
    getSelfPath: (path: string) => {
      if (path.endsWith('pressure'))
        return { $source: 'canboatjs.21', timestamp: ago(1), value: 100700 };
      if (path.endsWith('temperature'))
        return {
          $source: 'met-no',
          timestamp: ago(0),
          value: 301,
          values: {
            'n2k.3': { timestamp: ago(3), value: 301 },
            'nmea0183.II': { timestamp: ago(1), value: 290 },
          },
        };
      return { $source: 'vws-merged', timestamp: ago(0), value: 28 };
    },
  };
  expect(compareInstruments(app, data)).toEqual({
    temperatureDifference: 2,
    pressureDifference: 300,
  });
  const warnings = new Advisories({
    temperatureDifference: 2,
    pressureDifference: 500,
    pressureFall: 200,
  });
  const send = vi.fn();
  warnings.change = -200;
  warnings.weather(data, app, false, send);
  expect(warnings.count).toBe(2);
  warnings.weather(data, app, true, send);
  expect(warnings.differences).toEqual({});
  warnings.clear(false, send);
  expect(warnings.count).toBe(0);
  expect(send.mock.lastCall?.[0][0].value.state).toBe('normal');
});

it('retries sea alerts, suppresses flapping, marks stale once, recovers and clears missing drivers', () => {
  const notifier = new Advisories({ waveHeight: 2, swellHeight: 1.5, shortPeriod: 5 });
  const marine = { timestamp: ago(95), significantWaveHeight: 2, swellHeight: 1.7, wavePeriod: 5 };
  const send = vi.fn().mockImplementationOnce(() => {
    throw Error('offline');
  });
  expect(() => notifier.marine(marine, false, send)).toThrow();
  expect(notifier.count).toBe(0);
  notifier.marine(marine, false, send);
  expect(notifier.count).toBe(3);
  notifier.marine(
    { ...marine, significantWaveHeight: 1.9, swellHeight: 1.4, wavePeriod: 5.4 },
    false,
    send
  );
  expect(send).toHaveBeenCalledTimes(2);
  notifier.marine(marine, true, send);
  notifier.marine(marine, true, send);
  expect(send).toHaveBeenCalledTimes(3);
  expect(send.mock.lastCall?.[0][0].value.message).toContain('95 min old');
  notifier.marine(marine, false, send);
  expect(send.mock.lastCall?.[0][0].value.message).not.toContain('old');
  notifier.marine({ timestamp: ago(0), significantWaveHeight: 1.7, wavePeriod: 5.6 }, false, send);
  expect(send.mock.lastCall?.[0]).toHaveLength(3);
  expect(notifier.count).toBe(0);
  notifier.marine({ ...marine, significantWaveHeight: 0, swellHeight: 0 }, false, send);
  expect(notifier.count).toBe(0);
});

it('accepts only positive finite configured thresholds within bounds', () => {
  expect(
    readAdvisories({
      waveHeight: 1.5,
      swellHeight: -1,
      shortPeriod: 0,
      windDifference: NaN,
      pressureFall: Infinity,
      temperatureDifference: 51,
      other: 2,
    })
  ).toEqual({ waveHeight: 1.5 });
  expect(readAdvisories(null)).toEqual({});
  const send = vi.fn();
  new Advisories({}).marine({ timestamp: ago(0), significantWaveHeight: 8 }, false, send);
  expect(send).not.toHaveBeenCalled();
});
