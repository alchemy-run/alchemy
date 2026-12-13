import * as sessions from "@distilled.cloud/anthropic/unstable/beta_sessions";
import type * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { Agent } from "./Agent.ts";
import { bindAnthropic, bindOwnerTags } from "./AnthropicBindings.ts";
import { CreateSession, type SessionsClient } from "./CreateSession.ts";
import type { Environment } from "./Environment.ts";
import { MANAGED_AGENTS_BETA } from "./internal/Ownership.ts";

/**
 * HTTP implementation of {@link CreateSession}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const sessions = yield* Anthropic.CreateSession(Coder, Sandbox);
 *   // ...
 * }).pipe(Effect.provide(Anthropic.CreateSessionHttp))
 * ```
 *
 * @layer
 * @product Session
 * @provides Anthropic.CreateSession
 */
export const CreateSessionHttp = Layer.succeed(
  CreateSession,
  Effect.fn("Anthropic.CreateSession")(function* (agent: Agent, environment: Environment) {
    const auth = yield* bindAnthropic;
    const owner = yield* bindOwnerTags;
    const agentId = yield* (agent.agentId as Output.Output<string, never>).asEffect();
    const environmentId = yield* (
      environment.environmentId as Output.Output<string, never>
    ).asEffect();

    const client: SessionsClient = {
      create: Effect.fn("Anthropic.CreateSession.create")(function* (options) {
        const { agentVersion, metadata, overrides, ...request } = options ?? {};
        const id = yield* agentId;
        return yield* auth.authorize(
          sessions.createSession({
            ...request,
            anthropicBeta: MANAGED_AGENTS_BETA,
            agent:
              overrides !== undefined
                ? {
                    type: "agent_with_overrides",
                    id,
                    ...(agentVersion === undefined ? {} : { version: agentVersion }),
                    ...overrides,
                  }
                : agentVersion === undefined
                  ? id
                  : { type: "agent", id, version: agentVersion },
            environment_id: yield* environmentId,
            metadata: { ...metadata, ...(yield* owner) },
          }),
        );
      }),
      get: (sessionId) =>
        auth
          .authorize(
            sessions.getSession({ session_id: sessionId, anthropicBeta: MANAGED_AGENTS_BETA }),
          )
          .pipe(
            Effect.map((session): sessions.BetaManagedAgentsSession | undefined => session),
            Effect.catchTag("NotFound", () => Effect.undefined),
          ),
      send: (sessionId, events) =>
        auth
          .authorize(
            sessions.sendSessionEvents({
              session_id: sessionId,
              events: [...events],
              anthropicBeta: MANAGED_AGENTS_BETA,
            }),
          )
          .pipe(Effect.map((sent) => sent.data ?? [])),
      events: (sessionId, options) =>
        auth.authorizeStream(
          sessions.listSessionEvents.items({
            ...options,
            session_id: sessionId,
            anthropicBeta: MANAGED_AGENTS_BETA,
          }),
        ),
      list: () =>
        Stream.unwrap(
          Effect.gen(function* () {
            const owned = Object.entries(yield* owner);
            const id = yield* agentId;
            return auth
              .authorizeStream(
                sessions.listSessions.items({
                  agent_id: id,
                  order: "desc",
                  anthropicBeta: MANAGED_AGENTS_BETA,
                }),
              )
              .pipe(
                Stream.filter((session) =>
                  owned.every(([key, value]) => session.metadata[key] === value),
                ),
              );
          }),
        ),
      archive: (sessionId) =>
        auth
          .authorize(
            sessions.archiveSession({ session_id: sessionId, anthropicBeta: MANAGED_AGENTS_BETA }),
          )
          .pipe(Effect.asVoid),
      delete: (sessionId) =>
        auth
          .authorize(
            sessions.deleteSession({ session_id: sessionId, anthropicBeta: MANAGED_AGENTS_BETA }),
          )
          .pipe(
            Effect.asVoid,
            Effect.catchTag("NotFound", () => Effect.void),
          ),
    };
    return client;
  }),
);
