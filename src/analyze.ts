import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { UserError } from "./errors.js";
import { FILES } from "./export.js";
import { analyticsScope, metricColumns } from "./gsc/analytics.js";
import { resolveOutDir } from "./paths.js";

const field = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/);
const comparison = z.enum(["eq", "ne", "gt", "gte", "lt", "lte", "contains", "notContains"]);
const outputColumn = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,48}$/);
const condition = z.strictObject({ column: outputColumn, op: comparison, value: z.union([z.number(), z.string().max(4096)]) });
const metric = z.enum(metricColumns);
const aggregate = z.discriminatedUnion("op", [
  z.strictObject({ as: field, op: z.enum(["sum", "avg"]), column: metric }),
  z.strictObject({ as: field, op: z.literal("countDistinct"), column: field }),
  z.strictObject({ as: field, op: z.enum(["weightedPosition", "ctr", "count"]) }),
]);

export const analyzeSchema = z.strictObject({
  file: z.string().min(1).max(1024).describe("A .csv path from export_performance files.*.path, inside the working directory"),
  compareTo: z.string().min(1).max(1024).optional().describe("Previous-period export path with matching property/slice; computes current, _previous and _delta per aggregate"),
  groupBy: z.array(field).max(8).default([]).describe("CSV columns to group by; [] returns one row across the export"),
  aggregates: z.array(aggregate).min(1).max(8).default([{ as: "clicks", op: "sum", column: "clicks" }, { as: "impressions", op: "sum", column: "impressions" }])
    .describe("Named metrics: sum/avg of a numeric column, countDistinct of a column, count, weightedPosition (by impressions), or ctr (clicks / impressions)"),
  filters: z.array(condition).max(16).default([]).describe("AND filters on CSV rows, before grouping. Numeric CSV columns require numeric values; other columns use strings."),
  having: z.array(condition).max(16).default([]).describe("AND filters on output columns, after grouping or comparison, e.g. {column:'pages',op:'gte',value:2}"),
  sort: z.strictObject({ column: outputColumn, direction: z.enum(["asc", "desc"]).default("desc") }).optional().describe("Sort by output column before selecting top (desc) or bottom (asc) rows; missing values sort last"),
  limit: z.number().int().min(1).max(100).default(20),
  offset: z.number().int().min(0).max(500_000).default(0).describe("Zero-based offset into the sorted groups; use nextOffset from the result"),
});
type Input = z.output<typeof analyzeSchema>;
export type AnalysisCell = string | number | null;

const courseDimensions = { [FILES.queries]: ["query"], [FILES.pages]: ["page"], [FILES.queryPage]: ["query", "page"] } as const;
const dimensions = z.enum(["query", "page", "country", "device", "searchAppearance", "brandedClassification", "date", "hour"]);
const metadata = z.object({
  tool: z.string().regex(/^sensai-gsc@/), mode: z.enum(["own", "demo"]), property: z.string().min(1).max(4096),
  date_from: z.iso.date(), date_to: z.iso.date(), data_state: z.string().min(1).max(40), search_type: z.string().min(1).max(40),
  scope: analyticsScope.optional(), dimensions: z.array(dimensions).optional(), aggregation_type: z.string().max(40).optional(),
  dimension_filter_groups: z.array(z.unknown()).optional(), row_counts: z.record(z.string(), z.number().int().min(0).max(250_000)),
});

