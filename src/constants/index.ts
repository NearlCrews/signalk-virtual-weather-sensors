/**
 * Application constants for signalk-virtual-weather-sensors plugin
 * Centralized configuration values and NMEA2000 specifications
 */

import {
  CONFIG_DEFAULTS,
  DEFAULT_NOTIFICATIONS,
  PLUGIN_DISPLAY_NAME,
  PLUGIN_NAME,
  QUOTA_WARN_RATIO,
} from './notifications-shared.js';

// Only the names utils/validation.ts consumes through this module are
// re-exported. Everything else in notifications-shared.ts is imported
// directly from there (the panel, the schema, and the runtime all do), so a
// wider re-export surface here would only invite drift.
export {
  CONFIG_DEFAULTS,
  resolveWeatherProvider,
  WEATHER_PROVIDER_IDS,
  type WeatherProviderId,
} from './notifications-shared.js';

/**
 * Fixed reference point used by the admin-UI panel's `/api/test-key`
 * endpoint to probe a candidate AccuWeather key with one location-search
 * call. Greenwich Royal Observatory is an arbitrary, well-defined coordinate;
 * the test does not depend on a live vessel GPS fix.
 */
export const TEST_KEY_LOCATION = { latitude: 51.4779, longitude: 0.0015 } as const;

// ===============================
// Plugin Metadata
// ===============================

const PLUGIN_VERSION = process.env.PKG_VERSION || '1.0.0';
const PLUGIN_USER_AGENT = `${PLUGIN_NAME}/${PLUGIN_VERSION}`;

/** Plugin identification and versioning */
export const PLUGIN = {
  NAME: PLUGIN_NAME,
  DISPLAY_NAME: PLUGIN_DISPLAY_NAME,
  DESCRIPTION:
    'Signal K plugin providing comprehensive weather data with NMEA2000-compatible environmental measurements',
  VERSION: PLUGIN_VERSION,
  /** Plain `name/version` User-Agent for upstreams that ask for no contact. */
  USER_AGENT: PLUGIN_USER_AGENT,
  /**
   * Identifying User-Agent required by Met.no and NWS terms of service.
   * Both APIs require a contact URL or email address in the User-Agent header.
   * See https://api.met.no/doc/TermsOfService
   */
  CONTACT_USER_AGENT: `${PLUGIN_USER_AGENT} (+https://github.com/NearlCrews/signalk-virtual-weather-sensors)`,
  STATUS: {
    RUNNING: 'Running',
    /**
     * Banner prefix once 24h API usage crosses `API_QUOTA.WARN_RATIO`.
     * `QUOTA_WARN_PERCENT_PLACEHOLDER` is filled in by
     * `WeatherService.formatQuotaWarnPrefix`, beside the other banner
     * formatters, so this table holds only values.
     */
    RUNNING_QUOTA_WARN_TEMPLATE: 'Running [quota {percent}% used]',
    STOPPED: 'Stopped',
    /**
     * Banner while the plugin has a usable configuration but no usable
     * `navigation.position`, so no weather fetch can be attempted. The
     * troubleshooting guide is keyed on this exact string.
     */
    WAITING_FOR_POSITION: 'Waiting for GPS position',
  },
  /** Delay before first weather fetch after start, in ms */
  INITIAL_UPDATE_DELAY_MS: 5000,
  /**
   * How often to look for a position again after a fetch was skipped for want
   * of one, in ms. The check only reads the local data model, so it can run far
   * more often than the fetch cadence without spending any provider request.
   */
  POSITION_RETRY_INTERVAL_MS: 10_000,
  /**
   * Multiplier on `updateFrequency` (minutes) used to decide when emitted
   * weather data has gone stale. At the default 30-minute fetch cadence,
   * data older than 60 minutes trips the stale-data error.
   */
  STALENESS_FACTOR: 2,
} as const;

// ===============================
// Default Configuration Values
// ===============================

