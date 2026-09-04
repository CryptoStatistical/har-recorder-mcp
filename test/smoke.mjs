// Fast smoke test: boots the MCP server over stdio and checks the tool surface.
// No browser is launched. Run: npm run build && node test/smoke.mjs
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const testRoot = await mkdtemp(path.join(tmpdir(), "har-recorder-smoke-"));
const transport = new StdioClientTransport({
  command: "node",
  args: ["dist/index.js"],
  env: { ...process.env, HAR_RECORDER_ROOT: testRoot },
});
const client = new Client({ name: "smoke", version: "0" });
await client.connect(transport);

const { tools } = await client.listTools();
const names = tools.map((t) => t.name).sort();
const expected = [
  "annotate_recording",
  "clear_recordings",
  "close_browser",
  "delete_recording",
  "get_cookies",
  "get_request",
  "get_session_status",
  "list_recordings",
  "list_requests",
  "mark_checkpoint",
  "rename_recording",
  "start_recording",
  "stop_recording",
].sort();

let failures = 0;
const assert = (cond, msg) => {
  console.log(`${cond ? "✅" : "❌"} ${msg}`);
  if (!cond) failures++;
};

assert(tools.length === 13, `13 tool esposti (trovati ${tools.length})`);
assert(JSON.stringify(names) === JSON.stringify(expected), "i 13 tool attesi sono tutti presenti");

const list = await client.callTool({ name: "list_recordings", arguments: {} });
assert(!list.isError, "list_recordings risponde senza errore");

const recordingRoot = path.join(testRoot, ".recording");
await mkdir(path.join(recordingRoot, "old-one"), { recursive: true });
await mkdir(path.join(recordingRoot, "new-one"), { recursive: true });
await writeFile(
  path.join(recordingRoot, "index.json"),
  JSON.stringify([
    { id: "old", dir: "old-one", url: "", status: "stopped", startedAt: "2020-01-01T00:00:00.000Z", requestCount: 0 },
    { id: "new", dir: "new-one", url: "", status: "stopped", startedAt: new Date().toISOString(), requestCount: 0 },
  ]),
);

const deleted = await client.callTool({ name: "delete_recording", arguments: { recordingId: "new" } });
assert(!deleted.isError, "delete_recording elimina una registrazione salvata");

const unconfirmed = await client.callTool({ name: "clear_recordings", arguments: {} });
assert(unconfirmed.isError === true, "clear_recordings richiede confirm=true");

const cleared = await client.callTool({ name: "clear_recordings", arguments: { confirm: true, olderThanDays: 30 } });
assert(!cleared.isError, "clear_recordings elimina in blocco le registrazioni vecchie");

const empty = await client.callTool({ name: "list_recordings", arguments: {} });
const emptyData = JSON.parse(empty.content[0].text);
assert(emptyData.directory === recordingRoot, "list_recordings espone la directory configurata");
assert(emptyData.count === 0, "la pulizia aggiorna anche l'indice");

const miss = await client.callTool({ name: "get_request", arguments: { recordingId: "nope", index: 0 } });
assert(miss.isError === true, "get_request su id inesistente ritorna isError (server resta vivo)");

await client.close();
await rm(testRoot, { recursive: true, force: true });
console.log(failures === 0 ? "\nSMOKE PASS" : `\nSMOKE FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);
