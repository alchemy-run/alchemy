import type { Credentials } from "@distilled.cloud/daytona-v2/Credentials";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as SchemaAST from "effect/SchemaAST";

/** A generated Daytona v2 operation: callable with its input, and an Effect. */
type Operation<I, O, E> = ((input: I) => Effect.Effect<O, E, Credentials | HttpClient.HttpClient>) &
  Effect.Effect<unknown, never, unknown>;

/** Members a sandbox-scoped client fills in itself. */
export type SandboxFixed = "sandbox_id";

/** Members an organization-scoped client fills in itself. */
export type OrganizationFixed = "org_id";

/** Members a project-scoped client fills in itself. */
export type ProjectFixed = "project_id";

/** One operation, with the fields the client fixes removed from its input. */
export type ScopedOperation<I, O, E, F extends PropertyKey = SandboxFixed, ExtraE = never> =
  {} extends Omit<I, F>
    ? (input?: Omit<I, F>) => Effect.Effect<O, E | ExtraE, RuntimeContext>
    : (input: Omit<I, F>) => Effect.Effect<O, E | ExtraE, RuntimeContext>;

/**
 * Every operation of a generated service module (`@distilled.cloud/daytona-v2/processes`,
 * `/files`, `/git`, …), re-exposed with Daytona v2's own parameters and typed errors,
 * minus the fields the client supplies (the sandbox, project, or organization).
 */
export type ScopedModule<M, F extends PropertyKey = SandboxFixed, ExtraE = never> = {
  readonly [
    K in keyof M as M[K] extends Operation<any, any, any> ? K : never
  ]: M[K] extends Operation<infer I, infer O, infer E>
    ? ScopedOperation<I, O, E, F, ExtraE>
    : never;
};

const isOperation = (
  name: string,
  value: unknown,
): value is (input: unknown) => Effect.Effect<unknown, unknown, unknown> =>
  typeof value === "function" && /^[a-z]/.test(name);

/** The members an operation's input declares, read from its schema on first use. */
const inputMembers = (op: object): ReadonlySet<string> | undefined => {
  if (!("input" in op)) return undefined;
  const schema = op.input;
  if (typeof schema !== "object" || schema === null || !("ast" in schema)) return undefined;
  let ast = schema.ast as SchemaAST.AST;
  while (SchemaAST.isSuspend(ast)) ast = ast.thunk();
  return SchemaAST.isObjects(ast)
    ? new Set(ast.propertySignatures.map((p) => String(p.name)))
    : undefined;
};

/**
 * Wrap every operation of `module`: merge `fixed` into each input and run
 * the call through `run` (which supplies credentials and sandbox scope).
 */
export const scopeModule = <M extends object, F extends PropertyKey = SandboxFixed, ExtraE = never>(
  module: M,
  fixed: Record<string, unknown> | Effect.Effect<Record<string, unknown>, never, RuntimeContext>,
  run: <A, E>(
    effect: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ) => Effect.Effect<A, E | ExtraE, RuntimeContext>,
): ScopedModule<M, F, ExtraE> => {
  const fields = Effect.isEffect(fixed) ? fixed : Effect.succeed(fixed);
  return Object.fromEntries(
    Object.entries(module)
      .filter(([name, value]) => isOperation(name, value))
      .map(([name, op]) => {
        // Only pass fixed fields the operation actually models.
        let members: ReadonlySet<string> | undefined;
        const fixedFor = (all: Record<string, unknown>) => {
          members ??= inputMembers(op) ?? new Set(Object.keys(all));
          return Object.fromEntries(Object.entries(all).filter(([key]) => members!.has(key)));
        };
        const call = op as (
          input: unknown,
        ) => Effect.Effect<unknown, unknown, Credentials | HttpClient.HttpClient>;
        return [
          name,
          (input?: Record<string, unknown>) =>
            // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- operations are looked up by name on the generated client
            Effect.flatMap(fields, (all) => run(call({ ...input, ...fixedFor(all) }))),
        ];
      }),
    // Object.fromEntries cannot synthesize a mapped type; entries match ScopedModule<M, F>.
  ) as unknown as ScopedModule<M, F>;
};

/** The named operations of a module, as a module-shaped object. */
export const pick = <M extends object, K extends keyof M>(
  module: M,
  names: readonly K[],
): Pick<M, K> => Object.fromEntries(names.map((name) => [name, module[name]])) as Pick<M, K>;
