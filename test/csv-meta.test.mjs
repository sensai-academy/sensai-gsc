import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { csvCell, toCsv } from "../dist/csv.js";
import { mergeMeta, readMeta } from "../dist/meta.js";
import { tmp } from "./helpers.mjs";

test("csv escapes commas, quotes and newlines", () => {
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell("line1\nline2"), '"line1\nline2"');
  assert.equal(csvCell("plain"), "plain");
  assert.equal(csvCell("zażółć gęślą jaźń"), "zażółć gęślą jaźń");
});

test("csv guards formula injection in text but never touches numbers", () => {
  assert.equal(csvCell("=HYPERLINK(\"x\")"), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvCell("+1"), "'+1");
  assert.equal(csvCell("@sum"), "'@sum");
  assert.equal(csvCell(-3.5), "-3.5");
  assert.equal(csvCell("=x", false), "=x");
  assert.equal(csvCell("-text"), "'-text");
  assert.equal(csvCell("\tx"), `"'\tx"`);
  assert.equal(csvCell("\rx"), `"'\rx"`);
  assert.equal(csvCell("  ＝x"), "'  ＝x");
  assert.equal(csvCell("word;=text"), `"'word;=text"`);
  assert.equal(csvCell("word; +text"), `"'word; +text"`);
  assert.equal(csvCell("word;ordinary text"), `"word;ordinary text"`);
  assert.equal(csvCell("word;=text", false), `"word;=text"`);
});

test("toCsv writes header and rows with trailing newline", () => {
  assert.equal(toCsv(["query", "clicks"], [["a,b", 3], ["c", 0]]), 'query,clicks\n"a,b",3\nc,0\n');
});

test("mergeMeta keeps existing fields, overrides given ones, removes undefined", () => {
  const dir = tmp();
  const file = path.join(dir, "data", "gsc-meta.json");
  mergeMeta(file, { property: "sc-domain:a.com", keep: 1, status: "skipped (mode=demo)" });
  mergeMeta(file, { property: "sc-domain:b.com", status: undefined, mode: "own" });
  assert.deepEqual(readMeta(file), { property: "sc-domain:b.com", keep: 1, mode: "own" });
  assert.ok(readFileSync(file, "utf8").endsWith("}\n"));
});

test("readMeta tolerates a missing or corrupt file", () => {
  const dir = tmp();
  assert.deepEqual(readMeta(path.join(dir, "nope.json")), {});
  const bad = path.join(dir, "bad.json");
  writeFileSync(bad, "{not json");
  assert.deepEqual(readMeta(bad), {});
});
