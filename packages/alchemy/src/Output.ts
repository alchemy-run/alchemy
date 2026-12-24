import * as Config from "effect/Config";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import { pipe } from "effect/Function";
import * as Option from "effect/Option";
import type { Pipeable } from "effect/Pipeable";
import * as Redacted from "effect/Redacted";
import { SingleShotGen } from "effect/Utils";
import { ArtifactStore } from "./Artifacts.ts";
import { getRefMetadata, isRef, type Ref } from "./Ref.ts";
import { isResource, type Resource, type ResourceLike } from "./Resource.ts";
import { RuntimeContext, sanitizeKey } from "./RuntimeContext.ts";
import { StackContext } from "./StackContext.ts";
import { Stage } from "./Stage.ts";
import * as State from "./State/State.ts";
import { isPlainData, isPrimitive, type Primitive } from "./Util/data.ts";

const inspect = Symbol.for("nodejs.util.inspect.custom");

export const of = <R extends ResourceLike>(
  resource: Ref<R> | R,
): R extends ResourceLike ? ResourceExpr<R["Attributes"]> : RefExpr<R["Attributes"]> => {
  if (isRef(resource)) {
    const metadata = getRefMetadata(resource);
    return new RefExpr(
      metadata.stack,
      metadata.stage,
      metadata.id,
      // Surface the target's resource type and logical id as
      // statically-known properties so duck-typing classifiers (Worker
      // env bindings) and label/bind templates (`${resource.LogicalId}`,
      // `host.bind\`...\``) identify the ref exactly like a
      // locally-declared resource.
      {
        LogicalId: metadata.id,
        ...(metadata.type !== undefined ? { Type: metadata.type } : {}),
      },
    ) as any;
  }
  return new ResourceExpr(resource) as any;
};

export const asOutput = <T>(t: T | Output<T> | Effect.Effect<T>): Output<T> =>
  isOutput(t) ? t : Effect.isEffect(t) ? new EffectExpr(VoidExpr, () => t) : new LiteralExpr(t);

/**
 * Lift a plan-time Effect into an {@link Output}.
 *
 * The effect runs when the stack resolves the Output during plan/deploy —
 * with the stack's services (cloud credentials, region, ...) provided — and
 * never inside a deployed runtime: constructing the Output is inert, so
 * helpers built on `fromEffect` (e.g. AMI lookups) are safe to call from
 * composition code that is re-executed inside a Function/Worker/Instance
 * bundle.
 *
 * The effect must not fail (`E = never`) — die with a descriptive error for
 * unresolvable lookups.
 */
export const fromEffect = <A, Req = never>(
  effect: Effect.Effect<A, never, Req>,
): ToOutput<A, Req> => new EffectExpr(VoidExpr, () => effect) as any;

export const isOutput = (value: any): value is Output<any> =>
  value && (typeof value === "object" || typeof value === "function") && ExprSymbol in value;

export interface Output<A = any, Req = any> extends Pipeable {
  /** @internal phantom */
  readonly kind: string;
  /** @internal phantom */
  readonly A: A;
  /** @internal phantom */
  readonly req: Req;
  /** @internal phantom */
  [Symbol.iterator](): Iterator<Effect.Effect<void, never, Req>, Accessor<A>, void>;
  bind(id: string): Effect.Effect<Effect.Effect<A>, never, RuntimeContext>;
  asEffect(): Effect.Effect<Accessor<A>, never, Req>;
  as<T>(): Output<T, Req>;
}

export interface Accessor<A> extends Effect.Effect<A> {}

export type ToOutput<A, Req = never> =
  // Branded primitives (`string & Brand<"...">`) are assignable to `object`
  // via the brand intersection, so they must short-circuit to a plain Output
  // before the object check — otherwise they explode into an ObjectExpr
  // mapped over every String/Number method. Date is opaque for the same
  // reason (mirrors AttrOutput in Resource.ts). Redacted is opaque because
  // `evaluate` returns it by identity, as a leaf.
  [A] extends [Primitive | Date | Redacted.Redacted<any>]
    ? Output<A, Req>
    : [Extract<A, object>] extends [never]
      ? Output<A, Req>
      : [Extract<A, any[]>] extends [never]
        ? ObjectExpr<
            {
              [attr in keyof A]: A[attr];
            },
            Req
          >
        : ArrayExpr<Extract<A, any[]>, Req>;

export const ExprSymbol = Symbol.for("alchemy/Expr");

const exprKind = (node: any): unknown => node?.[ExprSymbol]?.kind ?? node?.kind;

export const isExpr = (value: any): value is Expr<any> =>
  value && (typeof value === "object" || typeof value === "function") && ExprSymbol in value;

export type Expr<A = any, Req = any> =
  | AllExpr<Expr<A, Req>[]>
  | ApplyExpr<any, A, Req>
  | EffectExpr<any, A, Req>
  | FlatMapExpr<any, A, Req>
  | LiteralExpr<A>
  | NamedExpr<A, Req>
  | PropExpr<A, keyof A, Req>
  | ResourceExpr<A, Req>
  | RefExpr<A>
  | StackRefExpr<A>;

/** What each host's keys were bound for. */
const claimedKeys = new WeakMap<object, Map<string, string>>();

/**
 * Two Outputs can have one key (`team-a.url` and `team_a.url`, or those of two
 * resources with one logical ID in two namespaces). The second would replace the
 * first's value, and both would read it, so refuse at deploy.
 */
export const claimKey = (
  host: object,
  key: string,
  owner: string,
  remedy = "Give one of them another name with Output.named.",
): Effect.Effect<void> =>
  Effect.suspend(() => {
    if (globalThis.__ALCHEMY_RUNTIME__) return Effect.void;
    let claimed = claimedKeys.get(host);
    if (claimed === undefined) claimedKeys.set(host, (claimed = new Map()));
    const holder = claimed.get(key);
    claimed.set(key, holder ?? owner);
    return holder === undefined || holder === owner
      ? Effect.void
      : Effect.die(new Error(`Two different Outputs are bound to this host as ${key}. ${remedy}`));
  });

/**
 * {@link claimKey} for what `target` resolves to, such as the Worker a service
 * binding reaches. One that can't be told from others needs a name first.
 */
export const claimTarget = <T>(
  host: object,
  key: string,
  target: T | Output<T, any>,
  remedy?: string,
): Effect.Effect<void> =>
  Effect.suspend(() =>
    !globalThis.__ALCHEMY_RUNTIME__ && isAnonymous(target)
      ? Effect.die(
          new Error(
            `Name the computed Output that ${key} is bound to with Output.named, so the host can tell it from others.`,
          ),
        )
      : claimKey(host, key, ownerOf(asOutput(target) as Output), remedy),
  );

