import { z } from "zod";
import { defineContract, createClient } from "../contracts/core";

// =============================================================================
// Vercel Schemas
// =============================================================================

export const VercelProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  framework: z.string().nullable().optional(),
});

export type VercelProject = z.infer<typeof VercelProjectSchema>;

export const VercelDeploymentSchema = z.object({
  uid: z.string(),
  url: z.string(),
  state: z.string(),
  createdAt: z.number(),
  target: z.string(),
  readyState: z.string(),
});

export type VercelDeployment = z.infer<typeof VercelDeploymentSchema>;

export const SaveVercelAccessTokenParamsSchema = z.object({
  token: z.string(),
});

export type SaveVercelAccessTokenParams = z.infer<
  typeof SaveVercelAccessTokenParamsSchema
>;

export const ConnectToExistingVercelProjectParamsSchema = z.object({
  appId: z.number(),
  projectId: z.string(),
});

export type ConnectToExistingVercelProjectParams = z.infer<
  typeof ConnectToExistingVercelProjectParamsSchema
>;

export const IsVercelProjectAvailableParamsSchema = z.object({
  name: z.string(),
});

export type IsVercelProjectAvailableParams = z.infer<
  typeof IsVercelProjectAvailableParamsSchema
>;

export const IsVercelProjectAvailableResponseSchema = z.object({
  available: z.boolean(),
  error: z.string().optional(),
});

export type IsVercelProjectAvailableResponse = z.infer<
  typeof IsVercelProjectAvailableResponseSchema
>;

export const CreateVercelProjectParamsSchema = z.object({
  name: z.string(),
  appId: z.number(),
  /** The guided flow configures env and starts its own verified build. */
  deferDeployment: z.boolean().optional(),
});

export type CreateVercelProjectParams = z.infer<
  typeof CreateVercelProjectParamsSchema
>;

export const GetVercelDeploymentsParamsSchema = z.object({
  appId: z.number(),
});

export type GetVercelDeploymentsParams = z.infer<
  typeof GetVercelDeploymentsParamsSchema
>;

export const CreateVercelDeploymentParamsSchema = z.object({
  appId: z.number(),
});

export type CreateVercelDeploymentParams = z.infer<
  typeof CreateVercelDeploymentParamsSchema
>;

export const DisconnectVercelProjectParamsSchema = z.object({
  appId: z.number(),
});

export type DisconnectVercelProjectParams = z.infer<
  typeof DisconnectVercelProjectParamsSchema
>;

// --- Neon → Vercel sync ---

export const VercelSyncAppParamsSchema = z.object({
  appId: z.number(),
});

export type VercelSyncAppParams = z.infer<typeof VercelSyncAppParamsSchema>;

export const VercelSyncNeonConfigParamsSchema = z.object({
  appId: z.number(),
  // Optional explicit branch override. The Database section passes the branch
  // it is actually displaying so a stale persisted selection can't be pushed.
  // When omitted, the backend falls back to selectedDatabaseBranchType
  // (treated as production when null).
  branchType: z.enum(["production", "development"]).optional(),
});

export type VercelSyncNeonConfigParams = z.infer<
  typeof VercelSyncNeonConfigParamsSchema
>;

export const VercelSyncPreviewSchema = z.object({
  vercelProjectName: z.string().nullable(),
  branchType: z.enum(["production", "development"]),
  envKeys: z.array(z.string()),
  cookieSecretIncluded: z.boolean(),
  target: z.array(z.enum(["production", "preview", "development"])),
  trustedDomainOrigins: z.array(z.string()),
  authActive: z.boolean(),
});

export type VercelSyncPreview = z.infer<typeof VercelSyncPreviewSchema>;

export const VercelSyncResultSchema = z.object({
  envPushed: z.boolean(),
  domainsAdded: z.array(z.string()),
  skipped: z.array(z.string()),
  warning: z.string().optional(),
});

export type VercelSyncResult = z.infer<typeof VercelSyncResultSchema>;

export const RemoveNeonEnvVarsFromVercelResultSchema = z.object({
  removedKeys: z.array(z.string()),
  warning: z.string().optional(),
});

