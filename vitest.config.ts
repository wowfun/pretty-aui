import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@pretty-aui\/(design|core|wikilink|session|acp)$/,
        replacement: resolve(root, "packages/$1/src/index.ts"),
      },
      {
        find: /^@pretty-aui\/(design|core|wikilink|session|acp)\/(.+)$/,
        replacement: resolve(root, "packages/$1/src/$2.ts"),
      },
      {
        find: /^@pretty-aui\/cli$/,
        replacement: resolve(root, "packages/cli/src/index.ts"),
      },
    ],
  },
  test: {
    maxWorkers: 2,
    testTimeout: 15_000,
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          testTimeout: 15_000,
          include: [
            "tests/design/**/*.test.ts",
            "tests/session/**/*.test.ts",
            "tests/acp/**/*.test.ts",
            "tests/cli/**/*.test.ts",
            "tests/scripts/**/*.test.ts",
          ],
          exclude: [
            "tests/cli/*-dom.test.ts",
            "tests/cli/host-extension-slots.test.ts",
            ".references/**",
            ".local/**",
            "node_modules/**",
          ],
          globals: true,
          environment: "node",
        },
      },
      {
        extends: true,
        test: {
          name: "dom",
          // Share worker-thread module cache for jsdom boot so mounted 9P/WSL2 trees avoid 60s forks IPC init timeouts
          pool: "threads",
          include: [
            "tests/core/**/*.test.ts",
            "tests/wikilink/**/*.test.ts",
            "tests/cli/*-dom.test.ts",
            "tests/cli/host-extension-slots.test.ts",
          ],
          exclude: [".references/**", ".local/**", "node_modules/**"],
          globals: true,
          environment: "jsdom",
          setupFiles: ["tests/setup.ts"],
        },
      },
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      include: ["packages/*/src/**/*.ts"],
      exclude: ["packages/*/src/**/*.d.ts"],
      thresholds: {
        statements: 70,
        branches: 60,
        functions: 70,
        lines: 70,
      },
    },
  },
});
