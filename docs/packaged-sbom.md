# Packaged inventory pilot

For a local qualification build, set `DYAD_SBOM_RESOURCES` to the absolute
directory containing the staged `app.asar` for just one matrix job. Invoke
the existing release provenance command with its usual metadata and maker
output. Use the same build host and lockfile installation that packaged
Electron. The generator writes `dyad-<platform>.cdx.json` beside the
manifest. It includes the source revision and the public names and digests
of the maker artifacts. The manifest covers the inventory digest in turn.

Before enabling distribution, validate the inventory against the CycloneDX
1.6 JSON schema and compare it to the actual installer contents. Enable
generation for all four targets together, upload each inventory beside its
matching manifest and set `DYAD_REQUIRE_SBOM=1` for release verification.
Consumers should verify the manifest attestation, then compare the SHA-256
of both the inventory and the downloaded installer with that manifest.
Default publishing is unchanged. Do not upload extra assets to a release
using the old exact asset list.

The pilot identifies packaged npm manifests, the build dependency version
of Electron, and native binaries under resources. Architecture follows the
current release matrix. It does not resolve bundled JavaScript internals,
full dependency graphs, system libraries or executables outside resources.
Missing fields are unknown. Inspect the original scoped licenses and notices
before redistribution. This inventory makes no advisory or safety assessment.

The dependency list links the app to Electron and maps declared runtime
and optional npm dependencies to manifests found in the packaged archive.
Nested installations take precedence over hoisted copies. A missing link
does not establish that code is absent. Bundled modules, peer resolution,
system libraries and native loader relationships still require review.

The `dyad:manifest-edges:*` metadata properties count unique dependency
names per declaring manifest. Each declaration is counted once as resolved,
missing at runtime, missing optional, or unsupported. Optional declarations
take precedence for a duplicated name. The synthetic Electron edge is excluded.
Resolution means a matching package path was found. It does not verify the
declared version range. An unresolved declaration can refer to bundled code or
a platform-specific package. Only counts are included for unresolved items.

Use the `dyad:inventory:*` properties to review coverage before distribution.
`packages` counts packaged npm manifests, including nested installations.
`unreportedVersion` and `unreportedLicense` each count packages whose field
is absent from the inventory. These groups may overlap. A complex license
expression or a reference to a local file can also leave a field unreported.
Consult the package notices when interpreting these counts. The application
and the separate Electron entry are excluded. `nativeFiles` counts the native
files identified under resources using the extension filter described by the
generator. A zero count does not establish that an installer has no native code.

For opt-in verification, keep the exact local inventory files alongside the
provenance manifests. Verification checks their digests, release version,
platform and architecture, source revision, artifact bindings and dependency
references. This is a release consistency check. Full CycloneDX schema
validation and comparison with the distributed installers are still required.
