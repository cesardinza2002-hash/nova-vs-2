// The glasses' microphone. One listener at a time.
// Sound arrives in pieces of any size. It is cut into 20 ms blocks; a block counts as speech when it is
// clearly louder than the room, and the room's own level is learned all the time.
export type Phrase = { pcm: Uint8Array; speaker: 'self' | 'other' | 'unknown'; startedAt: number }; // 16 kHz s16le mono
export type ListenOptions = {
  onPhrase(p: Phrase): void;      // one stretch of speech, cut at a pause (or at maxMs)
  onEnd?(problem: string): void;  // listening ended without you calling stop(): show this
  onLevel?(level: number): void;  // 0..1, a few times a second, for a simple meter. Stops coming if the microphone dies.
  pauseMs?: number;               // silence that ends a phrase (default 800)
  maxMs?: number;                 // longest phrase (default 15000)
  faint?: boolean;                // also catch voices little louder than a noisy room; phrases then end less neatly among other voices
  lostS?: number;                 // seconds without any sound data before giving up (default 20)
};
export type Listening = { stop(): Promise<void> }; // delivers the unfinished phrase, then closes the microphone

type Role = Phrase['speaker'];
type Block = { pcm: Uint8Array; level: number; role: Role };

const MS = 20;               // one block
const BYTES = 640;           // 20 ms of 16 kHz s16le
const BEFORE = 300 / MS;     // kept before speech starts
const AFTER = 200 / MS;      // kept after it ends
const SHORTEST = 300 / MS;   // anything shorter is a click or a cough
const ENOUGH = 160 / MS;     // this much loud sound, close together, starts a phrase
const JOIN = 300 / MS;       // gaps inside words, while deciding whether speech started
const HISTORY = 3000 / MS;   // sound kept while nobody speaks
const ROOM_STEP = 500 / MS;  // the room's level is the quietest moment of the last 12 steps (6 s)
const START_MIN = 80;        // never react to anything quieter than this (of 32768)
const KEEP_MIN = 50;
const REOPEN_S = 3;          // no sound data at all for this long: ask for the microphone again...
const GIVE_UP_S = 6;         // ...and then give up
const LOST_S = 20;           // more patient once sound has arrived: glasses may send nothing while it is quiet
const ASK_AGAIN_S = 15;      // meanwhile, ask again this often: Bluetooth may have dropped and come back

const BLOCKED = 'The microphone is switched off on your phone.';

function join(blocks: Block[]): Uint8Array {
  const all = new Uint8Array(blocks.length * BYTES);
  blocks.forEach((b, i) => all.set(b.pcm, i * BYTES));
  return all;
}

// The noisier the room, the less a voice stands out: for faint voices ask for less, down to half.
const less = (room: number, faint: boolean) => faint ? Math.min(1, Math.max(0.5, 1 - 0.5 * Math.log10(room / 40))) : 1;
const startLevel = (room: number, faint: boolean) => Math.max(START_MIN, room * 4 * less(room, faint));  // louder than this starts a phrase
const keepLevel = (room: number, faint: boolean) => Math.max(KEEP_MIN, room * 2.5 * less(room, faint));  // and louder than this keeps it going

// Who spoke for most of these blocks.
function speakerOf(blocks: Block[]): Role {
  const n = { self: 0, other: 0, unknown: 0 };
  for (const b of blocks) n[b.role]++;
  return n.self > n.other && n.self > n.unknown ? 'self' : n.other > n.self && n.other > n.unknown ? 'other' : 'unknown';
}

// Cuts the sound into phrases. Knows nothing about the glasses.
class Cutter {
  private part = new Uint8Array(BYTES); // the block being filled; pieces may end anywhere, even mid-sample
  private filled = 0;
  private blocks: Block[] = [];         // the current phrase, or recent sound while nobody speaks
  private speaking = false;
  private continued = false;            // this phrase continues one that was cut at maxMs
  private first = 0;                    // first and last loud block
  private last = -1;
  private low = 0;                      // high-pass filter: ignores rumble and a constant offset
  private powers: number[] = [];
  private room: number[] = [];
  private steps = 0;
  private average = 0;
  private peak = 0;                     // how loud this speaker is
  private meter = 0;
  private pause: number;
  private faint: boolean;
  private max: number;
  private closed = false;
  private o: ListenOptions;

  constructor(o: ListenOptions) {
    this.o = o;
    this.faint = !!o.faint;
    this.pause = Math.max(AFTER, Math.round((o.pauseMs ?? 800) / MS));
    this.max = Math.max(50, Math.round((o.maxMs ?? 15000) / MS));
  }

