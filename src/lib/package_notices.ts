import { copyFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

// The root license references src/pro/LICENSE. Keep that relative path
// without adding the rest of the source tree to Forge's copy filter.
export async function stagePackageNotices(
  buildPath: string,
  source = process.cwd(),
) {
  for (const name of ["LICENSE", "NOTICE", "src/pro/LICENSE"]) {
    const dest = join(buildPath, name);
    await mkdir(dirname(dest), { recursive: true });
    await copyFile(join(source, name), dest);
  }
}
