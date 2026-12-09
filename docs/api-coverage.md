# Google Search Console API coverage

Reviewed 2026-12-09 against Google's [REST method index](https://developers.google.com/webmaster-tools/v1/api_reference_index), [v1 discovery document](https://searchconsole.googleapis.com/$discovery/rest?version=v1), [Search Analytics guide](https://developers.google.com/webmaster-tools/v1/how-tos/search_analytics), [bulk-retrieval guide](https://developers.google.com/webmaster-tools/v1/how-tos/all-your-data), [URL Inspection help](https://support.google.com/webmasters/answer/9012289), and [Search Central documentation updates](https://developers.google.com/search/updates), including the [December 9 API launch](https://developers.google.com/search/blog/2026/12/search-console-api-ai-platforms). The public method index lists six read operations; all six use only `webmasters.readonly` here. CLI commands below are `sensai-gsc <command>` and return JSON.

## Sites and sitemaps

| Resource / method | Request and response coverage | MCP | CLI |
|---|---|---|---|
| [Sites: list](https://developers.google.com/webmaster-tools/v1/sites/list) | All `siteEntry[]` fields, including `siteUrl`, `permissionLevel` and optional `platformProperty` (`platform`, optional `handle`). No API parameters. | `list_properties`; `includeUnverified: true` includes `siteUnverifiedUser`. A single readable property can be selected automatically or reported by `auth_status` with `discoverProperty: true`. | `properties [--include-unverified]` |
| [Sites: get](https://developers.google.com/webmaster-tools/v1/sites/get) | Exact `siteUrl`; unmodified site object, including optional `platformProperty` for `sc-creator-profile:` IDs. | `get_property {property}` | `properties --property ID` |
| [Sitemaps: list](https://developers.google.com/webmaster-tools/v1/sitemaps/list) | `siteUrl`, optional `sitemapIndex` (exact index URL); complete `sitemap[]`. | `list_sitemaps {property, sitemapIndex}` | `sitemaps [--property ID] [--sitemap-index URL]` |
| [Sitemaps: get](https://developers.google.com/webmaster-tools/v1/sitemaps/get) | `siteUrl`, `feedpath` (exact URL); complete sitemap object. | `get_sitemap {property, feedpath}` | `sitemaps [--property ID] --feedpath URL` |
| [Sitemap fields](https://developers.google.com/webmaster-tools/v1/sitemaps) | `path`, `type`, `lastSubmitted`, `lastDownloaded`, `isPending`, `isSitemapsIndex`, `errors`, `warnings`, `contents[]` with `type`, `submitted`, and deprecated `indexed` if Google includes it. Counts stay strings as returned by Google. | Both tools return unmodified objects in `structuredContent`. | Both forms return unmodified objects. |

## Search Analytics: query

[Method reference](https://developers.google.com/webmaster-tools/v1/searchanalytics/query). The CLI flags below work on `query`; slice flags also work on `export`. MCP `export_performance` uses the same slice inputs but pages internally and writes CSV rather than returning every API page. Use `query_performance` / `query` for API response metadata. `property` maps to the path parameter `siteUrl` in every query.

| API parameter or response field | MCP `query_performance` | CLI `query` | Notes |
|---|---|---|---|
| `startDate`, `endDate` | `startDate`, `endDate` | `--start-date`, `--end-date` | Inclusive dates in Pacific Time; `days`/`endOffset` or `--days`/`--end-offset` are shortcuts. |
| `dimensions[]` | `dimensions` | `--dimensions` (comma-separated) | `date`, `query`, `page`, `country`, `device`, `searchAppearance`, `hour`, `brandedClassification`. An explicitly empty array or `--dimensions=` requests ungrouped rows. Hour implies `hourly_all` and cannot coexist with `date`. Search appearance is discovered by grouping on it alone. |
| `type` (`searchType` is a deprecated input alias) | `searchType` | `--search-type` | `web`, `image`, `video`, `news`, `discover`, `googleNews`, `webMultimodal`. Sends canonical `type`; deprecated alias adds no capability. `webMultimodal` is Lens, Circle to Search and user image uploads, not AI Mode. |
| `scope` | `scope` | `--scope` | `overall` (default, includes AI) or `generativeAi` (AI features only, for `web`, `webMultimodal`, `discover`). AI scope excludes position and grouping/filtering by query, search appearance or branded classification. Discover also excludes grouping/filtering by device. |
| `aggregationType` | `aggregationType` | `--aggregation-type` | `auto`, `byProperty`, `byPage`, `byNewsShowcasePanel`; Google restrictions apply (e.g. no `byProperty` with page or Discover/Google News; the Showcase aggregation needs the Showcase filter). |
| `dataState` | `dataState` | `--data-state` | `final`, `all`, `hourly_all`; the discovery placeholder `DATA_STATE_UNSPECIFIED` requires no separate input (default is final). Google documents up to 10 days of hourly data. |
| `dimensionFilterGroups[]` | `dimensionFilterGroups`; optional `filters` shorthand | `--dimension-filter-groups JSON` or repeatable `--filter 'DIM OP EXPR'` and `--filter-list 'DIM A,B'` | Groups support `and` only. Filters support query, page, country, device, searchAppearance and brandedClassification; operators are `equals`, `notEquals`, `contains`, `notContains`, `includingRegex`, `excludingRegex` (RE2). Lists support country/device, up to 1,000 values. A `searchAppearance` value is not enum-checked or normalized: new values round-trip unchanged. |
| `rowLimit`, `startRow` | `rowLimit`, `startRow` | `--row-limit`, `--start-row` | 1–25,000 requested rows per API page; zero-based offset. Defaults: 100 and 0. MCP also caps serialized response bytes. A truncated page reports rows omitted, how to export the same slice, and a resume offset when a preview fits. |
| `rows[].keys`, `clicks`, `impressions`, `ctr`, `position` | `columns` + `rows` in `structuredContent`; keys are dimension cells in request order; empty cells mark absent metrics | Complete Google `rows[]`, metrics omitted when absent | Exports preserve dimension order and use the same metric columns. `orderBy` / `--order-by` ranks all retrievable rows locally before paging; Google has no sort parameter. |
| `responseAggregationType`, `metadata` | Same names in `structuredContent` | Same names in JSON | Passed through when present, including `first_incomplete_date`/`first_incomplete_hour` (or camelCase in discovery). These identify the first incomplete bucket under `all`/`hourly_all`. |

Google returns top available rows, not all underlying events. Retention and quotas apply. Google omits anonymized queries; client-side sorting or CSV exports cannot recover hidden rows. The auxiliary MCP totals request uses the same filters and the matching aggregation; hourly totals are rolled up from hour-only rows. For relative fresh ranges and `endOffset: 0`, the date anchor is Pacific today so requests don't cross into tomorrow's reporting date.

[`analyze_export`](../README.md#analyze_export) makes no Google API calls. It filters, rolls up, ranks and compares CSVs from `export_performance`. The output is about rows Google returned, not a reconstruction of Google's hidden totals or an API for joining all search events.

## URL Inspection

| Resource / method | Request and response coverage | MCP | CLI |
|---|---|---|---|
| [URL Inspection: index.inspect](https://developers.google.com/webmaster-tools/v1/urlInspection.index/inspect) | `siteUrl`, fully qualified `inspectionUrl` under that property, optional BCP-47 `languageCode`. | `inspect_url {property, inspectionUrl, languageCode}` | `inspect-url URL [--property ID] [--language-code LANG]` |
| [UrlInspectionResult](https://developers.google.com/webmaster-tools/v1/urlInspection.index/UrlInspectionResult) | Full `inspectionResult`: `inspectionResultLink`, entire `indexStatusResult`, `ampResult`, `richResultsResult` and deprecated `mobileUsabilityResult` if present. All nested fields and unexpected new fields pass through. | `structuredContent.inspectionResult` | `inspectionResult` in JSON |

Indexed URL inspection describes Google's stored result, not a live fetch or an indexing request. Social platform properties (`sc-creator-profile:`) do not support URL Inspection. The old `urlTestingTools.mobileFriendlyTest.run` discovery entry has no read-only Search Console OAuth scope and Google [retired the Mobile-Friendly Test API](https://developers.google.com/search/blog/2023/04/page-experience-in-search#search-console-reports); it is not supported. Sites add/delete and sitemaps submit/delete are writes and deliberately unavailable. OAuth refresh and revocation for local credential management are not Search Console methods.

## AI Overviews, AI Mode, and the Generative AI report

As of December 9, 2026, `scope: "generativeAi"` on the existing Search Analytics endpoint returns clicks, impressions and CTR for AI features, starting on 2026-05-18. It returns combined AI Overviews and AI Mode traffic for `web`, or AI-feature traffic for `discover` and `webMultimodal`. It does not expose separate counts by AI feature, position, or query breakdowns, and may return no rows for zero reported AI impressions (in live testing, Discover page/country rows were empty while ungrouped and date queries returned zero-valued rows). `overall` includes eligible AI traffic; it is not an AI-free baseline. See the [agent examples](agents.md#ai-feature-traffic-and-platform-properties).

Other UI-only surfaces (e.g. the Page Indexing report, manual actions, crawl stats, links, Core Web Vitals, and Insights) do not have read methods in this API.
