import { Query } from "@distilled.cloud/core/query";
import { Fly as FlyGraphQL } from "@distilled.cloud/fly-io/GraphQL";
import type { App as FlyApp } from "@distilled.cloud/fly-io/machines";
import * as machines from "@distilled.cloud/fly-io/machines";
import * as Retry from "@distilled.cloud/fly-io/Retry";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import { Resource, type ResourceBinding } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import { resolveOrgSlug } from "./Environment.ts";
import type { MachineService } from "./Machine.ts";
import {
  createFlyAppName,
  FLY_APP_NAME_MAX_LENGTH,
  isAlchemyOwnedMetadata,
  matchesAlchemyPhysicalName,
  sanitizeFlyAppName,
} from "./Metadata.ts";
import { findPortConflict, portsOfProps, withBindingPort } from "./ports.ts";
import type { Providers } from "./Providers.ts";
import { DEFAULT_BINDING_PORT } from "./rpc.ts";

export class AppDeletionAmbiguous extends Data.TaggedError("Fly.AppDeletionAmbiguous")<{
  appName: string;
  evidence: string;
}> {
  get message() {
    return `Deletion of ${this.appName} is uncertain (${this.evidence}); reconcile the App before retrying or recreating its name. Machine leases cannot fence App deletion.`;
  }
}

export interface AppProps {
  /**
   * Fly App name. Globally unique, DNS-compatible (lowercase letters,
   * digits, hyphens), must start with a letter, max 63 characters. If
   * omitted, a unique name is generated from the stack, stage and logical
   * ID. Changing it replaces the App.
   */
  name?: string;
  /**
   * Organization slug. Defaults to the current token's org
   * (`getCurrentToken`). Changing it replaces the App.
   */
  orgSlug?: string;
  /**
   * Isolated network name. Immutable after create — changing it replaces
   * the App.
   */
  network?: string;
  /**
   * Enable `*.{name}.fly.dev` subdomains. Create-only; ignored on update
   * (Fly has no App update API).
   */
  enableSubdomains?: boolean;
}

export type App = Resource<
  "Fly.App",
  AppProps,
  {
    /** Fly App id. */
    appId: string;
    /** Physical Fly App name. */
    appName: string;
    /** Fly internal numeric id, if the API returned one. */
    internalNumericId: number | undefined;
    /** Isolated network name, if set. */
    network: string | undefined;
    /** Observed status (e.g. `deployed`, `pending`). */
    status: string | undefined;
    /** Organization slug. */
    orgSlug: string | undefined;
    /** Observed machine count. */
    machineCount: number | undefined;
    /** Observed volume count. */
    volumeCount: number | undefined;
    /** Public `https://{appName}.fly.dev` URL. */
    url: string;
  },
  AppBinding,
  Providers,
  AppLookup
>;

/**
 * Props for {@link App.lookup}: find an App this stack doesn't manage by
 * its name.
 */
export interface AppLookup {
  /** Fly App name. */
  name: string;
}

/**
 * Binding contract accepted by {@link App}. Each {@link Service} placed in
 * the App (`app` prop) reports the ports it publishes, so the App can
 * reject two Services on the same port before either one is deployed.
 */
export interface AppBinding {
  /** Logical id of the Service. */
  service: string;
  /** The Service's `services` prop; `undefined` for the default ports. */
  services: MachineService[] | undefined;
  /** The Service's `bindingPort` prop. */
  bindingPort: number | undefined;
}

