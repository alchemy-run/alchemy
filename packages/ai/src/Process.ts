import { BoundTypeId, isBound } from "alchemy/Binding";
import { calling, framed, refer } from "alchemy/CapabilityGraph";
import type { HttpEffect } from "alchemy/HttpEffect";
import * as RequestContext from "alchemy/RequestContext";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { SandboxGrantTypeId, type SandboxGrant, type SandboxGrantable } from "alchemy/Sandbox";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import {
  HttpServerRequest as HttpServerRequestTag,
  type HttpServerRequest,
} from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { CodeMode, isCodeMode, type CodeModeConvention, type CodeModeGroup } from "./CodeMode.ts";
import {
  Harness,
  HarnessError,
  type Engine,
  type EngineSession,
  type ResumableEngineOptions,
  type EngineValues,
  type HistoryOptions,
  type Reply,
  type SendOptions,
  type SessionEvent,
  type SessionPage,
} from "./Harness.ts";
import { isMcpServer, type McpServerClass } from "./McpServer.ts";
import {
  around,
  asSession,
  type Checks,
  failureWith,
  identified,
  needsAs,
  type Provides,
} from "./Middleware.ts";
import { isModel, type AnyModel, type ModelClass, type ModelService } from "./Model.ts";
import type { SandboxGrantEnv, Sandboxes } from "./Sandbox.ts";
import type { SessionAction, SessionRequest, SessionSocket, SessionState } from "./Session.ts";
import {
  threadStateKey,
  threadStateOf,
  threadStateStoreOf,
  type AnyThreadState,
  type ThreadStateOf,
  type ThreadStateStore,
} from "./ThreadState.ts";
import {
  isTool,
  isToolGroup,
  ownTool,
  ToolCall,
  type AnyTool,
  type ToolHandler,
  type ToolSpec,
  type InlineTool,
  type SandboxesFor,
  type ToolClass,
  ToolGroup,
  type ToolTagClass,
} from "./Tool.ts";

const ProcessTypeId = "~alchemy/AI/Process" as const;
const SelfTypeId = "~alchemy/AI/Self" as const;
/** The key under which a process says how its sessions are hosted, each in an instance of its own. */
export const HostedTypeId = "~alchemy/AI/Hosted" as const;
/** The key under which a term of another package says what mentioning it gives. */
export const MentionTypeId = "~alchemy/AI/Mention" as const;

/** The process a piece of prose belongs to: mention it to let the process start more of itself. */
export interface Self {
  readonly [SelfTypeId]: true;
}

/**
 * The process being described. Mention it to let a session start more
 * sessions of its own process.
 *
 * **Example:** A process that splits its work
 * ```typescript
 * export class Research extends AI.Process<Research>()("Research", {
 *   description: "Answer one question about the code.",
 * })`
 *   Answer the question you are given. If it is too broad, start a ${AI.Self} for each part.
 * ` {}
 * ```
 */
export const Self: Self = { [SelfTypeId]: true };

/**
 * What a term of another package gives a process that mentions it: the name
 * the model reads, and the tools the process may call.
 */
export interface Mentionable<R = never, As = never> {
  readonly [MentionTypeId]: {
    readonly name: string;
    readonly tools: Effect.Effect<ReadonlyArray<AnyTool>, never, R>;
    /**
     * Whether the term's tools act as someone: each call then runs with the
     * request context its session was started with in its fiber, for the
     * term's own middleware to read where it runs them.
     */
    readonly acts?: boolean;
  };
  /** Phantom: what a session of a process that mentions the term must be started as. */
  readonly "~as"?: As;
}

/** What a session acts as, as it is stored. */
export type Stored = Readonly<Record<string, unknown>>;

const DelegationTypeId = "~alchemy/AI/Delegation" as const;

/** Whether a process was given this tool to follow or start others, and no prose lists it. @internal */
export const isDelegation = (u: unknown): boolean =>
  typeof u === "object" && u !== null && DelegationTypeId in u;

/** @internal */
export const isMentionable = (u: unknown): u is Mentionable<unknown> =>
  (typeof u === "object" || typeof u === "function") && u !== null && MentionTypeId in u;

/**
 * A mention written as `() => Board.LabelIssue`: an arrow function, which
 * has no prototype, and none of the terms a mention may be. It is read when
 * the prose is first used, so the prose can mention a module that imports
 * the prose's own.
 */
const isThunk = (u: unknown): u is () => unknown =>
  typeof u === "function" &&
  u.length === 0 &&
  !Object.hasOwn(u, "prototype") &&
  !isMentionable(u) &&
  !(ProcessTypeId in u) &&
  !(SelfTypeId in u);

/**
 * A process's prose. Each mention written as a thunk is read once, when the
 * prose is first used.
 */
const define = (
  name: string,
  description: string,
  strings: ReadonlyArray<string>,
  refs: ReadonlyArray<unknown>,
  actorKeys: ReadonlyArray<string>,
): Definition => {
  let read: ReadonlyArray<unknown> | undefined;
  return {
    name,
    description,
    actorKeys,
    strings: [...strings],
    get refs() {
      return (read ??= refs.map((ref) => (isThunk(ref) ? ref() : ref)));
    },
  };
};

/** A session that acts as someone was sent a message before it was started. */
export class NotStarted extends Data.TaggedError("NotStarted")<{
  readonly process: string;
  readonly key: string;
}> {}

