/**
 * Weather Service - Main Orchestration Layer
 * Modern TypeScript implementation coordinating weather data collection and processing
 * Integrates the configured weather provider (Open-Meteo or AccuWeather), the
 * optional marine layer, vessel navigation data, and wind calculations
 */

import type { ServerAPI } from '@signalk/server-api';
import { WindCalculator } from '../calculators/WindCalculator.js';
import {
  API_QUOTA,
  DEFAULT_MAX_OBSERVATION_AGE_MS,
  ERROR_CODES,
  PERFORMANCE,
  PLUGIN,
  QUOTA_WARN_PERCENT_PLACEHOLDER,
} from '../constants/index.js';
import { createCurrentWeatherProvider } from '../providers/createCurrentWeatherProvider.js';
import type { CurrentWeatherProvider } from '../providers/WeatherProvider.js';
import {
  isCompleteNavigationData,
  type Logger,
  type MarineData,
  type PluginConfiguration,
  type PluginState,
  type VesselNavigationData,
  type WeatherData,
} from '../types/index.js';
import {
  elapsedSinceMs,
  isAbortError,
  isApiQuotaReached,
  msToWholeMinutes,
  toErrorMessage,
} from '../utils/conversions.js';
import type { OpenMeteoMarineService } from './OpenMeteoMarineService.js';
import type { ProviderMonitor } from './ProviderMonitor.js';
import { SignalKService } from './SignalKService.js';

/** Public, stable shape returned by `getServiceStatus()`. */
export interface WeatherServiceStatus {
  readonly state: PluginState;
  readonly lastUpdate: Date | null;
  readonly updateCount: number;
  readonly errorCount: number;
  readonly hasWeatherData: boolean;
}

/** Apparent-wind result. Either field is absent when it cannot be derived. */
interface ApparentWind {
  readonly apparentWindSpeed?: number;
  readonly apparentWindAngle?: number;
}

/** Banner the emission tick should push, as selected by `getTickBanner`. */
export interface TickBanner {
  readonly kind: 'status' | 'error';
  readonly message: string;
  /**
   * Whether the emitted data has gone stale this tick. Carried on the banner
   * because ranking the banner already derived it: the caller gates emission
   * on the same fact and would otherwise prune and re-count the rolling quota
   * window a second time every few seconds.
   */
  readonly stale: boolean;
}

/**
 * Health of the fetch loop, as one value rather than a set of flags that can
 * contradict each other. Exactly one of these holds at a time, so entering a
 * state clears the previous one by construction and `getTickBanner` reads a
 * single field instead of ranking four.
 */
type ServiceHealth =
  | { readonly kind: 'ok' }
  | { readonly kind: 'awaiting-position' }
  | { readonly kind: 'key-rejected' }
  | { readonly kind: 'fetch-failed'; readonly message: string };

/**
 * Single sink for every status / error banner write. Routed through the
 * plugin-entry-level `setBanner` so identical consecutive `(kind, message)`
 * pairs dedupe. Optional: tests construct WeatherService without a sink and
 * fall back to direct `app.setPlugin*` writes.
 */
export type BannerSink = (kind: 'status' | 'error', message: string) => void;

/**
 * Optional collaborators for WeatherService, all named so a caller injecting
 * only one does not thread `undefined` placeholders through the positional
 * list. Every absent field gets the same default the positional form used.
 */
export interface WeatherServiceOptions {
  readonly monitor?: ProviderMonitor;
  readonly windCalculator?: WindCalculator | undefined;
  readonly weatherProvider?: CurrentWeatherProvider | undefined;
  readonly signalKService?: SignalKService | undefined;
  readonly setBanner?: BannerSink | undefined;
  readonly marineService?: OpenMeteoMarineService | undefined;
  readonly signal?: AbortSignal | undefined;
}

/**
 * Main Weather Service orchestrating all weather data operations
 * Coordinates the configured weather provider, the optional marine layer,
 * vessel navigation, and wind calculations
 */
export class WeatherService {
  private readonly monitor: ProviderMonitor | undefined;
  private readonly app: ServerAPI;
  private readonly config: PluginConfiguration;
  private readonly logger: Logger;

  private readonly weatherProvider: CurrentWeatherProvider;
  /** Optional sea-state fetcher; present only when the marine layer is enabled. */
  private readonly marineService: OpenMeteoMarineService | null;
  private readonly signalKService: SignalKService;
  private readonly windCalculator: WindCalculator;

  private state: PluginState = 'stopped';
  private updateTimer: NodeJS.Timeout | null = null;
  // Single-flight latch for updateWeatherData: overlapping callers join the
  // in-flight fetch instead of starting a second one (see updateWeatherData).
  private updateInFlight: Promise<void> | null = null;
  private initialUpdateTimer: NodeJS.Timeout | null = null;
  private marineUpdateTimer: NodeJS.Timeout | null = null;
  private initialMarineUpdateTimer: NodeJS.Timeout | null = null;
  private marineUpdateInFlight: Promise<void> | null = null;
  /** Pending position recheck; armed only while a fetch is owed for want of a position. */
  private positionRetryTimer: NodeJS.Timeout | null = null;
  /** True when the last marine update was skipped because there was no position. */
  private marineAwaitingPosition = false;

  private currentWeatherData: WeatherData | null = null;
  /** Last successful marine snapshot; null until the first marine fetch (or when disabled). */
  private currentMarineData: MarineData | null = null;
  private lastUpdate: Date | null = null;
  private lastObservationMs: number | null = null;
  private lastMarineUpdate: Date | null = null;
  private lastMarineObservationMs: number | null = null;