/**
 * A Fly.App is a global namespace in your account. It contains Machines,
 * Secrets, IPs, and certificates. A {@link Service} creates its own App,
 * so declare an App yourself for {@link Machine}s, or to group Services
 * that share Secrets or a custom domain (the Service `app` prop).
 *
 * @see https://fly.io/docs/machines/api/apps-resource/
 *
 * ### Create an App
 * Alchemy generates a unique name unless you pass one. `url` is
 * `https://{appName}.fly.dev`. Nothing answers there until a
 * {@link Machine} (or a Service with `app`) publishes a proxy service and
 * the App has an {@link IpAssignment}.
 *
 * **Example:** Generated name
 * ```typescript
 * const site = yield* Fly.App("Site");
 * ```
 *
 * :::note
 * Prefer omitting `name` in tests and CI so names stay unique and
 * reclaimable.
 * :::
 *
 * ### A stable hostname
 * Pass `name` when you need a stable `fly.dev` hostname.
 *
 * **Example:** Explicit name
 * ```typescript
 * const site = yield* Fly.App("Site", {
 *   name: "my-site",
 * });
 * ```
 *
 * :::caution[Changing `name` replaces the App]
 * Fly cannot have two Apps with the same name. Alchemy deletes the
 * old App first, then creates the new one.
 * :::
 *
 * ### Organization
 * Org defaults to the current token. Pass `orgSlug` to pin it.
 *
 * **Example:** Pin an org
 * ```typescript
 * const site = yield* Fly.App("Site", {
 *   name: "my-site",
 *   orgSlug: "my-org",
 * });
 * ```
 *
 * :::caution[Changing `orgSlug` replaces the App]
 * The App is created in the new org. The old App is deleted.
 * :::
 *
 * ### Subdomains
 * `enableSubdomains: true` turns on `*.{appName}.fly.dev`.
 *
 * **Example:** Enable subdomains
 * ```typescript
 * const site = yield* Fly.App("Site", {
 *   name: "my-site",
 *   enableSubdomains: true,
 * });
 * ```
 *
 * :::note[Create-only]
 * Flipping `enableSubdomains` later is ignored.
 * :::
 *
 * ### Isolated network
 * `network` is an optional 6PN name.
 *
 * **Example:** Custom network
 * ```typescript
 * const site = yield* Fly.App("Site", {
 *   name: "my-site",
 *   network: "private",
 * });
 * ```
 *
 * :::caution[Changing `network` replaces the App]
 * The App is recreated on the new network.
 * :::
 *
 * ### Module-scope declarations
 * Declare the App once. Pass it into every child. Resource-valued props
 * accept the resource or an Effect producing it. Do not unwrap it just
 * to pass it along.
 *
 * **Example:** Module-scope App
 * ```typescript
 * // src/app.ts
 * import * as Fly from "@alchemy.run/fly";
 *
 * export const Site = Fly.App("Site");
 * ```
 *
 * ### Looking up an existing App
 * `App.lookup` references an App Alchemy doesn't manage (created with
 * `fly launch` or by another stack). It is read during plan/deploy, never
 * created, updated or deleted, and works anywhere a declared App does.
 *
 * **Example:** Reference an existing App
 * ```typescript
 * const site = Fly.App.lookup({ name: "my-site" });
 * const db = yield* Fly.Secret("DatabaseUrl", {
 *   app: site,
 *   value: Redacted.make("postgres://…"),
 * });
 * ```
 *
 * @resource
 * @product App
 */
export const App = Resource<App>("Fly.App");

export class AppNotCreated extends Data.TaggedError("Fly.AppNotCreated")<{
  resourceName: string;
  /** Fly's rejection of the create request, when there was one. */
  reason?: string;
}> {
  get message() {
    return `Fly App ${this.resourceName} was not created${this.reason ? `: ${this.reason}` : ""}`;
  }
}

const toAttrs = (
  app: FlyApp,
  fallbackName?: string,
  fallbackOrgSlug?: string,
): App["Attributes"] => {
  const appName = app.name ?? fallbackName ?? "";
  return {
    appId: app.id ?? appName,
    appName,
    internalNumericId: app.internal_numeric_id,
    network: app.network,
    status: app.status,
    orgSlug: app.organization?.slug ?? fallbackOrgSlug,
    machineCount: app.machine_count,
    volumeCount: app.volume_count,
    url: `https://${appName}.fly.dev`,
  };
};

const resolveAppName = (id: string, name: string | undefined, existing?: string) =>
  Effect.gen(function* () {
    if (name !== undefined) return sanitizeFlyAppName(name, FLY_APP_NAME_MAX_LENGTH);
    if (existing !== undefined) return existing;
    return yield* createFlyAppName(id);
  });

type GraphQLApp = {
  readonly internalId: string;
  readonly internalNumericId: number;
  readonly name: string;
  readonly network: string | null;
  readonly status: string;
};

const getAppFromGraphQL = (appName: string) =>
  // Select only App-scoped fields: querying `organization` fails with
  // FlyUnauthorized under an App-restricted macaroon token.
  Query.fn(() =>
    FlyGraphQL.app({ name: appName }).pipe(
      Query.map((found) => ({
        internalId: found.internalId,
        internalNumericId: found.internalNumericId,
        name: found.name,
        network: found.network,
        status: found.status,
      })),
    ),
  )().pipe(
    Effect.map((app) => (app && app.internalId ? app : undefined)),
    Effect.catchTag("FlyNotFound", () => Effect.undefined),
  );

