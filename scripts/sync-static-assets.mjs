import { cpSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function copyIfExists(srcRel, destRel) {
  const src = path.join(rootDir, srcRel);
  const dest = path.join(rootDir, destRel);
  if (!existsSync(src)) return;
  mkdirSync(dest, { recursive: true });
  cpSync(src, dest, { recursive: true, force: true });
}

// Self-host MathLive fonts & sounds to prevent 404 errors on desktop & mobile
copyIfExists("node_modules/mathlive/fonts", "public/mathlive/fonts");
copyIfExists("node_modules/mathlive/sounds", "public/mathlive/sounds");

// Self-host PDF.js CJK CMaps for Chinese PDF parsing & rendering without external CDN
copyIfExists("node_modules/pdfjs-dist/cmaps", "public/pdfjs/cmaps");
copyIfExists("node_modules/pdfjs-dist/standard_fonts", "public/pdfjs/standard_fonts");
