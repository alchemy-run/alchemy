import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import type { Counter } from "./tenant.ts";

/**
 * One dispatch namespace per stage holds every tenant's Worker. Deleting it
 * deletes all of them, so production protects it: a plan that would delete or
 * replace it fails before anything is applied.
 */
export const Tenants = Effect.gen(function* () {
  const stage = yield* Alchemy.Stage;
  return yield* Cloudflare.WorkersForPlatforms.DispatchNamespace("Tenants", {}).pipe(
    RemovalPolicy.protect(stage === "prod"),
  );
});

/**
 * The template's namespace, apart from the tenants': nothing the platform
 * dispatches can reach it.
 */
export const Templates = Cloudflare.WorkersForPlatforms.DispatchNamespace("Templates", {});

/** What the platform passes the outbound Worker on each dispatch. */
export type EgressParams = { tenant: string };

/**
 * The outbound Worker: every `fetch()` a tenant's Worker makes arrives here
 * first, with the tenant the platform dispatched for.
 */
export const Egress = Cloudflare.Worker("Egress", {
  main: "./src/egress.ts",
});

/**
 * The template every tenant's Worker is a copy of: a user Worker in a
 * namespace of its own, with its own SQLite Durable Object, a CPU limit, logs,
 * and a deferred Durable Object code update. Dispatch only reaches the
 * tenants' namespace, so the platform never routes to it.
 */
export const TenantTemplate = Cloudflare.Worker(
  "TenantTemplate",
  Effect.gen(function* () {
    return {
      namespace: yield* Templates,
      main: "./src/tenant.ts",
      limits: { cpuMs: 50 },
      observability: { enabled: true },
      codeUpdateStrategy: { mode: "deferred" as const, maxDelay: "60 seconds" },
      env: {
        COUNTER: Cloudflare.DurableObject<Counter>("Counter", { className: "Counter" }),
      },
    };
  }),
);

/** The namespace bound for dispatch, every tenant's egress going through {@link Egress}. */
export const Dispatch = Cloudflare.WorkersForPlatforms.Get<EgressParams>(Tenants, {
  outbound: Egress,
  parameters: ["tenant"],
});
