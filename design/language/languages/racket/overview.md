# Racket

> A Scheme descendant built around one idea: a language is a library. Hygienic macros, compile-time phases and the `#lang` line let any module define new syntax, new checks or a whole new language, and Typed Racket, Rosette and Rhombus are built that way.

PLT (Flatt, Findler, Felleisen, Tobin-Hochstadt and contributors; Racket Programming Language Foundation) · first released 1995 as PLT Scheme, renamed Racket in 2010 · current release Racket 9.3 (2026-08-13), with Rhombus 1.1 (2026-08-17) and Rosette 4, as of 2026-12-20 · compiles to native code through Chez Scheme (Racket CS) on macOS, Linux and Windows; no maintained JavaScript target · actively maintained, a release about every three months.

Snippets are **(real)** when copied or lightly abridged from the cited source and **(sketch)** when written for this page and not run. The research assessment (what to take, what to leave, open questions) is in [assessment](assessment.md); every construct is in [syntax](syntax.md).

---

## The pitch in one program

A state-machine notation, added to the language in one definition and checked when the program compiles. **(sketch, after the `automaton` macro in Torlak and Bodík, PLDI 2014, rewritten with `syntax-parse`)**

```racket
#lang racket
(require (for-syntax syntax/parse))     ; the macro library, loaded at compile time (phase 1)

(define-syntax (automaton stx)          ; a function from syntax to syntax, run by the compiler
  (define-syntax-class transition       ; a named piece of grammar, with a description
    #:description "transition [label → target]"
    #:datum-literals (→)
    (pattern [label:id → target:id]))
  (syntax-parse stx
    [(_ init:id [state:id t:transition ...] ...)
     #'(letrec ([state                  ; each state becomes a function over the input
                 (λ (in)
                   (cond [(empty? in) #t]
                         [else (case (first in)
                                 [(t.label) (t.target (rest in))] ...
                                 [else #f])]))] ...)
         init)]))

(define cadr-like? (automaton init
                    [init [c → more]]
                    [more [a → more] [d → more] [r → end]]
                    [end]))

(module+ test                           ; tests live in a submodule, run by `raco test`
  (require rackunit)
  (check-true  (cadr-like? '(c a d d r)))
  (check-false (cadr-like? '(c a r t))))
```