export abstract class BaseExpr<A = any, Req = any> implements Output<A, Req> {
  declare readonly kind: any;
  declare readonly A: A;
  declare readonly src: ResourceLike;
  declare readonly req: Req;
  // we use a kind tag instead of instanceof to protect ourselves from duplicate alchemy module imports
  constructor() {}
  as<T>(): Output<T, Req> {
    return this as any;
  }

  [Symbol.iterator](): Iterator<Effect.Effect<void, never, Req>, Accessor<A>, void> {
    // @ts-expect-error - TODO(sam): fix this (works at runtime, but maybe indicates a bad assumption)
    return new SingleShotGen(this.asEffect());
  }

  asEffect(): any {
    return this.bind(this.toString());
  }

  public bind(id: string): any {
    // `set`/`get` store keys verbatim, so canonicalize here (the caller's job).
    const key = sanitizeKey(id);
    return RuntimeContext.pipe(
      Effect.tap((ctx) =>
        // Only the id its caller chose tells an anonymous Output from others.
        claimKey(ctx, key, isAnonymous(this) ? `${id}: ${ownerOf(this)}` : ownerOf(this)),
      ),
      Effect.flatMap((ctx) => Effect.map(ctx.set(key, this), (k) => ctx.get<A>(k))),
    );
  }

  public pipe(...fns: any[]): any {
    // @ts-expect-error
    return pipe(this, ...fns);
  }
  public abstract [inspect](): string;
  public toString(): string {
    return this[inspect]();
  }
}
export type ObjectExpr<A, Req = any> = Output<A, Req> & {
  [Prop in keyof Exclude<A, undefined>]-?: ToOutput<
    Exclude<A, undefined>[Prop] | Extract<A, undefined>,
    Req
  >;
};

export type ArrayExpr<A extends any[], Req = any> = Output<A, Req> & {
  [i in Extract<keyof A, number>]: ToOutput<A[i], Req>;
};

export const isResourceExpr = <Value = any, Req = any>(
  node: any,
): node is ResourceExpr<Value, Req> => exprKind(node) === "ResourceExpr";

export class ResourceExpr<Value, Req = never> extends BaseExpr<Value, Req> {
  readonly kind = "ResourceExpr";
  readonly src: ResourceLike;
  readonly stables?: Record<string, any>;
  constructor(src: ResourceLike, stables?: Record<string, any>) {
    super();
    this.src = src;
    this.stables = stables;
    return proxy(this);
  }
  [inspect](): string {
    return this.src.LogicalId;
  }
}

export const isPropExpr = <A = any, Prop extends keyof A = keyof A, Req = any>(
  node: any,
): node is PropExpr<A, Prop, Req> => exprKind(node) === "PropExpr";

export class PropExpr<A = any, Id extends keyof A = keyof A, Req = any> extends BaseExpr<
  A[Id],
  Req
> {
  readonly kind = "PropExpr";
  readonly expr: Expr<A, Req>;
  readonly identifier: Id;
  constructor(expr: Expr<A, Req>, identifier: Id) {
    super();
    this.expr = expr;
    this.identifier = identifier;
    return proxy(this);
  }
  [inspect](): string {
    return `${this.expr[inspect]()}.${this.identifier.toString()}`;
  }
}

export const literal = <A>(value: A) => new LiteralExpr(value);

export const isLiteralExpr = <A = any>(node: any): node is LiteralExpr<A> =>
  exprKind(node) === "LiteralExpr";

export class LiteralExpr<A> extends BaseExpr<A, never> {
  readonly kind = "LiteralExpr";
  readonly value: A;
  constructor(value: A) {
    super();
    this.value = value;
    return proxy(this);
  }
  [inspect](): string {
    try {
      return String(this.value);
    } catch {
      // Data can have no text: `Object.create(null)`, or `{ toString: "a field" }`.
      return Object.prototype.toString.call(this.value);
    }
  }
}

export const VoidExpr = new LiteralExpr(void 0);

export const map: {
  <A, B>(fn: (value: A) => B): <Req>(output: Output<A, Req>) => ToOutput<B, Req>;
  <A, B, Req>(output: Output<A, Req>, fn: (value: A) => B): ToOutput<B, Req>;
} = (<A, B, Req>(...args: [fn: (value: A) => B] | [output: Output<A, Req>, fn: (value: A) => B]) =>
  args.length === 1
    ? <Req>(output: Output<A, Req>): ToOutput<B, Req> =>
        new ApplyExpr(output as Expr<A, Req>, args[0]) as any
    : new ApplyExpr(args[0] as any, args[1])) as any;

//Output.ApplyExpr<any, any, ResourceLike, any>
export const isApplyExpr = <In = any, Out = any, Req = any>(
  node: Output<Out, Req>,
): node is ApplyExpr<In, Out, Req> => exprKind(node) === "ApplyExpr";

export class ApplyExpr<A, B, Req = never> extends BaseExpr<B, Req> {
  readonly kind = "ApplyExpr";
  readonly expr: Expr<A, Req>;
  readonly f: (value: A) => B;
  constructor(expr: Expr<A, Req>, f: (value: A) => B) {
    super();
    this.expr = expr;
    this.f = f;
    return proxy(this);
  }

  [inspect](): string {
    return `${this.expr[inspect]()}.map(${this.f.toString()})`;
  }

  // Bind the upstream and apply `f` where it is read. A binding keyed by this
  // expression would embed `f.toString()`, which differs between the deploy
  // and a minified runtime bundle, so the runtime would find nothing.
  override asEffect(): any {
    return Effect.map(this.expr.asEffect() as Effect.Effect<Accessor<A>>, (accessor) =>
      Effect.map(accessor, this.f),
    );
  }
}

export const mapEffect =
  <A, B, Req2>(fn: (value: A) => Effect.Effect<B, never, Req2>) =>
  <Req>(output: Output<A, Req>): ToOutput<B, Req | Req2> =>
    new EffectExpr(output as Expr<A, Req>, fn) as any;

export const flatMap: {
  <A, B, Req2>(
    fn: (value: A) => Output<B, Req2>,
  ): <Req>(output: Output<A, Req>) => ToOutput<B, Req | Req2>;
  <A, B, Req, Req2>(
    output: Output<A, Req>,
    fn: (value: A) => Output<B, Req2>,
  ): ToOutput<B, Req | Req2>;
} = (<A, B, Req, Req2>(
  ...args:
    | [fn: (value: A) => Output<B, Req2>]
    | [output: Output<A, Req>, fn: (value: A) => Output<B, Req2>]
) =>
  args.length === 1
    ? <Req>(output: Output<A, Req>): ToOutput<B, Req | Req2> =>
        new FlatMapExpr(output as Expr<A, Req>, args[0]) as any
    : new FlatMapExpr(args[0] as any, args[1])) as any;

