/**
 * Type-level regressions for middleware lists, which run in declaration order
 * (#3413): what an entry provides satisfies what a later entry requires.
 */
import * as Domain from "@alchemy.run/domain";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Rpc from "effect/rpc/Rpc";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";

type Equals<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assertType = <T extends true>(_: T) => {};

class Principal extends Context.Service<Principal, string>()("Test/Principal") {}

class Unauthenticated extends Domain.Rejection("Unauthenticated") {}
class Banned extends Domain.Rejection("Banned") {}

/** Authenticates the caller and provides who they are. */
class Session extends RpcMiddleware.Service<Session, { provides: Principal }>()("Test/Session", {
  error: Unauthenticated,
}) {}
/** Refuses banned callers: it reads the Principal an earlier entry provides. */
class BanCheck extends RpcMiddleware.Service<BanCheck, { requires: Principal }>()("Test/BanCheck", {
  error: Banned,
}) {}

class Posted extends Domain.Event("Posted", { text: Schema.String }) {}

class Post extends Domain.Command("Post", {
  middleware: [Session, BanCheck],
  input: { id: Schema.String, text: Schema.String },
  events: [Posted],
}) {}

// Session runs first and provides the Principal BanCheck requires, so the
// command's RPC requires nothing more.
assertType<Equals<Rpc.ExtractRequires<typeof Post.rpc, "Post">, never>>(true);
assertType<Equals<Rpc.ExtractProvides<typeof Post.rpc, "Post">, Principal>>(true);

class PostUnchecked extends Domain.Command("PostUnchecked", {
  middleware: [BanCheck, Session],
  input: { id: Schema.String, text: Schema.String },
  events: [Posted],
}) {}

// Listed first, BanCheck runs before Session provides anything: what it
// requires is still required.
assertType<Equals<Rpc.ExtractRequires<typeof PostUnchecked.rpc, "PostUnchecked">, Principal>>(true);

class Editor extends Context.Service<Editor, string>()("Test/Editor") {}
/** Provides the editor: only some commands have it. */
class EditorSession extends RpcMiddleware.Service<EditorSession, { provides: Editor }>()(
  "Test/EditorSession",
) {}

class Edit extends Domain.Command("Edit", {
  middleware: [Session, EditorSession],
  input: { text: Schema.String },
  events: [Posted],
}) {}
class Import extends Domain.Command("Import", {
  input: { id: Schema.String, text: Schema.String },
  events: [Posted],
}) {}

// An aggregate's `keyOf` is one function for all its commands: it may require
// only the context every one of them provides.
assertType<Equals<Domain.Command.SharedContextOf<typeof Post | typeof Edit>, Principal>>(true);
assertType<Equals<Domain.Command.SharedContextOf<typeof Post | typeof Import>, never>>(true);
assertType<Equals<Domain.Command.SharedContextOf<typeof Edit>, Principal | Editor>>(true);

const fold = { Posted: (state: {}) => state };

/** Every command provides the Principal. */
class Feed extends Domain.Aggregate("Feed", {
  id: Schema.String,
  state: Schema.Struct({}),
  initial: {},
  commands: [Post, Edit],
  keyOf: Effect.fn(function* () {
    return yield* Principal;
  }),
  decide: {
    Post: (_, command) => [Posted.make({ text: command.text })],
    Edit: (_, command) => [Posted.make({ text: command.text })],
  },
  evolve: fold,
}) {}

/** Only `Edit` provides the Editor, so `keyOf` reads it as an option. */
class Drafts extends Domain.Aggregate("Drafts", {
  id: Schema.String,
  state: Schema.Struct({}),
  initial: {},
  commands: [Post, Edit],
  keyOf: Effect.fn(function* () {
    const editor = yield* Effect.serviceOption(Editor);
    return Option.getOrElse(editor, () => "none");
  }),
  decide: {
    Post: (_, command) => [Posted.make({ text: command.text })],
    Edit: (_, command) => [Posted.make({ text: command.text })],
  },
  evolve: fold,
}) {}

class Unrouted extends Domain.Aggregate("Unrouted", {
  id: Schema.String,
  state: Schema.Struct({}),
  initial: {},
  commands: [Post, Edit],
  // @ts-expect-error Post does not provide the Editor
  keyOf: Effect.fn(function* () {
    return yield* Editor;
  }),
  decide: {
    Post: (_, command) => [Posted.make({ text: command.text })],
    Edit: (_, command) => [Posted.make({ text: command.text })],
  },
  evolve: fold,
}) {}

class Sessionless extends Domain.Aggregate("Sessionless", {
  id: Schema.String,
  state: Schema.Struct({}),
  initial: {},
  commands: [Post, Import],
  // @ts-expect-error Import has no middleware, so it provides no Principal
  keyOf: Effect.fn(function* () {
    return yield* Principal;
  }),
  decide: {
    Post: (_, command) => [Posted.make({ text: command.text })],
    Import: (_, command) => [Posted.make({ text: command.text })],
  },
  evolve: fold,
}) {}

void [Feed, Drafts, Unrouted, Sessionless];

class Share extends Domain.Command("Share", {
  middleware: [Session],
  input: { to: Schema.String },
  events: [Posted],
}) {}

/** A decision has one command, so its `keyOf` may read all that command provides. */
class Sharing extends Domain.Decision(Share, {
  reads: { from: Feed, to: Feed },
  keyOf: Effect.fn(function* (command) {
    return { from: yield* Principal, to: command.to };
  }),
  decide: () => [],
}) {}

class Oversharing extends Domain.Decision(Share, {
  reads: { from: Feed, to: Feed },
  // @ts-expect-error Share does not provide the Editor
  keyOf: Effect.fn(function* (command) {
    return { from: yield* Editor, to: command.to };
  }),
  decide: () => [],
}) {}

void [Sharing, Oversharing];

/** A transition is given every command's step, so it may read only what all of them provide. */
class Reviewed extends Domain.Aggregate("Reviewed", {
  id: Schema.String,
  state: Schema.Struct({}),
  initial: {},
  transitions: {
    SentBySomeone: Effect.fn(function* () {
      return (yield* Principal) !== "";
    }),
    EditedByAnEditor: Effect.fn(function* ({ command }) {
      return command._tag !== "Edit" || Option.isSome(yield* Effect.serviceOption(Editor));
    }),
  },
  commands: [Post, Edit],
  keyOf: () => "one",
  decide: {
    Post: (_, command) => [Posted.make({ text: command.text })],
    Edit: (_, command) => [Posted.make({ text: command.text })],
  },
  evolve: fold,
}) {}

class Unreviewed extends Domain.Aggregate("Unreviewed", {
  id: Schema.String,
  state: Schema.Struct({}),
  initial: {},
  transitions: {
    // @ts-expect-error Post does not provide the Editor
    EditedByAnEditor: Effect.fn(function* () {
      return (yield* Editor) !== "";
    }),
  },
  commands: [Post, Edit],
  keyOf: () => "one",
  decide: {
    Post: (_, command) => [Posted.make({ text: command.text })],
    Edit: (_, command) => [Posted.make({ text: command.text })],
  },
  evolve: fold,
}) {}

void [Reviewed, Unreviewed];