/**
 * Default plugin configuration settings. Numeric defaults and bounds live in
 * `notifications-shared.ts` (`CONFIG_DEFAULTS`) so the rjsf schema, the
 * runtime sanitizer, and the federated JSX panel cannot drift.
 *
 * INVARIANT: a stationary vessel spends `1440 / UPDATE_FREQUENCY` current-
 * conditions calls per day plus one location lookup per
 * `LOCATION_CACHE_TIMEOUT`. If that sum reaches `DAILY_API_QUOTA` the plugin
 * will exhaust the quota inside a rolling 24h window and pause fetches. At the
 * defaults that is at most 48 plus 1, inside the cap of 50; the fetch timer's
 * jitter only lengthens the interval, so the count cannot exceed 48.
 */
export const DEFAULT_CONFIG = {
  UPDATE_FREQUENCY: CONFIG_DEFAULTS.UPDATE_FREQUENCY, // minutes
  EMISSION_INTERVAL: CONFIG_DEFAULTS.EMISSION_INTERVAL, // seconds
  DAILY_API_QUOTA: CONFIG_DEFAULTS.DAILY_API_QUOTA,
  /**
   * Seconds an AccuWeather location key stays cached (24 hours). A location
   * key names a city-scale area rather than a point, so refreshing it once a
   * day costs a stationary vessel one lookup per day instead of one per hour.
   */
  LOCATION_CACHE_TIMEOUT: 24 * 60 * 60,
  REQUEST_TIMEOUT: 10000, // milliseconds
  RETRY_ATTEMPTS: 3,
  RETRY_DELAY: 1000, // milliseconds
  /**
   * Severe-weather notifications are opt-in (master off by default) so the
   * existing measurement-only behavior is preserved on upgrade. The per-
   * category toggles default to true so a single flip of `enabled` lights up
   * the full set; operators can untick individual categories from the admin UI.
   * Values come from notifications-shared.ts so the federated panel and the
   * rjsf schema agree on the canonical defaults.
   */
  NOTIFICATIONS: {
    ENABLED: DEFAULT_NOTIFICATIONS.enabled,
    WIND: DEFAULT_NOTIFICATIONS.wind,
    VISIBILITY: DEFAULT_NOTIFICATIONS.visibility,
    HEAT: DEFAULT_NOTIFICATIONS.heat,
    COLD: DEFAULT_NOTIFICATIONS.cold,
    WEATHER: DEFAULT_NOTIFICATIONS.weather,
  },
} as const;

/**
 * Quota usage thresholds (as ratios of `dailyApiQuota`). Crossing
 * `WARN_RATIO` switches the status banner into a warning prefix; reaching
 * `EXHAUST_RATIO` trips a setPluginError and pauses fetches until the rolling
 * 24h window drops below the cap.
 */
export const API_QUOTA = {
  WARN_RATIO: QUOTA_WARN_RATIO,
  EXHAUST_RATIO: 1.0,
} as const;

// ===============================
// Signal K Path Constants
// ===============================

/**
 * Notification paths the plugin emits under SK 1.8.2 `notifications.environment.*`.
 *
 * Each path tracks a single hazard band. Distinct paths (rather than one path
 * whose state ladder rises and falls) keep Garmin and other consumers that
 * cache by path+id from collapsing transitions into one another. The
 * WeatherNotifier state machine emits a delta only when a band's active flag
 * flips, sending `state: 'normal'` on exit so plotters clear the alert.
 */
export const NOTIFICATION_PATHS = {
  WIND_GALE: 'notifications.environment.wind.gale',
  WIND_STORM: 'notifications.environment.wind.storm',
  WIND_HURRICANE: 'notifications.environment.wind.hurricane',
  VISIBILITY_LOW: 'notifications.environment.visibility.low',
  VISIBILITY_VERY_LOW: 'notifications.environment.visibility.veryLow',
  HEAT_CAUTION: 'notifications.environment.heat.caution',
  HEAT_HIGH: 'notifications.environment.heat.high',
  HEAT_EXTREME: 'notifications.environment.heat.extreme',
  COLD_CAUTION: 'notifications.environment.cold.caution',
  COLD_EXTREME: 'notifications.environment.cold.extreme',
  WEATHER_SEVERE: 'notifications.environment.weather.severe',
} as const;

