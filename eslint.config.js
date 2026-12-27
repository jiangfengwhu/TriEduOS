import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

const TINY_FONT_SIZE_RE = /\btext-\[(?:[0-9]|10|11)(?:\.\d+)?px\]/;
const UPPERCASE_RE = /\buppercase\b/;
const WIDE_TRACKING_RE = /\btracking-(?:wide|wider|widest)\b/;
const PERSISTENT_PULSE_RE = /\banimate-pulse\b/;

function hasAllowComment(context, node, marker) {
  const line = node.loc?.start?.line;
  if (!line) return false;
  const lines = context.sourceCode.lines;
  const currentLine = lines[line - 1] ?? "";
  const prevLine = line > 1 ? (lines[line - 2] ?? "") : "";
  return currentLine.includes(marker) || prevLine.includes(marker);
}

const triEduCraftPlugin = {
  rules: {
    "no-tiny-font-size": {
      meta: {
        type: "problem",
        docs: {
          description: "Disallow hardcoded <12px arbitrary Tailwind font-size classes in src/client",
        },
        schema: [],
      },
      create(context) {
        function checkText(node, raw) {
          if (typeof raw !== "string") return;
          const match = raw.match(TINY_FONT_SIZE_RE);
          if (!match) return;
          if (hasAllowComment(context, node, "typography-allow:")) return;
          context.report({
            node,
            message: `禁止使用小于 12px 的硬编码字号 "${match[0]}"。请使用标准字阶 text-xs（12px）、text-[13px] 或 text-sm（合法 <kbd> 键帽可通过 /* typography-allow: kbd */ 豁免）。`,
          });
        }
        return {
          Literal(node) {
            if (typeof node.value === "string") checkText(node, node.value);
          },
          TemplateElement(node) {
            checkText(node, node.value?.raw ?? "");
          },
        };
      },
    },
    "no-decorative-uppercase-tracking": {
      meta: {
        type: "problem",
        docs: {
          description: "Disallow decorative uppercase + wide tracking micro-labels in src/client",
        },
        schema: [],
      },
      create(context) {
        function checkText(node, raw) {
          if (typeof raw !== "string") return;
          if (!UPPERCASE_RE.test(raw) || !WIDE_TRACKING_RE.test(raw)) return;
          if (hasAllowComment(context, node, "typography-allow:")) return;
          context.report({
            node,
            message:
              "禁止在非代码场景使用 uppercase 叠加 tracking-wide/wider/widest 宽字距全大写微标签。请使用字重与语义色彩令牌区分层级（合法代码串可通过 /* typography-allow: code */ 豁免）。",
          });
        }
        return {
          Literal(node) {
            if (typeof node.value === "string") checkText(node, node.value);
          },
          TemplateElement(node) {
            checkText(node, node.value?.raw ?? "");
          },
        };
      },
    },
    "no-persistent-pulse": {
      meta: {
        type: "problem",
        docs: {
          description: "Disallow persistent animate-pulse classes in src/client",
        },
        schema: [],
      },
      create(context) {
        function checkText(node, raw) {
          if (typeof raw !== "string") return;
          if (!PERSISTENT_PULSE_RE.test(raw)) return;
          if (hasAllowComment(context, node, "motion-allow:")) return;
          context.report({
            node,
            message:
              "禁止在静态工作台区域使用常驻 animate-pulse 动效。请改用静态状态点或 Loader2 animate-spin（确需豁免可通过 /* motion-allow: pulse */ 标注）。",
          });
        }
        return {
          Literal(node) {
            if (typeof node.value === "string") checkText(node, node.value);
          },
          TemplateElement(node) {
            checkText(node, node.value?.raw ?? "");
          },
        };
      },
    },
  },
};

export default defineConfig([
  globalIgnores(["dist", "node_modules"]),
  {
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs["recommended-latest"],
    ],
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: {
        ...globals.browser,
        ...globals.node,
        ...globals.worker,
      },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  {
    files: ["src/client/**/*.{ts,tsx}"],
    ignores: [
      "src/client/components/ui/**/*.{ts,tsx}",
      "src/client/lib/ink/**/*.{ts,tsx}",
      "src/client/lib/message-scroller-primitive.tsx",
      "src/client/lib/code-highlight.ts",
      "src/client/lib/menu-styles.ts",
      "src/client/lib/field-class.ts",
      "src/client/hooks/use-mark-ink.tsx",
      "src/client/hooks/use-paper-object.ts",
      "src/client/hooks/use-live-motion.ts",
      "src/client/hooks/use-form-reset.ts",
      "src/client/hooks/use-mobile.ts",
    ],
    plugins: {
      trieduos: triEduCraftPlugin,
    },
    rules: {
      "trieduos/no-tiny-font-size": "error",
      "trieduos/no-decorative-uppercase-tracking": "error",
      "trieduos/no-persistent-pulse": "error",
    },
  },
  {
    files: [
      "src/client/components/ui/**/*.{ts,tsx}",
      "src/client/lib/ink/**/*.{ts,tsx}",
      "src/client/lib/message-scroller-primitive.tsx",
      "src/client/lib/code-highlight.ts",
      "src/client/hooks/use-mark-ink.tsx",
      "src/client/hooks/use-paper-object.ts",
      "src/client/hooks/use-live-motion.ts",
      "src/client/hooks/use-form-reset.ts",
      "src/client/hooks/use-mobile.ts",
    ],
    rules: {
      "@typescript-eslint/no-unused-vars": "off",
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-expressions": "off",
      "prefer-const": "off",
      "react-hooks/exhaustive-deps": "off",
      "react-hooks/rules-of-hooks": "off",
      "no-empty": "off",
    },
  },
  {
    files: ["src/client/**/*.{ts,tsx}", "src/shared/**/*.{ts,tsx}"],
    ignores: [
      "src/client/components/ui/**/*.{ts,tsx}",
      "src/client/lib/ink/**/*.{ts,tsx}",
    ],
    languageOptions: {
      parserOptions: {
        project: "./tsconfig.client.json",
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-deprecated": "error",
    },
  },
  {
    files: ["tests/**/*.{ts,tsx}"],
    languageOptions: {
      parserOptions: {
        project: "./tsconfig.test.json",
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-deprecated": "error",
    },
  },
]);
