import * as MotherDuck from "@alchemy.run/motherduck";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as SDK from "@distilled.cloud/motherduck";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

const { test } = Test.make({ providers: MotherDuck.providers() });

const tags = ["provider:motherduck", "provider:motherduck:dive", "live"];

const component = (text: string) =>
  `export default function Dive() {\n  return <div>${text}</div>;\n}\n`;

/** A source longer than one read of 100,000 characters, ending in `tail`. */
const long = (tail: string) =>
  `${component("long")}${"// padding padding padding padding padding padding\n".repeat(2400)}// ${tail}\n`;

const read = (id: string) => SDK.Mcp.readDive({ id, content_limit: 1 });

const exists = (id: string) =>
  read(id).pipe(
    Effect.as(true),
    Effect.catchTag("DiveNotFound", () => Effect.succeed(false)),
  );

/**
 * A Dive is retained by default, so a test deletes the ones its own deploys
 * made. `remove` refuses any id a deploy of this test did not return
 * through `track`; tracked Dives still present when the test ends, pass or
 * fail, are removed by a finalizer.
 */
const testDives = Effect.gen(function* () {
  const deployed = new Set<string>();

  const remove = (id: string) =>
    Effect.gen(function* () {
      if (!deployed.has(id)) {
        return yield* Effect.die(
          new Error(`refusing to delete Dive ${id}: not created by this test`),
        );
      }
      yield* SDK.Mcp.deleteDive({ id }).pipe(Effect.catchTag("DiveNotFound", () => Effect.void));
      deployed.delete(id);
    });

  yield* Effect.addFinalizer(() =>
    Effect.forEach([...deployed], remove, { discard: true }).pipe(Effect.ignore),
  );

  return {
    /** Record a Dive a deploy of this test returned. */
    track: <A extends { readonly id: string }>(dive: A): A => {
      deployed.add(dive.id);
      return dive;
    },
    remove,
  };
});

test.provider(
  "a Dive is created, versioned, renamed, reviewed, shared, and survives destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const dives = yield* testDives;
      const title = `alchemy-test ${yield* Stage} dive`;

      const program = (props: Partial<MotherDuck.DiveProps> & { content: string }) =>
        MotherDuck.Dive("Dive", { title, description: "first", ...props });

      // Create.
      const first = component("one");
      const dive = dives.track(yield* stack.deploy(program({ content: first })));
      expect(dive.title).toBe(title);
      expect(dive.currentVersion).toBe(1);
      expect(dive.status).toBe("draft");
      expect(dive.url).toContain(dive.id);
      const created = yield* SDK.Mcp.readDive({ id: dive.id });
      expect(created.dive.title).toBe(title);
      expect(created.dive.description).toBe("first");
      expect(created.dive.content).toBe(first);
      expect(created.access?.grantees).toEqual([]);

      // Unchanged props plan no change.
      expect((yield* stack.plan(program({ content: first }))).resources.Dive?.action).toBe("noop");

      // New content publishes a version. This source spans two reads.
      const second = long("two");
      expect(second.length).toBeGreaterThan(100_000);
      const published = yield* stack.deploy(program({ content: second }));
      expect(published.id).toBe(dive.id);
      expect(published.currentVersion).toBe(2);
      const afterPublish = yield* read(dive.id);
      expect(afterPublish.dive.current_version).toBe(2);
      expect(afterPublish.dive.content_read?.total_characters).toBe(second.length);

      // A new title and description rename the same Dive. The stored source
      // is compared in full, past the first read, so no version is published.
      const renamedTitle = `${title} renamed`;
      const renamed = yield* stack.deploy(
        program({ title: renamedTitle, description: "second", content: second }),
      );
      expect(renamed.id).toBe(dive.id);
      expect(renamed.title).toBe(renamedTitle);
      expect(renamed.currentVersion).toBe(2);
      const afterRename = yield* read(dive.id);
      expect(afterRename.dive.title).toBe(renamedTitle);
      expect(afterRename.dive.description).toBe("second");
      expect(afterRename.dive.current_version).toBe(2);

      // A change past the first read is still a change.
      const third = long("three");
      const republished = yield* stack.deploy(program({ content: third }));
      expect(republished.title).toBe(title);
      expect(republished.currentVersion).toBe(3);

      // Status and grants.
      const reviewed = yield* stack.deploy(
        program({
          content: third,
          status: "ready",
          grants: [{ type: "organization" }, { type: "role", name: "admin" }],
        }),
      );
      expect(reviewed.status).toBe("ready");
      expect(reviewed.currentVersion).toBe(3);
      const afterReview = yield* read(dive.id);
      expect(afterReview.dive.status).toBe("ready");
      expect(afterReview.dive.status_applies_to_version).toBe(3);
      expect([...(afterReview.access?.grantees ?? [])].sort()).toEqual([
        "role 'admin'",
        "the organization",
      ]);

      // The list is exact: a grantee left out is revoked.
      yield* stack.deploy(
        program({ content: third, status: "ready", grants: [{ type: "role", name: "admin" }] }),
      );
      expect((yield* read(dive.id)).access?.grantees).toEqual(["role 'admin'"]);
      yield* stack.deploy(program({ content: third, status: "archived", grants: [] }));
      const archived = yield* read(dive.id);
      expect(archived.access?.grantees).toEqual([]);
      expect(archived.dive.status).toBe("archived");

      // Destroy forgets the Dive and leaves it in MotherDuck.
      yield* stack.destroy();
      expect(yield* exists(dive.id)).toBe(true);

      // Nothing marks the Dive as ours, so the title is taken over only with adopt.
      const refused = yield* stack.deploy(program({ content: third })).pipe(Effect.result);
      expect(Result.isFailure(refused)).toBe(true);
      if (Result.isFailure(refused)) expect(refused.failure).toBeInstanceOf(OwnedBySomeoneElse);
      const adopted = yield* stack.deploy(program({ content: third }).pipe(adopt(true)));
      expect(adopted.id).toBe(dive.id);
      expect(adopted.currentVersion).toBe(3);

      yield* stack.destroy();
      yield* dives.remove(dive.id);
      expect(yield* exists(dive.id)).toBe(false);
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "RemovalPolicy.destroy() deletes the Dive",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const dives = yield* testDives;
      const title = `alchemy-test ${yield* Stage} dive destroyed`;

      const dive = dives.track(
        yield* stack.deploy(
          MotherDuck.Dive("Dive", { title, content: component("gone") }).pipe(
            RemovalPolicy.destroy(),
          ),
        ),
      );
      expect(yield* exists(dive.id)).toBe(true);

      yield* stack.destroy();
      expect(yield* exists(dive.id)).toBe(false);
    }),
  { tags, timeout: 60_000 },
);

