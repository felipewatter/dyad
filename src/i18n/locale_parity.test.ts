import { expect, it } from "vitest";
import { audit, compare, flatten } from "./locale_parity";
import debt from "./locale_debt.json";
import i18n from "./index";

it("reports coverage and rejects new translation regressions", () => {
  const { problems, report } = audit("src/i18n/locales");
  for (const locale of Object.keys(i18n.options.resources ?? {}).filter(
    (s) => s !== "en",
  )) {
    expect(
      report.some((line) => line.startsWith(locale + "/")),
      locale,
    ).toBe(true);
  }
  if (process.env.DYAD_LOCALE_REPORT)
    console.log([...report, ...problems].join("\n"));
  const known = new Set(debt);
  expect(problems.filter((p) => !known.has(p))).toEqual([]);
  const current = new Set(problems);
  if (debt.some((p) => !current.has(p)))
    console.warn(
      "Remove resolved locale exceptions",
      debt.filter((p) => !current.has(p)),
    );
});
it("names messages with missing, extra, broken and unbalanced placeholders", () => {
  const source = flatten({
    nested: {
      a: "{{name}}",
      b: "<0>Click</0>",
      c: "Hi",
      d: "Send",
      e: "<b>Test</b>",
    },
  });
  const target = flatten({
    nested: {
      a: "{{other}}",
      b: "<0>Test</1>",
      extra: "Hi",
      d: " ",
      e: "Test",
    },
  });
  expect(compare("fr", source, target).problems).toEqual([
    "empty nested.d",
    "missing nested.c",
    "obsolete nested.extra",
    "placeholders nested.a",
    "placeholders nested.b",
    "placeholders nested.e",
  ]);
  expect(() => flatten({ bad: 42 })).toThrow("bad");
});
it("allows translated word order, identical brands and locale-specific plurals", () => {
  const source = {
    count_one: "{{count}} item",
    count_other: "{{count}} items",
    label: "{{one}} {{two}}",
    brand: "GitHub",
  };
  const translated = {
    count_other: "{{count}} 项",
    label: "{{ two }} {{one}}",
    brand: "GitHub",
  };
  expect(compare("zh-CN", source, translated).problems).toEqual([]);
  expect(
    compare("ru", source, { ...source, count_few: "{{count}} элемента" })
      .problems,
  ).toEqual([]);
  expect(
    compare("zh-CN", source, { ...translated, count_few: "x" }).problems,
  ).toEqual(["obsolete count_few"]);
});
it("falls back to English when a translation is absent", () => {
  const t = i18n.getFixedT("zz", "chat");
  expect(t("newChat")).toBe(i18n.getFixedT("en", "chat")("newChat"));
  expect(t("newChat")).not.toBe("newChat");
});
