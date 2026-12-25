/** Validate the emitted deltas against the installed Signal K schemas without modifying them. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv-draft-04';
import addFormats from 'ajv-formats';
import { beforeAll, describe, expect, it } from 'vitest';
import { MarinePathMapper } from '../../mappers/MarinePathMapper.js';
import { NMEA2000PathMapper } from '../../mappers/NMEA2000PathMapper.js';
import { Advisories } from '../../notifications/Advisories.js';
import { WeatherNotifier } from '../../notifications/WeatherNotifier.js';
import { buildValuesDelta, toSourceRef } from '../../utils/skDelta.js';
import { createMockWeatherData, getValuesFromDelta } from '../setup.js';

// Resolve the schema package by following the npm install path. The package
// ships its schemas under `schemas/`; loading the JSON directly bypasses the
// package's `main` (unrelated helpers).
const SCHEMA_PKG = '@signalk/signalk-schema';
const __dirname = dirname(fileURLToPath(import.meta.url));
const SCHEMA_DIR = join(__dirname, '..', '..', '..', 'node_modules', SCHEMA_PKG, 'schemas');

function loadSchema(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(SCHEMA_DIR, file), 'utf-8'));
}

/**
 * Read the full canonical environment vocabulary directly from the
 * installed schema's `groups/environment.json`, so a future spec drop that
 * adds a leaf doesn't make this test produce false positives. Returns the
 * fully-qualified leaf paths under `environment.outside` and `environment.wind`.
 */
function loadCanonicalEnvLeaves(): ReadonlySet<string> {
  const env = loadSchema('groups/environment.json') as {
    properties?: {
      outside?: { properties?: Record<string, unknown> };
      wind?: { properties?: Record<string, unknown> };
    };
  };
  const outside = Object.keys(env.properties?.outside?.properties ?? {});
  const wind = Object.keys(env.properties?.wind?.properties ?? {});
  return new Set([
    ...outside.map((k) => `environment.outside.${k}`),
    ...wind.map((k) => `environment.wind.${k}`),
  ]);
}

const CANONICAL_ENV_LEAVES = loadCanonicalEnvLeaves();