const appExistsInGraphQL = (appName: string) =>
  Query.fn(() => FlyGraphQL.app({ name: appName }).pipe(Query.map((found) => found.id)))().pipe(
    Effect.map((id) => Boolean(id)),
    Effect.catchTag("FlyNotFound", () => Effect.succeed(false)),
  );

const toAppStatus = (status: string): FlyApp["status"] => {
  switch (status.toLowerCase()) {
    case "pending":
      return "pending";
    case "deployed":
      return "deployed";
    case "suspended":
      return "suspended";
    default:
      return undefined;
  }
};

const graphQLAppToFlyApp = (gql: GraphQLApp): FlyApp => ({
  id: gql.internalId,
  name: gql.name,
  internal_numeric_id: gql.internalNumericId,
  network: gql.network || "default",
  status: toAppStatus(gql.status),
});

const matchesGraphQLApp = (app: FlyApp, gql: GraphQLApp) =>
  (app.id !== undefined || app.internal_numeric_id !== undefined) &&
  (app.id === undefined || app.id === gql.internalId) &&
  (app.internal_numeric_id === undefined || app.internal_numeric_id === gql.internalNumericId);

const pickAuthoritativeApp = (gql: GraphQLApp, app: FlyApp | undefined): FlyApp =>
  app !== undefined && matchesGraphQLApp(app, gql) ? app : graphQLAppToFlyApp(gql);

/**
 * The App named `appName`, or `undefined` when there is none. Checks Fly's
 * GraphQL API first so missing or deleted Apps resolve quickly instead of
 * hitting the Machines API's slow 404 or stale `pending` ghost response, then
 * loads the full App payload from the Machines API when present. If Machines
 * still serves a stale ghost with a different `id` or `internal_numeric_id`,
 * falls back to the authoritative GraphQL fields.
 */
export const getAppByName = (appName: string) =>
  getAppFromGraphQL(appName).pipe(
    Effect.flatMap((gql) =>
      gql === undefined
        ? Effect.undefined
        : machines.getApp({ app_name: appName }).pipe(
            Effect.catchTag("NotFound", () => Effect.undefined),
            Effect.map((app) => pickAuthoritativeApp(gql, app)),
          ),
    ),
  );

const hasAlchemyMachines = (appName: string) =>
  machines.listMachines({ app_name: appName }).pipe(
    Effect.map((machines) =>
      machines.some((machine) => isAlchemyOwnedMetadata(machine.config?.metadata)),
    ),
    Effect.catchTag(["NotFound", "Forbidden"], () => Effect.succeed(false)),
  );

const hasAlchemyNamed = (names: Array<string | undefined>) =>
  names.some((name) => matchesAlchemyPhysicalName(name));

const hasAlchemyVolumes = (appName: string) =>
  machines.listVolumes({ app_name: appName }).pipe(
    Effect.map((volumes) => hasAlchemyNamed(volumes.map((volume) => volume.name))),
    Effect.catchTag(["NotFound", "Forbidden"], () => Effect.succeed(false)),
  );

const hasAlchemySecrets = (appName: string) =>
  machines.listSecrets({ app_name: appName }).pipe(
    Effect.map((res) => hasAlchemyNamed((res.secrets ?? []).map((secret) => secret.name))),
    Effect.catchTag(["NotFound", "Forbidden"], () => Effect.succeed(false)),
  );

const hasAlchemySecretKeys = (appName: string) =>
  machines.listSecretKeys({ app_name: appName }).pipe(
    Effect.map((res) => hasAlchemyNamed((res.secret_keys ?? []).map((key) => key.name))),
    Effect.catchTag(["NotFound", "Forbidden"], () => Effect.succeed(false)),
  );

const isOwnedApp = (app: FlyApp) =>
  Effect.gen(function* () {
    if (matchesAlchemyPhysicalName(app.name)) return true;
    const appName = app.name;
    if (appName === undefined || appName.length === 0) return false;
    const flags = yield* Effect.all(
      [
        hasAlchemyMachines(appName),
        hasAlchemyVolumes(appName),
        hasAlchemySecrets(appName),
        hasAlchemySecretKeys(appName),
      ],
      { concurrency: 4 },
    );
    return flags.some(Boolean);
  });

/**
 * Apps in the current token's org that Alchemy owns. Used by {@link App}
 * `list()` and by child resources (Machine / Volume / Secret) so nuke
 * never enumerates the whole org unfiltered.
 */
