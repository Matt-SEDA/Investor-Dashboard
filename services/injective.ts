import { helixTickers } from "@/config/markets";
import type { IncludedMarket, MarketActivity } from "@/services/types";

const INJECTIVE_MARKETS_URL =
  "https://lcd.injective.network/injective/exchange/v1beta1/derivative/markets?status=Active";
const CHRONOS_SENTRY_BASE =
  "https://sentry.exchange.grpc-web.injective.network/api/chronos/v1/derivative";
const REVALIDATE_SECONDS = 600;

type InjectiveMarketRecord = {
  market?: {
    market_id?: string;
    ticker?: string;
    status?: string;
  };
};

function normalizeTicker(value: string): string {
  return value.replace(/^\$/, "").trim().toUpperCase();
}

function toMoneyTicker(value: string): string {
  return `$${normalizeTicker(value)}`;
}

function maybeNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function extractTicker(tickerRaw: string): string {
  return normalizeTicker(tickerRaw.split("/")[0] ?? tickerRaw);
}

function extractTimestamp(point: Record<string, unknown>): number | null {
  const direct = maybeNumber(point.timestamp) ?? maybeNumber(point.time) ?? maybeNumber(point.ts);
  if (direct !== null) return direct > 10_000_000_000 ? direct : direct * 1000;
  if (typeof point.date === "string") {
    const parsed = Date.parse(point.date);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return null;
}

function extractPointVolume(point: Record<string, unknown>): number | null {
  const candidates = [point.volume, point.notionalVolume, point.quoteVolume, point.v];
  for (const candidate of candidates) {
    const parsed = maybeNumber(candidate);
    if (parsed !== null) return parsed;
  }
  return null;
}

function collectChartPoints(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) return payload.filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null);
  if (!payload || typeof payload !== "object") return [];
  const obj = payload as Record<string, unknown>;
  const candidates = [
    obj.marketSummary,
    obj.market_summary,
    obj.summary,
    obj.data,
    obj.points,
    obj.volumes,
    obj.history
  ];

  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate.filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null);
    }
    if (candidate && typeof candidate === "object") {
      const maybeArr = (candidate as Record<string, unknown>).history;
      if (Array.isArray(maybeArr)) {
        return maybeArr.filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null);
      }
    }
  }

  return [];
}

type HistoryPayload = {
  t?: number[];
  c?: number[];
  v?: number[];
};

function sumHistoryNotional30d(payload: unknown, startMs: number, endMs: number): number | null {
  if (!payload || typeof payload !== "object") return null;
  const history = payload as HistoryPayload;
  if (!Array.isArray(history.t) || !Array.isArray(history.c) || !Array.isArray(history.v)) {
    return null;
  }

  const len = Math.min(history.t.length, history.c.length, history.v.length);
  if (len === 0) return null;

  let total = 0;
  let hasAny = false;

  for (let i = 0; i < len; i += 1) {
    const tsSec = history.t[i];
    const close = history.c[i];
    const volume = history.v[i];
    if (!Number.isFinite(tsSec) || !Number.isFinite(close) || !Number.isFinite(volume)) continue;

    const tsMs = tsSec * 1000;
    if (tsMs < startMs || tsMs > endMs) continue;

    total += close * volume;
    hasAny = true;
  }

  return hasAny ? total : null;
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { next: { revalidate: REVALIDATE_SECONDS } });
  if (!response.ok) {
    throw new Error(`Injective request failed (${response.status})`);
  }
  return response.json();
}

async function fetchMarketVolume30d(marketId: string, startMs: number, endMs: number): Promise<number | null> {
  const fromSec = Math.floor(startMs / 1000);
  const toSec = Math.floor(endMs / 1000);
  const historyUrl = `${CHRONOS_SENTRY_BASE}/history?marketId=${marketId}&from=${fromSec}&to=${toSec}&resolution=1d`;

  try {
    const payload = await fetchJson(historyUrl);
    const total = sumHistoryNotional30d(payload, startMs, endMs);
    if (total !== null) return total;
  } catch {
    // Fall through to summary candidates below.
  }

  const candidates = [
    `${CHRONOS_SENTRY_BASE}/market_summary?marketId=${marketId}`,
    `${CHRONOS_SENTRY_BASE}/market_summary/${marketId}`
  ];

  for (const url of candidates) {
    try {
      const payload = await fetchJson(url);
      const points = collectChartPoints(payload);
      if (points.length === 0) continue;

      let total = 0;
      let hasAny = false;
      for (const point of points) {
        const ts = extractTimestamp(point);
        if (ts === null || ts < startMs || ts > endMs) continue;
        const volume = extractPointVolume(point);
        if (volume !== null) {
          total += volume;
          hasAny = true;
        }
      }
      if (hasAny) return total;
    } catch {
      // Try the next endpoint candidate.
    }
  }

  return null;
}

export async function getHelixActivity(startMs: number, endMs: number): Promise<MarketActivity> {
  const allowlist = new Set(helixTickers.map(normalizeTicker));
  const source = "Injective LCD + Chronos market summaries";

  const marketsResponse = await fetchJson(INJECTIVE_MARKETS_URL);
  const marketsRaw = (marketsResponse as { markets?: InjectiveMarketRecord[] }).markets ?? [];

  const filtered = marketsRaw
    .map((entry) => {
      const marketId = entry.market?.market_id;
      const tickerRaw = entry.market?.ticker;
      if (!marketId || !tickerRaw) return null;
      const ticker = extractTicker(tickerRaw);
      if (!allowlist.has(ticker)) return null;
      return { marketId, ticker };
    })
    .filter((value): value is { marketId: string; ticker: string } => Boolean(value));

  const rows = await Promise.all(
    filtered.map(async (entry): Promise<IncludedMarket> => {
      try {
        const volume30d = await fetchMarketVolume30d(entry.marketId, startMs, endMs);
        return {
          ticker: toMoneyTicker(entry.ticker),
          platform: "Helix",
          volume30d,
          source
        };
      } catch {
        return {
          ticker: toMoneyTicker(entry.ticker),
          platform: "Helix",
          volume30d: null,
          source
        };
      }
    })
  );

  const totalVolume = rows.reduce<number | null>((acc, row) => {
    if (row.volume30d === null) return acc;
    return (acc ?? 0) + row.volume30d;
  }, null);

  return {
    platform: "Helix",
    totalVolume30d: totalVolume,
    liveMarkets: rows.length,
    newMarkets30d: null,
    markets: rows
  };
}
