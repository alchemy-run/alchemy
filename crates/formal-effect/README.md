# formal-effect, natively

Checks a Domain model without TypeScript in the loop.

```sh
cargo build --release      # in crates/
```

TypeScript starts it once, with one request on standard input, and reads one report from standard output: see `packages/domain/src/Native.ts`. The request says what only the loaded model knows: which commands callers can send, and the values each field's schema allows. Everything else is read here.

| File | What it does |
| --- | --- |
| `lower.rs` | Parses the model's file with oxc and lowers each handler once to `ir`. |
| `ir.rs` | What every engine is given: values, expressions, effects. No engine sees the source. |
| `eval.rs` | Runs lowered code. An effect asks its `Host`, the engine, what a command or a saga does. |
| `model.rs` | The request, the model built from it, and the report. |
| `scope.rs` | The values a search tries, where the request names none. |
| `prove.rs` | Proves what an aggregate declares of itself: runs `decide` and `evolve` on names for any state and any command, and asks z3. |
| `reads.rs` | Which aggregates' recorded events the model's code reads: only those are kept. |
| `engine/` | The engines, behind one trait. |

## What a search is given

A proof holds of every value, and is had first. A search then looks only for what no proof settled, unless the request names a `depth`: each rule still open is searched for by itself, first with only the commands that write what the rule reads, then with every command that could come to it. A search that sends less finds no break that is not one.

A search runs commands that are known whole. Where the request names no values (`derive`), `scope.rs` makes them from the shape of each schema, which the request gives whole:

- Every literal, both truths, the ends of a number's range, one between two whole numbers where it need not be whole, `NaN` and an infinity where its schema lets them through, and a schema's own `examples` in place of all of it.
- The numbers a field is held against. `prove.rs` gives the guards of every way through each command's handler, and a short search run with a number of its own in every field notes what each is compared with in a policy or a saga.
- Ids. The same short search runs with a text of its own in every field, and notes which instance each is sent to or read under, which row of a view each is folded into, and which are held against each other. Fields that name one aggregate, or key one view, share two ids, and the ids reactions make of them are added.

`FORMAL_EFFECT_SCOPE=1` prints what was made, and what each rule was searched with.

## Engines

```rust
pub trait Engine {
    fn name(&self) -> &'static str;
    fn check(&self, model: &Model) -> Report;
}
```

An engine is given a model already read and lowered. `engine::all()` lists the ones built in, the one to try first at the front; a request names one with `"engine"`, or takes the first.

- `explicit` reaches every model a sequence of commands can leave, on the values the request gave. A policy or a saga is stopped before each command it sends, so a caller's command or another reaction lands between any two, and every order is reached. A rule is looked at wherever nothing is left to react.

- `walk` keeps nothing. It follows one thing that can happen after another for as many commands as it is asked, many times over, from a seed that picks the same sequences again. It reaches sequences far longer than `explicit` has room for: what it finds broken is broken, and what it does not find, its walks did not come across.

