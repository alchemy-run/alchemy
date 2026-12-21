# PureScript: runtime, compilation, targets, interop

PureScript compiles to readable ES modules with no runtime system: types are erased, type classes become dictionary arguments, functions are curried one-argument JavaScript functions, records are plain objects, newtypes vanish, and `Effect` is a zero-argument function. The compiler (`purs`, written in Haskell) emits a documented intermediate representation, **CoreFn**, as JSON, and every other backend (an optimising ES backend, Erlang, Chez Scheme, Lua, Go/C++) consumes it. The JavaScript FFI is a sibling `.js` file per module with no checking beyond "the export exists". There is no closure serialisation and no official TypeScript interop. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source and **(sketch)** when written for this page and not compiled. Nothing was compiled or benchmarked; performance claims are quoted from their sources.

---

## 1. Targets at a glance

| Target | Tool | Status as of 2026-12-20 | Source |
| --- | --- | --- | --- |
| JavaScript (ES modules) | `purs compile` (built in) | the default and only first-party target; 0.15.17 | compiler |
| Optimised JavaScript | `purs-backend-es` (Arista Networks) | 1.4.3, published 2025-01-25 | npm, README |
| Erlang / BEAM | `purerl` (0.0.22 ↔ purs 0.15.14), and the newer `purescript-backend-erl` | purerl's README now recommends backend-erl for production | purerl README |
| Chez Scheme | `purescm` | npm versions published through 2026-03 | npm |
| Lua | `purescript-lua` | "Alpha", tracks 0.15.14 | documentation "Alternate backends" |
| Go / C++11 | `purescript-native` | tracks 0.14.x | same |
| C (Clang), Nix, Python, Kotlin, Swift, Clojure, Datalog | various | stale or unknown | same |
| Wasm, LLVM | none maintained | — | — |

## 2. Pipeline and IRs

The compiler parses into a concrete syntax tree (CST, kept separately so tools such as the formatter and IDE can reuse it), desugars to an AST, type-checks, lowers to CoreFn, then to CoreImp (a simplified imperative JavaScript AST), optimises, and prints.

```text
.purs ─parse→ CST ─desugar→ AST ─typecheck→ AST ─→ CoreFn ─→ CoreImp ─optimise→ JS
                                                    │
                                                    └─ --codegen corefn → corefn.json → alternate backends
```

**CoreFn** is an untyped lambda calculus with literals, constructors, record access and update, `case` and `let`. Its whole expression type **(real, compiler `src/Language/PureScript/CoreFn/Expr.hs`)**:

```haskell
data Expr a
  = Literal a (Literal (Expr a))
  | Constructor a (ProperName 'TypeName) (ProperName 'ConstructorName) [Ident]
  | Accessor a PSString (Expr a)
  | ObjectUpdate a (Expr a) (Maybe [PSString]) [(PSString, Expr a)]   -- fields to copy, if known
  | Abs a Ident (Expr a)
  | App a (Expr a) (Expr a)
  | Var a (Qualified Ident)
  | Case a [Expr a] [CaseAlternative a]
  | Let a [Bind a] (Expr a)
```

There is no effect node, no type node, and no dictionary node: by CoreFn, type classes are already ordinary records and functions. CoreFn is part of the compiler's semantic-versioning surface: "Since `CoreFn` is considered part of PureScript-the-application, a breaking change to that format is reflected in the project version" (`VERSIONING_POLICY.md`). The compiler as a Haskell *library* is explicitly unstable.

The JS backend's optimiser passes, from the module header **(real, `src/Language/PureScript/CoreImp/Optimizer.hs`)**:

```haskell
-- The following optimizations are supported:
--  * Collapsing nested blocks
--  * Tail call elimination
--  * Inlining of (>>=) and ret for the Eff monad
--  * Removal of unnecessary thunks
--  * Eta conversion
--  * Inlining variables
--  * Inline Prelude.($), Prelude.(#), Prelude.(++), Prelude.(!!)
--  * Inlining primitive JavaScript operators
```

