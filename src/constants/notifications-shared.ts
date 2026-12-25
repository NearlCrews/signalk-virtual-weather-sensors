/**
 * Shared labels, plugin identity, configuration defaults, and validation
 * constants consumed by BOTH the TypeScript plugin runtime (src/index.ts
 * schema, src/constants/index.ts defaults, src/utils/validation.ts) AND the
 * federated config panel (src/configpanel/). Single source of truth so the
 * panel and the rjsf fallback form cannot drift on label wording, numeric
 * defaults, or key validation bounds.
 *
 * Lives in plain TypeScript: the panel's webpack build resolves it through
 * esbuild-loader plus the `extensionAlias` mapping of `.js` specifiers onto
 * `.ts` sources, and the Node runtime build (esbuild, tsc) compiles it like
 * any other module.
 *
 * Property declaration order in NOTIFICATION_LABELS doubles as the rendering
 * order in the panel's toggle list and SHOULD match the property order in the
 * JSON schema's `notifications.properties` so the rjsf fallback shows the
 * same order as the federated panel.
 */

/** npm package name, plugin id, and the panel API route prefix segment. */
export const PLUGIN_NAME = 'signalk-virtual-weather-sensors';

/** Human-readable plugin name shown in the admin UI and the panel header. */
export const PLUGIN_DISPLAY_NAME = 'Virtual Weather Sensors';

export const NOTIFICATION_LABELS = Object.freeze({
  wind: 'Wind alerts (gale / storm / hurricane)',
  visibility: 'Reduced-visibility alerts',
  heat: 'Heat-stress alerts',
  cold: 'Cold-exposure alerts',
  weather: 'Severe-condition alerts (thunderstorm / ice / freezing rain)',
});

/** The five per-band toggle keys, in NOTIFICATION_LABELS declaration order. */
export type NotificationBandKey = keyof typeof NOTIFICATION_LABELS;

/**
 * Band keys as a list, for call sites that count or iterate the bands (the
 * panel's "N of M bands" summary, the toggle list) without hardcoding five.
 */
export const NOTIFICATION_BAND_KEYS = Object.freeze(
  Object.keys(NOTIFICATION_LABELS) as NotificationBandKey[]
);

/** Master-toggle wording, shared by the rjsf schema title and the panel label. */
export const NOTIFICATION_MASTER_LABEL = 'Enable severe-weather notifications';

export const DEFAULT_NOTIFICATIONS = Object.freeze({
  enabled: false,
  wind: true,
  visibility: true,
  heat: true,
  cold: true,
  weather: true,
});

/**
 * Numeric config defaults and bounds shared by the rjsf schema, the runtime
 * sanitizer, and the federated panel. Single source of truth: the panel and
 * the TS runtime cannot drift on the default fetch cadence, broadcast cadence,
 * or quota cap.
 */
export const CONFIG_DEFAULTS = Object.freeze({
  UPDATE_FREQUENCY_MIN: 1,
  UPDATE_FREQUENCY_MAX: 60,
  UPDATE_FREQUENCY: 30,
  EMISSION_INTERVAL_MIN: 1,
  EMISSION_INTERVAL_MAX: 60,
  EMISSION_INTERVAL: 5,
  DAILY_API_QUOTA_MIN: 0,
  DAILY_API_QUOTA_MAX: 1000,
  DAILY_API_QUOTA: 50,
});

/**
 * 24h quota usage ratio that flips the status banner into its warning prefix.
 * Shared so the runtime banner (`API_QUOTA.WARN_RATIO`, the warning prefix
 * text) and the panel's help prose derive the same percentage.
 */
export const QUOTA_WARN_RATIO = 0.9;

/**
 * Selectable weather source. `open-meteo` is keyless, global, and the default
 * for new installs; `accuweather` requires an API key and supplies exclusive
 * fields (RealFeel, plain-language text, pressure tendency, precipitation type);
 * `met-no` is keyless, global, and provides Nordic and European alerts.
 */
export type WeatherProviderId = 'open-meteo' | 'accuweather' | 'met-no';

/** Valid provider ids, in panel display order (keyless default first). */
export const WEATHER_PROVIDER_IDS: ReadonlyArray<WeatherProviderId> = Object.freeze([
  'open-meteo',
  'accuweather',
  'met-no',
]);

/** Default provider for a fresh install: keyless so the plugin works out of the box. */
export const DEFAULT_WEATHER_PROVIDER: WeatherProviderId = 'open-meteo';

/** Narrow an unknown value to a known provider id (used by the config resolvers). */
function isKnownProviderId(value: unknown): value is WeatherProviderId {
  return (
    typeof value === 'string' && (WEATHER_PROVIDER_IDS as ReadonlyArray<string>).includes(value)
  );
}

