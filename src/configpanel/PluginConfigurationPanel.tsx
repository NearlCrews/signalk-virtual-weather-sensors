import type * as React from 'react';
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  Banner,
  CollapsibleSection,
  FieldGroup,
  NumberField,
  PanelShell,
  Stack,
  useFieldValidity,
  useResetDrafts,
  useUnsavedChangesGuard,
} from 'signalk-nearlcrews-ui';
import { SaveActionBar, type SaveActionBarOutcome } from 'signalk-nearlcrews-ui/composites';
import {
  ACCUWEATHER_FETCH_COST_NOTE,
  ADVISORIES,
  ADVISORY_KEYS,
  CONFIG_DEFAULTS,
  NOTIFICATION_BAND_KEYS,
  QUOTA_WARN_RATIO,
  selectionRequiresApiKey,
} from '../constants/notifications-shared.js';
import NotificationToggles from './components/NotificationToggles.js';
import StatusDashboard from './components/StatusDashboard.js';
import WeatherSourceSection from './components/WeatherSourceSection.js';
import { type SaveBlocker, usePanelConfig } from './hooks/usePanelConfig.js';
import { useStatus } from './hooks/useStatus.js';
import { deriveSourceState } from './sourceState.js';

interface Props {
  configuration: unknown;
  save: (configuration: unknown) => void;
}

type SectionKey = 'apiKey' | 'cadence' | 'notifications';

/** Heading of the cadence section, named once so the Save bar cannot point at a heading that no longer exists. */
const CADENCE_SECTION_TITLE = 'Fetch and emission cadence';

const INVALID_CADENCE_MESSAGE = `Correct the invalid value under ${CADENCE_SECTION_TITLE} before saving.`;

// Signal K Admin's save callback returns before persistence settles, so the
// busy state covers the status poll that follows the request, not a write the
// panel can observe. Kept to one short clause: SaveActionBar reuses
// `labels.saving` as the Save button's accessible description while busy, and
// a two-sentence description is a poor thing to hear on a button.
const SAVING_MESSAGE = 'Checking the current plugin status…';

export default function PluginConfigurationPanel(props: Props): React.ReactElement {
  return (
    <PanelShell width="wide" themeToggle="end">
      <WeatherPanel {...props} />
    </PanelShell>
  );
}

