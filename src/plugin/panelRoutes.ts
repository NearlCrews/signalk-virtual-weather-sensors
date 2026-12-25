/**
 * Panel REST routes for the federated React config panel.
 * Mounted at /plugins/signalk-virtual-weather-sensors/api/* by signalk-server.
 *
 * `/api/status` is read-only and safe to expose; `/api/test-key` accepts a
 * candidate key in a POST body and makes one AccuWeather location-search
 * call without persisting it. Each probe reserves one call from the shared quota.
 */

import type { IRouter, Request, Response } from 'express';
import { TEST_KEY_LOCATION } from '../constants/index.js';
import { validateApiKeyCandidate } from '../constants/notifications-shared.js';
import { AccuWeatherService } from '../services/AccuWeatherService.js';
import type { PanelStatusResponse } from '../types/index.js';
import { msToWholeMinutes, toErrorMessage } from '../utils/conversions.js';
import { redactSensitiveText } from '../utils/redaction.js';
import { type PluginInstance, safeBanner } from './instance.js';

export const PANEL_OPENAPI = {
  openapi: '3.0.3',
  info: {
    title: 'Virtual Weather Sensors panel API',
    version: '1.0.0',
  },
  servers: [{ url: '/plugins/signalk-virtual-weather-sensors' }],
  paths: {
    '/api/status': {
      get: {
        summary: 'Get current plugin and provider status',
        responses: { '200': { description: 'Current panel status' } },
      },
    },
    '/api/test-key': {
      post: {
        summary: 'Verify an AccuWeather API key without saving it',
        responses: {
          '200': { description: 'Key verification result' },
          '400': { description: 'Invalid key format' },
          '429': { description: 'Request limit exceeded' },
        },
      },
    },
  },
} as const;

/**
 * Mount the panel's REST endpoints onto the express router signalk-server
 * passes in.
 */
