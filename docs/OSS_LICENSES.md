# Open-Source Licenses & Commercial Compliance (开源许可证与商业合规清单)

TriEduOS adheres strictly to permissive open-source licenses (MIT / Apache-2.0 / BSD-2-Clause) compatible with commercial K-12 deployment.

## Loop 10: BYOD Document Parsing & Interactive STEM Canvas Dependencies

| Package | Version | Selected License | Runtime Location | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `unpdf` | `^3.1.0` | MIT | Cloudflare Workers (Edge) | PDF text extraction, TOC outline extraction, scanned-page inspection (`inspectPages`) |
| `fflate` | `^0.8.4` | MIT | Cloudflare Workers & Browser (lazy) | Zero-dependency ZIP decompression for `.pptx` / `.docx` with ZIP-bomb guardrails |
| `fast-xml-parser` | `^5.12.2` | MIT | Cloudflare Workers & Browser (lazy) | XML parsing for PPTX slide text, speaker notes, and DOCX fallback |
| `react-pdf` | `^11.1.0` | MIT | Browser (lazy-loaded) | React 19 compatible paginated PDF reader for BYOD textbooks and handouts |
| `pdfjs-dist` | `^6.5.438` | Apache-2.0 | Browser (lazy-loaded) | PDF canvas rendering, CJK CMap/standard font support, and scanned-page Vision OCR rasterization |
| `mammoth` | `^1.13.1` | BSD-2-Clause | Browser (lazy-loaded) | Client-side `.docx` structured text & outline pre-parsing |
| `mathlive` | `^0.111.4` | MIT | Browser (lazy-loaded) | Interactive `<math-field>` visual formula editor with self-hosted fonts & sounds |
| `katex` (`mhchem`, `copy-tex`) | `^0.16.x` | MIT | Browser | Mathematical typesetting, chemical equations (`\ce{...}`), and LaTeX copy support |
| `mafs` | `^0.21.0` | MIT | Browser (lazy-loaded) | Declarative interactive 2D function & coordinate plotting (` ```mafs `) |
| `jsxgraph` | `^1.14.4` | **MIT** (explicitly selected from dual `LGPL-3.0-or-later OR MIT`) | Browser (lazy-loaded) | Interactive dynamic Euclidean geometry board (` ```jsxgraph `) |
| `matter-js` | `^0.20.0` | MIT | Browser (lazy-loaded) | Interactive 2D rigid-body physics experiments (` ```matter `) |
| `@cortex-js/compute-engine` | `^0.173.0` | MIT | Browser ONLY (lazy-loaded, lightweight `core` + `latex-syntax`, excluding `integration-rules.js`) | Client-side symbolic equivalence grading (`isEqual` & `isSame`) |

## Explicit License Election: JSXGraph (`MIT`)

`jsxgraph` is dual-licensed under `LGPL-3.0-or-later OR MIT` (see `node_modules/jsxgraph/LICENSE.MIT`).
**TriEduOS explicitly elects and uses `jsxgraph` exclusively under the MIT License.**

## Explicitly Excluded Dependencies (Redline Policy)

The following libraries are **forbidden** from this repository due to license incompatibility, non-commercial restrictions, or Workers runtime incompatibility:

- `GeoGebra` (non-commercial license restrictions)
- `tldraw` (commercial watermark / license requirements)
- `PyMuPDF` / `fitz` (AGPL-3.0 / native binary)
- `officeParser` (Node.js runtime dependency, incompatible with Cloudflare Workers)
