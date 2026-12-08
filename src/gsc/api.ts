/**
 * Search Console API v3 client - READ-ONLY BY CONSTRUCTION.
 *
 * This module is the only place that talks to the Search Console API, and it exposes exactly three
 * operations: sites.list (GET), sitemaps.list (GET) and searchanalytics.query (POST, which is a read:
 * it only returns data). There is no code path for sitemaps.submit/delete or sites.add/delete, and
 * the OAuth scope is webmasters.readonly, so Google would refuse such calls anyway.
 * A unit test fails if any other HTTP verb or endpoint appears in src/.
 */
import { UserError } from "../errors.js";
import type { FetchFn } from "../auth/service-account.js";

export const API_BASE = "https://www.googleapis.com/webmasters/v3";
/** Documented maximum for searchanalytics.query `rowLimit`. */
export const MAX_ROW_LIMIT = 25000;

export interface Site {
  siteUrl: string;
  permissionLevel: string;
}

export interface Row {
  keys?: string[];
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface Filter {
  dimension: "query" | "page" | "country" | "device" | "searchAppearance";
  operator?: "equals" | "contains" | "notEquals" | "notContains" | "includingRegex" | "excludingRegex";
  expression: string;
}

export interface AnalyticsRequest {
  startDate: string;
  endDate: string;
  dimensions?: string[];
  type?: string;
  dataState?: "final" | "all";
  dimensionFilterGroups?: { groupType: "and"; filters: Filter[] }[];
  rowLimit?: number;
  startRow?: number;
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
  contents?: { type?: string; submitted?: string }[];
}

export interface ClientOptions {
  getAccessToken: () => Promise<string>;
  fetchFn?: FetchFn;
  retries?: number;
  retryDelayMs?: number;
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
    return new UserError(
      `no permission for this property (${message})`,
      "check the property name with `sensai-gsc check`, and that this account is added in Search Console (Settings -> Users and permissions)",
    );
  }
  if (status === 404) return new UserError(`not found (${message})`, "check the property name (e.g. sc-domain:example.com or https://example.com/)");
  return new UserError(`Search Console API error ${status}: ${message}`);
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
      const res = await this.fetchFn(url, init);
      const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
      if (res.ok) return json;
      const transient = res.status === 429 || res.status >= 500;
      if (transient && attempt < this.retries) {
        await new Promise((r) => setTimeout(r, this.retryDelayMs * 2 ** attempt));
        continue;
      }
      throw apiError(res.status, json?.error?.message || String(res.status));
    }
  }

  /** sites.list */
  async listSites(): Promise<Site[]> {
    const r = await this.request<{ siteEntry?: Site[] }>("GET", `${API_BASE}/sites`);
    return r.siteEntry ?? [];
  }

  /** sitemaps.list */
  async listSitemaps(site: string): Promise<Sitemap[]> {
    const r = await this.request<{ sitemap?: Sitemap[] }>("GET", `${API_BASE}/sites/${encodeURIComponent(site)}/sitemaps`);
    return r.sitemap ?? [];
  }

  /** searchanalytics.query - one page. */
  async query(site: string, req: AnalyticsRequest): Promise<Row[]> {
    const r = await this.request<{ rows?: Row[] }>("POST", `${API_BASE}/sites/${encodeURIComponent(site)}/searchAnalytics/query`, req);
    return r.rows ?? [];
  }

  /**
   * Pages through ALL rows: rowLimit 25000, startRow += rowLimit, stop when a page returns fewer rows than
   * requested (as documented). Rows go straight to the caller, never through an LLM.
   */
  async queryAll(site: string, req: Omit<AnalyticsRequest, "rowLimit" | "startRow">, pageSize: number = MAX_ROW_LIMIT): Promise<Row[]> {
    const all: Row[] = [];
    for (let startRow = 0; ; startRow += pageSize) {
      const rows = await this.query(site, { ...req, rowLimit: pageSize, startRow });
      for (const r of rows) all.push(r);
      if (rows.length < pageSize) return all;
    }
  }
}
