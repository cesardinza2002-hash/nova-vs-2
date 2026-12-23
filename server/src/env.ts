/** Settings. All optional: a missing key turns off only the features that need it. */
export interface Env {
  NOVA_TOKEN?: string;
  ANTHROPIC_API_KEY?: string;
  /** Optional. When set, speech goes to Deepgram instead of Cloudflare's own Whisper. */
  DEEPGRAM_API_KEY?: string;

  /** Used by /ask, /translate and /suggest. */
  FAST_MODEL?: string;
  FAST_EFFORT?: string;
  ANALYZE_MODEL?: string;
  ANALYZE_EFFORT?: string;
  WHISPER_MODEL?: string;
  DEEPGRAM_MODEL?: string;
  /** How loud (0 to 32767) a sound must be to be worth transcribing. 0 turns the check off. */
  SILENCE_LEVEL?: string;

  DAILY_TRANSCRIBE_LIMIT?: string;
  DAILY_TRANSLATE_LIMIT?: string;
  DAILY_SUGGEST_LIMIT?: string;
  DAILY_ASK_LIMIT?: string;
  DAILY_ANALYZE_LIMIT?: string;

  /** For local testing against a stand-in server only. */
  ANTHROPIC_BASE_URL?: string;
  DEEPGRAM_BASE_URL?: string;

  USAGE?: UsageNamespace;
  AI?: WorkersAi;
}

/** The small part of Cloudflare's Workers AI binding we use. */
export interface WorkersAi {
  run(model: string, input: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<unknown>;
}

/** The small part of a Durable Object namespace we use. */
export interface UsageNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(url: string, init?: RequestInit): Promise<Response> };
}

/**
 * A setting with surrounding spaces and line breaks removed (easy to paste by accident).
 * "change-me", the placeholder in .dev.vars.example, counts as not filled in.
 */
export function setting(value: string | undefined, fallback = ""): string {
  const text = value?.trim() ?? "";
  return text && text !== "change-me" ? text : fallback;
}

/** A whole number setting; anything unreadable falls back to the safe default. */
export function limitSetting(value: string | undefined, fallback: number): number {
  const text = setting(value);
  return /^\d{1,6}$/.test(text) ? Number(text) : fallback;
}

/** Things tests replace. */
export interface Deps {
  fetch: typeof fetch;
  now: () => Date;
}
