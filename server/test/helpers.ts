import { vi } from "vitest";
import { handle } from "../src/app";
import type { Env, UsageNamespace, WorkersAi } from "../src/env";
import { UsageCounter } from "../src/usage";

export * from "./http-fixtures";

export const TOKEN = "test-token-that-is-long-enough";
export const NOW = new Date("2026-12-23T15:00:00Z");

/** The real UsageCounter over an in-memory store. */
export function memoryUsage(): UsageNamespace & { saved: () => unknown } {
  const data = new Map<string, unknown>();
  const counter = new UsageCounter({
    storage: { get: async (k) => data.get(k), put: async (k, v) => void data.set(k, v) },
  });
  return {
    idFromName: (name) => name,
    get: () => ({ fetch: (url, init) => counter.fetch(new Request(url, init)) }),
    saved: () => data.get("usage"),
  };
}

export interface Upstream {
  url: URL;
  headers: Headers;
  body: Uint8Array;
  json: any;
}
type Reply = object | ((call: Upstream, signal?: AbortSignal | null) => Promise<Response> | Response);

/** Waits for the outside call, then jumps the (faked) deadline clock ahead. */
export async function afterCall<T>(s: { calls: unknown[] }, pending: Promise<T>, ms: number): Promise<T> {
  while (!s.calls.length) await new Promise((r) => setImmediate(r));
  await vi.advanceTimersByTimeAsync(ms);
  return pending;
}

type WhisperCall = { model: string; input: Record<string, any>; signal?: AbortSignal };

/** A NOVA server whose outside services are replaced by the given replies. */
export function server(
  options: {
    env?: Partial<Env>;
    whisper?: object | ((call: WhisperCall) => unknown);
    deepgram?: Reply;
    claude?: Reply;
    now?: () => Date;
  } = {},
) {
  /** Requests to Anthropic or Deepgram, and to Whisper, in one list each. */
  const calls: (Upstream | WhisperCall)[] = [];
  const usage = memoryUsage();
  const AI: WorkersAi = {
    async run(model, input, runOptions) {
      const call = { model, input, signal: runOptions?.signal };
      calls.push(call);
      if (!options.whisper) throw new Error("unexpected call to Whisper");
      return typeof options.whisper === "function" ? options.whisper(call) : options.whisper;
    },
  };
  const env: Env = { NOVA_TOKEN: TOKEN, ANTHROPIC_API_KEY: "anthropic-key", USAGE: usage, AI, ...options.env };
  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, { ...init, signal: null });
    const body = new Uint8Array(await request.arrayBuffer());
    const call: Upstream = { url: new URL(request.url), headers: request.headers, body, json: undefined };
    if (request.headers.get("content-type")?.includes("json")) call.json = JSON.parse(new TextDecoder().decode(body));
    calls.push(call);
    const reply = call.url.hostname === "api.deepgram.com" ? options.deepgram : options.claude;
    if (!reply) throw new Error(`unexpected call to ${call.url}`);
    if (typeof reply === "function") return reply(call, init?.signal);
    return Response.json(reply);
  };
  const send = async (path: string, init: RequestInit = {}, token: string | null = TOKEN) => {
    const headers = new Headers(init.headers);
    if (token !== null) headers.set("Authorization", `Bearer ${token}`);
    const response = await handle(new Request(`https://nova.test${path}`, { ...init, headers }), env, {
      fetch: fakeFetch as typeof fetch,
      now: options.now ?? (() => NOW),
    });
    const raw = await response.text();
    return { status: response.status, headers: response.headers, raw, body: raw ? JSON.parse(raw) : undefined };
  };
  return {
    calls,
    web: (i = 0) => calls[i] as Upstream,
    heard: (i = 0) => calls[i] as WhisperCall,
    usage,
    send,
    json: (path: string, body: unknown) =>
      send(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    audio: (audio: BodyInit = tone(1), headers: Record<string, string> = {}, query = "") =>
      send(`/transcribe${query}`, {
        method: "POST",
        headers: { "Content-Type": "audio/l16;rate=16000", ...headers },
        body: audio,
      }),
  };
}

/** A steady sound of the given loudness, as 16 kHz PCM. */
export function tone(seconds: number, loudness = 3_000): Uint8Array<ArrayBuffer> {
  const samples = new Int16Array(Math.round(seconds * 16_000));
  for (let i = 0; i < samples.length; i++) samples[i] = Math.round(loudness * Math.sin(i / 6));
  return new Uint8Array(samples.buffer);
}
export const failing = (status: number) => () =>
  Response.json({ error: { type: "x", message: "SECRET-DETAIL" } }, { status, headers: { "retry-after-ms": "1" } });