  // Performance monitoring
  private updateCount = 0;
  private errorCount = 0;
  /**
   * Consecutive fetch failures since the last success. Every failure escalates
   * immediately (see `escalateFetchError`); the streak only drives the cosmetic
   * `(N consecutive)` suffix on the error banner, there is no threshold gate.
   */
  private consecutiveFailures = 0;
  /**
   * Current health of the fetch loop. Each failure mode is its own variant, so
   * the contradictory combinations (awaiting a position while also carrying a
   * latched fetch error, a rejected key alongside a fetch error) cannot be
   * represented, and every transition is a single assignment.
   *
   * `fetch-failed` latches the operator-facing message: `escalateFetchError`
   * writes an error banner the moment a fetch fails, but the emission tick
   * overwrites it a few seconds later with the live status line, because data
   * fetched before the outage is still inside the staleness window. Latching it
   * lets `getTickBanner` keep reporting the failure until a fetch succeeds, so a
   * provider outage is visible for the whole outage instead of for one emission
   * interval.
   *
   * `awaiting-position` means a usable configuration but no usable position, so
   * no fetch can be attempted. It is surfaced through `getTickBanner` rather
   * than a one-shot `setBanner` call, so the admin banner and the panel's
   * `/api/status` agree instead of the panel reporting a green "awaiting first
   * update" forever.
   *
   * `key-rejected` means an AccuWeather 401 has been seen: the configured key is
   * invalid, so retrying burns quota with no chance of success. The update timer
   * is cleared and subsequent forceUpdate calls return early. Cleared only by a
   * config change, which constructs a fresh service instance.
   */
  private health: ServiceHealth = { kind: 'ok' };

  /**
   * Banner sink wired by the plugin entry point. When supplied, every status
   * and error banner write routes through it so the entry-point dedupe catches
   * repeated identical messages. When `undefined` (tests, direct construction)
   * the service falls back to the bare `app.setPlugin*` API.
   */
  private readonly setBanner: BannerSink;
  private readonly signal: AbortSignal | undefined;

  constructor(
    app: ServerAPI,
    config: PluginConfiguration,
    logger: Logger = () => {},
    options: WeatherServiceOptions = {}
  ) {
    const { windCalculator, weatherProvider, signalKService, setBanner, marineService, signal } =
      options;
    this.app = app;
    this.config = config;
    this.logger = logger;
    this.setBanner =
      setBanner ??
      ((kind, message) => {
        if (kind === 'status') app.setPluginStatus(message);
        else app.setPluginError(message);
      });

    this.logger('info', 'WeatherService initializing', {
      pluginName: PLUGIN.NAME,
      updateFrequency: this.config.updateFrequency,
      emissionInterval: this.config.emissionInterval,
      enableEventDriven: true,
      useVesselPosition: true,
    });

    // The fallback builds the provider from config (honoring weatherProvider
    // config field) rather than hardcoding AccuWeather. The factory carries
    // dailyApiQuota via config, so the injected and default-constructed paths
    // agree on quota gating for forecast fetches.
    this.weatherProvider =
      weatherProvider ?? createCurrentWeatherProvider(this.config, this.logger);
    this.signalKService = signalKService ?? new SignalKService(this.app, this.logger);
    this.windCalculator = windCalculator ?? new WindCalculator(this.logger);
    this.marineService = marineService ?? null;
    this.monitor = options.monitor;
    if (this.weatherProvider.sourceRef !== 'vws-merged')
      this.monitor?.register(this.weatherProvider);
    if (marineService) this.monitor?.add('Open-Meteo Marine');
    this.signal = signal;

    this.logger('info', 'WeatherService initialized successfully');
  }

  /**
   * Start the weather service with hybrid emission system
   */
  public start(): void {
    if (this.state === 'running') {
      this.logger('warn', 'WeatherService already running');
      return;
    }

    try {
      this.state = 'starting';
      this.logger('info', 'Starting WeatherService');

      // Start periodic weather data updates
      // Emission is handled by the plugin entry point (index.ts) via NMEA2000PathMapper
      this.setupWeatherUpdates();
      this.setupMarineUpdates();

      // Perform initial weather update after brief delay. Track the handle so
      // a stop() within the delay window doesn't leave the callback firing
      // against a torn-down service.
      this.initialUpdateTimer = setTimeout(() => {
        this.initialUpdateTimer = null;
        if (this.state !== 'running') return;
        this.updateWeatherData().catch((error) => {
          this.logger('error', 'Initial weather update failed', {
            error: toErrorMessage(error),
          });
        });
      }, PLUGIN.INITIAL_UPDATE_DELAY_MS);

      if (this.marineService) {
        this.initialMarineUpdateTimer = setTimeout(() => {
          this.initialMarineUpdateTimer = null;
          if (this.state !== 'running') return;
          this.updateMarineData().catch((error) => {
            if (!isAbortError(error)) {
              this.logger('warn', 'Initial marine update failed', { error: toErrorMessage(error) });
            }
          });
        }, PLUGIN.INITIAL_UPDATE_DELAY_MS);
      }

      this.state = 'running';
      this.logger('info', 'WeatherService started successfully');

      // The plugin entry point pushes the live status banner immediately after
      // start() returns, so a banner write here would be overwritten on the
      // same tick. Likewise, startup errors are surfaced via setPluginError in
      // index.ts rollbackStartup(): rethrow and let the caller publish.
    } catch (error) {
      this.state = 'error';
      const errorMessage = toErrorMessage(error);

      this.logger('error', 'Failed to start WeatherService', {
        error: errorMessage,
      });

      throw new Error(`${ERROR_CODES.SYSTEM.PLUGIN_START_FAILED}: ${errorMessage}`);
    }
  }

