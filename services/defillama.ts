import type { ChainMetric } from "@/services/types";

const REVALIDATE_SECONDS = 900;

type DefiLlamaMetricResult = {
  fees30d: ChainMetric | null;
  revenue30d: ChainMetric | null;
};

function maybeNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function computePctChange(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return ((current - previous) / previous) * 100;
}

function sumDailyRange(
  points: Array<[number, number]>,
  startSecInclusive: number,
  endSecExclusive: number
): number {
  return points.reduce((acc, [timestamp, value]) => {
    if (timestamp >= startSecInclusive && timestamp < endSecExclusive) {
      return acc + value;
    }
    return acc;
  }, 0);
}

function fromChartFallback(payload: unknown): ChainMetric | null {
  if (!payload || typeof payload !== "object") return null;
  const chart = (payload as Record<string, unknown>).totalDataChart;
  if (!Array.isArray(chart) || chart.length === 0) return null;

  const normalized = chart
    .map((point) => {
      if (!Array.isArray(point) || point.length < 2) return null;
      const ts = maybeNumber(point[0]);
      const val = maybeNumber(point[1]);
      if (ts === null || val === null) return null;
      return [ts, val] as [number, number];
    })
    .filter((point): point is [number, number] => Boolean(point));

  if (normalized.length === 0) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  const currentStart = nowSec - 30 * 24 * 60 * 60;
  const previousStart = nowSec - 60 * 24 * 60 * 60;

  const current30d = sumDailyRange(normalized, currentStart, nowSec);
  const previous30d = sumDailyRange(normalized, previousStart, currentStart);

  return {
    current30d,
    previous30d,
    pctChange: computePctChange(current30d, previous30d)
  };
}

async function fetchOverviewMetric(dataType: "dailyFees" | "dailyRevenue"): Promise<ChainMetric> {
  const candidates = [
    `https://api.llama.fi/overview/fees/seda?dataType=${dataType}`,
    `https://api.llama.fi/overview/fees/Seda?dataType=${dataType}`
  ];

  let lastError: Error | null = null;

  for (const url of candidates) {
    try {
      const response = await fetch(url, { next: { revalidate: REVALIDATE_SECONDS } });
      if (!response.ok) throw new Error(`DefiLlama request failed (${response.status})`);
      const payload = (await response.json()) as Record<string, unknown>;
      const protocol = Array.isArray(payload.protocols)
        ? (payload.protocols[0] as Record<string, unknown> | undefined)
        : undefined;

      const current30d = maybeNumber(protocol?.total30d);
      const previous30d = maybeNumber(protocol?.total60dto30d);

      if (current30d !== null && previous30d !== null) {
        return {
          current30d,
          previous30d,
          pctChange: computePctChange(current30d, previous30d)
        };
      }

      const chartMetric = fromChartFallback(payload);
      if (chartMetric) return chartMetric;
    } catch (error) {
      lastError = error as Error;
    }
  }

  throw lastError ?? new Error(`Unable to fetch DefiLlama metric ${dataType}`);
}

export async function getSedaFeesAndRevenue(): Promise<DefiLlamaMetricResult> {
  const [feesResult, revenueResult] = await Promise.allSettled([
    fetchOverviewMetric("dailyFees"),
    fetchOverviewMetric("dailyRevenue")
  ]);

  return {
    fees30d: feesResult.status === "fulfilled" ? feesResult.value : null,
    revenue30d: revenueResult.status === "fulfilled" ? revenueResult.value : null
  };
}
