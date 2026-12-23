// The glasses' microphone. One listener at a time. STUB: internals to be written.
export type Phrase = { pcm: Uint8Array; speaker: 'self' | 'other' | 'unknown'; startedAt: number }; // 16 kHz s16le mono
export type ListenOptions = {
  onPhrase(p: Phrase): void;      // one stretch of speech, cut at a pause (or at maxMs)
  onLevel?(level: number): void;  // 0..1, a few times a second, for a simple meter
  pauseMs?: number;               // silence that ends a phrase (default 800)
  maxMs?: number;                 // longest phrase (default 15000)
};
export type Listening = { stop(): Promise<void> }; // delivers the unfinished phrase, then closes the microphone

// Set by core: the glasses connection and the user's "microphone off" switch.
let mic: { audioControl(on: boolean): Promise<boolean>; blocked(): boolean } | null = null;
export const connectMic = (m: typeof mic) => { mic = m; };
// Core passes every audio event here.
export function onAudio(_e: { audioPcm: Uint8Array; speakerRole?: string }): void { /* stub */ }
export async function listen(_o: ListenOptions): Promise<Listening> {
  if (!mic) throw new Error('Open NOVA on your glasses first.');
  if (mic.blocked()) throw new Error('The microphone is switched off on your phone.');
  throw new Error('Not built yet.');
}
export async function stopMic(): Promise<void> { await mic?.audioControl(false); }
