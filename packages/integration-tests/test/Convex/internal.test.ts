import { planEnvSync, resolveEnv } from "@alchemy.run/convex/internal/env";
import { PushOutcomeUnknown } from "@alchemy.run/convex/internal/push";
import { runPush } from "@alchemy.run/convex/internal/runPush";
import { checkSchema } from "@alchemy.run/convex/internal/schemaChecks";
import * as Convex from "@alchemy.run/convex/Server";
import { expect, it } from "@alchemy.run/test";
import {
  type DataModelFromSchemaDefinition,
  type FunctionReference,
  type GenericDataModel,
  getFunctionName,
  queryGeneric,
} from "convex/server";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

const tags = ["unit", "provider:convex", "local"];

/** Two shapes that no field tells apart: the first has only optional fields. */
const Users = Convex.Table(
  "users",
  Schema.Union([
    Schema.Struct({ name: Schema.optionalKey(Schema.String) }),
    Schema.Struct({ deletedAt: Schema.DateTimeUtcFromMillis }),
  ]),
  (table) => table.index("by_name", ["name"]),
);

/** One field that each shape stores in its own way. */
const Visits = Convex.Table(
  "visits",
  Schema.Union([
    Schema.Struct({ kind: Schema.Literal("counted"), at: Schema.DateTimeUtcFromMillis }),
    Schema.Struct({ kind: Schema.Literal("dated"), at: Schema.DateTimeUtcFromString }),
  ]),
);

/** A database of one document, with the calls that the tests make. */
const database = () => {
  const rows = new Map<string, Record<string, unknown>>();
  const put = async (_table: string, id: string, value: object) => {
    rows.set(id, { ...value, _id: id, _creationTime: 1 });
  };
  const db = {
    normalizeId: (_table: string, id: string) => (rows.has(id) ? id : null),
    get: async (_table: string, id: string) => rows.get(id) ?? null,
    insert: async (table: string, value: object) => put(table, "1", value).then(() => "1"),
    replace: put,
  };
  const onDatabase = Effect.provideContext(
    // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- the calls that the tests make
    Context.make(Convex.Reader, db as never).pipe(Context.add(Convex.Writer, db as never)),
  );
  return { rows, onDatabase };
};

it.effect(
  "a table keeps the fields of the shape that a document has, and refuses a mix",
  () =>
    Effect.gen(function* () {
      expect(Convex.validator(Users.schema).kind).toBe("union");
      const deletedAt = DateTime.makeUnsafe(5);
      const { rows, onDatabase } = database();
      const id = yield* Users.insert({ deletedAt }).pipe(onDatabase);
      expect(rows.get("1")).toMatchObject({ deletedAt: 5 });
      expect(Option.getOrThrow(yield* Users.get(id).pipe(onDatabase))).toMatchObject({ deletedAt });
      expect(yield* Users.normalizeId("elsewhere").pipe(onDatabase)).toEqual(Option.none());
      const mixed = { name: "Ada", deletedAt };
      expect((yield* Users.insert(mixed).pipe(onDatabase, Effect.flip))._tag).toBe("SchemaError");

      // `Document` keeps the shape too, with the options of any caller.
      expect(Convex.validator(Users.Document).kind).toBe("union");
      const document = { deletedAt, _id: id, _creationTime: 1 };
      expect(yield* Schema.decodeUnknownEffect(Users.Document)(rows.get("1"))).toEqual(document);
      expect(yield* Schema.encodeEffect(Schema.Array(Users.Document))([document])).toEqual([
        rows.get("1"),
      ]);
    }),
  { tags },
);

it.effect(
  "a patch stores a field as the shape of its document does, and can change the shape",
  () =>
    Effect.gen(function* () {
      const { rows, onDatabase } = database();
      const id = yield* Visits.insert({ kind: "dated", at: DateTime.makeUnsafe(0) }).pipe(
        onDatabase,
      );
      yield* Visits.patch(id, { at: DateTime.makeUnsafe(5) }).pipe(onDatabase);
      expect(rows.get("1")).toMatchObject({ kind: "dated", at: "1970-01-01T00:00:00.005Z" });
      yield* Visits.patch(id, { kind: "counted" }).pipe(onDatabase);
      expect(rows.get("1")).toMatchObject({ kind: "counted", at: 5 });

      const user = yield* Users.insert({ name: "Ada" }).pipe(onDatabase);
      yield* Users.patch(user, { name: undefined, deletedAt: DateTime.makeUnsafe(5) }).pipe(
        onDatabase,
      );
      expect(rows.get("1")).toEqual({ deletedAt: 5, _id: "1", _creationTime: 1 });
    }),
  { tags },
);