Writing `[c more]` instead of `[c → more]` is a compile error that names the grammar, produced by `syntax-parse` from the patterns, not written by hand (expected shape, by analogy with the recorded `mylet` errors in [metaprogramming §2.6](metaprogramming.md#26-syntax-parse-syntax-classes-and-generated-error-messages)):

```text
automaton: expected transition [label → target]
  at: (c more)
```

The notation is not interpreted at run time: it expands into `letrec`, `λ` and `case`, so the machine runs as ordinary compiled closures. The `state` and `in` names the template introduces cannot capture or be captured by names at the use site (hygiene), the macro's own code never ships in the executable (phases), and DrRacket draws binding arrows from `more` in `[c → more]` to the state it names, through the expansion. In most languages this needs a parser generator, a separate build step or a stringly-typed builder API.

---

## What makes it different

### Macros are compiler extensions, and hygiene is automatic

A macro receives code as a *syntax object* (the code plus source location plus binding information) and returns new code. *Hygiene* means names the macro introduces never collide with the user's names. **(real, Racket Guide §16.1)**

```racket
(define-syntax-rule (swap x y)
  (let ([tmp x])
    (set! x y)
    (set! y tmp)))

(let ([tmp 5] [other 6])
  (swap tmp other)         ; the user's variable is also called tmp
  (list tmp other))        ; => '(6 5)
```

The expander tracks a *set of scopes* on every identifier, so the template's `tmp` and the user's `tmp` resolve to different bindings ([metaprogramming §5](metaprogramming.md#5-hygiene-from-first-principles-sets-of-scopes)).

### `syntax-parse` turns a grammar into error messages

A *syntax class* names a grammar category; the matcher reports the failure that got furthest. **(real, syntax/parse §1.1; output is the documentation's recorded output)**

```racket
(define-syntax (mylet stx)
  (define-syntax-class binding
    #:description "binding pair"
    (pattern (var:id rhs:expr)))
  (syntax-parse stx
    [(_ (b:binding ...) body ...+)
     #'((lambda (b.var ...) body ...) b.rhs ...)]))
```

```text
> (mylet (a 1) (+ a 2))
mylet: expected binding pair
  at: a
  in: (mylet (a 1) (+ a 2))
```

None of that message was written by the macro's author.

### `#lang`: a language is a library

The first line of a module names the language that supplies its parser and every initial binding, including the implicit forms for function application (`#%app`), literals (`#%datum`) and the module body (`#%module-begin`). **(real, Racket Guide §17.1.1)**

```racket
(module lambda-calculus racket
  (provide (rename-out [1-arg-lambda lambda]
                       [1-arg-app #%app]
                       [no-literals #%datum]))
  (define-syntax-rule (1-arg-lambda (x) expr) (lambda (x) expr))
  (define-syntax-rule (1-arg-app e1 e2) (#%app e1 e2))
  (define-syntax (no-literals stx) (raise-syntax-error #f "no" stx)))

(module not-ok 'lambda-calculus
  (lambda (x) (x x x)))
;; eval:6:0: #%app: use does not match pattern: (#%app e1 e2)
```

Typed Racket, Scribble (documentation), the teaching languages, Datalog and Rhombus all ship this way, and modules in different languages link because all of them expand to the same ~20 core forms ([metaprogramming §7](metaprogramming.md#7-languages-lang-readers-and-interposition-points)).

### Compile time is a separate phase with its own instances

Code a macro needs is imported `for-syntax` (phase 1). Each module expansion gets a fresh instance of it, and side effects from compiling are discarded, so compile order never changes a result (the *separate compilation guarantee*). **(real, Racket Guide §16.3.2)**

```racket
(module number-p racket/base
  (provide p)
  (define p (random 10))
  (printf "picked ~a\n" p))
(module use-p-at-compile-time racket/base
  (require (for-syntax racket/base 'number-p))
  (define-syntax (pm stx) #`#,p)                   ; p read while compiling
  (printf "was ~a at compile time\n" (pm)))
;; picked 1         ← instance made while compiling this module
(require 'number-p)
;; picked 5         ← the separate run-time instance
```

A reference to a binding at the wrong phase is an unbound-identifier error at compile time ([metaprogramming §6](metaprogramming.md#6-the-phase-tower)).

### Contracts check higher-order values and name who broke the promise

A contract is a run-time specification attached where a value crosses a module boundary; function contracts wrap the function. *Blame* names the party at fault. **(real, Racket Guide §7.3.6)**

```racket
(provide
 (contract-out
  [withdraw (->i ([acc account?]
                  [amt (acc) (and/c amount/c (<=/c (balance acc)))])
                 [result (acc amt)
                         (and/c account?
                                (lambda (res)
                                  (>= (balance res) (- (balance acc) amt))))])]))
```

A violation reads `withdraw: contract violation ... blaming: <caller module>` or `broke its own contract ... blaming: <this module>`, depending on whether the argument or the result was bad ([type-system §3](type-system.md#3-contracts)).

### Typed Racket narrows on predicates and stays sound next to untyped code

`#lang typed/racket` is a sister language with *occurrence typing*: a predicate's type says what a true or false result proves, and branches narrow accordingly. TypeScript's narrowing descends from this design. **(real, Typed Racket Guide §5)**

```racket
#lang typed/racket
(: flexible-length (-> (U String (Listof Any)) Integer))
(define (flexible-length str-or-lst)
  (if (string? str-or-lst)
      (string-length str-or-lst)     ; here str-or-lst : String
      (length str-or-lst)))          ; here str-or-lst : (Listof Any)

> string?
- : (-> Any Boolean : String)        ; the proposition in the predicate's type
```

Values from untyped modules are checked by generated contracts, so a typed module never sees an ill-typed value; that check costs time, measured at up to 105x in 2016 benchmarks and a median worst case near 3x with 2022's Deep/Shallow mix ([type-system §6](type-system.md#6-typeduntyped-boundaries-deep-shallow-optional)).

### Delimited, multi-shot continuations are part of the runtime

A *continuation* is "the rest of the computation"; Racket captures it up to a *prompt* and lets the program call it like a function, more than once. Exceptions, generators and parameters are built on this. **(real, Racket Guide §10.3)**

```racket
(define saved-k #f)
(define (save-comp!)
  (call-with-composable-continuation
   (lambda (k) (set! saved-k k) 0)))

(+ 1 (+ 1 (+ 1 (save-comp!))))   ; 3
(saved-k 10)                     ; 13: re-enters (+ 1 (+ 1 (+ 1 _)))
(saved-k (saved-k 0))            ; 6
```

`racket/control` adds `shift`/`reset` and the other published operators as a library ([effects §3](effects.md#3-continuations-composable-full-escape)).

### Custodians own resources; events compose concurrency

A *custodian* owns the threads, ports and sockets created under it and can shut them all down, with an optional memory limit. Concurrency is Concurrent ML: first-class *events* combined with `sync`. Since 9.0, `thread` can run on its own OS thread. **(sketch)**

```racket
(define (run-plugin thunk)
  (define cust (make-custodian))
  (custodian-limit-memory cust (* 64 1024 1024))       ; shut down past 64 MB
  (define outcome
    (parameterize ([current-custodian cust])
      (define t (thread thunk #:pool 'own))            ; a parallel thread (9.0+)
      (sync (handle-evt t (λ (_) 'done))               ; whichever event is ready first
            (handle-evt (alarm-evt (+ (current-inexact-milliseconds) 5000))
                        (λ (_) 'timeout)))))
  (custodian-shutdown-all cust)                        ; kills the thread, closes its ports
  outcome)
```

DrRacket's Stop button is this mechanism ([effects §7](effects.md#7-custodians-hierarchical-resource-management)).

### Rosette: write an interpreter, get a verifier

`#lang rosette` adds *symbolic values* that an SMT solver fills in; running ordinary code on them builds a formula. **(real, Rosette Guide §2.3)**

```racket
#lang rosette
(define int32? (bitvector 32))
(define (int32 i) (bv i int32?))
(define (bvmid lo hi) (bvsdiv (bvadd lo hi) (int32 2)))
(define (check-mid impl lo hi)
  (assume (bvsle (int32 0) lo))
  (assume (bvsle lo hi))
  (define mi (impl lo hi))
  (assert (bvsle lo mi))
  (assert (bvsle mi hi)))
(define-symbolic l h int32?)
(verify (check-mid bvmid l h))
;; (model [l (bv #x394f0402 32)] [h (bv #x529e7c00 32)])   ← the overflow bug
```

Results are bounded (loops need explicit fuel), and calling an unlifted Racket function can silently lose paths ([rosette §4.4](rosette.md#44-what-is-lifted-and-the-effectively-concrete-rule)).

### Rhombus: the same macros without the parentheses

Rhombus (1.0 in June 2026) has infix syntax, indentation blocks and pattern matching everywhere, and its `fun`, `class` and operators are themselves macros. **(real, rhombus-lang.org and Rhombus Guide §6.2)**

```rhombus
class Posn(x, y)
fun flip_all([Posn(x, y), ...]):
  [Posn(y, x), ...]
flip_all([Posn(1, 2), Posn(3, 4)])   // ⇒ [Posn(2, 1), Posn(4, 3)]

macro '$left no_fail':
  ~weaker_than: /
  'try:
     $left
     ~catch _: #false'
1/0 no_fail                           // ⇒ #false
```

A reader fixes only grouping; precedence is parsed during macro expansion from declarations on each operator ([rhombus §4](rhombus.md#4-macros-over-infix-enforestation)).

---

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Embedded languages that compile to ordinary code and report errors in the user's terms | Hygienic macros over syntax objects, `syntax-parse`, `#lang` | Every library may define syntax; reading code needs its language |
| Reproducible builds of macro-heavy code | Phases with fresh instances per expansion | Explicit `for-syntax`/`for-template` imports; phase errors read as "unbound identifier" |
| Errors that say who is at fault across module boundaries | Higher-order contracts with blame | Wrappers on every crossing; checks happen only when values are used |
| Static types where you want them, sound against untyped code | Typed Racket's occurrence typing plus generated contracts | Boundary overhead; no type classes, generic interfaces or type-level functions |
| Exceptions, generators, backtracking and effect handlers as libraries | Delimited multi-shot continuations, continuation marks | Every resource protocol must decide what re-entry means |
| Killable subsystems with memory limits | Custodian trees | A second cleanup model beside `dynamic-wind` |
| Verifiers and synthesizers for your own DSLs | Rosette lifts interpreters to symbolic evaluation | Bounded results; a trusted solver; performance tuning of the interpreter |
| Native code, deep recursion, proper tail calls | Chez Scheme back end, segmented stacks | A tracing GC; no JavaScript or Wasm target |

## Where it falls short

- Racket itself is untyped; Typed Racket's refinement and dependent function types are experimental and limited to linear integer arithmetic ([type-system §4.5](type-system.md#45-refinements-and-dependent-function-types-experimental)).
- Typed/untyped boundaries have measured costs from 3x (median worst case) to 105x ([type-system §6.2](type-system.md#62-the-measured-cost)).
- Macros may run arbitrary code with I/O at compile time; only internal effects are isolated, and nothing bounds a looping macro ([metaprogramming §14](metaprogramming.md#14-limits-soundness-and-cost)).
- No maintained JavaScript or WebAssembly target; RacketScript is work in progress ([runtime §5](runtime.md#5-targets)).
- No effect types: what a function may raise or capture is not in any type ([effects §10](effects.md#10-what-racket-has-and-lacks-against-effect)).
- Rosette's `#lang rosette` escape to unlifted Racket can give silently wrong answers ([rosette §4.4](rosette.md#44-what-is-lifted-and-the-effectively-concrete-rule)).
- No proof kernel: macros, `#lang`s and the SMT solver are all trusted ([verification](verification.md#1-what-racket-can-claim)).
- Rhombus is new (1.0 in June 2026) and dynamic unless a module opts into static mode ([rhombus §6.2](rhombus.md#62-use_static)).

---

## Try reading this

A command-line word counter: a struct, a contract on the export, a loop, pattern matching, exception handling, a test submodule and a `main` entry point. **(sketch)**

```racket
#lang racket/base
(require racket/contract racket/match racket/string racket/file
         racket/cmdline racket/list)

(provide (contract-out
          [struct entry ([word string?] [count exact-positive-integer?])]
          [top-words (->* (string?) (#:n exact-positive-integer?) (listof entry?))]))

(struct entry (word count) #:transparent)

;; Count words in text, most frequent first.
(define (top-words text #:n [n 10])
  (define counts
    (for/fold ([acc (hash)])                         ; immutable hash, threaded through the loop
              ([w (in-list (string-split (string-downcase text)))]
               #:unless (member w '("the" "a" "an")))
      (hash-update acc w add1 0)))
  (define sorted (sort (hash->list counts) > #:key cdr))
  (for/list ([p (in-list (take sorted (min n (length sorted))))])
    (match-define (cons w c) p)
    (entry w c)))

(define (report path n)
  (with-handlers ([exn:fail:filesystem?
                   (λ (e) (eprintf "cannot read ~a\n" path) (exit 1))])
    (for ([e (in-list (top-words (file->string path) #:n n))])
      (match e
        [(entry w c) #:when (> c 100) (printf "~a\t~a  (common)\n" w c)]
        [(entry w c) (printf "~a\t~a\n" w c)]))))

(module+ test
  (require rackunit)
  (check-equal? (top-words "b a b c b c" #:n 2)
                (list (entry "b" 3) (entry "c" 2))))

(module+ main
  (define n (make-parameter 10))
  (command-line
   #:once-each [("-n") k "How many words" (n (string->number k))]
   #:args (path)
   (report path (n))))
```

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of Racket, Typed Racket, Rosette and Rhombus, as code |
| [assessment](assessment.md) | Status as of December 2026, options to take and leave, open questions, sources |
| [type-system](type-system.md) | Values, structs, contracts and blame, Typed Racket (occurrence typing, refinements), Rhombus static information, Deep/Shallow/Optional costs |
| [metaprogramming](metaprogramming.md) | Macros from `define-syntax-rule` to `syntax-parse`, syntax objects, hygiene by sets of scopes, phases, `#lang`, Turnstile, compile-time reflection |
| [effects](effects.md) | Prompts, continuations, `dynamic-wind`, continuation marks, exceptions, parameters, custodians, threads, events, futures, places, parallel threads |
| [runtime](runtime.md) | The expander → linklets → Chez Scheme pipeline, CS vs BC, performance evidence, targets, serializable closures, FFI |
| [memory](memory.md) | The generational GC, immediates, closures, weak boxes, ephemerons, wills, custodian accounting, unsafe ops and FFI allocation |
| [verification](verification.md) | What contracts, Typed Racket, Redex, Rosette and Turnstile+ can each claim |
| [tooling](tooling.md) | `raco`, packages, DrRacket Check Syntax, the language server, Scribble, stability policy, the 2026 compromise |
| [rosette](rosette.md) | Symbolic values, `verify`/`synthesize`/`solve`/`optimize`, the symbolic virtual machine, finitization, Serval |
| [rhombus](rhombus.md) | Shrubbery notation, enforestation, binding spaces, static information, status |