export const isFlatMapExpr = <In = any, Out = any, Req = any, Req2 = any>(
  node: any,
): node is FlatMapExpr<In, Out, Req, Req2> => exprKind(node) === "FlatMapExpr";

export class FlatMapExpr<A, B, Req = never, Req2 = never> extends BaseExpr<B, Req | Req2> {
  readonly kind = "FlatMapExpr";
  readonly expr: Expr<A, Req>;
  readonly f: (value: A) => Output<B, Req2>;
  constructor(expr: Expr<A, Req>, f: (value: A) => Output<B, Req2>) {
    super();
    this.expr = expr;
    this.f = f;
    return proxy(this);
  }
  [inspect](): string {
    return `${this.expr[inspect]()}.flatMap(${this.f.toString()})`;
  }
}

export const isEffectExpr = <In = any, Out = any, Req = any, Req2 = any>(
  node: any,
): node is EffectExpr<In, Out, Req, Req2> => exprKind(node) === "EffectExpr";

export class EffectExpr<A, B, Req = never, Req2 = never> extends BaseExpr<B, Req> {
  readonly kind = "EffectExpr";
  readonly expr: Expr<A, Req>;
  readonly f: (value: A) => Effect.Effect<B, never, Req2>;
  constructor(expr: Expr<A, Req>, f: (value: A) => Effect.Effect<B, never, Req2>) {
    super();
    this.expr = expr;
    this.f = f;
    return proxy(this);
  }
  [inspect](): string {
    return `${this.expr[inspect]()}.mapEffect(${this.f.toString()})`;
  }
}

/**
 * The runs of each `mapEffect` in one deploy, by the store the deploy owns:
 * a later deploy has a store of its own, so it runs every effect again.
 */
const effectRuns = new WeakMap<
  object,
  WeakMap<object, { input: unknown; result: Effect.Effect<any> }[]>
>();

/**
 * Run a `mapEffect`'s effect on `input`, once per deploy for each input.
 * Every Output derived from it (two props of one resource, or two
 * resources) resolves it on its own, in the plan and again in apply, and
 * the plan resolves props at the same time: they all share one run. A
 * changed input (an upstream updated by apply) runs it again. A failed run
 * is not kept, so a later read retries it.
 */
export const runEffectExpr = <A, B, Req, Req2>(
  expr: EffectExpr<A, B, Req, Req2>,
  input: A,
): Effect.Effect<B, never, Req2> =>
  Effect.serviceOption(ArtifactStore).pipe(
    Effect.flatMap((store) => {
      if (Option.isNone(store)) return expr.f(input);
      let byExpr = effectRuns.get(store.value);
      if (byExpr === undefined) effectRuns.set(store.value, (byExpr = new WeakMap()));
      let runs = byExpr.get(expr);
      if (runs === undefined) byExpr.set(expr, (runs = []));
      const known = runs.find((run) => Equal.equals(run.input, input));
      if (known !== undefined) return known.result as Effect.Effect<B>;
      const deferred = Deferred.makeUnsafe<B>();
      const run = { input, result: Deferred.await(deferred) };
      runs.push(run);
      return expr.f(input).pipe(
        Effect.onExit((exit) =>
          Effect.suspend(() => {
            if (Exit.isSuccess(exit)) run.result = Effect.succeed(exit.value);
            else runs.splice(runs.indexOf(run), 1);
            return Deferred.done(deferred, exit);
          }),
        ),
      );
    }),
  );

export const isLookupExpr = <A = any>(node: any): node is LookupExpr<A> =>
  exprKind(node) === "EffectExpr" && (node?.[ExprSymbol] ?? node)?.lookupType !== undefined;

/**
 * The expression behind `Resource.lookup(props)`: an {@link EffectExpr} (so
 * every resolver runs it like any plan-time effect) that also serves the
 * target's `Type` and `LogicalId` as literals, like {@link RefExpr}, so
 * duck-typing classifiers (Worker env bindings) treat it as the resource.
 *
 * Its upstream is the props themselves, so Outputs among them resolve first
 * and become dependencies of whatever binds the lookup.
 */
export class LookupExpr<A> extends BaseExpr<A, never> {
  readonly kind = "EffectExpr";
  readonly expr: any;
  readonly f: (props: any) => Effect.Effect<A>;
  readonly lookupType: string;
  readonly stables: { Type: string; LogicalId: string };
  constructor(
    type: string,
    props: unknown,
    logicalId: string,
    lookup: (props: any) => Effect.Effect<A>,
  ) {
    super();
    this.lookupType = type;
    this.expr = props;
    this.stables = { Type: type, LogicalId: logicalId };
    // Every attribute read evaluates this expression; call the provider once.
    let resolved: { value: A } | undefined;
    this.f = (props) =>
      resolved
        ? Effect.succeed(resolved.value)
        : Effect.tap(lookup(props), (value) =>
            Effect.sync(() => {
              resolved = { value };
            }),
          );
    return proxy(this);
  }
  [inspect](): string {
    return `${this.lookupType}.lookup(${this.stables.LogicalId})`;
  }
}

export const isNamedExpr = <A = any, Req = any>(node: any): node is NamedExpr<A, Req> =>
  exprKind(node) === "NamedExpr";

/**
 * Wraps another `Expr` and overrides its `toString()` / inspect output.
 *
 * `BaseExpr` derives the binding id from `this.toString()`, so
 * wrapping an expression in `NamedExpr` makes that derived id stable and
 * caller-controlled (e.g. an env var name like `"API_KEY"`).
 */
export class NamedExpr<A, Req = never> extends BaseExpr<A, Req> {
  readonly kind = "NamedExpr";
  readonly expr: Expr<A, Req>;
  readonly bindingName: string;
  /**
   * Set when {@link interpolate} made the name from the text of what it names:
   * tells it from another with that text, see `identityOf`.
   */
  readonly derived: unknown;
  constructor(expr: Expr<A, Req>, bindingName: string, derived?: unknown) {
    super();
    this.expr = expr;
    this.bindingName = bindingName;
    this.derived = derived;
    return proxy(this);
  }
  [inspect](): string {
    return this.bindingName;
  }
}

export const named = <A, Req>(expr: Output<A, Req>, name: string): Output<A, Req> =>
  new NamedExpr(expr as Expr<A, Req>, name) as any;

/**
 * Whether an Output's text can't tell it from others. The text of a mapped
 * Output has its function's source but not what the function captured, that of a
 * {@link fromEffect} is the same for every effect, a `Redacted` or an object
 * hides its value, and an array's text can be another's. A looked-up resource is
 * told by what it is looked up with. A binding that names
 * itself after such an Output would overwrite another's grant, so it asks for a
 * {@link named} one instead.
 */
