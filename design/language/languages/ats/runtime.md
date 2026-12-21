# ATS: runtime and targets

ATS2 compiles to C99 and has essentially no runtime: a few hundred lines of C for memory-allocator selection, exception frames and initialization. Types, indices and proofs are erased; templates are instantiated; tail calls become loops; closures become structs. Memory is whatever the program chooses: manual (linear types), libc `malloc`/`free`, the Boehm conservative GC, or a user allocator, selected by a C macro at compile time. Other targets (JavaScript, PHP, Python, Erlang, Scheme…) exist for ATS2 through separate tools that consume patsopt's output, and ATS3 currently targets only JavaScript, Python and other dynamic languages while its C backend is under construction. Back to [overview](overview.md); memory management in detail is in [memory](memory.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page.

---

## Pipeline

```
foo.dats ─patsopt─▶ (parse → fixity → binding → typecheck + constraints → proof/type erasure
                     → template instantiation → C emission) ─▶ foo_dats.c ─gcc/clang─▶ foo
patscc = patsopt + the C compiler, with -DATS_MEMALLOC_* and include paths
```

`patsopt -tc` only typechecks; `--constraint-export` emits constraints for an external solver; `--constraint-ignore` skips solving (used when Z3 checks them separately; [verification](verification.md#external-solvers-z3)); `--codegen-2` runs the code generator directive ([metaprogramming](metaprogramming.md#derived-structural-types-and-derivation)). The ATS2 compiler is 180K+ lines written in ATS1. Separate compilation is per file (`.sats` interfaces, `.dats` implementations, `dynload` for module initializers).

ATS3's compiler (`srcgen2`) runs as JavaScript under Node. Its passes are level-0 to level-4 ASTs (`trans01`, `trans12`, `trans2a` pre-typechecking for overload resolution, `trans23` simple typechecking, `trans3a`/`trtmp3b`/`trtmp3c` template resolution), each paired with a "proofread" pass that records errors to report later.

## Evaluation strategy

Call-by-value, left-to-right except where unspecified (`val x = … and y = …` "it is unspecified in ATS as to which of the first two bindings … is finalized ahead of the other"). Laziness is explicit (`$delay`, `$ldelay`). Pattern matching is sequential at run time, nondeterministic for typechecking unless `=>>` ([type-system](type-system.md#constraint-solving)).

**Tail calls** are the loop construct. The book: "I, however, strongly recommend that the programmer implement loops as recursive functions or more precisely, as tail-recursive functions." Self tail calls and mutually tail-recursive functions declared with `fnx` compile to jumps. The book's `isqrt`/`loop` style throughout depends on this; non-tail recursion over a million-element list overflows the C stack, which is why tail-recursive versions of `append`, `map` (via destination passing with `fold@`) and linear stream conversions exist.

**Currying is discouraged.** "Given a function of multiple arguments, a curried version of the function is likely to perform less efficiently at run-time than the function itself (due to the treatment of curried functions by the ATS compiler atsopt)", and each partial application allocates a closure that needs GC (book ch. 3).

## Functions and closures in C

| ATS form | C representation | Who frees it |
| --- | --- | --- |
| `fun` with no free variables (envless) | C function pointer | n/a |
| Inner function capturing variables but only called directly | Lambda-lifted: extra arguments, no closure ("there is no actual creation of closures at run-time") | n/a |
| `lam … =<cloref1>` | Heap block: function pointer + environment | GC, or leaked |
| `lam … =<cloptr1>` | Heap block, linear | `cloptr_free`, or automatically when the call is the last use (curried `acker3`) |
| `lam@` / `fix@` in a `var` | Unboxed closure in the caller's stack frame | Stack pop |

Details and Rosetta task 2: [memory](memory.md#7-closures).

## Memory runtime

The C runtime selects an allocator by macro. **(real, `ccomp/runtime/pats_ccomp_memalloc.h`, abridged)**

```c
#ifdef ATS_MEMALLOC_LIBC
#define ATS_MALLOC atsruntime_malloc_libc_exn
#define ATS_MFREE  atsruntime_mfree_libc
#endif
#ifdef ATS_MEMALLOC_GCBDW                   // Boehm-Demers-Weiser conservative GC
#define ATS_MALLOC atsruntime_malloc_gcbdw_exn
#define ATS_MFREE  atsruntime_mfree_gcbdw   // calls GC_free
#endif
#ifdef ATS_MEMALLOC_USER                    // user-supplied allocator
#define ATS_MALLOC atsruntime_malloc_user
#endif
#ifndef ATS_MEMALLOC_FLAG                   // none chosen: calls are "undef" stubs
#define ATS_MALLOC atsruntime_malloc_undef
#endif
```

The ATS2 README: "GC support in ATS1 is now removed; if needed, third-party GC (e.g., Bohem-GC) can be readily employed." Linear frees (`~` patterns, `free@`, `list_vt_free`, `ptr_free`) call `ATS_MFREE`, so under Boehm GC they return memory early; non-linear allocations (`datatype` nodes, boxed tuples, `cloref` closures, `ref`) need the GC or leak. More: [memory](memory.md#3-who-frees-and-when).

## Exceptions

`try` pushes a frame allocated with `alloca` and calls `setjmp`; `$raise` calls `longjmp` to the innermost frame (`ccomp/runtime/pats_ccomp_exception.h`, tutorial `CHAP_EXCEPTION`). The tutorial advises compiling with `-D_GNU_SOURCE` so `alloca.h` is included. No unwinding code runs in skipped frames ([effects](effects.md#exceptions)).

## FFI: ATS and C share data representation

"ATS and C share precisely the same native/flat/unboxed data representation. As a consequence, there is no need for wrapping/unwrapping or boxing/unboxing when calling from C a function implemented in ATS or vice versa" (book ch. 8).

| Form | Effect |
| --- | --- |
| `extern fun f (…): T = "ext#c_name"` | `f` is the C global `c_name` (implemented in ATS or C) |
| `= "mac#c_name"` | Call as a C macro; no prototype needed |
| `= "sta#c_name"` | C `static` function |
| `$extype"struct{ int x; int y; }"` | A C type as an ATS type |
| `$extval(FILEref, "stdout")` | A C value |
| `$extfcall(int, "fprintf", …)` | Call a C function inline |
| `extern vtypedef "cons2_node" = cons2_pstruct(int, double)` | Export a constructor's layout to C |

Datatype values are C structs with a constructor tag field (`contag`) followed by fields `atslab__0`, `atslab__1`; nullary constructors and `nil` are null pointers. The book builds a datatype value in C directly. **(real, book ch. 8)**

```c
typedef struct { int contag ; int atslab__0; double atslab__1; } cons2_node_ ;
cons2_node cons2_make (int i, double d) {
  cons2_node p ;
  p = ATS_MALLOC(sizeof(cons2_node_)) ;
  p->contag = 1 ; p->atslab__0 = i ; p->atslab__1 = d ;
  return p ;
}
```

The memory-safe way to bind C is to give a C function a type with views. Standard library bindings do this for `stdio`, `stdlib`, `string`, `pthread`, sockets, etc. (`libats/libc/SATS/*`); see `fopen`/`fclose1` in [effects](effects.md#options-and-error-results).

## Serialization of values and closures

None built in. Values are C structs and can be written with C; there is no generic serializer, no type descriptors at run time, and closures are function pointers plus environments that cannot be shipped across processes. The session-types work compiles to Erlang to reuse Erlang's distribution ([effects](effects.md#session-types)). For a language that ships closures across deploy stages, ATS offers only the negative lesson that erasure leaves nothing to serialize from.

## Other targets

### ATS2: atscc2* tools

`patsopt -d foo.dats | atscc2js -o foo_dats.js`: the atscc2* tools parse the C-like output of patsopt (the `CATS-parsemit` parser) and re-emit it in another language, with a separate runtime library per target (`contrib/libatscc2js`, `libatscc2php`, `libatscc2py3`, `libatscc2erl`, `libatscc2scm`, `libatscc2clj`, `libatscc2pl`, `libatscc2r34`). **(real, `contrib/CATS-atscc2js/TEST/Makefile`)**

```make
fact_dats.js: fact.dats ; $(PATSOPT) -d $< | $(ATSCC2JS) -o $@
```

Programs for these targets do not use the C prelude; they include `{$LIBATSCC2JS}/mylibies.hats` and its SATS files (lists, arrays, references, streams, `list_vt`), so pointer- and view-based code does not carry over. The ATS home page itself is built with "ATS/weboxy, atscc2js and atscc2php". On JS, memory is the JS GC; linear frees are no-ops or ignored (not verified in the runtime source).

### ATS3: dynamic-language targets first

ATS3 was bootstrapped through JavaScript because a C backend was not ready: "I was still not able to obtain a running compiler from ATS3 to C after spending the following year (2021) … I decided to go forward with a modified plan of bootstrapping ATS3: I should instead use the compiler from ATS3 to JS to do it" (`srcgen2/README.md`). Emitters in `srcgen2` as of December 2026:

| Emitter | Target | Notes from its README |
| --- | --- | --- |
| `xats2js` | JavaScript | srcgen1 has no tail-call optimization ("`node` … needs the flag `--stack-size=8000`"); srcgen2 does TCO, using "the IR designed for the first version of xats2cc", and "Since JS already supports inner functions, there is no need to perform closure formation" |
| `xats2py` | Python 3 | No TCO; "Python~3 needs to set a big recursion limit (e.g., 66000)" |
| `xats2cm` | Chez Scheme | Relies on the Scheme compiler's TCO |
| `xats2pl`, `xats2rb` | Perl, Ruby | Added by 2026-10-18 |
| `xats2xc` | C/C++ | Started 2026-02-22: "compiling to C additionally requires handling of types (for data) and closure formation (for functions)"; 2026-03-11 restarted on the post-template-resolution tree; closure formation work in `srcgen2/xats2cc` (March 2026) |

Each can bootstrap the compiler, so all run the full language minus whatever checking is not yet implemented (dependent types). An interpreter `xinterp` exists as a reference semantics for a subset; its README (2025-12-28): "Probably no more effort should be spent on here except for some documentation plus historical notes."

## Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| "ATS can be as efficient as C/C++ both time-wise and memory-wise" | ATS home page | Vendor claim, no table |
| ATS ranked near C/C++ in the Computer Language Benchmarks Game (around 2008–2012); a Reddit thread called ATS "the new top gunslinger" | Wikipedia's ATS article and its references (secondary); archived page `shootout.alioth.debian.org/u64/ats.php` (2012) not fetched | Low: on the Caml list, posters noted some ATS entries leaned on embedded C, and that binary-trees was 191 lines in ATS vs 122 in C and 58 in OCaml |
| On Arduino Uno (2 KB SRAM), ATS binaries for seven book examples are 1,173–1,571 bytes vs 1,135–1,635 bytes for C, "only slightly larger (by fewer than 50 bytes)" (one example smaller) | Okabe and Xi, ML workshop 2015, Table 1 | Measured, small programs, no GC and no malloc |
| Merge sort and insertion sort on linear lists allocate nothing; "can readily rival its counterpart in C" | Book ch. 15 | Claim with code, no measurement |
| One poster measured an allocation-heavy list queens program in ATS at about 1.5× OCaml's time, and an array bubble sort over 10× faster than OCaml | Caml-list thread "AST versus Ocaml" (secondary summary) | Anecdotal |
| Templates eliminate closures: generated C for `tally4` "is essentially equivalent to the implementation of tally in C" | Book ch. 17 | Inspection, not measured |
| Static array bounds: DML eliminated run-time bounds checks; the JFP paper shows the code, not timings | DML JFP §7.1 | The 1998 PLDI paper (not read) has numbers |

No 2025–2026 benchmark of ATS was found.

## Takeaways as options

| Option | Gives | Costs |
| --- | --- | --- |
| Compile to C with C's data layout | Zero-cost FFI, every C toolchain and platform, tiny binaries | No control over C UB; debugging in generated C; no Wasm/JS from the same backend |
| Allocator chosen at link time (manual / libc / Boehm / user) | One language from microcontrollers to GC'd apps | Two programming styles that do not mix cleanly; Boehm is conservative and non-moving |
| Exceptions via `setjmp`/`longjmp` | No unwinding tables | No destructors on unwind; linear values in skipped frames |
| Separate backends parsing the C-like IR (atscc2js) | Many targets cheaply | Different libraries per target; pointer code does not port |
| Bootstrapping through a dynamic language (ATS3) | Progress without a native backend | Slow compiler; the native backend still pending years later |

## Sources

- *Introduction to Programming in ATS*, chapters 1–3, 8, 15, 17: http://ats-lang.github.io/FROZEN000/DOCUMENT/INT2PROGINATS/HTML/INT2PROGINATS-BOOK-onechunk.html
- ATS2 repository: `README.md`, `ccomp/runtime/pats_ccomp_memalloc.h`, `pats_ccomp_memalloc_gcbdw.h`, `pats_ccomp_exception.h`, `contrib/CATS-atscc2js/TEST/{Makefile,fact2.dats}`, `contrib/` listing of `libatscc2*`.
- ATS3 repository: `srcgen2/README.md`, `srcgen2/README.00`, `srcgen2/xats2{js,py,cm,pl,rb,xc}/README*`, `srcgen2/xinterp/srcgen1/README.00`, `Makefile_buildjs`; XATSHOME README.
- Okabe and Xi, *Arduino programing of ML-style in ATS*, ML Family Workshop 2015: http://www.metasepi.org/doc/metasepi-icfp2015-arduino-ats.pdf (read in full).
- Hongwei Xi, *Dependent ML*, JFP, §7: https://www.cs.bu.edu/~hwxi/atslangweb/MYDATA/DML-jfp07.pdf
- Secondary (benchmarks): https://en.wikipedia.org/wiki/ATS_(programming_language); Caml list "AST versus Ocaml" https://groups.google.com/g/fa.caml/c/Oxu28to-8nA (summary via search, not read in full).
