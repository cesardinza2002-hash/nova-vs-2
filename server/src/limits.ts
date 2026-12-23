/** Every size, count and time limit in one place. Keep server/README.md in step. */
export const BYTES_PER_SECOND = 32_000; // 16,000 samples/s x 2 bytes, one channel

export const LIMITS = {
  /** /transcribe: 60 seconds. Recordings are sent as many short pieces. */
  audioBytes: 60 * BYTES_PER_SECOND,

  chatBodyBytes: 200_000,
  transcriptBodyBytes: 1_000_000,

  messages: 20,
  messageChars: 4_000,
  totalMessageChars: 24_000,
  contextChars: 8_000,
  translateChars: 2_000,
  aboutChars: 1_000,
  /** /suggest reads only this much of the end of the transcript. */
  suggestTailChars: 6_000,
  /** /analyze: a 2-hour lecture is roughly 100,000 to 130,000 characters. */
  transcriptChars: 200_000,

  answerChars: 900,
  suggestionChars: 90,

  /** These include the model's hidden thinking, so they are larger than the visible text. */
  fastMaxTokens: 3_000,
  analyzeMaxTokens: 16_000,

  speechTimeoutMs: 30_000,
  fastTimeoutMs: 30_000,
  analyzeTimeoutMs: 240_000,

  /** A reply still being made after this long starts early; see keepAlive in app.ts. Above the 30 s limits, so only /analyze does. */
  quietMs: 35_000,
  beatMs: 10_000,

  minTokenChars: 20,
} as const;

/** Requests allowed per day (UTC), each kind counted separately. */
export const DAILY_LIMITS = {
  transcribe: 3_000, // three hours of 7 to 10 second pieces is 1,000 to 1,500
  translate: 3_000,
  suggest: 600, // three hours at one every 45 seconds is 240
  ask: 300,
  analyze: 15, // the only expensive one
} as const;

export type Kind = keyof typeof DAILY_LIMITS;
