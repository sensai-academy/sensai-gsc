/**
 * Deterministic SYNTHETIC dataset for a fictional site. Nothing here comes from Google or from a real site.
 * Same code -> same output, always.
 */
export const DEMO_PROPERTY = "sc-domain:aurora-trail-demo.example";
export const DEMO_DATE_FROM = "2026-09-01";
export const DEMO_DATE_TO = "2026-11-29";

export interface DemoRow {
  query: string;
  page: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}
export interface DemoData {
  queries: { query: string; clicks: number; impressions: number; ctr: number; position: number }[];
  pages: { page: string; clicks: number; impressions: number; ctr: number; position: number }[];
  queryPage: DemoRow[];
  totalClicks: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PRODUCTS = [
  "trail running shoes", "hiking boots", "waterproof jacket", "trekking poles", "day pack",
  "sleeping bag", "camping tent", "water filter", "headlamp", "merino socks",
  "rain poncho", "gaiters", "camp stove", "insulated bottle", "first aid kit",
  "sun hat", "fleece pullover", "ultralight tarp", "gps watch", "trail map",
];
const MODIFIERS = [
  "best", "cheap", "review", "for beginners", "for women", "for men", "size guide",
  "vs", "how to choose", "buy online", "sale", "lightweight",
];
const GUIDES = [
  "how-to-choose-hiking-boots", "packing-list-weekend-hike", "trail-safety-basics", "how-to-waterproof-gear",
  "beginner-trekking-guide", "camp-cooking-tips", "reading-a-trail-map", "layering-for-cold-weather",
  "caring-for-your-gear", "best-trails-this-autumn",
];

const slug = (s: string): string => s.replace(/\s+/g, "-");
const round = (n: number, d: number): number => Math.round(n * 10 ** d) / 10 ** d;

export function generateDemo(): DemoData {
  const rand = mulberry32(20261201);
  const base = "https://aurora-trail-demo.example";
  const productPages = PRODUCTS.map((p) => `${base}/shop/${slug(p)}/`);
  const guidePages = GUIDES.map((g) => `${base}/guides/${g}/`);

  // 20 products x 12 modifiers = 240 distinct queries
  const all: { query: string; product: number }[] = [];
  PRODUCTS.forEach((p, i) => MODIFIERS.forEach((m) => all.push({ query: m === "vs" ? `${p} vs alternatives` : `${m} ${p}`, product: i })));
  // deterministic shuffle so rank is not simply product order
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [all[i], all[j]] = [all[j] as (typeof all)[number], all[i] as (typeof all)[number]];
  }

  const queryPage: DemoRow[] = [];
  all.forEach((q, rank) => {
    const total = Math.max(3, Math.floor((24000 / (rank + 1) ** 0.85) * (0.7 + rand() * 0.6)));
    const basePos = 1.2 + Math.sqrt(rank) * 1.1 + rand() * 2;
    const targets: string[] = [productPages[q.product] as string];
    if (rand() < 0.45) targets.push(guidePages[Math.floor(rand() * guidePages.length)] as string);
    targets.forEach((page, k) => {
      const share = k === 0 ? (targets.length === 1 ? 1 : 0.7) : 0.3;
      const impressions = Math.max(1, Math.round(total * share));
      const position = basePos + k * 2.5;
      const ctr = Math.min(0.5, Math.max(0.002, 0.32 * Math.exp(-0.28 * (position - 1)) * (0.8 + rand() * 0.4)));
      const clicks = Math.round(impressions * ctr);
      queryPage.push({ query: q.query, page, clicks, impressions, ctr: round(clicks / impressions, 6), position: round(position, 2) });
    });
  });

  const agg = <K extends string>(key: (r: DemoRow) => string, name: K) => {
    const m = new Map<string, { clicks: number; impressions: number; posW: number }>();
    for (const r of queryPage) {
      const k = key(r);
      const e = m.get(k) ?? { clicks: 0, impressions: 0, posW: 0 };
      e.clicks += r.clicks;
      e.impressions += r.impressions;
      e.posW += r.position * r.impressions;
      m.set(k, e);
    }
    return [...m.entries()]
      .map(([k, e]) => ({
        [name]: k,
        clicks: e.clicks,
        impressions: e.impressions,
        ctr: round(e.clicks / e.impressions, 6),
        position: round(e.posW / e.impressions, 2),
      }) as Record<K, string> & { clicks: number; impressions: number; ctr: number; position: number })
      .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions || String(a[name]).localeCompare(String(b[name])));
  };

  const queries = agg((r) => r.query, "query");
  const pages = agg((r) => r.page, "page");
  queryPage.sort((a, b) => b.clicks - a.clicks || a.query.localeCompare(b.query) || a.page.localeCompare(b.page));
  const totalClicks = queries.reduce((s, r) => s + r.clicks, 0);
  return { queries, pages, queryPage, totalClicks };
}
