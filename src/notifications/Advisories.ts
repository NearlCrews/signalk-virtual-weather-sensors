import type { PathValue, ServerAPI } from '@signalk/server-api';
import { NMEA2000_LIMITS } from '../constants/index.js';
import {
  ADVISORIES,
  ADVISORY_KEYS,
  type AdvisoryKey,
  type AdvisoryLimits,
} from '../constants/notifications-shared.js';
import type { Diagnostics, MarineData, NotificationValue, WeatherData } from '../types/index.js';
import { me, pv } from '../utils/skDelta.js';

const HOUR = 3600000;
const MEASUREMENTS = {
  pressureDifference: ['environment.outside.pressure', 'pressure'],
  temperatureDifference: ['environment.outside.temperature', 'temperature'],
  windDifference: ['environment.wind.speedOverGround', 'windSpeed'],
} as const;
type Differences = Diagnostics['differences'];

export function advisoryPath(key: AdvisoryKey): string {
  return `notifications.environment.virtualWeather.${key}`;
}

/** Hold one source in memory only. Repeated model timestamps replace the same sample. */
export class PressureHistory {
  private samples: { time: number; pa: number }[] = [];

  observe(data: WeatherData): number | undefined {
    const time = Date.parse(data.timestamp);
    const pa = data.pressure;
    const bounds = NMEA2000_LIMITS.PRESSURE_PA;
    if (
      !Number.isFinite(time) ||
      time > Date.now() + 300000 ||
      !Number.isFinite(pa) ||
      pa < bounds.MIN ||
      pa > bounds.MAX
    )
      return;
    const last = this.samples.at(-1);
    if (last && time < last.time) return;
    if (last && time - last.time > 65 * 60000) this.samples = [];
    if (last?.time === time) this.samples.pop();
    const target = time - 3 * HOUR;
    this.samples.push({ time, pa });
    while (this.samples.length > 2 && (this.samples[1]?.time ?? Infinity) <= target)
      this.samples.shift();
    const [a, b] = this.samples;
    if (!a || !b || a.time > target) return;
    const baseline = a.pa + (b.pa - a.pa) * ((target - a.time) / (b.time - a.time));
    return Math.round(pa - baseline);
  }
}

// Prefer the selected instrument, then the newest independent NMEA value.
// Never treat another model, synthetic wind or a reflection of our delta as an instrument.
function instrumentSample(point: unknown, id: string) {
  if (!point || typeof point !== 'object') return;
  const item = point as Record<string, unknown>;
  const source = item.$source ?? id;
  if (
    typeof source !== 'string' ||
    !/(^|[.:-])(n2k|nmea2000|nmea0183|canboat|canboatjs|actisense)([.:-]|$)/i.test(source)
  )
    return;
  const time = typeof item.timestamp === 'string' ? Date.parse(item.timestamp) : Number.NaN;
  const age = Date.now() - time;
  if (age >= 0 && age <= 120000 && typeof item.value === 'number' && Number.isFinite(item.value))
    return { time, value: item.value };
  return undefined;
}

function instrumentValue(raw: unknown): number | undefined {
  const preferred = instrumentSample(raw, '');
  if (preferred) return preferred.value;
  const values = (raw as { values?: unknown } | null)?.values;
  if (!values || typeof values !== 'object') return;
  let latest: ReturnType<typeof instrumentSample>;
  for (const [id, point] of Object.entries(values)) {
    const sample = instrumentSample(point, id);
    if (sample && (!latest || sample.time > latest.time)) latest = sample;
  }
  return latest?.value;
}

export function compareInstruments(
  app: Pick<ServerAPI, 'getSelfPath'>,
  data: WeatherData
): Differences {
  const result: Differences = {};
  for (const key of Object.keys(MEASUREMENTS) as (keyof Differences)[]) {
    const [path, field] = MEASUREMENTS[key];
    try {
      const value = instrumentValue(app.getSelfPath(path));
      if (value !== undefined && Number.isFinite(data[field]))
        result[key] = Math.abs(value - data[field]);
    } catch {
      // An unavailable instrument must not suppress weather updates.
    }
  }
  return result;
}

