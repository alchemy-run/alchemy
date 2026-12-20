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
const show = (v) =>
  Array.isArray(v)
    ? "[" + v.map((item) => show(item)).join(",") + "]"
    : Option.isOption(v)
      ? Option.isSome(v) ? "some(" + show(v.value) + ")" : "none"
      : Result.isResult(v)
        ? Result.isSuccess(v) ? "ok(" + show(v.success) + ")" : "err(" + show(v.failure) + ")"
        : typeof v === "object" && v !== null
          ? "{" + Object.keys(v).map((k) => k + ":" + show(v[k])).join(",") + "}"
          : \`\${v}\`;
const shown = (effect) => Effect.map(effect, show);
const caught = (effect) =>
  Effect.catch(shown(effect), (e) => Effect.succeed("failed:" + (e?._tag ?? show(e)))).pipe(
    Effect.catchDefect((defect) => Effect.succeed("died:" + defect)),
  );
const two = Effect.succeed(2);
const Port = Context.Service("Port");
class Named extends Context.Service()("Named") {}
const Level = Context.Reference("Level", { defaultValue: () => 3 });
const ports = Effect.gen(function* () { return [yield* Port, yield* Named, yield* Level]; });
const boom = Effect.die("boom");
const reasoned = Effect.fail({ _tag: "Wrapped", reason: { _tag: "Why", n: 1 } });
const halfOf = (a) => (a % 2 === 0 ? Result.succeed(a / 2) : Result.fail(a));
const orNope = { onFailure: (e) => "failed:" + e._tag, onSuccess: (n) => "ok:" + n };
const orNopeEffect = { onFailure: (e) => Effect.succeed("failed:" + e._tag), onSuccess: (n) => Effect.succeed("ok:" + n) };
`;

/** An effect a case gives, held to what the real model records: every \`Effect.x\` it names is a row. */
const written = (effect: string): EffectCase => ({
  rows: [...new Set(effect.match(/\bEffect\.[A-Za-z_$][\w$]*/g) ?? [])].map(
    (name) => `library:${name}`,
  ),
  effect: `caught(${effect})`,
});

/** A function of an effect written both ways. */
const both = (fn: string, self: string, ...args: ReadonlyArray<string>): ReadonlyArray<string> => [
  `${fn}(${[self, ...args].join(", ")})`,
  `pipe(${self}, ${fn}(${args.join(", ")}))`,
];

