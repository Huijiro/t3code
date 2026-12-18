import { startApp } from "./app.ts";
import { redirectConsoleToFile } from "./log.ts";
import { localServer, type OwnServer } from "./runtime.ts";

export interface TuiOptions {
  /** The server `t3 tui` runs beside, with the session it issued for this run. */
  readonly local?: { readonly httpBaseUrl: string; readonly token: string };
  /** With no server running yet: resolves to a session once one starts. */
  readonly waitForLocal?: () => Promise<{ readonly httpBaseUrl: string; readonly token: string }>;
  /** The server `t3 tui` started for `waitForLocal`, when none was running. */
  readonly ownServer?: OwnServer;
  /** Pairs with a remote server before showing it. */
  readonly pairingUrl?: string;
  /** The folder the TUI started in: new threads default to the project holding it. */
  readonly cwd?: string;
}

/** Runs the terminal client until the user quits; resolves to its exit code. */
export function runTui(options: TuiOptions): Promise<number> {
  redirectConsoleToFile();
  localServer.session = options.local ?? null;
  localServer.waitForSession = options.waitForLocal ?? null;
  localServer.own = options.ownServer ?? null;
  return startApp({
    ...(options.pairingUrl ? { pairingUrl: options.pairingUrl } : {}),
    ...(options.cwd ? { cwd: options.cwd } : {}),
  });
}
