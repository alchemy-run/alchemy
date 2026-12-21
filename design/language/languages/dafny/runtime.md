# Dafny: runtime

Dafny has no runtime of its own and no native code generator. After verification, a backend translates the program (ghost code erased) into source code for another language, plus a hand-written runtime library for that language, and the target's own toolchain builds and runs it. Seven targets exist: C#, Java, JavaScript, Go and Python are the stable "single-pass" backends; Rust is a newer backend written *in Dafny* over an intermediate representation, used in production by AWS but still marked internal and undocumented in the Reference Manual; C++ is limited. None of the compilers or runtimes is verified. Back to [overview](overview.md); the memory consequences are on [memory](memory.md).

Sources: repo commit `44eac13` (2026-12-21): User Guide §13.6–13.8, `docs/DafnyRef/Features.md`, `docs/DafnyRef/integration-*`, `docs/Compilation/*`, `Source/DafnyCore/Backends/*`, `Source/DafnyRuntime/*`. Snippets are **(real)** if copied from those, **(sketch)** otherwise.

---

## 1. Pipeline

```
.dfy → parse → resolve + type-check + ghost inference → verify (Boogie/Z3)
                                                       ↘
         erase ghosts → backend
           ├─ SinglePassCodeGenerator (C#) → C#, Java, JavaScript, Go, Python, C++ source
           └─ DafnyWrittenCodeGenerator → Dafny IR ("ResolvedDesugaredExecutableDafny") → Rust (code generator written in Dafny)
         + runtime library for the target (DafnyRuntime.cs / .java / .js / .go / .py / Rust crate)
         → target toolchain (dotnet, javac, node, go, python, cargo, C++17 compiler)
```

`dafny translate <lang>` stops after emitting source; `dafny build` also runs the target build ("may do optimizations that `dafny run` does not"); `dafny run` builds and runs; `dafny build -t:lib` emits a verified `.doo` archive instead of code (§13.6.1). Verification runs first unless `--no-verify`.

The Rust backend is structurally different. Its code generator is Dafny source (`Source/DafnyCore/Backends/Rust/Dafny-compiler-rust*.dfy`, including a `-proofs.dfy` and a Rust AST `-rast.dfy`), compiled to C# and checked in. It consumes a Dafny-level IR that the CakeML backend paper describes as "an intermediate representation (IR) ... that serves as input to new backends" (Nezamabadi & Myreen, Dafny 2025).

## 2. Targets and their status

| Target | Status in repo (`IsStable`, docs) | Notes |
| --- | --- | --- |
| C# | Stable; the reference backend | Needs .NET 10 SDK for generated projects (upcoming release; .NET 8 reached end of support 2026-11-10) |
| Java | Stable | AWS AuthV2 used a *custom* idiomatic Dafny-to-Java compiler instead of this one |
| JavaScript | Stable | Node, CommonJS, `bignumber.js`; see §4 |
| Go | Stable | Emits pre-modules Go (`GO111MODULE=auto GOPATH=...`) |
| Python | Stable flag; User Guide: "still under development" | Used by AWS MPL for Python |
| Rust | `IsStable = true`, `IsInternal = true` ("should not be documented in the reference manual"); integration doc: "not an officially supported backend yet" | Used for AWS Encryption SDK and MPL Rust releases |
| C++ | Stable flag; "limited support" | No `int`, traits, codatatypes, iterators; `shared_ptr`; written for VeriBetrKV-style code |
| `lib` (`.doo`) | Unstable flag | Verified-library archive, not code |

The `Features.md` table lists what each single-pass backend cannot do (it has no Rust column): C++ lacks unbounded integers, reals, function values, iterators, traits, multisets, quantifiers in compiled code, and most collections features; Java lacks iterators; only C# has method synthesis (`{:synthesize}`, via the Moq mocking library) and execution coverage reports; tuples beyond 20, arrays beyond 16 dimensions and arrows beyond 16 arguments are unsupported in C# and Java runtimes.

## 3. What differs per target

Semantics are meant to be identical, with stated exceptions (§13.6.1.4): "though Dafny can express and reason about arrays of unbounded size, not all target programming languages can represent arrays larger than the maximum signed 32-bit integer". Others found in the code:

