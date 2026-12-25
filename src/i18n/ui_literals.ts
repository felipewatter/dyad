import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const visible = new Set([
  "alt",
  "title",
  "aria-label",
  "placeholder",
  "aria-description",
]);
export function uiLiteralLocations(file: string, source: string) {
  const ast = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const rows: string[] = [];
  const note = (node: ts.Node, value: string, kind: string) => {
    if (!/\p{L}/u.test(value)) return;
    const { line, character } = ast.getLineAndCharacterOfPosition(
      node.getStart(ast),
    );
    rows.push(file + ":" + (line + 1) + ":" + (character + 1) + " " + kind);
  };
  function visit(node: ts.Node) {
    if (
      ts.isJsxElement(node) &&
      ["Trans", "style", "script"].includes(
        node.openingElement.tagName.getText(ast),
      )
    )
      return;
    if (ts.isJsxText(node)) note(node, node.text, "text");
    if (
      ts.isJsxExpression(node) &&
      node.expression &&
      ts.isStringLiteralLike(node.expression) &&
      !ts.isJsxAttribute(node.parent)
    ) {
      note(node, node.expression.text, "expression");
    }
    if (ts.isJsxAttribute(node) && node.initializer) {
      const name = node.name.getText(ast);
      const value = ts.isJsxExpression(node.initializer)
        ? node.initializer.expression
        : node.initializer;
      if (visible.has(name) && value && ts.isStringLiteralLike(value))
        note(node, value.text, name);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return rows;
}
export function reportUiLiterals(root: string) {
  const rows: string[] = [];
  function visit(dir: string) {
    for (const item of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : 1,
    )) {
      const file = join(dir, item.name);
      if (
        item.isDirectory() &&
        !["__tests__", "__fixtures__", "node_modules"].includes(item.name)
      )
        visit(file);
      if (
        item.isFile() &&
        file.endsWith(".tsx") &&
        !/\.(?:test|spec|stories)\.tsx$/.test(file)
      ) {
        rows.push(
          ...uiLiteralLocations(
            file.replaceAll("\\", "/"),
            readFileSync(file, "utf8"),
          ),
        );
      }
    }
  }
  visit(root);
  return rows;
}
