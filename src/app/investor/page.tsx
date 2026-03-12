import Link from "next/link";
import { getSedaFeesAndRevenue } from "@/services/defillama";
import { getDreamcashActivity } from "@/services/hyperliquid";
import { getHelixActivity } from "@/services/injective";
import { getBurnMetrics } from "@/services/sedaExplorer";
import type { IncludedMarket } from "@/services/types";
import { formatNumber, formatPct, formatUsd } from "@/src/lib/format";

export const revalidate = 600;

type KPIProps = {
  title: string;
  value: string;
  subvalue?: string;
};

function KpiCard({ title, value, subvalue }: KPIProps) {
  return (
    <div className="glass rounded-xl p-4 sm:p-5">
      <p className="text-xs uppercase tracking-wide text-zinc-400">{title}</p>
      <p className="mt-2 text-2xl font-semibold">{value}</p>
      {subvalue ? <p className="mt-1 text-xs text-zinc-400">{subvalue}</p> : null}
    </div>
  );
}

function settleValue<T>(result: PromiseSettledResult<T>): T | null {
  return result.status === "fulfilled" ? result.value : null;
}

function sumNullable(a: number | null, b: number | null): number | null {
  if (a === null && b === null) return null;
  return (a ?? 0) + (b ?? 0);
}

function computeSplit(total: number | null, part: number | null): string {
  if (total === null || part === null || total === 0) return "—";
  return `${((part / total) * 100).toFixed(2)}%`;
}

type MergedMarketRow = {
  ticker: string;
  platforms: string;
  volume30d: number | null;
  sources: string;
};

function mergeMarkets(rows: IncludedMarket[]): MergedMarketRow[] {
  const byTicker = new Map<
    string,
    {
      ticker: string;
      platforms: Set<IncludedMarket["platform"]>;
      totalVolume: number;
      hasVolume: boolean;
      sources: Set<string>;
    }
  >();

  for (const row of rows) {
    const existing =
      byTicker.get(row.ticker) ??
      {
        ticker: row.ticker,
        platforms: new Set<IncludedMarket["platform"]>(),
        totalVolume: 0,
        hasVolume: false,
        sources: new Set<string>()
      };

    existing.platforms.add(row.platform);
    existing.sources.add(row.source);
    if (row.volume30d !== null) {
      existing.totalVolume += row.volume30d;
      existing.hasVolume = true;
    }

    byTicker.set(row.ticker, existing);
  }

  return Array.from(byTicker.values())
    .map((entry) => ({
      ticker: entry.ticker,
      platforms: Array.from(entry.platforms).sort().join(" + "),
      volume30d: entry.hasVolume ? entry.totalVolume : null,
      sources: Array.from(entry.sources).sort().join(" | ")
    }))
    .sort((a, b) => {
      if (a.volume30d === null && b.volume30d === null) return a.ticker.localeCompare(b.ticker);
      if (a.volume30d === null) return 1;
      if (b.volume30d === null) return -1;
      return b.volume30d - a.volume30d;
    });
}