| Concern | Difference |
| --- | --- |
| Equality of extern classes | Verified code assumes reference equality; target `equals`/`__eq__` must be identity or "a compiled program can contradict what was verified: for example, a set of two objects that were proved distinct can have only one element at run time. Dafny does not check this" (User Guide §13.8.2.1). The upcoming release fixed identity comparison bugs in Python (6496), Go (6497) and JavaScript (6498) |
| `print` encoding | Left to the target runtime; `dafny run` forces UTF-8, `dafny build` does not |
| Auto-initialization | "nondeterministic": different values on different runs/targets unless `--enforce-determinism` |
| Floats (`fp32`/`fp64`, unreleased) | C# backend only so far |
| Collections | C#: .NET immutable collections; JS: arrays with linear search; Rust: `Rc<HashMap>` cloned on update ([memory §5](memory.md#5-aliasing-sharing-and-mutation)) |
| Concurrency | `{:concurrent}` + `Std.Concurrent` externs per target; Rust needs `--rust-sync` |

Recent bug fixes show the risk: C++ bitvector arithmetic did not truncate to the width (`bitvector-truncation-cpp.fix`); the Rust backend dropped parentheses so `((x | 1) << 18) % (y | 1)` "computed `(x | 1) << (18 % (y | 1))`" (`rust-cast-operand-parentheses.fix`); JavaScript `dafny run` hung on output over 64 KB (6653). Each is a verified program compiled to a wrong executable.

## 4. The JavaScript backend

### Output shape

All input files compile into one `A.js` with the runtime inlined (`--include-runtime` for `translate`), run with `node A.js` (`docs/DafnyRef/integration-js/IntegrationJS.md`). The runtime is a 1,170-line CommonJS module that `require`s `bignumber.js`. `Main` is wrapped so a failed `expect` (a `HaltException`) sets `process.exitCode = 1`. **(real, `JavaScriptCodeGenerator.cs`, emitted line)**

```js
_dafny.HandleHaltExceptions(() => Module.__default.Main(_dafny.FromMainArguments(require('process').argv)));
```

The guide says "The dafny tool is not yet able to automatically combine Dafny and Javascript source files"; there is no ES module output, no TypeScript declarations and no browser bundle story in the repo.

### Value representations

| Dafny | JavaScript |
| --- | --- |
| `int`, `nat`, unbounded newtypes | `BigNumber` (bignumber.js) object, `MODULO_MODE: EUCLID` |
| Newtype with `{:nativeType "number"}` or range within 53 bits | JS `number` (the only native type JS supports) |
| `bvN` | `BigNumber`, reduced `mod 2^N` after each operation (codegen comment: "JavaScript only supports "number" as a native type, and it is used just for bv0") |
| `real` | `_dafny.BigRational` (two BigNumbers) |
| `char` (Unicode mode) | `_dafny.CodePoint` object |
| `seq<T>` | `_dafny.Seq extends Array`; `seq<char>` sometimes a JS string |
| `set<T>`, `multiset<T>` | `_dafny.Set extends Array`, `contains` is a linear loop with `_dafny.areEqual` |
| `map<K,V>` | `_dafny.Map extends Array` of `[k, v]` pairs, `findIndex` linear |
| `datatype` | Class with `$tag`, `create_Ctor(...)` factories, `is_Ctor` getters; codatatype fields are lazy thunks |
| `class` | JS class with `_tname`; traits via `_parentTraits()` |
| Tuples | `_dafny.Tuple extends Array` |
| Functions | JS closures |

**(real, `DafnyRuntime.js`, abridged)**

```js
$module.Set = class Set extends Array {
  contains(k) {
    for (let i = 0; i < this.length; i++) {
      if (_dafny.areEqual(this[i], k)) { return true; }
    }
    return false;
  }
  add(k) {  // mutates the Set; use only during construction
    if (!this.contains(k)) { this.push(k); }
  }
  ...
};
```

So a set union, a map update or a `k in m` is O(n) with structural equality calls, and building a map of n entries is O(n²). Every integer operation allocates a BigNumber. Nothing in the repo or literature benchmarks this backend.

### Control flow and tail calls

Self-tail-recursive methods compile to a labelled loop (`TAIL_CALL_START: while (true)` ... `continue TAIL_CALL_START;`), which matters on Node's fixed stack. Multiple out-parameters return as arrays. Iterators become JS generator-backed classes.

### I/O and async

There is none at the language level. Standard library I/O is synchronous (`fs.readFileSync`), and there is no way to `await` from Dafny; a Dafny method called from async JS code runs to completion synchronously. An integration with JS promises would be hand-written extern glue.

### Who uses it

Of AWS's Dafny products, the MPL ships Java, .NET, Python, Rust and Go, and the Encryption SDK repo builds .NET and Rust. No JavaScript product appears in either README (read 2026-12-20). smithy-dafny lists JavaScript among the languages its generated AWS SDK wrappers cross-compile to.

