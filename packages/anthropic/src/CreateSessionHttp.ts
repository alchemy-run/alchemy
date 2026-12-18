import * as sessions from "@distilled.cloud/anthropic/unstable/beta_sessions";
import type * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { Agent } from "./Agent.ts";
import { bindAnthropic, bindOwnerTags } from "./AnthropicBindings.ts";
import {
  CreateSession,
  type CreateSessionProps,
  type SessionMemoryStore,
  type SessionsClient,
} from "./CreateSession.ts";
import type { Environment } from "./Environment.ts";
import { MANAGED_AGENTS_BETA } from "./internal/Ownership.ts";
import type { MemoryStore } from "./MemoryStore.ts";

/**
 * A resource as the binding was handed it: the declaration (`Notes`) or what
 * yielding it gave. A binding's own arguments are resolved for it; resources
 * inside its props are resolved here, the same way.
 */
const declaration = <R>(resource: R): Effect.Effect<R> =>
  // A declaration resolves in the binding's own context, as its arguments do.
  // `isEffect` narrows to `Effect<unknown, unknown, unknown>`: what it yields is the
  // resource's own attributes, which only the caller's `R` names.
  Effect.isEffect(resource) ? (resource as unknown as Effect.Effect<R>) : Effect.succeed(resource);

/** `{ store, access }` rather than a store alone. A store is an Effect too, so `in` cannot tell. */
const isMount = (entry: MemoryStore | SessionMemoryStore): entry is SessionMemoryStore =>
  !Effect.isEffect(entry) && "store" in entry && !("memoryStoreId" in entry);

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
  Effect.fn("Anthropic.CreateSession")(function* (
    agent: Agent,
    environment: Environment,
    props?: CreateSessionProps,
  ) {
    const auth = yield* bindAnthropic;
    const owner = yield* bindOwnerTags;
    const agentId = yield* (agent.agentId as Output.Output<string, never>).asEffect();
    const environmentId = yield* (
      environment.environmentId as Output.Output<string, never>
    ).asEffect();

    // What every session is given: resolved once here, read per session.
    const vaultIds = yield* Effect.forEach(props?.vaults ?? [], (declared) =>
      Effect.flatMap(declaration(declared), (vault) =>
        (vault.vaultId as Output.Output<string, never>).asEffect(),
      ),
    );
    const mounts = yield* Effect.forEach(props?.memoryStores ?? [], (entry) => {
      const mount: SessionMemoryStore = isMount(entry) ? entry : { store: entry };
      return Effect.flatMap(declaration(mount.store), (store) =>
        Effect.map((store.memoryStoreId as Output.Output<string, never>).asEffect(), (storeId) => ({
          storeId,
          access: mount.access,
          instructions: mount.instructions,
        })),
      );
    });

    const client: SessionsClient = {
      create: Effect.fn("Anthropic.CreateSession.create")(function* (options) {
        const { agentVersion, metadata, overrides, resources, vault_ids, ...request } =
          options ?? {};
        const id = yield* agentId;
        const boundVaults = yield* Effect.all(vaultIds);
        const boundStores = yield* Effect.forEach(mounts, (mount) =>
          Effect.map(mount.storeId, (memory_store_id) => ({
            type: "memory_store",
            memory_store_id,
            access: mount.access,
            instructions: mount.instructions,
          })),
        );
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
            resources:
              boundStores.length > 0 || resources !== undefined
                ? [...boundStores, ...(resources ?? [])]
                : undefined,
            vault_ids:
              boundVaults.length > 0 || vault_ids !== undefined
                ? [...boundVaults, ...(vault_ids ?? [])]
                : undefined,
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
      update: (sessionId, options) =>
        auth.authorize(
          sessions.updateSession({
            ...options,
            session_id: sessionId,
            anthropicBeta: MANAGED_AGENTS_BETA,
          }),
        ),
      threads: (sessionId) =>
        auth.authorizeStream(
          sessions.listSessionThreads.items({
            session_id: sessionId,
            anthropicBeta: MANAGED_AGENTS_BETA,
          }),
        ),
      thread: (sessionId, threadId) =>
        auth
          .authorize(
            sessions.getSessionThread({
              session_id: sessionId,
              thread_id: threadId,
              anthropicBeta: MANAGED_AGENTS_BETA,
            }),
          )
          .pipe(
            Effect.map((thread): sessions.BetaManagedAgentsSessionThread | undefined => thread),
            Effect.catchTag("NotFound", () => Effect.undefined),
          ),
      threadEvents: (sessionId, threadId) =>
        auth.authorizeStream(
          sessions.listSessionThreadEvents.items({
            session_id: sessionId,
            thread_id: threadId,
            anthropicBeta: MANAGED_AGENTS_BETA,
          }),
        ),
      archiveThread: (sessionId, threadId) =>
        auth.authorize(
          sessions.archiveSessionThread({
            session_id: sessionId,
            thread_id: threadId,
            anthropicBeta: MANAGED_AGENTS_BETA,
          }),
        ),
      resources: (sessionId) =>
        auth.authorizeStream(
          sessions.listSessionResources.items({
            session_id: sessionId,
            anthropicBeta: MANAGED_AGENTS_BETA,
          }),
        ),
      addResource: (sessionId, resource) =>
        auth.authorize(
          sessions.addSessionResource({
            session_id: sessionId,
            body: resource,
            anthropicBeta: MANAGED_AGENTS_BETA,
          }),
        ),
      resource: (sessionId, resourceId) =>
        auth
          .authorize(
            sessions.getSessionResource({
              session_id: sessionId,
              resource_id: resourceId,
              anthropicBeta: MANAGED_AGENTS_BETA,
            }),
          )
          .pipe(
            Effect.map((resource): sessions.GetSessionResourceResponse | undefined => resource),
            Effect.catchTag("NotFound", () => Effect.undefined),
          ),
      rotateResourceToken: (sessionId, resourceId, token) =>
        auth.authorize(
          sessions.updateSessionResource({
            session_id: sessionId,
            resource_id: resourceId,
            authorization_token: token,
            anthropicBeta: MANAGED_AGENTS_BETA,
          }),
        ),
      removeResource: (sessionId, resourceId) =>
        auth
          .authorize(
            sessions.deleteSessionResource({
              session_id: sessionId,
              resource_id: resourceId,
              anthropicBeta: MANAGED_AGENTS_BETA,
            }),
          )
          .pipe(
            Effect.asVoid,
            Effect.catchTag("NotFound", () => Effect.void),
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