  /**
   * Stop the weather service and clean up resources
   */
  public async stop(): Promise<void> {
    if (this.state === 'stopped') {
      this.logger('warn', 'WeatherService already stopped');
      return;
    }

    try {
      this.state = 'stopping';
      this.logger('info', 'Stopping WeatherService');

      // Clear update timer
      if (this.updateTimer) {
        clearInterval(this.updateTimer);
        this.updateTimer = null;
      }

      // Clear pending initial-update timer if still in flight
      if (this.initialUpdateTimer) {
        clearTimeout(this.initialUpdateTimer);
        this.initialUpdateTimer = null;
      }
      if (this.marineUpdateTimer) {
        clearInterval(this.marineUpdateTimer);
        this.marineUpdateTimer = null;
      }
      if (this.initialMarineUpdateTimer) {
        clearTimeout(this.initialMarineUpdateTimer);
        this.initialMarineUpdateTimer = null;
      }
      if (this.positionRetryTimer) {
        clearTimeout(this.positionRetryTimer);
        this.positionRetryTimer = null;
      }
      this.marineAwaitingPosition = false;

      await this.waitForActiveUpdates();

      // Clear cached weather payload but preserve the AccuWeather location-key
      // cache: its entries stay valid for the configured locationCacheTimeout,
      // and refetching on every restart burns paid LOCATION_SEARCH API calls.
      // Per-instance memory gets GC'd when the service is dropped anyway.
      this.currentWeatherData = null;
      this.currentMarineData = null;
      this.lastUpdate = null;
      this.lastObservationMs = null;
      this.lastMarineUpdate = null;
      this.lastMarineObservationMs = null;
      this.signalKService.clearCache();

      this.state = 'stopped';
      this.logger('info', 'WeatherService stopped successfully', {
        updateCount: this.updateCount,
        errorCount: this.errorCount,
      });

      // No banner write here: the plugin entry point publishes PLUGIN.STATUS.STOPPED
      // on the very next line of its stop() handler, so a write here would be a
      // dead write.
    } catch (error) {
      this.state = 'error';
      const errorMessage = toErrorMessage(error);

      this.logger('error', 'Failed to stop WeatherService', {
        error: errorMessage,
      });

      throw new Error(`${ERROR_CODES.SYSTEM.PLUGIN_STOP_FAILED}: ${errorMessage}`);
    }
  }

  /**
   * Get current weather data
   */
  public getCurrentWeatherData(): WeatherData | null {
    return this.currentWeatherData;
  }

  /** Latest sea-state snapshot, or null when the marine layer is disabled or has no data yet. */
  public getCurrentMarineData(): MarineData | null {
    return this.currentMarineData;
  }

  /**
   * Fetch the optional sea-state layer for the given position, best-effort.
   * No-op when the marine service is not configured. A failure logs and keeps
   * the previous snapshot so a transient marine outage does not blank the data.
   * @private
   */
  private updateMarineData(): Promise<void> {
    if (!this.marineService) return Promise.resolve();
    if (this.marineUpdateInFlight !== null) return this.marineUpdateInFlight;
    const run = this.runMarineUpdate().finally(() => {
      this.marineUpdateInFlight = null;
    });
    this.marineUpdateInFlight = run;
    return run;
  }

  private async runMarineUpdate(): Promise<void> {
    try {
      const position = this.signalKService.getVesselNavigationData().position;
      if (!position) {
        this.marineAwaitingPosition = true;
        this.logger('debug', 'Skipping marine update: no position yet');
        this.schedulePositionRetry();
        return;
      }
      this.marineAwaitingPosition = false;
      const service = this.marineService;
      if (!service) return;
      const fetch = () => service.fetchMarine(position);
      const marine = await (this.monitor?.measure('Open-Meteo Marine', fetch) ?? fetch());
      if (!marine) return;
      // Drop the result if stop() ran during the fetch: stop() clears
      // currentMarineData, and writing here would resurrect a stale snapshot on
      // a torn-down service (mirrors the weather-update guard above).
      if (this.state !== 'running' && this.state !== 'starting') return;
      this.currentMarineData = marine;
      this.lastMarineUpdate = new Date();
      const observationMs = Date.parse(marine.timestamp);
      this.lastMarineObservationMs = Number.isFinite(observationMs) ? observationMs : null;
    } catch (error) {
      // Same guard as the weather path: a marine fetch can still reject after
      // the drain window closes and stop() has finished.
      if (this.state !== 'running' && this.state !== 'starting') return;
      this.logger('warn', 'Marine data fetch failed; keeping last marine snapshot', {
        error: toErrorMessage(error),
      });
    }
  }

  private setupMarineUpdates(): void {
    if (!this.marineService) return;
    const interval = this.addJitter(this.config.updateFrequency * 60_000);
    this.marineUpdateTimer = setInterval(() => {
      this.updateMarineData().catch((error) => {
        if (!isAbortError(error)) {
          this.logger('warn', 'Scheduled marine update failed', { error: toErrorMessage(error) });
        }
      });
    }, interval);
  }

