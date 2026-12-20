/**
 * What a runner does about the object table's schema as it joins the
 * cluster: the runner's storage provides it, so it is the one that decides
 * whether the runner may create the table.
 *
 * @internal
 */
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { SqlClient } from "effect/sql/SqlClient";

export class ObjectSchema extends Context.Service<
  ObjectSchema,
  { readonly ensure: (sql: SqlClient) => Effect.Effect<void> }
>()("alchemy/Cluster/ObjectSchema") {}
