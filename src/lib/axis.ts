export type YScaleMode = 'sym' | 'zero' | 'fit' | 'lock';

export interface AxisScale {
  min: number;
  max: number;
  step: number;
  ticks: number[];
  divCount: number;
}

export interface ManualYBounds {
  vMin: number;
  vMax: number;
  iMin: number;
  iMax: number;
  fftDbMin: number;
  fftDbMax: number;
  useManualFftDb: boolean;
}

export const DEFAULT_MANUAL_Y: ManualYBounds = {
  vMin: -400,
  vMax: 400,
  iMin: -10,
  iMax: 10,
  fftDbMin: -100,
  fftDbMax: 20,
  useManualFftDb: false,
};

/**
 * Snap a positive step size up to the nearest pure 1-2-5 × 10^k engineering step.
 */
export function niceStep125(roughStep: number): number {
  if (!Number.isFinite(roughStep) || roughStep <= 0) return 1;
  const exp = Math.floor(Math.log10(roughStep));
  const base = Math.pow(10, exp);
  const frac = roughStep / base;
  let nice: number;
  if (frac <= 1 + 1e-9) nice = 1;
  else if (frac <= 2 + 1e-9) nice = 2;
  else if (frac <= 5 + 1e-9) nice = 5;
  else nice = 10;
  return nice * base;
}

/**
 * Step a 1-2-5 scale value up (+1) or down (-1) by one oscilloscope detent
 * (e.g. 1 -> 2 -> 5 -> 10 -> 20 -> 50).
 */
export function step125Detent(current: number, dir: 1 | -1): number {
  const safe = niceStep125(Math.max(1e-6, Math.abs(current)));
  const exp = Math.floor(Math.log10(safe));
  const base = Math.pow(10, exp);
  const m = Math.round(safe / base);
  if (dir > 0) {
    if (m <= 1) return 2 * base;
    if (m <= 2) return 5 * base;
    return 10 * base;
  } else {
    if (m >= 5) return 2 * base;
    if (m >= 2) return 1 * base;
    return 0.5 * base;
  }
}

function buildTicks(min: number, step: number, divCount: number): number[] {
  const ticks: number[] = [];
  for (let i = 0; i <= divCount; i++) {
    const raw = min + i * step;
    // Snap floating-point residue near zero to exact 0
    const cleaned = Math.abs(raw) < step * 1e-7 ? 0 : Number(raw.toPrecision(10));
    ticks.push(cleaned);
  }
  return ticks;
}

function fitAxisForDivs(
  dataMin: number,
  dataMax: number,
  mode: 'sym' | 'zero' | 'fit',
  divCount: number,
  minHalfSpan: number,
): AxisScale {
  let lo = Number.isFinite(dataMin) ? dataMin : -minHalfSpan;
  let hi = Number.isFinite(dataMax) ? dataMax : minHalfSpan;
  if (lo > hi) [lo, hi] = [hi, lo];

  if (mode === 'sym') {
    const halfDivs = Math.max(1, Math.floor(divCount / 2));
    const maxAbs = Math.max(Math.abs(lo), Math.abs(hi), minHalfSpan);
    // Add 4% breathing room so peaks don't kiss the border
    const step = niceStep125((maxAbs * 1.04) / halfDivs);
    const actualDivs = halfDivs * 2;
    const min = -step * halfDivs;
    const max = step * halfDivs;
    return { min, max, step, ticks: buildTicks(min, step, actualDivs), divCount: actualDivs };
  }

  if (mode === 'zero') {
    if (lo > 0) lo = 0;
    if (hi < 0) hi = 0;
    // Ignore sub-2% opposite-sign noise around zero (e.g. -3 mW noise on a 0..1 W plot)
    // so 0 stays cleanly anchored at the baseline instead of shifting to the middle.
    const refSpan = Math.max(Math.abs(lo), Math.abs(hi), minHalfSpan);
    if (lo < 0 && -lo < refSpan * 0.025 && hi >= 0) lo = 0;
    if (hi > 0 && hi < refSpan * 0.025 && lo <= 0) hi = 0;
    if (hi - lo < minHalfSpan) {
      if (lo === 0) hi = minHalfSpan;
      else if (hi === 0) lo = -minHalfSpan;
      else {
        lo = -minHalfSpan;
        hi = minHalfSpan;
      }
    }
    const padHi = hi > 0 ? hi * 1.05 : 0;
    const padLo = lo < 0 ? lo * 1.05 : 0;

    let step = niceStep125((padHi - padLo) / divCount);
    // Ensure integer multiples of step cover [padLo, padHi] within divCount steps (anchored to 0!)
    let negDivs = Math.ceil(Math.max(0, -padLo) / step);
    let posDivs = Math.ceil(Math.max(0, padHi) / step);
    while (negDivs + posDivs > divCount) {
      step = step125Detent(step, 1);
      negDivs = Math.ceil(Math.max(0, -padLo) / step);
      posDivs = Math.ceil(Math.max(0, padHi) / step);
    }
    // Distribute any leftover divisions cleanly while keeping 0 anchored on a gridline
    let slack = divCount - (negDivs + posDivs);
    while (slack > 0) {
      if (padLo >= 0) {
        posDivs++;
      } else if (padHi <= 0) {
        negDivs++;
      } else if (posDivs <= negDivs) {
        posDivs++;
      } else {
        negDivs++;
      }
      slack--;
    }
    const min = negDivs === 0 ? 0 : -negDivs * step;
    const max = posDivs === 0 ? 0 : posDivs * step;
    return { min, max, step, ticks: buildTicks(min, step, divCount), divCount };
  }

  // mode === 'fit' (tight auto-range, 0 optional, still strict 1-2-5 ticks)
  const span = Math.max(hi - lo, minHalfSpan);
  const pad = span * 0.06;
  const pLo = lo - pad;
  const pHi = hi + pad;
  let step = niceStep125((pHi - pLo) / divCount);
  let minIdx = Math.floor(pLo / step);
  let maxIdx = Math.ceil(pHi / step);
  while (maxIdx - minIdx > divCount) {
    step = step125Detent(step, 1);
    minIdx = Math.floor(pLo / step);
    maxIdx = Math.ceil(pHi / step);
  }
  const slack = divCount - (maxIdx - minIdx);
  if (slack > 0) {
    const addLow = Math.floor(slack / 2);
    const addHigh = slack - addLow;
    minIdx -= addLow;
    maxIdx += addHigh;
  }
  const min = minIdx * step;
  const max = maxIdx * step;
  return { min, max, step, ticks: buildTicks(min, step, divCount), divCount };
}

