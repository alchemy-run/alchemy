import { posix } from "node:path";
import {
  type Argument,
  type ArrayExpressionElement,
  type ImportDeclaration,
  type ImportSpecifier,
  type ParamPattern,
  parseSync,
  type Program,
  Visitor,
} from "oxc-parser";

/** TypeScript files of the provider packages, where every resource type is declared. */
export const isPackageSource = (path: string) =>
  /^packages\/[^/]+\/src\/.+\.ts$/.test(path) && !path.endsWith(".d.ts");

/** A parsed TypeScript file. */
interface Source {
  path: string;
  text: string;
  program: Program;
}

/** The named imports of a file, each with the module it comes from. */
function* namedImports(source: Source): Generator<[ImportDeclaration, ImportSpecifier]> {
  for (const statement of source.program.body) {
    if (statement.type !== "ImportDeclaration") continue;
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportSpecifier") yield [statement, specifier];
    }
  }
}

const importedName = ({ imported }: ImportSpecifier) =>
  imported.type === "Identifier" ? imported.name : imported.value;

/** Parsed TypeScript files by path, parsed on first use. */
export class SourceFiles {
  readonly #texts: ReadonlyMap<string, string>;
  readonly #parsed = new Map<string, Source>();

  constructor(texts: ReadonlyMap<string, string>) {
    this.#texts = texts;
  }

  paths() {
    return this.#texts.keys();
  }

  text(path: string) {
    return this.#texts.get(path);
  }

  get(path: string) {
    const cached = this.#parsed.get(path);
    if (cached !== undefined) return cached;
    const text = this.#texts.get(path);
    if (text === undefined) return undefined;
    const parsed = parseSync(path, text);
    const [error] = parsed.errors;
    if (error !== undefined) throw new Error(`${path} does not parse: ${error.message}`);
    const source = { path, text, program: parsed.program };
    this.#parsed.set(path, source);
    return source;
  }

  /**
   * The string an expression always has: a string literal, or a `const` of this file or one
   * imported from a relative path, followed through `as const`. Undefined for anything else.
   */
  stringValue(expression: Argument, source: Source): string | undefined {
    if (expression.type === "Literal") {
      return typeof expression.value === "string" ? expression.value : undefined;
    }
    if (expression.type === "TemplateLiteral") {
      return expression.expressions.length === 0
        ? (expression.quasis[0]?.value.cooked ?? undefined)
        : undefined;
    }
    if (expression.type === "TSAsExpression" || expression.type === "ParenthesizedExpression") {
      return this.stringValue(expression.expression, source);
    }
    if (expression.type !== "Identifier") return undefined;
    return this.#constantValue(expression.name, source, new Set());
  }

