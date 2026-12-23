import { limitSetting, setting, type Deps, type Env } from "./env";
import { AppError, withDeadline } from "./errors";
import { isLanguageCode, type SpokenLanguage } from "./input";
import { LIMITS } from "./limits";
import { isSilent, realSpeech, type Segment } from "./silence";

export interface Transcript {
  text: string;
  language?: string;
}

/**
 * Speech to text. To add another company, write a function returning this and choose it
 * in speechToText(); nothing else needs to change.
 */
export interface SpeechToText {
  /** Takes 16 kHz, 16-bit little-endian, mono PCM. text is "" when nobody spoke. */
  transcribe(pcm: Uint8Array<ArrayBuffer>, language?: SpokenLanguage): Promise<Transcript>;
}

/** Very quiet: about 0.2% of full volume. */
const DEFAULT_SILENCE_LEVEL = 60;

export function speechIsReady(env: Env): boolean {
  return Boolean(env.AI || setting(env.DEEPGRAM_API_KEY));
}

export function speechToText(env: Env, deps: Deps): SpeechToText {
  const key = setting(env.DEEPGRAM_API_KEY);
  if (key) return deepgram(key, env, deps);
  if (env.AI) return whisper(env.AI, env);
  throw new AppError(503, "speech_not_set_up", "Speech is not set up. Turn on Workers AI in Cloudflare.");
}

/** Checked before counting or spending anything. */
export function isQuiet(pcm: Uint8Array<ArrayBuffer>, env: Env): boolean {
  return isSilent(pcm, limitSetting(env.SILENCE_LEVEL, DEFAULT_SILENCE_LEVEL));
}

const timedOut = () => new AppError(504, "speech_timeout", "Speech took too long. Please try again.");
const badReply = () => new AppError(502, "speech_bad_reply", "The speech service sent a strange reply. Try again.");
const busy = () => new AppError(503, "speech_busy", "The speech service is busy. Try again soon.");

// ---------- Cloudflare Workers AI (the default: no extra account or key) ----------

function whisper(ai: NonNullable<Env["AI"]>, env: Env): SpeechToText {
  return {
    async transcribe(pcm, language) {
      const input = {
        audio: toBase64(wavFile(pcm)),
        task: "transcribe",
        ...(language ? { language } : {}),
        vad_filter: true,
        // Each piece stands alone; carrying text over is what starts repetition loops.
        condition_on_previous_text: false,
      };
      const reply = await withDeadline(LIMITS.speechTimeoutMs, timedOut, async (signal) => {
        try {
          return await ai.run(setting(env.WHISPER_MODEL, "@cf/openai/whisper-large-v3-turbo"), input, { signal });
        } catch (error) {
          throw whisperError(error);
        }
      });

      const { text, segments, transcription_info: info } = (reply ?? {}) as {
        text?: unknown;
        segments?: Segment[];
        transcription_info?: { language?: string; duration_after_vad?: number };
      };
      if (typeof text !== "string") throw badReply();
      const parts = Array.isArray(segments) && segments.length ? segments : [{ text }];
      const spoken = realSpeech(parts, info?.duration_after_vad);
      const heard = language ?? info?.language;
      return { text: spoken, ...(spoken && heard && isLanguageCode(heard) ? { language: heard } : {}) };
    },
  };
}

/** Cloudflare puts its error number at the start of the message. The text is never passed on. */
function whisperError(error: unknown): AppError {
  const { message, internalCode } = (error ?? {}) as { message?: string; internalCode?: number };
  const code = internalCode ?? Number(/\b(\d{4})\b/.exec(message ?? "")?.[1]);
  if (code === 3036 || /daily free allocation/i.test(message ?? "")) {
    return new AppError(429, "speech_free_limit", "Today's free speech time is used up. It resets overnight.");
  }
  if (code === 3040) return busy();
  if (code === 3007 || code === 3008) return timedOut();
  if (code === 5007 || code === 5028 || code === 3042) {
    return new AppError(502, "speech_model_unknown", "The speech model name is wrong or retired.");
  }
  return new AppError(502, "speech_unavailable", "The speech service is having trouble. Try again soon.");
}

/** Whisper takes audio files, not bare samples, so add the standard 44-byte WAV header. */
export function wavFile(pcm: Uint8Array): Uint8Array<ArrayBuffer> {
  const file = new Uint8Array(44 + pcm.byteLength);
  const view = new DataView(file.buffer);
  const ascii = (at: number, text: string) => file.set(new TextEncoder().encode(text), at);
  ascii(0, "RIFF");
  view.setUint32(4, 36 + pcm.byteLength, true);
  ascii(8, "WAVEfmt ");
  view.setUint32(16, 16, true); // length of this part
  view.setUint16(20, 1, true); // plain PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, 16_000, true); // samples per second
  view.setUint32(28, 32_000, true); // bytes per second
  view.setUint16(32, 2, true); // bytes per sample
  view.setUint16(34, 16, true); // bits per sample
  ascii(36, "data");
  view.setUint32(40, pcm.byteLength, true);
  file.set(pcm, 44);
  return file;
}

export function toBase64(bytes: Uint8Array): string {
  // The built-in is far quicker, which matters on Cloudflare's free plan (10 ms of work).
  const native = (bytes as { toBase64?: () => string }).toBase64;
  if (native) return native.call(bytes);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

// ---------- Deepgram (optional: used only when DEEPGRAM_API_KEY is set) ----------

function deepgram(key: string, env: Env, deps: Deps): SpeechToText {
  return {
    transcribe(pcm, language) {
      const url = new URL("/v1/listen", setting(env.DEEPGRAM_BASE_URL, "https://api.deepgram.com"));
      url.search = new URLSearchParams([
        ["model", setting(env.DEEPGRAM_MODEL, "nova-3")],
        ["encoding", "linear16"],
        ["sample_rate", "16000"],
        ["channels", "1"],
        ["smart_format", "true"],
        ["mip_opt_out", "true"], // do not keep the audio to train models
        // "multi" follows a speaker who switches between English and Spanish.
        ...(language ? [["language", language]] : [["language", "multi"], ["language_hint", "en"], ["language_hint", "es"]]),
      ] as [string, string][]).toString();

      return withDeadline(LIMITS.speechTimeoutMs, timedOut, async (signal) => {
        let response: Response;
        try {
          response = await deps.fetch(url.toString(), {
            method: "POST",
            headers: { Authorization: `Token ${key}`, "Content-Type": "application/octet-stream" },
            body: pcm,
            signal,
          });
        } catch {
          throw new AppError(502, "speech_unavailable", "Could not reach the speech service. Try again.");
        }
        if (!response.ok) {
          void response.body?.cancel().catch(() => {}); // not waited for, so it can't delay the error
          throw deepgramError(response.status);
        }
        const reply = (await response.json().catch(() => undefined)) as
          | { results?: { channels?: { alternatives?: { transcript?: unknown }[] }[] } }
          | undefined;
        const text = reply?.results?.channels?.[0]?.alternatives?.[0]?.transcript;
        if (typeof text !== "string") throw badReply();
        return { text: text.trim(), ...(language && text.trim() ? { language } : {}) };
      });
    },
  };
}

function deepgramError(status: number): AppError {
  if (status === 401 || status === 403) {
    return new AppError(502, "speech_key_rejected", "The Deepgram key was refused. Check it in Cloudflare.");
  }
  if (status === 402) return new AppError(502, "speech_no_credit", "Deepgram is out of credit.");
  if (status === 429) return busy();
  return new AppError(502, "speech_unavailable", "The speech service is having trouble. Try again soon.");
}
