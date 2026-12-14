import * as MotherDuck from "@alchemy.run/motherduck";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Mcp from "@distilled.cloud/motherduck/mcp";
import { adopt, OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

const { test } = Test.make({ providers: MotherDuck.providers() });

const tags = ["provider:motherduck", "provider:motherduck:guide", "live"];

/** A body longer than one read of 100,000 characters, ending in `tail`. */
const long = (tail: string) =>
  `# Long\n\n${"padding padding padding padding padding padding\n".repeat(2400)}${tail}\n`;

const read = (id: string) => Mcp.getGuide({ uuid: id, content_limit: 1 });

const exists = (id: string) =>
  read(id).pipe(
    Effect.as(true),
    Effect.catchTag("GuideNotFound", () => Effect.succeed(false)),
  );

/** The `external_id` of the current version, which `getGuide` leaves out. */
const externalId = (id: string) =>
  Mcp.queryRw({ sql: `select version_external_id from MD_GET_GUIDE(id = '${id}')` }).pipe(
    Effect.map(({ rows }) => rows?.[0]?.[0]),
  );

/**
 * A Guide is retained by default, so a test deletes the ones its own
 * deploys made. `remove` refuses any id this test did not record through
 * `track`; tracked Guides still present when the test ends, pass or fail,
 * are removed by a finalizer.
 */
const testGuides = Effect.gen(function* () {
  const made = new Set<string>();

  const remove = (id: string) =>
    Effect.gen(function* () {
      if (!made.has(id)) {
        return yield* Effect.die(
          new Error(`refusing to delete Guide ${id}: not created by this test`),
        );
      }
      yield* Mcp.deleteGuide({ uuid: id }).pipe(
        Effect.catchTag("GuideNotFound", () => Effect.void),
      );
      made.delete(id);
    });

  yield* Effect.addFinalizer(() =>
    Effect.forEach([...made], remove, { discard: true }).pipe(Effect.ignore),
  );

  return {
    /** Record a Guide this test made. */
    track: <A extends { readonly id: string }>(guide: A): A => {
      made.add(guide.id);
      return guide;
    },
    remove,
  };
});

test.provider(
  "a Guide is created, versioned, renamed, kept private, and found again after destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const guides = yield* testGuides;
      const title = `alchemy-test ${yield* Stage} guide`;

      const program = (props: Partial<MotherDuck.GuideProps> & { content: string }) =>
        MotherDuck.Guide("Guide", {
          title,
          topic: "alchemy-test/first",
          description: "first",
          ...props,
        });

      // Create.
      const first = "# One\n\nfirst body\n";
      const guide = guides.track(yield* stack.deploy(program({ content: first })));
      expect(guide.title).toBe(title);
      expect(guide.topic).toBe("alchemy-test/first");
      expect(guide.description).toBe("first");
      expect(guide.access).toBe("user");
      expect(guide.currentVersion).toBe(1);
      const created = yield* Mcp.getGuide({ uuid: guide.id });
      expect(created.title).toBe(title);
      expect(created.topic).toBe("alchemy-test/first");
      expect(created.description).toBe("first");
      expect(created.access).toBe("user");
      expect(created.content).toBe(first);
      expect(created.references).toEqual([]);
      const marker = yield* externalId(guide.id);
      expect(marker).toMatch(/^alchemy:.*Guide$/);

      // Unchanged props plan no change, and a redeploy publishes nothing.
      expect((yield* stack.plan(program({ content: first }))).resources.Guide?.action).toBe("noop");
      expect((yield* stack.deploy(program({ content: first }))).currentVersion).toBe(1);

      // New content publishes a version that keeps the marker. This body spans two reads.
      const second = long("two");
      expect(second.length).toBeGreaterThan(100_000);
      const published = yield* stack.deploy(program({ content: second }));
      expect(published.id).toBe(guide.id);
      expect(published.currentVersion).toBe(2);
      expect((yield* read(guide.id)).content_read?.total_characters).toBe(second.length);
      expect(yield* externalId(guide.id)).toBe(marker);

      // A new title and topic, and a removed description, edit the same
      // Guide. The stored body is compared in full, past the first read,
      // so no version is published.
      const renamedTitle = `${title} renamed`;
      const renamed = yield* stack.deploy(
        program({
          title: renamedTitle,
          topic: "alchemy-test/second",
          description: undefined,
          content: second,
        }),
      );
      expect(renamed.id).toBe(guide.id);
      expect(renamed.title).toBe(renamedTitle);
      expect(renamed.topic).toBe("alchemy-test/second");
      expect(renamed.description).toBeUndefined();
      expect(renamed.currentVersion).toBe(2);
      const afterRename = yield* read(guide.id);
      expect(afterRename.title).toBe(renamedTitle);
      expect(afterRename.topic).toBe("alchemy-test/second");
      expect(afterRename.description ?? undefined).toBeUndefined();
      expect(afterRename.version).toBe(2);

      // A change past the first read is still a change. So are references.
      const third = long("three");
      const references = [{ type: "guide" as const, uuid: guide.id, description: "itself" }];
      const republished = yield* stack.deploy(program({ content: third, references }));
      expect(republished.title).toBe(title);
      expect(republished.currentVersion).toBe(3);
      expect((yield* read(guide.id)).references).toEqual([
        { type: "guide", guide_id: guide.id, description: "itself" },
      ]);
      expect((yield* stack.deploy(program({ content: third, references }))).currentVersion).toBe(3);

      // Access changed outside Alchemy is set back, with no new version.
      // This shares the test's own Guide with the organization for a moment.
      yield* Mcp.setGuideAccess({ uuid: guides.track(guide).id, access: "organization" });
      expect((yield* read(guide.id)).access).toBe("organization");
      const restored = yield* stack.deploy(program({ content: third, references }));
      expect(restored.access).toBe("user");
      expect(restored.currentVersion).toBe(3);
      expect((yield* read(guide.id)).access).toBe("user");

      // A version published outside Alchemy loses the marker; the next deploy restores both.
      yield* Mcp.updateGuide({ uuid: guide.id, content: "# edited by hand\n" });
      expect(yield* externalId(guide.id)).toBeNull();
      const repaired = yield* stack.deploy(program({ content: third, references }));
      expect(repaired.currentVersion).toBe(5);
      expect(yield* externalId(guide.id)).toBe(marker);
      expect((yield* read(guide.id)).content_read?.total_characters).toBe(third.length);

      // Destroy forgets the Guide and leaves it in MotherDuck.
      yield* stack.destroy();
      expect(yield* exists(guide.id)).toBe(true);

      // The marker says the Guide is this resource's, so a deploy finds it again.
      const found = yield* stack.deploy(program({ content: third, references }));
      expect(found.id).toBe(guide.id);
      expect(found.currentVersion).toBe(5);

      yield* stack.destroy();
      yield* guides.remove(guide.id);
      expect(yield* exists(guide.id)).toBe(false);
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "a Guide without the marker is taken over only with adopt",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const guides = yield* testGuides;
      const title = `alchemy-test ${yield* Stage} guide by hand`;
      const content = "# By hand\n";

      // A Guide made outside Alchemy, as a user would in the MotherDuck app.
      const byHand = guides.track({
        id: (yield* Mcp.createGuide({ title, content })).guide?.id ?? "",
      });

      const program = MotherDuck.Guide("Guide", { title, content });
      const refused = yield* stack.deploy(program).pipe(Effect.result);
      expect(Result.isFailure(refused)).toBe(true);
      if (Result.isFailure(refused)) expect(refused.failure).toBeInstanceOf(OwnedBySomeoneElse);
      expect((yield* read(byHand.id)).version).toBe(1);

      // Adopting marks it, which publishes one version with the same body.
      const adopted = yield* stack.deploy(program.pipe(adopt(true)));
      expect(adopted.id).toBe(byHand.id);
      expect(adopted.currentVersion).toBe(2);
      expect(yield* externalId(byHand.id)).toMatch(/^alchemy:/);
      expect((yield* Mcp.getGuide({ uuid: byHand.id })).content).toBe(content);

      yield* stack.destroy();
      yield* guides.remove(byHand.id);
      expect(yield* exists(byHand.id)).toBe(false);
    }),
  { tags, timeout: 60_000 },
);

