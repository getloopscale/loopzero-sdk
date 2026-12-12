#!/usr/bin/env node
// The exported type surface of every published entry, independent of how the declarations are
// laid out on disk, and a diff between two such snapshots.
//
// WHY A SECOND SURFACE TOOL. `check-api-surface.mjs` keeps a committed baseline for `loopzero-sdk`
// and compares printed declaration TEXT. That is the right oracle for "did a stable name change
// between releases", and the wrong one for "did a change to the declaration generator change
// anything a consumer sees": a bundler renames `Options` to `Options$1`, inlines a chunk, or splits
// one file into twenty, and the text moves while the types do not. This tool asks the checker
// instead, for both conditions of every typed entry of every package (`published-entries.mjs`),
// under `NodeNext` so a `.d.cts` entry is read as CommonJS the way a `node16` consumer reads it.
//
// For each exported name it records what the name means (value, type, namespace), its JSDoc tag
// names and whether it is documented at all, the type of the value, and the expansion of the
// declared type: every property with its optionality, readonly flag and type, every call and
// construct signature, and every index signature. Named types that an export reaches are expanded
// the same way, transitively, as long as they are declared inside this workspace's
// `packages/*/dist`: a type from `zod` or `@types/node` is the dependency's surface, not ours. Nested names are keyed by name alone, because the declaring FILE is exactly
// what a generator change moves.
//
// Usage:
//   node tools/dts-surface.mjs snapshot <out.json>     # over the current packages/*/dist
//   node tools/dts-surface.mjs diff <before.json> <after.json>
//
// `diff` exits 1 and names every entry, export and reachable type that differs.

import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { declaredEntries, PACKAGES, ROOT } from "./lib/published-entries.mjs";

const require = createRequire(import.meta.url);
const ts = require(join(ROOT, "node_modules/typescript"));

const FORMAT =
  ts.TypeFormatFlags.NoTruncation |
  ts.TypeFormatFlags.WriteArrayAsGenericType |
  ts.TypeFormatFlags.UseStructuralFallback |
  ts.TypeFormatFlags.WriteTypeArgumentsOfSignature;

/**
 * The printed type in a form that does not depend on the order the checker met the types in.
 *
 * Two things in a printed type are artifacts of the program rather than of the type. A bundler
 * renames a clashing local `Foo` to `Foo$1`, while the name a consumer sees is `Foo`. And the checker
 * orders a union by the internal id of each member, so `"local" | "cloud"` prints either way round
 * depending on which file loaded first; the properties of an object literal type move the same
 * way. The text is parsed back, the members of every union and of every object literal type made
 * only of properties are sorted, and the result is printed again. Overloads keep their order,
 * because it is part of the type.
 */
const canonicalPrinter = ts.createPrinter({ removeComments: true, omitTrailingSemicolon: true });
function unrename(text) {
  const plain = text.replace(/\$\d+\b/g, "").replace(/__@(\w+)@\d+/g, "__@$1");
  const file = ts.createSourceFile("t.ts", `type T = ${plain};`, ts.ScriptTarget.Latest, false);
  const statement = file.statements[0];
  if (file.parseDiagnostics?.length || !statement || !ts.isTypeAliasDeclaration(statement)) {
    return plain;
  }
  const sortUnions = (context) => {
    const visit = (node) => {
      const visited = ts.visitEachChild(node, visit, context);
      const byText = (x, y) =>
        canonicalPrinter
          .printNode(ts.EmitHint.Unspecified, x, file)
          .localeCompare(canonicalPrinter.printNode(ts.EmitHint.Unspecified, y, file));
      if (ts.isUnionTypeNode(visited)) {
        const members = [...visited.types].sort(byText);
        return ts.factory.updateUnionTypeNode(visited, ts.factory.createNodeArray(members));
      }
      if (ts.isTypeLiteralNode(visited) && visited.members.every(ts.isPropertySignature)) {
        const members = [...visited.members].sort(byText);
        return ts.factory.updateTypeLiteralNode(visited, ts.factory.createNodeArray(members));
      }
      return visited;
    };
    return visit;
  };
  const [sorted] = ts.transform(statement.type, [sortUnions]).transformed;
  return canonicalPrinter.printNode(ts.EmitHint.Unspecified, sorted, file).replace(/\s+/g, " ");
}

/** True when a declaration lives in this workspace's build output rather than in a dependency. */
function isOwnDeclaration(decl) {
  const file = decl.getSourceFile().fileName.split("/").join(sep);
  return file.startsWith(PACKAGES + sep) && file.includes(`${sep}dist${sep}`);
}

function accessOf(modifiers) {
  if (modifiers & ts.ModifierFlags.Private) return "private ";
  if (modifiers & ts.ModifierFlags.Protected) return "protected ";
  return "";
}

