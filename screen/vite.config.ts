import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The agent's event server. The dev server proxies its routes so the browser
// talks to one origin.
const agent = `http://127.0.0.1:${process.env.AGENT_PORT || 8787}`;

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: Number(process.env.SCREEN_PORT || 5173),
    proxy: Object.fromEntries(["/ask", "/break", "/events", "/balances"].map((p) => [p, agent])),
  },
});
