import { defineConfig } from "vitest/config";
import path from "path";

const stub = (name: string) => path.resolve(__dirname, "test/__mocks__", name);

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    reporters: ["default"],
    alias: {
      "bundle-iife:../client/loader.ts": stub("script.ts"),
      "bundle-esm:../client/runtime.ts": stub("script.ts"),
      "../styles/dataview.scss": stub("script.ts"),
    },
  },
});
