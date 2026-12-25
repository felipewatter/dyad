// @vitest-environment node
import { finished } from "node:stream/promises";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";

const require = createRequire(import.meta.url);
const asar = require("@electron/asar");
const { writeInventory, inventory } = require("../../scripts/packaged-sbom.js");
const {
  verifyReleaseAssetProvenance,
} = require("../../scripts/verify-release-assets.js");
it.each(["linux", "macos", "macos-intel", "windows"])(
  "ties the %s inventory to packaged bytes and verified release assets",
  async (platform) => {
    const dir = mkdtempSync(join(tmpdir(), "dyad-sbom-"));
    const source = join(dir, "staging");
    const resources = join(dir, "resources");
    const pkg = join(source, "node_modules", "@scope", "runtime");
    const native = join(resources, "app.asar.unpacked");
    mkdirSync(pkg, { recursive: true });
    mkdirSync(native, { recursive: true });
    try {
      writeFileSync(
        join(source, "package.json"),
        JSON.stringify({
          name: "dyad",
          version: "1.2.3",
          dependencies: { "@scope/runtime": "1.0.0" },
          devDependencies: { absent: "1.0.0" },
        }),
      );
      writeFileSync(
        join(pkg, "package.json"),
        JSON.stringify({
          name: "@scope/runtime",
          version: "1.0.0",
          license: "MIT",
          _resolved: "private-value",
        }),
      );
      writeFileSync(join(native, "sqlite.node"), "runtime bytes");
      writeFileSync(join(native, "private-value.env"), "private-value");
      await finished(
        await asar.createPackage(source, join(resources, "app.asar")),
      );
      const artifact = {
        name: "sample.zip",
        sha256: "a".repeat(64),
        size: 100,
      };
      const provenance = {
        release: { platform, version: "1.2.3" },
        source: { commit: "f".repeat(40) },
        artifacts: [artifact],
      };
      const sbom = writeInventory(resources, provenance, dir, "45.3.2");
      expect(writeInventory(resources, provenance, dir, "45.3.2")).toEqual(
        sbom,
      );
      const raw = readFileSync(join(dir, sbom.name), "utf8");
      expect(raw).not.toContain("private-value");
      expect(raw).not.toContain(dir);
      const counts = Object.fromEntries(
        JSON.parse(raw).metadata.properties.map(
          ({ name, value }: { name: string; value: string }) => [name, value],
        ),
      );
      expect(counts).toMatchObject({
        "dyad:inventory:packages": "1",
        "dyad:inventory:nativeFiles": "1",
        "dyad:inventory:unreportedVersion": "0",
        "dyad:inventory:unreportedLicense": "0",
      });
      expect(raw).not.toContain("absent");
      expect(raw).toContain(artifact.sha256);
      expect(raw).toContain(provenance.source.commit);
      const report = JSON.parse(raw);
      expect(report).toMatchObject({
        bomFormat: "CycloneDX",
        specVersion: "1.6",
        components: [
          { name: "electron" },
          { name: "@scope/runtime", purl: "pkg:npm/%40scope/runtime@1.0.0" },
          { name: "sqlite.node" },
        ],
      });
      const name = "release-provenance-" + platform + ".json";
      const publish = () => {
        const body = JSON.stringify(provenance);
        writeFileSync(join(dir, name), body);
        return [
          {
            name,
            size: Buffer.byteLength(body),
            digest: "sha256:" + createHash("sha256").update(body).digest("hex"),
          },
          ...provenance.artifacts.map((a) => ({
            ...a,
            digest: "sha256:" + a.sha256,
          })),
        ];
      };
      expect(() => verifyReleaseAssetProvenance(publish(), dir, true)).toThrow(
        /Missing platform SBOM/,
      );
      provenance.artifacts.push(sbom);
      const assets = publish();
      expect(() =>
        verifyReleaseAssetProvenance(assets, dir, true),
      ).not.toThrow();
      expect(() =>
        verifyReleaseAssetProvenance([...assets, assets[1]], dir, true),
      ).toThrow(/Duplicate/);
      expect(() =>
        verifyReleaseAssetProvenance(assets.slice(0, -1), dir, true),
      ).toThrow(/asset set/);
      const original = { ...sbom };
      for (const changed of [
        {
          ...report,
          metadata: {
            ...report.metadata,
            component: { ...report.metadata.component, version: "9.9.9" },
          },
        },
        { ...report, components: [...report.components, report.components[0]] },
        {
          ...report,
          dependencies: [{ ref: "dyad", dependsOn: ["electron", "unknown"] }],
        },
        {
          ...report,
          metadata: {
            ...report.metadata,
            properties: report.metadata.properties.filter(
              (p: { name: string }) => p.name !== "dyad:platform",
            ),
          },
        },
      ]) {
        const body = JSON.stringify(changed);
        writeFileSync(join(dir, sbom.name), body);
        sbom.size = Buffer.byteLength(body);
        sbom.sha256 = createHash("sha256").update(body).digest("hex");
        expect(() =>
          verifyReleaseAssetProvenance(publish(), dir, true),
        ).toThrow(/Inventory does not match/);
      }
      Object.assign(sbom, original);
      writeFileSync(join(dir, sbom.name), raw);
      publish();
      assets[2].digest = "sha256:" + "b".repeat(64);
      expect(() => verifyReleaseAssetProvenance(assets, dir, true)).toThrow(
        /does not match/,
      );
    } finally {
      asar.uncacheAll();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it("resolves nested and hoisted runtime dependencies without leaking absent or dev-only names", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dyad-graph-"));
  try {
    const source = join(dir, "staging"),
      resources = join(dir, "resources");
    mkdirSync(resources);
    function pkg(
      folder: string,
      name: string,
      version: string,
      extra: Record<string, unknown> = {},
    ) {
      const where = join(source, folder);
      mkdirSync(where, { recursive: true });
      writeFileSync(
        join(where, "package.json"),
        JSON.stringify({ name, version, ...extra }),
      );
    }
    pkg("", "dyad", "1.0.0", {
      dependencies: {
        "@scope/parent": "1",
        child: "1",
        "missing-name": "1",
        "not/valid": "1",
      },
      devDependencies: { "no-dev": "3" },
    });
    pkg("node_modules/@scope/parent", "@scope/parent", "1.0.0", {
      dependencies: { child: "2" },
      optionalDependencies: { absent: "1", shared: "1" },
    });
    pkg("node_modules/@scope/parent/node_modules/child", "child", "2.0.0", {
      dependencies: { shared: "1" },
    });
    pkg("node_modules/child", "child", "1.0.0");
    pkg("node_modules/extra", "extra", "private-version", {
      license: "SEE LICENSE IN private-path",
    });
    pkg("node_modules/empty", "empty", "", {});
    pkg("node_modules/shared", "shared", "1.1.0");
    await finished(
      await asar.createPackage(source, join(resources, "app.asar")),
    );
    const result = inventory(
      resources,
      {
        release: { version: "1.0.0", platform: "linux" },
        source: { commit: "e".repeat(40) },
        artifacts: [],
      },
      "45.3.2",
    );
    const ref = (name: string, version: string) =>
      result.components.find(
        (c: { name: string; version: string }) =>
          c.name === name && c.version === version,
      )["bom-ref"];
    const graph = new Map(
      result.dependencies.map((edge: { ref: string; dependsOn: string[] }) => [
        edge.ref,
        edge.dependsOn,
      ]),
    );
    const parent = ref("@scope/parent", "1.0.0"),
      nested = ref("child", "2.0.0"),
      shared = ref("shared", "1.1.0");
    expect(graph.get("dyad")).toEqual(
      ["electron", parent, ref("child", "1.0.0")].sort(),
    );
    expect(graph.get(parent)).toEqual([nested, shared].sort());
    expect(graph.get(nested)).toEqual([shared]);
    expect(JSON.stringify(result)).not.toMatch(
      /no-dev|absent|missing-name|not\/valid|private-version|private-path/,
    );
    const properties = Object.fromEntries(
      result.metadata.properties.map((p: { name: string; value: string }) => [
        p.name,
        p.value,
      ]),
    );
    expect(properties).toMatchObject({
      "dyad:inventory:packages": "6",
      "dyad:inventory:nativeFiles": "0",
      "dyad:inventory:unreportedVersion": "2",
      "dyad:inventory:unreportedLicense": "6",
      "dyad:manifest-edges:declared": "8",
      "dyad:manifest-edges:resolved": "5",
      "dyad:manifest-edges:missingRuntime": "1",
      "dyad:manifest-edges:missingOptional": "1",
      "dyad:manifest-edges:unsupported": "1",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