test.provider(
  "RemovalPolicy.destroy() deletes the Guide, and its title can be used again",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const guides = yield* testGuides;
      const title = `alchemy-test ${yield* Stage} guide destroyed`;

      const program = MotherDuck.Guide("Guide", {
        title,
        content: "# Gone\n",
        access: "user",
      }).pipe(RemovalPolicy.destroy());

      const guide = guides.track(yield* stack.deploy(program));
      expect(yield* exists(guide.id)).toBe(true);

      // The delete is soft, but nothing can reach the Guide afterwards.
      yield* stack.destroy();
      const gone = yield* read(guide.id).pipe(Effect.result);
      expect(Result.isFailure(gone) && gone.failure._tag).toBe("GuideNotFound");
      const listed = yield* Mcp.queryRw({
        sql: `select id from MD_LIST_GUIDES() where id = '${guide.id}'`,
      });
      expect(listed.rows).toEqual([]);

      // The same declaration makes a new Guide under the same title.
      const again = guides.track(yield* stack.deploy(program));
      expect(again.id).not.toBe(guide.id);
      expect(again.title).toBe(title);
      expect(again.currentVersion).toBe(1);

      yield* stack.destroy();
      expect(yield* exists(again.id)).toBe(false);
    }),
  { tags, timeout: 60_000 },
);
