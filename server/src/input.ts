import { AppError } from "./errors";
import { LIMITS } from "./limits";

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

const badRequest = (message: string) => new AppError(400, "bad_request", message);

// ---------- audio ----------

/** Raw 16 kHz, 16-bit little-endian, mono PCM. */
export async function readAudio(request: Request): Promise<Uint8Array<ArrayBuffer>> {
  const [type, ...params] = (request.headers.get("Content-Type") ?? "")
    .toLowerCase()
    .split(";")
    .map((part) => part.replace(/[\s"]/g, ""));
  const wrongRate = params.some((p) => p.startsWith("rate=") && p !== "rate=16000");
  const wrongChannels = params.some((p) => p.startsWith("channels=") && p !== "channels=1");
  // No type at all is fine: that is what a browser sends for a bare ArrayBuffer.
  if ((type && type !== "audio/l16" && type !== "application/octet-stream") || wrongRate || wrongChannels) {
    throw new AppError(415, "bad_audio_type", "NOVA needs 16 kHz mono audio (audio/l16;rate=16000).");
  }
  const audio = await readBytes(
    request,
    LIMITS.audioBytes,
    () => new AppError(413, "audio_too_long", "That recording is over 60 seconds. Send shorter pieces."),
  );
  if (!audio.byteLength) throw new AppError(400, "no_audio", "No audio arrived. Please try again.");
  if (audio.byteLength % 2) throw new AppError(400, "bad_audio", "The audio arrived damaged. Please try again.");
  return audio;
}

export type SpokenLanguage = "en" | "es";

export function parseSpokenLanguage(value: string | null): SpokenLanguage | undefined {
  if (!value) return undefined;
  if (value !== "en" && value !== "es") throw badRequest('"lang" must be en or es.');
  return value;
}

async function readBytes(
  request: Request,
  maxBytes: number,
  tooLarge: () => AppError,
): Promise<Uint8Array<ArrayBuffer>> {
  if (Number(request.headers.get("Content-Length") ?? 0) > maxBytes) throw tooLarge();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      void reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return all;
}

// ---------- JSON ----------

export async function readJson(request: Request, maxBytes: number): Promise<Record<string, unknown>> {
  const bytes = await readBytes(request, maxBytes, () => new AppError(413, "too_large", "That is too much text for NOVA."));
  return parseObject(new TextDecoder().decode(bytes));
}

function parseObject(text: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw badRequest("NOVA got a message it could not read.");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw badRequest("NOVA got a message it could not read.");
  }
  return value as Record<string, unknown>;
}

function optionalText(value: unknown, name: string, maxChars: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw badRequest(`"${name}" must be text.`);
  if (value.length > maxChars) throw new AppError(413, "too_large", `"${name}" is too long.`);
  return value.trim() || undefined;
}

function parseMessages(value: unknown): ChatMessage[] {
  if (!Array.isArray(value)) throw badRequest('"messages" must be a list.');
  if (value.length > LIMITS.messages) throw new AppError(413, "too_large", "This chat is too long. Start a new one.");
  let total = 0;
  const messages = value.map((item): ChatMessage => {
    const { role, content } = (item ?? {}) as Record<string, unknown>;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string" || !content.trim()) {
      throw badRequest("A chat message is empty or damaged.");
    }
    total += content.length;
    if (content.length > LIMITS.messageChars || total > LIMITS.totalMessageChars) {
      throw new AppError(413, "too_large", "This chat is too long. Start a new one.");
    }
    return { role, content };
  });
  if (messages.length && messages[0]!.role !== "user") throw badRequest("The chat must start with a question.");
  return messages;
}

export interface AskInput {
  messages: ChatMessage[];
  context?: string;
  /** Local 'YYYY-MM-DDTHH:MM', or undefined when the app told us neither time nor zone. */
  localNow?: string;
}

export function parseAsk(body: Record<string, unknown>, clock: Date): AskInput {
  const messages = parseMessages(body.messages);
  if (messages.at(-1)?.role !== "user") throw badRequest("The chat must end with a question.");
  const timezone = parseTimezone(body.timezone);
  const now = optionalText(body.now, "now", 40);
  return {
    messages,
    context: optionalText(body.context, "context", LIMITS.contextChars),
    localNow: now ? toLocal(now, "now", timezone) : timezone && localTime(clock, timezone),
  };
}

export function parseTranslate(body: Record<string, unknown>): { text: string; to: string } {
  const text = optionalText(body.text, "text", LIMITS.translateChars);
  if (!text) throw badRequest("There is nothing to translate.");
  const to = optionalText(body.to, "to", 20);
  if (!to || !isLanguageCode(to)) throw badRequest('"to" must be a language code such as en or es.');
  return { text, to };
}

export function isLanguageCode(value: string): boolean {
  return /^[a-z]{2,3}(-[a-z0-9]{2,8}){0,2}$/i.test(value);
}

export function parseSuggest(body: Record<string, unknown>): { transcript: string; about?: string } {
  const transcript = optionalText(body.transcript, "transcript", LIMITS.transcriptChars);
  if (!transcript) throw badRequest("There is no transcript to read.");
  return {
    transcript: transcript.slice(-LIMITS.suggestTailChars),
    about: optionalText(body.about, "about", LIMITS.aboutChars),
  };
}

export interface AnalyzeInput {
  transcript: string;
  /** Local start, 'YYYY-MM-DDTHH:MM'. Undefined when it is not known for certain. */
  localStart?: string;
}

export function parseAnalyze(body: Record<string, unknown>): AnalyzeInput {
  const transcript = optionalText(body.transcript, "transcript", LIMITS.transcriptChars);
  if (!transcript) throw badRequest("There is no transcript to read.");
  const startedAt = optionalText(body.startedAt, "startedAt", 40);
  const timezone = parseTimezone(body.timezone);
  return { transcript, localStart: startedAt && toLocal(startedAt, "startedAt", timezone) };
}

// ---------- dates ----------

function parseTimezone(value: unknown): string | undefined {
  const timezone = optionalText(value, "timezone", 64);
  if (timezone) {
    try {
      localTime(new Date(0), timezone);
    } catch {
      return undefined; // a phone may know a zone this server doesn't; the app sends local times anyway
    }
  }
  return timezone;
}

/**
 * 'YYYY-MM-DDTHH:MM' is already local. A time with Z or an offset is one moment in the
 * world, so it needs a timezone to become local; without one, local time stays unknown.
 */
function toLocal(value: string, name: string, timezone: string | undefined): string | undefined {
  const bad = () => badRequest(`"${name}" is not a date and time.`);
  const parts = /^(\d{4}-\d\d-\d\dT\d\d:\d\d)(?::\d\d(?:\.\d+)?)?(Z|[+-]\d\d:?\d\d)?$/i.exec(value);
  if (!parts || !isRealLocalTime(parts[1]!)) throw bad();
  if (!parts[2]) return parts[1];
  const moment = new Date(value);
  if (Number.isNaN(moment.getTime())) throw bad();
  return timezone && localTime(moment, timezone);
}

/** Throws RangeError for an unknown timezone. */
function localTime(moment: Date, timeZone: string): string {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const p = Object.fromEntries(format.formatToParts(moment).map(({ type, value }) => [type, value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** True for 'YYYY-MM-DDTHH:MM' that exists on the calendar (so not 30 February). */
export function isRealLocalTime(value: string): boolean {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return false;
  const date = new Date(`${value}:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 16) === value;
}
