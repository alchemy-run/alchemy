# Scala 3: runtime, targets and interop

Scala 3 compiles one source language to three backends with the typed tree (TASTy) as the common input. What survives erasure at run time is on [metaprogramming.md](metaprogramming.md#41-what-survives-erasure).

---

## Targets: JVM, Scala.js, Scala Native

| Target | Pipeline | Interop | Notes |
| --- | --- | --- | --- |
| JVM | TASTy + class files | Java directly; flexible types under explicit nulls | Erasure; `Array` and value classes special |
| Scala.js | TASTy → `.sjsir` IR → linker (dead-code elimination) → ES modules, or WebAssembly | `@js.native @JSImport("bar.js", "Foo") class Foobaz extends js.Object` | Wasm backend stable since 1.22 (needs Wasm 3.0; ~30% faster compute, ~2× size, single module, no `@JSExport`) |
| Scala Native | NIR → LLVM, AOT, small GC runtime | `@extern object libc { def malloc(n: CSize): Ptr[Byte] = extern }`, `Ptr`, `CStruct`, `stackalloc` | 0.5.x; no JIT warm-up |

One source language, three backends, and the typed tree as the common input: this is the shape we want (LLVM plus JS, [§14](../../design.md#14-compilation-and-interop)). The difference is that Scala keeps the JVM as its primary semantics and the other two as ports that differ at the edges (reflection, threads, `Array`).

## TASTy as the distribution format

TASTy is versioned (`28.x` for 3.0) and readable by later minors, so it serves as the distribution format, with class files as one output among several.

---

## What we leave

- **JVM erasure and every patch it needs** (`Type[T]` healing, `TypeTest`, `ClassTag`, `Matchable` casts in `equals`). Our `data` values carry canonical tags, so type tests are total.

---

## Sources

- [Scala Native](https://scala-native.org/en/stable/) (0.5.14), [Scala.js docs](https://www.scala-js.org/doc/), [Scala.js facade types](https://www.scala-js.org/doc/interoperability/facade-types.html), [Scala.js WebAssembly](https://www.scala-js.org/doc/project/webassembly.html)
- language-versions: [source-compatibility](https://docs.scala-lang.org/scala3/reference/language-versions/source-compatibility.html), [binary-compatibility](https://docs.scala-lang.org/scala3/reference/language-versions/binary-compatibility.html)
- [TASTy overview](https://docs.scala-lang.org/scala3/guides/tasty-overview.html)
