// Compile-only checks for the registration boundary and typed clients.
import * as Convex from "@alchemy.run/convex";
import * as ConvexUI from "@alchemy.run/convex/EffectUI";
import { useMutation, useQuery } from "@alchemy.run/convex/React";
import { type FunctionArgs } from "convex/server";
import * as Effect from "effect/Effect";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Command from "effect/ui/Command";
import ArchiveLive, { Archive, Copy, CopyLive } from "./archive.ts";
import { Press, handlers } from "./Backend.ts";
import { Diagnostics, HealthLive } from "./Diagnostics.ts";
import { Health, HealthLive as StatusLive, HttpOnly } from "./HttpOnly.ts";
import { Library as MixedLibrary } from "./Library.ts";
import { Print } from "./print.ts";
import { Publish } from "./publish.ts";
import { Read, ReadLive } from "./read.ts";

export const typeChecks = () => {
  // Each native service is specific to the calling function, even when the
  // SDK objects have overlapping fields.
  // @ts-expect-error a query cannot acquire a mutation context
  Layer.succeed(Read, () => Effect.as(Convex.MutationCtx, { title: "", headlines: [] }));
  // @ts-expect-error a mutation only receives the mutation key
  Layer.succeed(Publish, () => Effect.asVoid(Convex.QueryCtx));
  // @ts-expect-error a mutation cannot acquire an action context
  Layer.succeed(Publish, () => Effect.asVoid(Convex.ActionCtx));
  // @ts-expect-error a Node action cannot acquire a database context
  Layer.succeed(Print, () => Effect.as(Convex.QueryCtx, "printed"));
  const inNode = { main: import.meta.url, runtime: "node" } as const;
  Layer.succeed(Print, { ...inNode, handler: () => Effect.succeed("printed") });
  // @ts-expect-error the same for a Node.js handler
  Layer.succeed(Print, { ...inNode, handler: () => Effect.as(Convex.QueryCtx, "printed") });
  // @ts-expect-error the default runtime's bundle must know which file to leave out
  Layer.succeed(Print, { runtime: "node", handler: () => Effect.succeed("printed") });
  // @ts-expect-error Convex runs only actions in Node.js
  Layer.succeed(Publish, { ...inNode, handler: () => Effect.void });
  // @ts-expect-error the implementation says where it runs, not the declaration
  Convex.Action()("print:other", { runtime: "node" });
  // @ts-expect-error an HTTP action cannot acquire a database context
  Layer.succeed(Health, () => Effect.as(Convex.MutationCtx, "ok"));
  // @ts-expect-error the native query database is read-only
  Convex.QueryCtx.useSync((ctx) => ctx.db.insert("headlines", { headline: "wrong" }));
  // @ts-expect-error an action can only access the database through other functions
  Convex.ActionCtx.useSync((ctx) => ctx.db);
  const Early = Convex.Server("Early", { functions: [], http: [Health] });
  const early = Layer.effect(
    Health,
    Effect.as(Convex.ActionCtx, () => Effect.succeed("ok")),
  );
  // @ts-expect-error the handler Layer is initialized outside of any invocation
  Early.make({ main: import.meta.url }, early);
  class Item extends Convex.HttpAction<Item>()({
    method: "GET",
    path: "/items/:id",
    params: { id: Schema.String },
    success: Schema.String,
    error: Schema.String.pipe(HttpApiSchema.asText(), HttpApiSchema.status(404)),
  }) {}
  const ItemLive = Layer.succeed(Item, ({ params }) =>
    params.id === "missing" ? Effect.fail("missing") : Effect.succeed(params.id.toUpperCase()),
  );
  const Items = Convex.Component("items", { functions: [], http: [Item, Health] });
  // @ts-expect-error the component still needs Health
  Items.make({ main: import.meta.url }, ItemLive);
  const Root = Convex.Server("Root", { functions: [], http: [Health, Item] });
  // @ts-expect-error the server needs both actions
  Root.make({ main: import.meta.url }, StatusLive);
  Items.make({ main: import.meta.url }, Layer.mergeAll(ItemLive, StatusLive));
  // @ts-expect-error the old standalone constructor is no longer exported
  Convex.Functions;
  const folder = Convex.Server.fromDirectory("Functions", { rootDir: "." });
  // @ts-expect-error a directory supplies its own implementations
  folder.make;
  // @ts-expect-error a directory needs a deployment or backend
  folder.deploy({});
  // @ts-expect-error a directory cannot include a second source of functions
  Convex.Server.fromDirectory("Mixed", { rootDir: ".", functions: [Publish] });
  const library = Convex.api<typeof MixedLibrary>();
  const valid: FunctionArgs<typeof library.existing.greet> = { name: "Reader" };
  void valid;
  // @ts-expect-error native functions keep their argument types
  const invalid: FunctionArgs<typeof library.existing.greet> = { name: 123 };
  void invalid;
  const source = { main: import.meta.url };
  // @ts-expect-error the other HTTP actions are missing
  HttpOnly.make(source, StatusLive);
  // @ts-expect-error Health returns a string
  Layer.succeed(Health, () => Effect.succeed(42));
  // @ts-expect-error local components require both groups too
  Diagnostics.make(source, HealthLive);
  // @ts-expect-error a single handler cannot implement the whole server
  Press.make(source, Layer.mergeAll(ReadLive, ArchiveLive));
  // @ts-expect-error the archive needs its nested component
  Archive.make(source, CopyLive);
  // @ts-expect-error Press needs its archive implementation
  Press.make(source, handlers);
  const closed: Layer.Layer<typeof Press.registration.Identifier> = Press.make(
    source,
    Layer.mergeAll(handlers, ArchiveLive),
  );
  const first = Archive.mount({ name: "first" });
  const second = Archive.mount({ name: "second" });
  const Library = Convex.Server("Library", { functions: [], components: [first, second] });
  Library.make(source, ArchiveLive);
  // @ts-expect-error installed aliases still require the original component Layer
  Library.make(source, Layer.empty);
  // @ts-expect-error a mounted component still checks its arguments
  first.run(Copy, { headline: 123 });
  // @ts-expect-error a mounted component can call only its declared public functions
  second.run(Publish, {});
  // @ts-expect-error only the definition owns the implementation
  first.make(source, CopyLive);
  // @ts-expect-error a component can only call functions in its public API
  Archive.run(Publish, {});
  // @ts-expect-error the archive expects a string headline
  Archive.run(Copy, { headline: 123 });
  // @ts-expect-error a deployment root cannot be mounted as a child
  Convex.Server("Other", { functions: [], components: [Press] });
  // @ts-expect-error the deployment root has no mount operation
  Press.mount({ name: "nested" });
  const routes = Convex.Component("routes", { functions: [], httpPrefix: "/routes" });
  const Mounted = Convex.Server("Mounted", {
    functions: [],
    components: [routes.mount({ name: "copy" })],
  });
  Mounted.make(source, routes.make(source, Layer.empty));
  // @ts-expect-error component public functions are callable only by their parent
  Convex.api<typeof Archive>();
  const api = Convex.api<typeof Press>();
  const none: FunctionArgs<typeof api.press.read> = {};
  void none;
  // A function without arguments is called without them, wherever the call is.
  Convex.run(Read);
  Convex.schedule(Publish);
  Convex.schedule(Publish, {}, { after: "1 hour" });
  const fromWorker = (query: Convex.RunQueryClient) => query(Read);
  void fromWorker;
  // @ts-expect-error `Copy` takes a headline
  Convex.run(Copy);
  // @ts-expect-error so does its component
  Archive.run(Copy);
  // @ts-expect-error a handler without arguments cannot read one
  Layer.succeed(Read, ({ headline }) => Effect.succeed({ title: headline, headlines: [] }));
  class Refuse extends Convex.Mutation<Refuse>()("press:refuse", { error: Schema.String }) {}
  // @ts-expect-error Health does not declare the failure of Refuse
  Layer.succeed(Health, () => Effect.as(Convex.run(Refuse), "ok"));
  Layer.succeed(Item, () => Effect.as(Convex.run(Refuse), "ok"));
  class Rename extends Convex.Mutation<Rename>()("press/titles:rename", {
    args: Schema.Struct({ title: Schema.String }),
    error: Schema.TaggedStruct("TitleTaken", { by: Schema.String }),
  }) {}
  const Titles = Convex.Server("Titles", { functions: [Rename] });
  const titles = Convex.api<typeof Titles>().press.titles;
  const taken = (error: Convex.FunctionError<typeof titles.rename>) => error.by;
  void taken;
  class RenameTitle extends ConvexUI.Mutation<RenameTitle>()(titles.rename) {}
  class Headlines extends ConvexUI.Query<Headlines>()(api.press.read) {}
  RenameTitle.make({ title: "Evening" }).pipe(
    Command.match({
      onSuccess: () => "renamed",
      onFailure: (error) => (error._tag === "TitleTaken" ? error.by : error.message),
    }),
  );
  // @ts-expect-error the title is missing
  RenameTitle.make({});
  RenameTitle.make({ title: "Evening" }).pipe(
    Command.match({
      onSuccess: () => "renamed",
      // @ts-expect-error the mutation declares no such error
      onFailure: (error) => (error._tag === "Taken" ? "" : ""),
    }),
  );
  // @ts-expect-error a query is not a command
  ConvexUI.Mutation()(api.press.read);
  const both: Layer.Layer<RenameTitle | Headlines, never, ConvexUI.Client> = Layer.mergeAll(
    RenameTitle.layer,
    Headlines.layer,
  );
  void both;
  // @ts-expect-error the query's Layer is missing
  const one: typeof both = RenameTitle.layer;
  void one;
  const read = useQuery(api.press.read);
  // @ts-expect-error the result can still be loading
  read.value;
  if (read._tag === "Success") read.value.headlines.join();
  const rename = useMutation(titles.rename);
  // @ts-expect-error the title is missing
  void rename();
  void rename({ title: "Evening" }).then((renamed) =>
    renamed._tag === "Failure" && renamed.error._tag === "TitleTaken" ? renamed.error.by : "",
  );
  // @ts-expect-error a browser cannot access internal functions
  api.press.publish;
  // @ts-expect-error a component's functions do not belong to the app's API
  api.entries.copy;
  return closed;
};