const combinators: ReadonlyArray<string> = [
  "Effect.succeed([Effect.isEffect(one), Effect.isEffect(1), Effect.isEffect(Effect.void), Effect.isEffect(show)])",
  "Effect.suspend(() => one)",
  "Effect.failSync(() => new Nope({}))",
  "Effect.as(Effect.undefined, 'u')",
  "Effect.succeedNone",
  "Effect.succeedSome(1)",
  "Effect.asSome(one)",
  "Effect.flatten(Effect.succeed(one))",
  "Effect.as(Effect.yieldNow, 'y')",
  "Effect.as(Effect.yieldNowWith(1), 'y')",
  ...both("Effect.zipWith", "one", "two", "(a, b) => a + b"),
  ...both("Effect.zip", "one", "two"),
  ...both("Effect.zip", "one", "nope"),
  ...both("Effect.when", "one", "Effect.succeed(true)"),
  ...both("Effect.when", "one", "Effect.succeed(false)"),
  ...both("Effect.filterOrElse", "one", "(n) => n > 5", "(n) => Effect.succeed(n + 100)"),
  ...both("Effect.filterOrElse", "one", "(n) => n < 5", "(n) => Effect.succeed(n + 100)"),
  ...["one", "nope"].flatMap((self) => [
    ...both("Effect.matchEffect", self, "orNopeEffect"),
    ...both("Effect.match", self, "orNope"),
    ...both("Effect.matchEager", self, "orNope"),
    ...both("Effect.mapBoth", self, "{ onFailure: () => new Other({}), onSuccess: (n) => n + 1 }"),
    ...both(
      "Effect.mapBothEager",
      self,
      "{ onFailure: () => new Other({}), onSuccess: (n) => n + 1 }",
    ),
    ...both("Effect.mapEager", self, "(n) => n + 1"),
    ...both("Effect.flatMapEager", self, "(n) => Effect.succeed(n + 1)"),
    ...both("Effect.mapErrorEager", self, "() => new Other({})"),
    ...both("Effect.catchEager", self, "(e) => Effect.succeed('caught:' + e._tag)"),
    `Effect.option(${self})`,
    `Effect.isSuccess(${self})`,
    `Effect.isFailure(${self})`,
    `Effect.as(Effect.ignoreCause(${self}), 'ignored')`,
    ...both("Effect.tapError", self, "() => Effect.succeed(1)"),
    ...both("Effect.tapError", self, "() => other"),
    ...both("Effect.tapErrorTag", self, '"Nope"', "() => other"),
    ...both("Effect.tapErrorTag", self, '"Other"', "() => other"),
    ...both("Effect.tapErrorTag", self, '["Other", "Nope"]', "() => other"),
    ...both("Effect.catchIf", self, '(e) => e._tag === "Nope"', "() => Effect.succeed('caught')"),
    ...both("Effect.catchIf", self, '(e) => e._tag === "Other"', "() => Effect.succeed('caught')"),
    ...both(
      "Effect.catchIf",
      self,
      '(e) => e._tag === "Other"',
      "() => Effect.succeed('caught')",
      "() => Effect.succeed('else')",
    ),
    ...both(
      "Effect.catchFilter",
      self,
      '(e) => (e._tag === "Nope" ? Result.succeed("yes") : Result.fail("no"))',
      "(kept) => Effect.succeed(kept)",
    ),
    ...both(
      "Effect.catchFilter",
      self,
      '(e) => (e._tag === "Other" ? Result.succeed("yes") : Result.fail("no"))',
      "(kept) => Effect.succeed(kept)",
      "(left) => Effect.succeed(left)",
    ),
    ...both(
      "Effect.catchTags",
      self,
      "{ Nope: () => Effect.succeed('n'), Other: () => Effect.succeed('o') }",
    ),
    ...both("Effect.catchTags", self, "{ Other: () => Effect.succeed('o') }"),
    ...both(
      "Effect.catchTags",
      self,
      "{ Other: () => Effect.succeed('o') }",
      "() => Effect.succeed('else')",
    ),
    `Effect.catchNoSuchElement(${self})`,
    ...both("Effect.filterMapOrElse", self, "halfOf", "(n) => Effect.succeed(n + 100)"),
    ...both("Effect.filterMapOrFail", self, "halfOf", "() => new Other({})"),
    ...both("Effect.filterMapOrFail", self, "halfOf"),
    ...both("Effect.withSpan", self, '"span"'),
    ...both("Effect.annotateSpans", self, '"key"', '"value"'),
    ...both("Effect.annotateLogs", self, '"key"', '"value"'),
    ...both("Effect.withLogSpan", self, '"span"'),
    ...both("Effect.withTracerEnabled", self, "true"),
    ...both("Effect.withTracerTiming", self, "true"),
    ...both("Effect.delay", self, '"1 millis"'),
    `Effect.interruptible(${self})`,
    `Effect.uninterruptible(${self})`,
    `Effect.satisfiesSuccessType()(${self})`,
    `Effect.satisfiesErrorType()(${self})`,
    `Effect.satisfiesServicesType()(${self})`,
  ]),
  "Effect.flip(one)",
  "Effect.map(Effect.flip(nope), (e) => e._tag)",
  "Effect.filterMapOrElse(two, halfOf, (n) => Effect.succeed(n + 100))",
  "Effect.filterMapOrFail(two, halfOf)",
  "Effect.fromOption(Option.some(1))",
  "Effect.fromOption(Option.none())",
  "Effect.fromOption(Option.none(), () => new Nope({}))",
  "Option.none().pipe(Effect.fromOption(() => new Other({})))",
  "Effect.catchNoSuchElement(Effect.fromOption(Option.none()))",
  "Effect.fromNullishOr(1)",
  "Effect.fromNullishOr(null)",
  "Effect.transposeOption(Option.some(one))",
  "Effect.transposeOption(Option.none())",
  "Effect.transposeOption(Option.some(nope))",
  "Effect.head(Effect.succeed([1, 2]))",
  "Effect.head(Effect.succeed([]))",
  ...both("Effect.filter", "[1, 2, 3, 4]", "(n, i) => n > 1 && i < 3"),
  ...both("Effect.filter", "[1, 2, 3, 4]", "(n) => Effect.succeed(n % 2 === 0)"),
  ...both("Effect.filterMap", "[1, 2, 3, 4]", "halfOf"),
  ...both("Effect.filterMapEffect", "[1, 2, 3, 4]", "(n) => Effect.succeed(halfOf(n))"),
  ...both(
    "Effect.partition",
    "[1, 2, 3, 4]",
    "(n) => (n > 2 ? Effect.succeed(n) : Effect.fail(n * 10))",
  ),
  ...both("Effect.validate", "[1, 2, 3, 4]", "(n) => Effect.succeed(n + 1)"),
  ...both(
    "Effect.validate",
    "[1, 2, 3, 4]",
    "(n) => (n > 2 ? Effect.succeed(n) : Effect.fail(n * 10))",
  ),
  "Effect.as(Effect.validate([1, 2], (n) => Effect.succeed(n), { discard: true }), 'discarded')",
  ...both("Effect.reduce", "[1, 2, 3]", "() => 10", "(sum, n, i) => Effect.succeed(sum + n * i)"),
  "Effect.reduce([], () => 10, (sum, n) => Effect.succeed(sum + n))",
  "Effect.all(Effect.replicate(one, 3))",
  "Effect.all(one.pipe(Effect.replicate(0)))",
  ...both("Effect.replicateEffect", "one", "2"),
  "Effect.firstSuccessOf([nope, other, two, one])",
  "Effect.firstSuccessOf([nope, other])",
  ...both("Effect.findFirst", "[1, 2, 3, 4]", "(n) => Effect.succeed(n > 2)"),
  ...both("Effect.findFirst", "[1, 2]", "(n) => Effect.succeed(n > 2)"),
  ...both("Effect.findFirstFilter", "[1, 2, 3, 4]", "(n) => Effect.succeed(halfOf(n))"),
  "Effect.findFirstFilter([], (n) => Effect.succeed(halfOf(n)))",
  'Effect.Do.pipe(Effect.bind("a", () => one), Effect.bind("b", ({ a }) => Effect.succeed(a + 1)), Effect.let("c", ({ a, b }) => a + b))',
  'Effect.Do.pipe(Effect.bind("a", () => one), Effect.bind("b", () => nope))',
  'one.pipe(Effect.bindTo("a"), Effect.map((held) => held.a + 1))',
  'Effect.bind(Effect.succeed({ a: 1 }), "b", ({ a }) => Effect.succeed(a + 1))',
  'Effect.as(Effect.logTrace("t"), "logged")',
  'Effect.as(Effect.logFatal("f"), "logged")',
  'Effect.as(Effect.logWithLevel("Info")("i"), "logged")',
  "Effect.forEach([1, 2], (n) => Effect.succeed(n + 1), { discard: true }).pipe(Effect.as('discarded'))",
  "one.pipe(Effect.map((n) => n + 1), (effect) => Effect.zip(effect, two), Effect.map(([a, b]) => a * b))",
];

