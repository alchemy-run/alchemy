# Nix: type system

The Nix language has no static type system. It is **dynamically typed** (type errors appear when an expression is evaluated) and **lazy** (an expression is evaluated only when its value is needed). There are ten kinds of value; the workhorse is the **attribute set**, an immutable string-keyed record that doubles as module, object, package and configuration. Two features are unusual and matter for a designer: **paths** are a distinct type that copies files into the store when turned into strings, and every **string carries a context**, a hidden set of store dependencies that is how a derivation learns its inputs without the programmer listing them. There are no algebraic data types, no unions, no literal types, no generics and no refinements; their roles are filled by conventions (`_type` tags, `outPath`, `__functor`) and, for configuration, by the module system's runtime [option types](modules.md#3-option-types-are-runtime-merge-rules). This page documents the values, the conventions, the known holes, and the attempts to add types.

Back to [overview](overview.md).

Snippets are labelled **(real)** (copied or lightly abridged from a cited source) or **(sketch)** (written for this page, not run). Nothing was run.

## 1. The ten kinds of value

**(real, Nix manual "Data Types" and `builtins.typeOf` doc)**

| Kind | Literal | `builtins.typeOf` |
| --- | --- | --- |
| Integer, signed 64-bit | `123` | `"int"` |
| Float, IEEE 754 64-bit | `3.141` | `"float"` |
| Boolean | `true` | `"bool"` |
| String (bytes + context) | `"hello"`, `''multi-line''` | `"string"` |
| Path | `./foo.png`, `/etc`, `~/.config`, `<nixpkgs>` | `"path"` |
| Null | `null` | `"null"` |
| Attribute set | `{ x = 1; y = 2; }` | `"set"` |
| List | `[ 1 "two" ./three ]` | `"list"` |
| Function | `x: x + 1`, `{ a, b ? 2, ... }: a + b` | `"lambda"` |
| External | (from plugins only) | — |

A value is checked against what an operation needs when the operation runs. `1 + "a"` is an error only if something forces it.

```nix
let f = x: { isOk = isAttrs x || isFunction x; }; in f 1   # (real, manual "Evaluation")
# returns { isOk = «thunk»; } without inspecting x
```

## 2. Numbers and text

Integers overflow into an error, not into wrap-around or bignums. **(real, "Operators")**

> Evaluation of the following numeric operations throws an evaluation error: Division by zero; Integer overflow, that is, any operation yielding a result outside of the representable range of Nix language integers

Negative literals are unary minus applied to a positive literal, so the minimum `-9223372036854775808` cannot be written. Mixed `int`/`float` arithmetic produces a float, and "Floating point numbers only differ up to a limited precision" in equality. Lix 2.96 made `floor`/`ceil` throw when a float cannot convert exactly, because large values could previously turn "positive floats [...] into negative integers".

Strings are bytes, not characters: "Nix does not assume or support working natively with character encodings." Indented strings `''…''` strip common leading whitespace and are how builders and config files are written inline.

### Strings carry dependencies: string context

A string is a pair: bytes and a **string context**, a set of store paths (or derivation outputs) the bytes refer to. Concatenation and interpolation union the contexts. **(real, "String context")**

> The purpose of string contexts is to collect non-string values attached to strings via string concatenation, string interpolation, and similar operations. The idea is that a user can reference other files when creating text files through Nix expressions, without manually keeping track of the exact paths.

So this builder script knows it depends on `pkgs.bash` and `pkgs.coreutils` without any list. **(sketch)**

```nix
pkgs.writeShellScript "hello" ''
  ${pkgs.coreutils}/bin/echo "hello from ${pkgs.bash}"
''
# the string's context = { bash.drv^out, coreutils.drv^out }; both become inputs
```

Context elements come in three forms. **(real, `builtins.getContext` examples)**

