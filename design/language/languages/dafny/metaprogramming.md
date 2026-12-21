# Dafny: metaprogramming

Dafny has almost no metaprogramming: no macros, no quoting, no type-level computation, no compile-time evaluation beyond constant folding, and no reflection on types or code at run time. Its abstraction mechanisms are *modules* (with export sets, abstract imports and refinement), *traits*, and *attributes* (`{:name args}` or the newer typed `@Name(args)`) that steer the verifier and compilers. The heavy lifting that other languages do with macros is done *around* Dafny: compiler plugins in C#, and external code generators such as smithy-dafny, which turns a Smithy IDL model into Dafny skeletons and per-language glue. This page is short because there is little material; the scorecard at the end is the point. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from the Dafny Reference Manual (repo commit `44eac13`, 2026-12-21) or other cited source, **(sketch)** otherwise.

---

## 1. Type-level computation: none

"Dafny does not include types themselves as values, nor is there a type of types" (§5.1.1). Type synonyms are only synonyms; type constructors are not first-class ("Type constructors are not first-class entities in Dafny, they are always used syntactically", §12.1); there are no type families, conditional or mapped types, and no type-level literals. The only "computation" at the type level is *type parameter completion*: `function Elements(list: List): set` is filled in to `function Elements<T>(list: List<T>): set<T>` (§12.1).

## 2. Compile-time execution: constant folding only

*Compile-time constants* are expressions over literals, arithmetic, comparisons, string length/concatenation/indexing, conversions, `if-then-else` and `const` declarations with such initializers (§9.39). They exist so the compiler can pick a native representation for a newtype. **(real, §9.39)**

```dafny
const MAX := 47
newtype mytype = x | 0 <= x < MAX*4
```

There is no `comptime`, no evaluation of user functions at compile time, and no staging. Verification is the closest thing: the verifier "evaluates" ghost code symbolically, and `assert Fib(10) == 55` may verify by unfolding, but that is proof, not code generation.

## 3. Modules, refinement and replaceable modules

Modules are the main abstraction tool. Three features make them more than namespaces.

**Export sets** choose what clients see: `provides f` exports a signature with the body hidden, `reveals f` exports the body. The optimization guide recommends `provides` plus lemmas as the default, so client proofs cannot depend on implementation details.

**Abstract modules and refinement.** `abstract module A` may contain abstract types, body-less methods and functions; `module B refines A` copies A's declarations and fills or strengthens them (adding bodies, `ensures`, type definitions); `import X : A` abstracts over any refinement and is the closest thing to an ML functor parameter. **(real, §5.6.2)**

```dafny
abstract module P {
  type T {
    function ToString(): string
  }
}

module X refines P {
  newtype T = i | 0 <= i < 10 {
    function ToString(): string {  "" }
  }
}
```

Refinement uses `...` in bodies and signatures to mean "as in the parent" (§10). Its rules are intricate (declarations are not re-resolved in the new context, each declaration kind has its own merge rule), and refinement-related crashes recur in release notes (4.11 and the upcoming release each fix some).

**Replaceable modules** (Dafny 4.4): a `replaceable module` can be used as if concrete during verification, and any compiled program must include a `module M replaces P`. **(real, User Guide §13.8.3)**

```dafny
replaceable module Foo {
  method Bar() returns (i: int)
    ensures i >= 2
}

method Main() {
  var x := Foo.Bar();
  print x;
}

module ConcreteFoo replaces Foo {
  method Bar() returns (i: int) {
    return 3; // Main will print 3.
  }
}
```

This is Dafny's build-time dependency injection: the standard library ships `Std.Concurrent` with `Std.JavaScriptConcurrent replaces Concurrent` and analogues per target, chosen by which files the build includes. It resembles providing a Layer at the edge, but resolution is by file inclusion at build time, and there is no run-time choice.

## 4. Attributes

Attributes are uninterpreted annotations read by the verifier, compilers and plugins: `{:fuel f, 3}`, `{:extern "name"}`, `{:nativeType "int"}`, `{:test}`, `{:autocontracts}`, `{:axiom}`, `{:isolate_assertions}`, `{:trigger e}` and dozens more (§11; the manual lists ~60 more undocumented ones Boogie or Dafny check). Since 2024 a typed prefix syntax `@Name(args)` is being introduced, defined as if by a Dafny datatype, with argument type checking and placement checks. **(real, §11.9, abridged)**

```dafny
@IsolateAssertions
method Test() {
}

datatype Attribute =
  | AutoContracts
  | Axiom
  | Compile(bool)
  | Fuel(low: int, high: int := low + 1, functionName: string := "")
  | IsolateAssertions
  | ResourceLimit(value: string)
  | Test
  | Verify(verify: bool)
  ...
```

User code cannot define new attributes with behaviour; only plugins can read them.

## 5. Code generation around Dafny: smithy-dafny

smithy-dafny ("Polymorph") is AWS's generator for two jobs (README, branch `main-1.x`, 2026-12-20):

1. **Dafny AWS SDK clients**: from a service's Smithy model, generate Dafny types and an extern-backed client that wraps each target language's existing AWS SDK (a Dafny SQS client compiled to Java depends on `software.amazon.awssdk:sqs`).
2. **"Polymorphing" a library**: write the library's API as a Smithy model, generate the Dafny API skeleton, implement it in verified Dafny, then generate per-language glue "to adapt the Dafny-idiomatic API to each desired target language's idiomatic API", and publish to each language's package registry.

```
Smithy model ──smithy-dafny──▶ Dafny skeleton (types, traits, error datatypes)
                                  │ implement + verify in Dafny
                                  ▼
                           dafny translate ×N ──▶ Java / .NET / Python / Rust / Go
Smithy model ──smithy-dafny──▶ per-language wrappers (idiomatic types ↔ Dafny runtime types)
```