// Read neither symlinks nor special files. Check the opened file identity and parent path again before reading.
function readExportFile(cwd: string, dir: string, name: string, limit: number): string {
  const file = path.join(dir, name);
  const fail = () => new UserError(`Expected a regular export file inside the working directory: ${name}`);
  try {
    const before = lstatSync(file);
    if (!before.isFile() || before.nlink !== 1) throw fail();
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.nlink !== 1 || st.ino !== before.ino || st.dev !== before.dev) throw fail();
      resolveOutDir(cwd, dir, true);
      const named = lstatSync(file);
      if (!named.isFile() || named.ino !== st.ino || named.dev !== st.dev) throw fail();
      if (st.size > limit) throw new UserError(`${name} exceeds the analysis size limit; export a smaller slice.`);
      const buf = Buffer.alloc(st.size);
      let read = 0;
      while (read < buf.length) {
        const n = readSync(fd, buf, read, buf.length - read, null);
        if (!n) throw new UserError(`${name} changed while being read; retry.`);
        read += n;
      }
      if (readSync(fd, Buffer.alloc(1), 0, 1, null)) throw new UserError(`${name} changed while being read; retry.`);
      return buf.toString("utf8");
    } finally { closeSync(fd); }
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw fail();
  }
}

// Matches export's CSV dialect (including escaped quotes and embedded newlines). Parse one record at a time.
function* csvRecords(csv: string, width: number): Generator<string[]> {
  const malformed = () => new UserError("Malformed export CSV");
  const bare = /[^",\r\n]*/y;
  let row: string[] = [], i = 0;
  while (i < csv.length) {
    if (row.length >= width) throw malformed();
    if (csv[i] === '"') {
      const start = ++i;
      for (;;) {
        i = csv.indexOf('"', i);
        if (i < 0) throw malformed();
        if (csv[i + 1] !== '"') break;
        i += 2;
      }
      row.push(csv.slice(start, i++).replace(/""/g, '"'));
    } else {
      bare.lastIndex = i;
      row.push(bare.exec(csv)![0]);
      i = bare.lastIndex;
    }
    if (csv[i] === ",") { i++; continue; }
    if (csv[i] === "\r" && csv[i + 1] === "\n") i++;
    if (i < csv.length && csv[i++] !== "\n") throw malformed();
    yield row;
    row = [];
  }
  if (row.length) yield [...row, ""];
}

function openExport(cwd: string, requested: string) {
  if (requested.startsWith("~") || requested.includes("\0")) throw new UserError("Use an export CSV path inside the working directory");
  const root = realpathSync.native(cwd);
  const fromCwd = path.relative(cwd, path.resolve(cwd, requested));
  const outside = fromCwd === ".." || fromCwd.startsWith(`..${path.sep}`) || path.isAbsolute(fromCwd);
  // Windows launchers may give cwd a short (8.3) name. Accept paths under either spelling of
  // the trusted root, but still refuse symlinks below it and reject other directories.
  const file = outside ? path.resolve(cwd, requested) : path.resolve(root, fromCwd);
  const { abs, rel } = resolveOutDir(root, path.dirname(file), true);
  // Prevent alternate Windows data streams or names with special Win32 normalization.
  if (process.platform === "win32" && rel !== "." && rel.split(path.sep).some((part) => /:|[. ]$/.test(part))) {
    throw new UserError("Use a normal export path inside the working directory");
  }
  const name = path.basename(file);
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}\.csv$/.test(name) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])\.csv$/i.test(name)) {
    throw new UserError("Use a .csv path returned by export_performance");
  }
  const legacy = Object.hasOwn(courseDimensions, name);
  const metaName = legacy ? "gsc-meta.json" : `${name.slice(0, -4)}.meta.json`;
  const fail = () => new UserError(`Missing or invalid export provenance for ${name}`, "Use a CSV and its unchanged metadata from export_performance.");
  let meta: z.output<typeof metadata>;
  try { meta = metadata.parse(JSON.parse(readExportFile(root, abs, metaName, 1024 * 1024))); }
  catch { throw fail(); }
  if (!Object.hasOwn(meta.row_counts, name) || meta.date_from > meta.date_to) throw fail();
  const dims = legacy ? courseDimensions[name as keyof typeof courseDimensions] : meta.dimensions;
  if (!dims || new Set(dims).size !== dims.length) throw fail();
  const columns: string[] = [...dims, ...metricColumns];
  const rows = csvRecords(readExportFile(root, abs, name, 64 * 1024 * 1024), columns.length);
  if (JSON.stringify(rows.next().value) !== JSON.stringify(columns)) throw new UserError(`Unexpected columns in ${name}; use the unchanged export CSV.`);
  return { file: path.join(rel, name), meta, columns, rows, rowCount: meta.row_counts[name]! };
}

