import { z } from "zod";
import { UserError } from "../errors.js";
import { MAX_ROW_LIMIT, SearchConsoleApiError, type AnalyticsRequest, type GscClient, type Row } from "./api.js";

const filterDimension = z.enum(["query", "page", "country", "device", "searchAppearance", "brandedClassification"]);
const filter = z.strictObject({
  dimension: filterDimension,
  operator: z.enum(["equals", "notEquals", "contains", "notContains", "includingRegex", "excludingRegex"]).default("equals"),
  expression: z.string().min(1).max(4096).describe("ISO alpha-3 country code or DESKTOP/MOBILE/TABLET for exact matches; regex operators use RE2"),
});
const filterList = z.discriminatedUnion("dimension", [
  z.strictObject({ dimension: z.literal("country"), expressions: z.array(z.string().regex(/^[A-Z]{3}$/i, "Use a 3-letter country code")).min(1).max(1000) }),
  z.strictObject({ dimension: z.literal("device"), expressions: z.array(z.string().regex(/^(?:DESKTOP|MOBILE|TABLET)$/i, "Use DESKTOP, MOBILE or TABLET")).min(1).max(1000) }),
]);

export const relativeRange = {
  days: z.number().int().min(1).max(500).optional().describe("Prefer this for 'last N days' (or an approximate number of months); omit endOffset to end 3 days ago. Ignored with explicit dates."),
  endOffset: z.number().int().min(0, "Use an endOffset from 0 to 30 days").max(30, "endOffset max is 30 days; use startDate and endDate for older or previous comparison periods").optional().describe("Days before today to end the range (0–30, default 3 for typically final data). For older or previous comparison periods, use startDate and endDate instead."),
};

