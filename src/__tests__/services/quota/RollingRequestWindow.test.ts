import { describe, expect, it, vi } from 'vitest';
import { RollingRequestWindow } from '../../../services/quota/RollingRequestWindow.js';

const HOUR = 60 * 60 * 1000;

describe('RollingRequestWindow', () => {
  it('counts cumulative and last-24h within one hour', () => {
    const w = new RollingRequestWindow(0);
    w.tryAcquire(undefined, 0);
    w.tryAcquire(undefined, 0);
    expect(w.cumulativeCount()).toBe(2);
    expect(w.countLast24h(0)).toBe(2);
  });
  it('ages requests out of the 24h window but keeps the cumulative count', () => {
    const w = new RollingRequestWindow(0);
    w.tryAcquire(undefined, 0);
    // At the exact 24-hour boundary the request leaves the window.
    expect(w.countLast24h(24 * HOUR)).toBe(0);
    expect(w.cumulativeCount()).toBe(1);
  });
  it('retains the window conservatively on a backward clock jump', () => {
    const w = new RollingRequestWindow(10 * HOUR);
    w.tryAcquire(undefined, 10 * HOUR);
    expect(w.countLast24h(5 * HOUR)).toBe(1);
  });
  it('keeps requests from the last 23 hours in the window', () => {
    const w = new RollingRequestWindow(0);
    w.tryAcquire(undefined, 0);
    expect(w.countLast24h(23 * HOUR)).toBe(1);
  });
  it('keeps a request until its exact 24-hour boundary', () => {
    const w = new RollingRequestWindow(0);
    w.tryAcquire(undefined, 59 * 60 * 1000);
    expect(w.countLast24h(24 * HOUR)).toBe(1);
    expect(w.countLast24h(24 * HOUR + 59 * 60 * 1000)).toBe(0);
  });
  it('persists successful reservations before returning and honors them after restart', () => {
    const persist = vi.fn();
    const first = new RollingRequestWindow(0, undefined, persist);
    expect(first.tryAcquire(1, 1)).toBe(true);
    expect(first.tryAcquire(1, 2)).toBe(false);
    expect(persist).toHaveBeenCalledExactlyOnceWith({ cumulative: 1, timestamps: [1] });
    const restarted = new RollingRequestWindow(3, persist.mock.calls[0]?.[0]);
    expect(restarted.tryAcquire(1, 3)).toBe(false);
    expect(restarted.tryAcquire(1, 24 * HOUR + 1)).toBe(true);
  });
  it('atomically refuses a reservation at the limit', () => {
    const w = new RollingRequestWindow(0);
    expect(w.tryAcquire(1, 0)).toBe(true);
    expect(w.tryAcquire(1, 1)).toBe(false);
    expect(w.cumulativeCount()).toBe(1);
  });
});
