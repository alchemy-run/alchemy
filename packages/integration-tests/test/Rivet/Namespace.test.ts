import * as Docker from "@alchemy.run/docker";
import * as Rivet from "@alchemy.run/rivet";
import * as RivetDocker from "@alchemy.run/rivet/Docker";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as RivetApi from "@distilled.cloud/rivet";
import * as Namespaces from "@distilled.cloud/rivet/namespaces";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { ensureDockerSwarm } from "../Docker/Runtime.ts";

const { test } = Test.make({
  providers: Layer.mergeAll(Docker.providers(), Rivet.providers()),
});

// One local control plane per suite, on a free port, so the suite runs
// beside itself in other worktrees.
const Cluster = RivetDocker.SwarmControlPlane("Rivet", { port: 0 });

/** The control plane, with the namespaces declared beside its own. */
const deployNamespaces = (names: Record<string, string | undefined>) =>
  Effect.gen(function* () {
    const { endpoint, token } = yield* Rivet.Cluster;
    const namespaces: Record<string, Rivet.Namespace> = {};
    for (const [id, name] of Object.entries(names)) {
      namespaces[id] = yield* Rivet.Namespace(id, { endpoint, token, name });
    }
    return { endpoint, token, namespaces };
  }).pipe(Effect.provide(Cluster));

/** Read a namespace straight from the control plane. */
const observe = (name: string) =>
  Namespaces.listNamespaces({ name }).pipe(Effect.map((res) => res.namespaces[0]));

/** Archiving answers at once and finishes on its own. */
const waitUntilArchived = (name: string) =>
  observe(name).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (ns) => ns?.status === "archived",
      times: 20,
    }),
  );

describe(
  "Rivet.Namespace",
  { tags: ["provider:rivet", "provider:rivet:namespace", "local"] },
  () => {
    test.provider(
      "destroy archives a generated name and keeps a chosen one",
      (stack) =>
        Effect.gen(function* () {
          yield* ensureDockerSwarm;
          yield* stack.destroy();

          const created = yield* stack.deploy(
            deployNamespaces({ Generated: undefined, Chosen: "chosen" }),
          );
          const token = created.token as Redacted.Redacted<string>;
          const connection = { endpoint: created.namespaces.Generated.endpoint, token };
          const credentials = RivetApi.credentials(connection);
          const generated = created.namespaces.Generated.name;
          expect((yield* observe(generated).pipe(Effect.provide(credentials)))?.status).toBe(
            "live",
          );

          yield* stack.deploy(deployNamespaces({}));
          const archived = yield* waitUntilArchived(generated).pipe(Effect.provide(credentials));
          expect(archived?.status).toBe("archived");
          const kept = yield* observe("chosen").pipe(Effect.provide(credentials));
          expect(kept?.status).toBe("live");

          // The same declaration gets a new namespace, not the archived one.
          const again = yield* stack.deploy(deployNamespaces({ Generated: undefined }));
          const next = again.namespaces.Generated.name;
          expect(next).not.toBe(generated);
          expect((yield* observe(next).pipe(Effect.provide(credentials)))?.status).toBe("live");

          // Archived out of band, the namespace is gone for a second destroy too.
          yield* Namespaces.archiveNamespace({ name: next }).pipe(Effect.provide(credentials));
          yield* stack.deploy(deployNamespaces({}));

          // A name archived elsewhere can't be created again: say so.
          yield* Namespaces.archiveNamespace({ name: "chosen" }).pipe(Effect.provide(credentials));
          const refused = yield* stack
            .deploy(deployNamespaces({ Chosen: "chosen" }))
            .pipe(Effect.flip);
          expect(String(refused)).toContain("chosen is archived");

          yield* stack.destroy();
        }),
      { timeout: 240_000 },
    );
  },
);
