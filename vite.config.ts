import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@shared": path.resolve(__dirname, "src/shared"),
      "@client": path.resolve(__dirname, "src/client"),
    },
    dedupe: ["katex"],
  },
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/@cortex-js/compute-engine")) return "vendor-compute-engine";
          if (id.includes("node_modules/mathlive")) return "vendor-mathlive";
          if (id.includes("node_modules/pdfjs-dist") || id.includes("node_modules/react-pdf")) {
            return "vendor-pdfjs";
          }
          if (id.includes("node_modules/jsxgraph")) return "vendor-jsxgraph";
          if (id.includes("node_modules/mafs")) return "vendor-mafs";
          if (id.includes("node_modules/matter-js")) return "vendor-matter";
          if (id.includes("node_modules/mammoth")) return "vendor-mammoth";
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8787",
        changeOrigin: true,
      },
    },
  },
});
