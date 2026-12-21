# Unison: runtime

Interpreter, executables, the LLVM JIT, FFI, serialization, and the Cloud deploy artifact. Back to [overview](overview.md). The `Value`/`Code` reflection API itself is on [metaprogramming](metaprogramming.md#3-code-as-data-at-runtime).

The implementation is Haskell: an interpreter, plus an opt-in LLVM JIT since 2.0.

---

## Interpreter, `.uc` executables, bundles

Every program runs on a Haskell interpreter, which 1.0 made much faster. `compile` writes a portable `.uc` bytecode file containing the program and its dependencies. That file must be run with the same UCM version that compiled it. Since 2.0 there is also an experimental standalone binary of about 25 MB.

```
scratch/main> compile main helloFile          # writes helloFile.uc next to the codebase
$ ucm run.compiled helloFile.uc
$ ucm bundle main                             # 2.0, experimental single executable
scratch/main> run.profiled main               # profiler; run.profiled.full x.ticks → flamegraph
```

## Native code: three attempts

| When | Approach | Outcome |
| --- | --- | --- |
| 2022 | Compile to Chez Scheme (`run.native`) | "Hundreds of times faster" in benchmarks |
| 2023–24 | Compile all of Unison to Racket, JIT'd at runtime | Abandoned: every builtin had to exist before any of it worked, and dynamic loading and serialization for Cloud was too hard to cover. Racket CS runs on Chez, so this continued the 2022 line; `run.native`/`compile.native` and `scheme-libs/` were removed from UCM in July 2025 (#5805; [memory](memory.md#15-other-targets)) |
| 2.0, Nov 2026 | LLVM ORC JIT, function at a time, **can exit to the interpreter at any point** | Opt-in (`ucm --jit on`, LLVM 20+ loaded dynamically). Typically 5–10× faster, up to 200× on hot loops. Some `Map`/JSON paths are slower. Semantics and the serialized code format are unchanged |

The JIT runs affine handlers (resume once, in tail position) natively and exits to the interpreter for everything else ([effects](effects.md#continuations-are-multi-shot)). A trunk build (Dec 2026) is experimenting with a "loop IR" C backend. There is no JavaScript target. Compiling to the browser has been discussed, but nothing has shipped.

## Interop / FFI

For years the only interop was IO: sockets, HTTP, processes and files. Since 1.x there is a C FFI over libffi (`FFI.Spec`, `FFI.Type`, `ForeignPtr` with finalizers in 1.2, variadic specs in 1.5, and C callbacks via `FFI.newCallback`/`FFI.functionPtr` in 2.0, with `FFI.newCallback : FFI.Spec a -> a ->{IO} FFI.Func a`; see [memory](memory.md#12-escape-hatches)). FFI calls run in `{IO}`. The stated plan was to track foreign libraries with abilities, because FFI code cannot be shipped by hash like pure Unison.

```unison
-- shape only (exact loader/lookup builtins not documented):
cb : FFI.Func (Nat -> Nat)                    -- FFI.FunctionPtr rename reverted in 2.0.2 (#6356)
cb = FFI.newCallback spec (n -> n + 1)       -- pass a Unison function to C
```

## Serialization of values and closures

Every value can be hashed and serialized: data, functions and continuations. Values can also be decompiled, but only to text, not a structured AST ([metaprogramming](metaprogramming.md#decompilation-to-text)). The builtins, from the base reflection API, are `Value.serialize`/`deserialize`/`dependencies`/`load` and `Code.serialize`/`deserialize`/`dependencies`/`lookup`, with `Link.Term` as the hash handle.

```unison
bytes : Bytes
bytes = bigText |> Value.value |> Value.serialize      -- any value, including closures
deps  = Value.dependencies v                           -- [Link.Term]: what a receiver must have
-- receiver: Value.deserialize bytes, then Value.load (fails with the missing links, which it syncs)
```

In base 8.3.1 `Value.serialize` also takes a format version (`Value.serialize : Nat -> Value -> Bytes`, v4 or v5; see [metaprogramming](metaprogramming.md#the-value-api)); the one-argument pipeline above is from the language research.

Known gaps: `Value.serialize` does not preserve sharing, so N references to a value serialize N copies (issue #3449). Dynamic code loading also trusts that the `Code` matches its `Link.Term` hash (issue #3057); `Code.validateLinks` is the check a receiver can run ([metaprogramming](metaprogramming.md#the-code-api-and-the-code-cache)).

## Cloud deploy artifact

`Cloud.deploy env f` takes an ordinary function and returns a `ServiceHash a b`. The client encodes the function as a `Value` plus the `Code` of every transitive dependency, zlib-compressed.

```unison
-- @unison/cloud internal.services.serialization.encodeService (verbatim, abridged)
encodeService handleRequest =
  encodeValue = Value.serialize 5 >> emit
  handleRequestValue = value handleRequest
  lengthPrefixed nat32be encodeValue handleRequestValue
  lengthPrefixed nat32be (value >> encodeValue) (dependenciesRecursive handleRequestValue)
```

`dependenciesRecursive` is a library function: walk `Value.dependencies`, `Code.lookup` each link, follow `Code.dependencies`, skip builtins. A missing link raises `Failure (typeLink UnknownTerm) …`.

### Submitting is sync on demand

`Cloud.submit` streams a thunk over a WebSocket, and the server asks for definitions it lacks; the client answers with `Code.serialize 4`. The client does not need to know what the server already has.

```unison
-- internal.cloud.runThunk (verbatim, abridged)
lookupTerms = List.map (term ->
  match Code.lookup term with
    Some code -> (term, Code.serialize 4 code)
    None -> raise (Failure (typeLink UnknownTerm)
              "The server requested the definition for a term that I can't find..." (Any term)))
```

## What we take

- **Closures ship by hash, and the receiver syncs missing dependencies** ([§8.2](../../design.md#82-closure-serialization)). `Value.dependencies` is exactly "what must be deployed". A deploy diff is then a hash comparison. Cloud's `encodeService` (root `Value` plus a map of transitive `Code`) is the deploy artifact shape we want.
- **Affine-handler fast path plus exit-to-interpreter JIT**: compile the common one-shot, tail-resumptive handler natively and fall back everywhere else. That answers part of [open question 11](../../design.md#open-question-11-continuations) and suggests our LLVM backend need not cover everything on day 1.

## Questions for us

1. Our `extern` boundary vs Unison's FFI-in-`{IO}`: should foreign code be an ability so that shipped closures can reject it statically ([open question 19](../../design.md#open-question-19-trust-boundary))?

## Sources

- https://www.unison-lang.org/unison-1-0/ (1.0, Nov 2025); https://www.unison-lang.org/blog/where-unison-is-headed/ (June 2024)
- https://github.com/unisonweb/unison (README: JIT flag, Stack build); …/releases and …/releases/tag/release/2.0.2 (1.1–2.0.2 notes); releases API incl. the 2026-12-19 trunk build
- https://github.com/unisonweb/unison/pull/6317 (LLVM JIT design); …/pull/6306 (FFI callbacks); …/issues/3742, /3449, /3057 (serialization builtins and gaps)
- https://news.ycombinator.com/item?id=46049722 (team comments on FFI, the runtime, serialization)
- Docs: usage-topics/{running-programs, profiling, docker}; ucm-commands/{compile, run, run/compiled}
- Unison Share API, `@unison/cloud` 27.3.1: `internal.services.serialization.encodeService`, `internal.up.base.Value.dependenciesRecursive`, `internal.cloud.runThunk`, listing of the `internal` namespace
- Full list: [overview](assessment.md#sources)
