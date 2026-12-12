// oxlint-disable-next-line effecttsgo/node-builtin-import -- the editor takes the terminal, so it runs synchronously
import * as NodeChildProcess from "node:child_process";

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * Opens `path` in `$VISUAL` or `$EDITOR` with the terminal handed over, and takes it back after.
 *
 * tui has no public way to lend the terminal, but its Ctrl+Z suspend does exactly that: it gives
 * the terminal back, then stops the process with SIGTSTP. Swapping that one signal for the editor
 * reuses its restore and redraw.
 */
export function openInEditor(path: string): string | null {
  const editor = process.env.VISUAL || process.env.EDITOR || "vi";
  if (process.listenerCount("SIGTSTP") === 0) return "This terminal can't be handed to an editor.";
  let error: string | null = null;
  const kill = process.kill;
  process.kill = ((pid: number, signal?: string | number) => {
    if (pid !== process.pid || signal !== "SIGTSTP") return kill.call(process, pid, signal);
    process.kill = kill;
    // A shell, so an EDITOR with arguments ("code --wait") works.
    const result = NodeChildProcess.spawnSync(`${editor} ${quote(path)}`, {
      shell: true,
      stdio: "inherit",
    });
    if (result.error) error = result.error.message;
    else if (result.status !== 0) error = `${editor} exited with ${result.status}`;
    // Thrown, the suspend takes the terminal back at once instead of waiting for SIGCONT.
    throw new Error("resumed");
  }) as typeof process.kill;
  try {
    process.emit("SIGTSTP", "SIGTSTP");
  } finally {
    process.kill = kill;
  }
  return error;
}
