import { expect, it, vi } from "vitest";
import { productionSnapshot } from "./vercel_handlers";
const { deployments } = vi.hoisted(() => ({ deployments: vi.fn() }));
vi.mock("@/main/settings", () => ({
  readSettings: () => ({ vercelAccessToken: { value: "fixture" } }),
}));
vi.mock("@/db", () => ({
  db: {
    query: {
      apps: {
        findFirst: async () => ({
          vercelTeamId: "team_1",
          vercelProjectId: "prj_1",
        }),
      },
    },
  },
}));
vi.mock("../utils/vercel_utils", () => ({
  createVercelClient: () => ({ deployments: { getDeployments: deployments } }),
}));
it("reads a scoped production snapshot without persisting deployment metadata", async () => {
  const sha = "a".repeat(40);
  deployments.mockResolvedValueOnce({
    deployments: [
      {
        target: "production",
        readyState: "READY",
        createdAt: 123,
        meta: { githubCommitSha: sha },
      },
    ],
  });
  expect(await productionSnapshot(1)).toEqual({
    teamId: "team_1",
    projectId: "prj_1",
    createdAt: 123,
    sha,
  });
  expect(deployments).toHaveBeenCalledWith(
    {
      target: "production",
      state: "READY",
      teamId: "team_1",
      projectId: "prj_1",
      limit: 1,
    },
    { timeoutMs: 15000 },
  );
});
it("never infers production from a preview", async () => {
  deployments.mockResolvedValueOnce({
    deployments: [{ target: null, readyState: "READY" }],
  });
  expect(await productionSnapshot(1)).toBeNull();
});
