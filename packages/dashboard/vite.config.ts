import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// envDir stays this folder: the repo's .env holds the keys, and only VITE_ names here ever reach the page.
export default defineConfig({
  plugins: [react()],
  base: "./", // relative asset paths, so the built pages open from any folder (the static demo, U7)
  server: { host: "127.0.0.1", port: 5173, strictPort: true, proxy: { "/api": "http://127.0.0.1:8787" } },
});
