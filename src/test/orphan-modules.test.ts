// No orphans. Every module under src/ must be reachable from
// something that runs: a route, the router, a script or an edge function. A
// module only its own tests import is dead code that still costs every reader,
// and every agent, the time to learn it is not the real path. The same holds
// for an image no module names, a dependency nothing imports, and
// an export no other file imports: a dead export in a live file.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import ts from "typescript";

const REPO = path.resolve(__dirname, "../..");
const EXTS = [".ts", ".tsx", ".mjs", ".js"];

/** Imported only by tests on purpose: in-memory adapters and harnesses. */
const TEST_SUPPORT = new Set([
  "src/lib/tracking/api/memory-source.ts",
  "src/test/fake-supabase.ts",
  "src/test/route-harness.ts",
  "src/test/setup.ts",
  "src/test/sql-bodies.ts",
]);

/** Build tooling the bundler loads without an import a scan would see. */
const TOOLING_DEPS = new Set(["@tanstack/router-plugin"]);

const posix = (root: string, p: string) => path.relative(root, p).split(path.sep).join("/");

const isTest = (rel: string) =>
  /\.test\.(ts|tsx|mjs|js)$/.test(rel) ||
  rel.includes("/__fixtures__/") ||
  rel.includes("/__tests__/") ||
  rel.includes("/_tests/");

function walk(dir: string, keep: (p: string) => boolean, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, keep, out);
    else if (keep(p)) out.push(p);
  }
  return out;
}

const isCode = (p: string) => EXTS.some((e) => p.endsWith(e)) && !p.endsWith(".d.ts");

/** Non-test code under src/, scripts/ and supabase/functions/. */
function codeFiles(root: string): string[] {
  return ["src", "scripts", path.join("supabase", "functions")]
    .flatMap((d) => walk(path.join(root, d), isCode))
    .filter((f) => !isTest(posix(root, f)));
}

const SPEC =
  /(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+|\bexport\s+\*\s+from\s*)["']([^"']+)["']/gm;