export const listOwnedApps = Effect.fn(function* () {
  const orgSlug = yield* resolveOrgSlug();
  const { apps } = yield* machines.listApps({ org_slug: orgSlug });
  const flagged = yield* Effect.forEach(
    apps ?? [],
    (app) => isOwnedApp(app).pipe(Effect.map((owned) => (owned ? toAttrs(app) : undefined))),
    { concurrency: 8 },
  );
  return flagged.filter((attrs) => attrs !== undefined);
});

/**
 * Observe an App by name and create it when missing. Shared by
 * {@link App} and by Services that own their App.
 */
export const ensureApp = Effect.fn(function* (input: {
  name: string;
  orgSlug?: string;
  network?: string;
  enableSubdomains?: boolean;
  /** Physical name from a previous reconcile, observed first. */
  previousName?: string;
}) {
  let current: FlyApp | undefined;
  if (input.previousName !== undefined) {
    current = yield* getAppByName(input.previousName);
    if (current === undefined && input.previousName !== input.name) {
      current = yield* getAppByName(input.name);
    }
  }
  if (current === undefined) {
    const orgSlug = input.orgSlug ?? (yield* resolveOrgSlug());
    const withFallbackOrg = (app: FlyApp) =>
      app.organization?.slug !== undefined
        ? Effect.succeed(app)
        : (orgSlug === "personal"
            ? resolveOrganizationSlugs(orgSlug).pipe(Effect.map((org) => org?.rawSlug ?? org?.slug))
            : Effect.succeed(orgSlug)
          ).pipe(
            Effect.map((slug) => (slug !== undefined ? { ...app, organization: { slug } } : app)),
          );
    // Fly can return Conflict, AppNameTaken, or UnprocessableEntity even after
    // creating the App (e.g. `enable_subdomains: true` on a long name). Check
    // `getAppByName` once to adopt an existing own-org App, retry transient
    // Conflict races, and fail fast on foreign AppNameTaken or permanent
    // UnprocessableEntity validation errors.
    const create = machines
      .createApp({
        name: input.name,
        org_slug: orgSlug,
        network: input.network,
        enable_subdomains: input.enableSubdomains,
      })
      .pipe(
        Effect.map((created) => ({ created, error: undefined })),
        Effect.catchTag(["Conflict", "AppNameTaken", "UnprocessableEntity"], (error) =>
          Effect.succeed({ created: undefined, error }),
        ),
      );
    // A just-created App is observed directly on Machines rather than adding a
    // GraphQL round-trip. On Fly's live API `POST /v1/apps` returns the opaque
    // `App.id` matching `GET /v1/apps/:name` (even though the OpenAPI spec
    // description calls it the app name), so `app.id === expectedId` takes the
    // single-call fast path on fresh creates while catching stale `pending`
    // ghosts immediately and falling back to GraphQL.
    const observeCreated = (expectedId: string | undefined) =>
      machines.getApp({ app_name: input.name }).pipe(
        Effect.catchTag("NotFound", () => Effect.undefined),
        Effect.repeat({
          schedule: Schedule.min([Schedule.exponential("250 millis"), Schedule.spaced("1 second")]),
          until: (app) => app !== undefined,
          times: 6,
        }),
        Effect.flatMap((app) => {
          if (
            app !== undefined &&
            expectedId !== undefined &&
            expectedId.length > 0 &&
            app.id === expectedId
          ) {
            return Effect.succeed(app);
          }
          return getAppFromGraphQL(input.name).pipe(
            Effect.repeat({
              schedule: Schedule.min([
                Schedule.exponential("250 millis"),
                Schedule.spaced("1 second"),
              ]),
              until: (gql) => gql !== undefined,
              times: 4,
            }),
            Effect.flatMap((gql) =>
              gql === undefined
                ? Effect.undefined
                : withFallbackOrg(pickAuthoritativeApp(gql, app)),
            ),
          );
        }),
      );
    let rejection: string | undefined;
    for (let attempt = 0; attempt < 5 && current === undefined; attempt++) {
      if (attempt > 0) yield* Effect.sleep(Duration.millis(500 * 2 ** (attempt - 1)));
      const { created, error } = yield* create;
      rejection = error?.message;
      if (error !== undefined) {
        const existing = yield* getAppByName(input.name);
        if (existing !== undefined) {
          current = yield* withFallbackOrg(existing);
          break;
        }
        if (error._tag === "Conflict") continue;
        return yield* error;
      }
      current = yield* observeCreated(created.id);
    }
    if (current === undefined) {
      return yield* new AppNotCreated({ resourceName: input.name, reason: rejection });
    }
  }
  return current;
});

