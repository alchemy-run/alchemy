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
| `engine/` | The engines, behind one trait. |

## Engines

```rust
pub trait Engine {
    fn name(&self) -> &'static str;
    fn check(&self, model: &Model) -> Report;
}
```

An engine is given a model already read and lowered. `engine::all()` lists the ones built in, the one to try first at the front; a request names one with `"engine"`, or takes the first.

- `explicit` reaches every model a sequence of commands can leave, on the values the request gave. A policy or a saga is stopped before each command it sends, so a caller's command or another reaction lands between any two, and every order is reached. A rule is looked at wherever nothing is left to react.

An engine that hands the model to another checker is one more of these: it writes the lowered code out in that checker's language, runs it, and reads back what it found.

## What it runs

Aggregates, with `decide` written plainly or as an effect that yields its rejections, the caller's request context, the clock and optics. Decisions across several instances. Policies and sagas, with activities, compensation, finalizers, signals a saga waits for, and commands scheduled for later. Views keyed by the instances of the one aggregate they read, with what they emit, and projections. External systems, with every answer the request gave for each operation tried.

A policy or a saga is stopped before each command it sends. A scheduled command lands at any time from when it was scheduled. A rule under `invariants` is looked at wherever nothing is left to react, and one under `eventually` once nothing is scheduled either.

## What it does not do yet

- A view keyed some other way than by one aggregate's instances, a projection of one, and a saga or policy that reads one are left out, and the report says so.
- Time does not pass: every command is handled at one moment, so a daily limit never rolls over.
- No event delivered twice, and no step of a saga run twice.
- Relations, and an aggregate's own invariants and transitions, are not looked at: only the model's rules.
- A state holds every event each instance recorded, so states multiply with the values a scope gives each field.
- Code outside the TypeScript and the parts of Effect it has a model for stops the run that reaches it and is reported as unread, never guessed at.
