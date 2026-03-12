import { dreamcashFallbackTickers } from "@/config/markets";
import type { IncludedMarket, MarketActivity } from "@/services/types";

const HYPERLIQUID_INFO_URL = "https://api.hyperliquid.xyz/info";
const REVALIDATE_SECONDS = 600;

type HyperMetaAsset = Record<string, unknown>;
type HyperPerpDex = {
  name?: string;
  fullName?: string;
  assetToStreamingOiCap?: Array<[string, string]>;
} | null;

function normalizeTicker(value: string): string {
  const cleaned = value.replace(/^\$/, "").trim().toUpperCase();
  const parts = cleaned.split(":");
  return parts[parts.length - 1] ?? cleaned;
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

function readTickerFromMeta(asset: HyperMetaAsset): string | null {
  const keys = ["name", "coin", "symbol", "ticker", "token"] as const;
  for (const key of keys) {
    const maybe = asset[key];
    if (typeof maybe === "string" && maybe.trim()) {
      return normalizeTicker(maybe);
    }
  }
  return null;
}

function hasCashDexLabel(asset: HyperMetaAsset): boolean {
  const possibleFields: unknown[] = [
    asset.category,
    asset.categories,
    asset.label,
    asset.labels,
    asset.tags,
    asset.group,
    asset.groups,
    asset.dex,
    asset.marketType
  ];

  return possibleFields.some((field) => {
    if (typeof field === "string") {
      return field.toLowerCase().includes("cash dex");
    }
    if (Array.isArray(field)) {
      return field.some(
        (entry) =>
          (typeof entry === "string" && entry.toLowerCase().includes("cash dex")) ||
          (typeof entry === "object" &&
            entry !== null &&
            Object.values(entry).some(
              (nested) => typeof nested === "string" && nested.toLowerCase().includes("cash dex")
            ))
      );
    }
    if (typeof field === "object" && field !== null) {
      return Object.values(field).some(
        (nested) => typeof nested === "string" && nested.toLowerCase().includes("cash dex")
      );
    }
    return false;
  });
}

async function postInfo(payload: Record<string, unknown>): Promise<unknown> {
  const response = await fetch(HYPERLIQUID_INFO_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    next: { revalidate: REVALIDATE_SECONDS }
  });

  if (!response.ok) {
    throw new Error(`Hyperliquid request failed (${response.status})`);
  }

  return response.json();
}

