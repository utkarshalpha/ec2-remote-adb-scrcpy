import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// The page is served by web/server.py. In development, run the server first
// (python web/server.py) and open it once at http://127.0.0.1:8765 so it sets
// the session cookie; this dev server then forwards everything else to it.
const backend = "http://127.0.0.1:8765";

export default defineConfig({
  base: "./",
  plugins: [react()],
  build: {
    outDir: "dist",
    assetsDir: "assets",
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      "/api": backend,
      "/login": backend,
      "/logout": backend,
      "/static": backend,
      "/ws": { target: backend, ws: true },
    },
  },
  test: {
    environment: "node",
    include: ["src/__tests__/**/*.test.ts"],
  },
});
