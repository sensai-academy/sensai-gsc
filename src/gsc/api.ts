/**
 * Search Console API v3 client - READ-ONLY BY CONSTRUCTION.
 *
 * This module is the only place that calls the Search Console API. The POST calls (Search Analytics
 * and URL Inspection) only return data; the OAuth scope is webmasters.readonly. A test allowlists
 * every endpoint used here.
 */
import { UserError } from "../errors.js";
import { withFetchTimeout } from "../fetch-timeout.js";
import { PropertyError } from "../property.js";
import type { FetchFn } from "../auth/service-account.js";

export const API_BASE = "https://www.googleapis.com/webmasters/v3";
/** Documented maximum for searchanalytics.query `rowLimit`. */
export const MAX_ROW_LIMIT = 25000;
const MAX_EXPORT_PAGES = 100;
const MAX_EXPORT_ROWS = 250_000;

export interface Site {
  siteUrl: string;
  permissionLevel: string;
  platformProperty?: { platform: "youtube" | "instagram" | "tiktok" | "x"; handle?: string };
}

export interface Row {
  keys?: string[];
  clicks?: number;
  impressions?: number;
  ctr?: number;
  position?: number;
}

export interface Filter {
  dimension: "query" | "page" | "country" | "device" | "searchAppearance" | "brandedClassification";
  operator?: "equals" | "contains" | "notEquals" | "notContains" | "includingRegex" | "excludingRegex";
  expression: string;
}

interface FilterGroup {
  groupType: "and";
  filters?: Filter[];
  filterLists?: { dimension: "country" | "device"; expressions: string[] }[];
}

export interface AnalyticsRequest {
  startDate: string;
  endDate: string;
  dimensions?: string[];
  type?: string;
  scope?: "overall" | "generativeAi";
  aggregationType?: "auto" | "byProperty" | "byPage" | "byNewsShowcasePanel";
  dataState?: "final" | "all" | "hourly_all";
  dimensionFilterGroups?: FilterGroup[];
  rowLimit?: number;
  startRow?: number;
}

interface AnalyticsPage {
  rows?: Row[];
  responseAggregationType?: string;
  metadata?: Record<string, string>;
}

interface InspectionResponse {
  inspectionResult?: Record<string, unknown>;
}

export interface Sitemap {
  path?: string;
  lastSubmitted?: string;
  isPending?: boolean;
  isSitemapsIndex?: boolean;
  type?: string;
  lastDownloaded?: string;
  warnings?: string;
  errors?: string;
  contents?: { type?: string; submitted?: string; indexed?: string }[];
}

export interface ClientOptions {
  getAccessToken: () => Promise<string>;
  fetchFn?: FetchFn;
  retries?: number;
  retryDelayMs?: number;
}

export class SearchConsoleApiError extends UserError {
  constructor(readonly status: number, message: string) {
    super(`Search Console API error ${status}: ${message}`);
  }
}

function apiError(status: number, message: string): UserError {
  if (/has not been used|is disabled|SERVICE_DISABLED/i.test(message)) {
    return new UserError(
      "Search Console API is not enabled in this Google Cloud project",
      "Google Cloud -> APIs & Services -> Library -> Google Search Console API -> Enable, wait 2 minutes, run again",
    );
  }
  if (status === 401) return new UserError(`Google rejected the credentials (${message})`, "run `sensai-gsc auth login` again");
  if (status === 403) {
    return new PropertyError(
      `no permission for this property (${message})`,
      "check the property name with `sensai-gsc check`, and that this account is added in Search Console (Settings -> Users and permissions)",
      "Check that this account is added in Search Console (Settings -> Users and permissions)."
    );
  }
  if (status === 404) return new UserError(`not found (${message})`, "use the exact property ID from `list_properties` (MCP) or `sensai-gsc properties` (CLI)");
  return new SearchConsoleApiError(status, message);
}

export class GscClient {
  private readonly fetchFn: FetchFn;
  private readonly retries: number;
  private readonly retryDelayMs: number;