  private async waitForActiveUpdates(): Promise<void> {
    if (!this.signal?.aborted) return;
    const active = [this.updateInFlight, this.marineUpdateInFlight].filter(
      (operation): operation is Promise<void> => operation !== null
    );
    if (active.length === 0) return;
    let timeout: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.allSettled(active),
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, 1000);
      }),
    ]);
    if (timeout) clearTimeout(timeout);
  }

  /** Milliseconds since the last successful weather fetch, or null if none yet. */
  public getDataAgeMs(): number | null {
    return elapsedSinceMs(this.lastUpdate?.getTime() ?? null);
  }

  /**
   * Age threshold beyond which fetched weather data counts as stale:
   * `STALENESS_FACTOR` times the fetch cadence, so one missed fetch is
   * tolerated and the second trips the watchdog.
   * @private
   */
  private maxStalenessMs(): number {
    return PLUGIN.STALENESS_FACTOR * this.config.updateFrequency * 60_000;
  }

  /**
   * True once the last successful fetch is older than `maxStalenessMs()`.
   * The emission tick uses this to stop broadcasting outdated data; false
   * before the first fetch (there is nothing stale to withhold).
   */
  public isDataStale(): boolean {
    const fetchAgeMs = this.getDataAgeMs();
    const observationAgeMs = elapsedSinceMs(this.lastObservationMs);
    return (
      (fetchAgeMs !== null && fetchAgeMs > this.maxStalenessMs()) ||
      (observationAgeMs !== null &&
        observationAgeMs >
          (this.weatherProvider.maxObservationAgeMs ?? DEFAULT_MAX_OBSERVATION_AGE_MS))
    );
  }

  public isMarineDataStale(): boolean {
    if (!this.currentMarineData) return false;
    const fetchAgeMs = elapsedSinceMs(this.lastMarineUpdate?.getTime() ?? null);
    const observationAgeMs = elapsedSinceMs(this.lastMarineObservationMs);
    return (
      (fetchAgeMs !== null && fetchAgeMs > this.maxStalenessMs()) ||
      (observationAgeMs !== null && observationAgeMs > DEFAULT_MAX_OBSERVATION_AGE_MS)
    );
  }

  /**
   * Banner the emission tick should push this tick. Owns the precedence, most
   * specific cause first:
   *   1. a rejected API key, which no retry can clear;
   *   2. the quota pause, which says WHY fetches stopped even once the data
   *      has also gone stale;
   *   3. no usable GPS position, which is why nothing has been fetched at all;
   *   4. stale data, the watchdog on a fetch that has stopped landing;
   *   5. the latched message from the last failed fetch, which names the cause
   *      before the watchdog trips;
   *   6. the live status line.
   *
   * Every failure state is an `error` kind, which is also what `/api/status`
   * reads to clear its `running` flag, so the panel and the admin banner
   * cannot report different health. The caller routes the result through its
   * dedupe sink and gates emission on the `stale` flag returned here.
   *
   * Each derived fact is read once and threaded into the branch that needs it:
   * the rolling 24h request count and the quota-paused child names both walk a
   * merging provider's children, and an AccuWeather child prunes its rolling
   * window on every walk.
   */
  public getTickBanner(): TickBanner {
    const stale = this.isDataStale();
    if (this.health.kind === 'key-rejected') {
      return { kind: 'error', message: this.formatStatusBanner(), stale };
    }
    const used = this.getRequestCountLast24h();
    if (this.isQuotaExhausted()) {
      return { kind: 'error', message: this.formatQuotaExhaustedMessage(used), stale };
    }
    if (this.health.kind === 'awaiting-position') {
      return { kind: 'error', message: PLUGIN.STATUS.WAITING_FOR_POSITION, stale };
    }
    if (stale) {
      return { kind: 'error', message: this.formatStaleMessage(), stale };
    }
    if (this.health.kind === 'fetch-failed') {
      return { kind: 'error', message: this.health.message, stale };
    }
    return { kind: 'status', message: this.formatStatusBanner(used), stale };
  }

  /**
   * Whole minutes with the unit, floored (not rounded) so an age that has
   * crossed a threshold by, say, 30 seconds reports the whole minute actually
   * elapsed rather than the next minute up. Pluralizes for the "1 minute"
   * boundary.
   * @private
   */
  private static formatWholeMinutes(ageMs: number): string {
    const ageMin = msToWholeMinutes(ageMs);
    return `${ageMin} ${ageMin === 1 ? 'minute' : 'minutes'}`;
  }

  /**
   * Operator-facing stale-data banner message.
   *
   * `isDataStale()` trips on either the fetch age or the provider's observation
   * age, and the two can differ by a lot: a provider that keeps serving an old
   * observation while fetches keep succeeding trips the second without the
   * first. Name whichever one tripped, so the banner cannot report an
   * observation age under a "last update" label while `/api/status` reports the
   * fetch age under the same name.
   * @private
   */
  private formatStaleMessage(): string {
    const fetchAgeMs = this.getDataAgeMs();
    const observationAgeMs = elapsedSinceMs(this.lastObservationMs);
    const fetchStale = fetchAgeMs !== null && fetchAgeMs > this.maxStalenessMs();
    const fetchAge = WeatherService.formatWholeMinutes(fetchAgeMs ?? 0);
    if (fetchStale || observationAgeMs === null) {
      return `Weather data stale: last update ${fetchAge} ago`;
    }
    const observationAge = WeatherService.formatWholeMinutes(observationAgeMs);
    return `Weather data stale: provider observation ${observationAge} old, last update ${fetchAge} ago`;
  }

  /**
   * Rolling 24h request count for the admin-UI panel's `/api/status` endpoint.
   * Delegates to the active weather provider's rolling-24h accessor; keyless
   * providers report 0, AccuWeather counts exact request timestamps, and the
   * merging provider sums its children.
   */
  public getRequestCountLast24h(): number {
    return this.weatherProvider.getRequestCountLast24h();
  }

  /**
   * Admin UI status banner string. Format:
   *   "Running, last update Nm ago (N updates, K API requests, K/Q today)"
   * or "Running, awaiting first update (K/Q today)" before the first fetch.
   * Segments are assembled from a `string[]` and joined with ', ' so each
   * piece is independent: the API-request counter and the quota suffix drop
   * out cleanly when their inputs are zero or the cap is disabled, without
   * needing a regex strip on the leading separator.
   *
   * Crossing `API_QUOTA.WARN_RATIO` switches the banner prefix to a
   * quota-warning variant so operators see the cap is approaching even when
   * no setPluginError is active yet.
   *
   * `used` is the rolling 24h request count. A caller that has already read it
   * this tick passes it in so the window is pruned and counted once; callers
   * that have not simply omit it.
   */
  public formatStatusBanner(used: number = this.getRequestCountLast24h()): string {
    // A rejected API key is a terminal state until the operator updates config:
    // surface it on the status banner so the admin UI does not show an
    // inconsistent "Running, awaiting first update" alongside the auth-error
    // banner published from `escalateFetchError`.
    if (this.health.kind === 'key-rejected') {
      return 'API key rejected: update key in plugin settings';
    }

    const prefix = this.shouldShowQuotaWarning(used)
      ? this.formatQuotaWarnPrefix(this.quotaPercentUsed(used))
      : PLUGIN.STATUS.RUNNING;

    const ageMs = this.getDataAgeMs();
    if (ageMs === null) {
      const quotaSegment = this.formatQuotaSegment(used);
      const head = `${prefix}, awaiting first update`;
      return quotaSegment ? `${head} (${quotaSegment})` : head;
    }

    const ageMin = msToWholeMinutes(ageMs);
    const ageLabel = ageMin <= 0 ? 'just now' : `${ageMin}m ago`;
    const requestCount = this.weatherProvider.getRequestCount();

    const counters: string[] = [
      `${this.updateCount} ${this.updateCount === 1 ? 'update' : 'updates'}`,
    ];
    if (requestCount > 0) {
      counters.push(`${requestCount} API ${requestCount === 1 ? 'request' : 'requests'}`);
    }
    const quotaSegment = this.formatQuotaSegment(used);
    if (quotaSegment) counters.push(quotaSegment);
    const pausedSegment = this.formatPausedChildrenSegment();
    if (pausedSegment) counters.push(pausedSegment);

    return `${prefix}, last update ${ageLabel} (${counters.join(', ')})`;
  }

  /**
   * Banner prefix once rolling 24h usage crosses `API_QUOTA.WARN_RATIO`. The
   * percentage is the real rolling figure, not the warning threshold: a fixed
   * `90% used` literal kept claiming 90 percent at 95 and at 100, and merged
   * mode never reaches the quota error banner that used to mask the 100
   * percent case.
   * @private
   */
  private formatQuotaWarnPrefix(percentUsed: number): string {
    return PLUGIN.STATUS.RUNNING_QUOTA_WARN_TEMPLATE.replace(
      QUOTA_WARN_PERCENT_PLACEHOLDER,
      String(percentUsed)
    );
  }

  /**
   * `<name> paused at quota` segment naming any child of a merging provider
   * that has stopped contributing. A blend silently degrading from three
   * sources to two would otherwise show a green banner and a `warn` log line
   * as its only signal. Empty for a single provider, and empty when every
   * child is blocked, because `getTickBanner` then shows the quota error.
   * @private
   */
  private formatPausedChildrenSegment(): string {
    const paused = this.weatherProvider.getBlockedChildNames?.() ?? [];
    if (paused.length === 0) return '';
    return `${paused.join(' and ')} paused at quota`;
  }

  /**
   * The active provider's own daily cap, or 0 when it meters nothing: a keyless
   * source has no quota to report however `dailyApiQuota` is configured.
   * @private
   */
  public providerSnapshot(used: number) {
    return this.monitor?.snapshot(this.dailyQuota(), used);
  }

  private dailyQuota(): number {
    return this.weatherProvider.dailyQuota ?? 0;
  }

  /**
   * `K/Q today` segment (no leading separator) when the provider declares a
   * cap, otherwise empty. `used` is the rolling 24h count, read once by the caller.
   * @private
   */
  private formatQuotaSegment(used: number): string {
    const quota = this.dailyQuota();
    return quota > 0 ? `${used}/${quota} today` : '';
  }

  /**
   * True when the rolling 24h request count `used` has crossed `WARN_RATIO` of
   * the provider's cap. Returns false when there is no cap.
   * @private
   */
  private shouldShowQuotaWarning(used: number): boolean {
    return isApiQuotaReached(used, this.dailyQuota(), API_QUOTA.WARN_RATIO);
  }

  /**
   * Warn once per fetch when the provider's observation is ahead of the local
   * clock, which means this host is behind UTC.
   *
   * Observation ages are clamped at zero so a backward NTP jump cannot surface
   * a negative age, and the side effect is that a host clock behind UTC makes
   * every observation look permanently fresh: `isDataStale()` never trips on
   * the observation-age condition while the skew holds. That is a real loss of
   * a watchdog, so name it in the log rather than let it pass silently.
   * @private
   */
  private warnOnClockSkew(observationMs: number): void {
    if (!Number.isFinite(observationMs)) return;
    const skewMs = observationMs - Date.now();
    if (skewMs <= 0) return;
    this.logger('warn', 'Provider observation is ahead of this host clock', {
      skewSeconds: Math.round(skewMs / 1000),
      impact:
        'This host appears to be behind UTC. Check the system time and NTP: observation-age staleness detection is suppressed while the skew holds.',
    });
  }

  /**
   * Rolling 24h usage as a whole percentage of the configured cap. Only called
   * behind `shouldShowQuotaWarning`, which is false when the cap is disabled,
   * so the divisor is positive. Rounded down so the figure never overstates.
   * @private
   */
  private quotaPercentUsed(used: number): number {
    return Math.floor((used / this.dailyQuota()) * 100);
  }

  /**
   * True once an AccuWeather 401 has put the service in `key-rejected`. Exposed so the
   * admin-UI panel's `/api/status` payload can render the rejected state in
   * its `running` flag without subscribing to banner events.
   */
  public isApiKeyRejected(): boolean {
    return this.health.kind === 'key-rejected';
  }

  /**
   * True when the provider reports it cannot fetch (its quota is spent). Used
   * by `updateWeatherData` to short-circuit fetches; the existing stale-data
   * error path then surfaces the pause to operators. A provider without the
   * hook meters nothing and is never blocked.
   */
  public isQuotaExhausted(): boolean {
    return this.weatherProvider.isCurrentWeatherFetchBlocked?.() ?? false;
  }

  /**
   * Operator-facing message used when fetches are paused at the daily quota.
   * Public so the emission tick can re-push the same wording instead of
   * letting a periodic setPluginStatus call silently overwrite the error.
   *
   * The provider name comes from the active provider so a future key-gated
   * provider hitting this path is not mislabeled as AccuWeather. The path is
   * reachable only when `isQuotaExhausted()` is true, which requires a
   * non-zero rolling-24h request count (keyless providers report 0).
   */
  public formatQuotaExhaustedMessage(used: number = this.getRequestCountLast24h()): string {
    const quota = this.dailyQuota();
    return `${this.weatherProvider.name} daily quota reached (${used}/${quota} in last 24h). Fetches paused until the rolling window drops below the cap. To resume sooner, raise dailyApiQuota or increase updateFrequency.`;
  }

  /**
   * Get service status and health information
   */
  public getServiceStatus(): WeatherServiceStatus {
    return {
      state: this.state,
      lastUpdate: this.lastUpdate,
      updateCount: this.updateCount,
      errorCount: this.errorCount,
      hasWeatherData: !!this.currentWeatherData,
    };
  }

  /**
   * Force immediate weather data update. No production caller: kept public for
   * the test suite (like `AccuWeatherService.clearLocationCache`), where it is
   * the cadence-independent way to drive `updateWeatherData`.
   */
  public async forceUpdate(): Promise<void> {
    this.logger('info', 'Forcing immediate weather update');
    await Promise.all([this.updateWeatherData(), this.updateMarineData()]);
  }

  /**
   * True for a 401 (invalid API key) error tagged by
   * `AccuWeatherService.handleApiError`. A 401 cannot be retried, so the update
   * timer is cleared until the operator changes the key. A 403 (forbidden) is
   * deliberately NOT treated as fatal: it can be transient (an IP block or a
   * brief plan glitch), so it surfaces an error but leaves the retry timer
   * running to recover on its own.
   *
   * Only a provider that declares `usesApiKey` can have its key rejected.
   * `fetchJson` tags every upstream 401 with the same code, and a keyless
   * provider can produce one too: a self-hosted `openMeteoBaseUrl` behind an
   * authenticating proxy, for instance. Latching `key-rejected` there would
   * stop all fetching until a config change and tell the operator to fix a key
   * that provider has no field for. The merging provider never declares it
   * either: a key-gated child failing leaves the blend running on its
   * siblings. Asking the provider that was actually built, rather than the
   * config, also covers a merged config that degraded to AccuWeather alone.
   */
  private isAuthError(error: unknown): boolean {
    if (this.weatherProvider.usesApiKey !== true) return false;
    return error instanceof Error && error.message.includes(ERROR_CODES.NETWORK.API_UNAUTHORIZED);
  }

  /**
   * Lengthen an interval by a random 0 to 10 percent so several plugin
   * instances do not synchronize their API requests. The jitter only ever
   * delays, never shortens: the configured cadence is a floor, which keeps the
   * documented per-day call count an upper bound instead of an average.
   * @private
   */
  private addJitter(baseInterval: number): number {
    const jitter = Math.random() * baseInterval * 0.1;
    return Math.round(baseInterval + jitter);
  }

  /**
   * Setup periodic weather data updates with jitter
   * Jitter prevents multiple plugin instances from synchronizing API requests
   * @private
   */
  private setupWeatherUpdates(): void {
    const baseInterval = this.config.updateFrequency * 60_000;
    const updateInterval = this.addJitter(baseInterval);

    this.updateTimer = setInterval(() => {
      this.updateWeatherData().catch((error) => {
        // errorCount is incremented inside updateWeatherData's own catch
        // before it rethrows; this handler only logs the rejection.
        this.logger('error', 'Scheduled weather update failed', {
          error: toErrorMessage(error),
          errorCount: this.errorCount,
        });
      });
    }, updateInterval);

    this.logger('info', 'Weather update timer started', {
      intervalMinutes: this.config.updateFrequency,
      baseIntervalMs: baseInterval,
      actualIntervalMs: updateInterval,
      jitterApplied: true,
    });
  }

  /**
   * Look for a position again shortly, instead of waiting out a whole
   * `updateFrequency`. At server boot this plugin usually starts before the GPS
   * source has published, so the initial fetch finds no position; without this
   * the next attempt is the first scheduled update, half an hour later at the
   * default cadence.
   *
   * Idempotent, and a no-op unless the service is running, so a manual
   * `forceUpdate` on a stopped service cannot leave a timer behind.
   * @private
   */
  private schedulePositionRetry(): void {
    if (this.positionRetryTimer !== null) return;
    if (this.state !== 'running' && this.state !== 'starting') return;
    this.positionRetryTimer = setTimeout(() => {
      this.positionRetryTimer = null;
      this.retryAfterMissingPosition();
    }, PLUGIN.POSITION_RETRY_INTERVAL_MS);
  }

  /**
   * Run the updates that were skipped for want of a position, once there is
   * one. Each layer runs only if its own last attempt was skipped, so a retry
   * makes up a missed fetch and never adds one: the configured cadence stays an
   * upper bound on provider requests.
   * @private
   */
  private retryAfterMissingPosition(): void {
    if (this.state !== 'running') return;
    const weatherOwed = this.health.kind === 'awaiting-position';
    const marineOwed = this.marineAwaitingPosition;
    if (!weatherOwed && !marineOwed) return;

    // Checked here rather than by calling the updates, which would log a
    // warning on every recheck for as long as the GPS is off.
    if (this.signalKService.getVesselPosition() === null) {
      this.schedulePositionRetry();
      return;
    }

    this.logger('info', 'Position available, running the skipped updates');
    if (weatherOwed) {
      this.updateWeatherData().catch((error) => {
        this.logger('error', 'Weather update after position wait failed', {
          error: toErrorMessage(error),
        });
      });
    }
    // runMarineUpdate handles its own failures and never rejects.
    if (marineOwed) void this.updateMarineData();
  }

  /**
   * Update weather data from the active provider. Single-flight: a scheduled tick
   * that fires while a slow fetch is still in flight (or a forceUpdate racing
   * the timer) joins the existing fetch instead of starting a second one.
   * Concurrent fetches would double-spend API quota and race the post-fetch
   * writes to currentWeatherData, lastUpdate, and updateCount.
   * @private
   */
  private updateWeatherData(): Promise<void> {
    if (this.updateInFlight !== null) {
      return this.updateInFlight;
    }
    const run = this.runWeatherUpdate().finally(() => {
      this.updateInFlight = null;
    });
    this.updateInFlight = run;
    return run;
  }

  private async runWeatherUpdate(): Promise<void> {
    const startTime = Date.now();

    // Bad key has been seen previously: do not refetch. The update timer is
    // already cleared and an error banner is published; this guard catches a
    // racing initialUpdateTimer callback or a manual forceUpdate.
    if (this.health.kind === 'key-rejected') {
      this.logger('debug', 'Skipping weather update: API key was rejected');
      return;
    }

    // Daily-quota guard: when the rolling 24h request count meets the cap,
    // skip the fetch entirely. The existing stale-data error path
    // (`emitWeatherTick` in index.ts) takes over once `lastUpdate` ages
    // past `2 * updateFrequency`. We also emit an explicit setPluginError
    // here so operators see WHY the plugin paused (rather than a generic
    // stale-data message) the moment the cap is hit.
    if (this.isQuotaExhausted()) {
      const message = this.formatQuotaExhaustedMessage();
      this.logger('warn', 'Skipping weather update: daily API quota reached', { message });
      this.setBanner('error', message);
      return;
    }

    try {
      this.logger('debug', 'Starting weather data update');

      // Single navigation read also yields position: avoids fetching twice.
      const vesselData = this.signalKService.getVesselNavigationData();
      const position = vesselData.position;
      if (!position) {
        // Latched, not one-shot: the emission tick's own banner would otherwise
        // overwrite this within `emissionInterval` seconds and report a green
        // "Running, awaiting first update" on a plugin publishing nothing.
        this.health = { kind: 'awaiting-position' };
        this.logger('warn', PLUGIN.STATUS.WAITING_FOR_POSITION);
        this.setBanner('error', PLUGIN.STATUS.WAITING_FOR_POSITION);
        this.schedulePositionRetry();
        return;
      }
      // Only the position wait clears here. A latched fetch failure stays until
      // a fetch actually succeeds, so the banner does not flick green during the
      // request that is about to fail again.
      if (this.health.kind === 'awaiting-position') this.health = { kind: 'ok' };

      if (this.dailyQuota()) this.monitor?.position(position);
      const fetch = () => this.weatherProvider.fetchCurrentWeather(position);
      const weatherData = await (this.monitor?.measure(this.weatherProvider.name, fetch) ??
        fetch());

      const enhancedWeatherData = this.enhanceWeatherData(weatherData, vesselData);

      // Drop the result if stop() ran while the fetch was in flight; otherwise we'd
      // resurrect state on a torn-down service and race a subsequent start().
      if (this.state !== 'running' && this.state !== 'starting') {
        this.logger('debug', 'Discarding weather update: service no longer running', {
          state: this.state,
        });
        return;
      }

      const isFirstSuccessfulUpdate = this.lastUpdate === null;
      this.currentWeatherData = enhancedWeatherData;
      this.lastUpdate = new Date();
      this.lastObservationMs = Date.parse(enhancedWeatherData.timestamp);
      this.warnOnClockSkew(this.lastObservationMs);
      this.updateCount++;
      // Reset failure streaks on any successful fetch so transient outages do
      // not leave the plugin in an error state once recovery happens.
      this.consecutiveFailures = 0;
      this.health = { kind: 'ok' };

      // Cold-start UX: the plugin entry pushes "Running, awaiting first update"
      // during start(), and the emission timer wouldn't re-push the banner
      // until its next tick (up to emissionInterval seconds away). Push the
      // live banner here so the "awaiting" string flips the instant the first
      // fetch lands. Subsequent updates rely on the emission tick's dedupe to
      // avoid double-pushes within the same minute.
      if (isFirstSuccessfulUpdate) {
        this.setBanner('status', this.formatStatusBanner());
      }

      const processingTime = Date.now() - startTime;
      this.logger('info', 'Weather data updated successfully', {
        processingTimeMs: processingTime,
        temperature: enhancedWeatherData.temperature,
        windSpeed: enhancedWeatherData.windSpeed,
        pressure: enhancedWeatherData.pressure,
        // Presence, not truthiness: an apparent wind angle of exactly 0 rad
        // (wind dead ahead) is a real reading, not "absent".
        hasApparentWind:
          enhancedWeatherData.apparentWindSpeed !== undefined &&
          enhancedWeatherData.apparentWindAngle !== undefined,
        vesselDataComplete: vesselData.isComplete,
      });

      // Check for performance issues
      if (processingTime > PERFORMANCE.MAX_PROCESSING_TIME.WEATHER_UPDATE) {
        this.logger('warn', 'Weather update took longer than expected', {
          processingTimeMs: processingTime,
          maxAllowedMs: PERFORMANCE.MAX_PROCESSING_TIME.WEATHER_UPDATE,
        });
      }
    } catch (error) {
      // Same guard the success path uses. `waitForActiveUpdates` gives the
      // drain 1000 ms before stop() proceeds, so a fetch can still reject after
      // the service reaches 'stopped'. Counting that failure, logging it, or
      // writing its banner would leave a stopped plugin displaying an error,
      // and a 401 arriving there would latch key-rejected on a discarded
      // instance.
      if (this.state !== 'running' && this.state !== 'starting') return;
      this.errorCount++;
      this.consecutiveFailures++;
      const errorMessage = toErrorMessage(error);

      this.logger('error', 'Weather data update failed', {
        error: errorMessage,
        errorCount: this.errorCount,
        consecutiveFailures: this.consecutiveFailures,
        processingTimeMs: Date.now() - startTime,
      });

      this.escalateFetchError(error, errorMessage);

      // Keep last known data on error
      throw error;
    }
  }

  /**
   * Translate a fetch failure into the right operator-facing banner:
   *  - 401: the API key is invalid, so stop the timer and surface "rejected".
   *  - Any other failure (including a 403): surface the underlying error
   *    immediately so the operator sees the cause rather than waiting for the
   *    2x stale-data watchdog. The retry timer keeps running so a transient
   *    fault recovers on its own. The streak count is appended once above one.
   * @private
   */
  private escalateFetchError(error: unknown, errorMessage: string): void {
    if (this.isAuthError(error)) {
      this.health = { kind: 'key-rejected' };
      if (this.updateTimer) {
        clearInterval(this.updateTimer);
        this.updateTimer = null;
      }
      this.setBanner(
        'error',
        `${this.weatherProvider.name} rejected the configured API key. Update the key in plugin settings: ${errorMessage}`
      );
      return;
    }
    // Every failure escalates: the underlying error surfaces on the first
    // failed fetch (scheduled-cadence streaks of N would take N x
    // updateFrequency to trip, later than the 2x stale-data watchdog). The
    // `(N consecutive)` suffix gives the cosmetic distinction between the
    // first and subsequent failures; dedupe in the banner sink keeps repeat
    // identical messages from flooding the admin UI.
    const streak = this.consecutiveFailures > 1 ? ` (${this.consecutiveFailures} consecutive)` : '';
    // Latched so `getTickBanner` keeps reporting the outage. Without it the
    // next emission tick, at most `emissionInterval` seconds later, overwrites
    // this with the live status line, because data fetched before the outage
    // is still inside the staleness window. The banner then reads green for up
    // to `2 x updateFrequency` on a plugin whose fetches are all failing.
    const message = `Weather update failed${streak}: ${errorMessage}`;
    this.health = { kind: 'fetch-failed', message };
    this.setBanner('error', message);
  }

  /**
   * Enhance weather data with calculated values. windChill (theoretical, from
   * true wind), heatIndex, and dewPoint are already populated by
   * AccuWeatherService.transformWeatherData. Here we add apparent wind, and
   * the apparent wind chill derived from it: wind chill recomputed against the
   * apparent wind speed the vessel actually experiences once its own motion is
   * folded in.
   * @private
   */
  private enhanceWeatherData(
    weatherData: WeatherData,
    vesselData: VesselNavigationData
  ): WeatherData {
    const { apparentWindSpeed, apparentWindAngle } = this.calculateApparentWindData(
      weatherData,
      vesselData
    );

    // Apparent wind chill: the cold a person on deck feels, using the wind the
    // moving vessel makes. Omitted when no apparent wind speed was derived; the
    // mapper then falls back to the theoretical wind chill.
    const apparentWindChill =
      apparentWindSpeed !== undefined
        ? this.windCalculator.calculateWindChill(weatherData.temperature, apparentWindSpeed)
        : undefined;

    return {
      ...weatherData,
      ...(apparentWindSpeed !== undefined && { apparentWindSpeed }),
      ...(apparentWindAngle !== undefined && { apparentWindAngle }),
      ...(apparentWindChill !== undefined && { apparentWindChill }),
    };
  }

  /**
   * Calculate apparent wind speed and angle based on vessel data
   * @private
   */
  private calculateApparentWindData(
    weatherData: WeatherData,
    vesselData: VesselNavigationData
  ): ApparentWind {
    if (isCompleteNavigationData(vesselData)) {
      return this.calculateApparentWindWithCompleteData(weatherData, vesselData);
    }

    return this.calculateApparentWindFallback(weatherData, vesselData);
  }

  /**
   * Calculate apparent wind with complete vessel data. Calls
   * `calculateWindAnalysis` once so the four shared sin/cos terms inside the
   * calculator are computed a single time per update (the per-getter form
   * would invoke them twice).
   * @private
   */
  private calculateApparentWindWithCompleteData(
    weatherData: WeatherData,
    vesselData: VesselNavigationData & {
      readonly speedOverGround: number;
      readonly courseOverGroundTrue: number;
    }
  ): ApparentWind {
    const { speedOverGround, courseOverGroundTrue } = vesselData;

    try {
      const analysis = this.windCalculator.calculateWindAnalysis(
        weatherData.windSpeed,
        speedOverGround,
        courseOverGroundTrue,
        weatherData.windDirection,
        // Bow-relative angle references true heading when available; course
        // is the fallback. The motion vector always uses course.
        vesselData.headingTrue ?? courseOverGroundTrue
      );

      if (!analysis.isValid) {
        // Validation failure inside the calculator: prefer the heading-only
        // fallback over emitting the calculator's degraded defaults.
        this.logger('warn', 'Apparent wind analysis flagged invalid', {
          validationErrors: analysis.validationErrors,
        });
        return this.calculateApparentWindFallback(weatherData, vesselData);
      }

      this.logger('debug', 'Apparent wind calculated', {
        trueWindSpeed: weatherData.windSpeed,
        vesselSpeed: speedOverGround,
        apparentWindSpeed: analysis.apparentWindSpeed,
        apparentWindAngle: analysis.apparentWindAngle,
      });

      return {
        apparentWindSpeed: analysis.apparentWindSpeed,
        apparentWindAngle: analysis.apparentWindAngle,
      };
    } catch (error) {
      this.logger('warn', 'Failed to calculate apparent wind', {
        error: toErrorMessage(error),
      });

      return this.calculateApparentWindFallback(weatherData, vesselData);
    }
  }

  /** Omit apparent wind when the vessel motion vector is incomplete. */
  private calculateApparentWindFallback(
    _weatherData: WeatherData,
    vesselData: VesselNavigationData
  ): ApparentWind {
    if (!vesselData.isComplete) {
      this.logger('debug', 'Cannot calculate apparent wind - incomplete vessel data', {
        hasPosition: !!vesselData.position,
        hasSpeed: typeof vesselData.speedOverGround === 'number',
        hasCourse: typeof vesselData.courseOverGroundTrue === 'number',
        vesselDataAge: vesselData.dataAge,
      });
    }
    return {};
  }
}