export const isAnonymous = (output: unknown): boolean =>
  isExpr(output) &&
  (/\.(?:map|mapEffect|flatMap)\(|<redacted|\[object /.test(output[inspect]()) ||
    ofComposite(output));

/**
 * Whether an Output's text has a literal's that isn't a primitive, such as
 * `["a,b"]`, or it reads a resource that is looked up with an anonymous value.
 */
const ofComposite = (output: unknown): boolean => {
  const expr = isExpr(output) ? ((output as any)[ExprSymbol] ?? output) : undefined;
  if (isLiteralExpr(expr)) return !isPrimitive(expr.value);
  if (isPropExpr(expr) || isApplyExpr(expr)) return ofComposite(expr.expr);
  if (isNamedExpr(expr)) return expr.derived !== undefined && ofComposite(expr.expr);
  if (isAllExpr(expr)) return expr.outs.some(ofComposite);
  if (isLookupExpr(expr)) return anonymousInput((expr as LookupExpr<unknown>).expr);
  return false;
};

/** Like {@link evaluate}, this reads an object inside itself as `undefined`. */
const anonymousInput = (value: unknown, ancestors: ReadonlySet<object> = new Set()): boolean => {
  if (isExpr(value)) return isAnonymous(value);
  if (isPlainData(value)) {
    if (ancestors.has(value)) return false;
    const nested = new Set(ancestors).add(value);
    return Object.values(value).some((child) => anonymousInput(child, nested));
  }
  return !isPrimitive(value);
};

/**
 * What tells an Output that isn't {@link isAnonymous} from another with the
 * same text. A literal can have the text of another Output: `true` that of
 * "true", and "Db.url" that of a resource's output. Resources in two namespaces
 * can have one logical ID. An environment variable is claimed for it, and a
 * binding that names itself after an Output uses it.
 */
export const ownerOf = (output: Output | Expr): string => JSON.stringify(identityOf(output));

const identityOf = (output: Output | Expr): unknown => {
  const expr = (output as any)[ExprSymbol] ?? output;
  const text: string = expr[inspect]();
  if (isLiteralExpr(expr)) return { [typeof expr.value]: text };
  if (isResourceExpr(expr)) return { resource: expr.src.FQN };
  // The FQN of a resource. Without a stack and a stage, it is one of this stack.
  if (isRefExpr(expr)) return { resource: expr.resourceId, stack: expr.stack, stage: expr.stage };
  if (isStackRefExpr(expr)) return { stackRef: expr.stack, stage: expr.stage };
  if (isNamedExpr(expr)) return expr.derived ?? text;
  if (isAllExpr(expr)) return expr.outs.map(identityOf);
  if (isPropExpr(expr)) return { of: identityOf(expr.expr), attr: expr.identifier };
  if (isApplyExpr(expr)) return { of: identityOf(expr.expr), text };
  if (isLookupExpr(expr)) {
    const { lookupType, expr: props } = expr as LookupExpr<unknown>;
    return { lookup: lookupType, props: identityOfInput(props) };
  }
  return text;
};

/** Like {@link evaluate}, this reads an object inside itself as `undefined`. */
const identityOfInput = (value: unknown, ancestors: ReadonlySet<object> = new Set()): unknown => {
  if (isExpr(value)) return identityOf(value);
  if (isPlainData(value)) {
    if (ancestors.has(value)) return identityOfInput(undefined);
    const nested = new Set(ancestors).add(value);
    if (Array.isArray(value)) return value.map((child) => identityOfInput(child, nested));
    return {
      fields: Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, child]) => [key, identityOfInput(child, nested)]),
    };
  }
  return { [typeof value]: String(value) };
};

/**
 * Whether two different Outputs like this one could share an environment
 * variable when a host binds them (`yield* output`). Unlike {@link isAnonymous},
 * a {@link map} is fine: the host binds what it maps, and maps it when it is read.
 */
export const isAnonymousBinding = (output: unknown): boolean => {
  const expr = isExpr(output) ? ((output as any)[ExprSymbol] ?? output) : undefined;
  if (isApplyExpr(expr)) return isAnonymousBinding(expr.expr);
  if (isAllExpr(expr)) return expr.outs.some(isAnonymousBinding);
  return isAnonymous(output);
};

export const all = <Outs extends (Output | Expr)[]>(...outs: Outs) =>
  new AllExpr(outs as any) as unknown as All<Outs>;

export type All<Outs extends (Output | Expr)[]> = number extends Outs["length"]
  ? [Outs[number]] extends [Output<infer V, infer Req> | Expr<infer V, infer Req>]
    ? Output<V[], Req>
    : never
  : Tuple<Outs>;

type Tuple<Outs extends (Output | Expr)[], Values extends any[] = [], Req = never> = Outs extends [
  infer H,
  ...infer Tail extends (Output | Expr)[],
]
  ? H extends Output<infer V, infer Req2>
    ? Tuple<Tail, [...Values, V], Req | Req2>
    : never
  : Output<Values, Req>;

export const isAllExpr = <Outs extends Expr[] = Expr[]>(node: any): node is AllExpr<Outs> =>
  exprKind(node) === "AllExpr";

export class AllExpr<Outs extends Expr[]> extends BaseExpr<Outs> {
  readonly kind = "AllExpr";
  readonly outs: Outs;
  constructor(outs: Outs) {
    super();
    this.outs = outs;
    return proxy(this);
  }
  [inspect](): string {
    return `all(${this.outs.map((out) => out[inspect]()).join(", ")})`;
  }

  // Bind each member on its own (see `ApplyExpr.asEffect`).
  override asEffect(): any {
    return Effect.map(
      Effect.all(this.outs.map((out) => out.asEffect() as Effect.Effect<Accessor<unknown>>)),
      (accessors) => Effect.all(accessors),
    );
  }
}

export const isRefExpr = <A = any>(node: any): node is RefExpr<A> => exprKind(node) === "RefExpr";

export class RefExpr<A> extends BaseExpr<A, never> {
  readonly kind = "RefExpr";
  readonly stack: string | undefined;
  readonly stage: string | undefined;
  readonly resourceId: string;
  /**
   * Statically-known properties of the ref's target (currently its
   * resource `Type`), served as literals by the proxy instead of
   * `PropExpr`s — mirrors {@link ResourceExpr}'s `stables`.
   */
  readonly stables?: Record<string, any>;
  constructor(
    stack: string | undefined,
    stage: string | undefined,
    resourceId: string,
    stables?: Record<string, any>,
  ) {
    super();
    this.stack = stack;
    this.stage = stage;
    this.resourceId = resourceId;
    this.stables = stables;
    return proxy(this);
  }
  [inspect](): string {
    return `ref(${this.resourceId}, { stack: ${this.stack}, stage: ${this.stage} })`;
  }
}

