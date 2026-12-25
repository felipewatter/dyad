import { it, expect, vi, afterEach } from "vitest";
import {
  inspectCandidate,
  sendRelease,
  observeRelease,
  locateRelease,
} from "./scheduled_publish";
vi.mock("electron", () => ({}));
vi.mock("../../db", () => ({
  db: {
    query: {
      apps: {
        findFirst: async () => ({
          githubOrg: "org",
          githubRepo: "repo",
          githubBranch: "main",
          vercelProjectId: "proj",
          vercelTeamId: "team",
        }),
      },
    },
  },
}));
vi.mock("../../main/settings", () => ({
  readSettings: () => ({
    githubAccessToken: { value: "mock" },
    vercelAccessToken: { value: "mock" },
  }),
}));
vi.mock("./github_handlers", () => ({
  verifyGithubConnection: async ({
    onVerified,
  }: {
    onVerified: (v: string) => void;
  }) => {
    onVerified("a".repeat(40));
    return { owner: "org", repo: "repo", branch: "main" };
  },
}));
vi.mock("../utils/github_endpoints", () => ({
  getGitHubApiBase: () => "https://git.invalid",
}));
vi.mock("../utils/vercel_utils", () => ({
  VERCEL_API_BASE: "https://host.invalid",
}));
const sha = "a".repeat(40);
function simulate(change: Record<string, unknown> = {}) {
  const replies: Record<string, unknown> = {
    "/v9/projects/proj": {
      id: "proj",
      name: "site",
      accountId: "team",
      link: {
        org: "org",
        repo: "repo",
        repoId: 1,
        productionBranch: "main",
        type: "github",
      },
      targets: { production: { id: "old" } },
    },
    "/v7/deployments": {
      deployments: [
        {
          uid: "old",
          target: "production",
          readyState: "READY",
          meta: { githubCommitSha: "b".repeat(40) },
        },
      ],
    },
    "/contents/": {
      type: "file",
      encoding: "base64",
      content: Buffer.from(
        JSON.stringify({ git: { deploymentEnabled: false } }),
      ).toString("base64"),
    },
    "/check-runs": {
      total_count: 1,
      check_runs: [
        { head_sha: sha, status: "completed", conclusion: "success" },
      ],
    },
    "/status": { sha, total_count: 0, state: "pending" },
    "/compare/": { status: "ahead" },
    "/v13/deployments": {
      id: "new",
      projectId: "proj",
      target: "production",
      meta: { githubCommitSha: sha },
    },
    "/repos/org/repo": { id: 1 },
    ...change,
  };
  const http = vi.fn(async (url: string, _options: RequestInit) =>
    Response.json(replies[Object.keys(replies).find((k) => url.includes(k))!]),
  );
  vi.stubGlobal("fetch", http);
  return http;
}
afterEach(() => vi.unstubAllGlobals());
it("only sends an approved exact commit to the same team and project", async () => {
  const http = simulate();
  const candidate = await inspectCandidate(1);
  expect(http.mock.calls.every((c) => c[1].method === "GET")).toBe(true);
  await sendRelease(candidate, "release-id");
  const [url, init] = http.mock.calls.at(-1)!;
  expect(url).toBe("https://host.invalid/v13/deployments?teamId=team");
  expect(JSON.parse(String(init.body))).toMatchObject({
    project: "proj",
    meta: { dyadReleaseId: "release-id" },
    target: "production",
    gitSource: { ref: sha, sha, repoId: 1 },
  });
});
it.each([
  ["/compare/", { status: "diverged" }],
  ["/status", { sha, total_count: 1, state: "pending" }],
  ["/check-runs", { total_count: 0, check_runs: [] }],
  ["/contents/", { type: "file", encoding: "base64", content: "e30=" }],
  ["/v7/deployments", { deployments: [] }],
  ["/repos/org/repo", { id: 3 }],
] as const)("blocks unverified %s", async (key, value) => {
  const http = simulate({ [key]: value });
  await expect(inspectCandidate(1)).rejects.toThrow();
  expect(http.mock.calls.every((c) => c[1].method === "GET")).toBe(true);
});

const submitted = {
  id: "job",
  sha,
  due: 123,
  project: "site",
  projectId: "proj",
  deployment: "new",
  status: "submitted" as const,
};
it.each(["READY", "BUILDING", "CANCELED", "ERROR"])(
  "reads only the matching %s build",
  async (readyState) => {
    const http = simulate({
      "/v13/deployments": {
        readyState,
        id: "new",
        projectId: "proj",
        target: "production",
        meta: { githubCommitSha: sha },
      },
    });
    expect(await observeRelease(1, submitted)).toBe(
      (
        {
          READY: "ready",
          BUILDING: "building",
          CANCELED: "stopped",
          ERROR: "failed",
        } as Record<string, string>
      )[readyState],
    );
    expect(http).toHaveBeenCalledExactlyOnceWith(
      "https://host.invalid/v13/deployments/new?teamId=team",
      expect.objectContaining({ method: "GET" }),
    );
  },
);
it("does not attribute another project's build", async () => {
  simulate({
    "/v13/deployments": {
      readyState: "READY",
      id: "new",
      projectId: "wrong",
      target: "production",
      meta: { githubCommitSha: sha },
    },
  });
  await expect(observeRelease(1, submitted)).rejects.toThrow();
});
const found = {
  uid: "new",
  target: "production",
  projectId: "proj",
  meta: { dyadReleaseId: submitted.id, githubCommitSha: sha },
};
it("matches the job id even if another deployment exists for the same SHA", async () => {
  const http = simulate({
    "/v7/deployments": {
      deployments: [
        { ...found, uid: "other", meta: { githubCommitSha: sha } },
        found,
      ],
    },
  });
  expect(await locateRelease(1, submitted)).toBe("new");
  expect(http.mock.calls[0][1].method).toBe("GET");
});
it.each(
  [
    [found, found],
    [{ ...found, projectId: "wrong" }],
    [{ ...found, target: "preview" }],
    [{ ...found, meta: { ...found.meta, githubCommitSha: "b".repeat(40) } }],
    [],
  ].map((deployments) => ({ deployments })),
)("holds an ambiguous or unmatched read", async ({ deployments }) => {
  simulate({ "/v7/deployments": { deployments } });
  await expect(locateRelease(1, submitted)).rejects.toThrow();
});
