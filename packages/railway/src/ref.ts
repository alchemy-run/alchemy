import * as Output from "alchemy/Output";
import { isRef, type Ref } from "alchemy/Ref";
import type { ResourceLike } from "alchemy/Resource";
import type { Variable } from "./Variable.ts";

/**
 * A Railway variable-reference template (`${{Service.KEY}}` or
 * `${{shared.NAME}}`). Pass as {@link Variable} `value` or `Service.env`.
 *
 * Distinct from the unexported resource-prop `Ref<T>`. Never export that
 * `Ref`.
 */
export type VariableRef = string;

type LiteralNamespace =
  | string
  | {
      readonly LogicalId: string;
      readonly Type?: never;
      readonly name?: never;
    };

type NamedResource =
  | { readonly name: Output.Output<string> }
  | Ref<ResourceLike<string, object, { readonly name: string }>>;

/** A named resource, a literal namespace, or a plain LogicalId stub. */
export type VariableRefSource = NamedResource | LiteralNamespace;

const quoteName = (name: string) => (/^[\w-]+$/.test(name) ? name : JSON.stringify(name));

// Resource.ref() already returns an Output whose proxy also answers isRef's symbol probe.
const isRawRef = (value: unknown): value is Ref => !Output.isOutput(value) && isRef(value);

const namespaceOf = (resource: VariableRefSource) => {
  if (typeof resource === "string") return resource.trim() || "shared";
  if (isRawRef(resource)) return Output.map(Output.of(resource), ({ name }) => quoteName(name));
  if (resource.name !== undefined) return Output.map(resource.name, quoteName);
  return resource.LogicalId.trim() || "shared";
};

/**
 * Emit a Railway variable-reference template (`${{Service.KEY}}` or
 * `${{shared.NAME}}`). Distinct from the unexported resource-prop
 * `Ref<T>` — never export that `Ref`.
 *
 * Passing a resource returns an Output that depends on its Railway name.
 * A service named `My API` produces `${{"My API".PORT}}` for the key `PORT`.
 * The key can also be an Output, such as a service variable's `name`.
 * Literal namespaces with literal keys still return plain strings.
 *
 * Store the string as a {@link Variable} `value` (or on `Service.env`).
 * Railway keeps the template (`unrendered: true`) and interpolates it at
 * build/runtime. Use {@link ConnectPostgres} to read a connection string
 * inside an Effect-native Service.
 *
 * @see https://docs.railway.com/variables/reference#template-syntax
 * @see https://docs.railway.com/infrastructure-as-code/reference
 *
 * ### Reference a service variable
 * Pass the resource and the variable key. Use `Output.interpolate` when
 * composing the reference with other strings.
 *
 * **Example:** Reference Postgres DATABASE_URL
 * ```typescript
 * const db = yield* Railway.Postgres("Db", { project: site });
 * yield* Railway.Variable("DatabaseUrl", {
 *   project: site,
 *   service: api,
 *   name: "DATABASE_URL",
 *   value: Railway.ref(db, "DATABASE_URL"),
 * });
 * ```
 *
 * **Example:** Use the name of a service-scoped Variable
 * ```typescript
 * const port = yield* Railway.Variable("Port", {
 *   project: site, service: api, name: "PORT", value: "3000",
 * });
 * const apiPort = Railway.ref(api, port.name);
 * ```
 *
 * ### Shared variables
 * Pass a shared Variable to depend on its creation. For an existing
 * variable outside the stack, use the literal `"shared"` namespace.
 *
 * **Example:** Shared variable
 * ```typescript
 * const dsn = yield* Railway.Variable("Dsn", {
 *   project: site, name: "SENTRY_DSN", value: sentryDsn,
 * });
 * const env = {
 *   SENTRY_DSN: Railway.ref(dsn),
 *   REGION: Railway.ref("shared", "REGION"),
 * };
 * ```
 *
 * @resource
 * @product Project
 */
export function ref(variable: Variable | Ref<Variable>): Output.Output<string>;
export function ref(
  resource: NamedResource,
  key: string | Output.Output<string>,
): Output.Output<string>;
export function ref(resource: VariableRefSource, key: Output.Output<string>): Output.Output<string>;
export function ref(resource: LiteralNamespace, key: string): VariableRef;
export function ref(
  resource: VariableRefSource,
  key: string | Output.Output<string>,
): Output.Output<string> | VariableRef;
export function ref(
  ...args: [Variable | Ref<Variable>] | [VariableRefSource, string | Output.Output<string>]
): Output.Output<string> | VariableRef {
  if (args.length === 1) {
    const [variable] = args;
    const attrs = isRawRef(variable)
      ? Output.map(Output.of(variable), ({ name, serviceId }) => [name, serviceId] as const)
      : Output.all(variable.name, variable.serviceId);
    return Output.map(attrs, ([key, service]) => {
      if (service !== undefined) {
        throw new Error(
          "Railway.ref(variable) requires a shared variable. Use Railway.ref(service, variable.name).",
        );
      }
      return `\${{shared.${key}}}`;
    });
  }
  const [resource, key] = args;
  const namespace = namespaceOf(resource);
  return typeof namespace === "string" && typeof key === "string"
    ? `\${{${namespace}.${key}}}`
    : Output.interpolate`\${{${namespace}.${key}}}`;
}
