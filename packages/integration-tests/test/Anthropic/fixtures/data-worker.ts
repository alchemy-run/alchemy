import * as Anthropic from "@alchemy.run/anthropic";
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import {
  DataAgent,
  DataDeployment,
  DataEnvironment,
  DataFleet,
  DataMemory,
  DataSkill,
  DataVault,
} from "./data-resources.ts";

const BindingsLive = Layer.mergeAll(
  Anthropic.CountMessageTokensHttp,
  Anthropic.CreateDreamHttp,
  Anthropic.CreateMessageBatchHttp,
  Anthropic.CreateSessionHttp,
  Anthropic.CreateUserProfileHttp,
  Anthropic.CreateVaultHttp,
  Anthropic.PollWorkHttp,
  Anthropic.ReadAgentHttp,
  Anthropic.ReadEligibilityListsHttp,
  Anthropic.ReadFilesHttp,
  Anthropic.ReadMemoryStoreHttp,
  Anthropic.ReadModelsHttp,
  Anthropic.ReadSkillHttp,
  Anthropic.ReadWriteFilesHttp,
  Anthropic.RunDeploymentHttp,
  Anthropic.WriteFilesHttp,
  Anthropic.WriteMemoryStoreHttp,
  Anthropic.WriteVaultHttp,
);

const bytes = (chunks: Iterable<Uint8Array>) => {
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  return total;
};

