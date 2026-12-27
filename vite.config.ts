import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

function stripVendorSourcemaps(): Plugin {
  return {
    name: "strip-vendor-sourcemaps",
    enforce: "pre",
    load(id) {
      if (!id.includes("node_modules")) return null;
      const cleanId = id.split("?")[0];
      if (!cleanId.endsWith(".js") && !cleanId.endsWith(".mjs") && !cleanId.endsWith(".cjs")) {
        return null;
      }
      try {
        const code = fs.readFileSync(cleanId, "utf8");
        if (!code.includes("sourceMappingURL")) return null;
        return {
          code: code.replace(/\/\/[#@]\s*sourceMappingURL=.*$/gm, ""),
          map: { mappings: "" },
        };
      } catch {
        return null;
      }
    },
  };
}

function resolveAppRelease(): string {
  const fromEnv =
    process.env.VITE_APP_RELEASE?.trim() ||
    process.env.GITHUB_SHA?.trim().slice(0, 12);
  if (fromEnv) {
    return fromEnv;
  }
  try {
    const sha = execSync("git rev-parse --short HEAD", {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
    if (sha) {
      return sha;
    }
  } catch {
    // fallback when git metadata is unavailable
  }
  return `dev-${new Date().toISOString().slice(0, 10)}`;
}

export function resolveBuildSourcemap(
  rawValue: string | undefined = process.env.VITE_BUILD_SOURCEMAP,
): boolean | "inline" | "hidden" {
  const normalized = rawValue?.trim().toLowerCase();
  if (!normalized || normalized === "false" || normalized === "0" || normalized === "off") {
    return false;
  }
  if (normalized === "hidden") return "hidden";
  if (normalized === "inline") return "inline";
  if (normalized === "true" || normalized === "1" || normalized === "on") return true;
  return false;
}

export function resolveManualChunk(id: string): string | undefined {
  if (
    id.includes("/src/client/lib/ink/textures.generated") ||
    id.includes("/src/client/lib/ink/textures-paper.generated") ||
    id.includes("/src/client/lib/ink/typography-tiles.generated")
  ) {
    return "ink-textures";
  }
  if (id.includes("/src/client/i18n/dictionaries/zh-CN")) {
    return "i18n-zh";
  }
  if (!id.includes("node_modules")) return undefined;
  if (
    id.includes("node_modules/react/") ||
    id.includes("node_modules/react-dom/") ||
    id.includes("node_modules/scheduler/") ||
    id.includes("node_modules/tiny-invariant/") ||
    id.includes("node_modules/clsx/") ||
    id.includes("node_modules/tailwind-merge/") ||
    id.includes("node_modules/class-variance-authority/")
  ) {
    return "react-vendor";
  }
  if (id.includes("node_modules/radix-ui/") || id.includes("node_modules/@radix-ui/") || id.includes("node_modules/@floating-ui/")) {
    return "vendor-radix";
  }
  if (id.includes("node_modules/cmdk/") || id.includes("node_modules/sonner/") || id.includes("node_modules/vaul/")) {
    return "vendor-ui";
  }
  if (id.includes("node_modules/lucide-react/")) {
    return "icons-vendor";
  }
  if (id.includes("node_modules/echarts/") || id.includes("node_modules/zrender/")) {
    return "vendor-echarts";
  }
  if (
    id.includes("node_modules/katex/") ||
    id.includes("node_modules/react-markdown/") ||
    id.includes("node_modules/remark-") ||
    id.includes("node_modules/rehype-") ||
    id.includes("node_modules/unified/") ||
    id.includes("node_modules/micromark") ||
    id.includes("node_modules/mdast-") ||
    id.includes("node_modules/hast-") ||
    id.includes("node_modules/unist-") ||
    id.includes("node_modules/vfile") ||
    id.includes("node_modules/property-information/") ||
    id.includes("node_modules/comma-separated-tokens/") ||
    id.includes("node_modules/space-separated-tokens/") ||
    id.includes("node_modules/zwitch/") ||
    id.includes("node_modules/decode-named-character-reference/") ||
    id.includes("node_modules/character-entities")
  ) {
    return "markdown-vendor";
  }
  if (id.includes("node_modules/@cortex-js/compute-engine")) return "vendor-compute-engine";
  if (id.includes("node_modules/mathlive")) return "vendor-mathlive";
  if (id.includes("node_modules/pdfjs-dist") || id.includes("node_modules/react-pdf")) {
    return "vendor-pdfjs";
  }
  if (id.includes("node_modules/jsxgraph")) return "vendor-jsxgraph";
  if (id.includes("node_modules/mafs")) return "vendor-mafs";
  if (id.includes("node_modules/matter-js")) return "vendor-matter";
  if (id.includes("node_modules/mammoth")) return "vendor-mammoth";
  if (id.includes("node_modules/@tiptap/") || id.includes("node_modules/prosemirror-")) {
    return "vendor-tiptap";
  }
  return undefined;
}

const appRelease = resolveAppRelease();
const buildSourcemap = resolveBuildSourcemap();

export default defineConfig({
  plugins: [stripVendorSourcemaps(), react(), tailwindcss()],
  define: {
    __APP_RELEASE__: JSON.stringify(appRelease),
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src/client"),
      "@shared": path.resolve(__dirname, "src/shared"),
      "@client": path.resolve(__dirname, "src/client"),
    },
    dedupe: ["katex"],
  },
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
    sourcemap: buildSourcemap,
    rollupOptions: {
      output: {
        sourcemapExcludeSources: true,
        manualChunks: resolveManualChunk,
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
