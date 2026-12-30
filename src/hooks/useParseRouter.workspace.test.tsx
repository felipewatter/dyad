import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const ipcMock = vi.hoisted(() => ({
  getApp: vi.fn(),
  readAppFile: vi.fn(),
  listChatPreviewFiles: vi.fn(),
  readChatPreviewFile: vi.fn(),
}));
vi.mock("@/ipc/types", () => ({
  ipc: {
    app: { getApp: ipcMock.getApp, readAppFile: ipcMock.readAppFile },
    workspace: {
      listChatPreviewFiles: ipcMock.listChatPreviewFiles,
      readChatPreviewFile: ipcMock.readChatPreviewFile,
    },
  },
}));

import { useParseRouter } from "./useParseRouter";

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useParseRouter", () => {
  it("suggests the routes of the app's own folder by default", async () => {
    ipcMock.getApp.mockResolvedValueOnce({
      files: ["next.config.js", "pages/index.tsx", "pages/about.tsx"],
    });
    const { result } = renderHook(() => useParseRouter(3), { wrapper });
    await waitFor(() =>
      expect(result.current.routes.map((route) => route.path).sort()).toEqual([
        "/",
        "/about",
      ]),
    );
    expect(ipcMock.listChatPreviewFiles).not.toHaveBeenCalled();
  });

  it("suggests the routes of the chat's worktree when the preview shows it", async () => {
    // The chat added a page its worktree has and the app's folder lacks.
    ipcMock.listChatPreviewFiles.mockResolvedValueOnce([
      "next.config.js",
      "pages/index.tsx",
      "pages/pricing.tsx",
    ]);
    const { result } = renderHook(() => useParseRouter(3, 7), { wrapper });
    await waitFor(() =>
      expect(result.current.routes.map((route) => route.path).sort()).toEqual([
        "/",
        "/pricing",
      ]),
    );
    expect(ipcMock.listChatPreviewFiles).toHaveBeenCalledWith({ chatId: 7 });
    expect(ipcMock.getApp).not.toHaveBeenCalled();
  });

  it("reads a worktree's router file from the worktree", async () => {
    ipcMock.listChatPreviewFiles.mockResolvedValueOnce(["src/App.tsx"]);
    ipcMock.readChatPreviewFile.mockResolvedValueOnce(
      '<Routes><Route path="/" element={<Home />} /><Route path="/pricing" element={<Pricing />} /></Routes>',
    );
    const { result } = renderHook(() => useParseRouter(3, 7), { wrapper });
    await waitFor(() =>
      expect(result.current.routes.map((route) => route.path)).toContain(
        "/pricing",
      ),
    );
    expect(ipcMock.readChatPreviewFile).toHaveBeenCalledWith({
      chatId: 7,
      filePath: "src/App.tsx",
    });
    expect(ipcMock.readAppFile).not.toHaveBeenCalled();
  });
  it("reads Vue Router paths only from the selected chat workspace", async () => {
    ipcMock.listChatPreviewFiles.mockResolvedValueOnce([
      "src/App.vue",
      "src/router/index.ts",
    ]);
    ipcMock.readChatPreviewFile.mockResolvedValueOnce(`
      import { createRouter } from 'vue-router';
      const routes = [{ path: '/pricing', component: Pricing }];
      export const router = createRouter({ routes });
    `);
    const { result } = renderHook(() => useParseRouter(3, 7), { wrapper });
    await waitFor(() =>
      expect(result.current.routes).toEqual([
        { path: "/pricing", label: "Pricing" },
      ]),
    );
    expect(ipcMock.readChatPreviewFile).toHaveBeenCalledWith({
      chatId: 7,
      filePath: "src/router/index.ts",
    });
    expect(ipcMock.readAppFile).not.toHaveBeenCalled();
  });
  it("detects inline routes in a Vue app entry and ignores recursive records", async () => {
    ipcMock.getApp.mockResolvedValueOnce({
      files: ["src/App.vue", "src/main.ts"],
    });
    ipcMock.readAppFile.mockResolvedValueOnce(`
      import { createRouter } from "vue-router";
      const routes = [{path: "/settings", children: routes}] satisfies RouteRecordRaw[];
      const router = createRouter({routes});
    `);
    const { result } = renderHook(() => useParseRouter(3), { wrapper });
    await waitFor(() =>
      expect(result.current.routes).toEqual([
        { path: "/settings", label: "Settings" },
      ]),
    );
    expect(ipcMock.readAppFile).toHaveBeenCalledWith({
      appId: 3,
      filePath: "src/main.ts",
    });
    expect(ipcMock.readChatPreviewFile).not.toHaveBeenCalled();
  });
});
