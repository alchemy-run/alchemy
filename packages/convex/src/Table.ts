import type {
  GenericSchema,
  GenericTableInfo,
  OrderedQuery,
  PaginationOptions,
  Query as ConvexQuery,
  QueryInitializer,
  SchemaDefinition,
} from "convex/server";
import { defineSchema, defineTable, type TableDefinition } from "convex/server";
import type { GenericId } from "convex/values";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { type Codec, Reader, Writer } from "./Function.ts";
import { requireListed } from "./internal/server/lists.ts";
import { exact, Id, validator, type ValidatorOf } from "./Value.ts";

type ObjectSchema = Schema.Struct<Schema.Struct.Fields> &
  Schema.Codec<any, Record<string, any>, never, never>;

/** An object schema whose fields Convex can store, or a union of them for documents of several shapes. */
export type TableSchema =
  | ObjectSchema
  | (Schema.Union<ReadonlyArray<ObjectSchema>> &
      Schema.Codec<any, Record<string, any>, never, never>);

type BaseDefinition<S extends TableSchema> = TableDefinition<ValidatorOf<S["Encoded"]>>;

/** What Convex knows about the table: the encoded document, field paths and indexes. */
export type TableInfo<Name extends string, Definition extends TableDefinition<any, any, any, any>> =
  Definition extends TableDefinition<
    infer Fields,
    infer Indexes,
    infer SearchIndexes,
    infer VectorIndexes
  >
    ? {
        document: { _id: GenericId<Name>; _creationTime: number } & Fields["type"];
        fieldPaths: "_id" | "_creationTime" | Fields["fieldPaths"];
        indexes: Indexes & { by_id: ["_id"]; by_creation_time: ["_creationTime"] };
        searchIndexes: SearchIndexes;
        vectorIndexes: VectorIndexes;
      }
    : GenericTableInfo;

/** A stored document: the schema's type plus the fields Convex adds. */
export type Document<Name extends string, S extends TableSchema> = S["Type"] & {
  readonly _id: GenericId<Name>;
  readonly _creationTime: number;
};

/** A document as Convex returns it to a client: the stored fields plus the fields Convex adds. */
export type StoredDocument<Name extends string, S extends TableSchema> = S["Encoded"] & {
  readonly _id: GenericId<Name>;
  readonly _creationTime: number;
};

/** A query built with Convex's own builder, run and decoded as Effects. */
export interface TableQuery<Doc> {
  /** Every matching document. */
  readonly collect: Effect.Effect<ReadonlyArray<Doc>, never, Reader>;
  /** The first match, if any. */
  readonly first: Effect.Effect<Option.Option<Doc>, never, Reader>;
  /** The only match, if any. Dies if more than one matches, as Convex does. */
  readonly unique: Effect.Effect<Option.Option<Doc>, never, Reader>;
  /** The first `n` matches. */
  readonly take: (n: number) => Effect.Effect<ReadonlyArray<Doc>, never, Reader>;
  /** One page of matches and the cursor for the next. */
  readonly paginate: (options: PaginationOptions) => Effect.Effect<
    {
      readonly page: ReadonlyArray<Doc>;
      readonly isDone: boolean;
      readonly continueCursor: string;
    },
    never,
    Reader
  >;
}

export interface Table<
  Name extends string = string,
  S extends TableSchema = TableSchema,
  Definition extends TableDefinition<any, any, any, any> = BaseDefinition<S>,
> {
  readonly name: Name;
  /** The fields you store. */
  readonly schema: S;
  /** Convex's table definition, with its indexes. {@link schema} puts it in `defineSchema`. */
  readonly definition: Definition;
  /** An ID in this table. */
  readonly Id: Schema.Codec<GenericId<Name>, GenericId<Name>, never, never>;
  /** A stored document, with `_id` and `_creationTime`. */
  readonly Document: Schema.Codec<Document<Name, S>, StoredDocument<Name, S>, never, never>;
  /** The ID in `value`, for text from outside such as a URL. None if it is not an ID of this table. */
  readonly normalizeId: (
    value: string,
  ) => Effect.Effect<Option.Option<GenericId<Name>>, never, Reader>;
  /** The document with this ID, if it exists. */
  readonly get: (
    id: GenericId<Name>,
  ) => Effect.Effect<Option.Option<Document<Name, S>>, never, Reader>;
  /**
   * Query the table with Convex's query builder, typed by its indexes.
   * Without `build`, it reads every document in creation order.
   */
  readonly query: (
    build?: (
      q: QueryInitializer<TableInfo<Name, Definition>>,
    ) => ConvexQuery<TableInfo<Name, Definition>> | OrderedQuery<TableInfo<Name, Definition>>,
  ) => TableQuery<Document<Name, S>>;
  /** Store a document and return its ID. */
  readonly insert: (value: S["Type"]) => Effect.Effect<GenericId<Name>, Schema.SchemaError, Writer>;
  /** Change some fields. A field set to `undefined` is removed. */
  readonly patch: (
    id: GenericId<Name>,
    value: Partial<S["Type"]>,
  ) => Effect.Effect<void, Schema.SchemaError, Writer>;
  /** Replace the whole document. */
  readonly replace: (
    id: GenericId<Name>,
    value: S["Type"],
  ) => Effect.Effect<void, Schema.SchemaError, Writer>;
  /** Delete the document. */
  readonly delete: (id: GenericId<Name>) => Effect.Effect<void, never, Writer>;
}

