/**
 * TypeScript module hooks for `loopzero-sdk dev`, loaded into the child with `node --import`.
 *
 * They replace `tsx`, whose `esbuild` dependency runs a postinstall script: pnpm 11 refuses
 * unapproved build scripts by default, so `pnpm add -D loopzero-cli` exited 1 (#67). The same
 * esbuild transform runs here from `esbuild-wasm`, which has no install script, and the parts of
 * tsx that `dev` relied on are reproduced:
 *
 * - `.ts`, `.tsx`, `.mts`, `.cts` and `.jsx` files are transformed with the project's
 *   `tsconfig.json` compiler options, so `experimentalDecorators`, `jsx` and the JSX factory
 *   settings behave as they did under tsx.
 * - A relative import that ends in `.js` resolves to the `.ts` file next to it, as TypeScript
 *   `NodeNext` projects write it; an extensionless import or a directory import resolves too.
 * - `compilerOptions.paths` aliases resolve for files outside `node_modules`.
 * - A `.ts` file is ESM when the nearest `package.json` says `"type": "module"` and CommonJS
 *   otherwise (`.mts` and `.cts` decide for themselves), the same rule tsx follows.
 * - A JSON file imported from ESM without `with { type: "json" }` still loads.
 *
 * The file uses only erasable TypeScript syntax so the test suite can load it from `src/` with
 * Node's own type stripping. Internal module, not part of the public API.
 */

