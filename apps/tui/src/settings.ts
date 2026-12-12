import { stateFile } from "./files.ts";

export interface TuiSettings {
  /** Nerd Font glyphs need a patched font; `plain` uses ordinary characters. */
  readonly icons: "nerd" | "plain";
  readonly mouse: boolean;
  /** Desktop notifications while the terminal is in the background. */
  readonly notifications: boolean;
  /** Default: sidebar and thread. Focus: tabs. Tiles: up to four threads at once. */
  readonly layout: "default" | "focus" | "tiles";
  /** Normal and insert modes in the composer. */
  readonly vim: boolean;
  /** A locale, or "system" for the terminal's own. */
  readonly language: string;
}

const DEFAULTS: TuiSettings = {
  icons: "nerd",
  mouse: true,
  notifications: true,
  layout: "default",
  vim: false,
  language: "system",
};

/** The TUI's own settings, in the state folder; anything unreadable falls back to the defaults. */
const file = stateFile("settings.json");

export function readSettings(): TuiSettings {
  try {
    const raw = JSON.parse(file.read() ?? "{}") as Partial<Record<keyof TuiSettings, unknown>>;
    return {
      icons: raw.icons === "plain" ? "plain" : DEFAULTS.icons,
      mouse: raw.mouse === false ? false : DEFAULTS.mouse,
      notifications: raw.notifications === false ? false : DEFAULTS.notifications,
      layout: raw.layout === "focus" || raw.layout === "tiles" ? raw.layout : DEFAULTS.layout,
      vim: raw.vim === true,
      language: typeof raw.language === "string" ? raw.language : DEFAULTS.language,
    };
  } catch {
    return DEFAULTS;
  }
}

/** Keeps keys this version doesn't know, so an older TUI never drops a newer one's settings. */
export function writeSettings(settings: TuiSettings) {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(file.read() ?? "{}") as Record<string, unknown>;
  } catch {
    // Unreadable: rewritten whole.
  }
  file.write(`${JSON.stringify({ ...raw, ...settings }, null, 2)}\n`);
}
