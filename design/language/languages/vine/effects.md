# Vine: effects

A linear `IO` handle threaded by reference, and a fixed set of runtime extrinsics. Back to [overview](overview.md). How `IO` fails in release mode is on [tooling](tooling.md#debug-and-release-modes).

---

## The linear IO handle

Effects are a linear handle threaded by reference; the handle is "updated after every low-level IO operation", so asynchronous calls stay ordered. `main` receives the only handle; `IO` cannot be constructed.

```vi
pub fn main(&io: &IO) {
  while io.read_line() is Some(line) {
    io.println(line);
  }
}

fn greet(&io: &IO, name: String) { io.println("Hello, {name}!"); }
```

`IO` implements neither `Fork` nor `Drop` ([type-system](type-system.md#fork-and-drop-linearity-as-flexibility)), so "there is exactly one IO handle, so all IO operations are ordered." "Any function that does not get passed a reference to an IO handle is pure." This is a uniqueness-typed world token (Clean), not algebraic effects: no handlers, no continuations.

## Extrinsics are the effect system

```
IO  ● @io_print_char(char  io')    // consumes IO, returns a new IO
IO  ● @io_read_byte(default byte)
@seq(a b) → a                      // sequence two extrinsic results
```

"Currently, there is a fixed set of extrinsics built-in to IVM. In the future, this will be extensible (#54)." Every effect is a primitive agent; there is no user-level handler. Beyond the stdio primitives above, the current host also registers file IO (`root:io:file:{open,create,close,read_byte,read_char,write_byte,write_char}`, with `File` a linear opaque type that must be closed), CLI args, I/O errors, `F64` and extrinsic lists; the set is still fixed by the host ([memory](memory.md#9-resources-that-are-not-memory)). The extrinsic agents and their rules are on [runtime](runtime.md#interaction-system-documented-pre-hedera).

## What we take

- **Linear `IO` as the root capability**: no `Fork`, no `Drop`, so effects are ordered without a monad.

## What we leave

- A fixed extrinsic set as the effect system: we need user-defined handlers and Layers.

## Sources

- Vine docs: [io](https://vine.dev/docs/features/io), [fork-drop](https://vine.dev/docs/features/traits/fork-drop), [extrinsics](https://vine.dev/docs/ivy-ivm/extrinsics)
- Full list: [overview](assessment.md#sources)
