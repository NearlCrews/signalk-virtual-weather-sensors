import { ACCUWEATHER, DEFAULT_MAX_OBSERVATION_AGE_MS } from '../constants/index.js';
import { WEATHER_PROVIDER_SHORT_LABELS } from '../constants/notifications-shared.js';
import type { CurrentWeatherProvider } from '../providers/WeatherProvider.js';
import type { Diagnostics, GeoLocation, ProviderHealth } from '../types/index.js';
import { toCoordKey } from '../utils/conversions.js';

interface Sample extends ProviderHealth {
  received: number | null;
  observed: number | null;
  maxAge: number;
}

/** Only scheduled current conditions enter this dashboard. A v2 request may be for another port. */
export class ProviderMonitor {
  private readonly samples = new Map<string, Sample>();
  private previousCell?: string;
  private movement: NonNullable<Diagnostics['quota']>['movement'] = 'unknown';

  constructor(private readonly minutes: number) {}

  register(provider: CurrentWeatherProvider): void {
    this.add(provider.name, provider.maxObservationAgeMs);
  }

  add(name: string, maxAge = DEFAULT_MAX_OBSERVATION_AGE_MS): void {
    this.samples.set(name, {
      name,
      result: 'Waiting',
      failures: 0,
      latencyMs: null,
      ageMinutes: null,
      received: null,
      observed: null,
      maxAge,
    });
  }

  position(location: GeoLocation): void {
    const cell = toCoordKey(location, ACCUWEATHER.LOCATION_CACHE_KEY_DECIMALS);
    if (this.previousCell !== undefined)
      this.movement = cell === this.previousCell ? 'same cell' : 'changing cells';
    this.previousCell = cell;
  }

  async measure<T extends { timestamp: string }>(
    name: string,
    fetch: () => Promise<T>
  ): Promise<T> {
    const sample = this.samples.get(name);
    if (!sample) return fetch();
    const start = performance.now();
    try {
      const reading = await fetch();
      sample.received = Date.now();
      sample.observed = Date.parse(reading.timestamp);
      sample.result = 'Received';
      sample.failures = 0;
      return reading;
    } catch (error) {
      sample.failures++;
      sample.result = 'Failed';
      throw error;
    } finally {
      sample.latencyMs = Math.round(performance.now() - start);
    }
  }

  participation(name: string, used: boolean): void {
    const sample = this.samples.get(name);
    if (sample) sample.result = used ? 'Merged' : 'Excluded';
  }

  snapshot(limit: number, used: number): Pick<Diagnostics, 'providers' | 'quota'> {
    const now = Date.now();
    const providers = [...this.samples.values()].map(({ observed, received, maxAge, ...row }) => {
      if (observed !== null && Number.isFinite(observed))
        row.ageMinutes = Math.max(0, Math.floor((now - observed) / 60000));
      if (row.result === 'Received' || row.result === 'Merged') {
        if (
          !observed ||
          row.ageMinutes === null ||
          observed - now > 300000 ||
          now - observed > maxAge ||
          (received !== null && now - received > this.minutes * 120000)
        )
          row.result = 'Stale';
      }
      if (limit > 0 && used >= limit && row.name === WEATHER_PROVIDER_SHORT_LABELS.accuweather)
        row.result = 'Paused';
      return row;
    });
    if (!limit) return { providers };
    const polls = Math.ceil(1440 / this.minutes);
    const stationary = this.movement === 'same cell';
    const projected = stationary ? polls + 1 : polls * 2;
    const allowed = stationary ? limit - 1 : Math.floor(limit / 2);
    const suggestedMinutes = allowed > 0 ? Math.ceil(1440 / allowed) : null;
    return {
      providers,
      quota: {
        movement: this.movement,
        projected,
        limit,
        remaining: Math.max(0, limit - used),
        suggestedMinutes,
      },
    };
  }
}