it.effect(
  "a Layer cannot overwrite an explicit deployment variable",
  () =>
    Effect.gen(function* () {
      const bound = { PREFIX: Redacted.make("captured") };
      const error = yield* resolveEnv({ PREFIX: "explicit" }, bound).pipe(Effect.flip);
      expect(error.path).toBe("env.PREFIX");
      expect(error.message).not.toContain("captured");
      expect(error.message).not.toContain("explicit");
      expect(yield* resolveEnv({ MODE: "prod" }, bound)).toEqual({
        MODE: "prod",
        PREFIX: "captured",
      });
    }),
  { tags },
);

it.effect(
  "adding or dropping an index requires opt-in from 100,000 documents",
  () =>
    Effect.gen(function* () {
      const check = (
        change: "added" | "dropped",
        numDocs: number,
        skipLargeIndexesCheck = false,
      ) => {
        const index = {
          name: "messages.by_body",
          type: "database" as const,
          fields: ["body"],
          change,
          needsBackfill: change === "added",
          numDocs,
        };
        return checkSchema(
          {
            componentSchemaEvaluations: {
              "": { definitionPath: "", schemaValidation: true, tables: [], indexes: [index] },
            },
            newComponentDefinitions: [],
          },
          { url: "https://example.test", allowUnstagingSchema: false, skipLargeIndexesCheck },
        );
      };
      for (const change of ["added", "dropped"] as const) {
        yield* check(change, 99_999);
        const error = yield* check(change, 100_000).pipe(Effect.flip);
        expect(error._tag).toBe(change === "added" ? "LargeIndexBackfill" : "LargeIndexDeletion");
        yield* check(change, 100_000, true);
      }
    }),
  { tags },
);

it.effect(
  "planEnvSync writes changes first, removes dropped names after, and can undo the writes",
  () =>
    Effect.sync(() => {
      const plan = planEnvSync(
        { A: "1", B: "old", GONE: "x", HAND: "h" },
        { A: "1", B: "new", C: "3" },
        ["A", "B", "GONE"],
      );
      expect(plan.before).toEqual([
        { name: "B", value: "new" },
        { name: "C", value: "3" },
      ]);
      expect(plan.after).toEqual([{ name: "GONE", value: null }]);
      expect(plan.restore).toEqual([
        { name: "B", value: "old" },
        { name: "C", value: null },
      ]);
      expect(plan.foreign).toEqual([]);
    }),
  { tags },
);

it.effect(
  "planEnvSync names a variable someone else set to another value",
  () =>
    Effect.sync(() => {
      expect(planEnvSync({ HAND: "theirs" }, { HAND: "ours" }, []).foreign).toEqual(["HAND"]);
    }),
  { tags },
);

it.effect(
  "planEnvSync treats the same value set by someone else as no conflict",
  () =>
    Effect.sync(() => {
      const plan = planEnvSync({ HAND: "same" }, { HAND: "same" }, []);
      expect(plan.foreign).toEqual([]);
      expect(plan.before).toEqual([]);
    }),
  { tags },
);

it.effect(
  "planEnvSync skips a managed name that is already gone",
  () =>
    Effect.sync(() => {
      const plan = planEnvSync({}, {}, ["GONE"]);
      expect(plan.before).toEqual([]);
      expect(plan.after).toEqual([]);
    }),
  { tags },
);

it.effect(
  "planEnvSync treats a value inherited from the project defaults as no conflict",
  () =>
    Effect.sync(() => {
      const plan = planEnvSync({ API_URL: "default" }, { API_URL: "mine" }, [], {
        API_URL: "default",
      });
      expect(plan.foreign).toEqual([]);
      expect(plan.before).toEqual([{ name: "API_URL", value: "mine" }]);
    }),
  { tags },
);

it.effect(
  "planEnvSync still names a variable changed away from the project default",
  () =>
    Effect.sync(() => {
      const plan = planEnvSync({ API_URL: "edited" }, { API_URL: "mine" }, [], {
        API_URL: "default",
      });
      expect(plan.foreign).toEqual(["API_URL"]);
    }),
  { tags },
);

it.effect(
  "a strategy can push in sequence, but the capability expires on return",
  () =>
    Effect.gen(function* () {
      const calls: boolean[] = [];
      const commit = (first: boolean) =>
        Effect.sync(() => {
          calls.push(first);
        });
      let later: Effect.Effect<void, unknown> = Effect.void;
      yield* runPush("Backend", commit, (push) => {
        later = push;
        return Effect.andThen(push, push);
      });
      expect(yield* Effect.flip(later)).toMatchObject({ _tag: "InvalidConvexProject" });
      expect(calls).toEqual([true, false]);
    }),
  { tags },
);