- `tla` hands the model to a TLA+ model checker. It writes a module and its configuration, and runs [`warpspec`](https://github.com/praveenperera/warpspec) on them: every core, or a GPU. The checker runs no TypeScript. `prove.rs` runs each handler once on a state that stands for any, and each way through becomes one action whose guard is what that way was taken on. It writes out a model of aggregates and their commands, the rules that say one thing of a state, and what an aggregate says of each change: a flag every action keeps or breaks. What reacts is written out as well: each way through a policy's or a saga's handler is followed with every command it sends taken or refused, and each command it waits to send becomes an action of its own, guarded by the state it lands on, with a count of how many wait. A rule of the model is asked where none waits. A decision is one action over every instance it reads, guarded by the state of each, and a relation is an invariant said of every choice of instances. A view is a variable too, from each of its keys to what the key holds: each action folds what it records into the views that read it, and what those emit into the views that read them, through each view's `evolve` and `emit` run on rows that stand for any. A rule of the model that reads states and what views hold is written out for each choice of which instances and keys are there, and asked where no command waits. What a rule counts or adds up of what an instance recorded, or of what a projection was given, is a variable of its own, which each action adds what it recorded to. A policy that reads a view reads it as its first command lands, which is when it runs: each way through its handler is an action guarded by what the view holds. A saga is written out through what undoes its steps and what it runs at its end; where it waits, the ways it can go on wait on what a policy gives its run, the first given being the one that stands. A command sent for later is one more command waiting, which nothing waits on, and a rule under `eventually` is asked where none is left. A rule is said of each choice of which of the instances and keys it reads are there, up to ten of them. Every rule it did not check stands `skipped`: one that ranges over more than that, or reads a view an event is sent to under a key only the state says. The request's `checker` says where the checker is: it is not part of this repository.

An engine that hands the model to another checker is one more of these: it writes the lowered code out in that checker's language, runs it, and reads back what it found.

## What it runs

Aggregates, with `decide` written plainly or as an effect that yields its rejections, the caller's request context, the clock and optics. Decisions across several instances. Policies and sagas, with activities, compensation, finalizers, signals a saga waits for, and commands scheduled for later. Views, keyed by an aggregate's instances or by a value, with `keyOf` routes that send one event to several keys, what they emit, and the views, policies and projections that read them. A policy or a saga that reads a view. External systems, with every answer the request gave for each operation tried.

A number is what it is to JavaScript: zero is negative zero and `NaN` is not itself, a number is written into text as `1e+21` and `1e-7`, a remainder keeps the sign of what is divided, `Math.round` rounds a half up, a place in a list is a whole number from zero, and a text is as long as its halves of sixteen bits. Whether two objects are one and the same is not followed, and `==` is read only against `null`: both are reported as code that was not run. `packages/domain/test/NativeNumbers.test.ts` holds the engine to what the real code makes of each, and of several hundred sums of numbers picked at random.

A name is given another value by a statement of its own (`x = y`, `x += y`, `x++`), where the function declares it and no function it keeps reads it. `for`, `while`, `do while`, `continue`, a value a name takes where none is given (`(b = 1) =>`, `{ b = 1 }`) and `f(...list)` are run as JavaScript runs them. A field read of `null` or `undefined` stops there, as a throw does.

What a handler is handed beside its arguments is what a real platform hands it, or it is not run: the time, the instance's id and stream, and how many events it has recorded where the model reads that. A state is what its schema keeps of what `evolve` gives: a field the schema does not declare is gone, and the rest are in the order it declares them.

Every form of code is in one table, `src/support.rs`: the reader and the evaluator ask it, and what has no row is reported as not run. `formal-effect --support` prints it. The tests hold each row to the real code:

- `NativeSupport.test.ts`: a rule and its opposite for every row, every operator on every pairing of kinds of value, and 2,400 programs written at random out of what is run.
- `NativeNumbers.test.ts` and `NativeLanguage.test.ts`: numbers, text, lists, objects and statements, each asked of the real code first.
- `NativeCorpus.test.ts`: every fixture model run for real, in memory, with the commands the engine sent. A rule it proved or checked through is one no real run breaks, and a sequence it reports is one the real model follows.
- `NativeTruths.test.ts`: rules written at random, out of every kind of expression, of a box small enough to run every state of: two whole numbers, a truth and a word, set by one command behind a guard written at random. JavaScript runs the model's own `decide` and `evolve` on every state and every command, so whether a rule is true is known exactly. A rule the engine proves is true, one it breaks is false, one it checks through every model is true, and one it leaves says why. What a proof makes of an expression is what JavaScript makes of it.
- `NativeVariants.test.ts`: every fixture model written a little otherwise, several times over: a comparison turned round, an `and` made an `or`, a number moved by one, `every` made `some`. Nobody wrote the rules of such a model to stand any way. So is every fixture as it is written, and twenty models written whole from a seed, and a schema is changed as well: a whole number made any number, a bound made to take its end. Each is checked with proofs and by a search alone: a rule a proof settles is one no search breaks, the engine's own second look refutes none, and how each rule stood is written down in `fixtures/variants.json`. Each way of proving a rule of the model is then tried by itself, the request's `passes` naming it: a way that proves what another does too would otherwise never be seen to fail, and what each proves alone is written down beside the rest. `VARIANTS=20` tries more of them.

<!-- support:begin -->
**Statements and expressions.** Run: `ArrayExpression`, `ArrowFunctionExpression`, `FunctionExpression`, `BinaryExpression`, `LogicalExpression`, `UnaryExpression`, `CallExpression`, `ChainExpression`, `ConditionalExpression`, `Identifier`, `Literal`, `MemberExpression`, `NewExpression`, `ObjectExpression`, `ParenthesizedExpression`, `TemplateLiteral`, `YieldExpression`, `TSAsExpression`, `TSSatisfiesExpression`, `TSNonNullExpression`, `TSTypeAssertion`, `AssignmentExpression`, `UpdateExpression`, `BlockStatement`, `BreakStatement`, `EmptyStatement`, `ExpressionStatement`, `ForOfStatement`, `IfStatement`, `ReturnStatement`, `SwitchStatement`, `VariableDeclaration`, `ContinueStatement`, `ForStatement`, `WhileStatement`, `DoWhileStatement`, `ObjectPattern`, `ArrayPattern`, `RestElement`, `SpreadElement`, `AssignmentPattern`. Refused, and reported: `AwaitExpression`, `SequenceExpression`, `TaggedTemplateExpression`, `ThisExpression`, `Super`, `ClassExpression`, `ImportExpression`, `MetaProperty`, `TSInstantiationExpression`, `ForInStatement`, `LabeledStatement`, `ThrowStatement`, `TryStatement`, `FunctionDeclaration`, `ClassDeclaration`, `DebuggerStatement`.

**Literals.** Run: `string`, `number`, `boolean`, `null`, `undefined`. Refused, and reported: `bigint`, `regex`.

**Operators between two values.** Run: `===`, `!==`, `<`, `<=`, `>`, `>=`, `+`, `-`, `*`, `/`, `%`, `== null`, `!= null`. Refused, and reported: `==`, `!=`, `**`, `&`, `|`, `^`, `<<`, `>>`, `>>>`, `in`, `instanceof`.

**Operators that give one of two values.** Run: `&&`, `||`, `??`.

**Operators on one value.** Run: `!`, `-`, `+`, `void`. Refused, and reported: `typeof`, `delete`, `~`.

**What a list is asked.** Run: `map`, `filter`, `flatMap`, `every`, `some`, `find`, `reduce`, `includes`, `concat`, `length`, `startsWith`, `endsWith`, `text.includes`, `trim`, `toLowerCase`, `toUpperCase`.

**The library.** Run: `Math.abs`, `Math.floor`, `Math.ceil`, `Math.round`, `Math.trunc`, `Math.max`, `Math.min`, `Object.keys`, `Object.values`, `Object.entries`, `Array.isArray`, `Array.of`, `Array.make`, `Array.empty`, `Array.head`, `Array.last`, `Array.fromOption`, `Array.map`, `Array.filter`, `Array.flatMap`, `Array.some`, `Array.every`, `Array.reduce`, `Option.some`, `Option.none`, `Option.fromNullishOr`, `Option.fromNullOr`, `Option.fromUndefinedOr`, `Option.isSome`, `Option.isNone`, `Option.getOrUndefined`, `Option.getOrNull`, `Option.getOrElse`, `Result.succeed`, `Result.fail`, `Result.isSuccess`, `Result.isFailure`, `Exit.isSuccess`, `Exit.isFailure`, `Effect.gen`, `Effect.fn`, `Effect.fnUntraced`, `Effect.succeed`, `Effect.fail`, `Effect.sync`, `Effect.all`, `Effect.forEach`, `Effect.sleep`, `Effect.map`, `Effect.flatMap`, `Effect.andThen`, `Effect.tap`, `Effect.as`, `Effect.asVoid`, `Effect.result`, `Effect.orDie`, `Effect.ignore`, `Effect.catchTag`, `Effect.catch`, `Effect.orElseSucceed`, `Effect.filterOrFail`, `Effect.provideService`, `Effect.void`, `Effect.annotateCurrentSpan`, `Effect.log`, `Effect.logInfo`, `Effect.logDebug`, `Effect.logWarning`, `Effect.logError`, `DurableClock.sleep`, `DurableDeferred.make`, `DurableDeferred.await`, `Workflow.addFinalizer`, `Activity.make`, `Stream.make`, `Stream.fromIterable`, `Stream.filter`, `Stream.map`, `Stream.runHead`, `Stream.runCollect`, `Stream.runDrain`, `Optic.id`, `Optic.replace`, `DateTime.formatIsoDate`, `DateTime.formatIsoDateUtc`, `DateTime.toEpochMillis`, `Domain.Relation`, `Domain.Vault`, `Domain.*`, `Layer.*`, `Schema.*`.
<!-- support:end -->

A policy or a saga is stopped before each command it sends, so every order is reached. A rewrite, with each value it can be given, and a compaction are run on each instance as an operator would run them. Where a view or a projection is built from the events a rewrite changes, each is built again from what every instance recorded, in the order it was recorded: nothing that reacted to an event reacts again. A saga that nothing in the model starts and that takes nothing but its key is started by an operator, under each id, once. A saga reads an instance, loops over a list, and runs a rewrite as a step; what a step read it has read, however often the saga is picked up again. A scheduled command lands at any time from when it was scheduled. Time moves on to each of the request's `times`, at any point, in a model that reads it.

Delivery goes wrong the two ways the kernel lets it. An event comes to a policy a second time where that can come to something else: its handler called an external system, or a command it sent was refused. A saga's step runs again, once in a sequence, as when the saga stopped before what the step gave was kept. Either way a command's id comes from the delivery or the step and its place in it, so an instance that took one does nothing the second time.

## What it checks

| Rule | Where it is looked at |
| --- | --- |
| The model's `invariants` | Wherever nothing is left to react. |
| The model's `eventually` | There, once nothing is scheduled either. |
| The model's `sometimes` | The same place: a model where it holds is looked for, and the way there is shown. |
| The model's `relations` | In every model reached, of every choice of instances. |
| An aggregate's `invariants` | Wherever one of its instances records, by a command or a decision. |
| An aggregate's or a decision's `transitions` | The same, with the state before, the state after, and the command. |

## What it proves

A rule under an aggregate's `invariants` or `transitions` stands `proved` where every command keeps it from any state. `prove.rs` takes a state and a command that stand for any value their schemas allow, runs `decide` and `evolve` on them, and asks z3 whether the rule can be false after.

- A rule is taken as holding of the state a command finds only while it is itself kept: the rules assumed are the largest set that every command keeps together.
- That a command leaves a state the schema allows is asked too, since every proof starts from one.
- A decision's `transitions` are proved across the instances it records on. They speak of one step, so nothing is taken of the states it finds but their kind.
- A handler written as an effect is run: a rejection it yields records nothing, and a request context it reads is any value the context's schema allows, where the request says what that is.
- A rule of the model that says one thing of every instance's state, `m.Account.every((account) => p(account.state))`, is proved as what the aggregate would declare of itself.
- A rule of the model that adds up or counts over every instance, and over what each recorded, is proved where every command keeps it. A command changes one instance: what the rule makes of every other, and of what was recorded before, is one unknown that is the same before the step and after. It reads `map`, `filter`, `flatMap`, `every`, `some`, `concat`, `length` and a `reduce` that adds, given functions that read nothing but their item. A decision is a step too, on each instance it records on at once. So is a rewrite: the fields it can change become anything, and what the instance recorded becomes something else, unless the rule's function makes the same of each rewritten event as of the event it was. A compaction leaves the events it rolls up to and the state they come to. A projection keyed by the aggregate it reads is a row for each event it takes: every row given before is one unknown, which a rewrite of an event it takes, or an instance removed or rolled up, makes another.
- Two functions written the same, that read nothing but their item and what the model's files declare, make the same of a part that is not known: a sum one rule takes is the sum another takes. Numbers made of an aggregate's instances that are proved never below nothing come to no less than nothing.
- What a rule says of one kind of state often holds because an earlier kind was so too. The same rule said of each other kind that has the fields it reads is tried beside it, and kept only where every writer keeps it: nobody declared it, and no report names it.
- A rule that adds up what each instance comes to holds of every model where it holds of each instance alone. The solver is asked that the rule holds of two groups together wherever it holds of each, and the rule is then shown of one instance alone, through each of its commands. It is tried with room to spare while the instance is of each kind, as an asked job has not ended yet, and that is kept where every command keeps it.
- A rule of one state that a command breaks, and that holds once a policy has reacted, is proved in two parts. Every command that takes an instance from where the rule holds to where it does not records an event the policy reacts to, so a reaction is waiting for as long as the rule is broken. And on every way through the policy's handler, with each command it sends taken or refused with anything that command declares, the last command it sends the instance leaves the rule holding of any state the instance is in by then. Nothing is taken of the order things land in. A policy that starts one saga under the instance's id is followed into it: the saga's last command is the policy's. A saga runs once for a key, so that holds only where nothing else starts the saga, an instance that reacts is never again as it began, and no command breaks the rule of one that is not as it began.
- A rule that only compares what is added up, and that no one command keeps, is proved across a caller's command taken with the policy that reacts to it and the saga that policy starts: what the slips paid is what the tills gave out. The step's commands land some time apart. One sent back to the instance the step began on finds it as the step left it, because every command a caller or another reaction could send that instance is shown to record nothing in that state; one sent anywhere else lands on any state. So each command adds to each sum what it adds in some step taken at once. Nothing is taken of what the step does not reach, not even that a count is no fewer than none. Where a caller can change the instance meanwhile, each command the reaction sends is a step of its own.
- A rule that only compares what is added up is also proved across everything one reaction sends, wherever each command lands: what the accounts were debited is what they were credited, refunded or left stranded. What a model has added up once nothing is left to react is what each thing that happened added, in any order, so the things that happen are taken one at a time: a command anything but a reaction can send, a decision, a rewrite, and all that one policy sends about one event together with the saga it starts. Each command of a reaction lands on an instance in any state its proved rules allow. A saga is run through what undoes its steps where it fails and what it registered to run at its end, and where it waits for something it may wait for ever, so what it has sent by then has to keep the rule too. A policy that is not run this way, and anything else that names a command, makes that command a step of its own.
- A rule of one state is proved through a saga that waits, of an aggregate whose states are of several kinds. The rule is taken one kind at a time: no instance is left in that kind without it. Commands are followed as steps between kinds, and an instance is before its saga, with its saga waiting, or with its saga going to its end. Before, a command that breaks the rule has to start the saga. While the saga waits, such a command has to give it what it waits for, and a state it can wait in has to keep the rule. Once it goes on, the last command it sends the instance has to leave the rule holding on whatever kind of state the instance can be in by then, a way that sends it nothing must not find it in the kind, and no command breaks the rule again. Each kind can be answered for by a different policy. A rule under `eventually` that says one thing of every instance is proved the same way, where a command a policy schedules is a last word too. On the example bank that proves `NoTransferLeftPending` and `EveryTransferEnds`.
- A rule that reads a view is proved through what the view folds. A command or a decision is followed through the view's own `evolve`: a view keyed by its source has a row for each instance in hand, one that sends everything to one key has that one row, and one keyed by what an event says has a row for each key the step gives. A row holds anything before the step, and a key nothing was folded into holds what a key starts with, which has to keep the rule from a model nothing has recorded in. What `every` says of each other instance, or each other row, by a function that reads what the step changed is shown of one that stands for any: an id that is none of those in hand, in any state its proved rules allow, taken as it was before the step and asked of after. There may be no other: the step is shown to keep the rule then too, with nothing taken of one. A projection that reads a view, or is keyed some other way than by the aggregate it reads, is a row for each event it is given: each event of an aggregate it reads, and each event a view it reads emits, run through the view's `emit`, with what the view's key held then. A view that folds another view, sends an event to several keys, or folds an aggregate a rewrite or a compaction just changed is left out, and a rule that reads it is not proved.
- On forty generated models these prove 311 rules: all 271 the TypeScript verifier proves, and 40 it leaves open. None is one a real run breaks, or a search four commands deep.
- A relation over two instances is proved where every writer of either side keeps it: of each pair a step records on, and of each one it records on with any other instance. What is shown is that it holds of every two ids, each as it is or as it starts.
- A decision is a writer of each aggregate it records on: it is run as a command is, and what the aggregate declares of its states and its changes is asked of what the decision leaves.
- A rewrite is a writer too. Recorded one event at a time beside the events as they were, the two states are shown to differ in no field but a few, a field at a time. What the aggregate declares of a state then has to hold whatever those fields are, and of where an instance starts for a rewrite that removes one.
- A relation is proved of commands and decisions, as the TypeScript prover claims it: a rewrite that removes one side is not asked about.
- Optics, the day a time falls on, and rules written as effects are run on names for values as handlers are.
- A compaction is a writer too: any state the rules allow is rolled up into events, and what those come to from where an instance starts has to be a state the schema and the rules allow.
- A list a state holds is a part that is not known, and the same part wherever nothing was made of it. `[...list, item]`, `concat`, `filter`, `map`, `flatMap`, `every`, `some`, `length` and a `reduce` that adds are followed: what a rule makes of the part is one unknown, the same before a step and after. What holds of every item of a list holds of every item picked out of it, and there are no more of those. Whole numbers a schema says a list holds add up to a whole number. A place in such a list, `list[0]`, is not followed.
- A text with values written into it, `` `order-${id}` ``, is followed where each value is a text, a truth or a whole number, and so are `startsWith`, `endsWith` and `includes` given a text that is known. How long a text is is not: JavaScript counts halves of sixteen bits, and the solver letters.
- What is left of a whole number divided by a whole number that is known and above nothing is followed, with the sign JavaScript gives it. Dividing is not: it rounds.
- A place in a list that is known whole, `SIZES[0]`, is read.
- A choice between two values that only say something is one value the solver chooses between: `a ? b : c`, `&&` and `||` of truths, `Math.max`, `Math.min` and `Math.abs`. A rule with ten of them is one question and not a thousand ways. Two texts that are both known are still followed each its own way, since a text written out is how a state says what kind it is.
- A list written out of names for values, `[state.x, state.y, 3]`, is a list all of which is known: `map`, `filter`, `flatMap`, `every`, `some`, `includes`, `concat` and a `reduce` that adds are followed through it.
- A number that is known is within the bounds its schema gives or is not: nothing is asked of the solver.
- A rule a proof does not follow stops only its own proof. A command a proof does not follow stops every proof of its aggregate: a loop, a function that takes `...rest`, a library function given one, or more than 4,096 ways through it.
- With no `z3` on the path, or one that does not answer, nothing is proved.
- A proof is looked at again. Every rule a proof settled is searched for by a short search of its own, a few thousand models: a rule that search breaks stands `broken`, with the commands that break it, and the report names it under `refuted`. A proof that is right is never there.

## What it does not do yet

- A compaction of an aggregate a view or a projection is built from: what was built stays as it was, and the report says the compaction was not run.
- What is sealed under a `Domain.Vault` key: shredding a key is a step that changes nothing the model decides.
- An instance keeps the events it recorded wherever the code can read them, and `reads.rs` says "everywhere" where it cannot tell: such a model never runs out of new states.
- A rule that reads a view that folds another view, or a view or projection that sends one event to several keys, is reported as `checked`: it held in every model reached, in as many commands as it was asked to search.
- Code outside the TypeScript and the parts of Effect it has a model for stops the run that reaches it and is reported as unread, never guessed at.