  feed(pcm: Uint8Array, role: Role) {
    for (let i = 0; i < pcm.length && !this.closed;) {
      const n = Math.min(BYTES - this.filled, pcm.length - i);
      this.part.set(pcm.subarray(i, i + n), this.filled);
      i += n;
      this.filled += n;
      if (this.filled < BYTES) break;
      const full = this.part;
      this.part = new Uint8Array(BYTES);
      this.filled = 0;
      this.add(full, role);
    }
  }

  // No sound data is arriving: treat it as a pause.
  idle() { if (this.speaking) this.finish(); }

  // keep: deliver whatever was being said. Nothing more comes out after this.
  close(keep: boolean) {
    this.closed = true;
    if (keep && this.speaking) this.finish();
  }

  private loudness(pcm: Uint8Array): number {
    const v = new DataView(pcm.buffer);
    let sum = 0;
    for (let i = 0; i < BYTES; i += 2) {
      const x = v.getInt16(i, true);
      this.low += (x - this.low) * 0.04; // about 100 Hz
      sum += (x - this.low) ** 2;
    }
    this.powers.push(sum / (BYTES / 2));
    if (this.powers.length > 3) this.powers.shift();
    return Math.sqrt(this.powers.reduce((a, b) => a + b) / this.powers.length);
  }

  private add(pcm: Uint8Array, role: Role) {
    if (!this.powers.length) this.low = new DataView(pcm.buffer).getInt16(0, true);
    const level = this.loudness(pcm);
    if (this.steps++ % ROOM_STEP === 0) { this.room.push(level); if (this.room.length > 12) this.room.shift(); }
    const r = this.room.length - 1;
    this.room[r] = Math.min(this.room[r], level);
    const room = Math.min(...this.room);
    this.average += (level - this.average) * 0.1;
    this.peak = Math.max(this.average, this.peak * 0.998);
    this.blocks.push({ pcm, level, role });

    if (this.speaking) this.during(room);
    else this.waiting(room);

    this.meter = Math.max(this.meter, level);
    if (this.steps % 12 === 0 && !this.closed) { // about four times a second: 0 is the room, 1 is 30 dB above it
      const db = 20 * Math.log10(Math.max(this.meter, 1) / Math.max(room, 30));
      this.meter = 0;
      report(() => this.o.onLevel?.(Math.min(1, Math.max(0, db / 30))));
    }
  }

  private waiting(room: number) {
    // Looks back over recent sound every time: if someone spoke right at the start, the room's level
    // (and so the difference) is only known after their first pause.
    const end = this.blocks.length;
    const first = this.lookBack(end, room);
    const need = startLevel(room, this.faint);
    const loud = this.blocks.slice(first).filter(b => b.level >= need).length;
    if (loud < ENOUGH) { if (end > HISTORY) this.blocks.shift(); return; }
    this.first = first;
    this.last = end - 1;
    while (this.blocks[this.last].level < need) this.last--;
    this.speaking = true;
    this.continued = false;
    this.peak = this.average;
  }

  // Where the speech that reaches up to block i began.
  private lookBack(i: number, room: number): number {
    const need = startLevel(room, this.faint);
    let first = i;
    for (let gap = 0; --i >= 0 && gap <= JOIN;) {
      if (this.blocks[i].level >= need) { first = i; gap = 0; } else gap++;
    }
    return first;
  }

  private during(room: number) {
    const now = this.blocks.length - 1;
    // Compared with the speaker too, so other voices further away do not keep a phrase open.
    if (this.blocks[now].level >= Math.max(keepLevel(room, this.faint), this.peak * 0.35)) this.last = now;
    if (!this.continued) this.first = this.lookBack(this.first, room);
    if (now - this.last >= this.pause) this.finish();
    else if (now + 1 - this.start() >= this.max) this.split();
  }

  private start() { return this.continued ? 0 : Math.max(0, this.first - BEFORE); }

  private finish() {
    const end = Math.min(this.blocks.length, this.last + 1 + AFTER);
    const said = this.blocks.slice(this.start(), end);
    // Judged again with what is known now: a new steady noise (a fan starting) looks like speech
    // until the room's level is learned.
    const keep = keepLevel(Math.min(...this.room), this.faint);
    const loud = said.filter(b => b.level >= keep).length;
    const length = this.last - this.first + 1;
    this.blocks = this.blocks.slice(end);
    this.speaking = false;
    if (this.continued ? loud > 0 : loud >= ENOUGH && length >= SHORTEST) this.deliver(said, keep);
  }