/**
 * A Convex table whose documents are described by an Effect Schema. Indexes
 * use Convex's own builder, so every index type Convex has works here.
 *
 * Its methods run on the database of the function they're called from: a
 * query may only read, and writing from one doesn't type-check.
 *
 * ### Defining a Table
 * **Example:** A table with an index
 * ```typescript
 * export const Messages = Convex.Table(
 *   "messages",
 *   Schema.Struct({ channel: Schema.String, body: Schema.String }),
 *   (table) => table.index("by_channel", ["channel"]),
 * );
 * ```
 *
 * **Example:** `convex/schema.ts`
 * ```typescript
 * export default Convex.schema(Messages);
 * ```
 *
 * **Example:** Documents of several shapes
 * ```typescript
 * export const Invites = Convex.Table(
 *   "invites",
 *   Schema.Union([
 *     Schema.Struct({ status: Schema.Literal("open"), code: Schema.String }),
 *     Schema.Struct({ status: Schema.Literal("used"), by: Convex.Id("users") }),
 *   ]),
 *   (table) => table.index("by_code", ["code"]),
 * );
 * ```
 * A document must match one shape exactly: a field of no shape is refused.
 *
 * ### Reading and Writing
 * **Example:** Read by index, then insert
 * ```typescript
 * const recent = yield* Messages.query((q) =>
 *   q.withIndex("by_channel", (r) => r.eq("channel", channel)).order("desc"),
 * ).take(10);
 * const id = yield* Messages.insert({ channel, body });
 * ```
 *
 * @primitive
 * @product Functions
 */
export function Table<const Name extends string, S extends TableSchema>(
  name: Name,
  schema: S,
): Table<Name, S>;
export function Table<
  const Name extends string,
  S extends TableSchema,
  Definition extends TableDefinition<any, any, any, any>,
