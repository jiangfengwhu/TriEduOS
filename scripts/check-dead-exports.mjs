#!/usr/bin/env node
/**
 * CI & local static dead-export guard for `src/client/` and `src/shared/`.
 *
 * Uses the repository's installed `typescript` compiler API (zero extra deps) to
 * parse `tsconfig.client.json` + `tsconfig.test.json` and flag:
 *   1. Directly declared named exports in `src/client/` or `src/shared/` that have
 *      zero external imports/re-exports AND zero internal references in their own file.
 *   2. Redundant `export default` statements that have zero external default,
 *      namespace, or dynamic imports.
 *
 * Entry points, public barrels, and design-system primitive libraries (`ui/`, `ink/`)
 * are whitelisted to keep false positives at zero.
 */
import path from "node:path";
import ts from "typescript";

const ROOT = process.cwd();
const START_MS = Date.now();

const ENTRY_FILE_WHITELIST = new Set([
  "src/client/main.tsx",
  "vite.config.ts",
  "vitest.config.ts",
  "src/client/core/index.ts",
  "src/client/lib/tts/index.ts",
]);

const WHITELISTED_PREFIXES = [
  "src/client/components/ui/",
  "src/client/lib/ink/",
  "tests/",
];

/**
 * Minimal legacy allowlist for pre-existing unused exports outside the audited
 * 16-file cleanup scope. Do NOT add new entries here—delete unused exports instead.
 */
const LEGACY_ALLOWLIST = new Set([
  "src/client/features/shell/AccountSecurityDialog.tsx::AccountSecurityDialog",
  "src/client/features/shell/NotificationPreferencesDialog.tsx::NotificationPreferencesDialog",
  "src/client/features/shell/PersonalAISettingsDialog.tsx::PersonalAISettingsDialog",
  "src/client/features/shell/WorkspaceRouteContext.tsx::useWorkspaceRoute",
]);

function normalizeRel(filePath) {
  return path.relative(ROOT, filePath).replace(/\\/g, "/");
}

function isWhitelistedFile(relPath) {
  if (ENTRY_FILE_WHITELIST.has(relPath)) return true;
  return WHITELISTED_PREFIXES.some((prefix) => relPath.startsWith(prefix));
}

function isTargetSourceFile(relPath) {
  if (relPath.endsWith(".d.ts")) return false;
  if (!relPath.startsWith("src/client/") && !relPath.startsWith("src/shared/")) return false;
  return !isWhitelistedFile(relPath);
}

function loadTsConfig(configName) {
  const configPath = ts.findConfigFile(ROOT, ts.sys.fileExists, configName);
  if (!configPath) {
    console.error(`[check-dead-exports] ERROR: Unable to locate ${configName} from ${ROOT}.`);
    process.exit(1);
  }
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  if (configFile.error) {
    console.error(
      `[check-dead-exports] ERROR: Failed to read ${configName}: ${ts.flattenDiagnosticMessageText(configFile.error.messageText, "\n")}`,
    );
    process.exit(1);
  }
  return ts.parseJsonConfigFileContent(configFile.config, ts.sys, ROOT);
}

const parsedClient = loadTsConfig("tsconfig.client.json");
const parsedTest = loadTsConfig("tsconfig.test.json");

const allFiles = Array.from(new Set([...parsedClient.fileNames, ...parsedTest.fileNames]));
const compilerOptions = {
  ...parsedClient.options,
  noEmit: true,
};

const program = ts.createProgram(allFiles, compilerOptions);

/** @type {Map<string, Set<string>>} */
const externalRefsByFile = new Map();

function markExternalRef(targetRel, exportName) {
  let set = externalRefsByFile.get(targetRel);
  if (!set) {
    set = new Set();
    externalRefsByFile.set(targetRel, set);
  }
  set.add(exportName);
}