import { readFileSync } from "node:fs";
import Module, {
  findPackageJSON,
  type LoadFnOutput,
  type LoadHookContext,
  type ResolveFnOutput,
  type ResolveHookContext,
  registerHooks,
} from "node:module";
import { extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { type Loader, transformSync } from "esbuild-wasm";
import { createPathsMatcher, getTsconfig } from "get-tsconfig";

const tsconfig = getTsconfig(process.cwd());
const compilerOptions = tsconfig?.config.compilerOptions ?? {};
const matchPaths = tsconfig === null ? null : createPathsMatcher(tsconfig);

const LOADERS: Readonly<Record<string, Loader>> = {
  ".ts": "ts",
  ".mts": "ts",
  ".cts": "ts",
  ".tsx": "tsx",
  ".jsx": "jsx",
};

/** What a `.js`-style suffix may stand for in TypeScript source. */
const SOURCE_FOR_OUTPUT: Readonly<Record<string, readonly string[]>> = {
  ".js": [".ts", ".tsx"],
  ".jsx": [".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
};

const IMPLICIT_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".jsx", ".json"];

const NODE_MODULES = /[\\/]node_modules[\\/]/;

/** Specifiers to try, in order, when `specifier` itself did not resolve. */
function fallbackSpecifiers(specifier: string): string[] {
  const ext = extname(specifier);
  const sources = SOURCE_FOR_OUTPUT[ext];
  if (sources !== undefined) return sources.map((e) => specifier.slice(0, -ext.length) + e);
  return [
    ...IMPLICIT_EXTENSIONS.map((e) => specifier + e),
    ...IMPLICIT_EXTENSIONS.map((e) => `${specifier}/index${e}`),
  ];
}

function isPathLike(specifier: string): boolean {
  return /^(\.{1,2}\/|\/|file:|[A-Za-z]:[\\/])/.test(specifier);
}

/** `compilerOptions.paths` targets for a bare specifier, or none when it is not aliased. */
function aliasTargets(specifier: string, importer: string | undefined): string[] {
  if (matchPaths === null || isPathLike(specifier) || specifier.startsWith("node:")) return [];
  if (importer !== undefined && NODE_MODULES.test(importer)) return [];
  return matchPaths(specifier);
}

/** First candidate `attempt` accepts, or `undefined` when every one of them throws. */
function firstResolved<T>(candidates: readonly string[], attempt: (c: string) => T): T | undefined {
  for (const candidate of candidates) {
    try {
      return attempt(candidate);
    } catch {
      // Not this candidate. The caller rethrows the original error when none of them resolves.
    }
  }
  return undefined;
}

function resolve(
  specifier: string,
  context: ResolveHookContext,
  nextResolve: (specifier: string, context?: Partial<ResolveHookContext>) => ResolveFnOutput,
): ResolveFnOutput {
  for (const target of aliasTargets(specifier, context.parentURL)) {
    const url = pathToFileURL(target).href;
    const hit = firstResolved([url, ...fallbackSpecifiers(url)], (c) => nextResolve(c, context));
    if (hit !== undefined) return hit;
  }
  try {
    return nextResolve(specifier, context);
  } catch (err) {
    if (!isPathLike(specifier)) throw err;
    const hit = firstResolved(fallbackSpecifiers(specifier), (c) => nextResolve(c, context));
    if (hit === undefined) throw err;
    return hit;
  }
}

function moduleFormat(url: string, ext: string): "module" | "commonjs" {
  if (ext === ".mts") return "module";
  if (ext === ".cts") return "commonjs";
  const packageJson = findPackageJSON(url);
  if (packageJson === undefined) return "commonjs";
  const { type } = JSON.parse(readFileSync(packageJson, "utf8")) as { type?: unknown };
  return type === "module" ? "module" : "commonjs";
}

function load(
  url: string,
  context: LoadHookContext,
  nextLoad: (url: string, context?: Partial<LoadHookContext>) => LoadFnOutput,
): LoadFnOutput {
  if (!url.startsWith("file:")) return nextLoad(url, context);
  const ext = extname(new URL(url).pathname);
  const filename = fileURLToPath(url);

  if (
    ext === ".json" &&
    context.importAttributes.type === undefined &&
    !context.conditions.includes("require")
  ) {
    const json = readFileSync(filename, "utf8");
    JSON.parse(json); // A malformed file fails here, naming the file, instead of as module syntax.
    return { format: "module", source: `export default ${json};`, shortCircuit: true };
  }

  const loader = LOADERS[ext];
  if (loader === undefined) return nextLoad(url, context);
  const format = moduleFormat(url, ext);
  const { code } = transformSync(readFileSync(filename, "utf8"), {
    loader,
    format: format === "module" ? "esm" : "cjs",
    sourcefile: filename,
    sourcemap: "inline",
    target: `node${process.versions.node}`,
    tsconfigRaw: { compilerOptions },
  });
  return { format, source: code, shortCircuit: true };
}

registerHooks({ resolve, load });

/**
 * `require()` inside a CommonJS module that the ESM loader evaluated does not reach the `resolve`
 * hook above on Node 22, so the same fallbacks are applied to the CommonJS resolver. Without this,
 * `import { x } from "./x.js"` in a package without `"type": "module"` (compiled to `require`)
 * cannot find `x.ts`.
 */
type ResolveFilename = (
  request: string,
  parent: { filename?: string | null } | undefined,
  ...rest: unknown[]
) => string;
const cjsLoader = Module as unknown as { _resolveFilename: ResolveFilename };
const resolveFilename = cjsLoader._resolveFilename;
cjsLoader._resolveFilename = function resolveFilenameWithTypeScript(
  this: unknown,
  request,
  parent,
  ...rest
) {
  const attempt = (c: string): string => resolveFilename.call(this, c, parent, ...rest);
  const importer = parent?.filename ?? undefined;
  for (const target of aliasTargets(request, importer)) {
    const hit = firstResolved([target, ...fallbackSpecifiers(target)], attempt);
    if (hit !== undefined) return hit;
  }
  try {
    return attempt(request);
  } catch (err) {
    if ((err as { code?: unknown }).code !== "MODULE_NOT_FOUND" || !isPathLike(request)) throw err;
    const hit = firstResolved(fallbackSpecifiers(request), attempt);
    if (hit === undefined) throw err;
    return hit;
  }
};