it.effect(
  "a strategy cannot succeed without a push or push from child fibers",
  () =>
    Effect.gen(function* () {
      const commit = () => Effect.die("Unexpected push");
      expect(yield* Effect.flip(runPush("Backend", commit, () => Effect.void))).toMatchObject({
        _tag: "InvalidConvexProject",
      });
      expect(
        yield* Effect.flip(
          runPush("Backend", commit, (push) =>
            Effect.all([push, push], { concurrency: "unbounded", discard: true }),
          ),
        ),
      ).toMatchObject({ _tag: "InvalidConvexProject" });
    }),
  { tags },
);

it.effect(
  "a failed strategy warns about live changes only after a confirmed push and preserves the error",
  () =>
    Effect.gen(function* () {
      const messages: string[] = [];
      const logger = Logger.make(({ message }) => {
        messages.push(String(message));
      });
      const error = { _tag: "PublishFailed", message: "publish failed" };
      const deploy = (afterPush: boolean) =>
        runPush(
          "Backend",
          () => Effect.void,
          (push) => Effect.andThen(afterPush ? push : Effect.void, Effect.fail(error)),
        ).pipe(Effect.provideService(Logger.CurrentLoggers, new Set([logger])), Effect.flip);
      expect(yield* deploy(false)).toBe(error);
      expect(messages).toEqual([]);
      expect(yield* deploy(true)).toBe(error);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain("Retry the same revision");
    }),
  { tags },
);

it.effect(
  "catching an uncertain commit cannot reissue it or report success",
  () =>
    Effect.gen(function* () {
      for (const failFirst of [true, false]) {
        let calls = 0;
        const unknown = new PushOutcomeUnknown({
          message: "lost reply",
          url: "https://example.convex.cloud",
        });
        const result = yield* Effect.flip(
          runPush(
            "Backend",
            (first) => {
              calls++;
              return first === failFirst ? Effect.fail(unknown) : Effect.void;
            },
            (push) =>
              Effect.gen(function* () {
                if (!failFirst) yield* push;
                yield* Effect.ignore(push);
                yield* Effect.ignore(push);
              }),
          ),
        );
        expect(result).toBe(unknown);
        expect(calls).toBe(failFirst ? 1 : 2);
      }
    }),
  { tags },
);

it(
  "the data model of a table with a list is one that Convex's own tools accept",
  () => {
    const Posts = Convex.Table(
      "posts",
      Schema.Struct({
        tags: Schema.Array(Schema.String),
        author: Schema.Struct({ name: Schema.String }),
      }),
      (table) => table.index("by_author", ["author.name"]),
    );
    const schema = Convex.schema(Posts);
    type Model = DataModelFromSchemaDefinition<typeof schema>;
    const accepted = <M extends GenericDataModel>(model?: M) => model;
    accepted<Model>();
    const stored: Model["posts"]["document"]["tags"] = [];
    stored.push("first");
    expect(stored).toEqual(["first"]);
  },
  { tags },
);

it.effect(
  "a list of functions becomes the modules a convex folder would export, with a typed reference to each",
  () =>
    Effect.gen(function* () {
      const here = { main: import.meta.url };
      class Add extends Convex.Mutation<Add>()("notes/write:add", {
        args: Schema.Struct({ body: Schema.String }),
        returns: Schema.Number,
        internal: true,
      }) {}
      const add = Convex.serve(
        Add,
        Layer.succeed(Add, ({ body }) => Effect.succeed(body.length)),
        here,
      );
      const count = () => queryGeneric({ args: {}, handler: () => 0 });
      const plain = Convex.serve("notes:count", count(), here);
      // A name that every object has already.
      const inherited = Convex.serve("constructor:count", count(), here);

      const modules = Convex.modules([add, plain, inherited]);
      expect(modules).toEqual({
        "notes/write": { add },
        notes: { count: plain },
        constructor: { count: inherited },
      });
      expect(modules["notes/write"].add.isInternal).toBe(true);
      expect(() => Convex.serve("notes:total", plain, here)).toThrow(
        'already served as "notes:count"',
      );

      const reference = Convex.reference(Add);
      expect(getFunctionName(reference)).toBe("notes/write:add");
      reference satisfies FunctionReference<"mutation", "internal", { body: string }, number>;
      // @ts-expect-error -- the function is internal
      reference satisfies FunctionReference<"mutation", "public">;
    }),
  { tags },
);