function WeatherPanel({ configuration, save }: Props): React.ReactElement {
  const { status, error, lastUpdatedMs, stale, loading, refresh } = useStatus();
  const {
    form,
    requestedForm,
    dirty,
    saving,
    action,
    saveRequestedAt,
    keyError,
    baseUrlError,
    setField,
    setNotification,
    discard,
    clearKeyError,
    clearBaseUrlError,
    doSave,
  } = usePanelConfig(configuration, save, refresh);

  const [openSections, setOpenSections] = useState<Record<SectionKey, boolean>>({
    apiKey: false,
    cadence: false,
    notifications: false,
  });
  const limitValidity = useFieldValidity();
  const cadenceValidity = useFieldValidity();
  const resetDrafts = useResetDrafts();
  const apiKeyRef = useRef<HTMLInputElement>(null);
  const baseUrlRef = useRef<HTMLInputElement>(null);

  useUnsavedChangesGuard(dirty);

  const requiresKey = selectionRequiresApiKey(
    requestedForm.weatherMode,
    requestedForm.weatherProvider,
    requestedForm.mergeProviders
  );
  const firstRun =
    status !== null &&
    !status.running &&
    requiresKey &&
    requestedForm.accuWeatherApiKey.trim() === '';
  const autoOpened = useRef(false);
  useEffect(() => {
    if (firstRun && !autoOpened.current) {
      autoOpened.current = true;
      setOpenSections((previous) => ({ ...previous, apiKey: true }));
    }
  }, [firstRun]);

  const src = deriveSourceState(form);

  const handleSave = (): React.RefObject<HTMLInputElement | null> | undefined => {
    const blocker = doSave();
    if (blocker === null) return undefined;
    // The refs are stable; the lookup is built here rather than per render
    // because the save-failure branch is its only reader.
    const blockerRefs: Record<SaveBlocker, React.RefObject<HTMLInputElement | null>> = {
      apiKey: apiKeyRef,
      baseUrl: baseUrlRef,
    };
    // Commit the reveal first, so the field handed back is connected and
    // visible when the bar moves focus to it.
    flushSync(() => setOpenSections((previous) => ({ ...previous, apiKey: true })));
    return blockerRefs[blocker];
  };

  const handleDiscard = (): void => {
    discard();
    // Drops every cadence draft, including an invalid one inside a collapsed
    // section, and each field reports itself valid again.
    resetDrafts();
  };

  // What the panel heard back about its last save request. A request that
  // never reached the host is the danger outcome, which keeps Save available
  // for a retry; an accepted request reports the plugin status read after it.
  const outcome: SaveActionBarOutcome | null =
    action === null
      ? null
      : { message: action.message, tone: action.requested ? 'info' : 'danger' };

  return (
    <>
      <StatusDashboard
        status={status}
        loading={loading}
        lastUpdatedMs={lastUpdatedMs}
        stale={stale}
      />

      {/* Mounted always so a status failure that arrives later is announced;
          with nothing to say it renders empty and takes no space. */}
      <Banner live="polite" tone="danger" title={error ? 'Status unavailable' : undefined}>
        {error ? <>{error}. Retrying automatically.</> : null}
      </Banner>

      {firstRun ? (
        <Banner tone="info" title="AccuWeather setup required">
          Add your AccuWeather API key to begin. The plugin stays idle until a key is saved. Use the
          Test button in Weather source to verify it first.
        </Banner>
      ) : null}

      <CollapsibleSection
        title="Weather source"
        open={openSections.apiKey}
        onOpenChange={(open) => setOpenSections((previous) => ({ ...previous, apiKey: open }))}
        summary={src.sourceSummary}
        summaryPlacement="header"
        mountStrategy="retain"
      >
        <WeatherSourceSection
          form={form}
          setField={setField}
          merged={src.merged}
          hasAccuWeatherKey={src.hasAccuWeatherKey}
          showKeyField={src.showKeyField}
          openMeteoActive={src.openMeteoActive}
          keyError={keyError}
          baseUrlError={baseUrlError}
          apiKeyRef={apiKeyRef}
          baseUrlRef={baseUrlRef}
          clearKeyError={clearKeyError}
          clearBaseUrlError={clearBaseUrlError}
        />
      </CollapsibleSection>

      <CollapsibleSection
        title={CADENCE_SECTION_TITLE}
        open={openSections.cadence}
        onOpenChange={(open) => setOpenSections((previous) => ({ ...previous, cadence: open }))}
        summary={`every ${form.updateFrequency} min, broadcast ${form.emissionInterval} s, ${src.quotaSummary}`}
        summaryPlacement="header"
        mountStrategy="retain"
      >
        <Stack gap={4}>
          <NumberField
            {...cadenceValidity.register('updateFrequency')}
            label="Weather update frequency"
            unit="minutes"
            integer
            min={CONFIG_DEFAULTS.UPDATE_FREQUENCY_MIN}
            max={CONFIG_DEFAULTS.UPDATE_FREQUENCY_MAX}
            value={form.updateFrequency}
            onValueChange={(value) => setField('updateFrequency', value)}
            errorLive="polite"
            description={
              src.accuWeatherInPlay
                ? `${ACCUWEATHER_FETCH_COST_NOTE} 30 minutes costs at most 49 calls per day at a fixed position, within the default ${CONFIG_DEFAULTS.DAILY_API_QUOTA} call quota. Underway it costs up to 96, which exceeds that quota.`
                : 'How often new weather data is fetched. The keyless providers have generous limits, so a shorter interval is fine.'
            }
          />

          <NumberField
            {...cadenceValidity.register('emissionInterval')}
            label="Broadcast interval"
            unit="seconds"
            integer
            min={CONFIG_DEFAULTS.EMISSION_INTERVAL_MIN}
            max={CONFIG_DEFAULTS.EMISSION_INTERVAL_MAX}
            value={form.emissionInterval}
            onValueChange={(value) => setField('emissionInterval', value)}
            errorLive="polite"
            description="How often the cached weather payload is re-emitted to the Signal K bus. This is independent of the weather fetch cadence."
          />

          {src.accuWeatherInPlay ? (
            <NumberField
              {...cadenceValidity.register('dailyApiQuota')}
              label="Daily API call quota"
              unit="calls per 24 hours"
              integer
              min={CONFIG_DEFAULTS.DAILY_API_QUOTA_MIN}
              max={CONFIG_DEFAULTS.DAILY_API_QUOTA_MAX}
              value={form.dailyApiQuota}
              onValueChange={(value) => setField('dailyApiQuota', value)}
              errorLive="polite"
              description={`At ${Math.round(QUOTA_WARN_RATIO * 100)}% usage the panel warns. At 100%, fetches pause until the rolling window drops. Set 0 for no cap. Applies to AccuWeather only.`}
            />
          ) : null}
        </Stack>
      </CollapsibleSection>

      <CollapsibleSection
        title="Severe-weather notifications"
        open={openSections.notifications}
        onOpenChange={(open) =>
          setOpenSections((previous) => ({ ...previous, notifications: open }))
        }
        summary={notificationSummary(form)}
        summaryPlacement="header"
        mountStrategy="retain"
      >
        <Stack gap={4}>
          <NotificationToggles notifications={form.notifications} onChange={setNotification} />
          {form.notifications.enabled && (
            <FieldGroup
              legend="Optional visual warnings"
              description="Zero turns a limit off. Pressure change needs three hours with one keyless provider. Wave and swell warnings need marine data. Differences compare fresh NMEA instruments with model readings."
            >
              <Stack gap={3}>
                {ADVISORY_KEYS.map((key) => (
                  <NumberField
                    key={key}
                    {...limitValidity.register(key)}
                    {...ADVISORIES[key]}
                    min={0}
                    value={form.advisories?.[key] ?? 0}
                    onValueChange={(value) =>
                      setField('advisories', { ...form.advisories, [key]: value })
                    }
                    errorLive="polite"
                  />
                ))}
              </Stack>
            </FieldGroup>
          )}
        </Stack>
      </CollapsibleSection>

      <SaveActionBar
        dirty={dirty}
        saving={saving}
        unconfigured={configuration === undefined}
        saveRequestedAt={saveRequestedAt}
        invalidMessage={
          !cadenceValidity.valid
            ? INVALID_CADENCE_MESSAGE
            : !limitValidity.valid && form.notifications.enabled
              ? 'Correct warning thresholds under Severe-weather notifications before saving.'
              : null
        }
        outcome={outcome}
        labels={{ saving: SAVING_MESSAGE }}
        onSave={handleSave}
        onDiscard={handleDiscard}
      />
    </>
  );
}

function notificationSummary(form: ReturnType<typeof usePanelConfig>['form']) {
  const limitCount = ADVISORY_KEYS.filter((key) => form.advisories?.[key]).length;
  const enabledBands = NOTIFICATION_BAND_KEYS.filter((key) => form.notifications[key]).length;
  return form.notifications.enabled
    ? `${enabledBands} of ${NOTIFICATION_BAND_KEYS.length} bands${limitCount ? `, ${limitCount} custom` : ''}`
    : 'off';
}