/**
 * Refs the plan bound to a resource declared in the same program. A ref names
 * a resource by stack, stage and id; when those are the current stack and
 * stage and the program also declares that resource, the ref is a dependency
 * on it, exactly like a direct reference: {@link upstream} reports the edge
 * (create waits for the target, delete runs the dependent first) and
 * {@link evaluate} reads the target's fresh attributes from the apply-time
 * outputs. Unbound refs (other stacks or stages, or resources only in state)
 * keep reading persisted state and carry no edge.
 */
const boundRefs = new WeakMap<object, ResourceLike>();

// Keyed by the raw expression, so a ref reached through its proxy or
// unwrapped through `ExprSymbol` finds the same binding.
const rawExpr = (ref: object): object => (ref as any)[ExprSymbol] ?? ref;

/** Bind `ref` to the declared resource it names (see {@link boundRefs}). */
export const bindRef = (ref: RefExpr<any>, target: ResourceLike): void => {
  boundRefs.set(rawExpr(ref), target);
};

/** The declared resource a ref was bound to, if any. */
export const refTarget = (ref: RefExpr<any>): ResourceLike | undefined =>
  boundRefs.get(rawExpr(ref));

/**
 * The Output a plan got by running a `flatMap`'s function on its resolved
 * source. Until the source resolves, nothing can say what the `flatMap`
 * reads; once the plan has run it, {@link upstream} and {@link references}
 * look through the `flatMap` to what its function returned.
 */
const flatMapExpansions = new WeakMap<object, unknown>();

/** Record what `expr`'s function returned for its resolved source. */
export const expandFlatMap = (expr: FlatMapExpr<any, any, any, any>, output: unknown): void => {
  flatMapExpansions.set(rawExpr(expr), output);
};

/** What `expr`'s function returned, once a plan has run it. */
export const flatMapExpansion = (expr: FlatMapExpr<any, any, any, any>): unknown =>
  flatMapExpansions.get(rawExpr(expr));

/** Every `flatMap` in `value`, through the expressions and plain data {@link upstream} walks. */
export const flatMapsIn = (
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
): FlatMapExpr<any, any, any, any>[] =>
  isExpr(value)
    ? [
        ...(isFlatMapExpr(value) ? [value] : []),
        ...inputsOf(value).flatMap((input) => flatMapsIn(input, seen)),
      ]
    : isPlainData(value) && !alreadySeen(value, seen)
      ? Object.values(value).flatMap((child) => flatMapsIn(child, seen))
      : [];

/**
 * Every {@link RefExpr} reachable from `value` through the same expression and
 * plain-data structure {@link upstream} walks. Refs a `flatMap` produces at
 * evaluation time are not reachable, as for any upstream.
 */
export const collectRefs = (value: any, seen: WeakSet<object> = new WeakSet()): RefExpr<any>[] => {
  if (isPrimitive(value) || isResource(value)) {
    return [];
  } else if (isExpr(value)) {
    if (isRefExpr(value)) return [value];
    if (isPropExpr(value)) return collectRefs(value.expr, seen);
    if (isAllExpr(value)) return value.outs.flatMap((out: any) => collectRefs(out, seen));
    if (isEffectExpr(value) || isApplyExpr(value) || isFlatMapExpr(value) || isNamedExpr(value)) {
      return collectRefs(value.expr, seen);
    }
    return [];
  } else if (isPlainData(value)) {
    if (alreadySeen(value, seen)) return [];
    return Object.values(value).flatMap((child) => collectRefs(child, seen));
  }
  return [];
};

export const isStackRefExpr = <A = any>(node: any): node is StackRefExpr<A> =>
  exprKind(node) === "StackRefExpr";

/**
 * A reference to the persisted output of a Stack at `(stack, stage)`.
 *
 * Resolved at evaluation time by reading `state.getOutput({ stack,
 * stage })`. Distinct from {@link RefExpr}, which references a
 * single resource's attributes within a stack/stage. `stage` may be
 * `undefined`, in which case it falls back to the current stage.
 */
export class StackRefExpr<A> extends BaseExpr<A, never> {
  readonly kind = "StackRefExpr";
  readonly stack: string;
  readonly stage: string | undefined;
  constructor(stack: string, stage: string | undefined) {
    super();
    this.stack = stack;
    this.stage = stage;
    return proxy(this);
  }
  [inspect](): string {
    return `stackRef(${this.stack}${this.stage ? `, { stage: ${this.stage} }` : ""})`;
  }
}

/**
 * Build an `Output<A>` referencing the persisted output of another
 * Stack. The returned Effect resolves to a lazy `Output<A>` whose
 * value is read from the state store at plan/apply time.
 *
 * Returns `Effect<Output<A>>` (not `Output<A>` directly) so that
 * `yield* Output.stackRef(...)` reads ergonomically inside an Effect
 * generator and lines up with `Resource.ref` and `Stack.stage.<name>`.
 */
export const stackRef = <A>(
  stack: string,
  options: { stage?: string } = {},
): Effect.Effect<Output<A, never>> =>
  Effect.succeed(new StackRefExpr<A>(stack, options.stage) as any);

export const filter = <Outs extends any[]>(...outs: Outs) =>
  outs.filter(isOutput) as unknown as Filter<Outs>;

export type Filter<Outs extends any[]> = number extends Outs["length"]
  ? Output<Extract<Outs[number], Output>["value"], Extract<Outs[number], Output>["req"]>
  : FilterTuple<Outs>;

export type FilterTuple<Outs extends (Output | Expr)[], Values extends any[] = []> = Outs extends [
  infer H,
  ...infer Tail extends (Output | Expr)[],
]
  ? H extends Output<infer V>
    ? FilterTuple<Tail, [...Values, V]>
    : FilterTuple<Tail, Values>
  : Output<Values>;

export const interpolate = <Args extends any[]>(
  template: TemplateStringsArray,
  ...args: Args
): All<Args> extends Output<any, infer Req> ? Output<string, Req> : never => {
  const outs = args.map((arg) => (isOutput(arg) ? arg : literal(arg)));
  const expr = all(...outs).pipe(
    map((args) =>
      template.map((str, i) => str + (args[i] == null ? "" : String(args[i]))).join(""),
    ),
  );
  // The binding id of a mapped Output embeds the mapper's source, which the
  // runtime bundler reprints differently from the deploying process, so the
  // two sides would derive different keys. Name it from the template and its
  // arguments instead, which are identical on both sides.
  const textOf = (out: any): string => {
    const literal = out[ExprSymbol] ?? out;
    // Reads as "", unlike the text "undefined".
    return isLiteralExpr(literal) && literal.value == null ? "" : out[inspect]();
  };
  const name = template
    .map((str, i) => (i < outs.length ? `${str}\${${textOf(outs[i])}}` : str))
    .join("");
  // Here `1` and "1" are the same: both are read as text.
  const values = outs.map((out) =>
    isLiteralExpr(out) ? { text: textOf(out) } : identityOf(out as unknown as Expr),
  );
  return new NamedExpr(expr as Expr<string>, `interpolate(${name})`, { template, values }) as any;
};

