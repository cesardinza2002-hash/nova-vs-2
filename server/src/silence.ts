/*
 * Whisper was trained on video subtitles, so when it is given silence or noise it tends
 * to "hear" stock phrases such as "Thank you." or "Thanks for watching!". Three guards:
 *   1. isSilent: near-silent audio is never sent at all (this also costs nothing).
 *   2. Whisper's own voice detector is switched on (vad_filter, in stt.ts).
 *   3. realSpeech: what comes back is checked for signs of invention.
 * They reduce invented text; they cannot rule it out.
 */

const FRAME = 480; // 30 ms at 16 kHz
/** Three frames, about a tenth of a second: shorter than any word. */
const MIN_LOUD_FRAMES = 3;

/** True when almost nothing rises above `level` (average loudness, 0 to 32767). */
export function isSilent(pcm: Uint8Array<ArrayBuffer>, level: number): boolean {
  if (level <= 0) return false;
  const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength >> 1);
  let loud = 0;
  for (let start = 0; start + FRAME <= samples.length; start += FRAME) {
    let sum = 0;
    let squares = 0;
    for (let i = start; i < start + FRAME; i++) {
      const s = samples[i]!;
      sum += s;
      squares += s * s;
    }
    // Variance rather than plain energy, so a microphone's constant offset isn't "sound".
    if (squares / FRAME - (sum / FRAME) ** 2 > level * level && ++loud >= MIN_LOUD_FRAMES) return false;
  }
  return true;
}

export interface Segment {
  text?: string;
  avg_logprob?: number;
  compression_ratio?: number;
  no_speech_prob?: number;
}

/** Subtitle credits and sign-offs. Dropped when they are all a segment says. */
const NEVER_SPOKEN = [
  /^(thank you|thanks)( (so|very) much)? for (watching|viewing)( (the|this|my) video)?$/,
  /^(please )?(like and )?subscribe( to (my|the|our) channel)?$/,
  /^(muchas )?gracias por ver (el|este) video$/,
  /^suscribete( (al|a mi) canal)?$/,
  /^subtitulos (realizados |creados )?por la comunidad de amara ?org$/,
  /^(subtitles|captions|transcribed|transcription) by\b.*$/,
];

/** Things people do say, but which Whisper also invents. Kept only when it was confident. */
const OFTEN_INVENTED = new Set([
  "thank you", "thank you very much", "thank you so much", "thanks", "you", "bye", "bye bye", "okay", "ok", "so", "the end",
  "gracias", "muchas gracias", "adios",
]);

/** The words in a Whisper reply that look really spoken; "" when none do. */
export function realSpeech(segments: Segment[], voicedSeconds: number | undefined): string {
  if (voicedSeconds === 0) return "";
  return segments
    .filter((segment) => isReal(segment, voicedSeconds))
    .map((segment) => segment.text!.trim())
    .join(" ");
}

function isReal(segment: Segment, voicedSeconds: number | undefined): boolean {
  const said = (segment.text ?? "")
    .normalize("NFD")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!said || NEVER_SPOKEN.some((pattern) => pattern.test(said))) return false;
  // Missing numbers count as "not sure", which only matters for the suspicious phrases.
  const noSpeech = segment.no_speech_prob ?? 0.5;
  const confidence = segment.avg_logprob ?? -1;
  if ((segment.compression_ratio ?? 1) > 2.4) return false; // the same words over and over
  if (noSpeech > 0.6 && confidence < -0.7) return false;
  if (OFTEN_INVENTED.has(said)) return noSpeech < 0.3 && confidence > -0.5 && (voicedSeconds ?? 1) >= 0.4;
  return true;
}