function resolveModuleRel(specifier, containingFile) {
  const resolved =
    ts.resolveModuleName(specifier, containingFile, compilerOptions, ts.sys).resolvedModule ??
    ts.resolveModuleName(specifier, containingFile, parsedTest.options, ts.sys).resolvedModule;
  if (!resolved) return null;
  return normalizeRel(resolved.resolvedFileName);
}

// Pass 1: Collect all external import / re-export / dynamic-import references across the program
for (const sf of program.getSourceFiles()) {
  if (sf.isDeclarationFile) continue;
  const sfRel = normalizeRel(sf.fileName);

  function visit(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const targetRel = resolveModuleRel(node.moduleSpecifier.text, sf.fileName);
      if (targetRel && targetRel !== sfRel && node.importClause) {
        if (node.importClause.name) {
          markExternalRef(targetRel, "default");
        }
        const bindings = node.importClause.namedBindings;
        if (bindings) {
          if (ts.isNamespaceImport(bindings)) {
            markExternalRef(targetRel, "*");
          } else if (ts.isNamedImports(bindings)) {
            for (const element of bindings.elements) {
              const origName = element.propertyName ? element.propertyName.text : element.name.text;
              markExternalRef(targetRel, origName);
            }
          }
        }
      }
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const targetRel = resolveModuleRel(node.moduleSpecifier.text, sf.fileName);
      if (targetRel && targetRel !== sfRel) {
        if (!node.exportClause || ts.isNamespaceExport(node.exportClause)) {
          markExternalRef(targetRel, "*");
        } else if (ts.isNamedExports(node.exportClause)) {
          for (const element of node.exportClause.elements) {
            const origName = element.propertyName ? element.propertyName.text : element.name.text;
            markExternalRef(targetRel, origName);
          }
        }
      }
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      const targetRel = resolveModuleRel(node.arguments[0].text, sf.fileName);
      if (targetRel && targetRel !== sfRel) {
        markExternalRef(targetRel, "*");
      }
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      const targetRel = resolveModuleRel(node.argument.literal.text, sf.fileName);
      if (targetRel && targetRel !== sfRel) {
        markExternalRef(targetRel, "*");
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);
}

function hasModifier(node, kind) {
  return Boolean(node.modifiers?.some((mod) => mod.kind === kind));
}

function getLineNumber(sf, node) {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

/**
 * Collect directly declared exports in a source file (ignoring `export ... from "..."` re-exports).
 * @param {ts.SourceFile} sf
 */
function collectDirectExports(sf) {
  /** @type {Array<{ name: string; localName: string | null; line: number; declNameNode: ts.Node | null; isDefault: boolean }>} */
  const directExports = [];

  for (const stmt of sf.statements) {
    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      directExports.push({
        name: "default",
        localName: ts.isIdentifier(stmt.expression) ? stmt.expression.text : null,
        line: getLineNumber(sf, stmt),
        declNameNode: stmt.expression,
        isDefault: true,
      });
      continue;
    }

    if (ts.isExportDeclaration(stmt)) {
      // Skip `export ... from "..."` re-exports; only inspect local `export { foo }`
      if (stmt.moduleSpecifier) continue;
      if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          const exportedName = el.name.text;
          const localName = el.propertyName ? el.propertyName.text : el.name.text;
          directExports.push({
            name: exportedName,
            localName,
            line: getLineNumber(sf, el),
            declNameNode: el.propertyName ?? el.name,
            isDefault: exportedName === "default",
          });
        }
      }
      continue;
    }

    if (!hasModifier(stmt, ts.SyntaxKind.ExportKeyword)) continue;
    const isDefault = hasModifier(stmt, ts.SyntaxKind.DefaultKeyword);

    if (
      ts.isFunctionDeclaration(stmt) ||
      ts.isClassDeclaration(stmt) ||
      ts.isInterfaceDeclaration(stmt) ||
      ts.isTypeAliasDeclaration(stmt) ||
      ts.isEnumDeclaration(stmt)
    ) {
      const name = isDefault ? "default" : stmt.name?.text;
      if (name) {
        directExports.push({
          name,
          localName: stmt.name?.text ?? null,
          line: getLineNumber(sf, stmt),
          declNameNode: stmt.name ?? null,
          isDefault,
        });
      }
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          directExports.push({
            name: decl.name.text,
            localName: decl.name.text,
            line: getLineNumber(sf, decl),
            declNameNode: decl.name,
            isDefault: false,
          });
        }
      }
    }
  }

  return directExports;
}