/** How an effect ended, and what runs when it does. */
const endings: ReadonlyArray<string> = [
  // The time now is a moment in UTC, after 1970 and before the last day there is.
  "Effect.map(DateTime.now, (now) => [DateTime.isDateTime(now), DateTime.isUtc(now)])",
  "Effect.gen(function* () { const now = yield* DateTime.now; return DateTime.isGreaterThan(now, DateTime.makeUnsafe(0)); })",
  "DateTime.isFuture(DateTime.makeUnsafe(8.6e15))",
  "DateTime.isPast(DateTime.makeUnsafe(8.6e15))",
  "DateTime.isPast(DateTime.makeUnsafe(0))",
  // A service is what is provided under its key, the nearest first: a reference has a
  // value of its own where nothing is.
  "Effect.gen(function* () { return yield* Level; })",
  "ports.pipe(Effect.provideService(Port, 80), Effect.provideService(Named, 'n'))",
  "ports.pipe(Effect.provideService(Port, 80), Effect.provideService(Named, 'n'), Effect.provideService(Level, 9), Effect.provideService(Port, 81))",
  "Effect.service(Port).pipe(Effect.provideService(Port, 80))",
  "Effect.serviceOption(Port)",
  "Effect.serviceOption(Level)",
  "Effect.serviceOption(Port).pipe(Effect.provideService(Port, 80))",
  "Effect.provideContext(ports, Context.make(Port, 1).pipe(Context.add(Named, 'c')))",
  "ports.pipe(Effect.provideContext(Context.make(Port, 1).pipe(Context.add(Named, 'c'), Context.add(Level, 0))))",
  "Effect.provide(ports, Context.make(Port, 1).pipe(Context.add(Named, 'c')))",
  "ports.pipe(Effect.provide(Context.make(Port, 2).pipe(Context.add(Named, 'd'))))",
  "Effect.provideServiceEffect(ports, Port, Effect.succeed(7)).pipe(Effect.provideService(Named, 'e'))",
  "ports.pipe(Effect.provideServiceEffect(Named, Effect.sync(() => 'f')), Effect.provideService(Port, 8))",
  // The whole of what a handler runs with, read and replaced.
  "Effect.map(Effect.context(), (c) => [Context.isContext(c), Context.getOption(c, Port), Context.getOption(c, Level)])",
  "Effect.map(Effect.context(), (c) => [Context.getOption(c, Port), Context.get(c, Named)]).pipe(Effect.provideService(Port, 80), Effect.provideService(Named, 'n'))",
  "Effect.contextWith((c) => Effect.succeed(Context.getOrElse(c, Port, () => 'none')))",
  "Effect.contextWith((c) => Effect.succeed(Context.getOrElse(c, Port, () => 'none'))).pipe(Effect.provideService(Port, 81))",
  "Effect.setContext(ports, Context.make(Port, 1).pipe(Context.add(Named, 's')))",
  "ports.pipe(Effect.setContext(Context.make(Port, 2).pipe(Context.add(Named, 't'), Context.add(Level, 5))), Effect.provideService(Level, 9))",
  "Effect.serviceOption(Port).pipe(Effect.setContext(Context.empty()), Effect.provideService(Port, 80))",
  "Effect.updateContext(ports, (c) => Context.add(c, Named, 'u')).pipe(Effect.provideService(Port, 3))",
  "ports.pipe(Effect.updateContext((c) => Context.omit(Level)(Context.add(c, Port, 4))), Effect.provideService(Named, 'v'), Effect.provideService(Level, 7))",
  "Effect.updateService(ports, Port, (n) => n + 1).pipe(Effect.provideService(Port, 5), Effect.provideService(Named, 'w'))",
  "ports.pipe(Effect.updateService(Level, (n) => n * 2), Effect.provideService(Port, 6), Effect.provideService(Named, 'x'))",
  // An error the library makes is an effect that fails with itself.
  "caught(Effect.gen(function* () { return yield* new Cause.TimeoutError('late'); }))",
  "caught(Effect.fail(new Cause.NoSuchElementError('gone')))",
  'Effect.catchTag(Effect.fail(new Cause.TimeoutError("late")), "TimeoutError", (e) => Effect.succeed(e.message))',
  'Effect.catchTag(Effect.gen(function* () { return yield* new Cause.IllegalArgumentError("bad"); }), "IllegalArgumentError", (e) => Effect.succeed(e._tag + ":" + e.message))',
  "Effect.map(Effect.result(Effect.fail(new Cause.UnknownError('why', 'what'))), (r) => (Result.isFailure(r) ? r.failure.message + r.failure.cause : 'ok'))",
  ...["one", "nope", "boom"].flatMap((self) => [
    `Effect.map(Effect.exit(${self}), (ended) => [ended._tag, Exit.isSuccess(ended), Exit.hasFails(ended), Exit.hasDies(ended)])`,
    `Effect.map(${self}.pipe(Effect.exit), (ended) => ended._tag)`,
    `Effect.map(Effect.sandbox(${self}), (n) => n + 1).pipe(Effect.catch((cause) => Effect.succeed([Cause.isCause(cause), Cause.hasFails(cause), Cause.hasDies(cause)])))`,
    ...both(
      "Effect.catchCause",
      self,
      "(cause) => Effect.succeed('cause:' + cause.reasons.length)",
    ),
    ...both("Effect.catchCauseIf", self, "Cause.hasDies", "() => Effect.succeed('died')"),
    ...both(
      "Effect.catchCauseFilter",
      self,
      "Cause.findError",
      "(error) => Effect.succeed('error:' + error._tag)",
    ),
    ...both("Effect.catchDefect", self, "(defect) => Effect.succeed('defect:' + defect)"),
    ...both(
      "Effect.matchCause",
      self,
      "{ onFailure: (cause) => 'failed:' + cause.reasons[0]._tag, onSuccess: (n) => 'ok:' + n }",
    ),
    ...both(
      "Effect.matchCauseEager",
      self,
      "{ onFailure: (cause) => 'failed:' + cause.reasons[0]._tag, onSuccess: (n) => 'ok:' + n }",
    ),
    ...both(
      "Effect.matchCauseEffect",
      self,
      "{ onFailure: (cause) => Effect.succeed('failed:' + cause.reasons[0]._tag), onSuccess: (n) => Effect.succeed('ok:' + n) }",
    ),
    ...both(
      "Effect.matchCauseEffectEager",
      self,
      "{ onFailure: (cause) => Effect.succeed('failed:' + cause.reasons[0]._tag), onSuccess: (n) => Effect.succeed('ok:' + n) }",
    ),
    ...both("Effect.tapCause", self, "() => Effect.succeed(1)"),
    ...both("Effect.tapCauseIf", self, "Cause.hasFails", "() => other"),
    ...both("Effect.tapCauseFilter", self, "Cause.findDefect", "() => other"),
    ...both("Effect.tapDefect", self, "() => other"),
    ...both("Effect.onExit", self, "() => Effect.succeed(1)"),
    ...both("Effect.onExit", self, "(ended) => (Exit.isSuccess(ended) ? other : Effect.void)"),
    `Effect.onExitPrimitive(${self}, () => Effect.succeed(1))`,
    ...both("Effect.onExitIf", self, "Exit.isSuccess", "() => other"),
    ...both("Effect.onExitFilter", self, "Exit.filterCause", "() => other"),
    ...both("Effect.onError", self, "() => other"),
    ...both("Effect.onErrorIf", self, "Cause.hasDies", "() => other"),
    ...both("Effect.onErrorFilter", self, "Cause.findError", "() => other"),
    ...both("Effect.ensuring", self, "Effect.succeed(1)"),
    ...both("Effect.ensuring", self, "other"),
    `Effect.acquireUseRelease(Effect.succeed(5), (n) => Effect.map(${self}, (m) => [n, m]), () => Effect.void)`,
    `Effect.acquireUseRelease(Effect.succeed(5), () => ${self}, (n, ended) => (Exit.isSuccess(ended) ? other : Effect.void))`,
    `Effect.uninterruptibleMask((restore) => restore(${self}))`,
    `Effect.interruptibleMask((restore) => restore(${self}))`,
  ]),
  "Effect.failCause(Cause.fail(new Nope({})))",
  "Effect.catchDefect(Effect.failCause(Cause.die('d')), (defect) => Effect.succeed('defect:' + defect))",
  "Effect.failCauseSync(() => Cause.fail(new Other({})))",
  "Effect.catchDefect(Effect.die('d'), (defect) => Effect.succeed(defect))",
  "Effect.try(() => 1)",
  "Effect.try({ try: () => 2, catch: () => new Nope({}) })",
  "Effect.fnUntracedEager(function* (n) { return n + 1; })(1)",
  "Effect.succeed([Effect.runSync(one), Effect.runSync(Effect.map(two, (n) => n * 2))])",
  "Effect.succeed(Exit.isSuccess(Effect.runSyncExit(one)))",
  "Effect.succeed(Effect.runSyncExit(nope)._tag)",
  ...both(
    "Effect.catchReason",
    "reasoned",
    '"Wrapped"',
    '"Why"',
    "(reason) => Effect.succeed('why:' + reason.n)",
  ),
  ...both(
    "Effect.catchReason",
    "reasoned",
    '"Wrapped"',
    '"Other"',
    "() => Effect.succeed('other')",
  ),
  ...both(
    "Effect.catchReason",
    "reasoned",
    '"Wrapped"',
    '"Other"',
    "() => Effect.succeed('other')",
    "(reason) => Effect.succeed('else:' + reason._tag)",
  ),
  ...both(
    "Effect.catchReasons",
    "reasoned",
    '"Wrapped"',
    "{ Why: (reason) => Effect.succeed('why:' + reason.n) }",
  ),
  ...both(
    "Effect.catchReasons",
    "reasoned",
    '"Wrapped"',
    "{ Other: () => Effect.succeed('other') }",
    "(reason) => Effect.succeed('else:' + reason._tag)",
  ),
  "Effect.unwrapReason(reasoned, 'Wrapped').pipe(Effect.catch((reason) => Effect.succeed('reason:' + reason._tag)))",
  "Effect.unwrapReason(nope, 'Wrapped')",
];

export const effectCases: ReadonlyArray<EffectCase> = [
  ...combinators.map(written),
  ...endings.map(written),
  { rows: ["library:Effect.succeed", "syntax:YieldExpression"], effect: 'Effect.succeed("made")' },
  { rows: ["library:Effect.sync"], effect: 'Effect.sync(() => "synced")' },
  {
    rows: ["library:Schema.decodeUnknownEffect", "library:Schema.decodeEffect"],
    effect:
      "Effect.all([Schema.decodeUnknownEffect(Schema.Struct({ a: Schema.NumberFromString }))({ a: '2', b: 1 }), Schema.decodeEffect(Schema.Trim)(' x ')])",
  },
  {
    rows: ["library:Schema.encodeUnknownEffect", "library:Schema.encodeEffect"],
    effect:
      "Effect.all([Schema.encodeUnknownEffect(Schema.OptionFromNullOr(Schema.BooleanFromBit))(Option.some(true)), Schema.encodeEffect(Schema.BigIntFromString)(12n)])",
  },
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
