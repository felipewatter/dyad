import { afterEach, describe, expect, it, vi } from "vitest";
import { listPickerRepos, listPickerBranches } from "./github_picker_pages";

vi.mock("./github_endpoints", () => ({
  getGitHubApiBase: () => "https://api.example/github/api",
}));
const request = vi.fn<typeof fetch>();
afterEach(() => {
  vi.unstubAllGlobals();
  request.mockReset();
});
const page = (rows: unknown[], next?: number) =>
  new Response(JSON.stringify(rows), {
    headers: next
      ? {
          Link:
            "<https://other.example/?page=" +
            next +
            '>; rel="next", <https://other.example/?page=8>; rel="last"',
        }
      : {},
  });
describe("GitHub picker pages", () => {
  it("lists 101 distinct repositories in order without following untrusted URLs", async () => {
    vi.stubGlobal("fetch", request);
    const repos = Array.from({ length: 101 }, (_, i) => ({
      name: "demo",
      full_name: i + "/demo",
      private: false,
    }));
    request
      .mockResolvedValueOnce(page(repos.slice(0, 100), 2))
      .mockResolvedValueOnce(page(repos.slice(99)));
    expect(await listPickerRepos("test")).toEqual(repos);
    expect(request).toHaveBeenCalledTimes(2);
    const url = new URL(String(request.mock.calls[1][0]));
    expect(url.origin + url.pathname).toBe(
      "https://api.example/github/api/user/repos",
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      sort: "updated",
      per_page: "100",
      page: "2",
    });
  });
  it("finds branches past 30, deduplicates and stops at a repeated page", async () => {
    vi.stubGlobal("fetch", request);
    const branches = Array.from({ length: 31 }, (_, i) => ({
      name: "branch-" + i,
      commit: { sha: String(i) },
    }));
    request
      .mockResolvedValueOnce(page(branches.slice(0, 30), 2))
      .mockResolvedValueOnce(page(branches.slice(29), 2));
    expect(await listPickerBranches("test", "fixture", "demo")).toEqual(
      branches,
    );
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0][0]).toBe(
      "https://api.example/github/api/repos/fixture/demo/branches?per_page=100",
    );
  });
  it("keeps earlier pages on a later error", async () => {
    vi.stubGlobal("fetch", request);
    const rows = [{ name: "main", commit: { sha: "a" } }];
    request
      .mockResolvedValueOnce(page(rows, 2))
      .mockRejectedValueOnce(new Error("offline"));
    expect(await listPickerBranches("test", "fixture", "demo")).toEqual(rows);
  });
  it("still surfaces first-page failures", async () => {
    vi.stubGlobal("fetch", request);
    request.mockResolvedValueOnce(
      new Response('{"message":"Unauthorized"}', { status: 401 }),
    );
    await expect(listPickerRepos("test")).rejects.toThrow("Unauthorized");
  });
});