test.provider(
  "a source MotherDuck rewrites is not published again",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const dives = yield* testDives;
      const stage = yield* Stage;
      const title = `alchemy-test ${stage} dive rewritten`;
      const database = `alchemy_${stage}_dive_data`.replace(/[^A-Za-z0-9_]/g, "_");
      // It queries a database and declares no `REQUIRED_DATABASES`, so
      // MotherDuck adds the list to the source it stores.
      const content = [
        `import { useSQLQuery } from "@motherduck/react-sql-query";`,
        ``,
        `export default function Dive() {`,
        `  const { data } = useSQLQuery(\`SELECT 42 AS answer FROM "${database}"."main"."numbers"\`);`,
        `  return <div>{JSON.stringify(data)}</div>;`,
        `}`,
        ``,
      ].join("\n");

      const program = Effect.gen(function* () {
        yield* MotherDuck.Database("Data", { name: database });
        return yield* MotherDuck.Dive("Dive", { title, content }).pipe(RemovalPolicy.destroy());
      });

      // The database comes first: MotherDuck adds only databases that exist.
      yield* stack.deploy(MotherDuck.Database("Data", { name: database }));
      const dive = dives.track(yield* stack.deploy(program));
      expect(dive.currentVersion).toBe(1);
      const stored = yield* SDK.Mcp.readDive({ id: dive.id });
      expect(stored.dive.content).not.toBe(content);
      expect(stored.dive.content).toContain("REQUIRED_DATABASES");

      // Unchanged: nothing to do, and no version is published.
      expect((yield* stack.plan(program)).resources.Dive?.action).toBe("noop");
      const again = yield* stack.deploy(program);
      expect(again.currentVersion).toBe(1);

      // A metadata change runs reconcile against the rewritten source, and
      // still publishes nothing.
      const described = yield* stack.deploy(
        Effect.gen(function* () {
          yield* MotherDuck.Database("Data", { name: database });
          return yield* MotherDuck.Dive("Dive", { title, content, description: "described" }).pipe(
            RemovalPolicy.destroy(),
          );
        }),
      );
      expect(described.currentVersion).toBe(1);
      expect((yield* SDK.Mcp.readDive({ id: dive.id })).dive.current_version).toBe(1);

      yield* stack.destroy();
      expect(yield* exists(dive.id)).toBe(false);
    }),
  { tags, timeout: 120_000 },
);
