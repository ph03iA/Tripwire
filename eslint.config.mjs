import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

/** PRD R3: only the replay, which plays the world, and the metrics read ground truth. */
const noGroundTruth = (group) => ({
  "no-restricted-imports": ["error", {
    patterns: [
      { group: ["**/generator/**", "**/metrics*", "**/labels.json", "**/data/**", ...group], message: "The engine must not see labels (PRD R3)." },
      { group: ["**/types.js"], importNames: ["Label"], message: "The engine must not see labels (PRD R3)." },
    ],
  }],
});

export default defineConfig(
  { ignores: ["**/node_modules/**", "data/**", "runs/**", "handoff/**", "**/dist/**"] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    rules: {
      // AGENTS.md: 11+ must be refactored, so anything over 10 fails the build.
      complexity: ["error", 10],
    },
  },
  {
    // The analyst's prompt and the indicators it reads are in learning/, whose tests replay seed 42. Checked by packages/engine/src/lint.test.ts.
    files: ["packages/engine/src/agents/**", "packages/engine/src/learning/**"],
    ignores: ["packages/engine/src/learning/**/*.test.ts"],
    rules: noGroundTruth(["**/runner/**"]),
  },
  {
    // The engine, everything it runs, and the live service around it. The replay calls the engine, the commands and
    // promote.ts work on a replay's record, and service.child.ts is what the service's test kills.
    files: ["packages/engine/src/runner/**", "packages/engine/src/live/**"],
    ignores: ["runner/replay", "runner/cli", "runner/approve-cli", "runner/promote", "live/service.child", "*/*.test"].map((name) => `packages/engine/src/${name}.ts`),
    rules: noGroundTruth(["**/replay*"]),
  },
  {
    // PRD §9: the page gets the engine's types, never its code: the engine runs in Node and holds the keys. Tests may run it.
    files: ["packages/dashboard/src/**"],
    ignores: ["packages/dashboard/src/**/*.test.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", {
        patterns: [{ group: ["**/engine/**"], allowTypeImports: true, message: "Import only types from the engine (import type)." }],
      }],
    },
  },
);