const MARINE = ['waveHeight', 'swellHeight', 'shortPeriod'] as const;
const ATMOSPHERE = ADVISORY_KEYS.filter((key) => !MARINE.some((m) => m === key));
export function advisoryMeta(marine: boolean) {
  return (marine ? MARINE : ATMOSPHERE).map((key) =>
    me(advisoryPath(key), {
      displayName: ADVISORIES[key].label,
      description: `Visual warning when the configured limit is crossed (${ADVISORIES[key].unit}).`,
    })
  );
}
interface Active {
  message: string;
  stale: boolean;
}
type Publish = (values: PathValue[]) => void;

function warningMessage(
  key: AdvisoryKey,
  limit: number,
  reading: number | undefined,
  stale: string | undefined,
  previous: Active | undefined
) {
  if (stale !== undefined) {
    if (!previous || previous.stale) return;
    const minutes = Math.floor((Date.now() - Date.parse(stale)) / 60000);
    return previous.message + (minutes >= 0 ? ` (data ${minutes} min old)` : ' (stale)');
  }
  if (reading === undefined || !Number.isFinite(reading)) return '';
  const low = key === 'shortPeriod';
  const threshold = previous ? limit * (low ? 1.1 : 0.9) : limit;
  if (low ? reading > threshold : reading < threshold) return '';
  const { label, unit } = ADVISORIES[key];
  return `${low ? 'Short wave period' : label} ${Number(reading.toFixed(2))} ${unit}`;
}

/** Evaluate each feed independently and commit only after the server accepts its transitions. */
export class Advisories {
  readonly history = new PressureHistory();
  change: number | undefined;
  differences: Differences = {};
  private active = new Map<AdvisoryKey, Active>();

  constructor(private readonly limits: AdvisoryLimits) {}

  get count(): number {
    return this.active.size;
  }

  weather(
    data: WeatherData,
    app: Pick<ServerAPI, 'getSelfPath'>,
    stale: boolean,
    publish: Publish
  ): void {
    this.differences = stale ? {} : compareInstruments(app, data);
    this.apply(
      ATMOSPHERE,
      { ...this.differences, pressureFall: -(this.change ?? Number.NaN) },
      stale ? data.timestamp : undefined,
      publish
    );
  }

  marine(data: MarineData, stale: boolean, publish: Publish): void {
    this.apply(
      MARINE,
      {
        waveHeight: data.significantWaveHeight,
        swellHeight: data.swellHeight,
        shortPeriod:
          data.wavePeriod && data.wavePeriod > 0 && (data.significantWaveHeight ?? 0) > 0
            ? data.wavePeriod
            : undefined,
      },
      stale ? data.timestamp : undefined,
      publish
    );
  }

  clear(marine: boolean, publish: Publish): void {
    this.apply(marine ? MARINE : ATMOSPHERE, {}, undefined, publish);
  }

  private apply(
    keys: readonly AdvisoryKey[],
    readings: Partial<Record<AdvisoryKey, number | undefined>>,
    stale: string | undefined,
    publish: Publish
  ): void {
    const next = new Map(this.active);
    const changes: PathValue[] = [];
    for (const key of keys) {
      const limit = this.limits[key];
      if (!limit) continue;
      const previous = this.active.get(key);

      const message = warningMessage(key, limit, readings[key], stale, previous);
      if (message === undefined) continue;
      if (message) next.set(key, { message, stale: stale !== undefined });
      else next.delete(key);
      if (Boolean(previous) === Boolean(message) && !previous?.stale && stale === undefined)
        continue;
      changes.push(
        pv(advisoryPath(key), {
          state: message ? 'warn' : 'normal',
          method: message ? ['visual'] : [],
          message: message.slice(0, 80),
          timestamp: new Date().toISOString(),
        } satisfies NotificationValue)
      );
    }
    if (changes.length) publish(changes);
    this.active = next;
  }
}
