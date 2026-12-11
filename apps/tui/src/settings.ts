// oxlint-disable effecttsgo/node-builtin-import -- settings are read synchronously before the first frame
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { stateDir } from "./storage.ts";

export interface TuiSettings {
  /** Nerd Font glyphs need a patched font; `plain` uses ordinary characters. */
  readonly icons: "nerd" | "plain";
  readonly mouse: boolean;
  /** Desktop notifications while the terminal is in the background. */
  readonly notifications: boolean;
}

const DEFAULTS: TuiSettings = { icons: "nerd", mouse: true, notifications: true };

/** The TUI's own settings, in the state folder; anything unreadable falls back to the defaults. */
export function readSettings(): TuiSettings {
  try {
    const raw = JSON.parse(
      NodeFS.readFileSync(NodePath.join(stateDir, "settings.json"), "utf8"),
    ) as Partial<Record<keyof TuiSettings, unknown>>;
    return {
      icons: raw.icons === "plain" ? "plain" : DEFAULTS.icons,
      mouse: raw.mouse === false ? false : DEFAULTS.mouse,
      notifications: raw.notifications === false ? false : DEFAULTS.notifications,
    };
  } catch {
    return DEFAULTS;
  }
}
