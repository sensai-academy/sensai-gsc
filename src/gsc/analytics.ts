import { z } from "zod";
import { UserError } from "../errors.js";
import type { AnalyticsRequest, GscClient, Row } from "./api.js";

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

const calendarDate = z.iso.date("Must be a real calendar date (YYYY-MM-DD)")
  .refine((value) => !value.startsWith("0000"), "Must be a real calendar date (YYYY-MM-DD)");
const pacificDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
});

function pacificDay(now: Date): string {
  const { year, month, day } = Object.fromEntries(pacificDate.formatToParts(now).map(({ type, value }) => [type, value]));
  return `${year}-${month}-${day}`;
}

export const sliceFields = z.strictObject({
  startDate: calendarDate.optional().describe("Inclusive YYYY-MM-DD (Pacific Time); use with endDate for exact dates and previous comparison periods."),
  endDate: calendarDate.optional().describe("Inclusive YYYY-MM-DD (Pacific Time); requires startDate. Dates less than 3 days old may be incomplete even with dataState final."),
  dimensions: z.array(z.enum([...filterDimension.options, "date", "hour"])).optional().describe("Group by these dimensions in order (default [\"query\"]; [] for totals). Use searchAppearance alone; hour requires hourly_all."),
  filters: z.array(filter).optional().describe("Shorthand for one AND group; don't combine with dimensionFilterGroups"),
  dimensionFilterGroups: z.array(z.strictObject({
    groupType: z.literal("and").default("and").describe("Google only supports and, not or"),
    filters: z.array(filter).optional(),
    filterLists: z.array(filterList).optional().describe("Exact match on any of expressions for country or device"),
  })).optional().describe("Every group must match"),
  searchType: z.enum(["web", "image", "video", "news", "discover", "googleNews", "webMultimodal"]).optional().describe("Default web"),
  aggregationType: z.enum(["auto", "byPage", "byProperty", "byNewsShowcasePanel"]).optional().describe("Default auto. Page-level totals can exceed property-level totals; compare like aggregations. byProperty cannot be used with page grouping/filtering, discover or googleNews."),
  dataState: z.enum(["final", "all", "hourly_all"]).optional().describe("Default final; all includes recent partial days; hourly_all includes recent partial hours (up to 10 days, use endOffset 0 for latest)"),
});

export type SliceInput = z.output<typeof sliceFields>;

export function validateSlice(a: SliceInput, ctx: z.RefinementCtx): void {
  const issue = (field: keyof SliceInput, message: string) => ctx.addIssue({ code: "custom", path: [field], message });
  const dims = a.dimensions ?? ["query"];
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
  if (new Set(dims).size !== dims.length) issue("dimensions", "Dimensions must be unique");
  if (dims.includes("searchAppearance") && dims.length > 1) issue("dimensions", "Group by searchAppearance alone, then filter by that value to group by other dimensions");
  if (dims.includes("hour") && a.dataState !== "hourly_all") issue("dataState", "Use hourly_all when grouping by hour");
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

/** Range ends endOffset days before today's UTC date and covers days days inclusive (legacy defaults). */
export function computeRange(days: number, endOffset: number, now: Date = new Date()): { startDate: string; endDate: string } {
  if (!Number.isInteger(days) || days < 1 || days > 500) throw new UserError(`--days must be a whole number from 1 to 500 (got ${days})`);
  if (!Number.isInteger(endOffset) || endOffset < 0 || endOffset > 30) throw new UserError(`--end-offset must be a whole number from 0 to 30 (got ${endOffset})`);
  const day = 86_400_000;
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - endOffset * day;
  const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);
  return { startDate: isoDay(end - (days - 1) * day), endDate: isoDay(end) };
}

/** Cutoff is a Pacific calendar date, not three 24-hour periods in local time. */
export function finalDataWarning(endDate: string, dataState: string, now: Date = new Date()): string | undefined {
  const cutoff = computeRange(1, 3, new Date(pacificDay(now))).endDate;
  if (dataState === "final" && endDate > cutoff) {
    return `endDate ${endDate} is less than 3 days old in Pacific Time; even with dataState final, recent dates may be missing or incomplete. For typically final data, use days with the default endOffset or end on ${cutoff} or earlier.`;
  }
  return undefined;
}

export function analyticsRequest(a: SliceInput & { days?: number | undefined; endOffset?: number | undefined }, defaultDays: number, now?: Date) {
  const range = a.startDate && a.endDate ? { startDate: a.startDate, endDate: a.endDate } : computeRange(a.days ?? defaultDays, a.endOffset ?? 3, now);
  const dimensionFilterGroups: NonNullable<AnalyticsRequest["dimensionFilterGroups"]> = a.dimensionFilterGroups ??
    (a.filters?.length ? [{ groupType: "and", filters: a.filters }] : []);
  return {
    ...range,
    type: a.searchType ?? "web",
    dataState: a.dataState ?? "final",
    ...(a.aggregationType ? { aggregationType: a.aggregationType } : {}),
    ...(dimensionFilterGroups.length ? { dimensionFilterGroups } : {}),
    dimensions: a.dimensions ?? ["query"],
  } satisfies AnalyticsRequest;
}

export const metricColumns = ["clicks", "impressions", "ctr", "position"] as const;

export function rowCells(r: Row, dimensions: string[]): (string | number)[] {
  return [...dimensions.map((_, i) => r.keys?.[i] ?? ""), ...metricColumns.map((key) => r[key] ?? "")];
}

export async function queryTotals(gsc: GscClient, property: string, { dimensions, ...base }: AnalyticsRequest) {
  // Auto would switch to property aggregation when removing a page grouping without a page filter.
  const pageGrouping = dimensions?.includes("page") && (!base.aggregationType || base.aggregationType === "auto") &&
    !base.dimensionFilterGroups?.some((g) => g.filters?.some((f) => f.dimension === "page"));
  const [total] = await gsc.query(property, { ...base, ...(pageGrouping ? { aggregationType: "byPage" as const } : {}), rowLimit: 1 });
  const metric = (key: typeof metricColumns[number]) => total ? total[key] ?? null : 0;
  return { clicks: metric("clicks"), impressions: metric("impressions"), ctr: metric("ctr"), position: metric("position") };
}