  // Too long: cut at the quietest moment of the last second, and carry on with the rest.
  private split() {
    const start = this.start();
    const max = start + this.max;
    let cut = max - Math.min(50, Math.floor(this.max / 4));
    for (let i = cut; i < max; i++) if (this.blocks[i].level < this.blocks[cut].level) cut = i;
    const said = this.blocks.slice(start, cut + 1);
    this.blocks = this.blocks.slice(cut + 1);
    this.last -= cut + 1;
    this.continued = true;
    this.deliver(said, keepLevel(Math.min(...this.room), this.faint));
  }

  private deliver(said: Block[], keep: number) {
    const startedAt = Date.now() - (said.length + this.blocks.length) * MS;
    const loud = said.filter(b => b.level >= keep);
    report(() => this.o.onPhrase({ pcm: join(said), speaker: speakerOf(loud), startedAt }));
  }
}

// A mistake in an app must not break the sound for the next phrase.
function report(f: () => void) { try { f(); } catch (e) { setTimeout(() => { throw e; }); } }

// Set by core: the glasses connection and the user's "microphone off" switch.
let mic: { audioControl(on: boolean): Promise<boolean>; blocked(): boolean } | null = null;
export const connectMic = (m: typeof mic) => { mic = m; };

type Active = { cutter: Cutter; heard(): void; stop(keep?: boolean): Promise<void> };
let active: Active | null = null;
let offAt = 0; // when the microphone was last told to stop

// On and off commands go one after the other, so a quick stop and start cannot arrive swapped.
let queue: Promise<unknown> = Promise.resolve();
function power(on: boolean, wanted = () => true): Promise<boolean> {
  const step = queue.then(async () => {
    if (!mic || !wanted()) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([mic.audioControl(on), new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('no answer')), 5000); })]);
    } finally { clearTimeout(timer); }
  });
  queue = step.catch(() => { /* the caller deals with it */ });
  return step;
}
async function powerOff() {
  offAt = Date.now();
  if (!await power(false).catch(() => false)) await power(false, () => !active).catch(() => { /* onAudio tries again if sound keeps coming */ });
}

// Core passes every audio event here.
export function onAudio(e: { audioPcm: Uint8Array; speakerRole?: string }): void {
  if (!active) { // still sending after it was told to stop: tell it again
    if (Date.now() - offAt > 3000) powerOff();
    return;
  }
  if (mic?.blocked()) { active.stop(false); return; }
  if (!e.audioPcm?.length) return;
  active.heard();
  active.cutter.feed(e.audioPcm, e.speakerRole === 'self' || e.speakerRole === 'other' ? e.speakerRole : 'unknown');
}

// Resolves when sound really arrives; rejects with a message to show if it does not.
export async function listen(o: ListenOptions): Promise<Listening> {
  if (!mic) throw new Error('Open NOVA on your glasses first.');
  if (mic.blocked()) throw new Error(BLOCKED);
  active?.stop();
  return new Promise<Listening>((resolve, reject) => {
    let quiet = 0; // seconds without any sound data
    let started = false;
    let stopped: Promise<void> | null = null;
    const end = (message: string, keep = true, byApp = false) => {
      if (stopped) return stopped;
      clearInterval(timer);
      if (active === me) active = null;
      me.cutter.close(keep && !mic?.blocked());
      stopped = powerOff();
      if (!started) reject(new Error(message));
      else if (!byApp) report(() => o.onEnd?.(message));
      return stopped;
    };
    const me: Active = {
      cutter: new Cutter(o),
      heard() { quiet = 0; started = true; resolve({ stop: () => end('', true, true) }); },
      stop: (keep = true) => end(mic?.blocked() ? BLOCKED : 'The microphone was stopped.', keep),
    };
    const turnOn = () => power(true, () => active === me);
    const timer = setInterval(() => {
      if (mic?.blocked()) { end(BLOCKED, false); return; }
      quiet++;
      if (quiet === REOPEN_S || quiet % ASK_AGAIN_S === 0) turnOn().catch(() => { /* gives up below */ });
      if (started && quiet >= 2) me.cutter.idle();
      if (quiet >= (started ? o.lostS ?? LOST_S : GIVE_UP_S)) end('No sound is coming from the microphone. Put your glasses on and try again.');
    }, 1000);
    active = me;
    turnOn().then(
      ok => { if (!ok) end('The glasses did not turn on the microphone. Try again.'); },
      () => end('The microphone did not start. Check that Even may use it, then try again.'));
  });
}
export const isListening = () => !!active;
export async function stopMic(): Promise<void> { await (active ? active.stop() : powerOff()); }