function proxy(self: any): any {
  const target = Object.assign(() => {}, self);
  if (inspect in self) {
    Object.defineProperty(target, inspect, {
      value: self[inspect].bind(self),
      configurable: true,
    });
  }
  const proxy = new Proxy(target, {
    has: (_, prop) =>
      prop === ExprSymbol || prop === inspect
        ? true
        : // Statically-known literal props (`Type`, `LogicalId` on
          // resource/ref exprs) are visible to `in` checks so duck-typing
          // code paths (e.g. `"LogicalId" in arg`) treat them like real
          // properties, matching what `get` serves.
          ((isResourceExpr(self) || isRefExpr(self) || isLookupExpr(self)) &&
            self.stables !== undefined &&
            prop in self.stables) ||
          prop in self,
    get: (target, prop) =>
      prop === Symbol.toPrimitive
        ? (hint: string) => {
            // Any JS-level coercion of an unresolved Output produces a
            // placeholder that *looks* like a real value but isn't:
            //
            //   - `string` / `default` hints (`${output}`, `output + ""`,
            //     `==` against a primitive) previously fell through to
            //     `self.toString()` and returned the inspect form
            //     (e.g. "tunnel.tunnelId"). The bogus string flowed
            //     into resource props and into the cloud — only
            //     surfacing as an opaque downstream error (see PR
            //     description for a real Cloudflare DNS landing).
            //
            //   - `number` hint (`+output`, `output * 2`,
            //     `Math.max(0, output)`) previously returned NaN, which
            //     propagates silently through arithmetic and lands as
            //     "the API rejected a NaN field" much later.
            //
            // All three hints fail loud at the coercion site with a
            // pointer to the right composition API.
            throw new Error(
              `Cannot coerce Output<${self[inspect]()}> to a ` +
                `${hint === "number" ? "number" : "string"} via JS coercion. ` +
                `Use Output.interpolate\`...\` or Output.map(output, fn) ` +
                `to compose Outputs — the value isn't known until deploy time.`,
            );
          }
        : prop === ExprSymbol
          ? self
          : prop === inspect
            ? target[inspect]
            : (isResourceExpr(self) || isRefExpr(self) || isLookupExpr(self)) &&
                self.stables &&
                prop in self.stables
              ? self.stables[prop as keyof typeof self.stables]
              : // A lookup stands in for the resource it found, so an
                // attribute named `kind` (e.g. a Rules list's) must not
                // resolve to the expression's own tag. The engine reads that
                // tag through `ExprSymbol` (`exprKind`).
                prop === "kind" && isLookupExpr(self)
                ? new PropExpr(proxy, prop as never)
                : prop in self
                  ? typeof self[prop as keyof typeof self] === "function" && !("kind" in self)
                    ? new PropExpr(proxy, prop as never)
                    : self[prop as keyof typeof self]
                  : new PropExpr(proxy, prop as never),
    apply: (_, thisArg, args) => {
      if (isPropExpr(self)) {
        // Method-style combinators on an Output proxy. `map`/`apply` and
        // `mapEffect`/`effect` are aliases that mirror the standalone
        // `Output.map` / `Output.mapEffect` / `Output.flatMap` functions.
        if (self.identifier === "map" || self.identifier === "apply") {
          return new ApplyExpr(self.expr, args[0]);
        } else if (self.identifier === "mapEffect" || self.identifier === "effect") {
          return new EffectExpr(self.expr, args[0]);
        } else if (self.identifier === "flatMap") {
          return new FlatMapExpr(self.expr, args[0]);
        }
      }
      return undefined;
    },
  });
  return proxy;
}

/// Evaluation

export class MissingSourceError extends Data.TaggedError("MissingSourceError")<{
  message: string;
  srcId: string;
}> {}

export class InvalidReferenceError extends Data.TaggedError("InvalidReferenceError")<{
  message: string;
  stack: string;
  stage: string;
  resourceId: string;
}> {}

export const evaluate: <A, Req = never>(
  expr: Output<A, Req> | A,
  upstream: {
    [Id in string]: any;
  },
  // Ancestor-path cycle guard — a plain-data value that appears on its own
  // ancestor chain is cut to `undefined` (it could never serialize anyway).
  // Immutable per-level so legitimately-shared diamond references survive
  // (#1082).
  ancestors?: ReadonlySet<object>,
) => Effect.Effect<
  A,
  InvalidReferenceError | MissingSourceError | Config.ConfigError,
  State.State | Req