## 5. Interop: `{:extern}`

`{:extern}` on a module, class, trait, method, function or abstract type says "the implementation is already in the target". The contract is assumed; names are mapped by `{:extern "name"}` or `{:extern "module", "name"}` and "Dafny does not check the arguments" (§13.8.2). **(real, User Guide, the expect-wrapping idiom)**

```dafny
method {:extern} Random(n: nat) returns (r: nat)

method Random'(n: nat) returns (r: nat)
  ensures r < n
{
  r := Random(n);
  expect r < n;
}
```

Externs must accept and return the runtime's representations (`Dafny.ISequence<char>`, `BigNumber`, `_dafny.Seq`), so the usual practice is a hand-written wrapper layer per target. Two tools reduce that:

- **smithy-dafny ("Polymorph")**: model a library API in Smithy IDL, generate a Dafny skeleton, implement it in Dafny, then generate idiomatic per-language glue ("polymorphing") for Java, .NET, Python, Rust and Go; it also generates Dafny clients for AWS services that wrap each language's AWS SDK. The README calls the library-generation CLI "not yet published anywhere outside of this repository". See [metaprogramming](metaprogramming.md#5-code-generation-around-dafny-smithy-dafny).
- **AutoExtern** (`Source/AutoExtern`): generates Dafny extern declarations from C# APIs (not read in detail).

The Rust guide recommends `::dafny_runtime::dafny_runtime_conversions` (e.g. `vec_to_dafny_sequence`) for stable conversions, and notes that Dafny-generated Rust takes non-`Copy` arguments by reference and returns owned values, cloning where needed ("Dafny inserts a `.Clone()` call in Rust so that the result can be used independently of the variable").