```nix
builtins.getContext (builtins.storePath "/nix/store/ikwk…-hello-2.10")
# { "/nix/store/ikwk…-hello-2.10" = { path = true; }; }                 constant
builtins.getContext (builtins.outputOf (builtins.storePath "/nix/store/fvch…-hello-2.12.drv") "out")
# { "/nix/store/fvch…-hello-2.12.drv" = { outputs = [ "out" ]; }; }      output (experimental)
builtins.getContext (builtins.addDrvOutputDependencies (builtins.storePath "/nix/store/fvch…-hello-2.12.drv"))
# { "/nix/store/fvch…-hello-2.12.drv" = { allOutputs = true; }; }        derivation deep
```

Removing context is possible and named as unsafe: `builtins.unsafeDiscardStringContext`. Attribute names must be context-free strings, which is why you cannot key a set by a store path without discarding its dependency.

This is a small **dependency effect tracked in values**: each string carries the set of build-stage things it mentions, and the derivation builtin collects them. A designer can read it as an early, untyped form of what a staged language would track in types ("this value mentions deploy-time things X and Y").

### Paths are not strings

Paths are a separate type, normalised like `realpath` without following symlinks. Interpolating a path copies the file into the store. **(real, "Data Types")**

> evaluating `"${./foo.txt}"` will cause `foo.txt` from the same directory to be copied into the Nix store and result in the string `"/nix/store/<hash>-foo.txt"`.

`path + string` stays a path; `string + path` copies the path and gives a string. Path literals need a slash (`builder.sh` is attribute selection; `./builder.sh` is a path). `~` paths are forbidden in pure evaluation. Nix 2.34 stabilised lints against URL literals and short or absolute path literals.

## 3. Attribute sets: records, modules, objects

Attribute sets are unordered maps from context-free strings to lazy values; selection is O(log n). They are the only record, the only module, and the only object.

```nix
{ a.b.c = 1; a.b.d = 2; }                         # (real) nested paths: { a = { b = { c = 1; d = 2; }; }; }
{ x = 1; y = 2; }.z or 3                          # (real) selection with default
{ x = 1; y = 2; } // { z = 3; }                   # (real) right-biased shallow update
let name = "foo"; in { ${name} = 123; }           # (real) dynamic key
{ ${if foo then "bar" else null} = true; }        # (real) null key: attribute omitted
```

`rec { … }` puts the set's own attributes in scope; `let` does the same for expressions. Recursion makes self-reference cheap and infinite recursion easy. **(real)**

```nix
rec { x = y; y = 123; }.x     # 123
rec { x = y; y = x; }.x       # error: infinite recursion encountered
```

Function **set patterns** destructure arguments and give named, optional parameters with defaults, and are the reason Nix packages look like typed function signatures. **(real, "Language Constructs")**

```nix
{ x, y ? "foo", z ? "bar" }: z + y + x     # exactly x, optional y z
{ x, y, z, ... }: z + y + x                # at least x y z
args@{ x, y, z, ... }: z + y + x + args.a  # bind the whole set too
```

