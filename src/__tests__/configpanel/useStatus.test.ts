import { describe, expect, it } from 'vitest';
import { isPanelStatusResponse } from '../../configpanel/hooks/useStatus.js';

const validStatus = {
  running: true,
  banner: 'Running',
  updates: 4,
  quotaUsedLast24h: 6,
  lastUpdateMinutesAgo: 1,
  activeNotifications: 0,
  weatherProviderRegistered: true,
};

describe('isPanelStatusResponse', () => {
  it('guards the optional dashboard data before rendering provider rows', () => {
    const diagnostics = {
      providers: [
        { name: 'Met.no', result: 'Received', ageMinutes: 10, latencyMs: 78, failures: 0 },
      ],
      differences: { pressureDifference: 3 },
    };
    const check = (changes: object) =>
      isPanelStatusResponse({ ...validStatus, diagnostics: { ...diagnostics, ...changes } });
    expect(check({})).toBe(true);
    expect(check({ providers: [null] })).toBe(false);
    expect(check({ quota: {} })).toBe(false);
    expect(check({ differences: { unknown: 3 } })).toBe(false);
    expect(check({ differences: { pressureDifference: '3' } })).toBe(false);
  });

  it('accepts the status endpoint contract', () => {
    expect(isPanelStatusResponse(validStatus)).toBe(true);
    expect(isPanelStatusResponse({ ...validStatus, lastUpdateMinutesAgo: null })).toBe(true);
  });

  it('rejects malformed objects, arrays, and non-finite counters', () => {
    expect(isPanelStatusResponse({ ...validStatus, running: 'yes' })).toBe(false);
    expect(isPanelStatusResponse({ ...validStatus, updates: Number.NaN })).toBe(false);
    expect(isPanelStatusResponse({ ...validStatus, activeNotifications: -1 })).toBe(false);
    expect(isPanelStatusResponse({ ...validStatus, lastUpdateMinutesAgo: 1.5 })).toBe(false);
    expect(isPanelStatusResponse([validStatus])).toBe(false);
  });
});