/** Panel and schema labels for the provider picker. */
export const WEATHER_PROVIDER_LABELS: Readonly<Record<WeatherProviderId, string>> = Object.freeze({
  'open-meteo': 'Open-Meteo (free, no API key, global)',
  accuweather: 'AccuWeather (requires an API key)',
  'met-no': 'Met.no (free, no API key, global; Nordic and European alerts)',
});

/**
 * Bare provider names. The single source for what each provider is called
 * wherever the name is repeated rather than chosen: each service declares its
 * own `name` from here, and the merge list's reorder buttons and order summary
 * read the same entry, so the admin banner and the merge list cannot call one
 * provider two things.
 */
export const WEATHER_PROVIDER_SHORT_LABELS: Readonly<Record<WeatherProviderId, string>> =
  Object.freeze({
    'open-meteo': 'Open-Meteo',
    accuweather: 'AccuWeather',
    'met-no': 'Met.no',
  });

/**
 * What one fetch costs on AccuWeather, in the wording both the React panel and
 * the rjsf fallback form build their own sentence around, so an admin UI
 * without the remote cannot describe the cost differently from one with it.
 */
export const ACCUWEATHER_FETCH_COST_NOTE =
  'Each fetch costs one AccuWeather API call, plus one location lookup per day while stationary or per new 1 km cell underway.';

/**
 * Resolve the effective provider from saved config. An explicit, valid
 * `weatherProvider` always wins. Otherwise (legacy config written before this
 * option existed) an existing AccuWeather key keeps AccuWeather active so an
 * upgrade does not silently switch a working install or change its `$source`;
 * a fresh install with no key defaults to Open-Meteo.
 */
export function resolveWeatherProvider(
  explicit: unknown,
  hasAccuWeatherKey: boolean
): WeatherProviderId {
  if (isKnownProviderId(explicit)) {
    return explicit;
  }
  return hasAccuWeatherKey ? 'accuweather' : 'open-meteo';
}

/**
 * Whether a provider needs an API key. Panel-safe single source consumed by the
 * runtime validator, the rjsf schema, and the federated panel, so the keyed and
 * keyless distinction cannot drift. A new keyed provider adds one entry here.
 */
export const WEATHER_PROVIDER_REQUIRES_KEY: Readonly<Record<WeatherProviderId, boolean>> =
  Object.freeze({
    'open-meteo': false,
    accuweather: true,
    'met-no': false,
  });

/** True when the provider needs an API key. */
export function providerRequiresApiKey(id: WeatherProviderId): boolean {
  return WEATHER_PROVIDER_REQUIRES_KEY[id];
}

/**
 * True when a provider can run: a keyless provider always, a keyed one only
 * with its key. AccuWeather is the only keyed provider, so its key is the only
 * key; a second keyed provider brings its own key field and a clause here. The
 * one rule for which providers can join a blend, shared by the runtime factory
 * and the panel's merge list so the two cannot disagree.
 */
export function isProviderAvailable(id: WeatherProviderId, hasAccuWeatherKey: boolean): boolean {
  return !providerRequiresApiKey(id) || hasAccuWeatherKey;
}

/** How configured providers are combined: one source, or a synthetic blend. */
export type WeatherMode = 'single' | 'merged';

/** Valid modes, single first. */
export const WEATHER_MODE_IDS: ReadonlyArray<WeatherMode> = Object.freeze(['single', 'merged']);

/** Default mode for a fresh or legacy install: a single source, today's behavior. */
export const DEFAULT_WEATHER_MODE: WeatherMode = 'single';

/** Panel and schema labels for the mode picker. */
export const WEATHER_MODE_LABELS: Readonly<Record<WeatherMode, string>> = Object.freeze({
  single: 'Single provider',
  merged: 'Merge available providers (synthetic blend)',
});

/** Resolve the effective mode; anything but a known value falls back to single. */
export function resolveWeatherMode(explicit: unknown): WeatherMode {
  return typeof explicit === 'string' &&
    (WEATHER_MODE_IDS as ReadonlyArray<string>).includes(explicit)
    ? (explicit as WeatherMode)
    : 'single';
}

/**
 * True when the selected mode cannot start without an API key. In merged mode
 * a key is required only when every selected provider is keyed; a keyless
 * survivor otherwise keeps the blend operational.
 */
export function selectionRequiresApiKey(
  mode: WeatherMode,
  singleProvider: WeatherProviderId,
  mergeProviders: ReadonlyArray<WeatherProviderId>
): boolean {
  return mode === 'single'
    ? providerRequiresApiKey(singleProvider)
    : mergeProviders.length > 0 && mergeProviders.every(providerRequiresApiKey);
}

/**
 * True when an Open-Meteo host is fetched: the single Open-Meteo provider, a
 * member of the merge list, or the optional marine layer, which passes the
 * same base URL to marine-api.open-meteo.com whatever the atmospheric provider
 * is. Shared so the runtime config gate, the panel's source state, and the
 * panel's save-time check cannot drift on when that base URL matters.
 */
