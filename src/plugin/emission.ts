/**
 * Emission tick system for the Virtual Weather Sensors plugin.
 * Drives the keep-alive NMEA2000-compatible delta broadcast on a fixed
 * interval, rebuilding the cached delta only when new weather data arrives.
 */

import {
  type Delta,
  hasValues,
  type Path,
  type PathValue,
  type ServerAPI,
  SKVersion,
} from '@signalk/server-api';
import { PLUGIN } from '../constants/index.js';
import type { NMEA2000PathMapper } from '../mappers/NMEA2000PathMapper.js';
import { isMarineDataEmpty } from '../mappers/OpenMeteoMarineMapper.js';
import type { NotificationEvaluation } from '../notifications/WeatherNotifier.js';
import type { WeatherService } from '../services/WeatherService.js';
import type { PluginConfiguration, WeatherData } from '../types/index.js';
import { msToWholeMinutes, toErrorMessage } from '../utils/conversions.js';
import { buildValuesDelta, pv } from '../utils/skDelta.js';
import { type PluginInstance, setBanner } from './instance.js';

/** Stand-in for a tick with no notifier: nothing to publish and nothing to record. */
const NO_NOTIFICATIONS: NotificationEvaluation = { transitions: [], commit: () => {} };

/**
 * Wire up the interval-based emission timer. Called once per start() cycle.
 * The timer drives `emitWeatherTick` on the configured cadence; emission
 * errors surface to the admin-UI banner so operators see sustained failures
 * rather than a silent green status.
 */
export function setupEnhancedEmissionSystem(
  instance: PluginInstance,
  config: PluginConfiguration,
  app: ServerAPI
): void {
  const emissionInterval = config.emissionInterval * 1000;

  instance.emissionTimer = setInterval(() => {
    try {
      emitWeatherTick(instance, app);
    } catch (error) {
      // Surface to the operator-facing banner, not just the log: a sustained
      // emission failure would otherwise leave a green "Running" status while no
      // data reaches the bus. setBanner dedupes, so a steady failure is one
      // banner write, and the next successful tick overwrites it with live status.
      const errorMessage = toErrorMessage(error);
      instance.logger('error', 'Error in emission timer', { error: errorMessage });
      setBanner(instance, app, 'error', `Emission failed: ${errorMessage}`);
    }
  }, emissionInterval);

  instance.logger('info', 'Emission system configured', {
    intervalSeconds: config.emissionInterval,
  });
}

/**
 * Single emission tick: refreshes the cached delta when weather data has
 * changed, preserves the provider's observation timestamp on rebroadcast, and
 * skips emission entirely when the service reports the upstream data has gone stale.
 * @private
 */
export function emitWeatherTick(instance: PluginInstance, app: ServerAPI): void {
  const weatherService = instance.weatherService;
  if (!weatherService) return;

  // Banner precedence (rejected key, quota pause, missing position, stale
  // data, last fetch failure, then live status) is owned by
  // WeatherService.getTickBanner; this tick just routes the result through the
  // setBanner dedupe, so identical ticks within the same minute are no-ops and
  // only message changes hit the SK API.
  //
  // Pushed BEFORE the no-data short-circuit: a plugin that has never fetched
  // (no GPS fix, a rejected key, a provider that has never answered) would
  // otherwise keep whatever banner start() left while the panel's /api/status,
  // which calls getTickBanner directly, reported something else entirely.
  const banner = weatherService.getTickBanner();
  setBanner(instance, app, banner.kind, banner.message);

  emitWeatherDelta(instance, app, weatherService, banner.stale);
  // The marine layer has its own data, staleness, and meta, so it emits
  // whatever happened to the weather delta above.
  emitMarineTick(instance, app);
}

/**
 * Emit the cached weather values delta, its notification transitions, and its
 * one-shot meta. Returns early, emitting nothing, before the first fetch and
 * while the data is stale.
 * @private
 */
