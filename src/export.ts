import path from "node:path";
import { z } from "zod";
import { analyticsRequest, computeRange, metricColumns as COLS, queryTotals, relativeRange, rowCells, sliceFields, validateSlice, type Totals } from "./gsc/analytics.js";
import { csvRows, toCsv, writeFileAtomic, writePagedCsv } from "./csv.js";
import { generateDemo, DEMO_DATE_FROM, DEMO_DATE_TO, DEMO_PROPERTY } from "./demo.js";
import { MAX_ROW_LIMIT, type AnalyticsRequest, type GscClient } from "./gsc/api.js";
import { metaPath, readMeta, writeMeta, type Meta } from "./meta.js";
import { assertNotSymlink, resolveOutDir } from "./paths.js";
import { selectProperty } from "./property.js";
import { TOOL_ID } from "./version.js";

export { computeRange };

const ANONYMIZED_QUERIES = "Google omits anonymized queries from query rows; whole-period totals may therefore exceed the sum of those rows.";
const SAMPLE_ROWS = 5;
type Sample = { columns: string[]; rows: (string | number)[][] };
function sample(columns: string[], rows: (string | number)[][]): Sample {
  return { columns, rows: rows.slice(0, SAMPLE_ROWS).map((row) => row.map((v) => typeof v === "string" && v.length > 200 ? `${v.slice(0, 199)}…` : v)) };
}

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
  scope?: AnalyticsRequest["scope"];
  total_clicks: number | null;
  out_dir: string;
  files: Record<string, { path: string; rows: number }>;
  meta_path: string;
  synthetic?: true;
  totals?: Totals;
  samples?: Record<string, Sample>;
  warning?: string;
}

const datasetName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/, "Use 1–80 letters, digits, hyphens or underscores, starting with a letter or digit")
  .refine((name) => !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9]|gsc-queries|gsc-pages|gsc-query-page)$/i.test(name), "Reserved export or Windows device name");

export const customExportFields = sliceFields.extend({ name: datasetName.optional().describe("Custom filename base (default gsc-slice); only letters, digits, hyphens and underscores") });
export const customExportSchema = customExportFields.extend(relativeRange).superRefine(validateSlice);
export function hasCustomExport(a: z.output<typeof customExportFields>): boolean {
  return customExportFields.keyof().options.some((key) => a[key] !== undefined);
}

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
  includeSamples?: boolean;
  confineToCwd?: boolean;
}

async function exportAccess(o: Pick<ExportOptions, "gsc" | "property" | "now">) {
  const { siteUrl, permissionLevel } = selectProperty(await o.gsc.listSites(), o.property);
  return { property: siteUrl, permission_level: permissionLevel, checked_at: (o.now ?? new Date()).toISOString() };
}

