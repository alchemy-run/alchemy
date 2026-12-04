import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The page's Stories and Scenes sit next to their components, as Effect UI's guide does it.
    include: ["test/**/*.test.ts", "ui/**/*.test.ts"],
  },
});