export type RemoveNeonEnvVarsFromVercelResult = z.infer<
  typeof RemoveNeonEnvVarsFromVercelResultSchema
>;

export const CreateVercelProjectResultSchema = z
  .object({
    syncWarning: z.string().optional(),
  })
  .optional();

export type CreateVercelProjectResult = z.infer<
  typeof CreateVercelProjectResultSchema
>;

// =============================================================================
// Vercel Contracts
// =============================================================================

const appId = z.number().int().positive();
export const publishRequest = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("schedule"),
    appId,
    due: z.number().int().positive(),
  }),
  z.object({
    action: z.literal("replace"),
    appId,
    id: z.string().uuid(),
    due: z.number().int().positive(),
  }),
  z.object({
    action: z.literal("resume"),
    appId,
    id: z.string().uuid(),
    due: z.number().int().positive(),
  }),
  z.object({ action: z.literal("hold"), appId, id: z.string().uuid() }),
  z.object({ action: z.literal("status"), appId }),
  z.object({ action: z.literal("cancel"), appId, id: z.string().uuid() }),
]);
export const publishRecord = z.object({
  restart: z.boolean().optional(),
  destination: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  projectId: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,200}$/)
    .optional(),
  deployment: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,200}$/)
    .optional(),
  submittedAt: z.number().int().optional(),
  binding: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  id: z.string().uuid(),
  due: z.number().int(),
  sha: z.string().regex(/^[a-f0-9]{40}$/),
  project: z.string(),
  status: z.enum([
    "queued",
    "checking",
    "sending",
    "held",
    "cancelled",
    "submitted",
    "locating",
    "building",
    "ready",
    "failed",
    "stopped",
    "uncertain",
  ]),
});
export type PublishRecord = z.infer<typeof publishRecord>;
export type PublishRequest = z.infer<typeof publishRequest>;
export const vercelContracts = {
  scheduledPublish: defineContract({
    channel: "vercel:scheduled-publish",
    input: publishRequest,
    output: publishRecord.nullable(),
  }),
  saveToken: defineContract({
    channel: "vercel:save-token",
    input: SaveVercelAccessTokenParamsSchema,
    output: z.void(),
  }),

  listProjects: defineContract({
    channel: "vercel:list-projects",
    input: z.void(),
    output: z.array(VercelProjectSchema),
  }),

  isProjectAvailable: defineContract({
    channel: "vercel:is-project-available",
    input: IsVercelProjectAvailableParamsSchema,
    output: IsVercelProjectAvailableResponseSchema,
  }),

  createProject: defineContract({
    channel: "vercel:create-project",
    input: CreateVercelProjectParamsSchema,
    output: CreateVercelProjectResultSchema,
  }),

  connectExistingProject: defineContract({
    channel: "vercel:connect-existing-project",
    input: ConnectToExistingVercelProjectParamsSchema,
    output: z.void(),
  }),

  getDeployments: defineContract({
    channel: "vercel:get-deployments",
    input: GetVercelDeploymentsParamsSchema,
    output: z.array(VercelDeploymentSchema),
  }),

  /** Starts a production build of the connected GitHub branch. */
  createDeployment: defineContract({
    channel: "vercel:create-deployment",
    input: CreateVercelDeploymentParamsSchema,
    output: z.object({ uid: z.string() }),
  }),

  disconnect: defineContract({
    channel: "vercel:disconnect",
    input: DisconnectVercelProjectParamsSchema,
    output: z.void(),
  }),

  getSyncPreview: defineContract({
    channel: "vercel:get-sync-preview",
    input: VercelSyncAppParamsSchema,
    output: VercelSyncPreviewSchema,
  }),

  syncNeonConfig: defineContract({
    channel: "vercel:sync-neon-config",
    input: VercelSyncNeonConfigParamsSchema,
    output: VercelSyncResultSchema,
  }),

  removeNeonEnvVars: defineContract({
    channel: "vercel:remove-neon-env-vars",
    input: VercelSyncAppParamsSchema,
    output: RemoveNeonEnvVarsFromVercelResultSchema,
  }),
} as const;

// =============================================================================
// Vercel Client
// =============================================================================

export const vercelClient = createClient(vercelContracts);
