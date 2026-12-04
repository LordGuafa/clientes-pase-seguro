import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { localGatewayPlugin } from "./vite-local-gateway";

export default defineConfig({
  plugins: [react(), localGatewayPlugin()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    fs: {
      deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.local-ssh/**"],
    },
  },
});
