# Nix: metaprogramming

Nix has no macros, no quotation, no syntax objects and no compile-time phase separate from evaluation. Its metaprogramming is ordinary programming over attribute sets, made powerful by three things: **laziness** (a set can refer to its own final value), **reflection on values** (`attrNames`, `typeOf`, `functionArgs`, `unsafeGetAttrPos`), and **strings that carry dependencies** (interpolating a package into a shell script both prints its path and records it as an input). From these, Nixpkgs builds its own object system: `lib.fix` and **overlays** give late binding through a fixed point, `callPackage` wires dependencies by reading a function's parameter names, and `.override`/`.overrideAttrs` re-run a package with changed inputs. Code generation is string generation: Nix writes shell, systemd units and config files as text, and can import Nix it generated in a build (import from derivation). Guix, its Scheme sibling, replaces that string generation with **G-expressions**, a quotation mechanism for code that runs in the build stage, which is the most directly relevant prior art for a typed three-stage language. The page ends with a scorecard against the six goals.

Back to [overview](overview.md).

Snippets are labelled **(real)** (copied or lightly abridged from a cited source) or **(sketch)** (written for this page, not run).

## 1. Type-level computation: none

There are no types to compute with. The nearest thing is computing **option types** as values in the module system, for example `types.attrsOf (types.submodule …)` assembled by functions, then used at evaluation time to check and merge ([modules](modules.md#3-option-types-are-runtime-merge-rules)).

## 2. Derived structural types: by functions over sets

Structural derivation (a type computed from another type) has no static form, but the runtime equivalents are everywhere because sets are reflectable data.

```nix
builtins.mapAttrs (name: value: value + 1) { a = 1; b = 2; }   # (sketch) { a = 2; b = 3; }
builtins.attrNames { b = 1; a = 2; }                           # (sketch) [ "a" "b" ] (sorted)
builtins.intersectAttrs (builtins.functionArgs f) pkgs         # (real fragment, callPackage)
lib.mapAttrsToList, lib.filterAttrs, lib.recursiveUpdate       # (real, Nixpkgs lib names)
```

Generating NixOS options from a schema is common: `settings` options with `freeformType = (pkgs.formats.json {}).type` derive a typed option from a data format's description. The module system also derives documentation (the NixOS options manual) from option declarations. Nothing checks these derivations before evaluation.

## 3. Late binding: `fix`, overlays, overrides

### Overlays: late binding through a fixed point

Nixpkgs is a function from its own final value to a set of packages, tied with `fix`. **(real, `lib/fixed-points.nix` doc comment)**

```nix
fix = f: let self = f self; in self;

f = final: { a = 1; b = final.a + 2; };
fix f
=> { a = 1; b = 3; }
```

An **overlay** is `final: prev: { … }`: `prev` is the set so far, `final` is the set after *all* overlays. **(real, same file)**

```nix
overlay = final: prev: {
  a = prev.a + 10;          # modify the previous value
  c = final.a + final.b;    # extend, depending on final values
};
fix (extends overlay f)
=> { a = 11; b = 13; c = 24; }
```

`b` was defined before the overlay as `final.a + 2`, yet it sees the overlaid `a = 11`. That is **late binding** (a reference resolved against the final object, not the one in scope when it was written), the same thing a class hierarchy gets from virtual methods. A real overlay replaces one dependency for every package that uses it. **(real, Nixpkgs manual "Overlays")**

```nix
final: prev:
{
  boost = prev.boost.override { python = final.python3; };
  rr = prev.callPackage ./pkgs/rr { stdenv = final.stdenv_32bit; };
}
```

The manual states the cost: further overlays added with `pkgs.extend` "recompute the Nixpkgs fixpoint, which is somewhat expensive to do".

### `callPackage`: reflection on function arguments

A package is a function whose set pattern lists its dependencies. `callPackage` reads that pattern with `builtins.functionArgs` and fills it from the package set. **(real, `lib/customisation.nix`, abridged)**

```nix
callPackageWith = autoArgs: fn: args:
  let
    f = if isFunction fn then fn else import fn;
    fargs = functionArgs f;
    allArgs = intersectAttrs fargs autoArgs // args;
    unpassedArgs = removeAttrs fargs (attrNames allArgs);
  in
  if unpassedArgs == { } || all (value: value) (attrValues unpassedArgs) then
    makeOverridable f allArgs
  else
    abort (makeErrorMessage autoArgs fn args fargs unpassedArgs);
```

The parameter list is the dependency declaration. **(sketch)**, the shape of a Nixpkgs package:

```nix
{ lib, stdenv, fetchurl, openssl, zlib }:
stdenv.mkDerivation { pname = "foo"; version = "1.0"; buildInputs = [ openssl zlib ]; /* … */ }
```

The error for a missing argument suggests near names (real template):

```
lib.customisation.callPackageWith: Function called without required argument "${arg}" at ${loc'}, did you mean "openssl"?
```

It uses `abort`, not `throw`, so that `tryEval`-based tools cannot hide it: "This needs to be an abort so it can't be caught with `builtins.tryEval`, which is used by nix-env and ofborg to filter out packages that don't evaluate."

This is **dependency injection by parameter name**, implemented with reflection, the same pattern Alchemy implements with Effect's `R` channel and Layers ([typescript-effect effects](../typescript-effect/effects.md#6-layers)), but without types: a misspelled parameter is a runtime abort.

### `override` and `overrideAttrs`

`makeOverridable` attaches `.override` (call again with changed function arguments) and the derivation layer gives `.overrideAttrs` (change the attribute set passed to `mkDerivation`, with access to the old one). Both rely on `__functor`-style metadata on values ([type-system](type-system.md#5-no-generics-or-type-classes-protocols-by-attribute-name)).

```nix
pkgs.hello.override { stdenv = pkgs.clangStdenv; }                       # (sketch)
pkgs.hello.overrideAttrs (old: { patches = old.patches or [] ++ [ ./fix.patch ]; })  # (sketch)
```

## 4. Compile-time execution

There is one phase, evaluation, and it is the compile time of the build plan. Everything a Zig `comptime` block would do is just evaluation. The interesting case is evaluation that needs a *build* first.

### Import from derivation

Reading a file produced by a derivation during evaluation pauses evaluation, builds, and resumes. **(real, Nix manual "Import From Derivation")**

```nix
let
  drv = derivation {
    name = "hello";
    builder = "/bin/sh";
    args = [ "-c" "echo -n hello > $out" ];
    system = builtins.currentSystem;
  };
in "${builtins.readFile drv} world"
```

This is how Nix generates Nix: a build runs a tool (a Cabal or Cargo lockfile converter) that outputs a `.nix` file, and `import` reads it. It is powerful and disliked: the evaluator "only finds store paths to read from one at a time", builds serialise, and Hydra and Nixpkgs CI forbid it (`allow-import-from-derivation = false`). See [effects](effects.md#import-from-derivation-mixing-two-stages).

### Dynamic derivations

The experimental alternative keeps evaluation pure and moves the generation into the store: a derivation outputs a `.drv`, and another derivation depends on its output via `builtins.outputOf`. **(real, RFC 92)**

```nix
{ pkgs, drv }:
pkgs.runCommand "example" {} ''
  ls ${builtins.outputOf drv.out "out"} > $out
''
```

The language only produces a placeholder string with output context; the store resolves it later. That is a **staged** reference: a name for a value from a later stage, carried as data.

## 5. Macros, quoting, staging

Nix has no macros or quotes. Code for later stages is **strings**, assembled by interpolation, with dependencies tracked by [string context](type-system.md#strings-carry-dependencies-string-context). **(real, NixOS manual locate module, abridged)**

```nix
script = ''
  mkdir -p $(dirname ${toString cfg.output})
  exec updatedb \
    --localuser=${cfg.localuser} \
    ${optionalString (!cfg.includeStore) "--prunepaths='/nix/store'"} \
    --output=${toString cfg.output} ${concatStringsSep " " cfg.extraFlags}
'';
```

Three languages meet in that string: Nix (evaluated now), Bash (run at activation), and systemd's own escaping. The NixOS manual has a section on escaping because the string has no structure: "By default systemd performs substitution on `%<char>` specifiers [...] All of these must be escaped to avoid unexpected substitution". Nix's `''${…}` escapes `${` for Bash. Nothing checks that the generated Bash parses.

### Guix G-expressions: quoted build code

Guix (GNU's functional package manager, same store model, in Guile Scheme) calls the two stages **strata**: host code that defines packages and build code that runs in the sandbox. It quotes build code with `#~` and splices host values with `#$`. **(real, Guix manual 8.12 "G-Expressions")**

```scheme
(define build-exp
  #~(begin
      (mkdir #$output)
      (chdir #$output)
      (symlink (string-append #$coreutils "/bin/ls")
               "list-files")))

(gexp->derivation "the-thing" build-exp)
```

What the splice does, in the manual's words:

> When a high-level object such as a package or derivation is unquoted inside a gexp, the result is as if its output file name had been introduced. Gexps carry information about the packages or derivations they refer to, and these dependencies are automatically added as inputs to the build processes that use them.

So a gexp is a **quote whose splices are tracked**, exactly Nix's string context, but over code instead of text. Further features map onto a staged language:

| Gexp feature | Meaning | Staging analogue |
| --- | --- | --- |
| `#~exp` | Quote build-stratum code | Quote `'{…}` |
| `#$obj` | Splice a host value; a package becomes its output path and an input | Splice `${…}` with dependency tracking |
| `#$output` | The output path of the derivation being defined | A reference to "my own result" |
| `#+obj` | Splice the **native** build of `obj` when cross-compiling | Stage-and-platform-indexed splice |
| `with-imported-modules` | Ship these host modules into the build stratum | Closure conversion: carry code the quote needs |
| `lower-object` / gexp compilers | Turn high-level objects into derivations or store items | A type class "can be spliced" |
| `gexp->approximate-sexp` | Inspect a gexp as an S-expression; lowerable objects replaced by `(*approximate*)` | Runtime code reflection, lossy |

The footnote names the lineage. **(real)**

> The term stratum in this context was coined by Manuel Serrano et al. in the context of their work on Hop. Oleg Kiselyov, who has written insightful essays and code on this topic, refers to this kind of code generation as staging.

`file-append` shows that the splice can compute a value *at host time* instead of emitting code to compute it at build time. **(real)**

```scheme
(gexp->script "run-uname"
              #~(system* #$(file-append coreutils "/bin/uname")))
;; vs.
(gexp->script "run-uname"
              #~(system* (string-append #$coreutils "/bin/uname")))
```

"in the `file-append` case, the resulting script contains the absolute file name as a string, whereas in the second case, the resulting script contains a `(string-append …)` expression to construct the file name at run time." That is the classic staging decision (compute now or emit code that computes later), made explicit by which side of the quote the call sits on.

Gexps are untyped (Scheme), and a gexp body is not checked until the build runs it. Compared with Alchemy's three stages ([design §8.1](../../design.md#81-three-stages)), Guix has two strata (host = evaluation/deploy, build); the third, run time of the deployed program, is again just code inside the build output. Guix services use the same gexps for activation and Shepherd service definitions.

## 6. Runtime type and code reflection

Everything is reflectable during evaluation, and nothing survives evaluation.

| Reflection | Available | Notes |
| --- | --- | --- |
| Type of a value | `builtins.typeOf`, `isAttrs`, `isFunction`, … | Strict in the argument (forces it to WHNF) |
| Keys of a set | `attrNames`, `hasAttr`, `?` | Sorted names |
| Function parameters | `functionArgs` | Only set patterns; `x: …` gives `{ }` |
| Source location | `unsafeGetAttrPos "a" set` | Used for error messages; "unsafe" because it depends on parse positions |
| String dependencies | `getContext`, `hasContext` | Store paths behind a string |
| Function body / syntax | None | Lambdas are opaque; no quote, no `Expr` value |
| Laziness state | None in the language | The C API exposes thunks; Nix 2.34 added `NIX_TYPE_FAILED` for failed thunks |

At "run time" in the deployment sense (a program in the store executing), there is no Nix: the output is files. Reflection on a deployed program is reflection on the store: `nix path-info -r`, `nix why-depends`, `nix-store --query --referrers`, and the `.drv` that built it (kept by `keep-derivations`). That is code reflection on the *build plan*, available forever by hash.

## 7. DSLs

Nix's DSL story is library functions returning sets, plus string generation for other languages:

| DSL | Built from |
| --- | --- |
| `stdenv.mkDerivation` phases | Set of shell strings (`buildPhase`, `installPhase`) run by a Bash setup script |
| NixOS modules | `evalModules` ([modules](modules.md)) |
| `pkgs.formats.{json,yaml,toml,ini}` | Typed option + generator to file |
| `lib.generators.toINI`, `toKeyValue`, … | Set → text |
| NixOS tests | Module with `nodes` and a Python `testScript` string ([verification](verification.md#2-nixos-vm-tests)) |
| Terranix | Module system → Terraform JSON |

## 8. Scorecard

Against the six goals: dependent types, mapped types, runtime type reflection, runtime code reflection, literal types, derived structural types.

| Goal | Nix | Why |
| --- | --- | --- |
| Dependent types | None | No static types. `assert` and module `assertions` express dependent conditions, checked during evaluation |
| Mapped types | None statically; strong at run time | `mapAttrs`, `functionArgs`, overlays transform sets freely; option types are computed values. Nothing is checked before evaluation |
| Runtime type reflection | Partial | `typeOf`, `attrNames`, `functionArgs`, `getContext` during evaluation; no types to reflect beyond the ten kinds, and nothing after evaluation |
| Runtime code reflection | None in the language | Functions are opaque. Strong for the *build plan*: every output's `.drv` and reference graph is queryable by hash. Guix gexps are inspectable S-expressions (lossy) |
| Literal types | None | `types.enum` is a runtime check |
| Derived structural types | Partial, dynamic | Option types derived from formats, docs derived from options, `callPackage` derived from parameter lists, all at evaluation time |

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Late binding through an explicit fixed point (`final`/`prev`) as the override mechanism | Global replacement of a dependency without editing callers; no inheritance | Recomputing the fixed point; `final` vs `prev` mistakes cause infinite recursion |
| Parameter-list dependency injection, but typed | `callPackage` ergonomics with compile-time "missing argument" errors | Needs a typed record of available services (Effect's `R`) |
| Quotes with tracked splices for later-stage code (Guix gexps) | Build/deploy/runtime code with automatic input and permission collection; no string escaping | Hygiene and typing of quotes across stages must be designed |
| Explicit "compute now vs emit code" splices (`file-append`) | Users control what runs at deploy vs run time | One more concept per splice |
| A typed placeholder for later-stage values (deriving paths, `outputOf`) | Deploy-time identities usable in earlier stages without IFD | Resolution order and termination (dynamic derivations may not terminate) |

## Sources

- Nix manual (clone at `2984107c`): `language/import-from-derivation.md`, `language/string-context.md`, `language/syntax.md` (`__functor`), `store/derivation/index.md` (dynamic derivations); `src/libexpr/primops.cc` doc strings for `functionArgs`, `unsafeGetAttrPos`, `tryEval`, `genericClosure`
- Nixpkgs (`master` at `dbdebca8`): `lib/fixed-points.nix` (`fix`, `extends`, doc examples), `lib/customisation.nix` (`callPackageWith`, error message, `abort` rationale), `doc/using/overlays.chapter.md` (read in full), `doc/using/overrides.chapter.md` (skimmed), `nixos/doc/manual/development/writing-modules.chapter.md` (locate module, escaping)
- RFC 92 (plan dynamism), https://github.com/NixOS/rfcs/blob/master/rfcs/0092-plan-dynamism.md: `outputOf` example
- GNU Guix Reference Manual, version 1.5.0 page "8.12 G-Expressions", https://guix.gnu.org/manual/en/html_node/G_002dExpressions.html (read in full): every Guix snippet and quote
- Guix 1.5.0 release (2026-01-23): https://guix.gnu.org/blog/2026/gnu-guix-1.5.0-released/ (via search summary)
- Terranix, https://terranix.org/