>(
  name: Name,
  schema: S,
  indexes: (table: BaseDefinition<S>) => Definition,
): Table<Name, S, Definition>;
export function Table(
  name: string,
  schema: TableSchema,
  indexes?: (table: TableDefinition<any>) => TableDefinition<any, any, any, any>,
): Table<string, any, any> {
  const base = defineTable(validator(schema) as ValidatorOf<Record<string, unknown>>);
  const id = Id(name);
  const shapes = "members" in schema ? schema.members : [schema];
  const documents = shapes.map(({ fields }) =>
    Schema.Struct({ ...fields, _id: id, _creationTime: Schema.Number }),
  );
  // Effect drops fields that a shape does not have, so a document could match
  // the wrong shape and lose data. Convex's objects are exact too.
  const several = shapes.length > 1;
  const oneShape = (codec: Codec) => (several ? exact(codec) : codec);
  const DocumentSchema = oneShape(
    (documents.length === 1 ? documents[0] : Schema.Union(documents)) as Codec,
  );
  const stored = oneShape(schema);
  const decode = (document: unknown) =>
    Schema.decodeUnknownEffect(DocumentSchema)(document).pipe(Effect.orDie);
  const decodeAll = (documents: ReadonlyArray<unknown>) => Effect.forEach(documents, decode);
  const encode = (value: unknown) =>
    Schema.encodeUnknownEffect(stored)(value) as Effect.Effect<
      Record<string, any>,
      Schema.SchemaError
    >;
  // Multi-shape patches encode the full document below.
  const fields = (shapes[0]?.fields ?? {}) as Record<string, Schema.Codec<unknown>>;
  const encodeSome = (value: Record<string, unknown>) =>
    Effect.forEach(Object.entries(value), ([key, field]) =>
      field === undefined
        ? Effect.succeed([key, undefined] as const)
        : Schema.encodeUnknownEffect(Object.hasOwn(fields, key) ? fields[key]! : Schema.Never)(
            field,
          ).pipe(Effect.map((encoded): readonly [string, unknown] => [key, encoded])),
    ).pipe(Effect.map(Object.fromEntries));
  // The shape of a document decides how a field is stored, and a patch can
  // move the document to another shape. So the whole document is encoded.
  const patched = (documentId: GenericId<string>, value: Record<string, unknown>) =>
    write((db) => db.get(name, documentId)).pipe(
      Effect.flatMap((document) =>
        document === null
          ? Effect.die(new Error(`The table "${name}" has no document ${documentId} to patch.`))
          : decode(document),
      ),
      Effect.flatMap(({ _id, _creationTime, ...fields }) =>
        encode(
          Object.fromEntries(
            Object.entries({ ...fields, ...value }).filter(([, field]) => field !== undefined),
          ),
        ),
      ),
    );
  const listed = requireListed("schema", name);
  const read = <A>(use: (db: Reader["Service"]) => Promise<A>) =>
    Effect.andThen(
      listed,
      Reader.use((db) => Effect.promise(() => use(db))),
    );
  const write = <A>(use: (db: Writer["Service"]) => Promise<A>) =>
    Effect.andThen(
      listed,
      Writer.use((db) => Effect.promise(() => use(db))),
    );

  const query = (build?: (q: QueryInitializer<any>) => ConvexQuery<any> | OrderedQuery<any>) => {
    const make = (db: Reader["Service"]) => {
      const q = db.query(name);
      return build === undefined ? q : build(q);
    };
    const one = (pick: (query: OrderedQuery<any>) => Promise<unknown>) =>
      read((db) => pick(make(db))).pipe(
        Effect.flatMap((document) =>
          document === null ? Effect.succeedNone : Effect.asSome(decode(document)),
        ),
      );
    return {
      collect: read((db) => make(db).collect()).pipe(Effect.flatMap(decodeAll)),
      first: one((q) => q.first()),
      unique: one((q) => q.unique()),
      take: (n: number) => read((db) => make(db).take(n)).pipe(Effect.flatMap(decodeAll)),
      paginate: (options: PaginationOptions) =>
        read((db) => make(db).paginate(options)).pipe(
          Effect.flatMap((result) =>
            Effect.map(decodeAll(result.page), (page) => ({
              page,
              isDone: result.isDone,
              continueCursor: result.continueCursor,
            })),
          ),
        ),
    } satisfies TableQuery<unknown>;
  };

  return {
    name,
    schema,
    definition: indexes === undefined ? base : indexes(base),
    Id: id,
    Document: DocumentSchema,
    normalizeId: (value) =>
      Effect.andThen(
        listed,
        Reader.useSync((db) => Option.fromNullishOr(db.normalizeId(name, value))),
      ),
    get: (documentId) =>
      read((db) => db.get(name, documentId)).pipe(
        Effect.flatMap((document) =>
          document === null ? Effect.succeedNone : Effect.asSome(decode(document)),
        ),
      ),
    query,
    insert: (value) =>
      encode(value).pipe(Effect.flatMap((encoded) => write((db) => db.insert(name, encoded)))),
    patch: (documentId, value) =>
      several
        ? patched(documentId, value).pipe(
            Effect.flatMap((encoded) => write((db) => db.replace(name, documentId, encoded))),
          )
        : encodeSome(value).pipe(
            Effect.flatMap((encoded) => write((db) => db.patch(name, documentId, encoded))),
          ),
    replace: (documentId, value) =>
      encode(value).pipe(
        Effect.flatMap((encoded) => write((db) => db.replace(name, documentId, encoded))),
      ),
    delete: (documentId) => write((db) => db.delete(name, documentId)),
  };
}

/**
 * The schema of an app or a component: its tables, or what Convex's own
 * `defineSchema` returns. Use the second for the tables of a library.
 *
 * ```typescript
 * schema: defineSchema({ ...authTables, messages: Messages.definition })
 * ```
 */
export type SchemaInput =
  | ReadonlyArray<Table<any, any, any>>
  | SchemaDefinition<GenericSchema, boolean>;

type TablesOf<Tables extends ReadonlyArray<Table<any, any, any>>> = {
  [T in Tables[number] as T["name"]]: T["definition"];
};

/**
 * The `convex/schema.ts` default export for these tables. Mix in tables
 * defined with `defineTable` by spreading `definition`s into `defineSchema`
 * yourself instead.
 *
 * **Example:** `convex/schema.ts`
 * ```typescript
 * export default Convex.schema(Messages, Users);
 * ```
 */
export const schema = <const Tables extends ReadonlyArray<Table<any, any, any>>>(
  ...tables: Tables
) =>
  defineSchema(
    Object.fromEntries(tables.map((table) => [table.name, table.definition])) as TablesOf<Tables>,
  );
