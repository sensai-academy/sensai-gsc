import path from "node:path";
import { UserError } from "./errors.js";
import { toCsv, writeFileAtomic } from "./csv.js";
import { generateDemo, DEMO_DATE_FROM, DEMO_DATE_TO, DEMO_PROPERTY } from "./demo.js";
import { MAX_ROW_LIMIT, type GscClient, type Row } from "./gsc/api.js";
import { metaPath, readMeta, writeMeta, type Meta } from "./meta.js";
import { selectProperty } from "./property.js";
import { TOOL_ID } from "./version.js";

export const FILES = {
  queries: "gsc-queries.csv",
  pages: "gsc-pages.csv",
  queryPage: "gsc-query-page.csv",
} as const;

export interface ExportSummary {
  property: string;
  mode: "own" | "demo";
  date_from: string;
  date_to: string;
  data_state: string;
  search_type: string;
  total_clicks: number | null;
  out_dir: string;
  files: Record<string, { path: string; rows: number }>;
  meta_path: string;
  synthetic?: true;
}

const isoDay = (d: Date): string => d.toISOString().slice(0, 10);

/** Range ends `endOffset` days before today (recent days are incomplete) and covers `days` days inclusive. */
export function computeRange(days: number, endOffset: number, now: Date = new Date()): { startDate: string; endDate: string } {
  if (!Number.isInteger(days) || days < 1 || days > 500) throw new UserError(`--days must be a whole number from 1 to 500 (got ${days})`);
  if (!Number.isInteger(endOffset) || endOffset < 0 || endOffset > 30) throw new UserError(`--end-offset must be a whole number from 0 to 30 (got ${endOffset})`);
  const day = 86_400_000;
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const end = todayUtc - endOffset * day;
  const start = end - (days - 1) * day;
  return { startDate: isoDay(new Date(start)), endDate: isoDay(new Date(end)) };
}

const COLS = ["clicks", "impressions", "ctr", "position"] as const;
const metricsOf = (r: Row): (number | string)[] => [r.clicks ?? "", r.impressions ?? "", r.ctr ?? "", r.position ?? ""];

export interface ExportOptions {
  gsc: GscClient;
  property?: string | undefined;
  days: number;
  endOffset: number;
  outDir: string;
  /** Base for a relative outDir (default: process.cwd()). */
  cwd?: string;
  authId: "oauth" | "service_account";
  now?: Date;
  pageSize?: number;
  csvGuard?: boolean;
}

export async function runExport(o: ExportOptions): Promise<ExportSummary> {
  const now = o.now ?? new Date();
  const { startDate, endDate } = computeRange(o.days, o.endOffset, now);
  const pageSize = o.pageSize ?? MAX_ROW_LIMIT;
  const base = { startDate, endDate, type: "web", dataState: "final" as const };
  const { siteUrl: property, permissionLevel } = selectProperty(await o.gsc.listSites(), o.property);
  const checkedAt = (o.now ?? new Date()).toISOString();

  // Totals first, from a dimensionless query (one row for the whole period).
  const [total] = await o.gsc.query(property, { ...base, rowLimit: 1 });
  const totalClicks = total ? total.clicks ?? null : 0;

  // Sequential on purpose: gentle on API quotas.
  const qRows = await o.gsc.queryAll(property, { ...base, dimensions: ["query"] }, pageSize);
  const pRows = await o.gsc.queryAll(property, { ...base, dimensions: ["page"] }, pageSize);
  const qpRows = await o.gsc.queryAll(property, { ...base, dimensions: ["query", "page"] }, pageSize);
  const guard = o.csvGuard ?? true;
  const out = path.resolve(o.cwd ?? process.cwd(), o.outDir);
  const write = (file: string, cols: string[], rows: (string | number)[][]) => {
    writeFileAtomic(path.join(out, file), toCsv(cols, rows, guard));
    return { path: path.join(o.outDir, file), rows: rows.length };
  };
  const files = {
    [FILES.queries]: write(FILES.queries, ["query", ...COLS], qRows.map((r) => [r.keys?.[0] ?? "", ...metricsOf(r)])),
    [FILES.pages]: write(FILES.pages, ["page", ...COLS], pRows.map((r) => [r.keys?.[0] ?? "", ...metricsOf(r)])),
    [FILES.queryPage]: write(FILES.queryPage, ["query", "page", ...COLS], qpRows.map((r) => [r.keys?.[0] ?? "", r.keys?.[1] ?? "", ...metricsOf(r)])),
  };

  const mp = metaPath(out);
  const fields: Meta = {
    property,
    permission_level: permissionLevel,
    checked_at: checkedAt,
    date_from: startDate,
    date_to: endDate,
    data_state: "final",
    search_type: "web",
    retrieved_at: (o.now ?? new Date()).toISOString(),
    tool: TOOL_ID,
    row_limit: pageSize,
    mode: "own",
    auth: o.authId,
    total_clicks: totalClicks,
    row_counts: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v.rows])),
    // a real export replaces anything left over from a demo run
    synthetic: undefined,
    status: undefined,
    demo_notice: undefined,
  };
  const previous = readMeta(mp);
  writeMeta(mp, { ...(previous.property === property && previous.mode === "own" ? previous : {}), ...fields });
  return { property, mode: "own", date_from: startDate, date_to: endDate, data_state: "final", search_type: "web", total_clicks: totalClicks, out_dir: o.outDir, files, meta_path: path.join(o.outDir, "gsc-meta.json") };
}

export function runDemoExport(outDir: string, now: Date = new Date(), cwd: string = process.cwd()): ExportSummary {
  const d = generateDemo();
  const out = path.resolve(cwd, outDir);
  const write = (file: string, cols: string[], rows: (string | number)[][]) => {
    writeFileAtomic(path.join(out, file), toCsv(cols, rows));
    return { path: path.join(outDir, file), rows: rows.length };
  };
  const files = {
    [FILES.queries]: write(FILES.queries, ["query", ...COLS], d.queries.map((r) => [r.query, r.clicks, r.impressions, r.ctr, r.position])),
    [FILES.pages]: write(FILES.pages, ["page", ...COLS], d.pages.map((r) => [r.page, r.clicks, r.impressions, r.ctr, r.position])),
    [FILES.queryPage]: write(FILES.queryPage, ["query", "page", ...COLS], d.queryPage.map((r) => [r.query, r.page, r.clicks, r.impressions, r.ctr, r.position])),
  };
  writeMeta(metaPath(out), {
    property: DEMO_PROPERTY,
    permission_level: null,
    auth: null,
    checked_at: null,
    date_from: DEMO_DATE_FROM,
    date_to: DEMO_DATE_TO,
    data_state: "final",
    search_type: "web",
    retrieved_at: now.toISOString(),
    tool: TOOL_ID,
    row_limit: MAX_ROW_LIMIT,
    mode: "demo",
    synthetic: true,
    demo_notice: "SYNTHETIC DATA for a fictional site. Not from Google Search Console. Do not draw real-world conclusions.",
    total_clicks: d.totalClicks,
    row_counts: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v.rows])),
  });
  return { property: DEMO_PROPERTY, mode: "demo", synthetic: true, date_from: DEMO_DATE_FROM, date_to: DEMO_DATE_TO, data_state: "final", search_type: "web", total_clicks: d.totalClicks, out_dir: outDir, files, meta_path: path.join(outDir, "gsc-meta.json") };
}
