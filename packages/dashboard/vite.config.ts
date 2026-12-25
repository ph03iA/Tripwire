import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// envDir stays this folder: the repo's .env holds the keys, and only VITE_ names here ever reach the page.
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  base: "./", // relative asset paths, so the built pages open from any folder (the static demo, U7)
  // live.html is the analysts' desk (P5), which npm run live serves. The static demo has no service to look at.
  build: { rolldownOptions: { input: mode === "demo" ? ["index.html"] : ["index.html", "live.html"] } },
  server: { host: "127.0.0.1", port: 5173, strictPort: true, proxy: { "/api": "http://127.0.0.1:8787", "/desk": "http://127.0.0.1:8789" } },
}));