function predicates(conditions: Input["filters"], columns: string[], numeric: string[]) {
  return conditions.map(({ column, op, value }) => {
    const index = columns.indexOf(column);
    if (index < 0) throw new UserError(`Unknown filter column: ${column}`);
    const isNumber = numeric.includes(column);
    if (isNumber ? typeof value !== "number" || op === "contains" || op === "notContains" : typeof value !== "string") {
      throw new UserError(`Filter on ${column} requires ${isNumber ? "a numeric value and comparison" : "a string value"}`);
    }
    return (row: AnalysisCell[]) => {
      const x = row[index];
      if (x == null) return false;
      switch (op) {
        case "eq": return x === value;
        case "ne": return x !== value;
        case "gt": return x > value;
        case "gte": return x >= value;
        case "lt": return x < value;
        case "lte": return x <= value;
        case "contains": return String(x).includes(String(value));
        case "notContains": return !String(x).includes(String(value));
      }
    };
  });
}

type State = { sum: number; n: number; seen?: Set<AnalysisCell> };
function rollup(input: Input, data: ReturnType<typeof openExport>) {
  const { columns, rows, rowCount } = data;
  const groupIndices = input.groupBy.map((col) => {
    const index = columns.indexOf(col);
    if (index < 0) throw new UserError(`Unknown grouping column: ${col}`);
    return index;
  });
  const ops = input.aggregates.map((agg) => {
    const index = "column" in agg ? columns.indexOf(agg.column) : -1;
    if ("column" in agg && index < 0) throw new UserError(`Unknown aggregate column: ${agg.column}`);
    return { op: agg.op, index };
  });
  const metricStart = columns.length - metricColumns.length;
  const filters = predicates(input.filters, columns, [...metricColumns]);
  const groups = new Map<string, { key: AnalysisCell[]; states: State[] }>();
  const group = (key: AnalysisCell[]) => {
    const id = JSON.stringify(key);
    let entry = groups.get(id);
    if (!entry) {
      entry = { key, states: ops.map(() => ({ sum: 0, n: 0 })) };
      groups.set(id, entry);
    }
    return entry.states;
  };
  if (!groupIndices.length) group([]);
  let matched = 0, count = 0;
  for (const raw of rows) {
    if (++count > rowCount || raw.length !== columns.length) throw new UserError(`CSV rows do not match provenance: ${data.file}`);
    const row = raw.map((val, i) => {
      if (i < metricStart) return val;
      if (!val) return null;
      const n = Number(val);
      if (!val.trim() || !Number.isFinite(n)) throw new UserError(`Invalid numeric metric in ${data.file}`);
      return n;
    });
    if (!filters.every((match) => match(row))) continue;
    matched++;
    const states = group(groupIndices.map((i) => row[i]!));
    const impressions = row[metricStart + 1];
    ops.forEach(({ op, index }, i) => {
      const s = states[i]!, v = row[index];
      if (op === "count") s.n++;
      else if (op === "countDistinct") {
        if (v != null && v !== "") (s.seen ??= new Set()).add(v);
      } else if (op === "weightedPosition" || op === "ctr") {
        const value = row[metricStart + (op === "ctr" ? 0 : 3)];
        if (typeof value === "number" && typeof impressions === "number" && impressions > 0) {
          s.sum += op === "ctr" ? value : value * impressions;
          s.n += impressions;
        }
      } else if (typeof v === "number") {
        s.sum += v;
        s.n++;
      }
    });
  }
  if (count !== rowCount) throw new UserError(`CSV rows do not match provenance: ${data.file}`);
  const values = (states?: State[]) => ops.map(({ op, index }, i) => {
    if (data.meta.scope === "generativeAi" && (op === "weightedPosition" || ((op === "sum" || op === "avg") && columns[index] === "position"))) return null;
    const s = states?.[i];
    if (op === "count") return s?.n ?? 0;
    if (op === "countDistinct") return s?.seen?.size ?? 0;
    if (!s?.n) return op === "sum" && (!s || matched === 0) ? 0 : null;
    const n = op === "sum" ? s.sum : s.sum / s.n;
    if (!Number.isFinite(n)) throw new UserError("Aggregate exceeds numeric range");
    return n;
  });
  return { groups, values, matched };
}

