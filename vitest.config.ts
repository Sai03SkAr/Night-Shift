import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    pool: "forks",
    globalSetup: ["test/global-setup.ts"],
    testTimeout: 30_000,
    coverage: {
      provider: "v8",
      include: ["src/**"],
      // The default excludes drop every file ending in -test.ts, which would leave src/plug-test.ts out of the report.
      exclude: [],
      reporter: ["text", "lcov"],
    },
  },
});
