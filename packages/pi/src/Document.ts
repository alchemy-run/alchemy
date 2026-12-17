import type { Context as ChordContext } from "@earendil-works/chord/context";
import {
  defineDoc,
  type ConversationDocToken,
  type ConversationId,
  type JsonObject,
  type Tx,
} from "@earendil-works/pi-durable";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Effectable from "effect/Effectable";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { PiError } from "./Errors.ts";
import { fromPi, messageOf } from "./internal/promise.ts";

/**
 * A document was used where it can't be: outside a tool call or a section
 * (`outside`), or written from a section, which only reads (`read-only`).
 */
export class DocumentUnavailable extends Data.TaggedError("DocumentUnavailable")<{
  readonly kind: string;
  readonly reason: "outside" | "read-only";
  readonly message: string;
}> {}

/** What the running tool call or section may do with its conversation's documents. */
export interface DocumentAccess {
  readonly conversationId: ConversationId;
  readonly snapshot: (
    token: ConversationDocToken<JsonObject>,
    context: ChordContext,
  ) => Promise<Readonly<JsonObject> | undefined>;
  /** Absent in a section: sections only read. */
  readonly commit:
    | (<A>(change: (tx: Tx) => Promise<A>, context: ChordContext) => Promise<A>)
    | undefined;
}

/** The documents of the conversation a tool call or section runs for. */
export class CurrentDocuments extends Context.Service<CurrentDocuments, DocumentAccess>()(
  "~alchemy/Pi/CurrentDocuments",
) {}

/** A Schema whose encoded form is stored as a Pi document. */
export type DocumentSchema = Schema.Codec<any, any, never, never>;

/**
 * A typed document kept per conversation, beside its transcript. Yielding it
 * reads the latest committed value, or `initial` when nothing has been written.
 */
export interface Document<S extends DocumentSchema> extends Effect.Effect<
  S["Type"],
  PiError | DocumentUnavailable
> {
  /** The stored kind: part of what is persisted, so keep it stable. */
  readonly kind: string;
  readonly schema: S;
  /** Pi's token for the document. */
  readonly token: ConversationDocToken<JsonObject>;
  /** Replace the value with what `f` returns, in one Pi commit. Tools only. */
  readonly update: (
    f: (value: S["Type"]) => S["Type"],
  ) => Effect.Effect<S["Type"], PiError | DocumentUnavailable>;
}

/**
 * Declare a document a Pi harness keeps for each conversation, beside its
 * transcript. Yield it to read its value. A tool reads and updates it for the
 * conversation that called it; an extension's section reads it before each
 * model request.
 *
 * Values are stored in the Schema's encoded form and decoded on read. The
 * kind and version are persisted: change `version` when the shape changes.
 *
 * ### Declaring a document
 * **Example:** A task's assignment
 * ```typescript
 * export const Assignment = Pi.Document("acme.assignment", {
 *   schema: Schema.Struct({
 *     summary: Schema.String,
 *     status: Schema.Literals(["open", "done"]),
 *   }),
 *   initial: { summary: "", status: "open" },
 * });
 * ```
 *
 * ### Updating it from a tool
 * **Example:** A tool that records the assignment
 * ```typescript
 * const Assign = AI.Tool(
 *   "assign",
 *   {
 *     description: "Record what the current assignment is.",
 *     parameters: Schema.Struct({ summary: Schema.String }),
 *     success: Schema.Void,
 *   },
 *   Effect.fn(function* ({ summary }) {
 *     yield* Assignment.update((a) => ({ ...a, summary })).pipe(Effect.orDie);
 *   }),
 * );
 * ```
 *
 * ### Reading it in a section
 * **Example:** Show the assignment in every request's system prompt
 * ```typescript
 * export class Tasks extends Pi.Extension<Tasks>()(
 *   "tasks",
 *   {},
 *   Effect.succeed({
 *     sections: {
 *       assignment: Effect.fn(function* () {
 *         const { summary } = yield* Assignment;
 *         return summary ? `Current assignment: ${summary}` : undefined;
 *       }),
 *     },
 *   }),
 * ) {}
 * ```
 */
export const Document = <S extends DocumentSchema>(
  kind: string,
  options: {
    readonly schema: S;
    readonly initial: S["Type"];
    /**
     * The version of the stored shape.
     * @default 1
     */
    readonly version?: number;
  },
): Document<S> => {
  const { schema, initial } = options;
  const encode = Schema.encodeExit(schema);
  const decode = Schema.decodeUnknownExit(schema);
  const invalid = (error: unknown) =>
    new PiError({ message: `Pi document "${kind}": ${messageOf(error)}`, cause: error });
  // A declaration whose own starting value doesn't fit its Schema can never work.
  const start = encode(initial);
  if (Exit.isFailure(start)) throw invalid(start.cause.pipe(Cause.squash));
  const encodedInitial = start.value as JsonObject;
  const token = defineDoc<JsonObject>({
    scope: "conversation",
    history: "latest",
    fork: "current",
    kind,
    version: options.version ?? 1,
    initial: () => structuredClone(encodedInitial),
    // Store a full value now and then, so a read replays few deltas.
    checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 31,
  });
  const access = Effect.flatMap(Effect.serviceOption(CurrentDocuments), (current) =>
    current._tag === "Some"
      ? Effect.succeed(current.value)
      : Effect.fail(
          new DocumentUnavailable({
            kind,
            reason: "outside",
            message: `Pi document "${kind}" is read in a Pi tool call or extension section.`,
          }),
        ),
  );
  const read: Effect.Effect<S["Type"], PiError | DocumentUnavailable> = access.pipe(
    Effect.flatMap(({ snapshot }) => fromPi((context) => snapshot(token, context))),
    Effect.flatMap((stored) =>
      stored === undefined
        ? Effect.succeed(initial)
        : Schema.decodeEffect(schema)(stored).pipe(Effect.mapError(invalid)),
    ),
  );
  const update = (
    f: (value: S["Type"]) => S["Type"],
  ): Effect.Effect<S["Type"], PiError | DocumentUnavailable> =>
    Effect.flatMap(
      access,
      ({ conversationId, commit }): Effect.Effect<S["Type"], PiError | DocumentUnavailable> =>
        commit === undefined
          ? Effect.fail(
              new DocumentUnavailable({
                kind,
                reason: "read-only",
                message: `Pi document "${kind}" is written by tools; a section only reads it.`,
              }),
            )
          : fromPi((context) =>
              commit(async (tx): Promise<Exit.Exit<S["Type"], Schema.SchemaError>> => {
                const draft = (await tx.doc(token, conversationId)) as Record<string, unknown>;
                const current = decode(JSON.parse(JSON.stringify(draft)));
                if (Exit.isFailure(current)) return Exit.failCause(current.cause);
                const next = f(current.value);
                const encoded = encode(next);
                // A value that doesn't fit the Schema changes nothing.
                if (Exit.isFailure(encoded)) return Exit.failCause(encoded.cause);
                const value = encoded.value as Record<string, unknown>;
                for (const key of Object.keys(draft)) if (!(key in value)) delete draft[key];
                Object.assign(draft, value);
                return Exit.succeed(next);
              }, context),
            ).pipe(
              // The commit's own outcome: the new value, or why it didn't fit.
              Effect.flatMap((result) => Effect.mapError(result, invalid)),
            ),
    );
  class PiDocument extends Effectable.Class<S["Type"], PiError | DocumentUnavailable> {
    readonly kind = kind;
    readonly schema = schema;
    readonly token = token;
    readonly update = update;
    asEffect() {
      return read;
    }
  }
  return new PiDocument();
};
