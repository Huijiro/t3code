// oxlint-disable-next-line effecttsgo/node-builtin-import -- bracketed paste goes to the terminal stdin is on, as tui does
import * as NodeFS from "node:fs";

import type { TerminalInput } from "tui";

const FOCUS_ON = "\x1b[?1004h";
const FOCUS_OFF = "\x1b[?1004l";
// xterm's modifyOtherKeys: tmux sends Ctrl+H and Ctrl+J as keys of their own only when asked this
// way (tui asks with the kitty protocol, which tmux ignores). tui reads both forms of reply.
const KEYS_ON = "\x1b[>4;2m";
const KEYS_OFF = "\x1b[>4m";
const FOCUS_IN = "\x1b[I";
const FOCUS_OUT = "\x1b[O";

/** Text inside an OSC sequence: control characters and the separators end it early. */
const clean = (value: string) => value.replace(/[\x00-\x1f\x7f;]/g, " ").slice(0, 200);

/** The notification escape the terminal understands; OSC 9 is the widest. */
function notification(title: string, body: string, env: NodeJS.ProcessEnv): string {
  const term = `${env.TERM ?? ""} ${env.TERM_PROGRAM ?? ""}`;
  if (env.KITTY_WINDOW_ID) return `\x1b]99;;${clean(title)}: ${clean(body)}\x1b\\`;
  if (/foot|rxvt|konsole|vte/i.test(term) || env.VTE_VERSION)
    return `\x1b]777;notify;${clean(title)};${clean(body)}\x1b\\`;
  return `\x1b]9;${clean(title)}: ${clean(body)}\x1b\\`;
}

// tmux drops OSC notifications unless wrapped in its passthrough, which needs `allow-passthrough on`.
const forTmux = (sequence: string) => `\x1bPtmux;${sequence.replaceAll("\x1b", "\x1b\x1b")}\x1b\\`;

/**
 * Desktop notifications for a terminal app: sent only while the terminal window is in the
 * background, which focus reports (`CSI ?1004h`) say. Terminals that never report focus count
 * as focused, so they get none rather than one for everything.
 */
export function createNotifier(env: NodeJS.ProcessEnv = process.env) {
  const { stdin, stdout } = process;
  let focused = true;
  const watch = (chunk: Uint8Array | string) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("latin1");
    const inAt = text.lastIndexOf(FOCUS_IN);
    const outAt = text.lastIndexOf(FOCUS_OUT);
    if (inAt !== outAt) focused = inAt > outAt;
  };
  const input: TerminalInput = {
    get isTTY() {
      return stdin.isTTY;
    },
    setRawMode: (mode) => stdin.setRawMode?.(mode),
    on: (event, listener) => {
      stdin.on(event, listener);
      return input;
    },
    removeListener: (event, listener) => stdin.removeListener(event, listener),
    // tui frames pastes through this; its own stdin path writes the same way.
    write: (bytes) =>
      typeof bytes === "string"
        ? NodeFS.writeSync(stdin.fd, bytes)
        : NodeFS.writeSync(stdin.fd, bytes),
    resume: () => stdin.resume(),
    pause: () => stdin.pause(),
  };
  // A crash or a signal skips `stop`: the shell after it must not get these modes.
  const reset = () => {
    if (stdout.isTTY) NodeFS.writeSync(stdout.fd, FOCUS_OFF + KEYS_OFF);
  };
  return {
    input,
    /** Asks for focus reports and distinct Ctrl keys; call once the app owns the terminal. */
    start() {
      stdin.removeListener("data", watch);
      stdin.on("data", watch);
      process.removeListener("exit", reset);
      process.on("exit", reset);
      if (stdout.isTTY) stdout.write(FOCUS_ON + KEYS_ON);
    },
    stop() {
      stdin.removeListener("data", watch);
      process.removeListener("exit", reset);
      reset();
    },
    get focused() {
      return focused;
    },
    send(title: string, body: string) {
      if (focused || !stdout.isTTY) return;
      const sequence = notification(title, body, env);
      stdout.write(env.TMUX ? forTmux(sequence) : sequence);
    },
  };
}

export type Notifier = ReturnType<typeof createNotifier>;