export default async function InvestorPage() {
  const endMs = Date.now();
  const startMs = endMs - 30 * 24 * 60 * 60 * 1000;

  const [dreamcashResult, helixResult, feesRevenueResult, burnResult] = await Promise.allSettled([
    getDreamcashActivity(startMs, endMs),
    getHelixActivity(startMs, endMs),
    getSedaFeesAndRevenue(),
    getBurnMetrics()
  ]);

  const dreamcash = settleValue(dreamcashResult);
  const helix = settleValue(helixResult);
  const feesRevenue = settleValue(feesRevenueResult);
  const burns = settleValue(burnResult);

  const totalVolume = sumNullable(dreamcash?.totalVolume30d ?? null, helix?.totalVolume30d ?? null);
  const liveMarkets =
    (dreamcash?.liveMarkets ?? 0) + (helix?.liveMarkets ?? 0) > 0
      ? (dreamcash?.liveMarkets ?? 0) + (helix?.liveMarkets ?? 0)
      : null;

  const allMarkets: IncludedMarket[] = [...(dreamcash?.markets ?? []), ...(helix?.markets ?? [])];
  const mergedMarkets = mergeMarkets(allMarkets);

  const dreamcashSplit = computeSplit(totalVolume, dreamcash?.totalVolume30d ?? null);
  const helixSplit = computeSplit(totalVolume, helix?.totalVolume30d ?? null);
  const refreshedAt = new Date(endMs).toLocaleString();

  return (
    <div className="min-h-screen bg-black/30">
      <header className="sticky top-0 z-30 glass border-x-0 border-t-0">
        <div className="max-w-[1400px] mx-auto px-4 sm:px-6 py-3 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="h-8 w-8 rounded-lg bg-blue-500/25 border border-blue-300/20 flex items-center justify-center text-xs font-bold">
              SD
            </div>
            <div>
              <p className="text-sm font-semibold">SEDA Investor Dashboard</p>
              <p className="text-xs text-zinc-400">Rolling last 30 days</p>
            </div>
          </div>
          <div className="hidden sm:block text-xs text-zinc-400">Last updated: {refreshedAt}</div>
          <details className="sm:hidden relative">
            <summary className="list-none cursor-pointer h-9 w-9 rounded-lg glass flex items-center justify-center text-zinc-200">
              ☰
            </summary>
            <div className="absolute right-0 mt-2 w-56 glass rounded-xl p-3">
              <nav className="space-y-1 text-sm">
                <Link href="/investor" className="block px-3 py-2 rounded-lg bg-blue-500/20">
                  Investor
                </Link>
                <Link href="/" className="block px-3 py-2 rounded-lg hover:bg-white/5 text-zinc-300">
                  Home
                </Link>
              </nav>
            </div>
          </details>
        </div>
      </header>

      <div className="max-w-[1400px] mx-auto px-4 sm:px-6 py-6 grid grid-cols-1 lg:grid-cols-[240px_1fr] gap-6">
        <aside className="hidden lg:block">
          <div className="glass rounded-2xl p-4 sticky top-24">
            <p className="text-xs uppercase tracking-wide text-zinc-500">Navigation</p>
            <nav className="mt-3 space-y-1 text-sm">
              <Link href="/investor" className="block px-3 py-2 rounded-lg bg-blue-500/20">
                Investor Dashboard
              </Link>
              <Link href="/" className="block px-3 py-2 rounded-lg hover:bg-white/5 text-zinc-300">
                Home
              </Link>
            </nav>
            <div className="mt-6 text-xs text-zinc-400">
              <p>Window start: {new Date(startMs).toLocaleString()}</p>
              <p className="mt-1">Window end: {new Date(endMs).toLocaleString()}</p>
            </div>
          </div>
        </aside>

        <main className="space-y-6">
          <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
            <KpiCard title="Total Volume (30d)" value={formatUsd(totalVolume)} />
            <KpiCard title="Live Markets" value={formatNumber(liveMarkets)} />
            <KpiCard
              title="Chain Fees (30d)"
              value={formatUsd(feesRevenue?.fees30d?.current30d ?? null)}
              subvalue={`vs prior 30d: ${formatPct(feesRevenue?.fees30d?.pctChange ?? null)}`}
            />
            <KpiCard
              title="Chain Revenue (30d)"
              value={formatUsd(feesRevenue?.revenue30d?.current30d ?? null)}
              subvalue={`vs prior 30d: ${formatPct(feesRevenue?.revenue30d?.pctChange ?? null)}`}
            />
          </section>

          <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
            <KpiCard title="$SEDA Burned (30d)" value={formatNumber(burns?.burn30d ?? null)} />
            <KpiCard title="$SEDA Burned (7d)" value={formatNumber(burns?.burn7d ?? null)} />
            <KpiCard title="$SEDA Burned (all-time)" value={formatNumber(burns?.burnAllTime ?? null)} />
            <KpiCard
              title="Volume Split (30d)"
              value={`Dreamcash ${dreamcashSplit}`}
              subvalue={`Helix ${helixSplit}`}
            />
          </section>

          <section className="glass rounded-2xl p-4 sm:p-5">
            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div>
                <h2 className="text-lg font-semibold">Included Markets</h2>
                <p className="text-xs text-zinc-400 mt-1">
                  New markets (30d): Dreamcash {formatNumber(dreamcash?.newMarkets30d ?? null)} | Helix{" "}
                  {formatNumber(helix?.newMarkets30d ?? null)}
                </p>
              </div>
            </div>
            <div className="mt-4 overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="text-left text-zinc-400 border-b border-white/10">
                    <th className="py-3 pr-4 font-medium">Ticker</th>
                    <th className="py-3 pr-4 font-medium">Platform</th>
                    <th className="py-3 pr-4 font-medium">30d Volume</th>
                    <th className="py-3 pr-4 font-medium">Source</th>
                  </tr>
                </thead>
                <tbody>
                  {mergedMarkets.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-5 text-zinc-400">
                        No market rows available.
                      </td>
                    </tr>
                  ) : (
                    mergedMarkets.map((market) => (
                      <tr key={market.ticker} className="border-b border-white/5">
                        <td className="py-3 pr-4 font-medium">{market.ticker}</td>
                        <td className="py-3 pr-4">{market.platforms}</td>
                        <td className="py-3 pr-4">{formatUsd(market.volume30d)}</td>
                        <td className="py-3 pr-4 text-zinc-400">{market.sources}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </main>
      </div>
    </div>
  );
}
