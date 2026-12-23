/**
 * Runs the real Worker in Cloudflare's local runtime (wrangler dev) and talks to it over
 * HTTP. Anthropic is played by a stand-in server on this computer and Workers AI by http-worker.ts.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ANALYSIS, claudeJson, TOKEN, tone } from "./helpers";

const LIMIT = 12;
let upstream: Server;
let worker: ChildProcess;
let base = "";
let output = "";
let asked = 0;
const state = mkdtempSync(join(tmpdir(), "nova-"));
const config = "wrangler.http-test.json"; // the real settings minus "ai", which would need a Cloudflare login

beforeAll(async () => {
  const real = readFileSync("wrangler.jsonc", "utf8").replace(/^\s*\/\/.*$/gm, "");
  const { ai, ...settings } = JSON.parse(real) as Record<string, unknown>;
  expect(ai).toEqual({ binding: "AI" });
  writeFileSync(config, JSON.stringify(settings));

  upstream = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      asked++;
      const body = Buffer.concat(chunks).toString();
      const has = (field: string) => body.includes(`"${field}":{`);
      const reply = has("flashcards")
        ? ANALYSIS
        : has("translation")
          ? { translation: "Hola", from: "en" }
          : has("suggestions")
            ? { suggestions: ["Ask why"] }
            : { answer: "It is **noon**.", actions: [{ type: "todo", text: "Lunch" }] };
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(claudeJson(reply)));
    });
  });
  await new Promise<void>((done) => upstream.listen(0, "127.0.0.1", done));
  const fake = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;

  const vars = {
    NOVA_TOKEN: TOKEN, ANTHROPIC_API_KEY: "a", DAILY_ASK_LIMIT: String(LIMIT), ANTHROPIC_BASE_URL: fake,
  };
  worker = spawn(
    join("node_modules", ".bin", "wrangler"),
    ["dev", "test/http-worker.ts", "--config", config, "--port", "0", "--ip", "127.0.0.1", "--persist-to", state, "--show-interactive-dev-session=false",
      ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])],
    { detached: true, env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" } },
  );
  await new Promise<void>((done, fail) => {
    const read = (data: Buffer) => {
      output += data;
      const ready = /Ready on (http:\/\/[\w.:]+)/.exec(output);
      if (ready) { base = ready[1]!; done(); }
    };
    worker.stdout!.on("data", read);
    worker.stderr!.on("data", read);
    worker.on("exit", (code) => fail(new Error(`wrangler stopped (${code}):\n${output}`)));
  });
}, 45_000);

afterAll(() => {
  if (worker?.pid) process.kill(-worker.pid, "SIGTERM");
  upstream?.close();
  rmSync(config, { force: true });
  rmSync(state, { recursive: true, force: true });
});

const auth = { Authorization: `Bearer ${TOKEN}` };
const post = async (path: string, body: BodyInit, headers: Record<string, string> = auth) => {
  const response = await fetch(base + path, { method: "POST", headers, body });
  return [response.status, await response.json()];
};
const ask = JSON.stringify({ messages: [{ role: "user", content: "secret-question" }], context: "Noon" });

it("answers health, check and preflight", async () => {
  const health = await fetch(`${base}/health`);
  expect(await health.json()).toEqual({ ok: true, features: { ask: true, transcribe: true } });
  expect((await fetch(`${base}/check`)).status).toBe(401);
  expect((await fetch(`${base}/check`, { headers: auth })).status).toBe(200);
  const preflight = await fetch(`${base}/ask`, { method: "OPTIONS", headers: { Origin: "null" } });
  expect([preflight.status, preflight.headers.get("access-control-allow-origin")]).toEqual([204, "*"]);
});

it("refuses large uploads that have no password or are too long", async () => {
  expect((await post("/transcribe", tone(50), { Authorization: "Bearer wrong" }))[0]).toBe(401);
  expect((await post("/transcribe", tone(300)))[0]).toBe(413);
  expect(asked).toBe(0);
});

it("runs every endpoint end to end", async () => {
  expect(await post("/transcribe?lang=en", tone(60))).toEqual([200, { text: "Heard 1920044 bytes.", language: "en" }]);
  expect(await post("/transcribe", tone(10, 0))).toEqual([200, { text: "" }]);
  expect(await post("/ask", ask)).toEqual([200, { answer: "It is noon.", actions: [{ type: "todo", text: "Lunch" }] }]);
  expect(await post("/translate", JSON.stringify({ text: "Hello", to: "es" }))).toEqual([200, { translation: "Hola", from: "en" }]);
  expect(await post("/suggest", JSON.stringify({ transcript: "Hello" }))).toEqual([200, { suggestions: ["Ask why"] }]);
  const [status, notes] = await post("/analyze", JSON.stringify({ transcript: "x".repeat(200_000), startedAt: "2026-12-23T10:00" }));
  expect([status, notes.reminders[0]]).toEqual([200, ANALYSIS.reminders[0]]);
});

it("holds the daily cap under simultaneous requests", async () => {
  const statuses = (await Promise.all(Array.from({ length: 30 }, () => post("/ask", ask)))).map(([status]) => status);
  // One /ask was counted above.
  expect(statuses.filter((s) => s === 200)).toHaveLength(LIMIT - 1);
  expect(statuses.filter((s) => s === 429)).toHaveLength(30 - (LIMIT - 1));
}, 20_000);

it("keeps questions out of the server's output", () => {
  expect(output).toContain("/ask");
  expect(output).not.toContain("secret-question");
});