function compareValue(a: AnalysisCell, b: AnalysisCell, desc = false): number {
  if (a === null) return b === null ? 0 : 1;
  if (b === null) return -1;
  return (a < b ? -1 : a > b ? 1 : 0) * (desc ? -1 : 1);
}

export function analyzeExport(cwd: string, input: Input) {
  const aliases = input.aggregates.map((a) => a.as);
  const metricNames = input.compareTo ? [...aliases, ...aliases.map((x) => `${x}_previous`), ...aliases.map((x) => `${x}_delta`)] : aliases;
  const columns = [...input.groupBy, ...metricNames];
  if (new Set(columns).size !== columns.length) throw new UserError("Grouping columns and aggregate output names must be unique");
  const having = predicates(input.having, columns, metricNames);
  const sortBy = input.sort ? columns.indexOf(input.sort.column) : input.groupBy.length;
  if (sortBy < 0) throw new UserError(`Unknown sort column: ${input.sort?.column}`);
  const source = openExport(cwd, input.file);
  const other = input.compareTo ? openExport(cwd, input.compareTo) : undefined;
  if (other) {
    const signature = (s: typeof source) => JSON.stringify([s.meta.mode, s.meta.property, s.meta.search_type, s.meta.data_state, s.columns,
      s.meta.scope ?? "overall", s.meta.aggregation_type ?? "auto", s.meta.dimension_filter_groups ?? []]);
    if (signature(source) !== signature(other)) throw new UserError("Comparison requires matching property, mode, search type, data state, scope, CSV columns, aggregation type and export filters");
    if (other.meta.date_to >= source.meta.date_from) throw new UserError("compareTo must end before the current export begins; use two non-overlapping date periods");
  }
  const current = rollup(input, source);
  const previous = other ? rollup(input, other) : undefined;
  const rows: AnalysisCell[][] = [];
  const keys = new Set([...current.groups.keys(), ...(previous?.groups.keys() ?? [])]);
  for (const id of keys) {
    const now = current.groups.get(id), then = previous?.groups.get(id);
    const vals = current.values(now?.states);
    const old = previous?.values(then?.states);
    const row = [...(now ?? then)!.key, ...vals,
      ...(old ? [...old, ...vals.map((n, i) => {
        if (n === null || old[i] == null) return null;
        const delta = n - old[i]!;
        if (!Number.isFinite(delta)) throw new UserError("Delta exceeds numeric range");
        return delta;
      })] : [])];
    if (having.every((match) => match(row))) rows.push(row);
  }
  rows.sort((a, b) => {
    const primary = compareValue(a[sortBy]!, b[sortBy]!, input.sort?.direction !== "asc");
    if (primary) return primary;
    for (let i = 0; i < input.groupBy.length; i++) {
      const tie = compareValue(a[i]!, b[i]!);
      if (tie) return tie;
    }
    return 0;
  });
  const provenance = (s: typeof source, rows_matched: number) => ({
    file: s.file, property: s.meta.property, mode: s.meta.mode, date_from: s.meta.date_from, date_to: s.meta.date_to,
    search_type: s.meta.search_type, data_state: s.meta.data_state, ...(s.meta.scope ? { scope: s.meta.scope } : {}),
    rows_read: s.rowCount, rows_matched,
  });
  return {
    current: provenance(source, current.matched), ...(other && previous ? { previous: provenance(other, previous.matched) } : {}),
    columns, rows: rows.slice(input.offset, input.offset + input.limit), groups_matched: rows.length, offset: input.offset,
  };
}
