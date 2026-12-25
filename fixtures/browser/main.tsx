import * as React from 'react';
import * as ReactDOM from 'react-dom';
import { createRoot } from 'react-dom/client';
import { createHostShareScope, loadPanelRemote } from 'signalk-nearlcrews-ui/host-harness';
import type { PluginConfiguration } from '../../src/types/config.js';

declare const __REMOTE_URL__: string;

const parameters = new URLSearchParams(window.location.search);
const unconfigured = parameters.has('unconfigured');
const failStatusAfterFirst = parameters.has('status-fails-after-first');
const failFirstSave = parameters.has('save-failure');
const slowTestKey = parameters.has('slow-test-key');
if (parameters.has('unsupported-css-scope')) {
  Object.defineProperty(window, 'CSSScopeRule', { configurable: true, value: undefined });
}

const status = {
  running: true,
  banner: 'Running, last update 1 minute ago',
  updates: 12,
  quotaUsedLast24h: 8,
  lastUpdateMinutesAgo: 1,
  activeNotifications: 2,
  diagnostics: {
    providers: [
      {
        name: parameters.has('screenshot') ? 'AccuWeather' : 'Open-Meteo',
        ageMinutes: 6,
        failures: 0,
        latencyMs: 142,
        result: 'Received',
      },
    ],
    ...(parameters.has('screenshot')
      ? {
          quota: {
            remaining: 42,
            projected: 49,
            limit: 50,
            movement: 'same cell',
            suggestedMinutes: 30,
          },
        }
      : { pressureChangePa: -180 }),
    differences: { pressureDifference: 35, windDifference: 1.4 },
  },
  weatherProviderRegistered: true,
};

const jsonResponse = (body: unknown, responseStatus = 200): Response =>
  new Response(JSON.stringify(body), {
    status: responseStatus,
    headers: { 'content-type': 'application/json' },
  });

window.fetch = async (input, init): Promise<Response> => {
  const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const url = new URL(rawUrl, window.location.origin);
  if (url.pathname.endsWith('/status')) {
    const requestCount = Number(document.body.dataset.statusRequestCount ?? 0) + 1;
    document.body.dataset.statusRequestCount = String(requestCount);
    // React StrictMode intentionally mounts, cleans up, and remounts the status
    // hook. The first response belongs to the canceled probe, and the second is
    // the first usable snapshot. Fail later polls so stale-state behavior can
    // be exercised without making initialization unknown.
    if (failStatusAfterFirst && requestCount > 2) {
      return jsonResponse({ error: 'fixture status failure' }, 503);
    }
    return jsonResponse(status);
  }
  if (url.pathname.endsWith('/test-key')) {
    document.body.dataset.keyTestCount = String(
      Number(document.body.dataset.keyTestCount ?? 0) + 1
    );
    // Settles only when the caller aborts, so a test can collapse the section
    // while the request is in flight and check that reopening it leaves the
    // field usable rather than stranded in its testing state.
    if (slowTestKey) {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    }
    return jsonResponse({ ok: true, message: 'API key works.' });
  }
  return jsonResponse({ error: `Unhandled fixture request: ${url.pathname}` }, 404);
};

const initialConfiguration: PluginConfiguration = {
  weatherProvider: parameters.has('screenshot') ? 'accuweather' : 'open-meteo',
  weatherMode: 'single',
  mergeProviders: ['open-meteo', 'met-no', 'accuweather'],
  accuWeatherApiKey: parameters.has('screenshot') ? 'configured-placeholder-key' : '',
  openMeteoBaseUrl: '',
  marineData: false,
  updateFrequency: 30,
  emissionInterval: 5,
  dailyApiQuota: 50,
  notifications: {
    enabled: parameters.has('screenshot'),
    wind: true,
    visibility: true,
    heat: true,
    cold: true,
    weather: true,
    futureBand: true,
  },
  futureFixtureSetting: { enabled: true },
} as PluginConfiguration;

try {
  const container = await loadPanelRemote({
    packageName: 'signalk-virtual-weather-sensors',
    type: 'module',
    url: __REMOTE_URL__,
  });
  await container.init(createHostShareScope(React, ReactDOM));
  const factory = await container.get('./PluginConfigurationPanel');
  if (!factory) {
    throw new Error('Panel remote did not expose ./PluginConfigurationPanel.');
  }
  const Panel = factory().default;
  const rootElement = document.querySelector('#root');
  if (!(rootElement instanceof HTMLElement)) throw new Error('Fixture root is missing.');

  function HostFixture(): React.ReactElement {
    const [configuration, setConfiguration] = React.useState<unknown>(
      unconfigured ? undefined : initialConfiguration
    );
    const saveAttempts = React.useRef(0);

    const save = (nextConfiguration: unknown): void => {
      saveAttempts.current += 1;
      document.body.dataset.saveAttemptCount = String(saveAttempts.current);
      if (failFirstSave && saveAttempts.current === 1) {
        throw new Error('fixture save request failed');
      }
      document.body.dataset.saveCount = String(Number(document.body.dataset.saveCount ?? 0) + 1);
      document.body.dataset.savedConfiguration = JSON.stringify(nextConfiguration);
      setConfiguration(nextConfiguration);
    };

    return <Panel configuration={configuration} save={save} />;
  }

  createRoot(rootElement).render(
    <React.StrictMode>
      <HostFixture />
    </React.StrictMode>
  );
  document.body.dataset.fixtureReady = 'true';
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  const errorElement = document.querySelector<HTMLElement>('#fixture-error');
  if (errorElement) {
    errorElement.hidden = false;
    errorElement.textContent = message;
  }
  document.body.dataset.fixtureReady = 'false';
}