function resolveSpec(src: string, from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(src, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
  else return null;
  const candidates = [
    base,
    ...EXTS.map((e) => base + e),
    ...EXTS.map((e) => path.join(base, "index" + e)),
  ];
  // "./x.js" written for a .ts file
  if (/\.m?js$/.test(base)) candidates.push(base.replace(/\.m?js$/, ".ts"));
  return candidates.find((c) => existsSync(c) && statSync(c).isFile()) ?? null;
}

/** src/ modules that no running entry point reaches. */
export function orphanModules(root = REPO): string[] {
  const src = path.join(root, "src");
  const files = codeFiles(root);
  const isRoot = (r: string) =>
    r.startsWith("src/routes/") ||
    r === "src/router.tsx" ||
    r === "src/routeTree.gen.ts" ||
    r.startsWith("scripts/") ||
    r.startsWith("supabase/functions/");
  const seen = new Set<string>();
  const stack = files.filter((f) => isRoot(posix(root, f)));
  while (stack.length) {
    const f = stack.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    for (const m of readFileSync(f, "utf8").matchAll(SPEC)) {
      const dep = resolveSpec(src, f, m[1]);
      if (dep && !seen.has(dep)) stack.push(dep);
    }
  }
  return files
    .filter((f) => !seen.has(f))
    .map((f) => posix(root, f))
    .filter((r) => r.startsWith("src/") && !TEST_SUPPORT.has(r))
    .sort();
}

/**
 * Files whose exports are read by a framework or a caller outside the import
 * graph, not by an import: route files (TanStack reads `Route`), the router,
 * the generated tree, the reads API and the test support above. Also the
 * generated Supabase types and the vendored shadcn kit (src/components/ui),
 * whose unused parts are its surface, regenerated or re-added by their tools.
 */
const isExportEntry = (rel: string) =>
  rel.startsWith("src/routes/") ||
  rel.startsWith("src/components/ui/") ||
  rel === "src/integrations/supabase/types.ts" ||
  rel === "src/router.tsx" ||
  rel === "src/routeTree.gen.ts" ||
  rel === "src/lib/tracking/api/reads.ts" ||
  TEST_SUPPORT.has(rel);

/**
 * `file#name` for every export of a non-test src/ module that no other file
 * imports (tests, scripts/ and edge functions count as importers; a test
 * file's own exports are not checked). A
 * namespace import, `export *` or dynamic import of a file counts as using all
 * of it. Used only inside its own file, the symbol lives on; its `export` is dead.
 */
export function orphanExports(root = REPO): string[] {
  const src = path.join(root, "src");
  // Tests import too: a pure helper exported for its unit test is used.
  const files = ["src", "scripts", path.join("supabase", "functions")].flatMap((d) =>
    walk(path.join(root, d), isCode),
  );
  const exported = new Map<string, Set<string>>();
  const used = new Map<string, Set<string>>();
  const all = new Set<string>();
  const markUsed = (file: string, name: string) => {
    if (!used.has(file)) used.set(file, new Set());
    used.get(file)!.add(name);
  };
  const isExported = (n: ts.Node) =>
    ts.canHaveModifiers(n) &&
    (ts.getModifiers(n) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
  const isDefault = (n: ts.Node) =>
    ts.canHaveModifiers(n) &&
    (ts.getModifiers(n) ?? []).some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);

  for (const f of files) {
    const text = readFileSync(f, "utf8");
    const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true);
    const names = new Set<string>();
    const target = (spec: ts.Expression) =>
      ts.isStringLiteral(spec) ? resolveSpec(src, f, spec.text) : null;
    for (const st of sf.statements) {
      if (ts.isImportDeclaration(st)) {
        const dep = target(st.moduleSpecifier);
        const c = st.importClause;
        if (!dep) continue;
        if (!c) continue; // side-effect import
        if (c.name) markUsed(dep, "default");
        const b = c.namedBindings;
        if (b && ts.isNamespaceImport(b)) all.add(dep);
        if (b && ts.isNamedImports(b))
          for (const el of b.elements) markUsed(dep, (el.propertyName ?? el.name).text);
      } else if (ts.isExportDeclaration(st)) {
        const dep = st.moduleSpecifier ? target(st.moduleSpecifier) : null;
        const c = st.exportClause;
        if (!c) {
          if (dep) all.add(dep); // export * from
        } else if (ts.isNamespaceExport(c)) {
          if (dep) all.add(dep);
          names.add(c.name.text);
        } else
          for (const el of c.elements) {
            names.add(el.name.text);
            if (dep) markUsed(dep, (el.propertyName ?? el.name).text);
          }
      } else if (ts.isExportAssignment(st)) names.add("default");
      else if (isExported(st)) {
        if (isDefault(st)) names.add("default");
        else if (ts.isVariableStatement(st))
          for (const d of st.declarationList.declarations) {
            if (ts.isIdentifier(d.name)) names.add(d.name.text);
          }
        else {
          const n = (st as ts.DeclarationStatement).name;
          if (n && ts.isIdentifier(n)) names.add(n.text);
        }
      }
    }
    // Import("./x") and import("./x").Type use the whole module.
    const visit = (n: ts.Node) => {
      if (
        ts.isCallExpression(n) &&
        n.expression.kind === ts.SyntaxKind.ImportKeyword &&
        n.arguments[0]
      ) {
        const dep = target(n.arguments[0]);
        if (dep) all.add(dep);
      }
      if (
        ts.isImportTypeNode(n) &&
        ts.isLiteralTypeNode(n.argument) &&
        ts.isStringLiteral(n.argument.literal)
      ) {
        const dep = resolveSpec(src, f, n.argument.literal.text);
        if (dep) all.add(dep);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    exported.set(f, names);
  }

  const out: string[] = [];
  for (const [f, names] of exported) {
    const rel = posix(root, f);
    if (!rel.startsWith("src/") || isTest(rel) || isExportEntry(rel) || all.has(f)) continue;
    for (const n of names) if (!used.get(f)?.has(n)) out.push(`${rel}#${n}`);
  }
  return out.sort();
}

/**
 * Images under src/assets that no module names. A source image kept beside its
 * live optimized/<name>.webp copy is the original, not an orphan.
 */
export function orphanAssets(root = REPO): string[] {
  const images = walk(path.join(root, "src", "assets"), (p) =>
    /\.(png|jpe?g|webp|gif|svg|avif)$/i.test(p),
  );
  const code = codeFiles(root)
    .map((f) => readFileSync(f, "utf8"))
    .join("\n");
  const named = (f: string) => code.includes(path.basename(f));
  return images
    .filter((f) => !named(f))
    .filter((f) => {
      const stem = path.basename(f).replace(/\.[^.]+$/, "");
      const optimized = path.join(path.dirname(f), "optimized", `${stem}.webp`);
      return !(existsSync(optimized) && named(optimized));
    })
    .map((f) => posix(root, f))
    .sort();
}

/** package.json dependencies that no source, script, config or stylesheet names. */
export function unusedDependencies(root = REPO): string[] {
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
  };
  const code = [
    ...codeFiles(root),
    ...walk(path.join(root, "src"), (p) => p.endsWith(".css")),
    ...["vite.config.ts", "vitest.config.ts", "eslint.config.js", "components.json"]
      .map((f) => path.join(root, f))
      .filter((f) => existsSync(f)),
  ]
    .map((f) => readFileSync(f, "utf8"))
    .join("\n");
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  return Object.keys(pkg.dependencies ?? {})
    .filter((d) => !TOOLING_DEPS.has(d))
    .filter((d) => !new RegExp(`["']${escape(d)}(/[^"']*)?["']`).test(code))
    .sort();
}

describe("orphans", () => {
  it("every src module is reachable from a route, script or edge function", () => {
    expect(orphanModules()).toEqual([]);
  });

  it("every image under src/assets is named by a module", () => {
    expect(orphanAssets()).toEqual([]);
  });

  it("every export of a src module is imported by another file", () => {
    expect(orphanExports()).toEqual([]);
  });

  it("every runtime dependency is imported somewhere", () => {
    expect(unusedDependencies()).toEqual([]);
  });

  it("the payout modules are reached, so the graph follows real imports", () => {
    const orphans = orphanModules();
    for (const live of [
      "src/lib/tracking/payouts/engine.ts",
      "src/lib/tracking/payouts/csv.ts",
      "src/components/ui/button.tsx",
    ])
      expect(orphans).not.toContain(live);
  });

  describe("on a fixture tree", () => {
    let root: string;
    const put = (rel: string, text = "") => {
      const p = path.join(root, rel);
      mkdirSync(path.dirname(p), { recursive: true });
      writeFileSync(p, text);
    };

    beforeAll(() => {
      root = mkdtempSync(path.join(tmpdir(), "orphans-"));
      put("package.json", JSON.stringify({ dependencies: { "used-pkg": "1", "dead-pkg": "1" } }));
      put("src/routes/index.tsx", 'import { b } from "@/lib/b";\nimport x from "used-pkg/sub";');
      put("src/lib/b.ts", 'export { c } from "./c";\nconst img = "/assets/live.png";');
      put("src/lib/c.ts", "export const c = 1;");
      put("src/lib/only-tested.ts", "export const t = 1;");
      put("src/lib/only-tested.test.ts", 'import { t } from "./only-tested";');
      put("src/lib/cycle-a.ts", 'import "./cycle-b";');
      put("src/lib/cycle-b.ts", 'import "./cycle-a";');
      put("scripts/tool.ts", 'import { z } from "../src/lib/script-only";');
      put("src/lib/script-only.ts", "export const z = 1;");
      put("src/assets/live.png");
      put("src/assets/dead.jpg");
      put("src/assets/original.png");
      put("src/assets/optimized/original.webp");
      put("src/lib/uses-webp.ts", 'import o from "../assets/optimized/original.webp";');
      put("src/routes/other.tsx", 'import "@/lib/uses-webp";');
      // Exports: a dead export in a live file, and the ways an export is used.
      put(
        "src/lib/live.ts",
        [
          "export const used = 1;",
          "export function deadFn() {}",
          "export interface DeadType { a: number }",
          "export type UsedType = string;",
          "const internal = 2;",
          "export const onlyInside = internal;",
          "export default onlyInside;",
          "const kept = onlyInside;",
          "export { kept as renamed };",
        ].join("\n"),
      );
      put(
        "src/routes/live-user.tsx",
        [
          'import live, { used, type UsedType } from "@/lib/live";',
          'import { renamed as r } from "@/lib/live";',
          'import * as ns from "@/lib/ns";',
          'export { reexported } from "@/lib/re";',
          'const lazy = () => import("@/lib/lazy");',
          'type T = import("@/lib/typeonly").Anything;',
          "export const Route = 1;",
        ].join("\n"),
      );
      put("src/lib/ns.ts", "export const a = 1;\nexport const b = 2;");
      put("src/lib/re.ts", "export const reexported = 1;\nexport const notReexported = 2;");
      put("src/lib/lazy.ts", "export const anything = 1;");
      put("src/lib/typeonly.ts", "export type Anything = 1;");
      put("src/lib/test-only-use.ts", "export const t2 = 1;");
      put(
        "src/lib/test-only-use.test.ts",
        'import { t2 } from "./test-only-use";\nexport const helper = 1;',
      );
      put("scripts/uses.ts", 'import { s } from "../src/lib/script-used";\nexport const x = 1;');
      put("src/lib/script-used.ts", "export const s = 1;");
    });
    afterAll(() => rmSync(root, { recursive: true, force: true }));

    it("reports a test-only module and a dead import cycle, not live or script-reached ones", () => {
      expect(orphanModules(root)).toEqual([
        "src/lib/cycle-a.ts",
        "src/lib/cycle-b.ts",
        "src/lib/only-tested.ts",
        "src/lib/test-only-use.ts",
      ]);
    });

    it("reports an export no other file imports, in a live file, and only that", () => {
      const dead = orphanExports(root);
      expect(dead.filter((d) => d.startsWith("src/lib/live.ts"))).toEqual([
        "src/lib/live.ts#DeadType",
        "src/lib/live.ts#deadFn",
        "src/lib/live.ts#onlyInside",
      ]);
      expect(dead).toContain("src/lib/re.ts#notReexported");
      // A test's import is a use (a pure helper exported for its unit test);
      // a test file's own exports are never checked.
      expect(dead).not.toContain("src/lib/test-only-use.ts#t2");
      expect(dead.some((d) => d.includes(".test."))).toBe(false);
      for (const live of [
        "src/lib/ns.ts#a",
        "src/lib/lazy.ts#anything",
        "src/lib/typeonly.ts#Anything",
        "src/lib/re.ts#reexported",
        "src/lib/script-used.ts#s",
        "src/routes/live-user.tsx#Route",
        "src/routes/live-user.tsx#reexported",
      ])
        expect(dead).not.toContain(live);
      // Scripts/ are entry points: their exports are not checked.
      expect(dead.some((d) => d.startsWith("scripts/"))).toBe(false);
    });

    it("reports an unnamed image but keeps the original of a live optimized copy", () => {
      expect(orphanAssets(root)).toEqual(["src/assets/dead.jpg"]);
    });

    it("reports a dependency nothing imports, and counts a subpath import as use", () => {
      expect(unusedDependencies(root)).toEqual(["dead-pkg"]);
    });
  });
});