The driver runs `magicDoEffect`, `magicDoEff`, `magicDoST`, `inlineST` and `tco` until a fixed point. These are syntactic rewrites on CoreImp; `purs-backend-optimizer`'s README describes them as "naive syntactic rewrites in the JavaScript specific backend" that leave "a lot on the table" ([§7](#7-purs-backend-es-the-optimising-backend)).

## 3. Type classes are dictionaries

A constrained function takes one extra leading argument per constraint: a **dictionary**, a record of the instance's methods. **(real, PureScript by Example ch. 10)**

```purescript
shout :: forall a. Show a => a -> String
shout a = show a <> "!!!"
```

```javascript
var shout = function (dict) {
    return function (a) {
        return show(dict)(a) + "!!!";
    };
};
// called from JavaScript:  shout(showNumber)(42);
```

Dictionary passing is why constraints were banned from `foreign import` in 0.15.0: "By including them in the above FFI, one can depend on their representation. Since the representation can change without notice, this may silently break code" (0.15.0 changelog). Type-level programming (`RowToList`, `IsSymbol`) also compiles to dictionaries, often nested ones built at each call; only an inliner removes them ([metaprogramming §5](metaprogramming.md#5-what-the-generated-code-looks-like)).

## 4. Data representation

Each value's JavaScript shape follows from its type, so FFI authors can rely on it ([type-system §1](type-system.md#1-values-and-data)). ADT constructors are JavaScript classes in `purs` output. **(real, book ch. 10)**

```purescript
data ZeroOrOne a = Zero | One a
```

```javascript
function One(value0) {
    this.value0 = value0;
};
One.create = function (value0) {
    return new One(value0);
};
function Zero() {
};
Zero.value = new Zero();
```

Matching is `instanceof`. `purs-backend-es` uses plain objects with string tags (integer tags behind `--int-tags`), "significantly faster to dispatch" (its README). **(real, `purs-backend-es` snapshot `Snapshot.CaseSum.js`)**

```javascript
const $SumType = (tag, _1) => ({tag, _1});
const L = value0 => $SumType("L", value0);
const R = value0 => $SumType("R", value0);
const test1 = v => {
  if (v.tag === "L") {
    if (v._1 === 1) { return "1"; }
    if (v._1 === 2) { return "2"; }
    return "3";
  }
  if (v.tag === "R") { return "4"; }
  $runtime.fail();
};
```

Newtypes are erased ("a value of type `Percentage` is just a JavaScript number at runtime"). A `Variant` is `{ type: "label", value: payload }` ([metaprogramming §2.10](metaprogramming.md#210-open-unions-variant)).

**Records are copied on update.** A closed-row update is compiled to an object literal (0.12.0, moved to the JS printer in 0.15.12 so CoreFn consumers can do the same). An update on an open row, where the compiler does not know all labels, becomes a `for … in` copy loop. **(real, compiler `CodeGen/JS.hs` `extendObj`, abridged)**

```haskell
  -- Shallow copy an object.
  extendObj obj sts = do
    ...
      copy = AST.ForIn Nothing key jsEvaluatedObj $ AST.Block Nothing [AST.IfElse Nothing cond assign Nothing]
      cond = AST.App Nothing (accessorString "call" (accessorString "hasOwnProperty" (AST.ObjectLiteral Nothing []))) [jsEvaluatedObj, jsKey]
```

`Record.set`/`insert`/`delete` copy the same way in their FFI (`purescript-prelude` `Record/Unsafe.js`); `Record.Builder` copies once and then mutates in place, "safe because intermediate states can't be observed" ([memory](memory.md#5-aliasing-sharing-and-mutation)).

## 5. Functions, currying and its cost

Every PureScript function has one argument; a two-argument function is a function returning a function, and a call `f a b` is `f(a)(b)`. The book states the trade-off: currying "allows us to partially apply functions, and to give type class instances for function types – but it comes with a performance penalty". The escape is `Fn0`…`Fn10` and `EffectFn1`…`EffectFn10`, types for uncurried JavaScript functions; saturated `mkFnN`/`runFnN` calls are inlined. **(real, book ch. 10)**

```javascript
var uncurriedAdd = function (n, m) {
  return m + n | 0;
};
var uncurriedSum = uncurriedAdd(3, 10);

// versus the curried form:
var curriedAdd = function (n) {
  return function (m) {
    return m + n | 0;
  };
};
var curriedSum = curriedAdd(3)(10);
```

The inliner only fires when calls are fully applied, so the FFI guide asks for eta-expanded definitions: `joinPath start end = runFn2 joinPathImpl start end`, "recommended to avoid point-free style" (FFI Tips).

## 6. Evaluation strategy

PureScript is strict, call-by-value, matching JavaScript: "Keeping strict evaluation also means there is no need for a runtime system or overly complicated JavaScript output" (Differences from Haskell). Consequences:

| Consequence | Detail | Source |
| --- | --- | --- |
| Stack depth | non-tail recursion can overflow the JS stack; self tail calls become loops (TCO) | optimiser; FFI tips |
| Monadic stack safety | `MonadRec`/`tailRecM` for loops in monads that are not stack-safe; `Aff` is stack-safe per fiber, `Effect` is not | `run` README, `Aff.purs` |
| Point-free recursion | `show = genericShow` on a recursive type overflows; eta-expand | deriving guide |
| Recursive bindings | since 0.15.0, recursive top-level/let binding groups are initialised lazily; demanding one during its own initialisation throws `ReferenceError` instead of yielding `undefined` | 0.15.0 changelog |
| Laziness | opt-in via `Data.Lazy` / `Unit ->` thunks | libraries |

The lazy-initialisation rule is specified for every backend, with a reference implementation backends must match. **(real, 0.15.0 changelog)**

```javascript
function (name, moduleName, init) {
    var state = 0;
    var val;
    return function (lineNumber) {
        if (state === 2) return val;
        if (state === 1) throw new ReferenceError(name + " was needed before it finished initializing (module " + moduleName + ", line " + lineNumber + ")", moduleName, lineNumber);
        state = 1;
        val = init();
        state = 2;
        return val;
    };
};
```

## 7. `purs-backend-es`: the optimising backend

`purescript-backend-optimizer` reads CoreFn, runs "a more aggressive inlining pipeline (subsuming existing optimizations) that is backend agnostic", and ships an ES code generator. Its stated differences from `purs`: arrow functions and `const`/`let`; plain-object data encoding; newtypes over `Effect`/`ST` optimised; TCO in more cases including mutually recursive groups; optimised pattern matching. Its claimed results **(quoted, README)**:

> Code size and performance improvement varies by usecase, but we've generally observed:
> * 25-35% improvement in runtime.
> * 20-25% improvement in minified bundle size.
> * 15-20% improvement in minified+gzip bundle size.

No benchmark suite or methodology is published with those numbers; treat them as the authors' observation. Snapshot tests show what the inliner does to `Effect` loops. **(real, snapshot `Snapshot.EffectLoops01.js`)**

```javascript
const test4 = arr => () => {
  for (const a of arr) {
    if (a < 10) {
      $mEffect$dConsole.log($mData$dShow.showIntImpl(a))();
    } else {
      $mEffect$dConsole.log("wat")();
    }
  }
};
```

Inlining is steered by **directives** in module-header comments or a directives file: `default`, `never`, `always`, `arity=n`, e.g. `-- @inline export myAdd arity=2`. The optimiser's semantics are explicit about what it assumes: "We make decisions on what to keep or discard using Fast and Loose Reasoning, assuming that CoreFn is *pure* and *total*. … non-totality is considered *undefined behavior*", and evaluation order is likewise unspecified apart from preserving sharing under call-by-value (README "Semantics"). Optimisation "and code-generation are currently not incremental", so the README recommends it for production builds only.

## 8. Alternative backends

Every alternative backend consumes CoreFn JSON (`purs compile --codegen corefn`) and supplies its own FFI files for the core libraries; Spago selects one with `workspace.backend.cmd` (e.g. `purerl`). The registry spec says package metadata for non-JavaScript backends "is not yet implemented" (`registry-dev` SPEC §7), so backend-specific FFI lives in separate package sets (purerl hosts ports in its own organisation).

| Backend | What changes |
| --- | --- |
| Erlang (`purerl`, `backend-erl`) | BEAM terms instead of objects; processes and OTP through bindings; purerl's README: "the generated code is sub-par compared to the newer purescript-backend-erl" |
| Chez Scheme (`purescm`) | native code through Chez; FFI in Scheme |
| Go/C++ (`purescript-native`) | "all applicable tests in `purescript/tests/purs/passing` are passing" at 0.14.x |

The language semantics that every backend must reproduce are mostly implicit (no spec); the 0.15.0 laziness rule above is one of the few written down for backend authors.

## 9. ES modules and bundling

0.15.0 (2022) switched output and FFI from CommonJS to ES modules, removed the built-in bundler (`purs bundle`), annotated FFI exports `/* #__PURE__ */` for dead-code elimination, and moved bundling to `esbuild` (via `spago bundle`). The migration guide's size comparison on the Halogen template **(quoted, 0.15 migration guide)**:

| Bundler | Size |
| --- | --- |
| v0.14 with `purs bundle` | 259Kb |
| v0.14 with `purs-bundle` and `esbuild` | 110Kb |
| v0.15 with `esbuild` | 82Kb |

Output is one directory per module (`output/Data.Maybe/index.js` + `foreign.js`), importable directly from JavaScript. **(real, 0.15 migration guide)**

```javascript
// output/Main/index.js
var main = /* @__PURE__ */ function() {
  return log("\u{1F35D}");
}();
```

## 10. FFI with JavaScript

### 10.1 Foreign modules

A module `src/Math.purs` with `foreign import` declarations is paired with `src/Math.js`; the compiler checks that each imported name is exported, and nothing else. **(real, language reference "FFI")**

```purescript
module Math where
foreign import pow :: Number -> Number -> Number
```

```javascript
export function pow(x) {
  return function(y) {
    return Math.pow(x,y);
  };
};
```

"The compiler cannot check that values defined in the FFI have the correct runtime representation based on the type they are given: it is your responsibility to ensure that, if you have declared that a value you imported is an `Int`, this value is actually an `Int`" (same page). Since 0.15.0, if the JS parser cannot parse an FFI file the compiler no longer errors, and the plan stated there is to remove the parser "in `v0.16.x`" (changelog).

### 10.2 Abstract foreign types

`foreign import data` declares a type with no constructors, at any kind, for JavaScript values. **(real, language reference "FFI")**

```purescript
foreign import data DOMElement :: Type
foreign import data MyRow :: Row Symbol
```

Its parameters get the *nominal* role by default (nothing is known about the representation); a `type role` annotation can relax it ([type-system §7.4](type-system.md#74-coercible-and-roles)).

### 10.3 Effects and uncurried functions

Effectful JavaScript is imported as `Effect a` (a thunk) or as `EffectFn2 a b c` for a multi-argument function that runs immediately; `Data.Function.Uncurried` gives `Fn2` for pure ones. **(real, `purescript-effect` `Effect/Uncurried.purs` doc comment)**

```purescript
-- In the PureScript file:
foreign import logMessageImpl :: EffectFn2 String String Unit

logMessage :: String -> String -> Effect Unit
logMessage = runEffectFn2 logMessageImpl
```

```javascript
// In the FFI file:
exports.logMessageImpl = logMessage
```

The guides recommend passing PureScript constructors and class methods *into* foreign functions as arguments rather than referencing generated code from JS, so codegen changes and dead-code elimination do not break them. **(real, FFI Tips)**

```purescript
foreign import doSomethingImpl :: forall a. Fn4 (a -> Maybe a) (Maybe a) (a -> Boolean) a (Maybe a)

doSomething :: forall a. (a -> Boolean) -> a -> Maybe a
doSomething fn x = runFn4 doSomethingImpl Just Nothing fn x
```

### 10.4 `null`, `undefined` and untrusted data

Ordinary PureScript types never contain `null`/`undefined`. `Data.Nullable` (`Nullable a`) models a nullable JS value and converts to `Maybe`; `Foreign` is the type of untrusted data, decoded by `purescript-foreign` or `simple-json`. **(real, `purescript-nullable` `src/Data/Nullable.js`)**

```javascript
const nullImpl = null;
export { nullImpl as null };

export function nullable(a, r, f) {
  return a == null ? r : f(a);
}

export function notNull(x) {
  return x;
}
```

`notNull` is the identity, so `Nullable (Nullable a)` cannot distinguish its two absent levels (follows from the code above; not discussed in the library docs).

### 10.5 Promises and callbacks

Promises become `Aff` through `aff-promise` (`toAffE`); callback APIs through `makeAff` with a canceler, or `EffectFnAff` for an FFI function that takes `onError`/`onSuccess` and returns a canceler ([effects §3](effects.md#3-aff-asynchronous-effects-fibers-cancellation)).

### 10.6 Calling PureScript from JavaScript

Exports are ES exports with names preserved where possible (`example'` becomes `example$prime`, a JS keyword `null` becomes `$$null`); curried functions are applied one argument at a time, and constrained functions need the dictionary first (`gcd(15)(20)`, `shout(showNumber)(42)`, book ch. 10).

## 11. Interop with TypeScript

There is no official `.d.ts` output. The request is compiler issue #29; the `tsd-gen` author wrote in 2018 that it showed no visible progress, and nothing in the 0.15.x changelog adds it (the issue's current state was not checked). Community tools:

| Tool | Approach | Status (as reported by search, not tested) |
| --- | --- | --- |
| `purescript-tsd-gen` (`purs-tsd-gen`) | separate Haskell program reading compiler output; writes `index.d.ts` beside each `index.js`; special-cases `Effect`, `EffectFn`, `Variant`, `Nullable`, `Foreign.Object`; abstract types get a `never` field; complex types fall back to `any` | builds against purs 0.15.15 per its README |
| `purescript-ts-bridge` | type classes in PureScript that print TS types for chosen values; opaque types become branded types | 1.0.0 on Pursuit, 2023-03 |

Going the other way (consuming TypeScript types) is manual `foreign import` with hand-written types. Effect-ts and PureScript share no runtime representation (`Effect` is a thunk; effect-ts's `Effect` is a fiber-interpreted object), so crossing between them means `Promise` or callbacks.

## 12. Serialisation of values and closures

Values serialise through codecs ([metaprogramming §2.8](metaprogramming.md#28-json-codecs-derived-from-record-types)). Functions are JavaScript closures: no codec can encode them, and there is no mechanism to capture a closure's code and environment for shipping elsewhere. The only program-as-data forms are libraries (`Free`, `Run`) and CoreFn JSON at build time.

## 13. Source maps and debugging

`purs compile --codegen js,sourcemaps` writes source maps for each module (`Options.hs` lists `js`, `sourcemaps`, `corefn`, `docs`); `spago bundle --source-maps` produces a bundle map, and Node needs `--enable-source-maps` (Spago README). Because output is readable ES with preserved names, debugging usually happens in the generated JavaScript; dictionaries appear as extra arguments and `do` blocks as `__do` functions.

## 14. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| `purs-backend-es`: 25–35% runtime, 20–25% minified size | optimiser README | authors' observation, no published methodology |
| 0.15 + esbuild: 82 KB vs 259 KB for the Halogen template | 0.15 migration guide | one data point, reproducible template |
| Deku "up to 2x faster than Halogen for a simple Todo MVC app" | Deku README | author's claim, no benchmark linked |
| Compiler: `-fspecialize-aggressively` "~30%" faster compilation on large builds | 0.15.16 changelog | compiler build, not runtime |
| Type-class-heavy record code: 200-field `RowToList` iteration ~800 ms compile | Discourse 2020 | single report, old compiler |

No independent cross-language benchmark of PureScript runtime performance was found.

## 15. Memory

The JavaScript engine's garbage collector manages everything; PureScript adds immutable values copied on update, local mutation in `ST`, and no ownership or finalisation. See [memory](memory.md).

## Options this suggests

- **A documented, versioned, untyped core IR as JSON** (CoreFn) is what made five alternate backends possible with no compiler changes. An option is to publish the core calculus the same way, versioned with the language, and keep typed elaboration separate.
- **Representation-transparent values** (records = objects, newtypes erased, effects = thunks) make JS interop nearly free. The cost is that the JS value model leaks into semantics (UTF-16, `Int` wrapping, `__proto__`). An option is transparent representations only at an explicit FFI boundary.
- **Curried semantics with an uncurrying optimiser**: simple semantics, then `Fn`/`EffectFn` types and an inliner to recover speed. An option is arity-aware compilation from the start.
- **The optimiser's "fast and loose" contract** (pure, total, order unspecified) is the right contract for a pure language, and only sound if totality is actually checked, which PureScript does not do.
- **What to leave:** no closure serialisation, no TS declaration output, unchecked FFI types.

## Sources

- Compiler source (`purescript/purescript`, `master` 2026-11-15): `src/Language/PureScript/CoreFn/Expr.hs`, `CoreImp/Optimizer.hs`, `CodeGen/JS.hs`, `Options.hs`, `VERSIONING_POLICY.md`, `CHANGELOG.md` (0.12.0, 0.15.0, 0.15.5, 0.15.12, 0.15.16). https://github.com/purescript/purescript
- Documentation repo: `language/FFI.md`, `guides/FFI.md`, `guides/FFI-Tips.md`, `language/Differences-from-Haskell.md`, `ecosystem/Alternate-backends.md`, `ecosystem/Editor-and-tool-support.md`, `migration-guides/0.15-Migration-Guide.md`. https://github.com/purescript/documentation
- PureScript by Example ch. 10 (FFI, runtime data representation, uncurried functions, promises). https://book.purescript.org/chapter10.html
- `purescript-backend-optimizer` README, `backend-es/runtime.js`, snapshots `Snapshot.CaseSum.js`, `Snapshot.EffectLoops01.js`, `Snapshot.Heterogeneous01.js`. https://github.com/aristanetworks/purescript-backend-optimizer
- `purescript-effect` (`Effect.js`, `Effect/Uncurried.purs`), `purescript-nullable` (`Data/Nullable.js`), `purescript-prelude` (`Record/Unsafe.js`), `purescript-record` (`Record/Builder.js`). GitHub.
- purerl README (version table and recommendation of backend-erl). https://github.com/purerl/purerl
- npm registry metadata for `purescript`, `purs-backend-es`, `purescm` (release dates). https://registry.npmjs.org/
- Spago README ("Enable source maps", "Alternate backends", polyrepo example with `backend: cmd: purerl`). https://github.com/purescript/spago
- Registry spec §7 "Non-JavaScript Backends". https://github.com/purescript/registry-dev/blob/master/SPEC.md
- `purescript-tsd-gen` README (via search summary). https://github.com/minoki/purescript-tsd-gen ; `purescript-ts-bridge` on Pursuit. https://pursuit.purescript.org/packages/purescript-ts-bridge/1.0.0
- Deku README (performance claim). https://github.com/mikesol/purescript-deku