/**
 * Hazard thresholds used by the notification state machine. Comparison
 * direction differs by category:
 *   Wind / heat:        `>= threshold` activates (ascending bands enter as
 *                       the reading rises). The threshold value itself is
 *                       inside the band.
 *   Visibility / cold:  `< threshold` activates (descending bands enter as
 *                       the reading falls). The threshold value itself is
 *                       just outside the band (the first safe value), not
 *                       inside it: visibility of exactly 1852 m does NOT
 *                       trip VISIBILITY_LOW; wind chill of exactly 273.15 K
 *                       does NOT trip COLD_CAUTION.
 *
 *   Wind:        Beaufort entry per WMO classification (8 gale, 10 storm, 12 hurricane).
 *   Visibility:  plugin restricted-visibility threshold (1 nm = 1852 m); very-low at 0.5 nm.
 *   Heat:        wet-bulb globe temperature heat stress index (see calculateHeatStressIndex).
 *   Cold:        wind chill in Kelvin (0 C caution, -20 C extreme).
 */
export const NOTIFICATION_THRESHOLDS = {
  WIND: {
    GALE_BEAUFORT: 8,
    STORM_BEAUFORT: 10,
    HURRICANE_BEAUFORT: 12,
  },
  VISIBILITY: {
    LOW_M: 1852,
    VERY_LOW_M: 926,
  },
  HEAT_STRESS: {
    CAUTION_INDEX: 2,
    HIGH_INDEX: 3,
    EXTREME_INDEX: 4,
  },
  COLD: {
    CAUTION_K: 273.15,
    EXTREME_K: 253.15,
  },
} as const;

/**
 * Signal K paths emitted by this plugin. See
 * https://signalk.org/specification/1.8.2/doc/vesselsBranch.html for canonical
 * vocabulary.
 *
 * ENVIRONMENT.OUTSIDE and ENVIRONMENT.WIND hold ONLY 1.8.2-vocabulary leaves.
 * Anything not in the 1.8.2 vocabulary lives under ENVIRONMENT.WEATHER so the
 * plugin never squats an object node on a canonical container that the spec
 * defines as leaf-only. Provenance stays in `$source`, not in the path.
 */
