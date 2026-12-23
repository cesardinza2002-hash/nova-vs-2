import { limitSetting, type Env } from "./env";
import { AppError } from "./errors";
import { DAILY_LIMITS, type Kind } from "./limits";

/*
 * The daily caps.
 *
 * All requests ask one Durable Object (a single tiny record at Cloudflare), which
 * handles them one at a time, so simultaneous requests cannot slip past a cap.
 * Cloudflare's KV store was rejected because its counts can lag by a minute or so.
 *
 * This limits the NUMBER of requests, not dollars. The hard stop on money is prepaid
 * credit with auto-reload off at Anthropic.
 */

interface Take {
  day: string;
  kind: Kind;
  limit: number;
}
interface Usage {
  day: string;
  counts: Partial<Record<Kind, number>>;
}

function dailyLimit(env: Env, kind: Kind): number {
  const settings: Record<Kind, string | undefined> = {
    transcribe: env.DAILY_TRANSCRIBE_LIMIT,
    translate: env.DAILY_TRANSLATE_LIMIT,
    suggest: env.DAILY_SUGGEST_LIMIT,
    ask: env.DAILY_ASK_LIMIT,
    analyze: env.DAILY_ANALYZE_LIMIT,
  };
  return limitSetting(settings[kind], DAILY_LIMITS[kind]);
}

/** Counts one request before any money is spent. Refuses if the count can't be checked. */
export async function countRequest(env: Env, kind: Kind, now: Date): Promise<void> {
  const cannotCount = () =>
    new AppError(503, "limit_unavailable", "NOVA could not check today's limit. Try again soon.");
  if (!env.USAGE) throw cannotCount();

  const take: Take = { day: now.toISOString().slice(0, 10), kind, limit: dailyLimit(env, kind) };
  let allowed: boolean;
  try {
    const counter = env.USAGE.get(env.USAGE.idFromName("daily"));
    const response = await counter.fetch("https://usage/take", { method: "POST", body: JSON.stringify(take) });
    const result = (await response.json()) as { allowed?: unknown };
    if (!response.ok || typeof result.allowed !== "boolean") throw new Error("bad counter reply");
    allowed = result.allowed;
  } catch {
    throw cannotCount();
  }
  if (!allowed) {
    const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    throw new AppError(429, "daily_limit", "Daily limit reached for this feature. It resets overnight.", {
      "Retry-After": String(Math.ceil((midnight - now.getTime()) / 1000)),
    });
  }
}

interface Storage {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
}

/** Stores only a date and one count per feature. */
export class UsageCounter {
  constructor(private readonly state: { storage: Storage }) {}

  async fetch(request: Request): Promise<Response> {
    const { day, kind, limit } = (await request.json()) as Take;
    const { storage } = this.state;
    // Between this read and the write nothing else is awaited, and Cloudflare holds
    // other requests back during storage reads, so the pair cannot interleave.
    const saved = (await storage.get("usage")) as Usage | undefined;
    const counts = saved?.day === day ? saved.counts : {};
    const used = counts[kind] ?? 0;
    const allowed = used < limit;
    if (allowed) await storage.put("usage", { day, counts: { ...counts, [kind]: used + 1 } } satisfies Usage);
    return Response.json({ allowed });
  }
}
