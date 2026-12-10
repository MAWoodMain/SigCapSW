import { describe, expect, it } from 'vitest';
import {
  computeFftDbAxis,
  computeNiceXTicks,
  computeNiceYAxis,
  formatAxisTick,
  niceStep125,
  step125Detent,
} from './axis';

describe('1-2-5 oscilloscope axis engine', () => {
  it('snaps steps strictly to 1, 2, 5 × 10^k', () => {
    expect(niceStep125(162.5)).toBe(200);
    expect(niceStep125(9.16)).toBe(10);
    expect(niceStep125(3.7)).toBe(5);
    expect(niceStep125(0.014)).toBeCloseTo(0.02, 8);
    expect(niceStep125(0.001)).toBeCloseTo(0.001, 8);
    expect(step125Detent(10, 1)).toBe(20);
    expect(step125Detent(20, 1)).toBe(50);
    expect(step125Detent(50, 1)).toBe(100);
    expect(step125Detent(10, -1)).toBe(5);
  });

  it('produces clean symmetric ±0 ticks for 230 Vrms mains (±325 V peak)', () => {
    const ax = computeNiceYAxis(-325.2, 325.2, 'sym');
    expect(ax.ticks).toEqual([-400, -200, 0, 200, 400]);
    expect(ax.ticks[Math.floor(ax.ticks.length / 2)]).toBe(0);
    expect(formatAxisTick(-0.00001, ax.step, 'V')).toBe('0 V');
  });

  it('anchors 0 cleanly in 0+ (zero-include) mode for 1.1..55.2 V staircase', () => {
    const ax = computeNiceYAxis(1.1, 55.2, 'zero');
    expect(ax.min).toBe(0);
    expect(ax.max).toBe(60);
    expect(ax.ticks).toEqual([0, 10, 20, 30, 40, 50, 60]);
    expect(ax.ticks.includes(0)).toBe(true);

    // Tiny negative noise (-4 mW) on a 0..1 W signal keeps 0 W anchored at bottom
    const pAx = computeNiceYAxis(-0.004, 0.7, 'zero', { minHalfSpan: 1.0 });
    expect(pAx.min).toBe(0);
    expect(pAx.ticks[0]).toBe(0);

    // Genuine reverse power (-50 W .. +200 W) lifts 0 W onto an exact gridline
    const revP = computeNiceYAxis(-50, 200, 'zero', { minHalfSpan: 1.0 });
    expect(revP.min).toBeLessThan(0);
    expect(revP.ticks).toContain(0);
  });

  it('allows 0 off-screen in tight FIT mode while keeping clean 1-2-5 ticks', () => {
    const ax = computeNiceYAxis(49.85, 50.15, 'fit');
    expect(ax.min).toBeGreaterThan(49);
    expect(ax.max).toBeLessThan(51);
    expect(ax.step).toBeCloseTo(0.1, 6);
    expect(ax.ticks).toContain(50);
  });

  it('aligns dual axes to the exact same divCount', () => {
    const vAx = computeNiceYAxis(1.1, 55.2, 'zero');
    const iAx = computeNiceYAxis(0.04, 0.06, 'zero', { forcedDivCount: vAx.divCount });
    expect(iAx.divCount).toBe(vAx.divCount);
    expect(iAx.ticks.length).toBe(vAx.ticks.length);
    expect(iAx.min).toBe(0);
  });

  it('computes clean 1-2-5 X ticks and 20 dB FFT ticks', () => {
    const xt = computeNiceXTicks(0, 40.96, 5);
    expect(xt.step).toBe(10);
    expect(xt.ticks).toEqual([0, 10, 20, 30, 40]);

    const fft = computeFftDbAxis(14);
    expect(fft.step).toBe(20);
    expect(fft.ticks).toEqual([-80, -60, -40, -20, 0, 20]);
  });
});