export const SIGNALK_PATHS = {
  ENVIRONMENT: {
    OUTSIDE: {
      TEMPERATURE: 'environment.outside.temperature',
      PRESSURE: 'environment.outside.pressure',
      RELATIVE_HUMIDITY: 'environment.outside.relativeHumidity',
      DEW_POINT_TEMPERATURE: 'environment.outside.dewPointTemperature',
      APPARENT_WIND_CHILL_TEMPERATURE: 'environment.outside.apparentWindChillTemperature',
      THEORETICAL_WIND_CHILL_TEMPERATURE: 'environment.outside.theoreticalWindChillTemperature',
      HEAT_INDEX_TEMPERATURE: 'environment.outside.heatIndexTemperature',
      AIR_DENSITY: 'environment.outside.airDensity',
    },

    // AccuWeather wind is ground-referenced; speedTrue (water-referenced)
    // would clobber a real anemometer feed on a moving vessel.
    WIND: {
      SPEED_OVER_GROUND: 'environment.wind.speedOverGround',
      DIRECTION_TRUE: 'environment.wind.directionTrue',
    },

    /**
     * Producer-namespaced branch for everything outside the 1.8.2 vocabulary.
     * Keeps non-spec leaves off `environment.outside` and `environment.wind`
     * so consumers walking those canonical containers see only spec leaves.
     */
    WEATHER: {
      APPARENT_TEMPERATURE: 'environment.weather.apparentTemperature',
      REAL_FEEL: 'environment.weather.realFeel',
      REAL_FEEL_SHADE: 'environment.weather.realFeelShade',
      WET_BULB_TEMPERATURE: 'environment.weather.wetBulbTemperature',
      WET_BULB_GLOBE_TEMPERATURE: 'environment.weather.wetBulbGlobeTemperature',
      ABSOLUTE_HUMIDITY: 'environment.weather.absoluteHumidity',
      UV_INDEX: 'environment.weather.uvIndex',
      VISIBILITY: 'environment.weather.visibility',
      CLOUD_COVER: 'environment.weather.cloudCover',
      CLOUD_CEILING: 'environment.weather.cloudCeiling',
      PRECIPITATION_LAST_HOUR: 'environment.weather.precipitationLastHour',
      TEMPERATURE_DEPARTURE_24H: 'environment.weather.temperatureDeparture24h',
      SPEED_GUST: 'environment.weather.speedGust',
      GUST_FACTOR: 'environment.weather.gustFactor',
      BEAUFORT_SCALE: 'environment.weather.beaufortScale',
      HEAT_STRESS_INDEX: 'environment.weather.heatStressIndex',
      WIND_SPEED_APPARENT: 'environment.weather.windSpeedApparent',
      WIND_ANGLE_APPARENT: 'environment.weather.windAngleApparent',
      DESCRIPTION: 'environment.weather.description',
      PRESSURE_CHANGE_3H: 'environment.weather.pressureChange3h',
      PRESSURE_TENDENCY: 'environment.weather.pressureTendency',
      PRECIPITATION_TYPE: 'environment.weather.precipitationType',
      VISIBILITY_OBSTRUCTION: 'environment.weather.visibilityObstruction',
    },

    /**
     * Sea-state leaves from the optional Open-Meteo Marine layer. `temperature`
     * is the canonical `environment.water.temperature` leaf (K); the wave and
     * swell sub-paths are producer-namespaced extensions under the canonical
     * `environment.water` container (the 1.8.2 vocabulary defines only
     * `temperature` and `salinity` there, and the container is not leaf-only, so
     * nesting `waves.*` / `swell.*` is schema-permissible and not a squat).
     */
    WATER: {
      TEMPERATURE: 'environment.water.temperature',
      WAVE_SIGNIFICANT_HEIGHT: 'environment.water.waves.significantHeight',
      WAVE_PERIOD: 'environment.water.waves.period',
      WAVE_DIRECTION: 'environment.water.waves.direction',
      WIND_WAVE_HEIGHT: 'environment.water.waves.windWaveHeight',
      SWELL_HEIGHT: 'environment.water.swell.height',
      SWELL_PERIOD: 'environment.water.swell.period',
      SWELL_DIRECTION: 'environment.water.swell.direction',
    },

    /**
     * Canonical surface-current node. Per the 1.8.2 schema `environment.current`
     * is a single OBJECT node carrying `drift` (m/s) and `setTrue` (rad), not
     * dotted leaf paths. Sourced from the marine model, so it is `$source`-tagged
     * distinctly and yields to a real current sensor under source priorities.
     */
    CURRENT: 'environment.current',
  },

  /**
   * Signal K paths this plugin READS from the vessel's `self` context via
   * `app.getSelfPath`. Centralized so a typo in any input path becomes a
   * type error instead of a silent runtime undefined.
   */
  NAVIGATION: {
    POSITION: 'navigation.position',
    SPEED_OVER_GROUND: 'navigation.speedOverGround',
    COURSE_OVER_GROUND_TRUE: 'navigation.courseOverGroundTrue',
    COURSE_OVER_GROUND_MAGNETIC: 'navigation.courseOverGroundMagnetic',
    HEADING_TRUE: 'navigation.headingTrue',
    HEADING_MAGNETIC: 'navigation.headingMagnetic',
    MAGNETIC_VARIATION: 'navigation.magneticVariation',
  },
} as const;

