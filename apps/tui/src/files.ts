// oxlint-disable effecttsgo/node-builtin-import -- the terminal client keeps its state in plain files
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { stateDir } from "./storage.ts";

/** A small state file in the TUI's state folder. Several TUIs can share one. */
export function stateFile(name: string) {
  const path = NodePath.join(stateDir, name);
  return {
    path,
    read(): string | null {
      try {
        return NodeFS.readFileSync(path, "utf8");
      } catch {
        return null;
      }
    },
    /** Written to a temporary file and renamed, so another TUI never reads half a file. */
    write(contents: string) {
      NodeFS.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
      const temp = `${path}.${process.pid}.tmp`;
      NodeFS.writeFileSync(temp, contents, { mode: 0o600 });
      NodeFS.renameSync(temp, path);
    },
    /** Calls `changed` when another process rewrites the file; returns the stop function. */
    watch(changed: () => void): () => void {
      NodeFS.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
      // The folder, not the file: a rename replaces the file, which ends a watch on it.
      const watcher = NodeFS.watch(stateDir, (_event, file) => {
        if (file === name) changed();
      });
      return () => watcher.close();
    },
  };
}