`replaceable module` gives per-target implementations behind one verified interface (the standard library's `Std.Concurrent` has `-java`, `-js`, `-go`, `-py` replacements).

## 6. Serialization of values and closures

None built in. Values print with a derived `toString`-like format ("Dafny automatically creates implementations of methods that convert values to strings ... there is no mechanism to override"), which is not a stable wire format. `Std.JSON` (standard library) provides verified JSON encode/decode with a concrete-syntax spec and round-trip lemmas; its `\uXXXX` decoding was broken until the upcoming release ("decoding `\uXXXX` escapes in base 22, which turned `"A"` into `"Y"`", `json-unicode-escapes.fix`). Closures cannot be serialized.

## 7. The trusted compiler problem

The compilers are a large trusted base: the verified property holds of the Dafny program, and nothing connects it to the bytes that run. Approaches tried:

| Approach | Where | Status |
| --- | --- | --- |
| Verify generated assembly against the Dafny contracts (DafnyCC → BoogieX86, verified GC and OS) | Ironclad Apps (2014) | Research; DafnyCC was outside the TCB because its output was re-verified |
| Pair `assert P; expect P;` to catch miscompilation at run time | Reference Manual §8.19, "Any difference identifies a compiler bug" | Testing, not proof |
| Differential testing across backends ("uniform backend testing" label) | Dafny CI | Testing |
| Shadow-test the compiled code against the legacy system on 10^15 production samples | AWS AuthV2 | Testing at enormous scale |
| Write backends in Dafny over an IR | Rust backend | Enables proofs about the generator; `Dafny-compiler-rust-proofs.dfy` exists, coverage not read |
| Verified backend to CakeML (HOL4), with big-step semantics for the Dafny IR | Nezamabadi & Myreen, Dafny 2025 | Started; "none of these steps are verified" today |
| Bootstrap the runtime from Dafny (`DafnyRuntimeDafny`, a verified `Sequence` implementation) | Used to generate part of the Go runtime | Partial |

## 8. Performance evidence

| Claim | Source | Notes |
| --- | --- | --- |
| Rust output "at most 22% slower than native Rust" in 9 of 10 benchmarks, 2 at parity | Mayer, Laddad, Madge, Somayyajula, Tristan (AWS), Dafny 2025 abstract | Benchmarks unspecified in the abstract |
| AWS authorization engine: 3× faster than the legacy Java engine; 1 billion requests/s fleet-wide | ICSE 2025 | Custom idiomatic Java compiler, hand-optimized Dafny |
| IronRSL "competitive with an unverified baseline" | IronFleet §7 | C#, after replacing value types with heap types |
| VeriBetrKV inserts 24× faster than BerkeleyDB, 8× slower than RocksDB | OSDI 2020 | Custom C++ backend + linear types fork |
| Cedar: Lean model ran tests faster than the Dafny model (C#) | POPL'24 SRC abstract | Attributes it to "compiler differences" |

The AWS paper explains why the stock backends were insufficient: the standard compiler "tends to produce Java code that is neither readable, performant, nor maintainable", using "boxed types, extra variables, opaque generated names, redundant parentheses, and excessive public access modifiers"; their compiler handles "a fragment of Dafny that corresponds to idiomatic Java" and transliterates it.

## 9. Memory

Values are immutable target objects; classes and arrays are target heap objects; GC on five targets, reference counting on Rust and C++, no deallocation in the language. Details on [memory](memory.md).

## What a new language could take (options)

- **One verified source, several idiomatic targets via an IDL** (smithy-dafny). AWS ships one Dafny implementation of its crypto library as Java, .NET, Python, Rust and Go packages. Cost: an IDL layer, per-language glue, and the runtime types leaking into every boundary.
- **Backends written in the verified language over a typed IR**, so the generator itself can be reasoned about (Rust backend, CakeML effort).
- **`expect` as the bridge for unverified externs**: assumed by the verifier, checked at run time.
- **A verified-library artefact (`.doo`) recording options**, so mixing incompatibly-verified code is an error.

## What to leave (options)

- **Translation to high-level source with a generic runtime.** The result is non-idiomatic, slow for integer- and collection-heavy code, and the two largest industrial users each wrote their own compiler (AWS Java; VeriBetrKV C++).
- **A JavaScript runtime with linear-time sets/maps and a BigNumber per integer.** A JS target for a frontend needs native `number`/`bigint` where proved in range, hash-based collections, and ESM output.
- **Unverified compilers with no translation validation.** The upcoming changelog alone has several "verified program, wrong executable" fixes across C++, Rust, JS, Go and Python.

## Sources

- Dafny repo commit `44eac13`: `docs/DafnyRef/UserGuide.md` §13.3, §13.6.1, §13.8 (read in full); `docs/DafnyRef/Features.md`; `docs/DafnyRef/integration-js/IntegrationJS.md`, `integration-rust/IntegrationRust.md` (in full); `docs/Compilation/ReferenceTypes.md` (opening sections), `docs/HowToFAQ/FAQCompileTargets.md`; `docs/dev/news/*` (6496, 6497, 6498, 6653, 6620, bitvector-truncation-cpp, rust-cast-operand-parentheses, dotnet-10, json-unicode-escapes).
- Backend sources: `Source/DafnyCore/Backends/*/…Backend.cs` (`IsStable`, `IsInternal`, `SupportedNativeTypes`), `Source/DafnyCore/Plugins/IExecutableBackend.cs`, `Source/DafnyCore/Backends/JavaScript/JavaScriptCodeGenerator.cs` (emission patterns), `Source/DafnyCore/Backends/Rust/*.dfy` (file list), `Source/DafnyCore/Options/CommonOptionBag.cs`.
- Runtimes: `Source/DafnyRuntime/DafnyRuntimeJs/DafnyRuntime.js` (read lines 1–740 and key helpers), `DafnyRuntime.cs` (collections), `DafnyRuntimeRust/{Cargo.toml,src/lib.rs}`, `DafnyRuntimeDafny/README.md`.
- AWS: `aws/aws-cryptographic-material-providers-library` README, `aws/aws-encryption-sdk` README, `smithy-lang/smithy-dafny` README (branch `main-1.x`), all fetched 2026-12-20.
- Chakarov et al., "Formally Verified Cloud-Scale Authorization", ICSE 2025: https://cdn.amazon.science/bb/40/22ac44f84f6d8eb625ac9666a00f/formally-verified-cloud-scale-authorization.pdf (§VI idiomatic compilation).
- Nezamabadi & Myreen, "Baking for Dafny: A CakeML Backend for Dafny", Dafny 2025: https://arxiv.org/abs/2501.05111
- Mayer et al., "Performant, Readable and Interoperable Rust from Dafny", Dafny 2025 (abstract): https://popl25.sigplan.org/details/dafny-2025-papers/14/Performant-Readable-and-Interoperable-Rust-from-Dafny
- Hawblitzel et al., Ironclad Apps (OSDI 2014) §6.3; IronFleet (SOSP 2015) §7; Hance et al., VeriBetrKV (OSDI 2020) §5.2; Shah, Cedar SRC (POPL 2024).
