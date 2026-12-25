// Report-only pilot. Read the staged archive, never execute packaged code or
// import metadata from the user's machine into the report.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const asar = require("@electron/asar");
const { hashFile } = require("./generate-release-provenance.js");

const platforms = new Map([
  ["windows", "x64"],
  ["macos", "arm64"],
  ["macos-intel", "x64"],
  ["linux", "x64"],
]);
const versionPattern = /^\d+\.\d+\.\d+(?:[-+][0-9a-z.-]+)?$/i;
const property = (name, value) => ({ name: "dyad:" + name, value });
const hashes = (content) => [{ alg: "SHA-256", content }];
const digest = (bytes) =>
  crypto.createHash("sha256").update(bytes).digest("hex");

function inventory(resources, provenance, electronVersion) {
  const archive = path.join(resources, "app.asar");
  const { version, platform } = provenance.release;
  const arch = platforms.get(platform);
  const commit = provenance.source.commit;
  if (
    !arch ||
    !versionPattern.test(version) ||
    !versionPattern.test(electronVersion) ||
    !/^[a-f0-9]{40}$/i.test(commit)
  )
    throw Error("Invalid build metadata");
  asar.uncache(archive);
  const read = (name) =>
    JSON.parse(asar.extractFile(archive, name, false).toString("utf8"));
  const root = read("package.json");
  if (root.name !== "dyad" || root.version !== version)
    throw Error("Packaged application version mismatch");
  const components = [
    {
      type: "framework",
      name: "electron",
      version: electronVersion,
      "bom-ref": "electron",
      purl: "pkg:npm/electron@" + electronVersion,
      properties: [property("version-source", "build dependency")],
    },
  ];
  const packages = new Map();
  const metadataCounts = {
    packages: 0,
    unreportedVersion: 0,
    unreportedLicense: 0,
    nativeFiles: 0,
  };
  const files = asar
    .listPackage(archive)
    .map((p) => p.replaceAll("\\", "/").replace(/^\//, ""))
    .sort();
  for (const file of files) {
    if (
      !/^(?:node_modules\/(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+\/)+package\.json$/i.test(
        file,
      ) ||
      file.split("/").some((p) => p === "." || p === "..")
    )
      continue;
    const pkg = read(file);
    const name = file
      .split("node_modules/")
      .at(-1)
      .slice(0, -"/package.json".length);
    if (pkg.name !== name) throw Error("Inconsistent packaged dependency name");
    const component = {
      type: "library",
      name,
      "bom-ref": "npm-" + digest(file),
      properties: [
        property(
          "relationship",
          file === "node_modules/" + name + "/package.json" &&
            Object.hasOwn(root.dependencies ?? {}, name)
            ? "declared runtime dependency"
            : "packaged dependency",
        ),
      ],
    };
    if (typeof pkg.version === "string" && versionPattern.test(pkg.version)) {
      component.version = pkg.version;
      component.purl =
        "pkg:npm/" +
        name.replace("@", "%40") +
        "@" +
        encodeURIComponent(pkg.version);
    }
    if (
      typeof pkg.license === "string" &&
      /^[a-z0-9.-]{1,60}$/i.test(pkg.license)
    )
      component.licenses = [{ license: { name: pkg.license } }];
    metadataCounts.packages++;
    if (!component.version) metadataCounts.unreportedVersion++;
    if (!component.licenses) metadataCounts.unreportedLicense++;
    components.push(component);
    packages.set(file.slice(0, -"/package.json".length), {
      pkg,
      ref: component["bom-ref"],
    });
  }
  // Only include native runtime files, without recursive host paths, symlinks,
  // arbitrary config files, URL metadata or command-line arguments.
  function walk(dir) {
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file);
      if (stat.isDirectory()) walk(file);
      else if (
        stat.isFile() &&
        /\.(node|dll|so(?:\.\d+)*|dylib|exe)$/i.test(name)
      ) {
        metadataCounts.nativeFiles++;
        components.push({
          type: "file",
          name: /^[a-z0-9_.-]+$/i.test(name) ? name : "native-binary",
          "bom-ref":
            "native-" +
            digest(path.relative(resources, file).split(path.sep).join("/")),
          hashes: hashes(hashFile(file)),
        });
      }
    }
  }
  walk(resources);
  // Resolve only dependencies present in the archive. Search from the
  // declaring package outward so a nested copy wins over a hoisted copy.
  const coverage = {
    declared: 0,
    resolved: 0,
    missingRuntime: 0,
    missingOptional: 0,
    unsupported: 0,
  };
  function edges(directory, ref, pkg) {
    const refs = new Set();
    if (ref === "dyad") refs.add("electron");
    const names = new Set([
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.optionalDependencies ?? {}),
    ]);
    for (const name of names) {
      coverage.declared++;
      if (
        !/^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/i.test(name) ||
        name.split("/").some((p) => p === "." || p === "..")
      ) {
        coverage.unsupported++;
        continue;
      }
      let parent = directory;
      while (true) {
        const target = packages.get(
          (parent ? parent + "/" : "") + "node_modules/" + name,
        );
        if (target) {
          if (target.ref !== ref) {
            refs.add(target.ref);
            coverage.resolved++;
          } else coverage.unsupported++;
          break;
        }
        if (!parent) {
          if (Object.hasOwn(pkg.optionalDependencies ?? {}, name))
            coverage.missingOptional++;
          else coverage.missingRuntime++;
          break;
        }
        const separator = parent.lastIndexOf("/node_modules/");
        parent = separator < 0 ? "" : parent.slice(0, separator);
      }
    }
    return { ref, dependsOn: [...refs].sort() };
  }
  const dependencies = [edges("", "dyad", root)];
  for (const [directory, { ref, pkg }] of packages)
    dependencies.push(edges(directory, ref, pkg));
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    version: 1,
    metadata: {
      component: {
        type: "application",
        name: "dyad",
        version,
        "bom-ref": "dyad",
        properties: [
          property("license-scope", "See LICENSE and src/pro/LICENSE"),
        ],
      },
      properties: [
        property("source", commit),
        ...Object.entries(metadataCounts).map(([name, value]) =>
          property("inventory:" + name, String(value)),
        ),
        ...Object.entries(coverage).map(([name, value]) =>
          property("manifest-edges:" + name, String(value)),
        ),
        property("platform", platform),
        property("architecture", arch),
        property("asar-sha256", hashFile(archive)),
        ...provenance.artifacts.map((a) =>
          property("artifact-sha256:" + a.name, a.sha256),
        ),
      ],
    },
    components,
    dependencies,
  };
}

function writeInventory(resources, provenance, directory, electronVersion) {
  const name = "dyad-" + provenance.release.platform + ".cdx.json";
  const bytes = Buffer.from(
    JSON.stringify(inventory(resources, provenance, electronVersion), null, 2) +
      "\n",
  );
  fs.writeFileSync(path.join(directory, name), bytes);
  return { name, size: bytes.length, sha256: digest(bytes) };
}
module.exports = { inventory, writeInventory };