  constructor(private readonly opts: ClientOptions) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.retries = opts.retries ?? 2;
    this.retryDelayMs = opts.retryDelayMs ?? 500;
  }

  private async request<T>(method: "GET" | "POST", url: string, body?: unknown): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const token = await this.opts.getAccessToken();
      const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
      const init: RequestInit = { method, headers };
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(body);
      }
      const { ok, status, json } = await withFetchTimeout(async (signal) => {
        const res = await this.fetchFn(url, { ...init, signal });
        const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
        return { ok: res.ok, status: res.status, json };
      });
      if (ok) return json;
      const transient = status === 429 || status >= 500;
      if (transient && attempt < this.retries) {
        await new Promise((r) => setTimeout(r, this.retryDelayMs * 2 ** attempt));
        continue;
      }
      throw apiError(status, json?.error?.message || String(status));
    }
  }

  /** sites.list */
  async listSites(): Promise<Site[]> {
    const r = await this.request<{ siteEntry?: Site[] }>("GET", `${API_BASE}/sites`);
    return r.siteEntry ?? [];
  }

  /** sites.get */
  async getSite(site: string): Promise<Site> {
    return this.request<Site>("GET", `${API_BASE}/sites/${encodeURIComponent(site)}`);
  }

  /** sitemaps.list */
  async listSitemaps(site: string, sitemapIndex?: string): Promise<Sitemap[]> {
    const suffix = sitemapIndex === undefined ? "" : `?${new URLSearchParams({ sitemapIndex })}`;
    const r = await this.request<{ sitemap?: Sitemap[] }>("GET", `${API_BASE}/sites/${encodeURIComponent(site)}/sitemaps${suffix}`);
    return r.sitemap ?? [];
  }

  /** sitemaps.get */
  async getSitemap(site: string, feedpath: string): Promise<Sitemap> {
    return this.request<Sitemap>("GET", `${API_BASE}/sites/${encodeURIComponent(site)}/sitemaps/${encodeURIComponent(feedpath)}`);
  }

  /** urlInspection.index.inspect (indexed version, not a live test). */
  async inspectUrl(site: string, inspectionUrl: string, languageCode?: string): Promise<InspectionResponse> {
    return this.request<InspectionResponse>("POST", `https://searchconsole.googleapis.com/v1/urlInspection/index:inspect`, { siteUrl: site, inspectionUrl, languageCode });
  }

  /** searchanalytics.query - one page, with aggregation and freshness metadata when available. */
  async queryPage(site: string, req: AnalyticsRequest): Promise<AnalyticsPage & { rows: Row[] }> {
    const r = await this.request<AnalyticsPage>("POST", `${API_BASE}/sites/${encodeURIComponent(site)}/searchAnalytics/query`, req);
    return { ...r, rows: r.rows ?? [] };
  }

  async query(site: string, req: AnalyticsRequest): Promise<Row[]> {
    return (await this.queryPage(site, req)).rows;
  }

  /** Stop at a short page; fail instead of silently publishing a partial export at the safety limit. */
  async *queryPages(site: string, req: Omit<AnalyticsRequest, "rowLimit" | "startRow">, pageSize: number = MAX_ROW_LIMIT, first?: { rows: Row[] }): AsyncGenerator<Row[]> {
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_ROW_LIMIT) throw new UserError("invalid search analytics page size");
    let total = 0;
    for (let page = 0; page < MAX_EXPORT_PAGES; page++) {
      const rows = page === 0 && first ? first.rows : await this.query(site, { ...req, rowLimit: pageSize, startRow: page * pageSize });
      total += rows.length;
      if (rows.length > pageSize || total > MAX_EXPORT_ROWS) break;
      if (rows.length) yield rows;
      if (rows.length < pageSize) return;
    }
    throw new UserError(`search analytics export exceeded its safety limit (${MAX_EXPORT_ROWS} rows or ${MAX_EXPORT_PAGES} pages)`, "retry with a shorter date range");
  }

  async queryAll(site: string, req: Omit<AnalyticsRequest, "rowLimit" | "startRow">, pageSize?: number, first?: { rows: Row[] }): Promise<Row[]> {
    const all: Row[] = [];
    for await (const rows of this.queryPages(site, req, pageSize, first)) for (const r of rows) all.push(r);
    return all;
  }
}