`builtins.functionArgs` reflects on that pattern (`{ x = false; y = true; z = true; }`: name → has default), which `callPackage` uses to auto-wire dependencies ([metaprogramming](metaprogramming.md#callpackage-reflection-on-function-arguments)).

## 4. No algebraic data types, unions or literals

There is no way to declare a type. Variants are encoded as sets with a tag field, by convention. Nixpkgs uses `_type`:

```nix
{ _type = "option"; ... }          # (real convention, lib/types.nix isType/setType)
{ _type = "if"; condition = …; content = …; }   # what mkIf returns (real convention)
{ type = "derivation"; drvPath = …; outPath = …; }  # what derivation returns (real, thesis rule IMPORT')
```

Code dispatches on these strings at run time (`isType "option" opt`). The module system's `attrTag` gives a checked sum type, but only for option values ([modules](modules.md#tagged-unions-arrived-late)). There are no string or number literal types; `types.enum [ "A" "B" ]` is a runtime check.

## 5. No generics or type classes: protocols by attribute name

Polymorphism is duck typing on reserved attribute names:

| Attribute | Effect |
| --- | --- |
| `__functor = self: x: …` | The set can be called like a function, receiving itself first |
| `__toString = self: …` | The set can be interpolated into a string |
| `outPath = "/nix/store/…"` | The set interpolates as that path (derivations, flake inputs) |
| `type = "derivation"` | Tools treat it as a package |

**(real, "Language Constructs")**

```nix
let add = { __functor = self: x: x + self.x; };
    inc = add // { x = 1; };
in inc 1   # 2
```

The manual notes this "can be used to attach metadata to a function without the caller needing to treat it specially, or to implement a form of object-oriented programming". `callPackage` and `makeOverridable` use it to attach `.override` to packages.

## 6. Dependent and refinement types: absent

There are none. Their jobs are done three ways:

| Need | Nix mechanism | When checked |
| --- | --- | --- |
| Precondition on arguments | `assert e1; e2` | When the body is forced |
| "This option is a port" | Option type `types.port` (`ints.u16`) | When the option is merged |
| Cross-field invariant | Module `assertions = [ { assertion; message; } ]` | When the system is built |
| Value in a range | `types.ints.between 1 10`, `types.addCheck` | When merged |

**(real, "Assertions")** shows the style the thesis-era Subversion package used:

```nix
assert localServer -> db4 != null;
assert httpServer -> httpd != null && httpd.expat == expat;
assert sslSupport -> openssl != null && (httpServer -> httpd.openssl == openssl);
```

These read like refinement types over a function's parameters (`sslSupport -> openssl != null` is a dependent condition on two arguments). A dependently typed language could state them in the signature and discharge them statically.

## 7. Ownership, linearity: none

All values are immutable and garbage collected; there is no notion of ownership, uniqueness or linearity in the language. The store has its own form of immutability and sharing ([store](store.md#2-store-objects-store-paths-references)). See [memory](memory.md).

## 8. Soundness and known holes

With no static types there is no type soundness to state. The useful question is which behaviours break purity or determinism.

### Equality is partly by identity

Functions are never equal, except when compared inside a container where pointer equality short-circuits. **(real, "Operators")**

> Comparison of distinct functions returns `false`, but identical functions may be subject to value identity optimization. [...] it makes a function equal to itself when the comparison is made in a list or attribute set, in contradiction to a simple direct comparison.

```nix
let f = x: x; in f == f            # false (sketch, follows the manual's rule)
let f = x: x; in [ f ] == [ f ]    # true  (sketch)
let x = { x = x; }; in x == x      # true  (real) cyclic structures compare by identity
```

The manual calls the benefit "disputable"; it is observable identity in a language that otherwise has none.

### Evaluation order is unspecified

"The order in which expressions are evaluated is generally unspecified, because it does not affect successful evaluation outcomes." It does affect *which* error you see and the order of `builtins.trace` output. `tryEval` catches `throw` and `assert` but deliberately not `abort` or type errors, and "intentionally does not return the error message, because that risks bringing non-determinism into the evaluation result".

### Implementation behaviour is the specification

There is no language standard. The Snix project, writing a second evaluator, lists behaviours it considers accidental. **(real, snix `docs/components/eval/language-issues.md`)**

> In the absence of a language standard, what Nix (the language) is, is prescribed by the behavior of the C++ Nix implementation.

Listed issues include "Behaviour of nested attribute sets depends on definition order" (NixOS/nix#7111), "Partially constructed attribute sets are observable during dynamic attr names construction" (#7012), and `builtins.foldl'` not forcing its initial accumulator. Lix 2.96 also diverged deliberately: it allows `let` and interpolation in flake `inputs` and warns that "other Nix implementations may no longer be able to evaluate Flakes that were written using Lix". Three implementations (Nix, Lix, Snix) now negotiate the language through shared test suites, not a spec.

### Impurities in a "pure" language

Outside pure-evaluation mode, `builtins.currentTime`, `getEnv`, `currentSystem`, `nixPath`, unhashed fetchers and absolute paths make results depend on the machine. Pure mode (the default for flakes) disables them. See [effects](effects.md#2-the-few-impurities).

## 9. Typing efforts

The authors said in 2010 that dynamic typing was not a deliberate choice. **(real, NixOS JFP §6.4)**

> The Nix expression language is dynamically typed. In contrast to the choice of evaluation strategy, the decision for dynamic typing was less conscious, and mainly motivated by keeping the language design simple.

> we are also investigating how to extend the Nix expression language with a type system. In the long term, we do not just want to check as much as possible of the current structural type system statically, but also introduce user-defined datatypes [...] we believe that a suitable type system can be an asset to end users, as (graphical) user interfaces for system configuration management could be derived from the types.

The same section warns that existing code "depend[s] on run-time type analysis and meta-programming techniques [...] (and will also make adding such a system at a later stage harder)". Sixteen years later Nix has not gained a type system. What happened instead:

| Effort | What it checks | Status (2026-12) |
| --- | --- | --- |
| Module system option types | Runtime type and merge checks on configuration | Everywhere in NixOS ([modules](modules.md)) |
| Nickel | Gradual static types with row polymorphism, plus contracts | 1.18.0 (2026-09-19); a separate language, not Nix |
| `lib.types` descriptions in documentation and language servers | Option docs and completion from option declarations | Tools exist; not verified for this page |
| Determinate Nix, Lix, Snix | No type system announced | — |

Nickel's row types are the clearest picture of what Nix's records would need. **(real, Nickel manual, "Typing")**

```nickel
let add_total : forall a b. { total : Number; a } -> { total : Number; b } -> Number
  = fun r1 r2 => r1.total + r2.total
```

### Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Track build/deploy dependencies in values, like string context, but in types | A value that mentions a deploy-time artefact says so in its type; the compiler collects inputs and IAM | Needs a staged type system; Nix shows the runtime version works at scale |
| Paths as their own type that lift files into a store | Source files become content-addressed inputs automatically | Implicit copying surprises users (Nix 2.35 made copying lazier for this reason) |
| Set patterns with defaults as the function signature | Named, optional parameters; reflection gives dependency injection | Without types, missing arguments fail late |
| A language standard and shared test suite from day one | Second implementations do not fork behaviour | Upfront work; Nix learned this after 20 years |

## Sources

Nix manual (clone of https://github.com/NixOS/nix at `2984107c`, 2026-12-20), `doc/manual/source/language/`: `index.md`, `types.md`, `syntax.md`, `operators.md`, `evaluation.md`, `string-context.md`, `string-interpolation.md`, `scope.md`, `derivations.md` (all read in full); `src/libexpr/primops.cc` doc strings for `typeOf`, `functionArgs`, `tryEval`; release notes 2.34 (lints).

Lix 2.96 release notes, https://lix.systems/blog/2026-10-13-lix-2.96-release/ (via fetch summary): `floor`/`ceil`, flake `inputs` divergence.

Snix, clone of https://git.snix.dev/snix/snix at `a05e4a25` (2026-12-16): `web/content/docs/components/eval/language-issues.md`.

Dolstra, Löh, Pierron, *NixOS: A Purely Functional Linux Distribution*, JFP 2010, §6.4 (types), read in full: https://edolstra.github.io/pubs/nixos-jfp-final.pdf

Dolstra, PhD thesis (2006), §4.3 rule IMPORT' (derivations as sets with `type = "derivation"`): https://edolstra.github.io/pubs/phd-thesis.pdf

Nickel manual (clone at `ad5669bf`): `typing.md` (row polymorphism), `correctness.md`.

Nixpkgs `lib/types.nix` (`isType`, `setType`, `_type` convention).
