/**
 * Shared plugin instance state and the banner-dedupe helper.
 * Kept in a neutral module so the lifecycle entry (index.ts) and future
 * extracted feature modules can all import one-way without creating a cycle.
 */

import type { Delta, Path, ServerAPI, SourceRef } from '@signalk/server-api';
import type { MarinePathMapper } from '../mappers/MarinePathMapper.js';
import type { NMEA2000PathMapper } from '../mappers/NMEA2000PathMapper.js';
import type { Advisories } from '../notifications/Advisories.js';
import type { WeatherNotifier } from '../notifications/WeatherNotifier.js';
import type { RollingRequestWindow } from '../services/quota/RollingRequestWindow.js';
import type { WeatherProviderAdapter } from '../services/WeatherProviderAdapter.js';
import type { WeatherService } from '../services/WeatherService.js';
import type { Logger, MarineData, PluginState, WeatherData } from '../types/index.js';

/** Distinguishes a banner string pushed via setPluginStatus from one pushed via setPluginError. */
export type BannerKind = 'status' | 'error';

/** Keep upstream error text from flooding the Signal K admin status area. */
const MAX_BANNER_LENGTH = 512;

/**
 * Plugin instance state
 */
export interface PluginInstance {
  readonly getRequestWindow: () => RollingRequestWindow;
  dailyApiQuota: number;
  weatherService: WeatherService | null;
  weatherProviderAdapter: WeatherProviderAdapter | null;
  lifecycleController: AbortController | null;
  pathMapper: NMEA2000PathMapper | null;
  /** Null unless the optional marine layer is enabled. */
  marinePathMapper: MarinePathMapper | null;
  /** Cached marine values delta, rebuilt only when the marine snapshot changes. */
  cachedMarineDelta: Delta | null;
  cachedMarineDataRef: MarineData | null;
  /** True once the one-shot marine meta delta has been shipped. */
  marineMetaEmitted: boolean;
  /** Null when notifications are disabled or the plugin is stopped. */
  advisories?: Advisories | undefined;
  notifier: WeatherNotifier | null;
  emissionTimer: NodeJS.Timeout | null;
  state: PluginState;
  startTime: Date | null;
  logger: Logger;
  /** Retained until a successful tick, including across repeated mapping failures. */
  emissionError: string | null;
  /** Currently published value paths, per `$source`, so stopping can clear them. */
  publishedPaths: Map<SourceRef, Set<Path>>;
  /** Cached delta to avoid rebuilding on every emission tick */
  cachedDelta: Delta | null;
  cachedWeatherDataRef: WeatherData | null;
  /** True once the one-shot meta delta has been shipped to the server. */
  metaEmitted: boolean;
  /** True once app.registerWeatherProvider has been called this start cycle. */
  weatherProviderRegistered: boolean;
  /** `$source` of the active provider, stamped on notification and re-broadcast deltas. */
  sourceRef: SourceRef;
  /**
   * Last banner handed to `setBanner`, as the caller wrote it. Used to dedupe
   * identical setPluginStatus / setPluginError calls so a flapping API doesn't
   * oscillate the banner every emission tick. The RAW message is the dedupe key
   * so a steady-state tick compares two strings and skips redaction and
   * truncation entirely; `redacted` is what actually reached the server.
   * Reset on stop().
   */
  lastBanner: { kind: BannerKind; message: string; redacted: string } | null;
}

/**
 * Single entry point for every admin-UI banner push. Dedupes consecutive
 * identical (kind, message) pairs so a flapping API or a steady-state quota
 * pause doesn't oscillate the banner every 5 seconds.
 *
 * The dedupe key carries the kind as well as the message because the server
 * does NOT keep two bands: signalk-server routes both `setPluginStatus` and
 * `setPluginError` through one `doSetProviderStatus` call that overwrites the
 * same `message` and `type` record (verified against 2.27.0), so the last
 * write wins and only `status.lastError`, which the admin banner does not
 * render, retains the previous error. Anything that must stay visible has to
 * be re-asserted on every tick; that is `WeatherService.getTickBanner`'s job.
 * @private
 */
export function setBanner(
  instance: PluginInstance,
  app: ServerAPI,
  kind: BannerKind,
  message: string
): void {
  // Dedupe on the raw pair first: redaction runs a regex pass per registered
  // secret and the truncation allocates, and in steady state every tick would
  // throw that work away on the comparison below.
  const last = instance.lastBanner;
  if (last !== null && last.kind === kind && last.message === message) {
    return;
  }
  const safeMessage = safeBanner(instance, message);
  if (last !== null && last.kind === kind && last.redacted === safeMessage) {
    instance.lastBanner = { kind, message, redacted: safeMessage };
    return;
  }
  if (kind === 'status') {
    app.setPluginStatus(safeMessage);
  } else {
    app.setPluginError(safeMessage);
  }
  instance.lastBanner = { kind, message, redacted: safeMessage };
}

/** Apply the same redaction and length limit to the panel and server status. */
export function safeBanner(instance: PluginInstance, message: string): string {
  const redacted = instance.logger.redact?.(message) ?? message;
  return redacted.length > MAX_BANNER_LENGTH
    ? `${redacted.slice(0, MAX_BANNER_LENGTH - 3)}...`
    : redacted;
}