function meaningOf(symbol) {
  const f = symbol.flags;
  const out = [];
  if (f & ts.SymbolFlags.Class) out.push("class");
  if (f & ts.SymbolFlags.Interface) out.push("interface");
  if (f & ts.SymbolFlags.TypeAlias) out.push("type");
  if (f & ts.SymbolFlags.Enum) out.push("enum");
  if (f & ts.SymbolFlags.Function) out.push("function");
  if (f & ts.SymbolFlags.Variable) out.push("variable");
  if (f & (ts.SymbolFlags.ValueModule | ts.SymbolFlags.NamespaceModule)) out.push("namespace");
  return out.join("+");
}

function createSurfaceReader(checker) {
  const print = (type, node) => unrename(checker.typeToString(type, node, FORMAT));
  // Arrow style, so the canonical form can parse the signature back as a function type.
  const printSignature = (sig, kind) =>
    unrename(
      checker.signatureToString(
        sig,
        undefined,
        FORMAT | ts.TypeFormatFlags.WriteArrowStyleSignature,
        kind,
      ),
    );

  /**
   * Expands an object-like type: properties, signatures, index signatures. A primitive, a literal or
   * a union is not expanded: its printed text already says everything, and the apparent members of
   * `string` are the standard library's surface, not this package's.
   */
  function expand(type, reach) {
    if (type.isUnion()) {
      for (const member of type.types) reach(member);
      return [];
    }
    if (!(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) return [];
    return [
      ...checker.getPropertiesOfType(type).map((prop) => propertyLine(prop, reach)),
      ...signatureLines(type, reach),
      ...checker.getIndexInfosOfType(type).map((info) => {
        reach(info.type);
        return `[${print(info.keyType)}]: ${print(info.type)}`;
      }),
    ].sort();
  }

  function signatureLines(type, reach) {
    const call = type.getCallSignatures().map((sig) => {
      reachSignature(sig, reach);
      return `call ${printSignature(sig)}`;
    });
    const construct = type.getConstructSignatures().map((sig) => {
      reachSignature(sig, reach);
      return `new ${printSignature(sig, ts.SignatureKind.Construct)}`;
    });
    return [...call, ...construct];
  }

  function propertyLine(prop, reach) {
    const decl = prop.valueDeclaration ?? prop.declarations?.[0];
    const propType = checker.getTypeOfSymbol(prop);
    reach(propType);
    const optional = prop.flags & ts.SymbolFlags.Optional ? "?" : "";
    const modifiers = decl ? ts.getCombinedModifierFlags(decl) : 0;
    const readonly = modifiers & ts.ModifierFlags.Readonly ? "readonly " : "";
    return `${accessOf(modifiers)}${readonly}${unrename(prop.getName())}${optional}: ${print(propType)}`;
  }

  function reachSignature(sig, reach) {
    for (const p of sig.getParameters()) reach(checker.getTypeOfSymbol(p));
    reach(sig.getReturnType());
  }

  /** The record of one exported symbol, plus every own named type it reaches into `named`. */
  function describe(exported, named) {
    const symbol =
      exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    const queue = [];
    const reach = (type) => queue.push(type);
    // The JSDoc a consumer's editor shows: which tags (`@deprecated`, `@experimental`) and whether
    // there is any documentation at all. A bundler can move a file header onto the first declaration
    // of the file, so the layout of the declarations can change both.
    const record = {
      meaning: meaningOf(symbol),
      tags: [...new Set(symbol.getJsDocTags(checker).map((t) => t.name))].sort(),
      documented: symbol.getDocumentationComment(checker).length > 0,
    };
    Object.assign(record, valueRecord(symbol, reach), typeRecord(symbol, reach));
    if (symbol.flags & ts.SymbolFlags.Module) {
      record.moduleExports = checker
        .getExportsOfModule(symbol)
        .map((s) => unrename(s.getName()))
        .sort();
    }
    drain(queue, named);
    return record;
  }

  function valueRecord(symbol, reach) {
    const decl = symbol.valueDeclaration ?? symbol.declarations?.[0];
    if (!(symbol.flags & ts.SymbolFlags.Value) || !decl) return {};
    const valueType = checker.getTypeOfSymbolAtLocation(symbol, decl);
    return { value: print(valueType), valueMembers: expand(valueType, reach) };
  }

  function typeRecord(symbol, reach) {
    if (!(symbol.flags & ts.SymbolFlags.Type)) return {};
    const declared = checker.getDeclaredTypeOfSymbol(symbol);
    const parameters = declared.typeParameters ?? declared.aliasTypeArguments ?? [];
    return {
      typeParameters: parameters.map((t) => print(t)),
      type: unrename(
        checker.typeToString(declared, undefined, FORMAT | ts.TypeFormatFlags.InTypeAlias),
      ),
      typeMembers: expand(declared, reach),
    };
  }

  /**
   * Walks the reached types, expanding every own named type once. Two different types can share a
   * name (a class `Skill` and an interface `Skill`), so each name keeps the set of its expansions,
   * and a type is skipped only when that same type object was already expanded.
   */
  const expanded = new Set();
  function drain(queue, named) {
    const reach = (t) => queue.push(t);
    while (queue.length > 0) {
      const type = queue.pop();
      if (type.isUnionOrIntersection()) {
        queue.push(...type.types);
        continue;
      }
      queue.push(...(checker.getTypeArguments?.(type) ?? []), ...(type.aliasTypeArguments ?? []));
      record(type, named, reach);
    }
  }

  /** Adds the expansion of `type` under its name, once per type object, if it is an own type. */
  function record(type, named, reach) {
    const name = ownNamedType(type);
    const target = type.target ?? type;
    if (!name || expanded.has(target)) return;
    expanded.add(target);
    const variants = named.get(name) ?? new Set();
    variants.add(namedTypeLines(target, reach).join("\n"));
    named.set(name, variants);
  }

  /** The name of a type declared in this workspace, or undefined (a dependency's, or anonymous). */
  function ownNamedType(type) {
    const symbol = type.aliasSymbol ?? type.getSymbol();
    if (!symbol?.declarations?.some(isOwnDeclaration)) return undefined;
    const name = unrename(symbol.getName());
    // An anonymous object literal: its members are reached through the parent's printed type.
    return name.startsWith("__") ? undefined : name;
  }

  function namedTypeLines(target, reach) {
    const lines = expand(target, reach);
    const bases = target.isClassOrInterface?.() ? checker.getBaseTypes(target) : [];
    for (const base of bases) {
      lines.push(`extends ${print(base)}`);
      reach(base);
    }
    return lines;
  }

  return { describe };
}

export function snapshot() {
  const out = {};
  const named = {};
  for (const entry of declaredEntries()) {
    const program = ts.createProgram([entry.typesAbs], {
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      types: ["node"],
      typeRoots: [join(ROOT, "node_modules/@types")],
    });
    const checker = program.getTypeChecker();
    const source = program.getSourceFile(entry.typesAbs);
    const moduleSymbol = source && checker.getSymbolAtLocation(source);
    const key = `${entry.specifier}#${entry.condition}`;
    if (!moduleSymbol) {
      out[key] = { error: "entry did not load" };
      continue;
    }
    const reader = createSurfaceReader(checker);
    const namedHere = new Map();
    const exportsOf = {};
    for (const exported of checker.getExportsOfModule(moduleSymbol)) {
      exportsOf[exported.getName()] = reader.describe(exported, namedHere);
    }
    out[key] = Object.fromEntries(Object.entries(exportsOf).sort(([a], [b]) => a.localeCompare(b)));
    const reached = {};
    for (const [name, variants] of [...namedHere].sort(([a], [b]) => a.localeCompare(b))) {
      reached[name] = [...variants].sort();
    }
    named[key] = reached;
  }
  return { entries: out, reached: named };
}

/** The lines that describe how `key` differs between two maps; none when it does not. */
function keyDifference(label, a, b, key) {
  if (!(key in b)) return [`${label}: removed`];
  if (!(key in a)) return [`${label}: added`];
  const before = JSON.stringify(a[key]);
  const after = JSON.stringify(b[key]);
  if (before === after) return [];
  return [`${label}: changed`, `    before: ${before}`, `    after:  ${after}`];
}

/** Every difference between two snapshots, as one line each. */
export function diffSnapshots(before, after) {
  const lines = [];
  const compareMaps = (label, a = {}, b = {}) => {
    for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      lines.push(...keyDifference(`${label} ${key}`, a, b, key));
    }
  };
  for (const entry of [
    ...new Set([...Object.keys(before.entries), ...Object.keys(after.entries)]),
  ].sort()) {
    if (!(entry in after.entries)) {
      lines.push(`entry ${entry}: removed`);
      continue;
    }
    if (!(entry in before.entries)) {
      lines.push(`entry ${entry}: added`);
      continue;
    }
    compareMaps(`export ${entry}`, before.entries[entry], after.entries[entry]);
    compareMaps(`reached ${entry}`, before.reached[entry], after.reached[entry]);
  }
  return lines;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [command, a, b] = process.argv.slice(2);
  if (command === "snapshot" && a) {
    const snap = snapshot();
    writeFileSync(a, `${JSON.stringify(snap, null, 1)}\n`);
    const entries = Object.keys(snap.entries).length;
    const names = Object.values(snap.entries).reduce((n, e) => n + Object.keys(e).length, 0);
    console.log(`[dts-surface] ${entries} entries, ${names} exports -> ${a}`);
  } else if (command === "diff" && a && b) {
    const lines = diffSnapshots(
      JSON.parse(readFileSync(a, "utf8")),
      JSON.parse(readFileSync(b, "utf8")),
    );
    if (lines.length === 0) {
      console.log("[dts-surface] no difference");
    } else {
      console.log(lines.join("\n"));
      console.log(
        `[dts-surface] ${lines.filter((l) => !l.startsWith("    ")).length} difference(s)`,
      );
      process.exit(1);
    }
  } else {
    console.error("usage: dts-surface.mjs snapshot <out.json> | diff <before.json> <after.json>");
    process.exit(2);
  }
}
