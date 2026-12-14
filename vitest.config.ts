import { defineConfig } from "vitest/config";

// Tests that start an in-memory database are slow on a busy machine; one limit for all of them.
export default defineConfig({ test: { testTimeout: 60000, hookTimeout: 60000, env: { AI_CALLS_ENABLED: "1" } } });
