import log from "electron-log";
import { getGitHubApiBase } from "./github_endpoints";
import fetchGitHub from "./github_fetch";
import type { GithubRepository } from "../types/github";

const logger = log.scope("github-picker-pages");

async function listPages<T>(
  url: URL,
  token: string,
  key: (item: T) => string,
): Promise<T[]> {
  const items = new Map<string, T>();
  url.searchParams.set("per_page", "100");
  let page = 1;
  for (;;) {
    try {
      const response = await fetchGitHub(url.href, {
        headers: {
          Authorization: "Bearer " + token,
          Accept: "application/vnd.github+json",
        },
      });
      if (!response.ok) {
        const error = (await response.json()) as { message?: string };
        throw new Error(
          "GitHub API error: " + (error.message || response.statusText),
        );
      }
      const rows = (await response.json()) as T[];
      for (const row of rows) {
        const id = key(row);
        if (!items.has(id)) items.set(id, row);
      }
      const next = response.headers
        .get("link")
        ?.match(/<([^>]+)>\s*;\s*rel="next"/i)?.[1];
      if (!next || !rows.length) break;
      // Read only the page number. Never forward the token to a Link target.
      const number = Number(new URL(next, url).searchParams.get("page"));
      if (!Number.isSafeInteger(number) || number <= page) break;
      page = number;
      url.searchParams.set("page", String(page));
    } catch (error) {
      if (!items.size) throw error;
      logger.warn(
        "Could not load another GitHub page. Keeping earlier results.",
      );
      break;
    }
  }
  return [...items.values()];
}

export async function listPickerRepos(token: string) {
  const url = new URL(getGitHubApiBase() + "/user/repos");
  url.searchParams.set("sort", "updated");
  const repos = await listPages<GithubRepository>(
    url,
    token,
    (repo) => repo.full_name,
  );
  return repos.map(({ name, full_name, private: isPrivate }) => ({
    name,
    full_name,
    private: isPrivate,
  }));
}

export async function listPickerBranches(
  token: string,
  owner: string,
  repo: string,
) {
  const url = new URL(
    getGitHubApiBase() +
      "/repos/" +
      encodeURIComponent(owner) +
      "/" +
      encodeURIComponent(repo) +
      "/branches",
  );
  const branches = await listPages<{ name: string; commit: { sha: string } }>(
    url,
    token,
    (branch) => branch.name,
  );
  return branches.map(({ name, commit }) => ({
    name,
    commit: { sha: commit.sha },
  }));
}