/**
 * Count internal identifier references within `sf`, excluding declaration name positions,
 * property access/signature names, and export specifiers.
 * @param {ts.SourceFile} sf
 * @param {Set<ts.Node>} excludedNodes
 */
function countInternalIdentifierUses(sf, excludedNodes) {
  /** @type {Map<string, number>} */
  const counts = new Map();

  function walk(node, parent) {
    if (ts.isIdentifier(node) && !excludedNodes.has(node)) {
      const isNonRefName =
        parent !== undefined &&
        ((ts.isPropertyAccessExpression(parent) && parent.name === node) ||
          (ts.isPropertyAssignment(parent) && parent.name === node) ||
          (ts.isPropertySignature(parent) && parent.name === node) ||
          (ts.isMethodSignature(parent) && parent.name === node) ||
          (ts.isMethodDeclaration(parent) && parent.name === node) ||
          ts.isExportSpecifier(parent));
      if (!isNonRefName) {
        counts.set(node.text, (counts.get(node.text) ?? 0) + 1);
      }
    }
    ts.forEachChild(node, (child) => walk(child, node));
  }

  walk(sf, undefined);
  return counts;
}

// Pass 2: Inspect target files in `src/client/` and `src/shared/`
const violations = [];
let scannedFiles = 0;
let checkedExports = 0;

for (const filePath of allFiles) {
  const rel = normalizeRel(filePath);
  if (!isTargetSourceFile(rel)) continue;

  const sf = program.getSourceFile(filePath);
  if (!sf) continue;
  scannedFiles += 1;

  const extRefs = externalRefsByFile.get(rel);
  if (extRefs?.has("*")) continue;

  const directExports = collectDirectExports(sf);
  if (directExports.length === 0) continue;

  const excludedNodes = new Set();
  for (const exp of directExports) {
    if (exp.declNameNode) excludedNodes.add(exp.declNameNode);
  }
  const internalUses = countInternalIdentifierUses(sf, excludedNodes);

  for (const exp of directExports) {
    checkedExports += 1;
    if (extRefs?.has(exp.name)) continue;

    const allowKey = `${rel}::${exp.name}`;
    if (LEGACY_ALLOWLIST.has(allowKey)) continue;

    if (exp.isDefault) {
      violations.push({
        file: rel,
        line: exp.line,
        name: "default",
        reason: "redundant default export (zero external default/namespace/dynamic imports)",
      });
      continue;
    }

    const internalCount = exp.localName ? (internalUses.get(exp.localName) ?? 0) : 0;
    if (internalCount === 0) {
      violations.push({
        file: rel,
        line: exp.line,
        name: exp.name,
        reason: "zero external imports and zero internal references",
      });
    }
  }
}

const elapsedMs = Date.now() - START_MS;

if (violations.length > 0) {
  violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  console.error(
    `[check-dead-exports] FAIL: Detected ${violations.length} dead export(s) across ${scannedFiles} scanned files (${elapsedMs}ms):`,
  );
  for (const item of violations) {
    console.error(`  - ${item.file}:${item.line} \`${item.name}\` (${item.reason})`);
  }
  console.error(
    `Remove unused exports or inline single-consumer helpers before merging.`,
  );
  process.exit(1);
}

console.log(
  `[check-dead-exports] PASS: ${scannedFiles} files (${checkedExports} direct exports) verified clean in ${elapsedMs}ms.`,
);
