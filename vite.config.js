import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
  base: "./",
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    watch: { ignored: ["**/trash/**", "**/.ui-test/**", "**/release/**"] },
    fs: {
      // Vite replaces its default deny list when custom folder rules are supplied.
      deny: [
        ".env",
        ".env.*",
        "*.{crt,pem,key,p12,pfx,cer,der}",
        ".npmrc",
        ".yarnrc.yml",
        "**/.git/**",
        "**/trash/**",
        "**/.ui-test/**",
        "**/release/**",
      ],
    },
  },
  build: { outDir: "dist", chunkSizeWarningLimit: 1500 },
});
