import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { selectProperty, usableSites } from "../dist/property.js";
import { parseDotEnv, loadDotEnv } from "../dist/dotenv.js";
import { assertFullPath } from "../dist/paths.js";
import { UserError } from "../dist/errors.js";
import { tmp } from "./helpers.mjs";

const site = (siteUrl, permissionLevel = "siteRestrictedUser") => ({ siteUrl, permissionLevel });

test("selectProperty: single usable property is picked, unverified is skipped", () => {
  const sites = [site("sc-domain:a.com"), site("https://x.com/", "siteUnverifiedUser")];
  assert.equal(usableSites(sites).length, 1);
  assert.equal(selectProperty(sites).siteUrl, "sc-domain:a.com");
});

test("selectProperty: several properties need a choice, exact name wins", () => {
  const sites = [site("sc-domain:a.com"), site("sc-domain:b.com", "siteOwner")];
  assert.throws(() => selectProperty(sites), (e) => e instanceof UserError && /more than one/.test(e.message) && /sc-domain:a.com/.test(e.fix));
  assert.equal(selectProperty(sites, "sc-domain:b.com").permissionLevel, "siteOwner");
});

test("selectProperty: unknown preferred property fails even with a single property; none visible fails", () => {
  assert.throws(() => selectProperty([site("sc-domain:a.com")], "sc-domain:zzz.com"), /not found/);
  assert.throws(() => selectProperty([site("https://x.com/", "siteUnverifiedUser")]), /sees no property/);
});

test("parseDotEnv handles quotes, export, comments", () => {
  const env = parseDotEnv(`# c\nGSC_PROPERTY="sc-domain:a.com"\nexport GOOGLE_APPLICATION_CREDENTIALS=/k/key.json # note\nEMPTY=\nbad line\n`);
  assert.deepEqual(env, { GSC_PROPERTY: "sc-domain:a.com", GOOGLE_APPLICATION_CREDENTIALS: "/k/key.json", EMPTY: "" });
});

test("loadDotEnv does not override variables that are already set", () => {
  const dir = tmp();
  writeFileSync(path.join(dir, ".env"), "GSC_PROPERTY=from-file\nGOOGLE_APPLICATION_CREDENTIALS=/k/key.json\nOTHER=1\n");
  const env = { GSC_PROPERTY: "from-shell" };
  const added = loadDotEnv(dir, env);
  assert.deepEqual(added, ["GOOGLE_APPLICATION_CREDENTIALS"]);
  assert.equal(env.GSC_PROPERTY, "from-shell");
});

test("assertFullPath rejects ~ and relative paths", () => {
  assert.throws(() => assertFullPath("~/key.json", "X"), (e) => /not a full path/.test(e.message) && /MCP clients do not expand/.test(e.fix));
  assert.throws(() => assertFullPath("./key.json", "X"), UserError);
  const abs = path.resolve("/tmp/key.json");
  assert.equal(assertFullPath(abs, "X"), abs);
});