> = (expr, upstream, ancestors = new Set()) =>
  // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- the declared signature above carries the real error/requirement types
  Effect.gen(function* () {
    if (isResource(expr)) {
      const srcId = expr.FQN;
      const src = upstream[srcId as keyof typeof upstream];
      if (!Object.hasOwn(upstream, srcId)) {
        // type-safety should prevent this but let the caller decide how to handle it
        return yield* new MissingSourceError({
          message: `Source ${srcId} not found`,
          srcId,
        });
      }
      return src;
    } else if (isOutput(expr)) {
      if (isResourceExpr(expr)) {
        const srcId = expr.src.FQN;
        const src = upstream[srcId as keyof typeof upstream];
        if (!Object.hasOwn(upstream, srcId)) {
          // type-safety should prevent this but let the caller decide how to handle it
          return yield* new MissingSourceError({
            message: `Source ${srcId} not found`,
            srcId,
          });
        }
        return src;
      } else if (isLiteralExpr(expr)) {
        return expr.value;
      } else if (isApplyExpr(expr)) {
        return expr.f(yield* evaluate(expr.expr, upstream));
      } else if (isEffectExpr(expr)) {
        return yield* runEffectExpr(expr, yield* evaluate(expr.expr, upstream));
      } else if (isFlatMapExpr(expr)) {
        // Resolve the source, hand it to `f` to produce a new Output, then
        // recursively evaluate that Output (flattening one level).
        const value = yield* evaluate(expr.expr, upstream);
        return yield* evaluate(expr.f(value), upstream);
      } else if (isAllExpr(expr)) {
        return yield* Effect.forEach(expr.outs, (out) => evaluate(out, upstream));
      } else if (isPropExpr(expr)) {
        return (yield* evaluate(expr.expr, upstream))?.[expr.identifier];
      } else if (isNamedExpr(expr)) {
        return yield* evaluate(expr.expr, upstream);
      } else if (isRefExpr(expr)) {
        const target = refTarget(expr);
        if (target !== undefined && Object.hasOwn(upstream, target.FQN)) {
          return upstream[target.FQN as keyof typeof upstream];
        }
        const state = yield* yield* State.State;
        const stack = expr.stack ?? (yield* StackContext).name;
        const stage = expr.stage ?? (yield* Stage);
        const resource = yield* state.get({
          stack,
          stage,
          fqn: expr.resourceId,
        });
        if (!resource) {
          return yield* new InvalidReferenceError({
            message: `Reference to '${expr.resourceId}' in stack '${stack}' and stage '${stage}' not found. Have you deployed '${stage}' or '${stack}'?`,
            stack,
            stage,
            resourceId: expr.resourceId,
          });
        }
        // RefExpr targets persisted resources; tasks aren't cross-stack
        // referenceable. Return the resource's output attrs, otherwise the
        // task's output value, otherwise undefined.
        return (resource as any).attr ?? (resource as any).output;
      } else if (isStackRefExpr(expr)) {
        const state = yield* yield* State.State;
        const stack = expr.stack;
        const stage = expr.stage ?? (yield* Stage);
        const output = yield* state.getOutput({ stack, stage });
        if (output == null) {
          return yield* new InvalidReferenceError({
            message: `Reference to stack '${stack}' at stage '${stage}' not found. Have you deployed stage '${stage}' of '${stack}'?`,
            stack,
            stage,
            resourceId: stack,
          });
        }
        return output;
      }
    }
    if (Config.isConfig(expr)) {
      // Resolve Config against the deploy environment — see resolveInput in
      // Plan.ts for rationale. `Config.Redacted` resolves to a `Redacted`,
      // which stays opaque via the leaf fallthrough below.
      return yield* evaluate(yield* expr, upstream, ancestors);
    } else if (isPlainData(expr)) {
      if (ancestors.has(expr)) {
        return undefined;
      }
      const nested = new Set(ancestors).add(expr);
      if (Array.isArray(expr)) {
        return yield* Effect.forEach(expr, (item) => evaluate(item, upstream, nested));
      }
      return Object.fromEntries(
        yield* Effect.forEach(Object.entries(expr), ([key, value]) =>
          evaluate(value, upstream, nested).pipe(Effect.map((value) => [key, value])),
        ),
      );
    }
    // Everything else is a leaf returned by identity: Duration, Redacted,
    // Date, and effect runtime values (a Worker's `exports` carries each
    // DO's `constructor` Effect and captured `services` Context). Rebuilding
    // a class instance entry-by-entry strips its prototype, and effect
    // ≥4.0.0-beta.103's Context is cyclic (#1082). This sits after
    // `Config.isConfig` on purpose — Configs are Effects but must resolve.
    return expr;
  }) as Effect.Effect<any>;

/**
 * Evaluate the parts of `expr` that `upstream` can resolve. An Output whose
 * sources are all in `upstream` is evaluated, plain data is walked, and an
 * Output with any other source is returned unevaluated.
 */
export const evaluateAvailable = (
  expr: any,
  upstream: {
    [Id in string]: any;
  },
  ancestors: ReadonlySet<object> = new Set(),
): Effect.Effect<
  any,
  InvalidReferenceError | MissingSourceError | Config.ConfigError,
  State.State
> =>
  Effect.gen(function* () {
    if (isResource(expr) || isOutput(expr)) {
      const sources = Object.keys(upstreamAny(expr));
      return sources.every((fqn) => Object.hasOwn(upstream, fqn))
        ? yield* evaluate(expr, upstream)
        : expr;
    }
    if (Config.isConfig(expr)) {
      return yield* evaluate(expr, upstream);
    }
    if (isPlainData(expr)) {
      if (ancestors.has(expr)) {
        return undefined;
      }
      const nested = new Set(ancestors).add(expr);
      if (Array.isArray(expr)) {
        return yield* Effect.forEach(expr, (item) => evaluateAvailable(item, upstream, nested));
      }
      return Object.fromEntries(
        yield* Effect.forEach(Object.entries(expr), ([key, value]) =>
          evaluateAvailable(value, upstream, nested).pipe(Effect.map((value) => [key, value])),
        ),
      );
    }
    return expr;
  });

/**
 * Where a value in a resource's props or binding data came from another
 * resource. State records these beside the resolved value, so `drift` can
 * resolve it again after that resource is recreated.
 */
export interface Reference {
  /** Where the value sits in the props or binding data. */
  readonly path: ReadonlyArray<string | number>;
  /** The resource it came from. */
  readonly fqn: string;
  /** The attribute it reads, as a path into that resource's attributes (`[]` is all of them). */
  readonly attr: ReadonlyArray<string | number>;
  /**
   * Set when the value is computed from the attribute (`Output.map`,
   * `interpolate`) instead of being it. Only the program can compute it again.
   */
  readonly computed?: true;
}

type Attribute = Pick<Reference, "fqn" | "attr">;

/** The attribute `value` is, when all it does is read one from a resource. */
const attributeOf = (value: unknown): Attribute | undefined => {
  if (isResource(value)) return { fqn: value.FQN, attr: [] };
  if (isResourceExpr(value)) return { fqn: value.src.FQN, attr: [] };
  if (isNamedExpr(value)) return attributeOf(value.expr);
  if (isRefExpr(value)) {
    // A ref to a resource of another stack or stage is not this stack's to repair.
    const target = refTarget(value);
    return target && { fqn: target.FQN, attr: [] };
  }
  if (isPropExpr(value)) {
    const source = attributeOf(value.expr);
    const key: unknown = value.identifier;
    return source && (typeof key === "string" || typeof key === "number")
      ? { fqn: source.fqn, attr: [...source.attr, key] }
      : undefined;
  }
  return undefined;
};

/** What a computed `expr` is computed from: an `all`'s members, or the one value it wraps. */
const inputsOf = (expr: any): ReadonlyArray<unknown> =>
  isAllExpr(expr)
    ? expr.outs
    : isPropExpr(expr) ||
        isApplyExpr(expr) ||
        isEffectExpr(expr) ||
        isFlatMapExpr(expr) ||
        isNamedExpr(expr)
      ? [expr.expr]
      : [];

/**
 * Every {@link Reference} in `value`: a resource's unresolved props or binding
 * data. A value that is an attribute gives one reference; a computed value
 * gives one for each attribute it reads, marked `computed`.
 */