export default class AnthropicDataWorker extends Cloudflare.Worker<AnthropicDataWorker>()(
  "AnthropicDataWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const countTokens = yield* Anthropic.CountMessageTokens();
    const batches = yield* Anthropic.CreateMessageBatch();
    const dreams = yield* Anthropic.CreateDream();
    const models = yield* Anthropic.ReadModels();
    const reader = yield* Anthropic.ReadFiles();
    const writer = yield* Anthropic.WriteFiles();
    const files = yield* Anthropic.ReadWriteFiles();
    const profiles = yield* Anthropic.CreateUserProfile();
    const eligibility = yield* Anthropic.ReadEligibilityLists();
    const vaults = yield* Anthropic.CreateVault();
    const credentials = yield* Anthropic.WriteVault(DataVault);
    const agent = yield* Anthropic.ReadAgent(DataAgent);
    const skill = yield* Anthropic.ReadSkill(DataSkill);
    const memory = yield* Anthropic.ReadMemoryStore(DataMemory);
    const memoryWriter = yield* Anthropic.WriteMemoryStore(DataMemory);
    const dataDeployment = yield* DataDeployment;
    const deployment = yield* Anthropic.RunDeployment(dataDeployment);
    // The key is made in the Console only; a run without one binds none.
    const queue = yield* Anthropic.PollWork(DataFleet, {
      environmentKey: Config.Redacted("ANTHROPIC_TEST_ENVIRONMENT_KEY").pipe(
        Config.withDefault(Redacted.make("")),
      ),
    });
    const sessions = yield* Anthropic.CreateSession(DataAgent, DataEnvironment);
    const fleetSessions = yield* Anthropic.CreateSession(DataAgent, DataFleet);

    const routes: Record<string, (url: URL) => Effect.Effect<unknown, unknown, RuntimeContext>> = {
      "/tokens": () =>
        countTokens({
          model: "claude-haiku-4-5",
          system: "Reply with one word.",
          messages: [{ role: "user", content: "Say pong." }],
        }),
      "/dream": (url) =>
        Effect.gen(function* () {
          const storeId = url.searchParams.get("store") ?? "";
          // Dreams are a research preview: an organization outside it gets 404.
          const created = yield* dreams
            .create({
              model: "claude-haiku-4-5",
              inputs: [{ type: "memory_store", memory_store_id: storeId }],
            })
            .pipe(Effect.catchTag("NotFound", () => Effect.undefined));
          if (created === undefined) return { enrolled: false };
          const read = yield* dreams.get(created.id);
          const listed = yield* dreams.list().pipe(Stream.take(20), Stream.runCollect);
          const cancelled = yield* dreams.cancel(created.id);
          const archived = yield* dreams.archive(created.id);
          return {
            enrolled: true,
            id: created.id,
            status: read?.status,
            listed: Array.from(listed).some((dream) => dream.id === created.id),
            cancelledStatus: cancelled.status,
            archivedAt: archived.archived_at,
          };
        }),
      "/models": () =>
        Effect.gen(function* () {
          const model = yield* models.get("claude-haiku-4-5");
          const missing = yield* models.get("claude-does-not-exist-0");
          const listed = yield* models.list({ lifecycle: ["active"] }).pipe(Stream.runCollect);
          return {
            id: model?.id,
            maxInputTokens: model?.max_input_tokens,
            missing: missing === undefined,
            listed: Array.from(listed).map((item) => item.id),
          };
        }),
      "/files": () =>
        Effect.gen(function* () {
          const uploaded = yield* writer.upload({
            file: new File(["id,total\n1,42\n"], "data-bindings.csv", { type: "text/csv" }),
            expiresInSeconds: 3600,
          });
          const read = yield* reader.get(uploaded.id);
          const listed = yield* files.list().pipe(Stream.runCollect);
          // A file you uploaded cannot be downloaded: only tool outputs can.
          const download = yield* reader.download(uploaded.id).pipe(
            Stream.runCollect,
            Effect.map((chunks) => `bytes:${bytes(chunks)}`),
            Effect.catchTag("BadRequest", (error) => Effect.succeed(`refused:${error.message}`)),
          );
          yield* files.delete(uploaded.id);
          // Deleting one that is gone succeeds.
          yield* writer.delete(uploaded.id);
          const gone = yield* files.get(uploaded.id);
          return {
            id: uploaded.id,
            filename: read?.filename,
            mimeType: read?.mime_type,
            sizeBytes: read?.size_bytes,
            expiresAt: read?.expires_at ?? null,
            listed: Array.from(listed).some((file) => file.id === uploaded.id),
            download,
            gone: gone === undefined,
          };
        }),
      "/batch/create": () =>
        Effect.gen(function* () {
          const batch = yield* batches.create([
            {
              custom_id: "ping",
              params: {
                model: "claude-haiku-4-5",
                max_tokens: 16,
                system: "Reply with exactly the word the user asks for, and nothing else.",
                messages: [{ role: "user", content: "Say pong." }],
              },
            },
          ]);
          const listed = yield* batches.list().pipe(Stream.take(20), Stream.runCollect);
          return {
            id: batch.id,
            status: batch.processing_status,
            listed: Array.from(listed).some((item) => item.id === batch.id),
          };
        }),
      "/batch/results": (url) =>
        Effect.gen(function* () {
          const id = url.searchParams.get("id") ?? "";
          const batch = yield* batches.get(id);
          if (batch?.processing_status !== "ended") return { status: batch?.processing_status };
          const results = yield* batches.results(id).pipe(Stream.runCollect);
          return {
            status: batch.processing_status,
            results: Array.from(results).map((line) => ({
              customId: line.custom_id,
              type: line.result.type,
              text:
                line.result.type === "succeeded"
                  ? line.result.message.content.flatMap((block) =>
                      "text" in block && typeof block.text === "string" ? [block.text] : [],
                    )
                  : [],
            })),
          };
        }),
      "/batch/cancel": () =>
        Effect.gen(function* () {
          const batch = yield* batches.create([
            {
              custom_id: "cancelled",
              params: {
                model: "claude-haiku-4-5",
                max_tokens: 16,
                messages: [{ role: "user", content: "Say pong." }],
              },
            },
          ]);
          const cancelled = yield* batches.cancel(batch.id);
          return { id: batch.id, cancelInitiatedAt: cancelled.cancel_initiated_at };
        }),
      "/batch/delete": (url) =>
        Effect.gen(function* () {
          const id = url.searchParams.get("id") ?? "";
          const batch = yield* batches.get(id);
          if (batch?.processing_status !== "ended") return { status: batch?.processing_status };
          yield* batches.delete(id);
          // Deleting one that is gone succeeds.
          yield* batches.delete(id);
          return { status: "ended", gone: (yield* batches.get(id)) === undefined };
        }),
      "/profiles": (url) =>
        Effect.gen(function* () {
          const reference = url.searchParams.get("ref") ?? "data-bindings";
          // A run that died before its delete left a profile behind.
          yield* profiles.list().pipe(
            Stream.filter((profile) => profile.external_user_details.reference_id === reference),
            Stream.runForEach((profile) => profiles.delete(profile.id)),
          );
          const created = yield* profiles.create({
            name: "Data bindings",
            external_user_details: { reference_id: reference, entity_type: "business" },
            metadata: { purpose: "bindings-test" },
          });
          const updated = yield* profiles.update(created.id, { name: "Data bindings renamed" });
          const read = yield* profiles.get(created.id);
          const listed = yield* profiles.list().pipe(Stream.runCollect);
          const actionUrl = yield* profiles.actionUrl(created.id, { type: "enroll_end_user" }).pipe(
            Effect.map((action) => `url:${new URL(action.url).protocol}`),
            // The enrolment page exists only for organizations in a program
            // that asks end users to verify; this one answers 404.
            Effect.catchTag("NotFound", (error) => Effect.succeed(`NotFound:${error.message}`)),
          );
          yield* profiles.delete(created.id);
          // Deleting one that is gone succeeds.
          yield* profiles.delete(created.id);
          return {
            id: created.id,
            accessType: created.access_type,
            enforcementStatus: created.enforcement_status,
            name: updated.name,
            referenceId: read?.external_user_details.reference_id,
            entityType: read?.external_user_details.entity_type,
            metadata: read?.metadata,
            listed: Array.from(listed).some((profile) => profile.id === created.id),
            actionUrl,
            gone: (yield* profiles.get(created.id)) === undefined,
          };
        }),
      "/eligibility": () =>
        Effect.gen(function* () {
          const missing = "elist_011CZkZDLs7fYzm1hXNPeRjv";
          const tag = (error: { readonly _tag: string }) => Effect.succeed(error._tag);
          return {
            list: yield* eligibility.list("usage_policy").pipe(
              Stream.take(1),
              Stream.runCollect,
              Effect.map(() => "listed"),
              Effect.catch(tag),
            ),
            get: yield* eligibility.get(missing).pipe(
              Effect.map((found) => (found === undefined ? "missing" : "found")),
              Effect.catch(tag),
            ),
            download: yield* eligibility.download(missing).pipe(
              Stream.runCollect,
              Effect.map(() => "downloaded"),
              Effect.catch(tag),
            ),
          };
        }),
      "/vaults": () =>
        Effect.gen(function* () {
          // Vaults a run that died before its delete left behind.
          yield* vaults.list().pipe(Stream.runForEach((vault) => vaults.delete(vault.id)));
          const created = yield* vaults.create({
            display_name: "Data bindings user",
            metadata: { external_user_id: "usr_data_bindings" },
          });
          const renamed = yield* vaults.update(created.id, { display_name: "Renamed user" });
          const credential = yield* vaults.credentials(created.id).create({
            display_name: "Example",
            auth: {
              type: "static_bearer",
              mcp_server_url: "https://mcp.example.com/mcp",
              token: Redacted.make("data-bindings-token"),
            },
          });
          const listed = yield* vaults.list().pipe(Stream.runCollect);
          const archived = yield* vaults.archive(created.id);
          yield* vaults.delete(created.id);
          // Deleting one that is gone succeeds.
          yield* vaults.delete(created.id);
          return {
            id: created.id,
            metadata: created.metadata,
            name: renamed.display_name,
            credentialId: credential.id,
            listed: Array.from(listed).map((vault) => vault.id),
            archivedAt: archived.archived_at,
            gone: (yield* vaults.get(created.id)) === undefined,
          };
        }),
      "/credentials": () =>
        Effect.gen(function* () {
          // Credentials a run that died before its delete left behind.
          yield* credentials
            .list()
            .pipe(Stream.runForEach((credential) => credentials.delete(credential.id)));
          const created = yield* credentials.create({
            display_name: "Example",
            metadata: { purpose: "bindings-test" },
            auth: {
              type: "static_bearer",
              mcp_server_url: "https://mcp.example.com/mcp",
              token: Redacted.make("data-bindings-token"),
            },
          });
          const updated = yield* credentials.update(created.id, {
            display_name: "Example rotated",
            auth: { type: "static_bearer", token: Redacted.make("data-bindings-token-2") },
          });
          const read = yield* credentials.get(created.id);
          const listed = yield* credentials.list().pipe(Stream.runCollect);
          const validation = yield* credentials.validate(created.id).pipe(
            Effect.map((result) => JSON.stringify(result)),
            // Only `mcp_oauth` credentials have anything to validate.
            Effect.catchTag("CredentialNotValidatable", (error) => Effect.succeed(error._tag)),
          );
          const archived = yield* credentials.archive(created.id);
          yield* credentials.delete(created.id);
          // Deleting one that is gone succeeds.
          yield* credentials.delete(created.id);
          return {
            id: created.id,
            vaultId: created.vault_id,
            name: updated.display_name,
            metadata: read?.metadata,
            listed: Array.from(listed).map((credential) => credential.id),
            validation,
            archivedAt: archived.archived_at,
            gone: (yield* credentials.get(created.id)) === undefined,
          };
        }),
      "/agent": () =>
        Effect.gen(function* () {
          const latest = yield* agent.get();
          const first = yield* agent.get(1);
          const versions = yield* agent.versions().pipe(Stream.runCollect);
          return {
            id: latest.id,
            version: latest.version,
            firstVersion: first.version,
            versions: Array.from(versions).map((item) => item.version),
          };
        }),
      "/skill": () =>
        Effect.gen(function* () {
          const read = yield* skill.get();
          const versions = yield* skill.versions().pipe(Stream.runCollect);
          const version = yield* skill.version(read.latest_version_id);
          const missing = yield* skill.version("skver_011CZkZDLs7fYzm1hXNPeRjv");
          const downloaded = yield* skill
            .download(read.latest_version_id)
            .pipe(Stream.runCollect, Effect.map(bytes));
          return {
            id: read.id,
            latest: read.latest_version_id,
            versions: Array.from(versions).map((item) => item.id),
            name: version?.name,
            missing: missing === undefined,
            downloaded,
          };
        }),
      "/memory-versions": (url) =>
        Effect.gen(function* () {
          const path = `/${url.searchParams.get("run") ?? "run"}/secret.md`;
          const created = yield* memoryWriter.put(path, "the secret");
          yield* memoryWriter.put(path, "nothing to see");
          const versions = yield* memory
            .versions({ memoryId: created.memoryId })
            .pipe(Stream.runCollect);
          const all = Array.from(versions);
          const original = all.find((version) => version.operation === "created");
          const read = original === undefined ? undefined : yield* memory.version(original.id);
          const redacted =
            original === undefined ? undefined : yield* memoryWriter.redactVersion(original.id);
          const missing = yield* memory.version("memver_011CZkZDLs7fYzm1hXNPeRjv");
          yield* memoryWriter.delete(path);
          return {
            operations: all.map((version) => version.operation).sort(),
            originalContent: read?.content,
            redactedAt: redacted?.redacted_at ?? null,
            redactedContent: redacted?.content ?? null,
            missing: missing === undefined,
          };
        }),
      "/deployment/run": () =>
        Effect.gen(function* () {
          const run = yield* deployment.run();
          return { id: run.id, deploymentId: run.deployment_id, sessionId: run.session_id };
        }),
      "/deployment/runs": (url) =>
        Effect.gen(function* () {
          const id = url.searchParams.get("id") ?? "";
          const run = yield* deployment.get(id);
          const listed = yield* deployment.list().pipe(Stream.runCollect);
          const failed = yield* deployment.list({ has_error: true }).pipe(Stream.runCollect);
          const missing = yield* deployment.get("drun_011CZkZDLs7fYzm1hXNPeRjv");
          // The run's session is this stack's to clean up.
          if (run?.session_id) yield* sessions.delete(run.session_id);
          return {
            sessionId: run?.session_id ?? null,
            error: run?.error ?? null,
            listed: Array.from(listed).map((item) => item.id),
            failed: Array.from(failed).length,
            missing: missing === undefined,
          };
        }),
      "/work": () =>
        Effect.gen(function* () {
          const before = yield* queue.stats();
          const session = yield* fleetSessions.create({
            title: "data-bindings work",
            initial_events: [
              { type: "user.message", content: [{ type: "text", text: "Say pong." }] },
            ],
          });
          const queued = yield* queue.stats().pipe(
            Effect.repeat({
              schedule: Schedule.spaced("1 second"),
              until: (stats) => stats.depth > before.depth,
              times: 10,
            }),
          );
          // With no environment key bound, the worker endpoints refuse.
          const refused = (
            effect: Effect.Effect<unknown, { readonly _tag: string }, RuntimeContext>,
          ) =>
            effect.pipe(
              Effect.as("accepted"),
              Effect.catch((error) => Effect.succeed(error._tag)),
            );
          const poll = yield* refused(queue.poll({ workerId: "data-bindings" }));
          const list = yield* refused(queue.list().pipe(Stream.runCollect));
          const missing = yield* queue.get("work_011CZkZDLs7fYzm1hXNPeRjv");
          yield* fleetSessions.delete(session.id);
          return {
            depthBefore: before.depth,
            depthQueued: queued.depth,
            workersPolling: queued.workers_polling,
            poll,
            list,
            missing: missing === undefined,
          };
        }),
      "/work/run": () =>
        Effect.gen(function* () {
          const session = yield* fleetSessions.create({
            title: "data-bindings work",
            initial_events: [
              { type: "user.message", content: [{ type: "text", text: "Say pong." }] },
            ],
          });
          const work = yield* queue.poll({ blockMs: 5000, workerId: "data-bindings" });
          if (work === undefined) {
            yield* fleetSessions.delete(session.id);
            return { polled: false };
          }
          const acknowledged = yield* queue.acknowledge(work.id);
          const heartbeat = yield* queue.heartbeat(work.id, { desiredTtlSeconds: 60 });
          const tagged = yield* queue.update(work.id, { worker: "data-bindings" });
          const read = yield* queue.get(work.id);
          const listed = yield* queue.list().pipe(Stream.runCollect);
          const stopped = yield* queue.stop(work.id, { force: true });
          yield* fleetSessions.delete(session.id);
          return {
            polled: true,
            dataType: work.data.type,
            acknowledgedAt: acknowledged.acknowledged_at,
            leaseExtended: heartbeat.lease_extended,
            metadata: tagged.metadata,
            state: read?.state,
            listed: Array.from(listed).some((item) => item.id === work.id),
            stopState: stopped.state,
          };
        }),
      "/session-extras": () =>
        Effect.gen(function* () {
          const file = yield* writer.upload({
            file: new File(["id,total\n1,42\n"], "session-extras.csv", { type: "text/csv" }),
            expiresInSeconds: 3600,
          });
          const session = yield* sessions
            .create({ title: "data-bindings extras" })
            .pipe(Effect.onError(() => Effect.ignore(writer.delete(file.id))));
          // Whatever a step below answers, the session and the file go.
          return yield* Effect.gen(function* () {
            const updated = yield* sessions.update(session.id, {
              title: "data-bindings renamed",
              metadata: { purpose: "extras" },
            });
            const resource = yield* sessions.addResource(session.id, {
              type: "file",
              file_id: file.id,
              mount_path: "/workspace/extras.csv",
            });
            const read = yield* sessions.resource(session.id, resource.id);
            const resources = yield* sessions.resources(session.id).pipe(Stream.runCollect);
            yield* sessions.removeResource(session.id, resource.id);
            // Removing one that is gone succeeds.
            yield* sessions.removeResource(session.id, resource.id);
            const after = yield* sessions.resources(session.id).pipe(Stream.runCollect);
            const threads = yield* sessions.threads(session.id).pipe(Stream.runCollect);
            const first = Array.from(threads)[0];
            const thread =
              first === undefined ? undefined : yield* sessions.thread(session.id, first.id);
            const threadEvents =
              first === undefined
                ? []
                : Array.from(
                    yield* sessions.threadEvents(session.id, first.id).pipe(Stream.runCollect),
                  );
            const missingThread = yield* sessions.thread(
              session.id,
              "sthr_011CZkZDLs7fYzm1hXNPeRjv",
            );
            return {
              title: updated.title,
              metadata: updated.metadata,
              resourceType: resource.type,
              readType: read?.type,
              resources: Array.from(resources).length,
              after: Array.from(after).length,
              threads: Array.from(threads).length,
              threadStatus: thread?.status ?? null,
              threadEvents: threadEvents.length,
              missingThread: missingThread === undefined,
            };
          }).pipe(
            Effect.ensuring(
              Effect.ignore(Effect.andThen(sessions.delete(session.id), writer.delete(file.id))),
            ),
          );
        }),
    };

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://worker");
        const route = routes[url.pathname];
        if (route === undefined) return HttpServerResponse.text("ok");
        return yield* route(url).pipe(
          Effect.flatMap((body) => HttpServerResponse.json(body)),
          Effect.catchCause((cause) =>
            HttpServerResponse.json({ detail: String(cause) }, { status: 500 }),
          ),
        );
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(BindingsLive)),
) {}
