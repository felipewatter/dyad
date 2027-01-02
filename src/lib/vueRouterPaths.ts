import { parse } from "@babel/parser";
import type { CallExpression, Node } from "@babel/types";

function property(object: Node | undefined, name: string) {
  if (object?.type !== "ObjectExpression") return;
  for (const prop of object.properties) {
    if (prop.type !== "ObjectProperty" || prop.computed) continue;
    if (
      (prop.key.type === "Identifier" && prop.key.name === name) ||
      (prop.key.type === "StringLiteral" && prop.key.value === name)
    )
      return prop.value;
  }
}

// Read only literal route records reachable from a Vue Router factory.
// Never import the app's modules or execute its configuration.
export function vueRouterPaths(content: string): string[] {
  let program;
  try {
    program = parse(content, {
      sourceType: "module",
      plugins: ["typescript", "jsx"],
    }).program;
  } catch {
    // The preview can read a file mid-edit.
    return [];
  }
  const factories = new Set<string>();
  const constants = new Map<string, Node>();
  const calls: CallExpression[] = [];
  for (const statement of program.body) {
    if (
      statement.type === "ImportDeclaration" &&
      statement.source.value === "vue-router"
    ) {
      for (const spec of statement.specifiers) {
        if (
          spec.type === "ImportSpecifier" &&
          spec.imported.type === "Identifier" &&
          spec.imported.name === "createRouter"
        ) {
          factories.add(spec.local.name);
        }
      }
    }
    const node =
      statement.type === "ExportNamedDeclaration" ||
      statement.type === "ExportDefaultDeclaration"
        ? statement.declaration
        : statement;
    if (node?.type === "VariableDeclaration") {
      for (const { id, init } of node.declarations) {
        if (!init) continue;
        if (node.kind === "const" && id.type === "Identifier")
          constants.set(id.name, init);
        if (init.type === "CallExpression") calls.push(init);
      }
    } else if (node?.type === "CallExpression") {
      calls.push(node);
    }
  }

  const paths = new Set<string>();
  const active = new Set<Node>();
  // Reused child arrays can expand exponentially. Bound work per file.
  let remaining = 2000;
  function resolve(node: Node | undefined): Node | undefined {
    if (node?.type === "Identifier") node = constants.get(node.name);
    if (
      node?.type === "TSSatisfiesExpression" ||
      node?.type === "TSAsExpression"
    )
      return node.expression;
    return node;
  }
  function visit(routes: Node | undefined, parent: string) {
    const list = resolve(routes);
    if (list?.type !== "ArrayExpression" || active.has(list)) return;
    active.add(list);
    for (const item of list.elements) {
      if (--remaining < 0) break;
      const record = resolve(item ?? undefined);
      const path = property(record, "path");
      if (path?.type !== "StringLiteral") continue;
      function destination(value: string) {
        if (!parent && !value.startsWith("/")) return;
        if (value.startsWith("//") || /[:*?#\\]/.test(value)) return;
        return value.startsWith("/")
          ? value
          : value
            ? parent.replace(/\/$/, "") + "/" + value
            : parent;
      }
      const canonical = destination(path.value);
      if (!canonical) continue;
      const children = property(record, "children");
      paths.add(canonical);
      visit(children, canonical);
      const aliases = resolve(property(record, "alias"));
      if (!aliases) continue;
      const seen = new Set([canonical]);
      for (const alias of aliases.type === "ArrayExpression"
        ? aliases.elements
        : [aliases]) {
        if (--remaining < 0) break;
        if (alias?.type !== "StringLiteral") continue;
        const alternate = destination(alias.value);
        if (!alternate || seen.has(alternate)) continue;
        seen.add(alternate);
        paths.add(alternate);
        visit(children, alternate);
      }
    }
    active.delete(list);
  }

  for (const call of calls) {
    if (call.callee.type !== "Identifier" || !factories.has(call.callee.name))
      continue;
    visit(property(resolve(call.arguments[0]), "routes"), "");
  }
  return Array.from(paths);
}
