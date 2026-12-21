/**
 * A case for each row of the engine's support table that is an effect: what a handler
 * yields. Each is an expression that gives an effect, written into a handler of a
 * generated model. The real model is run first, in memory, and what the handler recorded is
 * what the engine has to come to as well.
 */
export interface EffectCase {
  /** The rows it runs through, as `kind:name`. */
  readonly rows: ReadonlyArray<string>;
  /** An effect: what it gives is written into the event the handler records. */
  readonly effect: string;
}

/** What the cases call: written once, at the top of the generated model. */
export const effectHelpers = `
const one = Effect.succeed(1);
const nope = Effect.fail(new Nope({}));
const other = Effect.fail(new Other({}));
const twice = Effect.fn(function* (n: number) { return n * 2; });
const numbers = Stream.make(1, 2, 3, 4);
`;

export const effectCases: ReadonlyArray<EffectCase> = [
  { rows: ["library:Effect.succeed", "syntax:YieldExpression"], effect: 'Effect.succeed("made")' },
  { rows: ["library:Effect.sync"], effect: 'Effect.sync(() => "synced")' },
  { rows: ["library:Effect.void"], effect: "Effect.void" },
  {
    rows: ["library:Effect.gen"],
    effect:
      "Effect.gen(function* () { const a = yield* one; const b = yield* one; return a + b; })",
  },
  { rows: ["library:Effect.fn"], effect: "twice(21)" },
  {
    rows: ["library:Effect.fnUntraced"],
    effect: "Effect.fnUntraced(function* (n: number) { return n + 1; })(1)",
  },
  { rows: ["library:Effect.map"], effect: 'one.pipe(Effect.map((n) => "mapped" + n))' },
  { rows: ["library:Effect.map"], effect: 'Effect.map(one, (n) => "mapped" + n)' },
  {
    rows: ["library:Effect.flatMap"],
    effect: 'one.pipe(Effect.flatMap((n) => Effect.succeed("flat" + n)))',
  },
  {
    rows: ["library:Effect.flatMap"],
    effect: 'Effect.flatMap(one, (n) => Effect.succeed("flat" + n))',
  },
  {
    rows: ["library:Effect.andThen"],
    effect: 'one.pipe(Effect.andThen((n) => Effect.succeed("then" + n)))',
  },
  { rows: ["library:Effect.andThen"], effect: 'one.pipe(Effect.andThen(Effect.succeed("after")))' },
  {
    rows: ["library:Effect.tap"],
    effect: 'one.pipe(Effect.tap((n) => Effect.succeed("dropped" + n)))',
  },
  {
    rows: ["library:Effect.tap"],
    effect:
      'one.pipe(Effect.tap(() => nope), Effect.catchTag("Nope", () => Effect.succeed("tapped out")))',
  },
  { rows: ["library:Effect.as"], effect: 'one.pipe(Effect.as("as"))' },
  { rows: ["library:Effect.asVoid"], effect: "one.pipe(Effect.asVoid)" },
  {
    rows: ["library:Effect.result", "library:Result.isSuccess"],
    effect:
      'one.pipe(Effect.result, Effect.map((made) => (Result.isSuccess(made) ? "ok" : "failed")))',
  },
  {
    rows: ["library:Effect.result", "library:Result.isFailure"],
    effect:
      'nope.pipe(Effect.result, Effect.map((made) => (Result.isFailure(made) ? "failed" : "ok")))',
  },
  {
    rows: ["library:Effect.orDie"],
    effect: 'one.pipe(Effect.orDie, Effect.map((n) => "alive" + n))',
  },
  {
    rows: ["library:Effect.ignore"],
    effect: 'nope.pipe(Effect.ignore, Effect.map(() => "ignored"))',
  },
  {
    rows: ["library:Effect.fail", "library:Effect.catchTag"],
    effect: 'nope.pipe(Effect.catchTag("Nope", () => Effect.succeed("caught")))',
  },
  {
    rows: ["library:Effect.catchTag"],
    effect:
      'other.pipe(Effect.catchTag("Nope", () => Effect.succeed("wrong")), Effect.catchTag("Other", (error) => Effect.succeed("caught " + error._tag)))',
  },
  {
    rows: ["library:Effect.catchTag"],
    effect: 'other.pipe(Effect.catchTag(["Nope", "Other"], () => Effect.succeed("either")))',
  },
  {
    rows: ["library:Effect.catchTag"],
    effect:
      'one.pipe(Effect.catchTag("Nope", () => Effect.succeed(2)), Effect.map((n) => "untouched" + n))',
  },
  {
    rows: ["library:Effect.mapError"],
    effect:
      'nope.pipe(Effect.mapError((error) => "mapped " + error._tag), Effect.catch((error) => Effect.succeed(error)))',
  },
  {
    rows: ["library:Effect.mapError"],
    effect: 'one.pipe(Effect.mapError(() => "never"), Effect.map((n) => "kept" + n))',
  },
  {
    rows: ["library:Effect.fromResult", "library:Result.succeed"],
    effect: 'Effect.fromResult(Result.succeed("held"))',
  },
  {
    rows: ["library:Effect.fromResult", "library:Result.fail"],
    effect:
      'Effect.fromResult(Result.fail("failed")).pipe(Effect.catch((error) => Effect.succeed("caught " + error)))',
  },
  {
    rows: ["library:Effect.catch"],
    effect: 'nope.pipe(Effect.catch((error) => Effect.succeed("any " + error._tag)))',
  },
  {
    rows: ["library:Effect.orElseSucceed"],
    effect: 'nope.pipe(Effect.orElseSucceed(() => "instead"))',
  },
  {
    rows: ["library:Effect.orElseSucceed"],
    effect: 'one.pipe(Effect.orElseSucceed(() => 2), Effect.map((n) => "kept" + n))',
  },
  {
    rows: ["library:Effect.filterOrFail"],
    effect:
      'one.pipe(Effect.filterOrFail((n) => n > 5, () => new Nope({})), Effect.catchTag("Nope", () => Effect.succeed("too small")))',
  },
  {
    rows: ["library:Effect.filterOrFail"],
    effect:
      'one.pipe(Effect.filterOrFail((n) => n > 0, () => new Nope({})), Effect.map((n) => "big enough" + n))',
  },
  {
    rows: ["library:Effect.all"],
    effect: 'Effect.all([one, Effect.succeed("b"), one]).pipe(Effect.map((all) => `${all}`))',
  },
  {
    rows: ["library:Effect.all"],
    effect:
      'Effect.all({ a: one, b: Effect.succeed("b") }).pipe(Effect.map((all) => all.b + all.a))',
  },
  {
    rows: ["library:Effect.all"],
    effect:
      'Effect.all([one, nope]).pipe(Effect.catchTag("Nope", () => Effect.succeed("one failed")))',
  },
  {
    rows: ["library:Effect.forEach"],
    effect:
      "Effect.forEach([1, 2, 3], (n, at) => Effect.succeed(n * at)).pipe(Effect.map((all) => `${all}`))",
  },
  {
    rows: ["library:Effect.annotateCurrentSpan"],
    effect: 'Effect.annotateCurrentSpan("k", 1).pipe(Effect.andThen(Effect.succeed("annotated")))',
  },
  {
    rows: ["library:Effect.log", "library:Effect.logInfo", "library:Effect.logDebug"],
    effect:
      'Effect.gen(function* () { yield* Effect.log("a"); yield* Effect.logInfo("b"); yield* Effect.logDebug("c"); return "logged"; })',
  },
  {
    rows: ["library:Effect.logWarning", "library:Effect.logError"],
    effect:
      'Effect.gen(function* () { yield* Effect.logWarning("a"); yield* Effect.logError("b"); return "warned"; })',
  },
  {
    rows: ["library:Stream.make", "library:Stream.runCollect"],
    effect: "numbers.pipe(Stream.runCollect, Effect.map((all) => `${all}`))",
  },
  {
    rows: ["library:Stream.fromIterable", "library:Stream.runCollect"],
    effect: "Stream.fromIterable([5, 6]).pipe(Stream.runCollect, Effect.map((all) => `${all}`))",
  },
  {
    rows: ["library:Stream.filter", "library:Stream.map"],
    effect:
      "numbers.pipe(Stream.filter((n) => n > 1), Stream.map((n) => n * 10), Stream.runCollect, Effect.map((all) => `${all}`))",
  },
  {
    rows: ["library:Stream.runHead", "library:Option.isSome"],
    effect:
      'numbers.pipe(Stream.runHead, Effect.map((head) => (Option.isSome(head) ? "first" + head.value : "none")))',
  },
  {
    rows: ["library:Stream.runHead"],
    effect:
      'numbers.pipe(Stream.filter((n) => n > 9), Stream.runHead, Effect.map((head) => (Option.isSome(head) ? "some" : "none")))',
  },
  {
    rows: ["library:Stream.runDrain"],
    effect: 'numbers.pipe(Stream.runDrain, Effect.map(() => "drained"))',
  },
];