export async function runExport(o: ExportOptions): Promise<ExportSummary> {
  const now = o.now ?? new Date();
  const { startDate, endDate } = computeRange(o.days, o.endOffset, now);
  const pageSize = o.pageSize ?? MAX_ROW_LIMIT;
  const base = { startDate, endDate, type: "web", dataState: "final" as const };
  const access = await exportAccess(o);
  const { property } = access;

  // Totals first, from a dimensionless query (one row for the whole period).
  const [total] = await o.gsc.query(property, { ...base, rowLimit: 1 });
  const metric = (key: typeof COLS[number]) => total ? total[key] ?? null : 0;
  const totals = { clicks: metric("clicks"), impressions: metric("impressions"), ctr: metric("ctr"), position: metric("position") };
  const totalClicks = totals.clicks;

  // Sequential on purpose: gentle on API quotas.
  const qRows = await o.gsc.queryAll(property, { ...base, dimensions: ["query"] }, pageSize);
  const pRows = await o.gsc.queryAll(property, { ...base, dimensions: ["page"] }, pageSize);
  const qpRows = await o.gsc.queryAll(property, { ...base, dimensions: ["query", "page"] }, pageSize);
  const guard = o.csvGuard ?? true;
  const cwd = o.cwd ?? process.cwd();
  // Recheck the MCP output directory after the API calls and before writing.
  const out = o.confineToCwd ? resolveOutDir(cwd, o.outDir).abs : path.resolve(cwd, o.outDir);
  const samples: Record<string, Sample> = {};
  const write = (file: string, cols: string[], rows: (string | number)[][]) => {
    if (o.includeSamples) samples[file] = sample(cols, rows);
    writeFileAtomic(path.join(out, file), toCsv(cols, rows, guard));
    return { path: path.join(o.outDir, file), rows: rows.length };
  };
  const files = {
    [FILES.queries]: write(FILES.queries, ["query", ...COLS], qRows.map((r) => rowCells(r, ["query"]))),
    [FILES.pages]: write(FILES.pages, ["page", ...COLS], pRows.map((r) => rowCells(r, ["page"]))),
    [FILES.queryPage]: write(FILES.queryPage, ["query", "page", ...COLS], qpRows.map((r) => rowCells(r, ["query", "page"]))),
  };

  const mp = metaPath(out);
  const fields: Meta = {
    ...access,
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
    anonymized_queries_note: ANONYMIZED_QUERIES,
    // a real export replaces anything left over from a demo run
    synthetic: undefined,
    status: undefined,
    demo_notice: undefined,
    scope: undefined,
  };
  const previous = readMeta(mp);
  writeMeta(mp, { ...(previous.property === property && previous.mode === "own" ? previous : {}), ...fields });
  return { property, mode: "own", date_from: startDate, date_to: endDate, data_state: "final", search_type: "web", total_clicks: totalClicks, out_dir: o.outDir, files, meta_path: path.join(o.outDir, "gsc-meta.json"), ...(o.includeSamples ? { totals, samples } : {}) };
}

export async function runCustomExport(o: Omit<ExportOptions, "days" | "endOffset">, a: z.output<typeof customExportSchema>) {
  const name = datasetName.parse(a.name ?? "gsc-slice");
  const cwd = o.cwd ?? process.cwd();
  const { abs, rel } = resolveOutDir(cwd, o.outDir, true);
  const csv = `${name}.csv`;
  const meta = `${name}.meta.json`;
  const csvFile = path.join(abs, csv);
  const metaFile = path.join(abs, meta);
  const checkPaths = () => {
    resolveOutDir(cwd, o.outDir, true);
    assertNotSymlink(csvFile);
    assertNotSymlink(metaFile);
  };
  checkPaths();

  const now = o.now ?? new Date();
  const { req, scopeWarning } = analyticsRequest(a, 90, now);
  const pageSize = o.pageSize ?? MAX_ROW_LIMIT;
  const access = await exportAccess(o);
  const totals = await queryTotals(o.gsc, access.property, req);
  let rows = 0;
  const firstRows: (string | number)[][] = [];
  const columns = [...req.dimensions, ...COLS];
  async function* chunks() {
    for await (const page of o.gsc.queryPages(access.property, req, pageSize)) {
      rows += page.length;
      const cells = page.map((r) => rowCells(r, req.dimensions));
      if (o.includeSamples && firstRows.length < SAMPLE_ROWS) firstRows.push(...cells.slice(0, SAMPLE_ROWS - firstRows.length));
      yield csvRows(cells, o.csvGuard ?? true);
    }
  }
  checkPaths();
  await writePagedCsv(csvFile, columns, chunks(), checkPaths);
  const fields = {
    ...access,
    date_from: req.startDate,
    date_to: req.endDate,
    data_state: req.dataState,
    search_type: req.type,
    ...(req.scope ? { scope: req.scope } : {}),
    dimensions: req.dimensions,
    dimension_filter_groups: req.dimensionFilterGroups ?? [],
    aggregation_type: req.aggregationType ?? "auto",
    rows,
    row_counts: { [csv]: rows },
    totals,
    tool: TOOL_ID,
    retrieved_at: (o.now ?? new Date()).toISOString(),
    row_limit: pageSize,
    mode: "own" as const,
    auth: o.authId,
  };
  writeMeta(metaFile, fields);
  return {
    ...fields,
    total_clicks: totals.clicks,
    out_dir: rel,
    files: { [csv]: { path: path.join(rel, csv), rows } },
    meta_path: path.join(rel, meta),
    ...(scopeWarning ? { warning: scopeWarning } : {}),
    ...(o.includeSamples ? { samples: { [csv]: sample(columns, firstRows) } } : {}),
  } satisfies ExportSummary;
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