const calendarDate = z.iso.date({ error: ({ input }) => {
  const parts = typeof input === "string" && /^(\d{4})-(0[1-9]|1[0-2])-(\d{2})$/.exec(input);
  if (!parts || parts[1] === "0000") return "Use a real calendar date in YYYY-MM-DD format (for example 2024-02-29)";
  const first = `${parts[1]}-${parts[2]}-01`;
  const next = new Date(`${first}T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const last = new Date(next.getTime() - 86_400_000).toISOString().slice(0, 10);
  const month = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(first));
  return `${input} does not exist (${month} has ${last.slice(-2)} days); choose the intended date from ${first} to ${last}`;
} }).refine((value) => !value.startsWith("0000"), "Use a calendar year from 0001 through 9999 in YYYY-MM-DD format");

export const orderByField = z.strictObject({
  metric: z.enum(["clicks", "impressions", "ctr", "position"]),
  direction: z.enum(["asc", "desc"]).default("desc"),
}).optional().describe("Rank all available rows server-side before paging, e.g. {metric: 'impressions', direction: 'desc'}. Use position asc for the best average position.");

export const pageFields = {
  rowLimit: z.number().int().min(1).max(MAX_ROW_LIMIT).default(100),
  startRow: z.number().int().min(0).max(2 ** 31 - 1).optional().describe("Zero-based offset; use nextStartRow from the previous result"),
  orderBy: orderByField,
};

export async function performancePage(
  g: GscClient, property: string, req: AnalyticsRequest,
  { rowLimit, startRow = 0, orderBy }: { rowLimit: number; startRow?: number | undefined; orderBy?: z.output<typeof orderByField> },
) {
  if (orderBy) {
    // There is no Google API sort parameter. Ranking a single page would give misleading results.
    const first = await g.queryPage(property, { ...req, rowLimit: MAX_ROW_LIMIT, startRow: 0 });
    const available = first.rows.length === MAX_ROW_LIMIT
      ? await g.queryAll(property, req, MAX_ROW_LIMIT, first) : first.rows;
    const { metric, direction } = orderBy;
    const keyed = available.map((row) => ({ row, key: JSON.stringify(row.keys ?? []) }));
    keyed.sort((a, b) => {
      const x = a.row[metric], y = b.row[metric];
      if (x === undefined && y !== undefined) return 1;
      if (x !== undefined && y === undefined) return -1;
      const diff = ((x ?? 0) - (y ?? 0)) * (direction === "asc" ? 1 : -1);
      return diff || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    });
    return { ...first, rows: keyed.slice(startRow, startRow + rowLimit).map(({ row }) => row), hasMore: startRow + rowLimit < available.length };
  }
  const page = await g.queryPage(property, { ...req, rowLimit, startRow });
  const next = startRow + page.rows.length;
  const hasMore = page.rows.length === rowLimit && next <= 2 ** 31 - 1 &&
    (await g.query(property, { ...req, rowLimit: 1, startRow: next })).length > 0;
  return { ...page, hasMore };
}

const pacificDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
});

export function pacificDay(now: Date = new Date()): string {
  const { year, month, day } = Object.fromEntries(pacificDate.formatToParts(now).map(({ type, value }) => [type, value]));
  return `${year}-${month}-${day}`;
}

export const analyticsScope = z.enum(["overall", "generativeAi"]);
const AI_SCOPE_START = "2026-05-18";
const AI_SCOPE_TOO_EARLY = `generativeAi data starts on ${AI_SCOPE_START}; choose a later date range`;
const defaultDimensions = (scope: SliceInput["scope"]) => scope === "generativeAi" ? [] : ["query"];

export const sliceFields = z.strictObject({
  startDate: calendarDate.optional().describe("Inclusive YYYY-MM-DD (Pacific Time); use with endDate for exact dates and previous comparison periods."),
  endDate: calendarDate.optional().describe("Inclusive YYYY-MM-DD (Pacific Time); requires startDate. Dates less than 3 days old may be incomplete even with dataState final."),
  dimensions: z.array(z.enum([...filterDimension.options, "date", "hour"])).optional().describe("Group by these dimensions in order (default [\"query\"], or [] for generativeAi; [] requests totals). Use searchAppearance alone. Group by hour with hourly_all, without date (the hour key already includes the date)."),
  filters: z.array(filter).optional().describe("Shorthand for one AND group; don't combine with dimensionFilterGroups"),
  dimensionFilterGroups: z.array(z.strictObject({
    groupType: z.literal("and").default("and").describe("Google only supports and, not or"),
    filters: z.array(filter).optional(),
    filterLists: z.array(filterList).optional().describe("Exact match on any of expressions for country or device"),
  })).optional().describe("Every group must match"),
  searchType: z.enum(["web", "image", "video", "news", "discover", "googleNews", "webMultimodal"]).optional().describe("Default web"),
  scope: analyticsScope.optional().describe("Default overall (includes AI). Use generativeAi for AI Overviews / AI Mode or Discover AI features; web, webMultimodal or discover only, starting 2026-05-18, without queries or position."),
  aggregationType: z.enum(["auto", "byPage", "byProperty", "byNewsShowcasePanel"]).optional().describe("Default auto. Page-level totals can exceed property-level totals; compare like aggregations. byProperty cannot be used with page grouping/filtering, discover or googleNews."),
  dataState: z.enum(["final", "all", "hourly_all"]).optional().describe("Default final; all includes recent partial days; hourly_all includes recent partial hours (up to 10 days, use endOffset 0 for latest)"),
});

export type SliceInput = z.output<typeof sliceFields>;

export function validateSlice(a: SliceInput & { orderBy?: z.output<typeof orderByField> }, ctx: z.RefinementCtx): void {
  const issue = (field: keyof typeof a, message: string) => ctx.addIssue({ code: "custom", path: [field], message });
  const dims = a.dimensions ?? defaultDimensions(a.scope);
  const groups = a.dimensionFilterGroups ?? [];
  const filters = a.filters ?? groups.flatMap((g) => g.filters ?? []);
  const filterField = a.filters ? "filters" : "dimensionFilterGroups";
  const page = dims.includes("page") || filters.some((f) => f.dimension === "page");
  const news = a.searchType === "discover" || a.searchType === "googleNews";

  const datePair = "startDate and endDate must be provided together; supply the missing date or omit both to use days and endOffset";
  if (a.startDate && !a.endDate) issue("endDate", datePair);
  if (a.endDate && !a.startDate) issue("startDate", datePair);
  if (a.startDate && a.endDate) {
    if (a.startDate > a.endDate) issue("endDate", "startDate must be on or before endDate; pass the earlier date as startDate");
    const today = pacificDay(new Date());
    if (a.endDate > today) issue("endDate", `startDate and endDate must not be in the future (Pacific Time); choose ${today} or earlier, or use days with the default endOffset for final data`);
  }
  if (a.scope === "generativeAi") {
    if (a.endDate && a.endDate < AI_SCOPE_START) issue("endDate", AI_SCOPE_TOO_EARLY);
    if (a.searchType && !["web", "webMultimodal", "discover"].includes(a.searchType)) {
      issue("searchType", "generativeAi scope requires web, webMultimodal or discover");
    }
    for (const dimension of ["query", "searchAppearance", "brandedClassification"]) {
      if (dims.includes(dimension)) issue("dimensions", `generativeAi scope does not support grouping by ${dimension}; use page, date or country, or [] for totals`);
      if (filters.some((f) => f.dimension === dimension)) issue(filterField, `generativeAi scope does not support ${dimension} filters`);
    }
    if (a.searchType === "discover") {
      if (dims.includes("device")) issue("dimensions", "Discover does not support device grouping; use page, date or country");
      if (filters.some((f) => f.dimension === "device") || groups.some((g) => g.filterLists?.some((f) => f.dimension === "device"))) {
        issue(filterField, "Discover does not support device filters");
      }
    }
    if (a.orderBy?.metric === "position") issue("orderBy", "generativeAi scope has no position metric; order by clicks, impressions or CTR instead");
  }
  if (new Set(dims).size !== dims.length) issue("dimensions", "Dimensions must be unique");
  if (dims.includes("searchAppearance") && dims.length > 1) issue("dimensions", "Group by searchAppearance alone, then filter by that value to group by other dimensions");
  if (dims.includes("hour")) {
    if (dims.includes("date")) issue("dimensions", "Do not combine date and hour; group by hour instead of date because hourly rows already carry the date");
    if (a.dataState !== "hourly_all") issue("dataState", "Use hourly_all when grouping by hour");
  } else if (a.dataState === "hourly_all") {
    issue("dimensions", "Include hour in dimensions when using hourly_all");
  }
  if (a.filters !== undefined && a.dimensionFilterGroups !== undefined) issue("dimensionFilterGroups", "Provide filters or dimensionFilterGroups, not both");
  if (groups.some((g) => g.filterLists?.some((list) => filters.some((f) => f.dimension === list.dimension)))) {
    issue("dimensionFilterGroups", "Do not use the same dimension in both filters and filterLists");
  }
  const branded = filters.filter((f) => f.dimension === "brandedClassification");
  if (branded.some((f) => f.operator !== "equals" || !["BRANDED", "NON_BRANDED"].includes(f.expression))) {
    issue(filterField, "brandedClassification requires equals BRANDED or equals NON_BRANDED");
  }
  if ((branded.length || dims.includes("brandedClassification")) && filters.some((f) => f.dimension === "query")) {
    issue(filterField, "brandedClassification cannot be combined with a query filter");
  }
  if (a.aggregationType === "byProperty" && (page || news)) issue("aggregationType", "byProperty is incompatible with a page dimension/filter, discover, and googleNews; use auto");
  if (a.aggregationType === "byNewsShowcasePanel") {
    const appearances = filters.filter((f) => f.dimension === "searchAppearance");
    if (!news || page || !appearances.length || appearances.some((f) => f.operator !== "equals" || f.expression !== "NEWS_SHOWCASE")) {
      issue("aggregationType", "byNewsShowcasePanel requires discover or googleNews and a searchAppearance equals NEWS_SHOWCASE filter, without page grouping/filtering");
    }
  }
}

/** Keep the legacy UTC anchor for finalized data with a nonzero offset. */
export function computeRange(days: number, endOffset: number, now: Date = new Date(), usePacific = false): { startDate: string; endDate: string } {
  if (!Number.isInteger(days) || days < 1 || days > 500) throw new UserError(`--days must be a whole number from 1 to 500 (got ${days})`);
  if (!Number.isInteger(endOffset) || endOffset < 0 || endOffset > 30) throw new UserError(`--end-offset must be a whole number from 0 to 30 (got ${endOffset})`);
  const day = 86_400_000;
  const anchor = usePacific || endOffset === 0 ? pacificDay(now) : now.toISOString().slice(0, 10);
  const end = Date.parse(anchor) - endOffset * day;
  const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);
  return { startDate: isoDay(end - (days - 1) * day), endDate: isoDay(end) };
}

/** Warn on recent user-chosen end dates, not on the unchanged UTC-anchored default. */
export function finalDataNotice(endDate: string, dataState: string, now: Date, defaultEnd: boolean) {
  if (dataState !== "final") return {};
  const cutoff = computeRange(1, 3, now, true).endDate;
  const caution = `endDate ${endDate} is less than 3 days old in Pacific Time; even with dataState final, recent dates may be missing or incomplete. For typically final data, end on ${cutoff} or earlier.`;
  return { caution, warning: !defaultEnd && endDate > cutoff ? caution : undefined };
}

export function analyticsRequest(a: SliceInput & { days?: number | undefined; endOffset?: number | undefined }, defaultDays: number, now: Date = new Date()) {
  const fresh = a.dataState === "all" || a.dataState === "hourly_all";
  // Use Pacific calendar arithmetic for explicitly requested fresh data; retain the finalized course defaults.
  const range = a.startDate && a.endDate ? { startDate: a.startDate, endDate: a.endDate } :
    computeRange(a.days ?? defaultDays, a.endOffset ?? 3, now, fresh);
  const dimensionFilterGroups: NonNullable<AnalyticsRequest["dimensionFilterGroups"]> = a.dimensionFilterGroups ??
    (a.filters?.length ? [{ groupType: "and", filters: a.filters }] : []);
  let scopeWarning: string | undefined;
  if (a.scope === "generativeAi" && range.startDate < AI_SCOPE_START) {
    if (range.endDate < AI_SCOPE_START) throw new UserError(AI_SCOPE_TOO_EARLY);
    scopeWarning = `generativeAi data starts on ${AI_SCOPE_START}; startDate ${range.startDate} was moved to ${AI_SCOPE_START}.`;
    range.startDate = AI_SCOPE_START;
  }
  const req = {
    ...range,
    type: a.searchType ?? "web",
    dataState: a.dataState ?? "final",
    ...(a.scope ? { scope: a.scope } : {}),
    ...(a.aggregationType ? { aggregationType: a.aggregationType } : {}),
    ...(dimensionFilterGroups.length ? { dimensionFilterGroups } : {}),
    dimensions: a.dimensions ?? defaultDimensions(a.scope),
  } satisfies AnalyticsRequest;
  return { req, scopeWarning };
}

export const metricColumns = ["clicks", "impressions", "ctr", "position"] as const;

export function rowCells(r: Row, dimensions: string[]): (string | number)[] {
  return [...dimensions.map((_, i) => r.keys?.[i] ?? ""), ...metricColumns.map((key) => r[key] ?? "")];
}

export type Totals = Record<typeof metricColumns[number], number | null>;

export async function queryTotals(gsc: GscClient, property: string, { dimensions, ...base }: AnalyticsRequest): Promise<Totals> {
  // Auto would switch to property aggregation when removing a page grouping without a page filter.
  const pageGrouping = dimensions?.includes("page") && (!base.aggregationType || base.aggregationType === "auto") &&
    !base.dimensionFilterGroups?.some((g) => g.filters?.some((f) => f.dimension === "page"));
  const hourly = base.dataState === "hourly_all";
  const rows = await gsc.query(property, {
    ...base,
    ...(pageGrouping ? { aggregationType: "byPage" as const } : {}),
    // Google requires hour for hourly_all; all available hours fit on one page.
    ...(hourly ? { dimensions: ["hour"], rowLimit: MAX_ROW_LIMIT } : { rowLimit: 1 }),
  }).catch((e: unknown) => {
    if (e instanceof SearchConsoleApiError && e.status === 400) throw new UserError(`Whole-period totals request failed: ${e.message}`);
    throw e;
  });
  const total = rows[0];
  const metric = (key: typeof metricColumns[number]) => total ? total[key] ?? null : 0;
  if (!hourly || !total) return {
    clicks: metric("clicks"), impressions: metric("impressions"), ctr: metric("ctr"),
    position: base.scope === "generativeAi" ? null : metric("position"),
  };

  const sum = (key: "clicks" | "impressions") => rows.every((r) => r[key] !== undefined)
    ? rows.reduce((n, r) => n + (r[key] ?? 0), 0) : null;
  const clicks = sum("clicks");
  const impressions = sum("impressions");
  const ctr = clicks === null || impressions === null ? null : impressions ? clicks / impressions : 0;
  const position = base.scope !== "generativeAi" && impressions && rows.every((r) => !r.impressions || r.position !== undefined)
    ? rows.reduce((n, r) => n + (r.impressions ?? 0) * (r.position ?? 0), 0) / impressions : null;
  return { clicks, impressions, ctr, position };
}
