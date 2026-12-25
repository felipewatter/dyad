// @vitest-environment node
import { expect, it } from "vitest";
import { reportUiLiterals, uiLiteralLocations } from "./ui_literals";
it("finds visible text and labels without printing their contents", () => {
  const result = uiLiteralLocations(
    "demo.tsx",
    '<div title="Private" aria-label={"Open"} placeholder="Nome">你好 {"Print"}<img alt="Sample"/></div>',
  );
  expect(result.map((r) => r.split(" ").at(-1))).toEqual([
    "title",
    "aria-label",
    "placeholder",
    "text",
    "expression",
    "alt",
  ]);
  expect(result.join("")).not.toMatch(/Private|Open|Print|Nome|你好|Sample/);
});
it("skips internal props, translation calls, Trans children and code", () => {
  const input =
    'const v="no"; const panel=<div className="internal" data-testid="panel"><Trans i18nKey="title">Default</Trans><style>body</style><span title={t("help")}>{t("save")}</span> · 50</div>';
  expect(uiLiteralLocations("demo.tsx", input)).toEqual([]);
});
if (process.env.DYAD_UI_LITERAL_REPORT === "1") {
  it("reports potential untranslated JSX literals under src", () => {
    const rows = reportUiLiterals("src");
    console.log(rows.join("\n"));
    console.log("UI literal candidates", rows.length);
    expect(rows.every((r) => r.endsWith("text") || r.includes(".tsx:"))).toBe(
      true,
    );
  }, 60000);
}