export function isOpenMeteoActive(
  mode: WeatherMode,
  singleProvider: WeatherProviderId,
  mergeProviders: ReadonlyArray<WeatherProviderId>,
  marineData: boolean
): boolean {
  return (
    marineData ||
    (mode === 'single' ? singleProvider === 'open-meteo' : mergeProviders.includes('open-meteo'))
  );
}

/**
 * Default ordered provider list for merge mode: all known providers in catalog
 * order. Used as the merge-providers default in the schema and the sanitizer so
 * the schema and runtime cannot drift.
 */
export const DEFAULT_MERGE_PROVIDERS: ReadonlyArray<WeatherProviderId> = WEATHER_PROVIDER_IDS;

/**
 * Resolve the ordered list of providers to blend in merge mode.
 *
 * When `explicit` is a non-empty array, it is filtered to valid
 * `WeatherProviderId` members and deduplicated (first-seen order preserved).
 * If the result is non-empty that list is returned.
 *
 * Otherwise (absent, not an array, or empty after filtering) the legacy
 * default is returned: `[primary, ...rest in catalog order]`. This makes
 * a merged config that predates `mergeProviders` resolve to the same
 * behavior as before the field existed.
 */
export function resolveMergeProviders(
  explicit: unknown,
  primary: WeatherProviderId
): WeatherProviderId[] {
  if (Array.isArray(explicit)) {
    // Keep valid ids, deduplicated with first-seen order preserved.
    const deduped = [...new Set(explicit.filter(isKnownProviderId))];
    if (deduped.length > 0) {
      return deduped;
    }
  }
  return [primary, ...WEATHER_PROVIDER_IDS.filter((id) => id !== primary)];
}

/** Minimum length for any plausible AccuWeather API key. */
export const API_KEY_MIN_LENGTH = 20;

/** Common placeholder strings users paste before adding their real key. */
const API_KEY_PLACEHOLDER =
  /^(?:your[_-]?api[_-]?key|api[_-]?key[_-]?here|x{3,}|test+|demo+|sample+)$/i;

/** Disallowed control and whitespace characters in API keys. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: deliberately matching paste-error control chars
const API_KEY_INVALID_CHARS = /[\s\x00-\x1f\x7f]/;

/**
 * Shared format gate for a candidate API key. Returns the operator-facing
 * blocker message, or null when the key is plausible. Used by runtime startup,
 * the panel's Save and Test gates, and the /api/test-key endpoint so accepted
 * formats and wording cannot drift between them.
 */
export function validateApiKeyCandidate(key: string): string | null {
  if (API_KEY_PLACEHOLDER.test(key)) {
    return 'API key appears to be a placeholder. Enter your actual API key.';
  }
  if (key.length < API_KEY_MIN_LENGTH) {
    return `API key must be at least ${API_KEY_MIN_LENGTH} characters.`;
  }
  if (API_KEY_INVALID_CHARS.test(key)) {
    return 'API key cannot contain whitespace or control characters.';
  }
  return null;
}

/**
 * Validate an optional Open-Meteo host override before endpoint paths are
 * appended. Credentials are forbidden to keep them out of logs; query strings
 * and fragments are forbidden because string-based endpoint joining would
 * otherwise place `/v1/forecast` in the wrong URL component.
 */
export function validateOpenMeteoBaseUrlCandidate(raw: string): string | null {
  const formatError =
    'Open-Meteo base URL must be an http(s) URL without credentials, a query string, or a fragment';
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return formatError;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return formatError;
  }
  return parsed.username || parsed.password || parsed.search || parsed.hash ? formatError : null;
}

// A zero limit disables the corresponding optional warning. All limits are SI.
export const ADVISORIES = {
  pressureFall: { label: 'Pressure fall in 3 hours', unit: 'Pa', max: 10000 },
  waveHeight: { label: 'Significant wave height', unit: 'm', max: 50 },
  swellHeight: { label: 'Swell height', unit: 'm', max: 50 },
  shortPeriod: { label: 'Shortest acceptable wave period', unit: 's', max: 60 },
  pressureDifference: { label: 'Pressure difference', unit: 'Pa', max: 10000 },
  temperatureDifference: { label: 'Air temperature difference', unit: 'K', max: 50 },
  windDifference: { label: 'Ground wind speed difference', unit: 'm/s', max: 100 },
} as const;
export type AdvisoryKey = keyof typeof ADVISORIES;
export type AdvisoryLimits = Partial<Record<AdvisoryKey, number>>;
export const ADVISORY_KEYS = Object.keys(ADVISORIES) as AdvisoryKey[];

export function readAdvisories(input: unknown): AdvisoryLimits {
  const limits: AdvisoryLimits = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return limits;
  for (const key of ADVISORY_KEYS) {
    const value = (input as Record<string, unknown>)[key];
    if (typeof value === 'number' && value > 0 && value <= ADVISORIES[key].max) limits[key] = value;
  }
  return limits;
}
