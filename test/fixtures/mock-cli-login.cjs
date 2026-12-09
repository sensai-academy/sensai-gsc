const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const { EventEmitter } = require("node:events");
const { syncBuiltinESMExports } = require("node:module");

// Stand in for the browser without opening one or contacting Google.
const localFetch = global.fetch;
let browserReply;
childProcess.spawn = (_command, args) => {
  const auth = new URL(args.at(-1));
  const redirect = new URL(auth.searchParams.get("redirect_uri"));
  assert.equal(redirect.origin, `http://127.0.0.1:${redirect.port}`);
  redirect.searchParams.set("code", "mock-code");
  redirect.searchParams.set("state", auth.searchParams.get("state"));
  browserReply = localFetch(redirect).then((response) => assert.equal(response.status, 200));
  return Object.assign(new EventEmitter(), { unref() {} });
};
syncBuiltinESMExports();

const calls = [];
global.fetch = async (url, init) => {
  calls.push(url);
  assert.equal(url, "https://oauth2.googleapis.com/token");
  assert.equal(init.body.get("grant_type"), "authorization_code");
  assert.equal(init.body.get("code"), "mock-code");
  await browserReply;
  return new Response(JSON.stringify({ access_token: "mock-access", refresh_token: "mock-refresh" }));
};
process.on("exit", () => assert.deepEqual(calls, ["https://oauth2.googleapis.com/token"]));
