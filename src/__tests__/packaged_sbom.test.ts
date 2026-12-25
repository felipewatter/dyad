// @vitest-environment node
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
const { writeInventory } = require("../../scripts/packaged-sbom.js");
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
      await asar.createPackage(source, join(resources, "app.asar"));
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
