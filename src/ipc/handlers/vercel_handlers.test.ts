import { beforeEach, afterEach, describe, it, vi, expect } from "vitest";
import { setDatabaseForTesting } from "@/db";
import { apps } from "@/db/schema";
import { createInMemoryTestDb, type TestDb } from "@/testing/test_db";
import { registerVercelHandlers } from "./vercel_handlers";
import { getRegisteredHandlerForTesting } from "./base";

const sdk = vi.hoisted(() => ({
  projects: { createProject: vi.fn(), getProjectDomains: vi.fn() },
  deployments: { getDeployments: vi.fn(), createDeployment: vi.fn() },
}));
vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  app: { getPath: () => "/tmp" },
}));
vi.mock("@/main/settings", () => ({
  readSettings: () => ({ vercelAccessToken: { value: "test" } }),
}));
vi.mock("@/paths/paths", () => ({ getDyadAppPath: () => "/fixture/app" }));
vi.mock("../utils/vercel_utils", () => ({ createVercelClient: () => sdk }));
vi.mock("../utils/vercel_neon_sync", () => ({}));

describe("creating and refreshing Vercel project links", () => {
  let db: TestDb;
  const create = () =>
    getRegisteredHandlerForTesting("vercel:create-project")({} as never, {
      appId: 1,
      name: "demo",
      deferDeployment: true,
    });
  const refresh = () =>
    getRegisteredHandlerForTesting("vercel:get-deployments")({} as never, {
      appId: 1,
    });
  const row = () => db.select().from(apps).get();
  beforeEach(() => {
    vi.resetAllMocks();
    db = createInMemoryTestDb();
    setDatabaseForTesting(db);
    db.insert(apps)
      .values({
        id: 1,
        name: "Demo",
        path: "demo",
        githubOrg: "fixture",
        githubRepo: "demo",
      })
      .run();
    sdk.projects.createProject.mockResolvedValue({
      id: "prj_1",
      name: "demo",
      accountId: "team_fixture",
    });
    sdk.projects.getProjectDomains.mockResolvedValue({
      domains: [{ name: "demo.example" }],
    });
    sdk.deployments.getDeployments.mockResolvedValue({ deployments: [] });
    registerVercelHandlers();
  });
  afterEach(() => {
    setDatabaseForTesting(null);
    db.$client.close();
  });
  it.each(["empty", "failed"])(
    "keeps the link on a %s lookup and retries without another creation",
    async (kind) => {
      if (kind === "failed")
        sdk.projects.getProjectDomains.mockRejectedValueOnce(
          new Error("offline"),
        );
      else
        sdk.projects.getProjectDomains.mockResolvedValueOnce({ domains: [] });
      expect(await create()).toMatchObject({
        syncWarning: expect.stringContaining("Refresh Deployments"),
      });
      expect(row()).toMatchObject({
        vercelProjectId: "prj_1",
        vercelProjectName: "demo",
        vercelTeamId: "team_fixture",
        vercelDeploymentUrl: null,
      });
      await refresh();
      expect(row()?.vercelDeploymentUrl).toBe("https://demo.example");
      expect(sdk.projects.getProjectDomains).toHaveBeenLastCalledWith({
        idOrName: "prj_1",
        teamId: "team_fixture",
      });
      expect(sdk.projects.createProject).toHaveBeenCalledTimes(1);
      expect(sdk.deployments.createDeployment).not.toHaveBeenCalled();
    },
  );
  it("saves the domain on success", async () => {
    await create();
    expect(row()?.vercelDeploymentUrl).toBe("https://demo.example");
  });
  it("does not overwrite a replacement link after a slow lookup", async () => {
    sdk.projects.getProjectDomains.mockImplementationOnce(async () => {
      db.update(apps)
        .set({ vercelProjectId: "prj_other", vercelDeploymentUrl: null })
        .run();
      return { domains: [{ name: "stale.example" }] };
    });
    await create();
    expect(row()).toMatchObject({
      vercelProjectId: "prj_other",
      vercelDeploymentUrl: null,
    });
  });
});
