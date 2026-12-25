import { wrapLanguageModel, type LanguageModel } from "ai";
import type {
  LanguageModelV3Usage,
  LanguageModelV3StreamPart,
} from "@ai-sdk/provider";
import type { LargeLanguageModel } from "@/lib/schemas";
import { spending, type SpendContext } from "../services/project_spend";

// Wrap outside the existing provider billing layer. A reservation happens for
// each SDK attempt. No local accounting event sends or retries a billing report.
export function trackProjectSpend(
  model: LanguageModel,
  selected: LargeLanguageModel,
  scope: Pick<SpendContext, "appId" | "chatId" | "turn" | "purpose">,
  store = spending,
): LanguageModel {
  if (
    !model ||
    typeof model === "string" ||
    model.specificationVersion !== "v3" ||
    !store.enabled(scope.appId)
  )
    return model;
  const connection = ["ollama", "lmstudio"].includes(selected.provider)
    ? "local"
    : selected.provider === "auto"
      ? "unknown"
      : (selected.connection ?? "unknown");
  function begin() {
    const id = store.begin({
      ...scope,
      provider: selected.provider,
      model: selected.name,
      connection,
    });
    let done = false;
    return (usage?: LanguageModelV3Usage) => {
      if (!id || done) return;
      done = true;
      try {
        store.finish(scope.appId, id, usage);
      } catch {
        // Keep the durable reservation if settlement cannot be saved. Never
        // trigger an SDK retry for a completed, potentially billable request.
      }
    };
  }
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v3",
      wrapGenerate: async ({ doGenerate }) => {
        const settle = begin();
        try {
          const result = await doGenerate();
          settle(result.usage);
          return result;
        } finally {
          settle();
        }
      },
      wrapStream: async ({ doStream }) => {
        const settle = begin();
        try {
          const result = await doStream();
          const reader = result.stream.getReader();
          return {
            ...result,
            stream: new ReadableStream<LanguageModelV3StreamPart>({
              async pull(controller) {
                try {
                  const next = await reader.read();
                  if (next.done) {
                    settle();
                    controller.close();
                    return;
                  }
                  if (next.value.type === "finish") settle(next.value.usage);
                  controller.enqueue(next.value);
                } catch (error) {
                  settle();
                  controller.error(error);
                }
              },
              async cancel(reason) {
                settle();
                await reader.cancel(reason);
              },
            }),
          };
        } catch (error) {
          settle();
          throw error;
        }
      },
    },
  });
}
