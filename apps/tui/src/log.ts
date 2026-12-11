// oxlint-disable effecttsgo/node-builtin-import -- logs go to a file in the state folder before any Effect runtime exists
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { stateDir } from "./storage.ts";

/** Anything written to stdout tears the screen, so logs (Effect's included) go to a file. */
export function redirectConsoleToFile() {
  NodeFS.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const log = NodeFS.createWriteStream(NodePath.join(stateDir, "tui.log"), { flags: "a" });
  for (const level of ["log", "info", "warn", "error", "debug", "trace"] as const) {
    console[level] = (...args: unknown[]) => log.write(`[${level}] ${NodeUtil.format(...args)}\n`);
  }
}