/** One running instance of a process. */
export interface Session {
  /**
   * Give the session a message and return once it is stored, without
   * waiting for the answer. A session that is working reads it when its turn
   * ends. The session works on, and resumes if its host is evicted.
   */
  readonly send: (
    text: string,
    options?: SendOptions,
  ) => Effect.Effect<void, NotStarted | HarnessError, RuntimeContext>;
  /**
   * Give a working session a message to read at its next step, without
   * ending its turn. A session with nothing running starts a turn, as `send`
   * does. A harness that cannot steer queues the message.
   */
  readonly steer: (
    text: string,
    options?: Pick<SendOptions, "requestId">,
  ) => Effect.Effect<void, NotStarted | HarnessError, RuntimeContext>;
  /** Take back a queued message, by the `id` a `status` event lists it with. */
  readonly withdraw: (id: string) => Effect.Effect<void, HarnessError, RuntimeContext>;
  /** Stop the turn that is running. The session keeps its transcript and its queue. */
  readonly interrupt: Effect.Effect<void, HarnessError, RuntimeContext>;
  /**
   * What the session is doing, live. The first event is its `status`:
   * whether it is working, and what is queued. Then every stored item after
   * `after`, then each new item and each change of status as it happens. A
   * `live` event carries what the running turn has not stored yet: the
   * answer so far, and the tool calls that are running.
   *
   * Reading a session nobody sent anything opens it, idle, so its first
   * message is reported too. One that acts as someone must be started first.
   * From outside a hosted session's instance, the stream asks the instance
   * again every second: to have events pushed, `serve` the session.
   */
  readonly events: (options?: {
    readonly after?: number;
  }) => Stream.Stream<SessionEvent, HarnessError, RuntimeContext>;
  /**
   * Where the session stands now: whether it is working, what is queued,
   * and `live`, what the running turn has not stored yet. A session nobody
   * sent anything is idle.
   */
  readonly status: Effect.Effect<SessionState, HarnessError, RuntimeContext>;
  /**
   * Serve the session to a front end over a WebSocket: answer `request`,
   * an upgrade, with a socket the session's object holds. The object pushes
   * every event to it as JSON text (`SessionFrame`), starting after the
   * item `after`, and can hibernate while the session is idle. Read it with
   * `@alchemy.run/ai/SessionClient`.
   *
   * A front end may only read, unless `allow` lists what it may do. Decide
   * who the caller is before you call it: a browser sends its cookies with
   * an upgrade from any site, so where a cookie says who the caller is and
   * `allow` is set, list the page's `origins`. Answers `501` where sessions
   * are not hosted on objects that hold sockets.
   *
   * A socket is first sent every item after `after`. For a long session,
   * give `tail`: only its last items are sent first.
   */
  readonly serve: (
    request: HttpServerRequest,
    options?: ServeOptions,
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    HarnessError,
    RuntimeContext | Scope.Scope
  >;
  /** A page of the transcript: the items the session has stored. */
  readonly history: (
    options?: HistoryOptions,
  ) => Effect.Effect<SessionPage, HarnessError, RuntimeContext>;
  /** `send`, then wait for the answer, through every tool call it takes. */
  readonly prompt: (
    text: string,
    options?: SendOptions,
  ) => Effect.Effect<Reply, NotStarted | HarnessError, RuntimeContext>;
  /**
   * The session's value of a declared state (`AI.ThreadState`): what its tools
   * read and write as `Phase.get` and `Phase.set`. A session nobody started
   * has the state's `initial`.
   */
  readonly state: <S extends AnyThreadState>(
    state: S,
  ) => ThreadStateOf<S["spec"]["initial"], NotStarted | HarnessError>;
}

/** How `serve` serves a session to a front end. */
export interface ServeOptions {
  /**
   * Send only the items after this `seq`.
   *
   * @default the request's `after` query parameter, or 0
   */
  readonly after?: number;
  /**
   * Send only the last `tail` items stored so far, then what follows: where
   * a long session's page starts. `after` wins when both are set.
   *
   * @default the request's `tail` query parameter, or every item
   */
  readonly tail?: number;
  /**
   * The origins a browser's page may ask from, as its `Origin` header says
   * (`https://app.example.com`). A request from another is answered `403`.
   * Set it where a cookie says who the caller is: a browser sends cookies
   * with an upgrade from any site. A request with no `Origin`, which no
   * browser sends, is served.
   *
   * @default every origin
   */
  readonly origins?: ReadonlyArray<string>;
  /**
   * What the front end may do to the session over the socket.
   *
   * @default [] (it may only read)
   */
  readonly allow?: ReadonlyArray<SessionAction>;
}

/** What starting a session takes. */
export type StartOptions<As = never> = {
  /** The model the session runs on. It must be one the process mentions. @default the `AI.DefaultModel` */
  readonly model?: AnyModel;
} & ([As] extends [never]
  ? {}
  : {
      /**
       * Who the session acts as, for everything it ever does: the request
       * context of the commands and views its process mentions. It is kept
       * with the session and never shown to the model.
       */
      readonly as: Context.Context<As>;
    });

type StartArgs<As> = [As] extends [never] ? [options?: StartOptions] : [options: StartOptions<As>];

/** What yielding a process gives: a way to start sessions and reach them. */
export interface ProcessClient<As = never> {
  /**
   * Make the session with this key: on the model, and acting as who, it is
   * started with. Starting a key that already started does nothing. A
   * session that acts as nobody need not be started.
   */
  readonly start: (
    key: string,
    ...args: StartArgs<As>
  ) => Effect.Effect<void, HarnessError, RuntimeContext>;
  /** The session with this key. Nothing runs until it is used. */
  readonly get: (key: string) => Session;
  /**
   * Delete the session with this key: stop the turn that is running, then
   * remove everything stored for it. Its transcript, what is queued for it,
   * who it acts as and its sandbox are gone from the harness's storage.
   *
   * The key is then as if it was never used: its `history` is empty and its
   * `status` idle, and a message sent to it starts a new session (one that
   * acts as someone must be started again). Deleting a key nobody used does
   * nothing, so a retried delete is harmless.
   */
  readonly delete: (key: string) => Effect.Effect<void, HarnessError, RuntimeContext>;
}

/** What a process is made of. */
interface Definition {
  readonly name: string;
  readonly description: string;
  /** The keys of the request context its sessions act as. */
  readonly actorKeys: ReadonlyArray<string>;
  readonly strings: ReadonlyArray<string>;
  readonly refs: ReadonlyArray<unknown>;
}

/** What a process's tag holds: its client and, where the prose is local, the prose. */
export type ProcessService<As = never> = ProcessClient<As> & {
  /** @internal */
  readonly "~definition"?: Definition;
  /** @internal Whether the harness has the session with this key. */
  readonly "~exists"?: (key: string) => Effect.Effect<boolean, HarnessError, RuntimeContext>;
  /** @internal A model the process may run on, by name. */
  readonly "~model"?: (name: string) => AnyModel | undefined;
  /** @internal Where the session with this key keeps its state. */
  readonly "~state"?: (
    key: string,
  ) => Effect.Effect<ThreadStateStore["Service"], NotStarted | HarnessError, RuntimeContext>;
};

/** A process declared by name, as a host reads it. */
export interface DeclaredProcess extends Context.Key<unknown, ProcessService<any>> {
  readonly processName: string;
  readonly [HostedTypeId]: Hosted;
}

/**
 * Every process declared by name in this program, by its key. A host is
 * given a Layer, which does not say which processes it provides: it finds
 * them here.
 *
 * @internal
 */
export const declared = new Map<string, DeclaredProcess>();

/** A value that crosses from a session's object to its callers. */
type Wire = unknown;

/** How a process's client reaches the instances of its sessions. */
interface Remote {
  readonly call: (
    key: string,
    method: string,
    ...args: ReadonlyArray<Wire>
  ) => Effect.Effect<Wire, never, RuntimeContext>;
  /**
   * Forward the current request's WebSocket upgrade to the instance of the
   * session `key`, with what its socket is kept with. Absent where
   * instances hold no sockets.
   */
  readonly connect?: (key: string, attachment: string) => HttpEffect;
}

/**
 * How a host runs a process with each session in an instance of its own
 * (`AI.MemorySessions`, `AICloudflare.DurableObjectSessions`). `serve` is one
 * session's methods inside its instance, and `client` what everything else
 * holds.
 *
 * @internal
 */
export interface Hosted {
  readonly name: string;
  readonly serve: (
    service: unknown,
    key: string,
  ) => Readonly<
    Record<string, (...args: ReadonlyArray<any>) => Effect.Effect<Wire, never, RuntimeContext>>
  >;
  /** One session inside its instance, as itself: what its socket follows and acts on. */
  readonly session: (service: unknown, key: string) => Session;
  readonly client: (remote: Remote) => unknown;
}

// A group's members may be Domain mentions, so each is asked as prose would ask it.
type ToolRequires<T> =
  T extends CodeModeGroup<infer Inner>
    ? CodeModeConvention | Requires<Inner[number]>
    : T extends McpServerClass<infer Service, any>
      ? Service
      : T extends ToolGroup<infer Tools>
        ? Requires<Tools[number]>
        : T extends ToolTagClass<infer Service, any>
          ? Service
          : T extends ToolClass<any, any, any, infer Requires>
            ? Requires
            : T extends InlineTool<any, infer Spec, infer Uses>
              ? SandboxesFor<Uses> | Checks<Spec["middleware"]>
              : never;

/** What running a process that mentions `M` requires. */
export type Requires<M> = M extends Self | string | number
  ? never
  : M extends { readonly [ProcessTypeId]: "tag"; readonly "~process": infer Service }
    ? Service
    : M extends { readonly [ProcessTypeId]: "inline"; readonly "~requires": infer R }
      ? R
      : M extends ModelClass<infer Service, any>
        ? Service
        : M extends {
              readonly [MentionTypeId]: { readonly tools: Effect.Effect<any, any, infer R> };
            }
          ? R
          : M extends Effect.Effect<SandboxGrantable, any, infer R>
            ? R | Sandboxes
            : M extends () => infer Mentioned
              ? Requires<Mentioned>
              : ToolRequires<M>;

/** What a session of a process that mentions `M` must be started as. */
export type Acts<M> = M extends { readonly "~acts": infer As }
  ? As
  : M extends { readonly [MentionTypeId]: unknown; readonly "~as"?: infer As }
    ? Exclude<As, undefined>
    : M extends ModelClass<any, any, infer Ms>
      ? Provides<Ms>
      : M extends ToolGroup<infer Tools>
        ? Acts<Tools[number]>
        : M extends CodeModeGroup<infer Inner>
          ? Acts<Inner[number]>
          : M extends { readonly spec: { readonly middleware?: infer Ms } }
            ? Provides<Ms>
            : M extends () => infer Mentioned
              ? Acts<Mentioned>
              : never;

/** The model sessions run on when nobody chose one. */
export interface DefaultModel {
  readonly _: unique symbol;
}

// oxlint-disable-next-line effecttsgo/service-not-as-class -- the tag is also the function that makes its Layer
const DefaultModelKey = Context.Service<DefaultModel, { readonly model: AnyModel }>(
  "AI.DefaultModel",
);

/**
 * The model every session runs on unless its starter, or a later message,
 * names another. Every process requires it.
 *
 * **Example:** Sessions run on `Smart` by default
 * ```typescript
 * export const Live = EngineerLive.pipe(
 *   Layer.provide(Layer.mergeAll(Pi.HarnessLive, AI.DefaultModel(Smart), SmartLive)),
 * );
 * ```
 */
export const DefaultModel: Context.Service<DefaultModel, { readonly model: AnyModel }> &
  (<Service>(
    model: ModelClass<Service, string, any>,
  ) => Layer.Layer<DefaultModel, never, Service>) = Object.setPrototypeOf(function DefaultModel(
  model: AnyModel,
) {
  return (model as Context.Key<unknown, unknown>).pipe(
    Effect.service,
    Effect.as({ model }),
    Layer.effect(DefaultModelKey),
  );
}, DefaultModelKey);

/** A process whose prose is on its class. Yielding it requires what the prose mentions. */
export interface InlineProcess<
  Name extends string,
  R,
  As = never,
  Refs extends ReadonlyArray<unknown> = ReadonlyArray<unknown>,
> extends Effect.Effect<ProcessClient<As>, never, R> {
  readonly [ProcessTypeId]: "inline";
  readonly processName: Name;
  /** @internal */
  readonly definition: Definition;
  /** Phantom: what yielding the process requires. */
  readonly "~requires": R;
  /** Phantom: what a session of the process must be started as. */
  readonly "~acts": As;
  /** Phantom: what the prose mentions, for a host that provides some of it another way. */
  readonly "~refs"?: Refs;
}

/** A process declared by name. A Layer gives it its prose. */
export interface ProcessTag<Service, Name extends string, As = never> extends Context.ServiceClass<
  Service,
  `AI.Process/${Name}`,
  ProcessService<As>
> {
  readonly [ProcessTypeId]: "tag";
  readonly processName: Name;
  readonly description: string | undefined;
  /** Phantom: the service a process that mentions this one requires. */
  readonly "~process": Service;
  /** Phantom: what a session of the process must be started as. */
  readonly "~acts": As;
  /** @internal How a domain model hosts the process. */
  readonly [HostedTypeId]: Hosted;
  /**
   * Give the process its prose. Each Layer is one way to carry the process
   * out: its own words, tools, models and other processes. It requires
   * what the prose mentions.
   *
   * A mention may be a thunk, `${() => Board.LabelIssue}`, read when the
   * prose is first used. Write one when the mentioned module imports this
   * one, as a Domain model whose policy holds the process does.
   *
   * What the prose mentions may need a session to be started as no more
   * than the process declares with `as`: a mention behind middleware that
   * provides something else is a type error here.
   */
  toLayer(options: {
    /** When to follow or start this process: what another process's model reads to choose it. */
    readonly description: string;
  }): <const Refs extends ReadonlyArray<unknown>>(
    strings: [Exclude<Acts<Refs[number]>, As>] extends [never]
      ? TemplateStringsArray
      : NotDeclaredAs<Exclude<Acts<Refs[number]>, As>>,
    ...refs: Refs
  ) => ProcessLayer<Service, Name, As, Refs>;
}

/** A process layer a remote host can inspect without opening a local harness. */
export interface ProcessLayer<
  Service,
  Name extends string,
  As,
  Refs extends readonly unknown[],
> extends Layer.Layer<Service, never, Requires<Refs[number]> | Harness | DefaultModel> {
  readonly process: ProcessTag<Service, Name, As>;
  readonly "~refs"?: Refs;
  /** @internal */
  readonly definition: Definition;
  readonly actorKeys: readonly string[];
}

function renderProcess(prose: Definition, mention: (ref: unknown) => string) {
  return dedent(prose.strings)
    .map((text, index) => (index < prose.refs.length ? text + mention(prose.refs[index]) : text))
    .join("");
}

/**
 * A process's prose mentions something its sessions would have to be started
 * as, which the declaration's `as` leaves out.
 */
export interface NotDeclaredAs<Missing> {
  readonly "~error": "The prose mentions something behind middleware that provides a request context this process does not declare in `as`";
  readonly missing: Missing;
}

/** Any process, structurally. */
export type AnyProcess =
  | InlineProcess<string, any, any>
  | {
      readonly [ProcessTypeId]: "tag";
      readonly key: string;
      readonly processName: string;
      readonly description: string | undefined;
    };

export const isProcess = (u: unknown): u is AnyProcess =>
  (typeof u === "object" || typeof u === "function") && u !== null && ProcessTypeId in u;

/** The prose of a process, written on its class. It may need no more than `as` declares. */
export type Prose<Name extends string, As = never> = <const Refs extends ReadonlyArray<unknown>>(
  strings: [Exclude<Acts<Refs[number]>, As>] extends [never]
    ? TemplateStringsArray
    : NotDeclaredAs<Exclude<Acts<Refs[number]>, As>>,
  ...refs: Refs
) => InlineProcess<Name, Requires<Refs[number]> | Harness | DefaultModel, As, Refs> &
  (new () => object);

/** The request context the tags in `as` stand for. */
type Declares<As> = [As] extends [never]
  ? never
  : As extends Context.Key<infer Id, any>
    ? Id
    : never;

/**
 * The declaration forms of a process. Extended as it is, the declaration
 * is a tag a Layer gives prose to; with a description, it also takes the
 * prose itself.
 */
export interface ProcessConstructor {
  <Service>(): <
    const Name extends string,
    const Description extends string | undefined = undefined,
    As extends Context.Key<any, any> = never,
  >(
    name: Name,
    options: {
      /**
       * When to follow or start this process: what another process's model
       * reads to choose it. Required to write the prose on the class;
       * otherwise it may be given with the prose, on `toLayer`.
       */
      readonly description?: Description;
      /**
       * What a session must be started as: the request context that the
       * middleware of what its prose mentions provides. Prose that needs
       * more is a type error. A middleware's types don't exist when the
       * process runs, so this list is also what a stored session is checked
       * against.
       */
      readonly as?: ReadonlyArray<As>;
    },
  ) => ProcessTag<Service, Name, Declares<As>> &
    ([Description] extends [string] ? Prose<Name, Declares<As>> : unknown);
}

/** A template's text with its shared indentation and outer blank lines removed. */
const dedent = (strings: ReadonlyArray<string>): ReadonlyArray<string> => {
  const lines = strings.join("\u0000").split("\n");
  const margin = lines
    .slice(1)
    .filter((line) => line.trim().length > 0)
    .reduce((least, line) => Math.min(least, line.length - line.trimStart().length), Infinity);
  const cut = Number.isFinite(margin) ? margin : 0;
  const text = [
    lines[0]!,
    ...lines
      .slice(1)
      .map((line) => line.slice(Math.min(cut, line.length - line.trimStart().length))),
  ]
    .join("\n")
    .replace(/^[ \t]*\n/, "")
    .replace(/\n[ \t]*$/, "");
  return text.split("\u0000");
};

/** `Engineer` as a tool name: `engineer`; `CodeReview` as `code_review`. */
const snake = (name: string): string =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .toLowerCase();

const definitionOf = (process: AnyProcess): Definition | undefined =>
  process[ProcessTypeId] === "inline" ? process.definition : undefined;

/** Static references needed before a remote host can provision its runtime layers. @internal */
export function* processReferences(
  prose: Definition,
  seen = new Set<Definition>(),
): Generator<{ prose: Definition; ref: unknown }> {
  if (seen.has(prose)) return;
  seen.add(prose);
  for (const ref of prose.refs) {
    yield { prose, ref };
    const child = isProcess(ref) && definitionOf(ref);
    if (child) yield* processReferences(child, seen);
  }
}

/**
 * What keeps the processes a prose reaches from being built: one that leads back
 * to itself through inline mentions, or two that share a name. @internal
 */
export const unbuildable = (root: Definition): string | undefined => {
  const done = new Set<Definition>();
  const cycle = (prose: Definition, path: ReadonlyArray<Definition>): string | undefined => {
    if (path.includes(prose)) {
      const names = [...path.slice(path.indexOf(prose)), prose].map(({ name }) => name);
      return `${names.join(" mentions ")}: an inline process can't lead back to itself. Mention AI.Self for a process's own sessions, or declare one of them with a Layer.`;
    }
    if (done.has(prose)) return undefined;
    done.add(prose);
    for (const ref of prose.refs) {
      const child = isProcess(ref) && definitionOf(ref);
      const found = child ? cycle(child, [...path, prose]) : undefined;
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const found = cycle(root, []);
  if (found !== undefined) return found;
  /** Whose name it is: a declared process is found by its name alone. */
  const named = new Map<string, Definition | "declared">([[root.name, root]]);
  for (const { ref } of processReferences(root)) {
    if (!isProcess(ref)) continue;
    const owner = definitionOf(ref) ?? "declared";
    const known = named.get(ref.processName);
    if (known === undefined) named.set(ref.processName, owner);
    else if (known !== owner && !(known === root && owner === "declared"))
      return `Two processes named "${ref.processName}" are mentioned under ${root.name}. Give each its own name, or share one declaration.`;
  }
  return undefined;
};

/** Under which a session started by another session is handed what that one acts as. */
const STORED = "~as" as const;

/** What `start` takes: its options, or what the starting session acts as, already stored. */
type StartWith = {
  readonly model?: AnyModel;
  readonly as?: Context.Context<never>;
  readonly [STORED]?: Stored;
};

/**
 * What another session's tool sends with: also what that one acts as. A harness
 * that runs elsewhere fails with `NotStarted` unless the session acts as the same,
 * and delivers the message to no other.
 */
type SendWith = SendOptions & { readonly [STORED]?: Stored };

/**
 * What the session with this id (`AI.ToolCall`'s `conversationId`) was
 * started as, read from where its harness keeps it. A harness reads it to
 * run a model round through the model's middleware.
 *
 * @internal
 */
export const storedAs = (
  values: EngineValues,
  conversationId: string,
): Effect.Effect<Stored | undefined, HarnessError, RuntimeContext> =>
  Effect.map(values.get(`as:${conversationId}`), (stored) =>
    stored === undefined ? undefined : (JSON.parse(stored) as Stored),
  );

/**
 * What a session acts as for one round on `model`. Refuses a session that was
 * started without all of what its tools and that model need now: a deploy may
 * have asked for more since, also while its turn was running.
 *
 * @internal
 */
export const actingOn = (
  values: EngineValues,
  options: Pick<ResumableEngineOptions, "identified">,
  session: { readonly id: string; readonly name: string },
  model: string,
): Effect.Effect<Stored | undefined, HarnessError, RuntimeContext> =>
  Effect.flatMap(storedAs(values, session.id), (as) =>
    options.identified(session.name, as, model)
      ? Effect.succeed(as)
      : Effect.fail(
          new HarnessError({
            message: `The session ${session.name} was started without all it acts as now. Delete it and start it with \`as\`.`,
          }),
        ),
  );

/**
 * How a session's `as` is stored for middleware of the tools and models it
 * uses: only what `as` holds, not what the caller's own request provides.
 *
 * @internal
 */
export const captureAs = (as: Context.Context<never>) =>
  Effect.setContext(RequestContext.capture, as);

/** What the session of the tool call being answered acts as. */
export const actingIn = (harness: Harness["Service"]) =>
  Effect.gen(function* () {
    const call = yield* ToolCall;
    const engine = yield* harness.open;
    return (yield* storedAs(engine.values, call.conversationId)) ?? {};
  }).pipe(Effect.orDie);

/** Read a tool whose middleware has already been applied by the process. @internal */
export const toolHandler = (
  tool: AnyTool,
  context: Context.Context<never>,
): Effect.Effect<ToolHandler<ToolSpec>> => {
  if ("handler" in tool) return Effect.succeed(tool.handler);
  if (tool.impl !== undefined)
    return Effect.provideContext(tool.impl, context as Context.Context<unknown>);
  return Effect.succeed(Context.getUnsafe(context, tool as never) as ToolHandler<ToolSpec>);
};

/** Resolve an AI.Tool and apply its middleware to decoded arguments. @internal */
export const resolveTool = (
  tool: AnyTool,
  context: Context.Context<never>,
  identity: Effect.Effect<Stored | undefined, never, ToolCall | RuntimeContext>,
) =>
  Effect.gen(function* () {
    const spec: ToolSpec = tool.spec;
    const handler = yield* toolHandler(tool, context);
    const middleware = spec.middleware;
    if (!middleware?.length) return { spec, handler };
    const guarded: ToolHandler<ToolSpec> = (parameters: unknown) =>
      Effect.flatMap(
        identity,
        (as) =>
          // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- a middleware's failures are part of the guarded tool's `failure` schema
          around(middleware, context, { name: tool.toolName, payload: parameters, as })(
            handler(parameters),
          ) as ReturnType<ToolHandler<ToolSpec>>,
      );
    return { spec: { ...spec, failure: failureWith(spec.failure, middleware) }, handler: guarded };
  });

/** Wrap tools and nested groups with their session middleware. @internal */
export const guardTools = (
  identity: ReturnType<typeof actingIn>,
  context: Context.Context<never>,
  cache: WeakMap<object, unknown>,
  onIdentity: () => void,
) => {
  const guarded = (tool: unknown): Effect.Effect<unknown> =>
    Effect.gen(function* () {
      // A group's tools are guarded where they are listed: a program calls them too.
      if (isCodeMode(tool) || isToolGroup(tool)) {
        const listed = tool.tools as ReadonlyArray<unknown>;
        const inner = yield* Effect.forEach(listed, guarded);
        if (inner.every((each, index) => each === listed[index])) return tool;
        const cached = cache.get(tool);
        if (cached !== undefined) return cached;
        const group = isCodeMode(tool) ? CodeMode(...inner) : ToolGroup(...inner);
        cache.set(tool, group);
        return group;
      }
      if (!isTool(tool)) return tool;
      const spec: ToolSpec = tool.spec;
      if (spec.middleware === undefined || spec.middleware.length === 0) return tool;
      if (needsAs(spec.middleware, context)) onIdentity();
      const cached = cache.get(tool);
      if (cached !== undefined) return cached;
      const resolved = yield* resolveTool(tool, context, identity);
      const wrapped = ownTool(tool.toolName, resolved.spec, resolved.handler) as AnyTool;
      cache.set(tool, wrapped);
      return wrapped;
    });
  return guarded;
};

/** Another process a session may follow or start. */
interface Child {
  readonly name: string;
  readonly description: string;
  readonly client: (() => ProcessService<any>) | undefined;
  /** The prose, where it can be followed here. */
  readonly definition: Definition | undefined;
}

/** What is known of one harness's processes: compiled once each, and every model by name. */
interface Known {
  readonly services: Map<Definition, ProcessService<any>>;
  /** The ones that are being compiled. */
  readonly compiling: Map<Definition, Deferred.Deferred<ProcessService<any>>>;
  readonly models: Map<string, AnyModel>;
  /**
   * The models each process may be started on by the processes that mention it,
   * by its name, each with what every process that grants it acts as.
   */
  readonly granted: Map<string, Map<AnyModel, ReadonlyArray<ReadonlyArray<string>>>>;
  /** The models whose rounds need to know who the session acts as. */
  readonly acting: Set<AnyModel>;
  readonly tools: Map<string, ReadonlyArray<AnyTool>>;
  /** Each tool that lists middleware, as the tool that runs it. */
  readonly guarded: WeakMap<object, unknown>;
}

const knownBy = new WeakMap<object, Known>();

/** The tools a session gets for one process it may follow or start. */
const childTools = (
  child: Child,
  known: Known,
  identity: ReturnType<typeof actingIn>,
): ReadonlyArray<AnyTool> => {
  const getClient = child.client;
  if (!getClient) return [];
  const cached = known.tools.get(child.name);
  if (cached !== undefined) return cached;
  const id = snake(child.name);
  const start = ownTool(
    `start_${id}`,
    {
      description: `Start a session of the ${child.name} process: ${child.description} It runs on its own, apart from this conversation. Returns the session's name.`,
      parameters: Schema.Struct({
        text: Schema.String.annotate({
          description: "The session's first message: what it is to do.",
        }),
        session: Schema.optionalKey(Schema.String).annotate({
          description: "A name for the session. Starting a name twice does nothing.",
        }),
        model: Schema.optionalKey(Schema.String).annotate({
          description: "The name of a model your instructions mention.",
        }),
      }),
      success: Schema.Struct({ session: Schema.String }),
    },
    Effect.fn(function* (parameters: {
      readonly text: string;
      readonly session?: string;
      readonly model?: string;
    }) {
      const call = yield* ToolCall;
      const session = parameters.session ?? call.callId;
      const model = parameters.model === undefined ? undefined : known.models.get(parameters.model);
      if (parameters.model !== undefined && model === undefined) {
        return yield* Effect.die(
          new HarnessError({ message: `There is no model named ${parameters.model}.` }),
        );
      }
      // A session started by another acts as whoever that one does.
      const client = getClient();
      const start = client.start as (
        key: string,
        options: StartWith,
      ) => Effect.Effect<void, HarnessError, RuntimeContext>;
      const on = model === undefined ? {} : { model };
      const as = yield* identity;
      yield* start(session, { ...on, [STORED]: as }).pipe(Effect.orDie);
      // The same id on every replay, so a session is given its first message once.
      const first: SendWith = { requestId: "start", ...on, [STORED]: as };
      yield* client.get(session).send(parameters.text, first).pipe(Effect.orDie);
      return { session };
    }),
  );
  const send = ownTool(
    `send_${id}`,
    {
      description: `Send a message to a session of the ${child.name} process that was started earlier.`,
      parameters: Schema.Struct({ session: Schema.String, text: Schema.String }),
      success: Schema.Struct({ sent: Schema.Boolean }),
    },
    Effect.fn(function* ({ session, text }: { readonly session: string; readonly text: string }) {
      const call = yield* ToolCall;
      const client = getClient();
      // A name nobody started is a mistake, not a new session.
      const exists = client["~exists"];
      if (exists !== undefined && !(yield* Effect.orDie(exists(session)))) return { sent: false };
      const options: SendWith = { requestId: call.callId, [STORED]: yield* identity };
      return yield* client
        .get(session)
        .send(text, options)
        .pipe(
          Effect.as({ sent: true }),
          Effect.catchTag("NotStarted", () => Effect.succeed({ sent: false })),
          Effect.orDie,
        );
    }),
  );
  const tools: ReadonlyArray<AnyTool> = [start, send];
  known.tools.set(child.name, tools);
  return tools;
};

const prepare = (
  definition: Definition,
  defaultModel: AnyModel,
  state: Known,
  identity: ReturnType<typeof actingIn>,
  namingEngine: Effect.Effect<Pick<Engine, "toolName">, never, RuntimeContext>,
  self: Child["client"],
  local?: Harness["Service"],
) =>
  Effect.gen(function* () {
    const problem = unbuildable(definition);
    if (problem !== undefined) return yield* Effect.die(new HarnessError({ message: problem }));
    const context = yield* Effect.context<never>();

    const tools: Array<unknown> = [];
    const models: Array<AnyModel> = [defaultModel];
    const children = new Map<string, Child>();
    /** What a mention of another package's term is called, by the term. */
    const names = new Map<unknown, string>();
    const seen = new Set<Definition>();

    /** Whether a session has to be started as someone: the process says so, or something it mentions does. */
    let needsIdentity = definition.actorKeys.length > 0;
    /**
     * A tool that lists middleware, as one whose every call runs through it
     * as the call's session acts.
     */
    const guarded = guardTools(identity, context, state.guarded, () => {
      needsIdentity = true;
    });
    /** What each mentioned binding gives the sandbox of this process's sessions. */
    const grants: Array<SandboxGrantEnv> = [];
    /** What the model reads for each, once it has been read. */
    const granted = new Map<unknown, SandboxGrant["mention"]>();
    // A grant is used for the process, whichever tool's command it is read for.
    const asProcess = calling("Process", definition.name);
    /** A tool of such a term, given what its session acts as. */
    const acting = (tool: AnyTool): AnyTool => {
      const inline = tool as InlineTool<string, any, any>;
      return {
        ...inline,
        handler: (parameters: never) =>
          Effect.flatMap(identity, (as) => asSession(as)(inline.handler(parameters))),
      } as AnyTool;
    };
    const mentions = new Map<Mentionable<unknown>, ReadonlyArray<AnyTool>>();
    const mentioned = (
      ref: Mentionable<unknown>,
    ): Effect.Effect<ReadonlyArray<AnyTool>, never, any> =>
      Effect.gen(function* () {
        const known = mentions.get(ref);
        if (known) return known;
        const mention = ref[MentionTypeId];
        names.set(ref, mention.name);
        // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- what the mention requires is a requirement of the process
        const granted = yield* mention.tools as Effect.Effect<ReadonlyArray<AnyTool>>;
        const acts = mention.acts === true;
        const resolved = acts ? granted.map(acting) : granted;
        if (acts) needsIdentity = true;
        mentions.set(ref, resolved);
        return resolved;
      });
    const expanded = new Map<unknown, unknown>();
    const expandGroup = (tool: unknown): Effect.Effect<unknown, never, any> =>
      Effect.gen(function* () {
        if (!(isCodeMode(tool) || isToolGroup(tool))) return tool;
        const known = expanded.get(tool);
        if (known !== undefined) return known;
        const listed = tool.tools as ReadonlyArray<unknown>;
        const inner: Array<unknown> = [];
        for (const item of listed) {
          if (isMentionable(item)) inner.push(...(yield* mentioned(item)));
          else inner.push(yield* expandGroup(item));
        }
        const unchanged =
          inner.length === listed.length && inner.every((each, index) => each === listed[index]);
        const group = unchanged
          ? tool
          : isCodeMode(tool)
            ? CodeMode(...inner)
            : ToolGroup(...inner);
        expanded.set(tool, group);
        return group;
      });

    /** Gather one piece of prose: this process's, and that of every process it may follow. */
    const gather = (root: Definition): Effect.Effect<void, never, any> =>
      Effect.gen(function* () {
        for (const { prose, ref } of processReferences(root, seen)) {
          if (typeof ref === "string" || typeof ref === "number") continue;
          if (ref === Self) {
            if (children.has(prose.name)) continue;
            children.set(prose.name, {
              name: prose.name,
              description: prose.description,
              client:
                prose === definition ? self : local ? () => state.services.get(prose)! : undefined,
              definition: undefined,
            });
          } else if (isProcess(ref)) {
            const inline = definitionOf(ref);
            if (inline !== undefined) {
              const client = local ? yield* compile(inline) : undefined;
              children.set(inline.name, {
                name: inline.name,
                description: inline.description,
                client: client && (() => client),
                definition: inline,
              });
            } else if (ref[ProcessTypeId] === "tag") {
              const client = yield* Effect.service(
                ref as unknown as Context.Key<unknown, ProcessService<any>>,
              );
              const local = client["~definition"];
              // Its sessions act as someone: one this process starts acts as whoever it does.
              if ((ref as { readonly "~actsAs"?: boolean })["~actsAs"] === true) {
                needsIdentity = true;
              }
              children.set(ref.processName, {
                name: ref.processName,
                description: local?.description ?? ref.description ?? ref.processName,
                client: () => client,
                definition: local,
              });
              if (local !== undefined) yield* gather(local);
            }
          } else if (isBound(ref)) {
            if (granted.has(ref)) continue;
            // Bound here, under the process's frame: a plan lists it under the process.
            const grant = ((yield* ref) as Partial<SandboxGrantable>)[SandboxGrantTypeId];
            if (grant === undefined) {
              return yield* Effect.die(
                new HarnessError({
                  message: `${prose.name} mentions the binding ${ref[BoundTypeId]}, which gives a sandbox nothing. Use it from a tool instead.`,
                }),
              );
            }
            // A client the gateway holds is a stand-in: its members are read by yielding them.
            granted.set(
              ref,
              asProcess(
                // oxlint-disable-next-line effecttsgo/unnecessary-effect-gen -- a stand-in answers `yield*`, and is not itself an Effect to return
                Effect.gen(function* () {
                  return yield* grant.mention;
                }),
              ),
            );
            grants.push((env) =>
              asProcess(
                // oxlint-disable-next-line effecttsgo/unnecessary-effect-gen -- a stand-in answers `yield*`, and is not itself an Effect to return
                Effect.gen(function* () {
                  return yield* grant.sandbox(env);
                }),
              ),
            );
          } else if (isModel(ref)) {
            models.push(ref);
          } else if (isMentionable(ref)) {
            tools.push(...(yield* Effect.forEach(yield* mentioned(ref), guarded)));
          } else {
            const group = yield* expandGroup(ref);
            // A group stands for its tools: a harness is given each one.
            const each = (tool: unknown): ReadonlyArray<unknown> =>
              isToolGroup(tool) ? (tool.tools as ReadonlyArray<unknown>).flatMap(each) : [tool];
            tools.push(...(yield* Effect.forEach(each(group), guarded)));
          }
        }
      });
    yield* gather(definition);
    // A model whose middleware has no Layer here is answered by what the session acts as.
    for (const model of models) {
      const service = yield* Effect.serviceOption(
        model as unknown as Context.Key<unknown, ModelService>,
      );
      if (Option.isSome(service) && service.value.needsAs) state.acting.add(model);
    }
    // Only a mention checks what a model's middleware provides against `as`. A
    // remote host's own types check the model it is given.
    if (local && state.acting.has(defaultModel) && !models.slice(1).includes(defaultModel))
      return yield* Effect.die(
        new HarnessError({
          message: `The default model ${defaultModel.modelName} is answered by what a session acts as. Mention it in the prose of ${definition.name}, so that its \`as\` is checked against the model.`,
        }),
      );
    if (models.some((model) => state.acting.has(model))) needsIdentity = true;

    for (const model of models) state.models.set(model.modelName, model);
    // A process this one starts may run on any model this one mentions.
    for (const name of children.keys()) {
      const granted = state.granted.get(name) ?? new Map();
      for (const model of models)
        granted.set(model, [...(granted.get(model) ?? []), definition.actorKeys]);
      state.granted.set(name, granted);
    }
    const followable = [...children.values()].filter((child) => child.definition !== undefined);

    /** What the model reads for a mention. */
    const mentionOf = (engine: Pick<Engine, "toolName">, ref: unknown): string => {
      if (typeof ref === "string" || typeof ref === "number") return String(ref);
      if (isProcess(ref)) return ref.processName;
      if (isModel(ref)) return `\`${ref.modelName}\``;
      if (isBound(ref)) return names.get(ref) ?? "";
      if (isMentionable(ref)) return names.get(ref) ?? ref[MentionTypeId].name;
      const each = (tool: unknown): ReadonlyArray<string> =>
        isCodeMode(tool) || isToolGroup(tool)
          ? (tool.tools as ReadonlyArray<unknown>).flatMap(each)
          : [
              `\`${isMcpServer(tool) ? tool.serverName : engine.toolName(tool, { tools: every, model: defaultModel })}\``,
            ];
      return [...new Set(each(expanded.get(ref) ?? ref))].join(", ");
    };
    const render = (engine: Pick<Engine, "toolName">, prose: Definition) =>
      renderProcess(prose, (ref) => (ref === Self ? prose.name : mentionOf(engine, ref)));

    const follow =
      followable.length === 0
        ? undefined
        : ownTool(
            `follow_${snake(definition.name)}`,
            {
              description:
                "Read a process's instructions into this conversation, then carry them out yourself.",
              parameters: Schema.Struct({
                process: Schema.Literals(followable.map((child) => child.name)),
              }),
              success: Schema.Struct({ instructions: Schema.String }),
            },
            Effect.fn(function* ({ process }: { readonly process: string }) {
              const engine = yield* namingEngine;
              yield* naming;
              const child = followable.find((each) => each.name === process)!;
              return { instructions: render(engine, child.definition!) };
            }),
          );
    const generated: ReadonlyArray<AnyTool> = [
      ...(follow === undefined ? [] : [follow]),
      ...[...children.values()].flatMap((child) => childTools(child, state, identity)),
    ].map((tool) => Object.assign(tool, { [DelegationTypeId]: true }));
    const every = [...new Set([...tools, ...generated])];
    // What this process uses, for a plan: each tool it mentions, each piece
    // of a Domain model, and each process it may follow or start.
    yield* Effect.forEach(
      tools,
      (tool) => {
        const { toolName, refers } = tool as {
          readonly toolName?: unknown;
          readonly refers?: {
            readonly relation: string;
            readonly kind: string;
            readonly name: string;
          };
        };
        return refers !== undefined
          ? refer(refers.relation, refers.kind, refers.name)
          : typeof toolName === "string"
            ? refer("uses", "Tool", toolName)
            : Effect.void;
      },
      { discard: true },
    );
    yield* Effect.forEach(
      [...children.keys()].filter((name) => name !== definition.name),
      (name) => refer("uses", "Process", name),
      { discard: true },
    );
    /** What the model reads for each mentioned binding, read once, before any prose is rendered. */
    let named = granted.size === 0;
    const naming: Effect.Effect<void, never, RuntimeContext> = Effect.suspend(() =>
      named
        ? Effect.void
        : Effect.forEach(
            granted,
            ([ref, mention]) => Effect.map(mention, (text) => void names.set(ref, text)),
            { discard: true },
          ).pipe(Effect.tap(() => Effect.sync(() => (named = true)))),
    );

    let instructions: string | undefined;
    const instructionsOn = (engine: Pick<Engine, "toolName">): string => {
      if (instructions === undefined) {
        const sections = [render(engine, definition)];
        if (children.size > 0) {
          const how = [
            ...(follow === undefined
              ? []
              : [
                  `To follow a process, call \`${engine.toolName(follow)}\` with its name: its instructions are added to this conversation and you carry them out.`,
                ]),
            ...([...children.values()].some((child) => child.client)
              ? [
                  "To start a process, call its `start_` tool with what it is to do: it runs as a session of its own, apart from this conversation.",
                ]
              : []),
          ];
          sections.push(
            [
              "Processes:",
              ...[...children.values()].map((child) => `- ${child.name}: ${child.description}`),
              ...how,
            ].join("\n"),
          );
        }
        instructions = sections.join("\n\n");
      }
      return instructions;
    };

    return { every, models, grants, context, naming, instructionsOn, needsIdentity };
  });

/** Compile a remote host's process with the same mentions and grants as a local harness.
 * Inline children can be followed. A separately hosted process supplies its own client.
 * @internal
 */
export const prepareRemote = <S, Name extends string, As, Refs extends readonly unknown[]>(
  layer: ProcessLayer<S, Name, As, Refs>,
  model: AnyModel,
  identity: Effect.Effect<Stored, never, RuntimeContext | ToolCall>,
  engine: Pick<Engine, "toolName">,
  self?: ProcessService<As>,
): Effect.Effect<
  {
    tools: readonly unknown[];
    grants: readonly SandboxGrantEnv[];
    instructions: Effect.Effect<string, never, RuntimeContext>;
  },
  never,
  Requires<Refs[number]>
> =>
  framed(
    "Process",
    layer.definition.name,
  )(
    Effect.gen(function* () {
      const state: Known = {
        services: new Map(),
        compiling: new Map(),
        models: new Map(),
        granted: new Map(),
        acting: new Set(),
        tools: new Map(),
        guarded: new WeakMap(),
      };
      const prepared = yield* prepare(
        layer.definition,
        model,
        state,
        identity,
        Effect.succeed(engine),
        self && (() => self),
      );
      return {
        tools: prepared.every,
        grants: prepared.grants,
        instructions: Effect.map(prepared.naming, () => prepared.instructionsOn(engine)),
      };
    }),
  );

/**
 * Turn a process's prose into something a harness runs: gather what it
 * mentions, tell the harness, and return its client. Runs where the
 * process's Layer is built, so every mention's service is at hand.
 */
/**
 * A process is built under its own frame (alchemy's CapabilityGraph), so the
 * graph records it with the tools it mentions and the bindings each reaches.
 * A process it follows or starts is built inside it.
 */
const compile = (definition: Definition): Effect.Effect<ProcessService<any>, never, any> =>
  framed("Process", definition.name)(compileOnce(definition));

/** Layers build at the same time, so two processes that share a child can both ask for it. */
const compileOnce = (definition: Definition): Effect.Effect<ProcessService<any>, never, any> =>
  Effect.gen(function* () {
    const harness = yield* Harness;
    let known = knownBy.get(harness);
    if (known === undefined) {
      known = {
        services: new Map(),
        compiling: new Map(),
        models: new Map(),
        granted: new Map(),
        acting: new Set(),
        tools: new Map(),
        guarded: new WeakMap(),
      };
      knownBy.set(harness, known);
    }
    const state = known;
    const existing = state.services.get(definition);
    if (existing !== undefined) return existing;
    const compiling = state.compiling.get(definition);
    if (compiling !== undefined) return yield* Deferred.await(compiling);
    const deferred = Deferred.makeUnsafe<ProcessService<any>>();
    state.compiling.set(definition, deferred);
    return yield* compileIn(definition, harness, state).pipe(
      Effect.onExit((exit) =>
        Effect.suspend(() => {
          state.compiling.delete(definition);
          return Deferred.done(deferred, exit);
        }),
      ),
    );
  });

const compileIn = (
  definition: Definition,
  harness: Harness["Service"],
  state: Known,
): Effect.Effect<ProcessService<any>, never, any> =>
  Effect.gen(function* () {
    const { model: defaultModel } = yield* DefaultModel;
    let service: ProcessService<any>;
    const { every, models, grants, context, naming, instructionsOn, needsIdentity } =
      yield* prepare(
        definition,
        defaultModel,
        state,
        actingIn(harness),
        harness.open.pipe(Effect.orDie),
        () => service,
        harness,
      );

    /** The models a session may be given: other processes of the harness may use more. */
    const allowed = () => [...models, ...(state.granted.get(definition.name)?.keys() ?? [])];
    const findModel = (name: string) => allowed().find((model) => model.modelName === name);

    const sessionOf = (key: string) =>
      harness.open.pipe(
        Effect.tap(naming),
        Effect.map((engine) =>
          engine.session(`${definition.name}/${key}`, {
            instructions: instructionsOn(engine),
            tools: every,
            model: defaultModel,
            findModel,
          }),
        ),
      );
    yield* harness.add({
      sessions: {
        prefix: definition.name + "/",
        get: sessionOf,
        // A stored session may be on a model nothing grants it any more.
        identified: (as, model) => !unidentified(findModel(model) ?? state.models.get(model), as),
      },
      models,
      tools: every,
      context,
      ...(grants.length === 0 ? {} : { sandbox: { sessions: `${definition.name}/`, grants } }),
    });

    const checkModel = (model: AnyModel | undefined) =>
      model === undefined || allowed().includes(model)
        ? Effect.void
        : Effect.fail(
            new HarnessError({
              message: `${definition.name} does not mention the model ${model.modelName}.`,
            }),
          );

    const started = (key: string) =>
      Effect.flatMap(sessionOf(key), (session) =>
        !needsIdentity
          ? Effect.succeed(session)
          : Effect.flatMap(session.exists, (exists) =>
              exists
                ? Effect.succeed(session)
                : Effect.fail(new NotStarted({ process: definition.name, key })),
            ),
      );

    /**
     * A model another process grants can need an identity that this process does
     * not: a session on it acts as everything one of those processes does.
     */
    const unidentified = (model: AnyModel | undefined, as: Stored | undefined) => {
      if (needsIdentity && !identified(as, definition.actorKeys)) return true;
      if (model === undefined || models.includes(model) || !state.acting.has(model)) return false;
      const grants = state.granted.get(definition.name)?.get(model) ?? [];
      return !grants.some((keys) => identified(as, keys));
    };
    const startedOn = (key: string, options: SendOptions | undefined) =>
      Effect.gen(function* () {
        yield* checkModel(options?.model);
        const session = yield* started(key);
        if (!unidentified(options?.model, undefined)) return session;
        if (!(yield* session.exists))
          return yield* new NotStarted({ process: definition.name, key });
        const { values } = yield* harness.open;
        // Starting a session that exists changes nothing, so one without its identity is started anew.
        if (unidentified(options?.model, yield* storedAs(values, yield* session.open())))
          return yield* new HarnessError({
            message: `A session of ${definition.name} acts as someone, and ${key} was started without all of it. Delete it and start it with \`as\`.`,
          });
        return session;
      });

    /** Where the session `key` keeps its state: the store its tool calls are given. */
    const storeOf = (key: string) =>
      Effect.gen(function* () {
        return yield* threadStateStoreIn(yield* harness.open, yield* started(key));
      });

    service = {
      "~definition": definition,
      "~state": storeOf,
      "~exists": (key: string) => Effect.flatMap(sessionOf(key), (session) => session.exists),
      "~model": findModel,
      start: (key: string, options?: StartWith) =>
        Effect.gen(function* () {
          yield* checkModel(options?.model);
          const engine = yield* harness.open;
          const session = yield* sessionOf(key);
          if (yield* session.exists) return;
          // Kept even when nothing here needs it yet: a granted model may, on a later message.
          const as =
            options?.[STORED] ??
            (options?.as === undefined ? undefined : yield* captureAs(options.as));
          if (unidentified(options?.model, as)) {
            return yield* new HarnessError({
              message: `A session of ${definition.name} acts as someone: start it with \`as\`.`,
            });
          }
          const stored = as === undefined ? undefined : JSON.stringify(as);
          const id = yield* session.open({
            ...(options?.model === undefined ? {} : { model: options.model }),
            ...(stored === undefined || !engine.keepsValues ? {} : { as: stored }),
          });
          // Stored before the session is given anything, so its first tool call finds it.
          if (stored !== undefined && !engine.keepsValues)
            yield* engine.values.put(`as:${id}`, stored);
        }),
      delete: (key: string) =>
        Effect.gen(function* () {
          const engine = yield* harness.open;
          const session = yield* sessionOf(key);
          if (!(yield* session.exists)) return;
          if (engine.keepsValues) return yield* session.delete;
          // What is kept beside the session goes first: a delete that fails
          // halfway is run again, and finds the session to learn the id from.
          // State the harness keeps itself goes with the session.
          const id = yield* session.open();
          yield* engine.values.delete(`as:${id}`);
          if (engine.state === undefined) yield* engine.values.delete(threadStateKey(id));
          yield* session.delete;
        }),
      get: (key: string): Session => ({
        send: (text, options) =>
          Effect.flatMap(startedOn(key, options), (session) => session.send(text, options)),
        steer: (text, options) =>
          Effect.flatMap(startedOn(key, options), (session) => session.steer(text, options)),
        withdraw: (id) => Effect.flatMap(sessionOf(key), (session) => session.withdraw(id)),
        interrupt: Effect.flatMap(sessionOf(key), (session) => session.interrupt),
        events: (options) =>
          Stream.unwrap(
            Effect.gen(function* () {
              const session = yield* sessionOf(key);
              // Open it, so a reader who arrives before the first message sees that message.
              if (!needsIdentity) yield* session.open();
              return session.events(options);
            }),
          ),
        status: Effect.gen(function* () {
          const session = yield* sessionOf(key);
          if (!(yield* session.exists)) return IDLE;
          if (session.state !== undefined) return yield* session.state;
          // The first event of a session's stream is where it stands.
          const first = Option.getOrUndefined(yield* Stream.runHead(session.events()));
          if (first?.type !== "status") return IDLE;
          const { type: _, ...state } = first;
          return state;
        }),
        history: (options) => Effect.flatMap(sessionOf(key), (session) => session.history(options)),
        prompt: (text, options) =>
          Effect.flatMap(startedOn(key, options), (session) => session.prompt(text, options)),
        state: (declared) => stateIn(declared, storeOf(key)),
        serve: notServed,
      }),
    };
    state.services.set(definition, service);
    return service;
  });

/** Where `session` keeps its state. Makes the session if there is none. @internal */
export const threadStateStoreIn = (engine: Engine, session: EngineSession) =>
  session.threadState ??
  // A tool call carries the session's id, so its state is kept under it.
  Effect.map(session.open(), (id) => engine.state?.(id) ?? threadStateStoreOf(engine.values, id));

/** A declared state over a store that is found on each use, and may not be. */
export const stateIn = <S extends AnyThreadState, E>(
  declared: S,
  store: Effect.Effect<ThreadStateStore["Service"], E, RuntimeContext>,
): ThreadStateOf<S["spec"]["initial"], E> =>
  threadStateOf(
    Effect.flatMap(store, (found) => declared.in(found)),
    {
      set: (value) => Effect.flatMap(store, (found) => declared.in(found).set(value)),
      update: (change) => Effect.flatMap(store, (found) => declared.in(found).update(change)),
    },
  );

/** Where a session nobody sent anything stands. */
const IDLE: SessionState = { status: "idle", queued: [] };

/**
 * `serve` where nothing can hold a socket for the session: in the instance
 * that runs it, and on a host without objects.
 *
 * @internal
 */
export const notServed: Session["serve"] = () =>
  Effect.succeed(
    HttpServerResponse.text(
      "This session is not hosted on objects that hold sockets. Read its `status` and `history`, or follow its `events`.",
      { status: 501 },
    ),
  );

/** How often a session's events are read from outside its instance. */
const POLL = Schedule.spaced("1 second");

/** What a call to a session's object answers: its value, or the error it failed with. */
type Answer =
  | { readonly ok: Wire }
  | {
      readonly error:
        | { readonly _tag: "HarnessError"; readonly message: string }
        | { readonly _tag: "NotStarted"; readonly process: string; readonly key: string };
    };

/** Options as they cross to a session's object: a model by its name. */
interface WireOptions {
  readonly requestId?: string;
  readonly model?: string;
}

const wireOptions = (options: SendOptions | undefined): WireOptions => ({
  ...(options?.requestId === undefined ? {} : { requestId: options.requestId }),
  ...(options?.model === undefined ? {} : { model: options.model.modelName }),
});

/** How a host runs the process named `name`. */
const hostedAs = (name: string): Hosted => {
  const answer = <A>(
    effect: Effect.Effect<A, NotStarted | HarnessError, RuntimeContext>,
  ): Effect.Effect<Answer, never, RuntimeContext> =>
    effect.pipe(
      Effect.map((ok): Answer => ({ ok: ok ?? null })),
      Effect.catch((error) =>
        Effect.succeed<Answer>({
          error:
            error._tag === "NotStarted"
              ? { _tag: "NotStarted", process: error.process, key: error.key }
              : { _tag: "HarnessError", message: error.message },
        }),
      ),
    );
  return {
    name,
    session: (given, key) => (given as ProcessService<any>).get(key),
    serve: (given, key) => {
      const service = given as ProcessService<any>;
      const session = service.get(key);
      /** The options as the session takes them: its model by name. */
      const sendOptions = (
        options: WireOptions | undefined,
      ): Effect.Effect<SendOptions, HarnessError> => {
        const { model: named, ...rest } = options ?? {};
        if (named === undefined) return Effect.succeed(rest);
        const model = service["~model"]?.(named);
        return model === undefined
          ? Effect.fail(new HarnessError({ message: `There is no model named ${named}.` }))
          : Effect.succeed({ ...rest, model });
      };
      const start = service.start as (
        key: string,
        options: StartWith,
      ) => Effect.Effect<void, HarnessError, RuntimeContext>;
      const stateOf =
        service["~state"]?.(key) ??
        Effect.fail(new HarnessError({ message: `${name} keeps no state where it runs.` }));
      return {
        start: (options?: { readonly model?: string; readonly as?: Stored }) =>
          sendOptions({ model: options?.model }).pipe(
            Effect.flatMap(({ model }) =>
              start(key, {
                ...(model === undefined ? {} : { model }),
                ...(options?.as === undefined ? {} : { [STORED]: options.as }),
              }),
            ),
            answer,
          ),
        send: (text: string, options?: WireOptions) =>
          sendOptions(options).pipe(
            Effect.flatMap((options) => session.send(text, options)),
            answer,
          ),
        steer: (text: string, options?: WireOptions) =>
          sendOptions(options).pipe(
            Effect.flatMap((options) => session.steer(text, options)),
            answer,
          ),
        prompt: (text: string, options?: WireOptions) =>
          sendOptions(options).pipe(
            Effect.flatMap((options) => session.prompt(text, options)),
            answer,
          ),
        withdraw: (id: string) => answer(session.withdraw(id)),
        interrupt: () => answer(session.interrupt),
        status: () => answer(session.status),
        history: (options?: HistoryOptions) => answer(session.history(options)),
        exists: () => answer(service["~exists"]?.(key) ?? Effect.succeed(true)),
        // A session's state, as it is stored: the caller holds its schema.
        stateGet: (name: string) =>
          stateOf.pipe(
            Effect.flatMap((store) => store.get(name)),
            answer,
          ),
        statePut: (name: string, value: string) =>
          stateOf.pipe(
            Effect.flatMap((store) => store.put(name, value)),
            answer,
          ),
        stateSwap: (name: string, expected: string | null, next: string) =>
          stateOf.pipe(
            Effect.flatMap((store) => store.swap(name, expected ?? undefined, next)),
            answer,
          ),
        delete: () => answer(service.delete(key)),
      };
    },
    client: (remote): ProcessService<any> => {
      const call = <A>(
        key: string,
        method: string,
        ...args: ReadonlyArray<Wire>
      ): Effect.Effect<A, NotStarted | HarnessError, RuntimeContext> =>
        Effect.flatMap(remote.call(key, method, ...args), (given) => {
          const answered = given as Answer;
          if ("ok" in answered) return Effect.succeed(answered.ok as A);
          return Effect.fail(
            answered.error._tag === "NotStarted"
              ? new NotStarted({ process: answered.error.process, key: answered.error.key })
              : new HarnessError({ message: answered.error.message }),
          );
        });
      /** A call that can't fail with `NotStarted`. */
      const sure = <A>(effect: Effect.Effect<A, NotStarted | HarnessError, RuntimeContext>) =>
        Effect.catchTag(effect, "NotStarted", (error) =>
          Effect.fail(
            new HarnessError({ message: `${error.process}/${error.key} was not started.` }),
          ),
        );
      return {
        "~exists": (key) => sure(call<boolean>(key, "exists")),
        start: (key: string, options?: StartWith) =>
          Effect.gen(function* () {
            const as =
              options?.[STORED] ??
              (options?.as === undefined ? undefined : yield* captureAs(options.as));
            yield* sure(
              call<void>(key, "start", {
                ...(options?.model === undefined ? {} : { model: options.model.modelName }),
                ...(as === undefined ? {} : { as }),
              }),
            );
          }),
        delete: (key: string) => sure(call<void>(key, "delete")),
        get: (key: string): Session => ({
          send: (text, options) => call(key, "send", text, wireOptions(options)),
          steer: (text, options) => call(key, "steer", text, wireOptions(options)),
          prompt: (text, options) => call(key, "prompt", text, wireOptions(options)),
          withdraw: (id) => sure(call(key, "withdraw", id)),
          interrupt: sure(call(key, "interrupt")),
          status: sure(call(key, "status")),
          history: (options) => sure(call(key, "history", options ?? {})),
          // Read and written in the session's instance, where its tools find it.
          state: (declared) =>
            stateIn(
              declared,
              Effect.succeed<ThreadStateStore["Service"]>({
                get: (stored) =>
                  call<string | null>(key, "stateGet", stored).pipe(
                    Effect.map((value) => (value === null ? undefined : value)),
                    Effect.orDie,
                  ),
                put: (stored, value) => Effect.orDie(call<void>(key, "statePut", stored, value)),
                swap: (stored, expected, next) =>
                  Effect.orDie(call<boolean>(key, "stateSwap", stored, expected ?? null, next)),
              }),
            ),
          // A session's events are pushed only inside its instance: from here, ask it.
          events: (options) =>
            Stream.suspend(() => {
              let after = options?.after ?? 0;
              let lastStatus = "";
              // The first one is reported even when nothing is in flight.
              let lastLive = "";
              /** Every item stored after the last one read. */
              const stored = Effect.gen(function* () {
                const items: Array<SessionEvent> = [];
                while (true) {
                  const page = yield* sure(call<SessionPage>(key, "history", { after, take: 100 }));
                  for (const entry of page.items) {
                    items.push({ type: "item", ...entry });
                    after = entry.seq;
                  }
                  if (page.next === undefined || page.items.length === 0) return items;
                }
              });
              const read = Effect.gen(function* () {
                const items = yield* stored;
                const state = yield* sure(call<SessionState>(key, "status"));
                const status: SessionEvent = {
                  type: "status",
                  status: state.status,
                  queued: state.queued,
                  ...(state.stopReason === undefined ? {} : { stopReason: state.stopReason }),
                  ...(state.error === undefined ? {} : { error: state.error }),
                };
                const statusKey = JSON.stringify(status);
                const first = lastStatus === "";
                const changed = statusKey !== lastStatus;
                lastStatus = statusKey;
                // What was stored before the status changed is read before it
                // is reported, so `idle` never comes ahead of the answer.
                if (changed) items.push(...(yield* stored));
                const live: SessionEvent = { type: "live", text: "", tools: [], ...state.live };
                const liveKey = JSON.stringify(live);
                const moved = liveKey !== lastLive;
                lastLive = liveKey;
                return [
                  ...(first ? [status] : []),
                  ...items,
                  ...(moved ? [live] : []),
                  ...(changed && !first ? [status] : []),
                ];
              });
              return Stream.fromEffectSchedule(read, POLL).pipe(
                Stream.flatMap((events) => Stream.fromIterable(events)),
              );
            }),
          serve: (request, options) => {
            const connect = remote.connect;
            if (connect === undefined) return notServed(request, options);
            return Effect.gen(function* () {
              const after = yield* sessionUpgrade(request, options, (history) =>
                sure(call<SessionPage>(key, "history", history)),
              );
              if (typeof after !== "number") return after;
              const attachment: SessionSocket = {
                id: `${yield* Random.nextInt}.${yield* Random.nextInt}`,
                key,
                after,
                allow: [...(options?.allow ?? [])],
              };
              return yield* connect(key, JSON.stringify(attachment)).pipe(
                Effect.provideService(HttpServerRequestTag, request),
              );
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new HarnessError({
                    message: `The session ${name}/${key} could not be served`,
                    cause,
                  }),
              ),
            );
          },
        }),
      };
    },
  };
};

/**
 * Declare a process: prose that says how to carry out a piece of work with
 * the tools, models and other processes it mentions. Mentioning a term
 * grants it, and makes running the process require that term's Layer.
 *
 * - A tool (`AI.Tool`, `AI.Bash`, an MCP server): the session may call it.
 * - A model (`AI.Model`): the session may be run on it, and may start
 *   other sessions on it.
 * - Another process: the session may follow it (read its prose into its
 *   own conversation) or start it (as a session of its own).
 *
 * A process has no inputs and no output. It is told what to do in the
 * messages it is sent, and reports through the tools it is given.
 *
 * **Example:** The prose on the class
 * ```typescript
 * export class Research extends AI.Process<Research>()("Research", {
 *   description: "Answer one question about the code, with file paths.",
 * })`
 *   Answer one question about the repository in your working directory.
 *   Search with ${AI.Grep} and open what looks relevant with ${AI.Read}.
 *   Never edit files.
 * ` {}
 * ```
 *
 * **Example:** A name, with the prose in a Layer
 * ```typescript
 * export class Engineer extends AI.Process<Engineer>()("Engineer", {}) {}
 *
 * export const EngineerLive = Engineer.toLayer({
 *   description: "Implement one task, from reading the code to a passing change.",
 * })`
 *   Implement the task you are given. Start a ${Research} on ${Fast} for
 *   each thing you need to know, then make the change with ${AI.Edit}.
 * `;
 * ```
 *
 * **Example:** Talking to a session
 * ```typescript
 * const engineer = yield* Engineer;
 *
 * yield* engineer.get("task-7").send("Rename the config flag.");
 * const reply = yield* engineer.get("task-7").prompt("Also update the docs.");
 * ```
 *
 * **Example:** Deleting a session and its transcript
 * ```typescript
 * const engineer = yield* Engineer;
 *
 * // Stops the session if it is working, then removes what is stored for it.
 * yield* engineer.delete("task-7");
 *
 * const page = yield* engineer.get("task-7").history(); // { items: [] }
 * ```
 *
 * Yielded like this, a session lives wherever the process's Layer was
 * built. To give each session an instance of its own, hand the Layer to a
 * host: `AI.MemorySessions`, or `AICloudflare.DurableObjectSessions` for a
 * Durable Object per session.
 */
export const Process = (() =>
  (
    name: string,
    options: {
      readonly description?: string;
      readonly as?: ReadonlyArray<Context.Key<any, any>>;
    },
  ) => {
    // oxlint-disable-next-line effecttsgo/service-not-as-class -- one tag per declared process, extended by the user's class
    const key = Context.Service<unknown, ProcessService<any>>(`AI.Process/${name}`);
    const actorKeys = (options.as ?? []).map((tag) => tag.key);
    /** Called as a template tag, it is the inline form; extended, it is the tag. */
    function Declared(strings: TemplateStringsArray, ...refs: ReadonlyArray<unknown>) {
      const definition = define(name, options.description ?? name, strings, refs, actorKeys);
      function Inline() {}
      Object.assign(Inline, { [ProcessTypeId]: "inline", processName: name, definition });
      // Yielding the class compiles its prose where it is yielded.
      return Object.setPrototypeOf(
        Inline,
        Effect.suspend(() => compile(definition)),
      );
    }
    Object.assign(Declared, {
      [ProcessTypeId]: "tag",
      [HostedTypeId]: hostedAs(name),
      processName: name,
      description: options.description,
      "~actsAs": actorKeys.length > 0,
      toLayer(layer: { readonly description: string }) {
        return (strings: TemplateStringsArray, ...refs: ReadonlyArray<unknown>) => {
          const definition = define(name, layer.description, strings, refs, actorKeys);
          return Object.assign(Layer.effect(key, compile(definition)), {
            process: this,
            definition,
            actorKeys,
          });
        };
      },
    });
    declared.set(key.key, Declared as unknown as DeclaredProcess);
    return Object.setPrototypeOf(Declared, key);
  }) as unknown as ProcessConstructor;

/** Validate an upgrade before reading the session and resolve its replay cursor. @internal */
export const sessionUpgrade = Effect.fn(function* (
  request: HttpServerRequest,
  options: ServeOptions | undefined,
  history: Session["history"],
) {
  if (request.headers.upgrade?.toLowerCase() !== "websocket")
    return HttpServerResponse.empty({ status: 426, headers: { Upgrade: "websocket" } });
  const origin = request.headers.origin;
  if (options?.origins && origin !== undefined && !options.origins.includes(origin))
    return HttpServerResponse.text("This origin may not follow the session.", { status: 403 });
  const query = new URL(request.url, "http://session").searchParams;
  const asked = (name: string) => {
    const n = Number(query.get(name));
    return Number.isSafeInteger(n) && n > 0 ? n : undefined;
  };
  const after = options?.after ?? asked("after");
  const tail = options?.tail ?? asked("tail");
  if (after !== undefined || !tail) return after ?? 0;
  // A harness may serve fewer items than asked, so read back until there are enough.
  let left = tail;
  let before: number | undefined;
  while (true) {
    const page = yield* history({ order: "desc", take: left, after: before });
    const oldest = page.items.at(-1)?.seq;
    if (page.next === undefined || oldest === undefined) return 0;
    left -= page.items.length;
    if (left <= 0) return oldest - 1;
    before = page.next;
  }
});

/** Apply a session socket’s command permissions before dispatch. @internal */
export const performSessionRequest = (
  session: Session,
  allow: readonly SessionAction[],
  request: SessionRequest,
) =>
  Effect.gen(function* () {
    if (!allow.includes(request.type)) {
      return `This socket may not ${request.type}.`;
    }
    const options =
      "requestId" in request && request.requestId !== undefined
        ? { requestId: request.requestId }
        : undefined;
    const done =
      request.type === "send"
        ? session.send(request.text, options)
        : request.type === "steer"
          ? session.steer(request.text, options)
          : request.type === "withdraw"
            ? session.withdraw(request.queued)
            : session.interrupt;
    return yield* done.pipe(
      Effect.as(undefined),
      Effect.catch((error) =>
        Effect.succeed(error._tag === "NotStarted" ? "Not started" : error.message),
      ),
    );
  });
