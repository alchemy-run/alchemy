/**
 * A writer for Cap'n Proto text values: the literal syntax of a
 * `config.capnp`, workerd's native configuration format.
 *
 * @internal
 */

const EMBED = Symbol.for("alchemy/Workerd/Capnp/Embed");
const VOID = Symbol.for("alchemy/Workerd/Capnp/Void");

/** The content of a file beside the config, read when workerd loads it. */
export interface Embed {
  readonly [EMBED]: string;
}

/** A field of type `Void`: a union member that carries no value. */
export interface Void {
  readonly [VOID]: true;
}

export type Value =
  | string
  | number
  | boolean
  | Embed
  | Void
  | ReadonlyArray<Value>
  | { readonly [field: string]: Value | undefined };

/** `embed "<path>"`, with `path` relative to the config file. */
export const embed = (path: string): Embed => ({ [EMBED]: path });

/**
 * A text value the node fills in from its environment as it starts, for a
 * field of the configuration that has no `fromEnvironment` of its own (a
 * database password, a TLS private key). The configuration, and the image
 * built from it, hold only the variable's name.
 */
export const fromNodeEnvironment = (variable: string, encoding: "text" | "base64" = "text") =>
  encoding === "base64" ? `@@WORKERD_ENV_B64:${variable}@@` : `@@WORKERD_ENV:${variable}@@`;

/** `void`, for a union member that carries no value. */
export const unit: Void = { [VOID]: true };

/**
 * A string literal. Cap'n Proto has no `\u` escape: text beyond ASCII is
 * written as it is (the file is UTF-8), and control characters as `\xNN`.
 */
const text = (value: string) => {
  let out = '"';
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (char === '"') out += '\\"';
    else if (char === "\\") out += "\\\\";
    else if (char === "\n") out += "\\n";
    else if (char === "\r") out += "\\r";
    else if (char === "\t") out += "\\t";
    else if (code < 0x20 || code === 0x7f) out += `\\x${code.toString(16).padStart(2, "0")}`;
    else out += char;
  }
  return `${out}"`;
};

const isEmbed = (value: object): value is Embed => EMBED in value;
const isVoid = (value: object): value is Void => VOID in value;

/** `value` as a Cap'n Proto text literal. Fields that are `undefined` are left out. */
export const encode = (value: Value, indent = ""): string => {
  if (typeof value === "string") return text(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    const items = value as ReadonlyArray<Value>;
    if (items.length === 0) return "[]";
    const inner = `${indent}  `;
    return `[\n${items.map((item) => `${inner}${encode(item, inner)}`).join(",\n")},\n${indent}]`;
  }
  const struct = value as object;
  if (isEmbed(struct)) return `embed ${text(struct[EMBED])}`;
  if (isVoid(struct)) return "void";
  const fields = Object.entries(struct as { [field: string]: Value | undefined }).filter(
    (entry): entry is [string, Value] => entry[1] !== undefined,
  );
  if (fields.length === 0) return "()";
  const inner = `${indent}  `;
  return `(\n${fields
    .map(([name, field]) => `${inner}${name} = ${encode(field, inner)}`)
    .join(",\n")},\n${indent})`;
};

/** A `config.capnp` whose `config` constant is `value`. */
export const configFile = (value: Value) =>
  `using Workerd = import "/workerd/workerd.capnp";\n\nconst config :Workerd.Config = ${encode(value)};\n`;