The AWS Cryptographic Material Providers Library and the AWS Encryption SDK are built this way; the MPL README lists Java, .NET, Python, Rust and Go. The library-generation CLI is "not yet published anywhere outside of this repository" and depends on unpublished `smithy-rs` via submodules. The approach shows that an IDL can serve as the "derived structural type" layer Dafny lacks, at the cost of a second language and generated code on both sides of every boundary. Duvet (also AWS) links implementation comments to RFC-style spec text for compliance reports, used in the Encryption SDK repo.

## 6. Derivation

Built-in only, never user-extensible:

| Derived for every datatype | |
| --- | --- |
| Constructors, discriminators `C?`, destructors | §5.14.1 |
| Functional update `d.(f := v)` | §9.34.2 |
| Structural equality (if all fields support it) | `(==)` characteristic inferred |
| Well-founded `<` (structural inclusion) | For termination |
| Printing | "Dafny automatically creates implementations of methods that convert values to strings ... no mechanism to override" (§8.16) |
| Default value (for `(0)` types) | Compiler picks a "grounding" constructor |
| Prefix predicates `P#[k]` and prefix lemmas | For extreme predicates |
| Iterator class members (`Valid`, `MoveNext`, history fields) | §5.11 |

`{:autocontracts}` (experimental) is the one boilerplate generator: it adds `Repr`, `Valid()` reads clauses, `fresh(Repr)` postconditions and `Repr` updates to a class (§7.7). Codecs (JSON etc.) are hand-written; `Std.JSON` provides a verified serializer for a fixed JSON value type, not derivation from user types.

## 7. Reflection: absent

No run-time type information is exposed to users. Internally the compilers pass *run-time type descriptors* to generic code so a type parameter's default value can be produced ("The compilation of (non-reference) Dafny types to target types is many-to-one. For example, a subset type ... compiles to the same thing as the base type ... For this reason, Dafny adds run-time type descriptors", `docs/Compilation/ReferenceTypes.md`). Type tests `x is T` exist for reference types and (except in compiled code) subset types. There is no code reflection, no `quote`, and the AST is available only to C# plugins.

## 8. Plugins

A plugin is a .NET assembly linked against the same Dafny version that can supply `Rewriter`s (`PreResolve` (experimental), `PostResolve` per module and per program), extra `Compiler`s (backends), and language-server code actions and handlers (§15, "This is an experimental aspect of Dafny. The plugin API directly exposes the Dafny AST, which is constantly evolving"). `Source/DafnyBenchmarkingPlugin` is an in-tree example. (Whether AWS's idiomatic Java compiler is a plugin or a fork is not stated in its paper.) Plugins are the only way to add a "macro", and they are compiled C# against an unstable AST.

## 9. DSL support

None syntactic: no custom operators, notation, or mixfix. DSLs are embedded as datatypes plus interpreters with proofs. The 4.11 standard library's `Std.Parsers.StringBuilders` is a datatype-based parser-combinator library with proved termination ("All parsers, including those built with recursive combinators, are proven to terminate"), whose JSON and SMT parsers are "each implemented in about 50 lines of code" (RELEASE_NOTES 4.11.0). `Std.Termination` reifies `decreases` clauses as a datatype so combinators can carry termination metrics.

## Scorecard against the six goals

| Goal | Dafny | Note |
| --- | --- | --- |
| Dependent types | No | Subset types/newtypes give refinements over a fixed base type; no value-indexed types ([type-system §5](type-system.md#5-subset-types-the-refinement-types)) |
| Mapped types | No | No type-level functions; smithy-dafny generates types externally |
| Runtime type reflection | No | Internal type descriptors only |
| Runtime code reflection | No | AST only via C# plugins at build time |
| Literal types | No | Simulated by subset types `x: int | x == 3`, with obligations |
| Derived structural types | No | Datatype members derived by the compiler; nothing user-defined |

## What a new language could take (options)

- **Typed attributes declared as a datatype** (`@Fuel(low: int, high: int := low + 1)`): one checked mechanism for every verifier and compiler knob.
- **Replaceable modules for target-specific implementations** behind one verified interface. Cost: build-time only.
- **`provides` vs `reveals` exports** as the information-hiding boundary for proofs.
- **An IDL-driven multi-language library flow** (smithy-dafny) as a model for "write once, publish idiomatic packages in many languages". Cost: two languages and generated glue.

## What to leave (options)

- **Metaprogramming only through compiler plugins against an unstable AST.** The new language's goals (mapped types, derivation, reflection) need first-class mechanisms.
- **Module refinement with its own merge rules per declaration kind**, a source of complexity and crashes; traits and parameterized modules cover most uses.

## Sources

- Dafny Reference Manual (repo `docs/DafnyRef/`, commit `44eac13`): §4.5–4.6 (export sets, abstraction), §5.1.1, §5.6.2, §7.7 (autocontracts), §8.16, §9.39 (compile-time constants), §10 (refinement), §11 (attributes, incl. §11.9 `@`-attributes), §12.1, §15 (plugins); User Guide §13.8.3 (replaceable modules); `docs/Compilation/ReferenceTypes.md` (type descriptors).
- `RELEASE_NOTES.md` 4.11.0 (parser combinators, `Std.Termination`); `Source/DafnyStandardLibraries/README.md`.
- smithy-dafny README: https://github.com/smithy-lang/smithy-dafny (branch `main-1.x`, fetched 2026-12-20).
- AWS MPL README: https://github.com/aws/aws-cryptographic-material-providers-library; AWS Encryption SDK for Dafny README: https://github.com/aws/aws-encryption-sdk (fetched 2026-12-20).