// ===============================
// Unit Conversion Constants
// ===============================

/** Physical constants and conversion factors */
export const UNITS = {
  /** Temperature conversions. Pure data: the Fahrenheit converters are behavior and live in conversions.ts. */
  TEMPERATURE: {
    CELSIUS_TO_KELVIN: 273.15,
  },

  /** Pressure conversions */
  PRESSURE: {
    MILLIBAR_TO_PASCAL: 100,
  },

  /** Wind speed conversions */
  WIND_SPEED: {
    KMH_TO_MS: 1 / 3.6,
  },

  /** Angular conversions */
  ANGLE: {
    DEGREES_TO_RADIANS: Math.PI / 180,
    RADIANS_TO_DEGREES: 180 / Math.PI,
  },

  /** Precipitation conversions: Signal K uses meters for depth. */
  PRECIPITATION: {
    /** Millimeters to meters (depth). */
    MM_TO_M: 1 / 1000,
  },

  /** Length conversions. */
  LENGTH: {
    /** Kilometers to meters. */
    KM_TO_M: 1000,
  },
} as const;

/**
 * August-Roche-Magnus formula coefficients used by
 * `conversions.calculateSaturationVaporPressure`.
 * See https://en.wikipedia.org/wiki/Arden_Buck_equation for variant context.
 */
export const MAGNUS = {
  /** Multiplier on temperature in the exponent (dimensionless). */
  A: 17.625,
  /** Offset on temperature in the exponent (degrees Celsius). */
  B: 243.04,
  /** Saturation pressure at 0°C in hPa. */
  C: 6.1094,
} as const;

// ===============================
// AccuWeather API Constants
// ===============================

/**
 * Decimal places of latitude and longitude that key a coarse provider cache
 * cell. Two decimals is a cell of about 1.1 km, far smaller than the area a
 * provider's own location resolution covers, so a vessel swinging at anchor or
 * drifting in a marina keeps hitting the same cache entry and a vessel underway
 * spends one upstream lookup per new cell rather than one per fetch. Every
 * coarse cache key in the plugin rounds to this, through `toCoordKey`.
 */
export const COORD_CACHE_CELL_DECIMALS = 2;

/** Token `PLUGIN.STATUS.RUNNING_QUOTA_WARN_TEMPLATE` substitutes the live figure for. */
export const QUOTA_WARN_PERCENT_PLACEHOLDER = '{percent}';

/** AccuWeather API configuration and endpoints */
export const ACCUWEATHER = {
  BASE_URL: 'https://dataservice.accuweather.com',
  ENDPOINTS: {
    LOCATION_SEARCH: '/locations/v1/cities/geoposition/search',
    CURRENT_CONDITIONS: '/currentconditions/v1',
    FORECAST_HOURLY_12HOUR: '/forecasts/v1/hourly/12hour',
    FORECAST_DAILY_5DAY: '/forecasts/v1/daily/5day',
  },
  DEFAULT_LANGUAGE: 'en-us',
  /** Decimal places of latitude and longitude that key the location cache. */
  LOCATION_CACHE_KEY_DECIMALS: COORD_CACHE_CELL_DECIMALS,
  /** Maximum length for descriptive strings copied verbatim from API responses into Signal K deltas */
  MAX_DESCRIPTION_LENGTH: 128,
  /** Maximum length for short labels copied verbatim from API responses (e.g. observation timestamps). */
  MAX_LABEL_LENGTH: 64,
} as const;

