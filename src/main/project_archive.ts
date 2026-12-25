import { protectSource, unlockSource } from "./archive_protection";
import { constants } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  statfs,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { calculateFileChecksum } from "../utils/file_checksum";

// Data files have numeric names. An archive is never a runnable working tree.
const maxEntries = 100000,
  maxManifest = 32 * 1024 * 1024,
  maxBytes = 50 * 1024 ** 3;
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const entry = z.strictObject({
  path: z.string().min(1).max(2048),
  bytes: z.number().int().min(0).max(maxBytes),
  digest: sha.nullable(),
  executable: z.boolean(),
});
const schema = z.strictObject({
  version: z.literal(1),
  kind: z.enum(["private", "source"]),
  entries: z.array(entry).min(1).max(maxEntries),
  excluded: z.number().int().nonnegative(),
});
type Index = z.infer<typeof schema>;
type Item = z.infer<typeof entry>;
type Kind = Index["kind"];
export type Review = (summary: {
  bytes: number;
  files: number;
  excluded: number;
  paths: string[];
}) => Promise<boolean>;
type Finish = (stage: string, destination: string) => Promise<void>;
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Unsafe, changed or incomplete project archive");
}
function safe(part: string) {
  check(
    part.length &&
      part.length <= 255 &&
      !/[<>:"/\\|?*\x00-\x1f\x7f\u202A-\u202E\u2066-\u2069]/.test(part) &&
      !/[. ]$/.test(part) &&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
  );
}
function omit(name: string, kind: Kind) {
  if (/^node_modules$/i.test(name)) return true;
  return (
    kind === "source" &&
    (/^(\.git|\.hg|\.svn|\.next|\.cache|\.turbo|\.vercel|\.netlify|\.ssh|\.aws|\.gnupg|dist|build|coverage|out|\.npmrc|\.yarnrc.*|\.netrc|\.env.*|\.DS_Store|id_rsa.*|id_ed25519.*|credentials.*|secrets?.*|service[-_]account.*|.*firebase-adminsdk.*|.*\.keystore|\.pypirc|\.docker|\.kube|\.git-credentials|\.npm)$/i.test(
      name,
    ) ||
      /\.(pem|key|p12|pfx|jks|sqlite3?|db|sql|log|bak)(?:[-.].*)?$/i.test(name))
  );
}
async function directory(path: string) {
  check((await lstat(path)).isDirectory());
  return realpath(path);
}
function outside(root: string, path: string) {
  const rel = relative(root, path);
  return rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel);
}
async function sourceFile(root: string, path: string) {
  const file = join(root, path);
  const stat = await lstat(file);
  check(stat.isFile() && stat.nlink === 1 && (await realpath(file)) === file);
  return stat;
}
async function space(folder: string, bytes: number) {
  const stat = await statfs(folder);
  check(stat.bavail * stat.bsize > bytes + 16 * 1024 ** 2);
}
async function staging(parent: string, prefix: string, task: Finish) {
  const container = await mkdtemp(join(parent, "dyad-" + prefix + "-"));
  const stage = join(container, "incomplete"),
    destination = join(container, prefix);
  try {
    await chmod(container, 0o700);
    await mkdir(stage, { mode: 0o700 });
    await task(stage, destination);
    await rename(stage, destination);
    return destination;
  } catch (e) {
    await rm(container, { recursive: true, force: true });
    throw e;
  }
}
function summarize(index: Index) {
  let bytes = 0,
    files = 0;
  const names = new Set<string>(),
    folders = new Set<string>();
  for (const item of index.entries) {
    const parts = item.path.split("/");
    check(parts.length <= 80);
    if (index.kind === "source")
      check(/^project(?:-[1-9]\d*)?$/.test(parts[0]));
    else if (parts[0] === "profile") {
      check(
        parts.length === 1 ||
          (parts.length === 2 &&
            ["sqlite.db", "user-settings.json"].includes(parts[1]) &&
            item.digest !== null),
      );
    } else check(/^app-[1-9]\d*$/.test(parts[0]));
    for (const part of parts) {
      safe(part);
      check(!omit(part, index.kind));
    }
    const key = item.path.normalize("NFC").toLowerCase();
    check(!names.has(key));
    names.add(key);
    check(parts.length === 1 || folders.has(parts.slice(0, -1).join("/")));
    if (item.digest === null) {
      check(!item.bytes && !item.executable);
      folders.add(item.path);
    } else {
      check(parts.length > 1);
      files++;
      bytes += item.bytes;
      check(bytes <= maxBytes);
    }
  }
  check(files > 0);
  return {
    bytes,
    files,
    excluded: index.excluded,
    paths: index.entries.map((e) => e.path),
  };
}
export async function saveSet(
  roots: Map<string, string>,
  parent: string,
  kind: Kind,
  review: Review,
  finish?: Finish,
  password?: string,
) {
  const dest = await directory(parent);
  const sources = new Map<string, string>();
  for (const [name, path] of roots) {
    safe(name);
    const root = await directory(path);
    check(outside(root, dest) && root === resolve(path));
    sources.set(name, root);
  }
  async function scan() {
    const entries: Item[] = [];
    let excluded = 0,
      bytes = 0;
    async function visit(root: string, path: string, name: string) {
      if (omit(name, kind)) {
        excluded++;
        return;
      }
      safe(name);
      check(entries.length < maxEntries && path.split("/").length <= 80);
      const file = join(root, path);
      const stat = await lstat(file);
      if (stat.isDirectory()) {
        check((await realpath(file)) === file);
        if (name === ".git")
          check(
            !(await readdir(file)).some((v) =>
              ["worktrees", "commondir"].includes(v),
            ),
          );
        entries.push({ path, bytes: 0, digest: null, executable: false });
        for (const child of (await readdir(file)).sort())
          await visit(root, path + "/" + child, child);
      } else {
        check(
          name !== ".git" &&
            !path.endsWith("/.git/objects/info/alternates") &&
            !path.endsWith("/.git/index.lock"),
        );
        await sourceFile(root, path);
        bytes += stat.size;
        check(bytes <= maxBytes);
        entries.push({
          path,
          bytes: stat.size,
          digest: await calculateFileChecksum(file),
          executable: !!(stat.mode & 0o100),
        });
      }
    }
    // Map each logical top-level name to its own source, never to a manifest path.
    for (const [name, root] of sources) {
      entries.push({ path: name, bytes: 0, digest: null, executable: false });
      const start = entries.length;
      for (const child of (await readdir(root)).sort())
        await visit(root, child, child);
      for (let i = start; i < entries.length; i++)
        entries[i].path = name + "/" + entries[i].path;
    }
    return schema.parse({ version: 1, kind, entries, excluded });
  }
  const index = await scan(),
    summary = summarize(index);
  const json = JSON.stringify(index);
  check(Buffer.byteLength(json) <= maxManifest);
  if (!(await review(summary))) return null;
  await space(dest, summary.bytes);
  const protection =
    password !== undefined ? await protectSource(password) : undefined;
  return staging(dest, "backup", async (stage, final) => {
    const data = join(stage, "data");
    await mkdir(data, { mode: 0o700 });
    for (const [i, item] of index.entries.entries()) {
      if (item.digest === null) continue;
      const [key, ...rest] = item.path.split("/"),
        root = sources.get(key)!;
      const path = rest.join("/");
      check((await sourceFile(root, path)).size === item.bytes);
      const output = join(data, String(i));
      if (protection) {
        await protection.write(join(root, path), output, String(i));
        check((await protection.read(output, String(i))) === item.digest);
        continue;
      }
      await copyFile(join(root, path), output, constants.COPYFILE_EXCL);
      await chmod(output, 0o600);
      check((await calculateFileChecksum(output)) === item.digest);
    }
    check(JSON.stringify(await scan()) === json);
    const encoded = protection ? protection.encode(index) : json;
    check(Buffer.byteLength(encoded) <= maxManifest);
    await writeFile(join(stage, "projects.json"), encoded, {
      flag: "wx",
      mode: 0o600,
    });
    await writeFile(join(stage, "projects.sha256"), hash(encoded), {
      flag: "wx",
      mode: 0o600,
    });
    await finish?.(stage, final);
  });
}
export async function restoreSet(
  folder: string,
  parent: string,
  kind: Kind,
  review: Review,
  finish?: Finish,
  password?: string,
) {
  const source = await directory(folder),
    dest = await directory(parent);
  check(outside(source, dest));
  const data = join(source, "data");
  check((await directory(data)) === data);
  check(
    (await sourceFile(source, "projects.json")).size <= maxManifest &&
      (await sourceFile(source, "projects.sha256")).size === 64,
  );
  const json = await readFile(join(source, "projects.json"), "utf8");
  check(
    hash(json) === (await readFile(join(source, "projects.sha256"), "utf8")),
  );
  const unlocked =
    password !== undefined ? await unlockSource(json, password) : undefined;
  const index = schema.parse(unlocked ? unlocked.index : JSON.parse(json));
  check(index.kind === kind);
  const summary = summarize(index);
  for (const [i, item] of index.entries.entries()) {
    if (item.digest === null) continue;
    check(
      (await sourceFile(data, String(i))).size === item.bytes &&
        (unlocked
          ? await unlocked.protection.read(join(data, String(i)), String(i))
          : await calculateFileChecksum(join(data, String(i)))) === item.digest,
    );
  }
  if (!(await review(summary))) return null;
  await space(dest, summary.bytes);
  return staging(dest, "restored", async (stage, final) => {
    for (const [i, item] of index.entries.entries()) {
      const output = join(stage, ...item.path.split("/"));
      if (item.digest === null) {
        await mkdir(output, { mode: 0o700 });
        continue;
      }
      check((await sourceFile(data, String(i))).size === item.bytes);
      if (unlocked)
        await unlocked.protection.read(
          join(data, String(i)),
          String(i),
          output,
        );
      else
        await copyFile(join(data, String(i)), output, constants.COPYFILE_EXCL);
      await chmod(output, item.executable ? 0o700 : 0o600);
      check((await calculateFileChecksum(output)) === item.digest);
    }
    await finish?.(stage, final);
  });
}