  #constantValue(name: string, source: Source, seen: Set<string>): string | undefined {
    const key = `${source.path}#${name}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    for (const statement of source.program.body) {
      const declaration =
        statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
      if (declaration?.type !== "VariableDeclaration" || declaration.kind !== "const") continue;
      for (const { id, init } of declaration.declarations) {
        if (id.type === "Identifier" && id.name === name && init !== null) {
          return this.stringValue(init, source);
        }
      }
    }
    for (const [statement, specifier] of namedImports(source)) {
      if (specifier.local.name !== name || !statement.source.value.startsWith(".")) continue;
      const target = this.get(posix.join(posix.dirname(source.path), statement.source.value));
      if (target === undefined) return undefined;
      return this.#constantValue(importedName(specifier), target, seen);
    }
    return undefined;
  }
}

const constructorModules =
  /^(alchemy(\/Resource|\/Platform)?|\.{1,2}\/(.*\/)?(Resource|Platform)\.ts)$/;

/**
 * Local names this file gives to Alchemy's `Resource` and `Platform`, the two functions that
 * declare a resource type. Bindings, actions and policies have their own constructors.
 */
function resourceConstructors(source: Source) {
  const names = new Set<string>();
  for (const [statement, specifier] of namedImports(source)) {
    const imported = importedName(specifier);
    if (
      constructorModules.test(statement.source.value) &&
      statement.importKind !== "type" &&
      specifier.importKind !== "type" &&
      (imported === "Resource" || imported === "Platform")
    ) {
      names.add(specifier.local.name);
    }
  }
  return names;
}

/**
 * A top-level function that passes its parameter `index` to `Resource` or `Platform`, such as
 * `makeHostedPlatform(typeId, ...)` in effect-cluster. Its callers declare the types.
 */
interface Factory {
  path: string;
  name: string;
  index: number;
}

/** A function around a call: its parameters, and its name when a top-level variable holds it. */
interface Enclosing {
  params: ReadonlyArray<ParamPattern>;
  name: string | undefined;
}

/** The names of the top-level variables of a file by the function each one holds. */
function topLevelFunctions(program: Program) {
  const names = new Map<object, string>();
  for (const statement of program.body) {
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (declaration?.type !== "VariableDeclaration") continue;
    for (const { id, init } of declaration.declarations) {
      if (id.type === "Identifier" && init !== null) names.set(init, id.name);
    }
  }
  return names;
}

/** The factory a type argument is a parameter of, when that argument is one. */
function factoryOf(
  argument: Argument,
  path: string,
  enclosing: ReadonlyArray<Enclosing>,
): Factory | undefined {
  if (argument.type !== "Identifier") return undefined;
  for (const { params, name } of enclosing.toReversed()) {
    const index = params.findIndex(
      (parameter) => parameter.type === "Identifier" && parameter.name === argument.name,
    );
    if (index === -1) continue;
    return name === undefined ? undefined : { path, name, index };
  }
  return undefined;
}

/** Local names of `factory` in `source`: its own name, or a named import of its file. */
function factoryNames(factory: Factory, source: Source) {
  const names = new Set<string>();
  if (source.path === factory.path) names.add(factory.name);
  for (const [statement, specifier] of namedImports(source)) {
    if (
      posix.join(posix.dirname(source.path), statement.source.value) === factory.path &&
      importedName(specifier) === factory.name
    ) {
      names.add(specifier.local.name);
    }
  }
  return names;
}

/** A `Resource(...)` or `Platform(...)` call whose type is not a constant string. */
interface UnresolvedDeclaration {
  path: string;
  text: string;
}

/**
 * Every resource type tag the files declare: the first argument of each `Resource(...)` and
 * `Platform(...)` call, directly or through a factory, and the `aliases` in its options. Each tag
 * maps to the first file that declares it.
 */
export function declaredResourceTypes(files: SourceFiles) {
  const tags = new Map<string, string>();
  const unresolved: UnresolvedDeclaration[] = [];
  const factories: Factory[] = [];
  const paths = [...files.paths()].sort();
  const scan = (pattern: RegExp, constructors: (source: Source) => Set<string>, index: number) => {
    for (const path of paths) {
      const text = files.text(path);
      if (text === undefined || !pattern.test(text)) continue;
      const source = files.get(path);
      if (source === undefined) continue;
      const names = constructors(source);
      if (names.size === 0) continue;
      const functionNames = topLevelFunctions(source.program);
      // A method is no function expression of the language, so no factory.
      const methods = new Set<object>();
      const enclosing: Enclosing[] = [];
      const enter = (node: { params: ReadonlyArray<ParamPattern> }) => {
        if (!methods.has(node)) {
          enclosing.push({ params: node.params, name: functionNames.get(node) });
        }
      };
      const exit = (node: object) => {
        if (!methods.has(node)) enclosing.pop();
      };
      const add = (expression: Argument | ArrayExpressionElement) => {
        if (expression === null) return;
        const tag = files.stringValue(expression, source);
        if (tag !== undefined) {
          if (!tags.has(tag)) tags.set(tag, path);
          return;
        }
        const factory = factoryOf(expression, path, enclosing);
        if (factory === undefined) {
          unresolved.push({ path, text: text.slice(expression.start, expression.end) });
        } else {
          factories.push(factory);
        }
      };
      new Visitor({
        MethodDefinition: (node) => methods.add(node.value),
        Property: (node) => {
          if (node.method || node.kind !== "init") methods.add(node.value);
        },
        ArrowFunctionExpression: enter,
        "ArrowFunctionExpression:exit": exit,
        FunctionExpression: enter,
        "FunctionExpression:exit": exit,
        CallExpression: (node) => {
          if (node.callee.type !== "Identifier" || !names.has(node.callee.name)) return;
          const type = node.arguments[index];
          const options = node.arguments[index + 1];
          if (type !== undefined) add(type);
          if (options?.type !== "ObjectExpression") return;
          for (const property of options.properties) {
            if (
              property.type === "Property" &&
              !property.computed &&
              !property.method &&
              !property.shorthand &&
              property.key.type === "Identifier" &&
              property.key.name === "aliases" &&
              property.value.type === "ArrayExpression"
            ) {
              property.value.elements.forEach(add);
            }
          }
        },
      }).visit(source.program);
    }
  };
  scan(/\b(Resource|Platform)\b/, resourceConstructors, 0);
  for (const factory of factories.splice(0)) {
    scan(
      new RegExp(`\\b${factory.name}\\b`),
      (source) => factoryNames(factory, source),
      factory.index,
    );
  }
  return { tags, unresolved };
}
