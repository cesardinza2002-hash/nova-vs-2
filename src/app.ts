// The contract between NOVA's core (main.ts) and an app that lives in its own file in src/apps/.
// Core owns the glasses connection, drawing queue, gestures and storage; an app only describes
// what to show and reacts to gestures.
import type { Agenda, Settings, Weather } from './data';

export type Page = {
  containerTotalNum: number;
  textObject?: Record<string, unknown>[];
  listObject?: Record<string, unknown>[];
  imageObject?: Record<string, unknown>[];
};

export type Ctx = {
  settings: Settings;                    // live object: change it, then call save()
  save(): Promise<void>;
  // Separate storage for bigger things (chat history, recordings). JSON values. store() throws if it could not save.
  load<T>(key: string, fallback: T): Promise<T>;
  store(key: string, value: unknown): Promise<void>;
  data(): { agenda: Agenda; weather: Weather | null };
  redraw(): void;                        // this app's page changed layout: draw it again in full
  setText(id: number, name: string, content: string): void; // quick text change, no redraw
  // Starts Maps; returns '' or a problem to show. wanted() is asked again just before Maps opens.
  navigateTo(place: string, wanted?: () => boolean): Promise<string>;
  phoneChanged(): void;                  // to-dos, notes or reminders changed: refresh the phone lists
  debug(msg: string): void;              // Troubleshooting box; never log what was said, or keys
};

export interface NovaApp {
  // The current page. Exactly one container has isEventCapture: 1.
  page(): Page;
  open?(): void;                         // just opened from Home
  close?(): void;                        // left (Home, another app, NOVA closed): stop the microphone here
  tap?(index: number | null): void;      // index = selected list row, or null on a text page
  swipe?(dir: 1 | -1): void;             // text pages only; lists scroll by themselves
  back?(): boolean;                      // double-tap: return true if handled, false to go Home
  second?(): void;                       // once a second while open (timers)
  mountPhone?(el: HTMLElement): void;    // fill this app's section of the phone screen
}
export type MakeApp = (ctx: Ctx) => NovaApp;

// Container ids apps may use freely: 60 to 79.
export const SCREEN = { w: 576, h: 288, line: 27 };

// Ready-made pages in NOVA's look.
const frame = { borderWidth: 1, borderColor: 2, borderRadius: 6 };
export function textPage(content: string, id = 60, name = 'page'): Page {
  return { containerTotalNum: 1, textObject: [{ containerID: id, containerName: name, xPosition: 0, yPosition: 0, width: 576, height: 288, ...frame, paddingLength: 10, content, isEventCapture: 1 }] };
}
// Rows must already be cut to fit: use pxTruncate(text, 330) from @evenrealities/pretext. Max 20 rows.
export function listPage(rows: string[], info: string[]): Page {
  return {
    containerTotalNum: 2,
    listObject: [{ containerID: 61, containerName: 'list', xPosition: 0, yPosition: 0, width: 376, height: 288, ...frame, borderColor: 4, paddingLength: 6,
      itemContainer: { itemCount: rows.length, itemWidth: 356, isItemSelectBorderEn: 1, itemName: rows }, isEventCapture: 1 }],
    textObject: [{ containerID: 62, containerName: 'info', xPosition: 384, yPosition: 0, width: 192, height: 288, paddingLength: 6, content: info.join('\n'), textColor: 2, isEventCapture: 0 }],
  };
}
// Add this to a page whose visible boxes must not scroll or show a scroll bar when swiped.
export const swipeCatcher = { containerID: 63, containerName: 'swipes', xPosition: 573, yPosition: 2, width: 2, height: 28, paddingLength: 0, content: ' ', isEventCapture: 1 };
