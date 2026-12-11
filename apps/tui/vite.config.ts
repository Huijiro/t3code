// oxlint-disable effecttsgo/node-builtin-import -- build config, outside any Effect
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import "vite-plus/test/config";
import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Settings, queues and drafts go here, never to the developer's own TUI state.
    env: { T3_TUI_HOME: NodePath.join(NodeOS.tmpdir(), `t3code-tui-test-${process.pid}`) },
  },
});
