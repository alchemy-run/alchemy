# ATS: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | A call-by-value ML whose types are indexed by static terms (integers, booleans, addresses) that a constraint solver checks, plus linear types and linear proofs about memory ("views"); compiles to C with no runtime |
| Versions read | ATS2 (ATS/Postiats) repository `master` at 2026-12-20 (last tagged release v0.4.2, 2020-11-04; `VERSION` file says 0.4.3); ATS3 (ATS/Xanadu) repository `master` at 2026-12-15; XATSHOME (ATS3 user distribution) at 2026-11-06 |
| Who | Hongwei Xi (Boston University), with students over the years (Chiyan Chen, Dengping Zhu, Rui Shi, Zhiqiang Ren, Hanwen Wu, Will Blair) |
| History | DML (Dependent ML, thesis 1998) → ATS0/ATS1 "Anairiats" (bootstrapped May 2008, written in OCaml then ATS1) → ATS2 "Postiats" (first release Sep 2013, compiler 180K+ lines of ATS1) → ATS3 "Xanadu" (started 2018, bootstrapped via JavaScript 2025-03-29) |
| License | Compiler GPLv3; libraries LGPLv3 with an exception for generated C; ATS3 contrib MIT |
| Related | [concepts](../../concepts.md), [memory-concepts §5.6](../../memory-concepts.md#56-ats-linear-proofs-of-ownership), [design](../../design.md) |

ATS is the one shipping language that puts **dependent types, linear types and machine-checked proofs about pointers** into a single native, GC-free language. It does so by keeping the world of types (the **statics**: a simply typed language of indices and proofs) strictly apart from the world of programs (the **dynamics**: an impure ML), and erasing every proof before compiling to C. That design is the existence proof for "dependently typed, linear, native, no GC". The language also shows the cost: verbose code, notoriously opaque error messages, a library that leans on unchecked casts, and a user base small enough that its author is rewriting it (ATS3) primarily to flatten the learning curve. Back to the [language index](../../README.md).

Snippets on these pages are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and never compiled. Nothing was compiled or run for this research.

## Current status (2026-12-20)

| Line | State | Evidence |
| --- | --- | --- |
| ATS2 / Postiats | Stable, effectively frozen. Last tagged release v0.4.2 (2020-11-04, "the 53rd release of ATS2"). Commits in 2026 are mostly the author's "Updating: very very minorly" (last batch 2026-11-01) and a contributed Nix fix merged 2026-12-20. Weekly CI builds on Ubuntu and Cygwin | `CHANGES-ats2`, GitHub commit and release feeds |
| ATS3 / Xanadu | Pre-release. Bootstrapped 2025-03-29 through its ATS3-to-JS compiler; "ATS3-alpha.0.1" announced April 2025. Working backends emit JavaScript and Python; Scheme, Perl and Ruby emitters added by 2026-10-18; a C backend (`xats2xc`) started 2026-02-22 and is still in progress. A linearity checker "is functioning" (note dated 2026-02-22); dependent type checking (`xdeptck`) is a placeholder README dated 2025-04-12 | `srcgen2/README.00`, `srcgen2/xats2xc/README.00`, `srcgen2/xsyncpy/README.md`, `srcgen2/xdeptck/README.00` |
| Third-party | `bats-lang` (2026): an ATS2 dialect, package manager and compile cache whose packages (sha256, dict, toml, html) are checked by patsopt; its CI keeps "reject" fixtures that must fail with an exact patsopt error. 0 stars, apparently agent-driven | [tooling](tooling.md#third-party-bats-2026) |

The author's own framing of ATS3, from the announcement thread (April 2025): "While ATS2 focuses on program verification, ATS3 has shifted the focus on program construction. Verification needs to be built on top of a productive approach to program construction." And from the ATS3 README: "Probably the biggest problem with ATS2 is the _very_ steep learning curve associated with it. Very few programmers were able to ever overcome it."

## One representative program

A linear, length-indexed list reversed in place: no allocation, no GC, constant stack, and the length is proved preserved by the type checker. After erasure this is the standard C pointer-reversal loop. **(real, *Introduction to Programming in ATS*, ch. 15 "Linear List-Reversing")**

```ats
fn{a:t@ype}
reverse{n:nat}
(
  xs: list_vt (a, n)          // linear list of exactly n elements: consumed
) : list_vt (a, n) = let       // returns a linear list of the same length
  fun revapp
    {i,j:nat | i+j==n} .<i>.   // static invariant; termination metric i
  (
    xs: list_vt (a, i), ys: list_vt (a, j)
  ) : list_vt (a, n) =
    case+ xs of
    | @list_vt_cons (_, xs1) => let   // @: unfold the node, xs1 becomes an assignable field
        val xs1_ = xs1
        val () = xs1 := ys            // overwrite the tail pointer in place
        prval () = fold@ (xs)         // proof step: re-fold the node (erased)
      in
        revapp (xs1_, xs)
      end
    | ~list_vt_nil ((*void*)) => ys   // ~: this node is freed (nil is the null pointer)
in
  revapp (xs, list_vt_nil)
end
```

Every concept in this snippet gets its own section: index sorts and constraints ([type-system](type-system.md#statics-and-dynamics)), termination metrics ([type-system](type-system.md#termination-metrics)), dataviewtypes and `@`/`~`/`fold@` ([memory](memory.md#5-aliasing-sharing-and-mutation)), templates `fn{a:t@ype}` ([metaprogramming](metaprogramming.md#templates-generics-with-late-binding)).

## Core ideas

### 1. Two languages: statics and dynamics

Types are indexed by terms of a separate, simply typed language of **sorts** (`int`, `bool`, `addr`, `prop`, `view`, `type`, `t@ype`…). Programs never appear in types, so effects, general recursion and exceptions in programs cannot break type checking. → [type-system](type-system.md#statics-and-dynamics)

```ats
fun g1int_add {i,j:int} (int i, int j): int (i+j)   // (real, book ch. 9)
```

### 2. Constraint solving instead of conversion checking

Type equality generates constraints over the index language; a built-in Fourier–Motzkin solver discharges linear integer arithmetic. Nonlinear facts must be proved by hand or exported to Z3. → [verification](verification.md#how-a-constraint-is-discharged)

### 3. Proofs are erased values left of `|`

A function can take and return proofs (`prop`, linear `view`) alongside data. They are typechecked, then erased; a proof never costs a cycle. → [verification](verification.md#programming-with-theorem-proving)

```ats
fun ifact {n:nat} .<n>. (n: int(n)) :<> [r:int] (FACT(n, r) | int r)   // (real, book ch. 12)
```

### 4. Linear proofs of memory ownership

`T @ L` is a linear proof that location `L` holds a `T`. Reading, writing and freeing a pointer require it; stack variables, arrays, list segments and allocator capabilities are all views. This is separation logic expressed as linear types. → [memory](memory.md)

### 5. Templates resolved late, by lexical scope

Generic code is written as templates instantiated per type at compile time (like C++), but an implementation can be supplied at the use site, so templates double as ML functors and as GC-free higher-order functions. → [metaprogramming](metaprogramming.md#templates-generics-with-late-binding)

### 6. ATS is a front end to C

The data representation is C's; `ext#`, `mac#`, `$extfcall`, `%{ ... %}` interoperate with no wrapper. The book: "ATS can be considered a front-end to C that is equipped with a highly expressive type system." → [runtime](runtime.md)

## What a new language could take (options)

| Option | Source in ATS | Cost recorded on the linked page |
| --- | --- | --- |
| Separate index language with decidable constraints, erased | Statics/dynamics, DML | Index language must be extended by hand (no user recursion in statics); proofs about real functions are relational encodings ([type-system](type-system.md#what-cannot-be-said)) |
| Linear proof tokens for resources that are not values (`T@L`, locks, file states, allocator capabilities) | Views | Every pointer-handling function threads proofs; library authors fall back to casts ([memory](memory.md#17-what-it-costs-the-programmer)) |
| Per-binder preserve/consume annotations (`!T`, `!T >> U`, `~T`) | Viewtypes | Annotation burden on every signature; type changes in place are hard to read |
| Linear data with pattern matching that frees (`~`) or unfolds (`@`) | Dataviewtypes | `fold@` bookkeeping; no parent pointers without dropping to dataviews |
| Effect tags on arrows (`:<>`, `:<!exn>`, `:<!wrt>`) | Function effects | Four fixed effects, no handlers ([effects](effects.md)) |
| Late-bound templates as the generics and higher-order mechanism | Templates | Instance resolution errors surface late; first-fit lookup is subtle ([metaprogramming](metaprogramming.md#templates-generics-with-late-binding)) |
| Two-layer checking: ML types first, dependent/linear refinement second, optional | ATS3 design (from DML) | Not yet implemented in ATS3 for dependent types |
| SMT as an external, replaceable constraint back end | ATS-extsolve-z3 | Unsound on floats if `real` sort is trusted; trust is the solver plus axioms ([verification](verification.md#external-solvers-z3)) |

## What to leave (as options with reasons)

| ATS choice | Why it is a cautionary data point |
| --- | --- |
| Proofs written by hand as total functions, no tactics, no automation beyond linear arithmetic | Most library code avoids proofs; the book's own circular buffer "deliberately eschews the need for proof construction" ([verification](verification.md#what-gets-proved-in-practice)) |
| "Programmer-centric" verification with unproved `praxi`/`extern prfun` | No axiom tracking; a single false axiom is silently trusted ([verification](verification.md#the-trusted-base-and-its-holes)) |
| Errors printed as internal syntax trees (`C3NSTRprop(C3TKmain(); S2Eeqeq(...))`) | The ATS3 README blames error reporting for the learning curve ([type-system](type-system.md#error-messages)) |
| Two incompatible worlds (GC'd `list0`/`cloref` vs linear `list_vt`/`cloptr`), chosen per function | Code duplication and forced conversions between styles ([memory](memory.md#7-closures)) |
| Boxed vs unboxed sort split exposed to users (`type` vs `t@ype`, `vtype` vs `vt@ype`) | A common compile-time error the book calls "mysterious to many programmers" ([type-system](type-system.md#sorts)) |
| One maintainer, frozen releases | ATS2 last released 2020; ATS3 is pre-alpha in its C backend |

## Why it stayed niche, and what others took

The pattern across the sources (HN threads 2015/2021/2026, the ATS3 README, the book's own warnings): the core ideas are sound and fast, but the programmer pays for every proof, the error messages are internal dumps, and there is no automation between "the solver handles it" and "write a total function by induction". The community estimates fewer than 200 ATS repositories on GitHub (Wikipedia mirror, unverified count).

| Idea in ATS | Who has it now | How it differs |
| --- | --- | --- |
| Linear/affine resources to avoid GC | Rust (affine ownership + borrow checker) | Inferred lifetimes instead of explicit proofs; no indices |
| Quantities on binders, erasure | Idris 2 (QTT, see [idris2/memory.md](../idris2/memory.md)) | Full dependent types, but runs on Chez's GC |
| Separation logic over pointers, proofs erased, C output | F* Low*/Pulse (see the F* pages) | SMT-automated, kernel-checked; extracted C via KaRaMeL |
| Indices from a decidable domain | Liquid Haskell, F*'s refinements, Rattle contracts | SMT instead of Fourier–Motzkin; refinements rather than indexed families |
| Session types over linear channels | Rust session-type crates, Links | ATS's are embedded in the linear type system and compiled to Erlang |

## Questions it raises

1. **[Open question 21](../../design.md#open-question-21-linearity).** ATS is linear-by-annotation: `vtype` values are linear, `type` values are not, and both coexist. Is "linear only where the type says so" the right default, and who writes the annotation (library author, as in ATS, or the user)?
2. **[§12 Memory model](../../design.md#12-memory-model).** ATS gets no-GC memory safety by making ownership a proof. Is it acceptable that the escape hatch (`$UNSAFE.cast*`, `praxi`) is how real libraries are written, if the casts are confined behind an abstract type?
3. **[Open question 4](../../design.md#open-question-4-smt-trust).** ATS trusts a hand-written Fourier–Motzkin solver, optionally replaced by Z3. What would it take to check such results in a small kernel?
4. **[§9.2 Trust](../../design.md#92-trust).** Should every `praxi` be a recorded axiom (Lean's `#print axioms`) rather than silently trusted?
5. **Two-layer checking.** ATS3's plan (ML typing first, refinements later, skippable) is an option for a gradual path from TypeScript-like code to verified code.
6. **Closures.** ATS distinguishes envless functions, GC'd closures, linear heap closures and stack closures in the type. A language that serializes closures across stages ([§8.2](../../design.md#82-closure-serialization)) needs at least the "what does this capture and who frees it" part of that distinction.

## Pages

- [assessment.md](assessment.md): this page
- [overview.md](overview.md): the code-first tour
- [syntax.md](syntax.md): the syntax reference
- [type-system.md](type-system.md): statics vs dynamics, sorts, quantifiers, constraint solving, datatypes vs dataprops vs dataviews vs dataviewtypes, proof functions, termination metrics, templates in types, soundness, error messages
- [metaprogramming.md](metaprogramming.md): templates and late binding, `macdef`, `#define`, `#codegen2`, embedding C, static functions, `$showtype`, scorecard
- [effects.md](effects.md): effect tags on arrows, exceptions, references, linear resources, locks and channels, session types, lazy streams
- [runtime.md](runtime.md): compile to C, memory allocators, exceptions via `setjmp`, FFI, the JS/PHP/Erlang backends, ATS3 targets, performance evidence
- [verification.md](verification.md): programming with theorem proving, constraint solving, Z3 export, ATS/LF, the trusted base, what is proved in practice
- [tooling.md](tooling.md): patsopt/patscc, Makefiles, packages, editor support, ATS3 bootstrapping, third-party tools, stability
- [memory.md](memory.md): views, viewtypes, `ptr_get`/`ptr_set`, `vtakeout`, array views, linear lists and trees, closures, stack allocation, optional GC, the six Rosetta tasks

No extra page: ATS3 material is folded into each page because ATS3 does not yet implement the features (dependent checking, C output) that would justify its own page.

## Sources

All fetched or cloned 2026-12-20 unless noted.

- *Introduction to Programming in ATS*, Hongwei Xi, one-chunk HTML: http://ats-lang.github.io/FROZEN000/DOCUMENT/INT2PROGINATS/HTML/INT2PROGINATS-BOOK-onechunk.html — read in full except chapter 3 sections between "Function Arity" and "Envless Functions", parts of chapters 4–5 (list template examples) and chapter 10's functional red-black tree; used on every page.
- *A Tutorial on Programming Features in ATS*: the online one-chunk HTML returned 404; read from the source chapters in the ATS2 repository `doc/BOOK/ATS2TUTORIAL/CHAP_*/main.atxt` (closures `CHAP_CLOPTR`, `CHAP_STKCLO`, exceptions, linear lists, linear streams, `CHAP_CODEGEN2`; table of contents for the rest).
- ATS home page https://www.ats-lang.org/ (what ATS is, "Suggestion on learning ATS").
- ATS2 repository https://github.com/githwxi/ATS-Postiats (shallow clone): `README.md`, `CHANGES-ats2`, `VERSION`, `src/pats_effect.dats`, `src/pats_trans1_effect.dats`, `src/pats_parsing_base.dats`, `src/pats_constraint3_solve.dats`, `src/pats_trans3_*.dats` (error strings), `ccomp/runtime/*`, `prelude/basics_*.sats`, `prelude/SATS/CODEGEN/unsafe.atxt`, `libats/SATS/{dllist,athread,refcount}.sats`, `libats/libc/SATS/stdio.sats`, `contrib/ATS-extsolve*`, `contrib/CATS-atscc2js`.
- ATS3 repository https://github.com/githwxi/ATS-Xanadu (shallow clone): `README.md`, `srcgen2/README.md`, `srcgen2/README.00`, `srcgen2/NOTES/HX-2025-03-29.txt`, backend READMEs (`xats2js`, `xats2py`, `xats2cm`, `xats2pl`, `xats2rb`, `xats2xc`), `xlintck`, `xdeptck`, `xsyncpy`, `xinterp`, `prelude/DATS/VT/list000_vt.dats`, `docgenx/SYNTAX/*`.
- XATSHOME https://github.com/githwxi/XATSHOME (shallow clone): README (how to run ATS3 to JS and Python).
- GitHub commit and release Atom feeds for both repositories (dates of recent activity, releases v0.3.7–v0.4.2).
- ats-lang-users, "ATS3-alpha.0.1 to be released" (April 2025): https://groups.google.com/g/ats-lang-users/c/C3-PWokjYTA/m/NPCqjQFGAgAJ (quotes on ATS3's shift to program construction).
- Hacker News: https://news.ycombinator.com/item?id=10570444 (2015), https://news.ycombinator.com/item?id=28214665 (2021), https://news.ycombinator.com/item?id=50356913 (about 2026-11-03: "ATS2 has been effectively frozen", "ATS3 ... not generally usable at the moment").
- Hongwei Xi, CV: https://hwxi.github.io/ABOUTME/Xi-CV.pdf (list of papers).
- Papers: see [type-system](type-system.md#sources) and [verification](verification.md#sources).
- bats-lang: https://github.com/bats-lang/bats and PRs cited in [tooling](tooling.md#sources).
- Secondary: https://everything.explained.today/ATS_(programming_language)/ (GitHub repository count, unverified); https://www.gkbrk.com/high-performance-ml-like-languages (practitioner view).

Not read or not accessible: the ATS/LF paper (LFMTP 2006) and "A Linear Type System for Multicore Programming in ATS" (SCP 2013) full texts (author-site PDFs 404; only bibliographic data and abstract fragments found); "ATS: A Language That Combines Programming with Theorem Proving" (FroCoS 2005) full text; the ATS2 wiki; the old Benchmarks Game pages (only secondary accounts).