/**
 * Delete an App and the Alchemy-owned Volumes in it. Idempotent: a missing
 * App is not an error. Fly deletes the App's Machines, addresses, secrets,
 * and certificates with it.
 */
export const deleteApp = Effect.fn(function* (appName: string) {
  if (appName.length === 0) return;
  const volumes = yield* machines
    .listVolumes({ app_name: appName })
    .pipe(Effect.catchTag(["NotFound", "Forbidden"], () => Effect.succeed([])));
  yield* Effect.forEach(
    volumes,
    (volume) => {
      const volumeId = volume.id;
      if (
        volumeId === undefined ||
        volumeId.length === 0 ||
        !matchesAlchemyPhysicalName(volume.name)
      ) {
        return Effect.void;
      }
      return machines.deleteVolume({ app_name: appName, volume_id: volumeId }).pipe(
        Effect.asVoid,
        Effect.catchTag(["NotFound", "Conflict"], () => Effect.void),
      );
    },
    { concurrency: 4 },
  );
  const http = yield* HttpClient.HttpClient;
  const fetchOptions = yield* Effect.serviceOption(FetchHttpClient.RequestInit);
  // `force` stops the App's running Machines first; without it Fly holds the
  // DELETE open while any Machine runs.
  const accepted = yield* machines.deleteApp({ app_name: appName, force: true }).pipe(
    Retry.none,
    // Bun can replay DELETE on a reused socket below the SDK retry policy.
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.mapRequest(http, HttpClientRequest.setHeader("connection", "close")),
    ),
    Effect.provideService(FetchHttpClient.RequestInit, {
      ...Option.getOrUndefined(fetchOptions),
      keepalive: false,
      redirect: "error",
    }),
    Effect.timeout("30 seconds"),
    Effect.as(true),
    // Fly's DELETE is authoritative for absence: its GET can keep serving a
    // deleted App as `pending` long after DELETE answers 404.
    Effect.catchTag("NotFound", () => Effect.succeed(false)),
    Effect.catchTag(
      [
        "HttpClientError",
        "TimeoutError",
        "InternalServerError",
        "BadGateway",
        "ServiceUnavailable",
        "GatewayTimeout",
      ],
      (error) => Effect.fail(new AppDeletionAmbiguous({ appName, evidence: error._tag })),
    ),
  );
  if (!accepted) return;
  const gone = yield* appExistsInGraphQL(appName).pipe(
    Effect.map((exists) => !exists),
    Effect.repeat({
      schedule: Schedule.min([Schedule.exponential("250 millis"), Schedule.spaced("1 second")]),
      until: (gone) => gone,
      times: 10,
    }),
    Effect.timeout("30 seconds"),
    Effect.mapError(
      (error) =>
        new AppDeletionAmbiguous({
          appName,
          evidence: `delete accepted but absence verification failed: ${error._tag}`,
        }),
    ),
  );
  if (!gone)
    return yield* new AppDeletionAmbiguous({
      appName,
      evidence: "delete accepted but absence not observed",
    });
});

/** Fail when two Services placed in the App publish the same port. */
const validateServicePorts = (
  appName: string,
  bindings: ReadonlyArray<ResourceBinding<AppBinding> & { action?: string }>,
) => {
  const conflict = findPortConflict(
    appName,
    bindings
      .filter((binding) => binding.action !== "delete")
      .map((binding) => ({
        id: binding.data.service,
        // A Service in a shared App is public: default ports are 80 and 443.
        ports: withBindingPort(
          portsOfProps(binding.data.services, true),
          binding.data.bindingPort ?? DEFAULT_BINDING_PORT,
        ),
      })),
  );
  return conflict === undefined ? Effect.void : Effect.fail(conflict);
};

/** Fly reports the organization's default network as `default`. */
const normalizeNetwork = (network: string | undefined | null) =>
  network === undefined || network === null || network === "" || network === "default"
    ? undefined
    : network;

const resolveOrganizationSlugs = (slug: string) =>
  Query.fn(() =>
    FlyGraphQL.organization({ slug }).pipe(
      Query.map((org) => ({ slug: org.slug, rawSlug: org.rawSlug })),
    ),
  )().pipe(
    Effect.map((org) => org ?? undefined),
    Effect.catchTag("FlyNotFound", () => Effect.undefined),
  );

