import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@pretty-aui\/(core|wikilink|session|acp)$/,
        replacement: resolve(root, "packages/$1/src/index.ts"),
      },
      {
        find: /^@pretty-aui\/(core|wikilink|session|acp)\/(.+)$/,
        replacement: resolve(root, "packages/$1/src/$2.ts"),
      },
      {
        find: /^pretty-aui$/,
        replacement: resolve(root, "packages/cli/src/index.ts"),
      },
    ],
  },
  test: {
    include: [
      "tests/core/**/*.test.ts",
      "tests/wikilink/**/*.test.ts",
      "tests/session/**/*.test.ts",
      "tests/acp/**/*.test.ts",
      "tests/cli/**/*.test.ts",
      "tests/scripts/**/*.test.ts",
    ],
    exclude: [".references/**", ".local/**", "node_modules/**"],
    globals: true,
    environment: "jsdom",
    setupFiles: ["tests/setup.ts"],
    fileParallelism: false,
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
