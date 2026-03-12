const REVALIDATE_SECONDS = 600;
const DECIMALS = 18;

const BURN_BASE_URL =
  "https://explorer-api.mainnet.seda.xyz/main/trpc/dataRequest.accumulatedBurn";

export type BurnMetrics = {
  burn30d: number | null;
  burn7d: number | null;
  burnAllTime: number | null;
};

function maybeNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseBurnAmount(payload: unknown): number {
  if (!payload || typeof payload !== "object") {
    throw new Error("Unexpected burn payload shape");
  }

  const root = payload as Record<string, unknown>;
  const burnRaw =
    (root.result as Record<string, unknown> | undefined)?.data &&
    ((root.result as Record<string, unknown>).data as Record<string, unknown>).burn;

  const parsed = maybeNumber(burnRaw);
  if (parsed === null) {
    throw new Error("Unable to parse burn value");
  }

  return parsed / 10 ** DECIMALS;
}

function burnUrl(days: number | "all"): string {
  return `${BURN_BASE_URL}?input=${encodeURIComponent(JSON.stringify({ days }))}`;
}

async function fetchBurn(url: string): Promise<number> {
  const response = await fetch(url, { next: { revalidate: REVALIDATE_SECONDS } });
  if (!response.ok) {
    throw new Error(`Burn endpoint failed (${response.status})`);
  }
  const payload = await response.json();
  return parseBurnAmount(payload);
}

async function fetchBurnByDays(days: number | "all"): Promise<number> {
  return fetchBurn(burnUrl(days));
}

async function fetchRollingBurn7dFromDaily(): Promise<number> {
  // Build the rolling 7d burn from 1d accumulations at load time.
  const cumulative = await Promise.all(
    Array.from({ length: 7 }, (_, idx) => fetchBurnByDays(idx + 1))
  );

  let total = 0;
  for (let i = 0; i < cumulative.length; i += 1) {
    const current = cumulative[i] ?? 0;
    const previous = i === 0 ? 0 : cumulative[i - 1] ?? 0;
    total += Math.max(current - previous, 0);
  }
  return total;
}

export async function getBurnMetrics(): Promise<BurnMetrics> {
  const [burn30dResult, burn7dResult, burnAllTimeResult] = await Promise.allSettled([
    fetchBurnByDays(30),
    fetchRollingBurn7dFromDaily(),
    fetchBurnByDays("all")
  ]);

  return {
    burn30d: burn30dResult.status === "fulfilled" ? burn30dResult.value : null,
    burn7d: burn7dResult.status === "fulfilled" ? burn7dResult.value : null,
    burnAllTime: burnAllTimeResult.status === "fulfilled" ? burnAllTimeResult.value : null
  };
}