function emitWeatherDelta(
  instance: PluginInstance,
  app: ServerAPI,
  weatherService: WeatherService,
  stale: boolean
): void {
  const weatherData = weatherService.getCurrentWeatherData();
  if (!weatherData || !instance.pathMapper) return;

  // Staleness gates emission, not just the banner: quota exhaustion alone
  // keeps broadcasting cached in-window data on the configured cadence, but
  // every rebroadcast retains the original provider measurement timestamp.
  // The flag rides on the banner because `getTickBanner` already derived it to
  // rank the banner, and re-asking would prune and re-count the rolling quota
  // window a second time on every tick.
  if (stale) {
    markNotificationsStale(instance, app, weatherService);
    return;
  }

  // Only rebuild delta when weather data changes (reference comparison).
  // Notifications are evaluated on the same edge: transitions only fire when
  // the underlying snapshot changes, so re-evaluating on every emission tick
  // would waste CPU on the steady-state case.
  let evaluation: NotificationEvaluation | undefined;
  if (weatherData !== instance.cachedWeatherDataRef) {
    const refreshed = refreshCachedDelta(instance, app, weatherData, instance.pathMapper);
    if (refreshed === null) return;
    evaluation = refreshed;
  }

  if (!instance.cachedDelta) return;

  if (evaluation) recordPublishedPaths(instance, instance.cachedDelta);
  app.handleMessage(PLUGIN.NAME, instance.cachedDelta, SKVersion.v1);

  // The notifier returns PathValues only on transition, so a non-empty list
  // here always represents an entry or exit edge.
  if (evaluation && evaluation.transitions.length > 0) {
    publishNotificationDelta(instance, app, evaluation.transitions);
  }
  // Only now does the notifier record the transitions as published. Anything
  // that threw between `evaluate` and this point would otherwise leave the
  // band believed active with no delta ever having reached the bus, and the
  // entry edge would never re-emit.
  evaluation?.commit();

  // Ship the static meta block once per plugin lifetime, AFTER the first
  // values delta so admin UIs that render units lazily attach them on first
  // paint. The Signal K spec recommends emitting meta only when it changes;
  // this plugin's meta is fully static.
  if (!instance.metaEmitted) {
    app.handleMessage(PLUGIN.NAME, instance.pathMapper.buildMetaDelta(), SKVersion.v1);
    instance.metaEmitted = true;
  }
}

/**
 * Re-emit every active notification band once, with the age of the driving
 * observation appended to its message, when data first goes stale.
 *
 * Emission stops while data is stale, which correctly refuses to clear an
 * active warning on a provider outage, but the latched notification would
 * otherwise sit on the bus with no indication that its driving observation is
 * hours old: only the admin banner says so, and a consumer subscribed to
 * `notifications.environment.*` cannot see the banner. The notifier latches
 * the marker, so this is one delta per stale episode, not one per tick.
 * @private
 */
function markNotificationsStale(
  instance: PluginInstance,
  app: ServerAPI,
  weatherService: WeatherService
): void {
  const notifier = instance.notifier;
  // The latch is checked before the age is read and the label built: a stale
  // episode lasts as long as the provider outage, and `markStale` would throw
  // that work away on every tick after the first.
  if (!notifier?.needsStaleMark()) return;
  const ageMs = weatherService.getDataAgeMs();
  if (ageMs === null) return;

  const marked = notifier.markStale(`data ${msToWholeMinutes(ageMs)} min old`);
  if (marked.length === 0) return;

  publishNotificationDelta(instance, app, marked);
  instance.logger('info', 'Marked active weather notifications as stale', {
    count: marked.length,
  });
}

/**
 * Publish a notification delta under this instance's `$source`. Notifications
 * ride their own delta so consumers walking the values delta never see a
 * `notifications.*` leaf interleaved with measurements; routing every such
 * publish through here keeps the source reference, the untouched timestamp
 * slot, and the SK version identical across the transition and staleness
 * paths, so a consumer sees one coherent notification stream.
 */
export function publishNotificationDelta(
  instance: PluginInstance,
  app: ServerAPI,
  values: PathValue[]
): void {
  app.handleMessage(
    PLUGIN.NAME,
    buildValuesDelta(values, undefined, instance.sourceRef),
    SKVersion.v1
  );
}