/**
 * Compute an optimal 1-2-5 Y-axis scale. Picks divCount from {4, 5, 6} (or {4, 6} for symmetric)
 * to maximize plot fill while keeping every tick a clean 1-2-5 multiple.
 * Pass `forcedDivCount` on a secondary axis so left & right Y-axes share exact gridlines!
 */
export function computeNiceYAxis(
  dataMin: number,
  dataMax: number,
  mode: YScaleMode,
  opts: { forcedDivCount?: number; minHalfSpan?: number; lockedBounds?: [number, number] } = {},
): AxisScale {
  const minHalfSpan = opts.minHalfSpan ?? 0.05;

  if (mode === 'lock' && opts.lockedBounds) {
    const [lMin, lMax] = opts.lockedBounds;
    const divCount = opts.forcedDivCount ?? 4;
    const span = Math.max(1e-6, lMax - lMin);
    const step = span / divCount;
    return { min: lMin, max: lMax, step, ticks: buildTicks(lMin, step, divCount), divCount };
  }

  const effMode: 'sym' | 'zero' | 'fit' = mode === 'lock' ? 'fit' : mode;
  if (opts.forcedDivCount !== undefined) {
    return fitAxisForDivs(dataMin, dataMax, effMode, opts.forcedDivCount, minHalfSpan);
  }

  const candidates = effMode === 'sym' ? [4, 6] : [4, 5, 6];
  const rawSpan = Math.max(
    minHalfSpan,
    effMode === 'sym'
      ? 2 * Math.max(Math.abs(dataMin), Math.abs(dataMax))
      : effMode === 'zero'
        ? Math.max(0, dataMax) - Math.min(0, dataMin)
        : dataMax - dataMin,
  );

  let best: AxisScale | null = null;
  let bestScore = -Infinity;
  for (const d of candidates) {
    const cand = fitAxisForDivs(dataMin, dataMax, effMode, d, minHalfSpan);
    const fill = rawSpan / Math.max(1e-9, cand.max - cand.min);
    // Prefer fill around 0.65..0.94 with slight tie-break preference for 4 or 5 divisions
    const score = fill - (d === 6 ? 0.015 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best!;
}

/**
 * Compute clean 1-2-5 ticks for a continuous X-axis (time, frequency, or rolling seconds).
 * Returns exact tick values within [min, max] so vertical major gridlines sit on round numbers!
 */
export function computeNiceXTicks(min: number, max: number, targetTicks = 6): { step: number; ticks: number[] } {
  const span = max - min;
  if (!Number.isFinite(span) || span <= 0) return { step: 1, ticks: [min] };
  const step = niceStep125(span / Math.max(2, targetTicks));
  const first = Math.ceil(min / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = first; v <= max + step * 1e-6; v += step) {
    const cleaned = Math.abs(v) < step * 1e-7 ? 0 : Number(v.toPrecision(10));
    if (cleaned >= min - step * 1e-6 && cleaned <= max + step * 1e-6) {
      ticks.push(cleaned);
    }
    if (ticks.length > 24) break;
  }
  return { step, ticks };
}

/**
 * Compute clean 10 dB or 20 dB FFT Y-axis aligned to multiples of step.
 */
export function computeFftDbAxis(
  peakDb: number,
  manual?: { min: number; max: number },
): AxisScale {
  if (manual && manual.max > manual.min) {
    const span = manual.max - manual.min;
    const step = span <= 60 ? 10 : 20;
    const divCount = Math.max(2, Math.min(8, Math.round(span / step)));
    const actualStep = span / divCount;
    return {
      min: manual.min,
      max: manual.max,
      step: actualStep,
      ticks: buildTicks(manual.min, actualStep, divCount),
      divCount,
    };
  }
  const yMax = Math.ceil((Math.max(-60, peakDb) + 5) / 20) * 20;
  const step = 20;
  const divCount = 5; // 100 dB dynamic range: e.g. -80, -60, -40, -20, 0, 20 dB
  const yMin = yMax - step * divCount;
  return { min: yMin, max: yMax, step, ticks: buildTicks(yMin, step, divCount), divCount };
}

/**
 * Format an axis tick cleanly according to its step size (no "-0.0 V", no unnecessary decimals).
 */
export function formatAxisTick(value: number, step: number, unit = ''): string {
  const v = Math.abs(value) < Math.max(step * 1e-6, 1e-12) ? 0 : value;
  const absStep = Math.abs(step);
  let decimals = 0;
  if (absStep < 1) {
    decimals = Math.min(4, Math.max(0, Math.ceil(-Math.log10(absStep) - 1e-9)));
  }
  const numStr = v.toFixed(decimals);
  return unit ? `${numStr} ${unit}` : numStr;
}