function normalizeText(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function inferDreamcashDexNames(perpDexs: HyperPerpDex[]): string[] {
  const names = perpDexs
    .filter((dex): dex is Exclude<HyperPerpDex, null> => Boolean(dex))
    .filter((dex) => {
      const name = normalizeText(dex.name);
      const fullName = normalizeText(dex.fullName);
      return (
        name === "cash" ||
        fullName.includes("dreamcash") ||
        fullName.includes("cash dex") ||
        fullName.includes("cash")
      );
    })
    .map((dex) => dex.name)
    .filter((name): name is string => Boolean(name));

  return Array.from(new Set(names));
}

function extractAssetsFromPerpDex(perpDexs: HyperPerpDex[], dexName: string): string[] {
  const dex = perpDexs.find((candidate) => candidate?.name === dexName);
  if (!dex?.assetToStreamingOiCap || !Array.isArray(dex.assetToStreamingOiCap)) return [];
  return dex.assetToStreamingOiCap
    .map((entry) => (Array.isArray(entry) ? entry[0] : null))
    .filter((asset): asset is string => typeof asset === "string")
    .map((asset) => {
      const [, coin] = asset.split(":");
      return normalizeTicker(coin ?? asset);
    });
}

function extractUniverse(metaResponse: unknown): HyperMetaAsset[] {
  if (!Array.isArray(metaResponse)) return [];
  const meta = metaResponse[0];
  if (!meta || typeof meta !== "object") return [];
  const universe = (meta as Record<string, unknown>).universe;
  return Array.isArray(universe) ? (universe as HyperMetaAsset[]) : [];
}

function extractVolumeFromCandle(candle: unknown): number | null {
  if (!candle || typeof candle !== "object") return null;
  const obj = candle as Record<string, unknown>;
  // Preferred: direct quote/notional volume if available.
  const directCandidates = [obj.quoteVolume, obj.volumeUsd, obj.notionalVolume, obj.V];

  for (const candidate of directCandidates) {
    const parsed = maybeNumber(candidate);
    if (parsed !== null) return parsed;
  }

  // Fallback: 1d candle notional approximation = close * baseVolume.
  const close = maybeNumber(obj.c);
  const baseVolume = maybeNumber(obj.v);
  if (close !== null && baseVolume !== null) {
    return close * baseVolume;
  }

  return null;
}

async function fetchMarketVolume30d(symbol: string, startMs: number, endMs: number): Promise<number | null> {
  const body = {
    type: "candleSnapshot",
    req: {
      coin: symbol,
      interval: "1d",
      startTime: startMs,
      endTime: endMs
    }
  };

  const response = await postInfo(body);
  if (!Array.isArray(response)) return null;

  let total = 0;
  let hasAny = false;
  for (const candle of response) {
    const candleVolume = extractVolumeFromCandle(candle);
    if (candleVolume !== null) {
      total += candleVolume;
      hasAny = true;
    }
  }

  return hasAny ? total : null;
}

export async function getDreamcashActivity(startMs: number, endMs: number): Promise<MarketActivity> {
  const fallbackSet = new Set(dreamcashFallbackTickers.map(normalizeTicker));
  const source = "Hyperliquid /info (perpDexs + metaAndAssetCtxs + candleSnapshot)";
  let selectedPairs: Array<{ dexName: string; ticker: string }> = [];

  try {
    const perpDexs = (await postInfo({ type: "perpDexs" })) as HyperPerpDex[];
    const dreamcashDexNames = inferDreamcashDexNames(perpDexs);

    if (dreamcashDexNames.length > 0) {
      const discoveredPairs: Array<{ dexName: string; ticker: string }> = [];
      for (const dexName of dreamcashDexNames) {
        try {
          const metaResponse = await postInfo({ type: "metaAndAssetCtxs", dex: dexName });
          const universe = extractUniverse(metaResponse);
          const tickers = universe
            .map(readTickerFromMeta)
            .filter((ticker): ticker is string => Boolean(ticker));

          const resolved = tickers.length > 0 ? tickers : extractAssetsFromPerpDex(perpDexs, dexName);
          discoveredPairs.push(...resolved.map((ticker) => ({ dexName, ticker })));
        } catch {
          const resolved = extractAssetsFromPerpDex(perpDexs, dexName);
          discoveredPairs.push(...resolved.map((ticker) => ({ dexName, ticker })));
        }
      }
      selectedPairs = discoveredPairs;
    } else {
      // Legacy fallback path: detect "Cash DEX" labels in the default universe.
      const metaResponse = await postInfo({ type: "metaAndAssetCtxs" });
      const universe = extractUniverse(metaResponse);
      const labelMatchedUniverse = universe.filter((asset) => hasCashDexLabel(asset));
      const selectedUniverse =
        labelMatchedUniverse.length > 0
          ? labelMatchedUniverse
          : universe.filter((asset) => {
              const ticker = readTickerFromMeta(asset);
              return ticker !== null && fallbackSet.has(ticker);
            });

      selectedPairs = selectedUniverse
        .map(readTickerFromMeta)
        .filter((ticker): ticker is string => Boolean(ticker))
        .map((ticker) => ({ dexName: "", ticker }));
    }
  } catch {
    selectedPairs = dreamcashFallbackTickers.map((ticker) => ({
      dexName: "cash",
      ticker: normalizeTicker(ticker)
    }));
  }

  const dedupedPairs = Array.from(
    new Map(
      selectedPairs.map((pair) => [`${pair.dexName}:${pair.ticker}`, pair] as const)
    ).values()
  );

  const volumeRows = await Promise.all(
    dedupedPairs.map(async ({ dexName, ticker }): Promise<IncludedMarket> => {
      const marketSymbol = dexName ? `${dexName}:${ticker}` : ticker;
      try {
        const volume30d = await fetchMarketVolume30d(marketSymbol, startMs, endMs);
        return {
          ticker: toMoneyTicker(ticker),
          platform: "Dreamcash",
          volume30d,
          source
        };
      } catch {
        return {
          ticker: toMoneyTicker(ticker),
          platform: "Dreamcash",
          volume30d: null,
          source
        };
      }
    })
  );

  const totalVolume = volumeRows.reduce<number | null>((acc, row) => {
    if (row.volume30d === null) return acc;
    return (acc ?? 0) + row.volume30d;
  }, null);

  return {
    platform: "Dreamcash",
    totalVolume30d: totalVolume,
    liveMarkets: volumeRows.length,
    newMarkets30d: null,
    markets: volumeRows
  };
}
