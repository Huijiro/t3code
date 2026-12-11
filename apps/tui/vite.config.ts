import "vite-plus/test/config";
import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Settings and caches go here, never to the developer's own TUI state.
    env: { T3_TUI_HOME: "/nonexistent/t3code-tui-test" },
  },
});