export const AppProvider = () =>
  Provider.succeed(App, {
    stables: ["appId", "appName", "orgSlug", "network", "internalNumericId"],

    diff: Effect.fn(function* ({ id, news, olds, output, newBindings }) {
      const fields =
        news !== undefined && !Output.isExpr(news) && !Effect.isEffect(news)
          ? (news as {
              name?: Input<string>;
              orgSlug?: Input<string>;
              network?: Input<string>;
            })
          : undefined;
      // At plan time, including for an App created in the same deploy.
      if (isResolved(newBindings)) {
        const resolvedName =
          fields?.name !== undefined && isResolved(fields.name) ? fields.name : undefined;
        yield* validateServicePorts(output?.appName ?? resolvedName ?? id, newBindings);
      }
      if (fields === undefined || output === undefined) return undefined;
      const resolvedName =
        fields.name !== undefined && isResolved(fields.name) ? fields.name : undefined;
      const nameResolved = fields.name === undefined || resolvedName !== undefined;
      const desiredName =
        resolvedName !== undefined
          ? sanitizeFlyAppName(resolvedName, FLY_APP_NAME_MAX_LENGTH)
          : output.appName;
      const nameChanged = !nameResolved || desiredName !== output.appName;
      const nextOrgSlug =
        fields.orgSlug !== undefined && isResolved(fields.orgSlug) ? fields.orgSlug : undefined;
      const orgResolved = fields.orgSlug === undefined || nextOrgSlug !== undefined;
      // Fly reports the org by its real slug, so `orgSlug: "personal"` differs
      // from `output.orgSlug`, while pinning `orgSlug: output.orgSlug` after
      // omitting it differs from `olds.orgSlug`.
      const rawOrgChanged =
        !orgResolved ||
        (nextOrgSlug !== undefined &&
          nextOrgSlug !== output.orgSlug &&
          !(nextOrgSlug === "personal" && olds?.orgSlug === "personal"));
      let orgChanged = rawOrgChanged;
      if (
        orgResolved &&
        rawOrgChanged &&
        nextOrgSlug === "personal" &&
        output.orgSlug !== undefined
      ) {
        const resolved = yield* resolveOrganizationSlugs(nextOrgSlug);
        if (
          resolved !== undefined &&
          (output.orgSlug === resolved.rawSlug || output.orgSlug === resolved.slug)
        ) {
          orgChanged = false;
        }
      }
      const resolvedNetwork =
        fields.network !== undefined && isResolved(fields.network) ? fields.network : undefined;
      const networkResolved = fields.network === undefined || resolvedNetwork !== undefined;
      const networkChanged =
        !networkResolved || normalizeNetwork(resolvedNetwork) !== normalizeNetwork(output.network);
      if (nameChanged || orgChanged || networkChanged) {
        return {
          action: "replace" as const,
          // Same physical name cannot exist twice — delete the old App first
          // unless `name` is unpinned or known to differ from `output.appName`.
          deleteFirst:
            fields.name !== undefined && (!nameResolved || desiredName === output.appName),
        };
      }
      return undefined;
    }),

    lookup: Effect.fn(function* ({ name }) {
      const found = yield* getAppByName(name);
      return found === undefined ? undefined : toAttrs(found, name);
    }),

    read: Effect.fn(function* ({ id, olds, output, previous }) {
      const name = yield* resolveAppName(id, olds?.name, output?.appName);
      const found =
        output?.appName !== undefined
          ? yield* getAppByName(output.appName)
          : yield* getAppByName(name);
      if (found === undefined) return undefined;
      const attrs = toAttrs(found, name, output?.orgSlug);
      if (output !== undefined) return attrs;
      if (
        previous !== undefined &&
        previous.appId.length > 0 &&
        attrs.appId === previous.appId &&
        attrs.appName === previous.appName
      ) {
        return attrs;
      }
      return (yield* isOwnedApp(found)) ? attrs : Unowned(attrs);
    }),

    list: listOwnedApps,

    reconcile: Effect.fn(function* ({ id, news, output, bindings }) {
      const props = news ?? {};
      const name = yield* resolveAppName(id, props.name, output?.appName);
      // Before creating anything, so a conflict leaves the App untouched.
      yield* validateServicePorts(name, bindings);
      const current = yield* ensureApp({
        name,
        orgSlug: props.orgSlug,
        network: props.network,
        enableSubdomains: props.enableSubdomains,
        previousName: output?.appName,
      });
      // No update API. enableSubdomains is create-only.
      return toAttrs(current, name, output?.orgSlug);
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* deleteApp(output.appName);
    }),
  });
