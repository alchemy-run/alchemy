import { AI } from "@alchemy.run/cloudflare/Workers/AI";
import { DurableObject } from "@alchemy.run/cloudflare/Workers/DurableObject";
import { Worker, type WorkerBindingProps } from "@alchemy.run/cloudflare/Workers/Worker";
import { WorkerEntrypoint } from "@alchemy.run/cloudflare/Workers/WorkerEntrypoint";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { Contracts } from "nanocode-ts";
import { bedrockEndpoint, credentialName } from "../internal/endpoints.ts";
import { Split, type SplitProps } from "./Split.ts";

export type AgentEgress =
  | { type: "direct"; apiKey?: Redacted.Redacted<string> }
  | { type: "bedrock"; region: string; apiKey?: Redacted.Redacted<string> }
  | { type: "gateway"; id: string; token?: Redacted.Redacted<string>; accountId?: string }
  | { type: "service"; worker: Worker };

export interface AgentProps extends Omit<SplitProps, "main" | "env"> {
  /** Bearer secret for the single account served by this deployment. */
  token: Redacted.Redacted<string>;
  provider: Contracts.ModelProvider;
  model: string;
  /** Defaults to the provider API with the key resolved from Effect Config. */
  egress?: AgentEgress;
  instructions?: string;
  maxTokens?: number;
  /** Provision a private shell and file workspace without network access. */
  workspace?: boolean;
  subagents?: boolean;
  /** Forward host tool calls to a private Worker that returns JSON. */
  tools?: { worker: Worker; definitions: Contracts.HostTool[] };
  /** Accept authenticated DELETE requests for individual sessions. */
  deleteSessions?: boolean;
}

export type AgentSettings = Pick<
  AgentProps,
  "provider" | "model" | "instructions" | "maxTokens" | "subagents" | "workspace" | "deleteSessions"
> & {
  gateway?: string;
  region?: string;
  tools?: Contracts.HostTool[];
};

/**
 * Deploy a private Nanocode runner and SQLite session objects. Give the
 * runner a domain or enable workersDev to connect an external native client.
 * Every bearer of the token can operate every session on this runner.
 *
 * @example
 * ```ts
 * const { runner } = yield* Agent("Assistant", {
 *   token: yield* Config.Redacted("ASSISTANT_TOKEN"),
 *   provider: "claude",
 *   model: "claude-haiku-5-5",
 *   workspace: true,
 * });
 * ```
 */
export const Agent = (id: string, props: AgentProps) =>
  Effect.gen(function* () {
    const {
      token,
      provider,
      model,
      instructions,
      maxTokens,
      workspace,
      subagents,
      deleteSessions,
      tools,
      egress = { type: "direct" },
      ...worker
    } = props;
    if (!Redacted.value(token).trim() || !model.trim())
      throw new Error("Nanocode requires a nonempty token and model");
    if (maxTokens !== undefined && (!Number.isSafeInteger(maxTokens) || maxTokens < 1))
      throw new Error("Invalid maxTokens");
    const region = egress.type === "bedrock" ? egress.region : undefined;
    if (region !== undefined) {
      if (provider !== "claude" || Contracts.wireProvider(provider, model) !== "claude")
        throw new Error("Bedrock Messages requires a Claude model");
      bedrockEndpoint(region);
    }
    const settings: AgentSettings = {
      provider,
      model,
      instructions,
      maxTokens,
      workspace,
      subagents,
      deleteSessions,
      region,
      gateway: egress.type === "gateway" ? egress.id : undefined,
      tools: tools?.definitions,
    };
    const workersAI = model.startsWith("@cf/") || model === "glm-5.3";
    if (workersAI && (provider !== "codex" || egress.type !== "gateway"))
      throw new Error("Workers AI requires the codex provider and a gateway");
    if (egress.type === "gateway" && !egress.id.trim()) throw new Error("Missing AI Gateway id");
    const inference: WorkerBindingProps =
      egress.type === "service"
        ? { EGRESS: egress.worker }
        : egress.type === "gateway"
          ? {
              AI: AI(),
              ...(egress.token ? { GATEWAY_TOKEN: egress.token } : {}),
              ...(workersAI
                ? {
                    WORKERS_AI_ACCOUNT_ID:
                      egress.accountId ?? (yield* Config.String("CLOUDFLARE_ACCOUNT_ID")),
                  }
                : {}),
            }
          : {
              API_KEY:
                egress.apiKey ?? (yield* Config.Redacted(credentialName(provider, model, region))),
            };
    const sandbox = workspace
      ? yield* Worker(id + "Sandbox", {
          main: import.meta.resolve("@alchemy.run/nanocode/Cloudflare/AgentSandbox"),
          workersDev: false,
          compatibility: worker.compatibility,
          env: {
            SESSIONS: DurableObject("AgentSession", {
              scriptName: (yield* Worker.ref(id + "Objects")).workerName,
            }),
          },
        })
      : undefined;
    const split = yield* Split(id, {
      ...worker,
      main: import.meta.resolve("@alchemy.run/nanocode/Cloudflare/AgentRunner"),
      env: {
        TOKEN: token,
        SETTINGS: JSON.stringify(settings),
        ...inference,
        ...(sandbox ? { SANDBOX: WorkerEntrypoint(sandbox, "SandboxRunner") } : {}),
        ...(tools ? { TOOLS: tools.worker } : {}),
      },
    });
    return { ...split, sandbox };
  });