export const references = (
  value: unknown,
  path: ReadonlyArray<string | number> = [],
  ancestors: ReadonlySet<object> = new Set(),
): Reference[] => {
  if (isResource(value) || isExpr(value)) {
    const attribute = attributeOf(value);
    if (attribute) return [{ path, ...attribute }];
    const read = inputsOf(value)
      .flatMap((input) => references(input))
      .map(({ fqn, attr }): Reference => ({ path, fqn, attr, computed: true }));
    // A `flatMap`'s value is what its function returned for its source.
    const expansion = isFlatMapExpr(value) ? flatMapExpansion(value) : undefined;
    const refs =
      expansion === undefined ? read : [...read, ...references(expansion, path, ancestors)];
    // An attribute read twice is one reference.
    return [
      ...new Map(
        refs.map((ref) => [JSON.stringify([ref.fqn, ref.attr, ref.computed === true]), ref]),
      ).values(),
    ];
  }
  if (!isPlainData(value) || ancestors.has(value)) return [];
  const nested = new Set(ancestors).add(value);
  return Array.isArray(value)
    ? value.flatMap((item, index) => references(item, [...path, index], nested))
    : Object.entries(value).flatMap(([key, item]) => references(item, [...path, key], nested));
};

/**
 * Rewrite every `Redacted` that wraps an Output into an Output of the
 * redacted value: `Redacted.make(key.keyArn)` becomes
 * `key.keyArn.pipe(Output.map(Redacted.make))`.
 *
 * A `Redacted` is a leaf to every walker in the engine (see `isPlainData`),
 * so an Output inside one was never resolved and added no dependency: the
 * provider received the Output itself, and a bucket could be created before
 * the KMS key it names. Applied where props, lookup props and binding data
 * enter the engine, so the walkers only ever see an ordinary Output. Values
 * with nothing to lift are returned as they are, not copied.
 */
export const liftRedacted = <A>(value: A, ancestors: WeakSet<object> = new WeakSet()): A => {
  if (Redacted.isRedacted(value)) {
    const inner: unknown = Redacted.value(value);
    return isExpr(inner) || isResource(inner)
      ? (map(
          isResource(inner) ? (of(inner) as Output<unknown>) : (inner as Output<unknown>),
          (resolved) => Redacted.make(resolved, { label: value.label }),
        ) as unknown as A)
      : value;
  }
  if (isExpr(value) || isResource(value) || !isPlainData(value) || ancestors.has(value)) {
    return value;
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const lifted = value.map((item) => liftRedacted(item, ancestors));
      return lifted.some((item, index) => item !== value[index]) ? (lifted as A) : value;
    }
    const entries = Object.entries(value).map(
      ([key, child]) => [key, liftRedacted(child, ancestors)] as const,
    );
    return entries.some(([key, child]) => child !== (value as Record<string, unknown>)[key])
      ? (Object.fromEntries(entries) as A)
      : value;
  } finally {
    ancestors.delete(value);
  }
};

export const hasOutputs = (value: any): value is Output<any, any> =>
  Object.keys(upstreamAny(value)).length > 0;

/**
 * Cycle guard shared by the upstream walkers. Marks `value` as visited in
 * `seen`; returns true when it was already visited (the caller returns `{}`
 * — the first visit already contributed the subtree's resources to the
 * FQN-keyed union, so skipping repeats is lossless).
 */
const alreadySeen = (value: object, seen: WeakSet<object>): boolean => {
  if (seen.has(value)) {
    return true;
  }
  seen.add(value);
  return false;
};

// The dependency rule (#1082): a Resource or Output IS a dependency; plain
// data (arrays, plain objects) is traversed to find them; every other value
// — class instances like effect's Effect/Layer/Context, Dates, SDK objects,
// functions — is a leaf. See `isPlainData` in Util/data.ts for why leaves
// must never be walked.

export const upstreamAny = (
  value: any,
  seen: WeakSet<object> = new WeakSet(),
): {
  [ID in string]: Resource;
} => {
  if (isResource(value)) {
    return { [value.FQN]: value as Resource };
  } else if (isExpr(value)) {
    return upstream(value, seen);
  } else if (isPlainData(value)) {
    if (alreadySeen(value, seen)) {
      return {};
    }
    return Object.assign({}, ...Object.values(value).map((value) => resolveUpstream(value, seen)));
  }
  return {};
};

// TODO(sam): add a type
export const upstream = <E extends Output<any, any>>(
  expr: E,
  seen: WeakSet<object> = new WeakSet(),
): any => {
  if (isResource(expr)) {
    return {
      [(expr as unknown as Resource).FQN]: expr,
    };
  } else if (isResourceExpr(expr)) {
    return {
      [expr.src.FQN]: expr.src,
    };
  } else if (isRefExpr(expr)) {
    const target = refTarget(expr);
    return target === undefined ? {} : { [target.FQN]: target };
  } else if (isPropExpr(expr)) {
    return upstream(expr.expr, seen);
  } else if (isAllExpr(expr)) {
    return Object.assign({}, ...expr.outs.map((out) => upstream(out, seen)));
  } else if (isFlatMapExpr(expr)) {
    const expansion = flatMapExpansion(expr);
    return {
      ...upstream(expr.expr, seen),
      ...(expansion === undefined ? {} : resolveUpstream(expansion, seen)),
    };
  } else if (isEffectExpr(expr) || isApplyExpr(expr) || isNamedExpr(expr)) {
    return upstream(expr.expr, seen);
  } else if (isPlainData(expr)) {
    if (alreadySeen(expr, seen)) {
      return {};
    }
    return Object.values(expr)
      .map((v) => upstream(v as any, seen))
      .reduce(toObject, {});
  }
  return {};
};

// TODO(sam): add a type
export const resolveUpstream = <const A>(value: A, seen: WeakSet<object> = new WeakSet()): any => {
  if (isPrimitive(value)) {
    return {} as any;
  } else if (isResource(value)) {
    return { [(value as unknown as Resource).FQN]: value } as any;
  } else if (isOutput(value)) {
    return upstream(value, seen) as any;
  } else if (isPlainData(value)) {
    if (alreadySeen(value, seen)) {
      return {} as any;
    }
    return Object.fromEntries(
      Object.values(value)
        .map((v) => resolveUpstream(v, seen))
        .flatMap(Object.entries),
    ) as any;
  }
  return {} as any;
};

const toObject = <A, B>(acc: B, v: A) => ({
  ...acc,
  ...v,
});

export const log = <A>(_value: A) =>
  Effect.gen(function* () {
    // TODO(sam): implement a log effect
  });

export const toEnvKey = <const ID extends string, const Suffix extends string>(
  id: ID,
  suffix: Suffix,
) => `${replace(toUpper(id))}_${replace(toUpper(suffix))}` as const;

export const toUpper = <const S extends string>(str: S) =>
  str.toUpperCase() as string extends S ? S : Uppercase<S>;

const replace = <const S extends string>(str: S) => str.replace(/-/g, "_") as Replace<S>;

type Replace<S extends string, Accum extends string = ""> = string extends S
  ? S
  : S extends ""
    ? Accum
    : S extends `${infer S}${infer Rest}`
      ? S extends "-"
        ? Replace<Rest, `${Accum}_`>
        : Replace<Rest, `${Accum}${S}`>
      : Accum;
