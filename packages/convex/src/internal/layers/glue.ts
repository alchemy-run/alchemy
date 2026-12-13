/**
 * The names in the modules that Alchemy writes for an app without a
 * `convex/` folder: what a person would write in `convex/` by hand.
 */

/** One generated module of the functions folder. */
export interface GlueModule {
  /** The path below the functions folder without an extension, such as `messages` or `schema`. */
  readonly module: string;
  /** Runs in Node.js. As a file in `convex/` it starts with `"use node";`. */
  readonly node: boolean;
  /** The text without the `"use node";` line. */
  readonly text: string;
}

/** Module names that Convex gives another meaning, so a function path cannot use them. */
export const RESERVED_MODULES = ["schema", "http", "crons", "auth.config", "convex.config"];

const MODULE = /^[A-Za-z0-9_]+(\/[A-Za-z0-9_]+)*$/;
export const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Whether `module` can be the name of a generated module. */
export const isModuleName = (module: string): boolean =>
  MODULE.test(module) &&
  !RESERVED_MODULES.includes(module) &&
  // Folder discovery excludes schema.ts at every depth.
  !module.endsWith("/schema") &&
  !module.split("/").some((part) => part === "_generated" || part === "_deps");

/** The reserved words of a module: an export with one of these names is exported by alias. */
const RESERVED_WORDS = new Set(
  "arguments await break case catch class const continue debugger default delete do else enum eval export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield".split(
    " ",
  ),
);

/** Whether `name` can be the name of a `const`: an identifier that is not a reserved word. */
export const isBindingName = (name: string): boolean =>
  IDENTIFIER.test(name) && !RESERVED_WORDS.has(name);

/** The module and the export name of a function path such as `messages:list`. */
export const splitPath = (path: string) => {
  const colon = path.lastIndexOf(":");
  return colon === -1
    ? { module: path, name: "default" }
    : { module: path.slice(0, colon), name: path.slice(colon + 1) };
};
