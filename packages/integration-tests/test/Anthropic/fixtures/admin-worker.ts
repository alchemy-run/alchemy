import * as Anthropic from "@alchemy.run/anthropic";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Output from "alchemy/Output";
import { Random } from "alchemy/Random";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";

/** The secret a caller must present: this Worker holds the admin key. */
export const AdminWorkerToken = Random("AdminWorkerToken", { bytes: 32 });

const BindingsLive = Layer.mergeAll(
  Anthropic.CreateWorkspaceHttp,
  Anthropic.ReadAnalyticsHttp,
  Anthropic.ReadOrganizationHttp,
  Anthropic.ReadPluginsHttp,
  Anthropic.ReadUsageHttp,
  Anthropic.UpdateApiKeyHttp,
);

/**
 * A Worker holding the organization's Admin API key. Every route needs the
 * stack's own random token as a bearer, and none takes an id or a value
 * from the request that it then writes.
 */
export default class AnthropicAdminWorker extends Cloudflare.Worker<AnthropicAdminWorker>()(
  "AnthropicAdminWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const organization = yield* Anthropic.ReadOrganization();
    const usage = yield* Anthropic.ReadUsage();
    const analytics = yield* Anthropic.ReadAnalytics();
    const plugins = yield* Anthropic.ReadPlugins();
    const updateApiKey = yield* Anthropic.UpdateApiKey();
    const workspaces = yield* Anthropic.CreateWorkspace();
    const token = yield* Output.named(
      (yield* AdminWorkerToken).text,
      "ADMIN_WORKER_TOKEN",
    ).asEffect();

    const standing = (name: string) =>
      organization.workspaces({ include_default: false }).pipe(
        Stream.filter((workspace) => workspace.name === name && workspace.archived_at === null),
        Stream.runHead,
        Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
      );

    /** How a read ended: how many items it gave, or the error's tag. */
    const outcome = <A, E extends { readonly _tag: string }>(
      stream: Stream.Stream<A, E, RuntimeContext>,
    ) =>
      stream.pipe(
        Stream.take(2),
        Stream.runCollect,
        Effect.map(() => "listed"),
        Effect.catch((error) => Effect.succeed(error._tag)),
      );
    const answered = <A, E extends { readonly _tag: string }>(
      effect: Effect.Effect<A, E, RuntimeContext>,
    ) =>
      effect.pipe(
        Effect.map(() => "answered"),
        Effect.catch((error) => Effect.succeed(error._tag)),
      );

    const routes: Record<string, (url: URL) => Effect.Effect<unknown, unknown, RuntimeContext>> = {
      "/organization": (url) =>
        Effect.gen(function* () {
          const info = yield* organization.get();
          const users = Array.from(yield* organization.users().pipe(Stream.runCollect));
          const first = users[0];
          const user = first === undefined ? undefined : yield* organization.user(first.id);
          const missingUser = yield* organization.user("user_011CZkZDLs7fYzm1hXNPeRjv");
          const all = Array.from(
            yield* organization.workspaces({ include_default: false }).pipe(Stream.runCollect),
          );
          const workspace = yield* standing(url.searchParams.get("workspace") ?? "");
          const members =
            workspace === undefined
              ? []
              : Array.from(
                  yield* organization.workspaceMembers(workspace.id).pipe(Stream.runCollect),
                );
          const keys = Array.from(
            yield* organization.apiKeys({ status: "active" }).pipe(Stream.runCollect),
          );
          const key = keys[0] === undefined ? undefined : yield* organization.apiKey(keys[0].id);
          const missingKey = yield* organization.apiKey("apikey_011CZkZDLs7fYzm1hXNPeRjv");
          const invites = Array.from(yield* organization.invites().pipe(Stream.runCollect));
          const batch = Array.from(
            yield* organization.rateLimits({ group_type: "batch" }).pipe(Stream.runCollect),
          );
          const workspaceLimits =
            workspace === undefined
              ? []
              : Array.from(
                  yield* organization.workspaceRateLimits(workspace.id).pipe(Stream.runCollect),
                );
          // A key with `api:admin` alone may not read the role catalogue.
          const roleCatalogue = yield* organization.roles().pipe(
            Stream.runCollect,
            Effect.map((found) => `listed:${Array.from(found).length}`),
            Effect.catchTag("MissingScopes", (error) => Effect.succeed(error._tag)),
          );
          return {
            roleCatalogue,
            organizationType: info.type,
            hasName: info.name.length > 0,
            users: users.length,
            roles: users.map((item) => item.role),
            userMatches: user?.id === first?.id,
            missingUser: missingUser === undefined,
            workspaces: all.map((item) => item.name),
            members: members.length,
            activeKeys: keys.length,
            keyStatus: key?.status,
            // The API never returns a key's secret, only a hint.
            keyFields: key === undefined ? [] : Object.keys(key).sort(),
            missingKey: missingKey === undefined,
            invites: invites.length,
            batchGroups: batch.map((limit) => limit.group.type),
            batchLimitTypes: batch.flatMap((limit) => limit.limits.map((value) => value.type)),
            workspaceLimits: workspaceLimits.length,
          };
        }),
      "/analytics": () =>
        Effect.gen(function* () {
          const date = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
          const starting_at = `${date}T00:00:00Z`;
          return {
            summaries: yield* outcome(analytics.summaries({ starting_date: date })),
            users: yield* outcome(analytics.users({ date })),
            chatProjects: yield* outcome(analytics.chatProjects({ date })),
            sessionProjects: yield* outcome(analytics.sessionProjects({ date })),
            connectors: yield* outcome(analytics.connectors({ date })),
            plugins: yield* outcome(analytics.plugins({ date })),
            skills: yield* outcome(analytics.skills({ date })),
            artifacts: yield* outcome(analytics.artifacts({ date })),
            usageReport: yield* outcome(analytics.usageReport({ starting_at })),
            costReport: yield* outcome(analytics.costReport({ starting_at })),
            userUsageReport: yield* outcome(analytics.userUsageReport({ starting_at })),
            userCostReport: yield* outcome(analytics.userCostReport({ starting_at })),
          };
        }),
      "/plugins": () =>
        Effect.gen(function* () {
          const missing = "plugin_011CZkZDLs7fYzm1hXNPeRjv";
          return {
            list: yield* outcome(plugins.list()),
            versions: yield* outcome(plugins.versions(missing)),
            version: yield* answered(plugins.version(missing, "1.0.0")),
            download: yield* outcome(plugins.download(missing, "1.0.0")),
            shares: yield* outcome(plugins.shares(missing)),
            marketplaces: yield* outcome(plugins.marketplaces()),
            validateRepository: yield* answered(
              plugins.validateRepository("https://github.com/anthropics/claude-code"),
            ),
            validateArchive: yield* answered(
              plugins.validateArchive(new Uint8Array([80, 75, 5, 6])),
            ),
            effectiveSpendLimits: yield* outcome(organization.effectiveSpendLimits()),
            validateExternalKey: yield* answered(
              organization.validateExternalKey("extkey_011CZkZDLs7fYzm1hXNPeRjv"),
            ),
          };
        }),
      "/usage": () =>
        Effect.gen(function* () {
          const day = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
          const messages = Array.from(
            yield* usage
              .messages({
                starting_at: `${day}T00:00:00Z`,
                bucket_width: "1d",
                group_by__: ["workspace_id", "model"],
              })
              .pipe(Stream.take(3), Stream.runCollect),
          );
          const cost = Array.from(
            yield* usage
              .cost({ starting_at: `${day}T00:00:00Z`, group_by__: ["workspace_id"] })
              .pipe(Stream.take(3), Stream.runCollect),
          );
          const claudeCode = Array.from(
            yield* usage.claudeCode(day).pipe(Stream.take(3), Stream.runCollect),
          );
          const analyticsUsage = Array.from(
            yield* usage
              .analyticsUsage({ starting_at: `${day}T00:00:00Z`, group_by__: ["model"] })
              .pipe(Stream.take(3), Stream.runCollect),
          );
          const analyticsCost = Array.from(
            yield* usage
              .analyticsCost({ starting_at: `${day}T00:00:00Z`, group_by__: ["workspace_id"] })
              .pipe(Stream.take(3), Stream.runCollect),
          );
          return {
            day,
            analyticsUsage: analyticsUsage.map((item) => item.starting_at),
            analyticsCost: analyticsCost.map((item) => item.starting_at),
            messageBuckets: messages.length,
            firstBucketStart: messages[0]?.starting_at,
            costBuckets: cost.length,
            claudeCode: claudeCode.length,
          };
        }),
      // Renames the first active key to the name it already has: the update
      // path runs, and nothing about the key changes.
      "/api-key": () =>
        Effect.gen(function* () {
          const keys = Array.from(
            yield* organization.apiKeys({ status: "active" }).pipe(Stream.runCollect),
          );
          const key = keys.sort((a, b) => a.id.localeCompare(b.id))[0];
          if (key === undefined) return { updated: false };
          const updated = yield* updateApiKey(key.id, { name: key.name });
          return {
            updated: true,
            sameName: updated.name === key.name,
            sameStatus: updated.status === key.status,
          };
        }),
      "/workspace": (url) =>
        Effect.gen(function* () {
          const workspace = yield* standing(url.searchParams.get("workspace") ?? "");
          if (workspace === undefined) return { found: false };
          const read = yield* workspaces.get(workspace.id);
          const missing = yield* workspaces.get("wrkspc_011CZkZDLs7fYzm1hXNPeRjv");
          const tagged = yield* workspaces.update(workspace.id, {
            tags: { "bindings-test": "tagged" },
          });
          const cleared = yield* workspaces.update(workspace.id, {
            tags: { "bindings-test": null },
          });
          // The standing workspace is the stack's, not one this host made.
          const mine = Array.from(yield* workspaces.list().pipe(Stream.runCollect));
          const users = Array.from(yield* organization.users().pipe(Stream.runCollect));
          const user = users
            .filter((item) => item.role !== "admin")
            .sort((a, b) => a.id.localeCompare(b.id))[0];
          let membership: Record<string, unknown> = { tested: false };
          if (user !== undefined) {
            // A membership an earlier run left behind would refuse the add.
            yield* workspaces.removeMember(workspace.id, user.id);
            const added = yield* workspaces.addMember(workspace.id, user.id, "workspace_user");
            const raised = yield* workspaces.setMemberRole(
              workspace.id,
              user.id,
              "workspace_developer",
            );
            yield* workspaces.removeMember(workspace.id, user.id);
            // Removing one who is gone succeeds.
            yield* workspaces.removeMember(workspace.id, user.id);
            const after = Array.from(
              yield* organization.workspaceMembers(workspace.id).pipe(Stream.runCollect),
            );
            membership = {
              tested: true,
              added: added.workspace_role,
              raised: raised.workspace_role,
              stillMember: after.some((member) => member.user_id === user.id),
            };
          }
          return {
            found: true,
            name: read?.name,
            missing: missing === undefined,
            tagged: tagged.tags["bindings-test"],
            cleared: cleared.tags["bindings-test"] ?? null,
            mine: mine.length,
            membership,
          };
        }),
    };

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://worker");
        if (request.headers.authorization !== `Bearer ${Redacted.value(yield* token)}`) {
          return HttpServerResponse.text("unauthorized", { status: 401 });
        }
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
