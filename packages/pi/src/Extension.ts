import type { Sandbox } from "@alchemy.run/ai/Sandbox";
import type { ThreadStateStore } from "@alchemy.run/ai/ThreadState";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type {
  CompactionHooks,
  JsonObject,
  RunEnd,
  ToolExecutionResult,
  ToolHookCall,
} from "@earendil-works/pi-durable";
import type { ConversationId } from "@earendil-works/pi-durable";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import type { AnyTool, ToolRequirements, ToolServices } from "./Tool.ts";

const ExtensionTypeId = "~alchemy/Pi/Extension" as const;

/** How a section joins the system prompt. */
export interface SectionOptions {
  /**
   * Whether the text goes between `<key>` and `</key>`.
   * @default true
   */
  readonly tag?: boolean;
}

/** What an extension declares: its static prompt sections and the tools it brings. */
export interface ExtensionSpec {
  /** System prompt sections that never change, by key. */
  readonly sections?: Readonly<
    Record<string, string | ({ readonly text: string } & SectionOptions)>
  >;
  /** Tools that come with the extension: enabled where it is selected. */
  readonly tools?: ReadonlyArray<AnyTool>;
}

/**
 * Services an extension's sections and hooks may use. Each runs for one
 * conversation, so `AI.ThreadState` is that conversation's state.
 */
export type ExtensionServices = Exclude<ToolServices, Sandbox> | ThreadStateStore;

/** The input a dynamic section renders from. */
export interface SectionInput {
  readonly conversationId: ConversationId;
}

/** Renders a section. `undefined` leaves it out. */
export type SectionRender = (
  input: SectionInput,
) => Effect.Effect<string | undefined, never, ExtensionServices>;

/**
 * What an extension does: sections rendered before each model request,
 * and hooks on the harness's tool calls and generations. Every function
 * is an Effect; return `undefined` to change nothing.
 */
export interface ExtensionImpl {
  readonly sections?: Readonly<
    Record<string, SectionRender | ({ readonly render: SectionRender } & SectionOptions)>
  >;
  readonly hooks?: {
    /** Block a call (`Pi.block(reason)`) or rewrite its arguments. */
    readonly beforeTool?: (
      call: ToolHookCall,
    ) => Effect.Effect<
      { readonly arguments?: JsonObject; readonly block?: string } | undefined,
      never,
      ExtensionServices
    >;
    /** Replace a call's result. */
    readonly afterTool?: (
      call: ToolHookCall,
      result: ToolExecutionResult,
    ) => Effect.Effect<ToolExecutionResult | undefined, never, ExtensionServices>;
    /**
     * Replace the messages of one model request, or end the run instead of
     * sending it (`Pi.stop(reason)`).
     */
    readonly beforeRequest?: (request: {
      readonly messages: ReadonlyArray<Message>;
    }) => Effect.Effect<
      { readonly messages: ReadonlyArray<Message> } | Stop | undefined,
      never,
      ExtensionServices
    >;
    /** Observe each answer. */
    readonly afterResponse?: (
      message: AssistantMessage,
    ) => Effect.Effect<void, never, ExtensionServices>;
    /** Keep a run going with another user message instead of ending it. */
    readonly onYield?: (
      answer: AssistantMessage,
    ) => Effect.Effect<{ readonly continue: string } | undefined, never, ExtensionServices>;
    /**
     * Before Pi summarizes older entries: leave them as they are
     * (`{ kind: "decline" }`), or give the summary yourself
     * (`{ kind: "summary", summary }`).
     */
    readonly beforeCompact?: (
      compaction: Parameters<CompactionHooks["beforeCompact"]>[0],
    ) => Effect.Effect<
      Awaited<ReturnType<CompactionHooks["beforeCompact"]>>,
      never,
      ExtensionServices
    >;
    /**
     * Observe how each run ended: answered, or why not. It is called once
     * the end is stored, and not again after a crash, so nothing that has to
     * happen can depend on it.
     */
    readonly onRunEnd?: (end: RunEnd) => Effect.Effect<void, never, ExtensionServices>;
  };
}

/** Block a tool call with this reason, shown to the model. */
export const block = (reason: string) => ({ block: reason }) as const;

