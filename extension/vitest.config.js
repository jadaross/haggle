import { defineConfig } from "vitest/config";

// Quiet-hours and peak-window tests use local time; pin it.
process.env.TZ = "Europe/London";

export default defineConfig({
  test: {
    include: ["test/**/*.test.js"],
    environment: "node",
    setupFiles: ["test/setup.js"],
    restoreMocks: true,
  },
});
