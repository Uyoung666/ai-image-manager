import { monitorEventLoopDelay } from "node:perf_hooks";

// Keep only numeric samples for one reporting window. No paths or photo data.
const samples = new Map<string, number[]>();
let saved = 0;
let started = 0;
let delay: ReturnType<typeof monitorEventLoopDelay> | undefined;

export function startIndexMetrics() {
  started = performance.now();
  delay = monitorEventLoopDelay({ resolution: 25 });
  delay.enable();
}

export function summarizeMetric(values: number[]) {
  values.sort((a, b) => a - b);
  const quantile = (q: number) =>
    Math.round(values[Math.ceil(q * values.length) - 1] * 10) / 10;
  return {
    n: values.length,
    p50: quantile(0.5),
    p95: quantile(0.95),
    max: quantile(1),
  };
}

function report() {
  if (!(delay && samples.size)) {
    return;
  }
  const now = performance.now();
  const metrics = Object.fromEntries(
    Array.from(samples, ([key, values]) => [key, summarizeMetric(values)])
  );
  console.info("[AI] Index timing summary", {
    ...metrics,
    persistedPerSecond: Math.round((1000 * saved) / Math.max(1, now - started)),
    eventLoopDelayMs: {
      p50: Math.round(delay.percentile(50) / 1e6),
      p95: Math.round(delay.percentile(95) / 1e6),
      max: Math.round(delay.max / 1e6),
    },
  });
  delay.reset();
  started = now;
  samples.clear();
  saved = 0;
}

export function sampleIndexMetrics(
  stats: Record<string, number>,
  persisted = 0
) {
  if (!delay) {
    return;
  }
  let full = false;
  saved += persisted;
  for (const [key, value] of Object.entries(stats)) {
    if (!Number.isFinite(value)) {
      continue;
    }
    const values = samples.get(key) ?? [];
    full = values.push(value) >= 256 || full;
    samples.set(key, values);
  }
  if (full) {
    report();
  }
}

export function finishIndexMetrics() {
  report();
  delay?.disable();
  delay = undefined;
}
