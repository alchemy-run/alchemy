import type * as Context from "effect/Context";
import type { FunctionDeclaration } from "../Function.ts";
import type { Table } from "../Table.ts";

/** A declaration class: the tag a Layer provides, with what it says about the function. */
export type Declared = FunctionDeclaration & Context.Key<any, any>;

/**
 * Exploration: every declaration and table that was evaluated in this
 * process or isolate, by path and by name. Generated modules read it when
 * they cannot import a declaration by an export name.
 */
export const declarations = new Map<string, Declared>();
export const tables = new Map<string, Table<any, any, any>>();