/**
 * Length ceilings for the free text a regional alert feed supplies.
 *
 * An NWS `description` routinely runs to several kilobytes, and the only other
 * ceiling in the path is the 1 MiB whole-body cap in `readBoundedJson`, so an
 * unbounded field would reach the v2 warnings payload verbatim. Every other
 * externally-sourced string in the plugin is bounded and control-stripped the
 * same way (`capExternalString`); these are the limits at which a warning still
 * renders on a dashboard. `details` keeps a full marine narrative plus its
 * instruction; `type` and `source` are short labels.
 */
export const WARNINGS = {
  MAX_DETAILS_LENGTH: 512,
  MAX_LABEL_LENGTH: 64,
} as const;

/**
 * Observation age past which weather data counts as stale when the provider
 * declares no `maxObservationAgeMs` of its own, and the age the merged and
 * marine paths use.
 */
export const DEFAULT_MAX_OBSERVATION_AGE_MS = 3 * 60 * 60 * 1000;

/**
 * On-demand forecast cache lifetimes. The Weather API is pull-based: a consumer
 * (a dashboard) hits the provider whenever it wants, independent of the plugin's
 * own fetch timer, so forecast responses are cached by location and type to keep
 * a polling client from exhausting the free 50/day key. Hourly data refreshes
 * about hourly upstream and daily data a few times per day, so a 30-minute and a
 * 3-hour floor stay fresh enough for a glance while spending almost no calls.
 */
export const FORECAST_CACHE = {
  HOURLY_TTL_MS: 30 * 60 * 1000,
  DAILY_TTL_MS: 3 * 60 * 60 * 1000,
  // Current conditions update roughly hourly upstream; a 10-minute floor keeps a
  // polling observations consumer from spending a call per request per position.
  OBSERVATION_TTL_MS: 10 * 60 * 1000,
} as const;

// ===============================
// Data Validation Constants
// ===============================

/**
 * Lowest plausible Earth sea-level atmospheric pressure in Pascals (800 mbar):
 * a reading below this is non-physical from any real barometer. Shared by the
 * NMEA2000 clamp floor and the validation floor so the one physical limit is
 * stated once; the two MAX bounds differ by design (NMEA2000 allows extreme highs).
 */
const PRESSURE_MIN_PA = 80000;

/**
 * Sanitization ranges used by sanitizeForNMEA2000 to clamp before emission.
 *
 * Temperature is deliberately absent: the sanitizer bounds temperatures with
 * `VALIDATION_LIMITS.TEMPERATURE` (-100 C to +100 C) instead, because the
 * -40 C to +85 C figure that used to live here is a sensor operating envelope
 * rather than a wire limit and clamped real high-latitude wind chills.
 */
export const NMEA2000_LIMITS = {
  /** Atmospheric pressure range in Pascals (MAX raised above VALIDATION_LIMITS to allow extreme weather) */
  PRESSURE_PA: { MIN: PRESSURE_MIN_PA, MAX: 120000 },
  /** Maximum wind speed in m/s (200 knots, NMEA2000 max) */
  WIND_SPEED_MAX_MS: 102.3,
} as const;

/** UV Index reasonable range for sanity warnings */
export const UV_INDEX_LIMITS = { MIN: 0, MAX: 15 } as const;

/** Visibility range in meters for sanity warnings */
export const VISIBILITY_LIMITS_M = { MIN: 0, MAX: 50000 } as const;

/** Beaufort scale range */
export const BEAUFORT_LIMITS = { MIN: 0, MAX: 12 } as const;

/** Cloud ceiling cap: above the tropopause is garbage. */
export const CLOUD_CEILING_LIMITS_M = { MIN: 0, MAX: 20000 } as const;

/**
 * Precipitation cap in raw AccuWeather units (mm of past-hour accumulation).
 * The mapper converts to Signal K SI (m) downstream. 1000 caps a poisoned
 * API response without rejecting any plausible meteorological event.
 */
export const PRECIPITATION_LIMITS = {
  HOURLY_MM_MAX: 1000,
} as const;

/** Heat-stress index: 0 low to 4 extreme. */
export const HEAT_STRESS_INDEX_LIMITS = { MIN: 0, MAX: 4 } as const;