/** What {@link stop} returns. */
export interface Stop {
  readonly stop: string;
}

/**
 * End the run from a `beforeRequest` hook, as `Conversation.abort` ends one:
 * its inputs, and those queued behind it, settle `unanswered` with reason
 * `aborted`. The request is never sent, also when the run cannot be aborted;
 * the run then ends `unanswered` with reason `model_error`. The reason is
 * logged.
 *
 * **Example:** A spending limit
 * ```typescript
 * beforeRequest: Effect.fn(function* () {
 *   return (yield* budget.left) > 0 ? undefined : Pi.stop("The budget is spent.");
 * }),
 * ```
 */
export const stop = (reason: string): Stop => ({ stop: reason });

export interface ExtensionClass<
  Self,
  Name extends string,
  Spec extends ExtensionSpec,
  Requires,
> extends Context.ServiceClass<Self, `Pi.Extension/${Name}`, ExtensionImpl> {
  readonly [ExtensionTypeId]: "class";
  readonly extensionName: Name;
  readonly spec: Spec;
  readonly impl: Effect.Effect<ExtensionImpl, never, any> | undefined;
  /** Whether the extension has behavior (sections or hooks) to provide. */
  readonly hasImpl: boolean;
  readonly "~requires": Requires;
  /** The extension's sections and hooks as a Layer. */
  make<R>(
    impl: Effect.Effect<ExtensionImpl, never, R>,
  ): Layer.Layer<Self, never, Exclude<R, Scope.Scope>>;
}

/** Any extension, structurally: what a harness reads off it. */
export interface AnyExtension {
  readonly [ExtensionTypeId]: "class" | "codemode";
  readonly key: string;
  readonly extensionName: string;
  readonly spec: ExtensionSpec;
  readonly impl: Effect.Effect<ExtensionImpl, never, any> | undefined;
  readonly hasImpl: boolean;
}

export type ExtensionRequirements<T> =
  T extends ExtensionClass<any, any, infer Spec, infer Requires>
    ? Requires | ToolRequirements<NonNullable<Spec["tools"]>[number]>
    : T extends { readonly "~requires": infer Requires }
      ? Requires
      : never;

/**
 * Declare an extension: a named bundle of prompt sections, tools and
 * hooks that conversations select by name.
 *
 * **Example:** Static sections and tools, no behavior
 * ```typescript
 * export class Coder extends Pi.Extension<Coder>()("coder", {
 *   sections: { role: "You are a careful engineer. Run the tests before you finish." },
 *   tools: [RunTests],
 * }) {}
 * ```
 *
 * **Example:** A guard whose hook blocks deploys
 * ```typescript
 * export class Guard extends Pi.Extension<Guard>()(
 *   "guard",
 *   {},
 *   Effect.gen(function* () {
 *     return {
 *       hooks: {
 *         beforeTool: Effect.fn(function* (call) {
 *           return call.name === "deploy" ? Pi.block("Deploys need approval.") : undefined;
 *         }),
 *       },
 *     };
 *   }),
 * ) {}
 * ```
 */
export const Extension =
  <Self>() =>
  <const Name extends string, const Spec extends ExtensionSpec, R = never>(
    name: Name,
    spec: Spec,
    impl?: Effect.Effect<ExtensionImpl, never, R>,
  ): ExtensionClass<Self, Name, Spec, Exclude<R, Scope.Scope>> => {
    const Tag = Context.Service<Self, ExtensionImpl>()(`Pi.Extension/${name}`);
    return class extends Tag {
      static readonly [ExtensionTypeId] = "class";
      static readonly extensionName = name;
      static readonly spec = spec;
      static readonly impl = impl;
      static readonly hasImpl = impl !== undefined;
      static make(implementation: Effect.Effect<ExtensionImpl, never, unknown>) {
        return Layer.effect(this as never, implementation);
      }
    } as unknown as ExtensionClass<Self, Name, Spec, Exclude<R, Scope.Scope>>;
  };

export const isExtension = (u: unknown): u is AnyExtension =>
  (typeof u === "object" || typeof u === "function") && u !== null && ExtensionTypeId in u;