export function registerPanelRoutes(router: IRouter, instance: PluginInstance): void {
  router.get('/api/status', (_req: Request, res: Response) => {
    const ws = instance.weatherService;
    if (!ws) {
      const payload: PanelStatusResponse = {
        running: false,
        banner: instance.lastBanner?.redacted ?? 'Plugin stopped',
        updates: 0,
        quotaUsedLast24h: instance.getRequestWindow().countLast24h(),
        lastUpdateMinutesAgo: null,
        activeNotifications: 0,
        weatherProviderRegistered: false,
      };
      res.json(payload);
      return;
    }
    const snapshot = ws.getServiceStatus();
    const used = instance.getRequestWindow().countLast24h();
    const diagnostics = ws.providerSnapshot?.(used);
    const advisories = instance.advisories;
    const ageMs = ws.getDataAgeMs();
    // Same banner the emission tick pushes to the admin UI, so the panel and
    // the admin banner cannot disagree. getTickBanner owns the precedence
    // between the quota-exhausted pause, stale data, and the live status line;
    // formatStatusBanner alone reports only the last of those.
    const tick = ws.getTickBanner();
    // getTickBanner already ranks a rejected key, the quota pause, a missing
    // position, and stale data as `error`, so one clause covers every state in
    // which the plugin has effectively stopped emitting and the panel must not
    // show a green indicator.
    const running =
      instance.state === 'running' && tick.kind !== 'error' && !instance.emissionError;
    const payload: PanelStatusResponse = {
      running,
      banner: safeBanner(instance, instance.emissionError ?? tick.message),
      updates: snapshot.updateCount,
      quotaUsedLast24h: used,
      ...(diagnostics && {
        diagnostics: {
          ...diagnostics,
          ...(!tick.stale &&
            advisories?.change !== undefined && { pressureChangePa: advisories.change }),
          differences: tick.stale ? {} : (advisories?.differences ?? {}),
        },
      }),
      lastUpdateMinutesAgo: ageMs === null ? null : msToWholeMinutes(ageMs),
      activeNotifications: (instance.notifier?.getActiveCount() ?? 0) + (advisories?.count ?? 0),
      weatherProviderRegistered: instance.weatherProviderRegistered,
    };
    res.json(payload);
  });

  // Signal K protects the complete /plugins route tree with its admin
  // authentication middleware before mounting each plugin's Express router.
  const TEST_KEY_RATE_LIMIT = 3;
  const TEST_KEY_WINDOW_MS = 60_000;
  const testKeyHits: number[] = [];

  router.post('/api/test-key', async (req: Request, res: Response) => {
    const now = Date.now();
    while (testKeyHits.length > 0 && now - (testKeyHits[0] as number) >= TEST_KEY_WINDOW_MS) {
      testKeyHits.shift();
    }
    if (testKeyHits.length >= TEST_KEY_RATE_LIMIT) {
      res.status(429).json({
        ok: false,
        message: 'Too many key-test requests. Try again in a minute.',
      });
      return;
    }

    // express.json() body-parser is wired by signalk-server before plugin
    // routers run; the body is therefore the parsed JSON object.
    const body = (req.body ?? {}) as { apiKey?: unknown };
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    const keyFormatError = validateApiKeyCandidate(apiKey);
    if (keyFormatError) {
      res.status(400).json({ ok: false, message: keyFormatError });
      return;
    }
    if (
      instance.dailyApiQuota > 0 &&
      instance.getRequestWindow().countLast24h(now) >= instance.dailyApiQuota
    ) {
      res
        .status(429)
        .json({ ok: false, message: 'AccuWeather daily quota reached. Try again later.' });
      return;
    }
    testKeyHits.push(now);
    try {
      const result = await testApiKey(apiKey, instance);
      res.json(result);
    } catch (error) {
      // testApiKey already catches and sanitizes verifyApiKey failures, so this
      // outer catch only fires on an unexpected throw (e.g. AccuWeatherService
      // construction). Server-side log carries the full error; the client gets a
      // sanitized, length-bounded single-line message so no URL fragments or
      // stack-derived text leak to a LAN-side caller.
      const fullMessage = redactSensitiveText(toErrorMessage(error), [apiKey]);
      instance.logger('error', 'Test-key endpoint failed', { error: fullMessage });
      res.status(500).json({
        ok: false,
        message: sanitizeClientErrorMessage(fullMessage),
      });
    }
  });
}

/**
 * Trim and bound an error message before returning it to a panel client.
 * Strips control characters that could break JSON-encoded log viewers and
 * caps the length so any URL fragments or stack traces never reach the wire.
 * @private
 */
function sanitizeClientErrorMessage(raw: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: deliberately strip control chars
  const stripped = raw.replace(/[\x00-\x1f\x7f]/g, ' ').trim();
  const MAX_LEN = 256;
  return stripped.length > MAX_LEN ? `${stripped.slice(0, MAX_LEN)}...` : stripped;
}

/**
 * Probe a candidate AccuWeather API key with exactly one location-search call
 * (via {@link AccuWeatherService.verifyApiKey}). Returns a `{ok, message}`
 * shape consumed by the panel. Only the request timestamp is persisted.
 */
async function testApiKey(
  apiKey: string,
  instance: PluginInstance
): Promise<{ ok: boolean; message: string }> {
  const probe = new AccuWeatherService(apiKey, () => {}, {
    requestWindow: instance.getRequestWindow(),
    dailyApiQuota: instance.dailyApiQuota,
    signal: instance.lifecycleController?.signal,
    // Tight retry budget: the panel should surface failure fast, not chew
    // through the user's quota retrying a bad key.
    retryAttempts: 1,
    requestTimeout: 8000,
  });
  try {
    await probe.verifyApiKey(TEST_KEY_LOCATION);
    return { ok: true, message: 'API key verified against AccuWeather.' };
  } catch (error) {
    return {
      ok: false,
      message: sanitizeClientErrorMessage(redactSensitiveText(toErrorMessage(error), [apiKey])),
    };
  }
}