describe('Signal K Delta Schema Conformance', () => {
  let ajv: Ajv;
  let validateDelta: ReturnType<Ajv['compile']>;
  let validateNotification: ReturnType<Ajv['compile']>;
  let mapper: NMEA2000PathMapper;

  beforeAll(() => {
    // The installed schemas declare `$schema: draft-04`, so we use the dedicated
    // ajv-draft-04 entry point. Vanilla Ajv 8 defaults to draft-07 which
    // accepts most of the schema but fails on draft-04 idioms like the bare
    // `id` keyword used at the top of every schema file.
    ajv = new Ajv({
      allErrors: true,
      strict: false, // schemas use `example`, `quantity`, etc. that aren't in the JSON Schema vocab
    });
    addFormats(ajv);

    const deltaSchema = loadSchema('delta.json') as Record<string, unknown>;
    const definitionsSchema = loadSchema('definitions.json') as Record<string, unknown>;

    // The delta schema $refs `./definitions.json#/definitions/sourceRef` etc.
    // Register definitions under that exact relative URI so the refs resolve.
    ajv.addSchema(definitionsSchema, './definitions.json');

    validateDelta = ajv.compile(deltaSchema);

    const notifications = loadSchema('groups/notifications.json');
    ajv.addSchema(notifications);
    validateNotification = ajv.compile({
      $ref: `${String(notifications.id).replace(/#$/, '')}#/definitions/notification`,
    });

    mapper = new NMEA2000PathMapper(toSourceRef('accuweather'));
  });

  describe('mapToSignalKPaths -> values delta', () => {
    it('conforms to delta.json with the minimal mock weather payload', () => {
      const delta = mapper.mapToSignalKPaths(createMockWeatherData());

      const ok = validateDelta(delta);
      expect(validateDelta.errors ?? []).toEqual([]);
      expect(ok).toBe(true);
    });

    it('conforms to delta.json with the fully enhanced weather payload', () => {
      const delta = mapper.mapToSignalKPaths(
        createMockWeatherData({
          // Enhanced temperature readings
          realFeelShade: 291.15,
          wetBulbTemperature: 289.15,
          wetBulbGlobeTemperature: 290.15,
          apparentTemperature: 294.15,

          // Enhanced wind data
          windGustSpeed: 8.5,
          windGustFactor: 1.65,
          beaufortScale: 4,
          apparentWindSpeed: 6.2,
          apparentWindAngle: 0.524, // ~30 degrees in radians

          // Atmospheric conditions
          uvIndex: 5.2,
          visibility: 15000,
          cloudCover: 0.8,
          cloudCeiling: 1200,

          // Calculated values
          absoluteHumidity: 0.012,
          airDensityEnhanced: 1.205,
          heatStressIndex: 1,
          temperatureDeparture24h: 2.5,

          // Precipitation
          precipitationLastHour: 0.5,

          // Condition detail
          pressureTendency: 1,
          precipitationType: 'Rain',
          visibilityObstruction: 'Fog',
        })
      );

      const ok = validateDelta(delta);
      expect(validateDelta.errors ?? []).toEqual([]);
      expect(ok).toBe(true);
    });

    it('emits a context that satisfies the schema (string)', () => {
      const delta = mapper.mapToSignalKPaths(createMockWeatherData());
      expect(typeof delta.context).toBe('string');
      expect(delta.context).toBe('vessels.self');
    });

    it('emits exactly one update with $source and timestamp on every values delta', () => {
      const delta = mapper.mapToSignalKPaths(createMockWeatherData());
      expect(delta.updates).toHaveLength(1);
      const update = delta.updates[0];
      expect(update).toBeDefined();
      // Narrow the union so the delta-schema oneOf arm is the values arm.
      if (!update || !('values' in update)) {
        throw new Error('expected a values update');
      }
      expect(update.$source).toBe('accuweather');
      expect(typeof update.timestamp).toBe('string');
      // RFC 3339 UTC: definitions.json `timestamp` requires the trailing Z.
      expect(update.timestamp).toMatch(/Z$/);
    });
  });

  it('accepts marine readings and metadata, and rejects missing descriptions', () => {
    const marine = new MarinePathMapper();
    const values = marine.mapToSignalKPaths({
      timestamp: new Date().toISOString(),
      seaSurfaceTemperature: 290,
      significantWaveHeight: 1.2,
      surfaceCurrentSpeed: 0.4,
      surfaceCurrentDirection: 2,
    });
    expect(validateDelta(values)).toBe(true);
    const meta = marine.buildMetaDelta();
    expect(validateDelta(meta)).toBe(true);
    const update = structuredClone(meta).updates[0];
    if (!update || !('meta' in update) || !update.meta[0]) throw new Error('missing meta');
    Reflect.deleteProperty(update.meta[0].value, 'description');
    expect(validateDelta({ updates: [update] })).toBe(false);
  });

  it('accepts pressure changes and independent marine warning transitions', () => {
    const pressure = mapper.mapToSignalKPaths(createMockWeatherData(), -250);
    expect(validateDelta(pressure)).toBe(true);
    const notifier = new Advisories({ waveHeight: 1 });
    const emit = (values: import('@signalk/server-api').PathValue[]) => {
      const delta = buildValuesDelta(values, undefined, toSourceRef('open-meteo-marine'));
      expect(validateDelta(delta)).toBe(true);
      const update = delta.updates[0];
      for (const { value } of values)
        expect(
          validateNotification({ value, timestamp: update?.timestamp, $source: update?.$source })
        ).toBe(true);
    };
    const data = { timestamp: new Date().toISOString(), significantWaveHeight: 2 };
    notifier.marine(data, false, emit);
    notifier.marine(data, true, emit);
    notifier.clear(true, emit);
  });

  it('validates active, stale, and cleared notifications including their value objects', () => {
    const notifier = new WeatherNotifier({
      enabled: true,
      wind: true,
      cold: true,
      visibility: true,
      heat: true,
      weather: true,
    });
    const active = notifier.evaluate(createMockWeatherData({ beaufortScale: 12 }));
    active.commit();
    const stale = notifier.markStale('data 65 min old');
    stale.commit();
    for (const batch of [active, stale, notifier.clearAll()]) {
      expect(batch.transitions.length).toBeGreaterThan(0);
      const delta = buildValuesDelta(batch.transitions, undefined, toSourceRef('vws-merged'));
      expect(validateDelta(delta)).toBe(true);
      const update = delta.updates[0];
      for (const { value } of batch.transitions) {
        expect(
          validateNotification({ value, timestamp: update?.timestamp, $source: update?.$source })
        ).toBe(true);
      }
    }
  });

  describe('buildMetaDelta -> meta delta', () => {
    it('conforms to delta.json (meta-update arm)', () => {
      const meta = mapper.buildMetaDelta();

      const ok = validateDelta(meta);
      expect(validateDelta.errors ?? []).toEqual([]);
      expect(ok).toBe(true);
    });

    it('routes meta entries through the meta arm of the update union (no values key)', () => {
      const meta = mapper.buildMetaDelta();
      expect(meta.updates).toHaveLength(1);
      const update = meta.updates[0];
      expect(update).toBeDefined();
      if (!update || !('meta' in update)) {
        throw new Error('expected a meta update');
      }
      expect(Array.isArray(update.meta)).toBe(true);
      expect(update.meta.length).toBeGreaterThan(0);
      // The schema's oneOf forbids both `values` and `meta` on the same arm
      // unless both are present together: our buildMetaDelta uses the meta-only arm.
      expect('values' in update).toBe(false);
    });

    it('every meta entry has a string path and an object value', () => {
      const meta = mapper.buildMetaDelta();
      const update = meta.updates[0];
      if (!update || !('meta' in update)) {
        throw new Error('expected a meta update');
      }
      for (const entry of update.meta) {
        expect(typeof entry.path).toBe('string');
        expect(entry.path.length).toBeGreaterThan(0);
        expect(typeof entry.value).toBe('object');
        expect(entry.value).not.toBeNull();
      }
    });
  });

  describe('Path vocabulary (environment group)', () => {
    it('every emitted environment.outside.* and environment.wind.* path is in the canonical vocabulary', () => {
      const delta = mapper.mapToSignalKPaths(
        createMockWeatherData({
          // Force every optional canonical-or-namespaced field to be emitted.
          apparentWindSpeed: 6.2,
          apparentWindAngle: 0.524,
          airDensityEnhanced: 1.205,
        })
      );
      const violations = collectVocabularyViolations(delta);
      expect(violations).toEqual([]);
    });
  });
});

/**
 * Walk the values delta and collect every path that lives under a canonical
 * leaf-only container (`environment.outside.*`, `environment.wind.*`) but is
 * not in the installed vocabulary. The producer namespace `environment.weather.*`
 * is the escape hatch and is explicitly skipped.
 */
function collectVocabularyViolations(delta: ReturnType<NMEA2000PathMapper['mapToSignalKPaths']>) {
  const violations: string[] = [];
  for (const v of getValuesFromDelta(delta)) {
    const path = v.path as string;
    if (!path.startsWith('environment.outside.') && !path.startsWith('environment.wind.')) continue;
    if (!CANONICAL_ENV_LEAVES.has(path)) {
      violations.push(path);
    }
  }
  return violations;
}
