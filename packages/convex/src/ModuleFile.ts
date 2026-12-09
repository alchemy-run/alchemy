import type { ModuleRuntime } from "./Module.ts";

/** @internal */
export const ModuleFileTypeId = Symbol.for("@alchemy.run/convex/ModuleFile");

/** What {@link moduleFile} takes besides the file. */
export interface ModuleFileProps<Functions extends string = string> {
  /**
   * `"node"` runs the module in Node.js. Such a module holds only actions.
   * @default "default"
   */
  readonly runtime?: ModuleRuntime;
  /**
   * The names of the functions of the module. Without it the module has
   * every named export of the file, as a file in `convex/` has.
   */
  readonly functions?: ReadonlyArray<Functions>;
  /**
   * The export of the file that holds the functions in one object, each
   * under its name, such as `"default"`. It needs `functions`: a module
   * names its exports in its text. Without it each function is an export of
   * the file.
   */
  readonly record?: string;
}

/**
 * A file of the app that already holds what Convex reads from a module of
 * the functions folder. Made with {@link moduleFile}.
 */
export interface ModuleFile<Functions extends string = string> {
  readonly [ModuleFileTypeId]: typeof ModuleFileTypeId;
  /** The file, as a `file:` URL or an absolute path. */
  readonly main: string;
  readonly runtime: ModuleRuntime;
  readonly functions?: ReadonlyArray<Functions>;
  readonly record?: string;
}

/** Whether a value is made with {@link moduleFile}. */
export const isModuleFile = (value: unknown): value is ModuleFile =>
  typeof value === "object" && value !== null && ModuleFileTypeId in value;

/**
 * A file that is a module of the functions folder as it stands: what a file
 * in `convex/` would be. `Convex.Functions` takes it in `modules`, in place
 * of a class made with `Convex.Module`, and as `http`. Alchemy bundles the
 * file under the name that it gets there. It does not run the file at
 * deploy, so it sets no variable for it: pass what the file reads in `env`.
 *
 * `main` is the file: `import.meta.resolve("./file.ts")`, or an absolute
 * path.
 *
 * In `modules` the exports of the file are Convex functions, made with
 * `query`, `mutation` or `action` of Convex or of a library on top of it.
 * As `http` the default export of the file is Convex's `HttpRouter`.
 *
 * **Example:** A hand-written file of Convex functions
 * ```typescript
 * yield* Convex.Functions("Functions", {
 *   deployment,
 *   modules: {
 *     messages: Convex.moduleFile(import.meta.resolve("./src/messages.ts")),
 *     digest: Convex.moduleFile(import.meta.resolve("./src/digest.ts"), { runtime: "node" }),
 *   },
 *   http: Convex.moduleFile(import.meta.resolve("./src/http.ts")),
 * });
 * ```
 *
 * **Example:** A file whose default export is an object of functions
 * ```typescript
 * modules: {
 *   messages: Convex.moduleFile(import.meta.resolve("./generated/messages.ts"), {
 *     record: "default",
 *     functions: ["add", "list"],
 *   }),
 * }
 * ```
 */
export const moduleFile = <const Functions extends string = string>(
  main: string,
  props: ModuleFileProps<Functions> = {},
): ModuleFile<Functions> => ({
  [ModuleFileTypeId]: ModuleFileTypeId,
  main,
  runtime: props.runtime ?? "default",
  ...(props.functions === undefined ? {} : { functions: props.functions }),
  ...(props.record === undefined ? {} : { record: props.record }),
});