/** Remember the paths of a freshly built values delta for {@link clearPublishedValues}. */
function recordPublishedPaths(instance: PluginInstance, delta: Delta): void {
  for (const update of delta.updates) {
    if (!hasValues(update) || update.$source === undefined) continue;
    let paths = instance.publishedPaths.get(update.$source);
    if (!paths) {
      paths = new Set<Path>();
      instance.publishedPaths.set(update.$source, paths);
    }
    for (const { path } of update.values) paths.add(path);
  }
}

/**
 * Send `null` for every value published this start cycle, each under the
 * `$source` that carried it. The server clears a stopped plugin's own source,
 * but these deltas carry a provider's, so without this the last readings would
 * stand as current until the server restarts.
 */
export function clearPublishedValues(instance: PluginInstance, app: ServerAPI): void {
  for (const [sourceRef, paths] of instance.publishedPaths) {
    const values = [...paths].map((path) => pv(path, null));
    app.handleMessage(PLUGIN.NAME, buildValuesDelta(values, undefined, sourceRef), SKVersion.v1);
  }
  instance.publishedPaths.clear();
}

/**
 * Emit the optional marine (sea-state) delta. No-op when the marine layer is
 * disabled, before the first marine fetch, or for an inland point where the
 * model has no data (so the marine meta is never shipped without real data).
 * The cached delta preserves its marine observation timestamp and distinct
 * `$source`, and the meta block ships exactly once.
 * @private
 */
function emitMarineTick(instance: PluginInstance, app: ServerAPI): void {
  const mapper = instance.marinePathMapper;
  if (!mapper) return;

  const marine = instance.weatherService?.getCurrentMarineData();
  if (!marine) return;
  if (instance.weatherService?.isMarineDataStale()) return;

  // Cheap pointer compare first: the steady-state tick (unchanged snapshot)
  // skips the per-field emptiness scan, which only runs on a genuinely new
  // snapshot. An inland point with no usable sea-state pins a null delta so the
  // tick emits nothing (and the marine meta never ships without real data).
  const marineChanged = marine !== instance.cachedMarineDataRef;
  if (marineChanged) {
    instance.cachedMarineDataRef = marine;
    instance.cachedMarineDelta = isMarineDataEmpty(marine)
      ? null
      : mapper.mapToSignalKPaths(marine);
  }
  if (!instance.cachedMarineDelta) return;

  if (marineChanged) recordPublishedPaths(instance, instance.cachedMarineDelta);
  app.handleMessage(PLUGIN.NAME, instance.cachedMarineDelta, SKVersion.v1);

  if (!instance.marineMetaEmitted) {
    app.handleMessage(PLUGIN.NAME, mapper.buildMetaDelta(), SKVersion.v1);
    instance.marineMetaEmitted = true;
  }
}

/**
 * Rebuild the cached values delta from new weather data and run the notifier.
 * Returns the notifier's evaluation, or `null` if mapping failed (in which
 * case the cached delta is cleared and an error banner is published so the
 * caller can short-circuit the tick).
 * @private
 */
function refreshCachedDelta(
  instance: PluginInstance,
  app: ServerAPI,
  weatherData: WeatherData,
  pathMapper: NMEA2000PathMapper
): NotificationEvaluation | null {
  try {
    instance.cachedDelta = pathMapper.mapToSignalKPaths(weatherData);
    instance.cachedWeatherDataRef = weatherData;
    return instance.notifier?.evaluate(weatherData) ?? NO_NOTIFICATIONS;
  } catch (error) {
    // Mapper failure: drop the cached delta so we stop emitting invalid data.
    // Pin cachedWeatherDataRef to this snapshot so the emission tick's ref-equality
    // guard skips re-mapping (and re-logging) the same failing data every tick;
    // the next fetch yields a new snapshot that re-attempts the mapping.
    const errorMessage = toErrorMessage(error);
    instance.logger('error', 'Mapping weather data to Signal K paths failed', {
      error: errorMessage,
    });
    instance.cachedDelta = null;
    instance.cachedWeatherDataRef = weatherData;
    setBanner(instance, app, 'error', `Weather mapping failed: ${errorMessage}`);
    return null;
  }
}
