import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function flatten(value: unknown, prefix = ""): Record<string, string> {
  if (typeof value === "string" && prefix) return { [prefix]: value };
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Invalid message at " + prefix);
  const result: Record<string, string> = Object.create(null);
  for (const [key, child] of Object.entries(value)) {
    Object.assign(result, flatten(child, prefix ? prefix + "." + key : key));
  }
  return result;
}

function signature(value: string) {
  const tokens = Array.from(
    value.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g),
    (m) => m[1],
  ).sort();
  const tags: string[] = [];
  const stack: string[] = [];
  for (const match of value.matchAll(/<(\/?)([\w.-]+)\s*(\/?)>/g)) {
    const [, end, name, self] = match;
    if (end && stack.pop() !== name) return null;
    if (!self && !end) stack.push(name);
    tags.push(end + name + self);
  }
  if (stack.length || /\{\{|\}\}/.test(value.replace(/\{\{[^{}]+\}\}/g, "")))
    return null;
  return JSON.stringify([tokens, tags.sort()]);
}

export function compare(
  locale: string,
  source: Record<string, string>,
  target: Record<string, string>,
) {
  const problems: string[] = [];
  const categories = new Set<string>(
    new Intl.PluralRules(locale).resolvedOptions().pluralCategories,
  );
  const expected = new Set(Object.keys(source));
  for (const key of Object.keys(source)) {
    if (
      key.endsWith("_one") &&
      Object.hasOwn(source, key.slice(0, -4) + "_other") &&
      !categories.has("one")
    )
      expected.delete(key);
  }
  let translated = 0;
  for (const key of expected) {
    if (!Object.hasOwn(target, key)) problems.push("missing " + key);
    else translated++;
  }
  for (const [key, value] of Object.entries(target)) {
    const suffix = /_(zero|one|two|few|many|other)$/.exec(key);
    const fallback =
      suffix && (categories.has(suffix[1]) || suffix[1] === "zero")
        ? key.slice(0, suffix.index) + "_other"
        : null;
    const ref = Object.hasOwn(source, key) ? key : fallback;
    if (!ref || !Object.hasOwn(source, ref)) problems.push("obsolete " + key);
    else if (!value.trim() && source[ref].trim()) problems.push("empty " + key);
    else if (
      signature(value) === null ||
      signature(value) !== signature(source[ref])
    )
      problems.push("placeholders " + key);
  }
  return { translated, total: expected.size, problems: problems.sort() };
}

export function audit(root: string) {
  const files = (lang: string) =>
    readdirSync(join(root, lang))
      .filter((f) => f.endsWith(".json"))
      .sort();
  const read = (lang: string, file: string) => {
    try {
      return flatten(JSON.parse(readFileSync(join(root, lang, file), "utf8")));
    } catch (error) {
      throw Error(lang + "/" + file + " " + String(error));
    }
  };
  const report: string[] = [];
  const problems: string[] = [];
  const reference = files("en");
  if (!reference.length) throw Error("No English catalogs");
  for (const locale of readdirSync(root, { withFileTypes: true })
    .filter((f) => f.isDirectory() && f.name !== "en")
    .map((f) => f.name)
    .sort()) {
    const local = files(locale);
    for (const file of Array.from(new Set([...reference, ...local])).sort()) {
      const name = locale + "/" + file;
      if (!local.includes(file) || !reference.includes(file)) {
        problems.push(name + " unmatched namespace");
        continue;
      }
      const result = compare(locale, read("en", file), read(locale, file));
      report.push(name + " " + result.translated + "/" + result.total);
      problems.push(...result.problems.map((p) => name + " " + p));
    }
  }
  return { report, problems };
}