/** Pressure tendency: -1 falling, 0 steady, +1 rising. */
export const PRESSURE_TENDENCY_LIMITS = { MIN: -1, MAX: 1 } as const;

/** Data validation ranges and limits */
export const VALIDATION_LIMITS = {
  TEMPERATURE: {
    MIN: 173.15, // -100°C in Kelvin
    MAX: 373.15, // 100°C in Kelvin
  },

  PRESSURE: {
    MIN: PRESSURE_MIN_PA, // 800 mbar in Pascals
    MAX: 108000, // 1080 mbar in Pascals
  },

  HUMIDITY: {
    MIN: 0,
    MAX: 1, // 0-1 ratio per Signal K spec
  },

  WIND_SPEED: {
    MIN: 0,
    MAX: 150, // m/s (extreme hurricane speeds)
  },

  WIND_DIRECTION: {
    MIN: 0,
    MAX: 2 * Math.PI, // 0-360° in radians
  },

  COORDINATES: {
    LATITUDE: {
      MIN: -90,
      MAX: 90,
    },
    LONGITUDE: {
      MIN: -180,
      MAX: 180,
    },
  },

  /** Vessel speed validation (m/s) - 100 m/s ≈ 200 knots (extreme but possible) */
  VESSEL_SPEED: {
    MIN: 0,
    MAX: 100,
  },

  /**
   * Age threshold (seconds) for the motion vector: speed over ground, course
   * over ground, heading, and magnetic variation. These feed the apparent-wind
   * composition, where a 30-second-old value is already misleading on a moving
   * vessel.
   */
  MAX_DATA_AGE: 30,
  /**
   * Age threshold (seconds) for `navigation.position`, deliberately far looser
   * than `MAX_DATA_AGE`.
   *
   * Position here only selects a weather grid cell, and the plugin refetches
   * every 30 minutes by default. At 12 knots a 10-minute-old fix is about 2 nm
   * out, well inside any provider's cell. Holding position to the 30-second
   * motion-vector budget meant any source publishing less often than that (a
   * hand-written `baseDeltas.json` harbour position, a low-rate AIS-only feed)
   * left the plugin permanently unable to fetch, reporting "Waiting for GPS
   * position" with a valid fix on the bus.
   */
  MAX_POSITION_AGE: 30 * 60,
} as const;

// ===============================
// Error and Logging Constants
// ===============================

/** Structured error codes and messages */
export const ERROR_CODES = {
  CONFIGURATION: {
    INVALID_API_KEY: 'INVALID_API_KEY',
    INVALID_CONFIGURATION: 'INVALID_CONFIGURATION',
    INVALID_COORDINATES: 'INVALID_COORDINATES',
  },

  NETWORK: {
    API_TIMEOUT: 'API_TIMEOUT',
    API_RATE_LIMIT: 'API_RATE_LIMIT',
    API_UNAUTHORIZED: 'API_UNAUTHORIZED',
    API_FORBIDDEN: 'API_FORBIDDEN',
    API_INVALID_RESPONSE: 'API_INVALID_RESPONSE',
    RESPONSE_TOO_LARGE: 'RESPONSE_TOO_LARGE',
    NETWORK_ERROR: 'NETWORK_ERROR',
  },

  DATA: {
    INVALID_WEATHER_DATA: 'INVALID_WEATHER_DATA',
  },

  SYSTEM: {
    PLUGIN_START_FAILED: 'PLUGIN_START_FAILED',
    PLUGIN_STOP_FAILED: 'PLUGIN_STOP_FAILED',
  },
} as const;

// ===============================
// Performance and Timing Constants
// ===============================

/** Maximum allowed weather-update processing time in ms before logging a slow-update warning. */
export const PERFORMANCE = {
  MAX_PROCESSING_TIME: {
    WEATHER_UPDATE: 5000,
  },
} as const;
