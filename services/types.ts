export type IncludedMarket = {
  ticker: string;
  platform: "Dreamcash" | "Helix";
  volume30d: number | null;
  source: string;
};

export type MarketActivity = {
  platform: "Dreamcash" | "Helix";
  totalVolume30d: number | null;
  liveMarkets: number;
  newMarkets30d: number | null;
  markets: IncludedMarket[];
};

export type ChainMetric = {
  current30d: number;
  previous30d: number;
  pctChange: number | null;
};
