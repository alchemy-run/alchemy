# Racket: syntax

Describes Racket 9.3 (`#lang racket` and `racket/base`), Typed Racket as shipped with 9.3, Rosette 4, and Rhombus 1.1, as of 2026-12-20.
Checked against [The Racket Reference §1.3 The Reader](https://docs.racket-lang.org/reference/reader.html) and [§1.2.3.1 Fully Expanded Programs](https://docs.racket-lang.org/reference/syntax-model.html), [The Racket Guide](https://docs.racket-lang.org/guide/), [racket/match](https://docs.racket-lang.org/reference/match.html), [syntax/parse](https://docs.racket-lang.org/syntax/stxparse.html), the [Typed Racket Reference](https://docs.racket-lang.org/ts-reference/), the [Rosette Guide](https://docs.racket-lang.org/rosette-guide/), [Shrubbery Notation](https://docs.racket-lang.org/shrubbery/index.html) and the [Rhombus Reference](https://docs.racket-lang.org/rhombus-reference/index.html).

The page has four parts, each with the same numbered sections (abridged after Part I): [Part I: Racket](#part-i-racket), [Part II: Typed Racket](#part-ii-typed-racket), [Part III: Rosette](#part-iii-rosette), [Part IV: Rhombus](#part-iv-rhombus). Snippets are **(real)** when copied or lightly abridged from the cited documentation (outputs shown are the documentation's recorded outputs) and **(sketch)** when composed for this page from documented forms and not run. Back to [overview](overview.md).

One fact shapes Part I: Racket has a *reader* (text → S-expressions) and an *expander* (S-expressions → about 20 core forms). The reader is fixed per `#lang`; almost everything called "syntax" below is a macro exported by a library, so it can be renamed, shadowed, restricted or extended.

---

## Part I: Racket

### 1. Lexical structure

**Comments.** **(sketch)**

```racket
; line comment (to end of line)
;; by convention: a comment on its own line
#| block comment, #| nestable |# |#
#;(this whole datum is commented out)    ; datum comment: removes the next S-expression
#!/usr/bin/env racket                    ; `#!/` or `#! ` line comment (scripts); `\` at end continues it
```

There is no doc-comment syntax in the reader. Documentation is a separate Scribble module (`#lang scribble/manual`), or written beside the code with `scribble/srcdoc` forms inside `provide` (not checked for this page).

**Delimiters and identifiers.** The delimiters are whitespace and `( ) [ ] { } " , ' ` ;`. Any other run of characters that does not parse as a number is a symbol (an identifier in code). Identifiers are case-sensitive. **(real, Reference §1.3.2)**

```racket
Apple            ; the symbol Apple
Ap#ple           ; # inside a symbol is fine
Ap| |ple         ; |...| quotes characters verbatim: the symbol "Ap ple"
Ap\ ple          ; \ quotes one character: also "Ap ple"
#ci Apple        ; read case-insensitively: "apple"
#%Apple          ; #% starts a symbol (conventionally internal names)
```

Naming conventions (not enforced): `string?` predicate, `set-box!` mutation, `string->number` conversion, `let*` variant, `listof`/`and/c` contract (`/c`), `button%` class, `<%>` interface (`writable<%>`), `gen:custom-write` generic interface, `#%app` interposition point, `struct:posn` struct type descriptor, `exn:fail:contract` exception subtype (`:` separates hierarchy levels).

**Brackets.** `()`, `[]` and `{}` are interchangeable in the default reader; a closing bracket must match its opener. Convention: `[]` for clauses and binding pairs. **(sketch)**

```racket
(let ([x 1] [y 2]) (+ x y))     ; same as (let ((x 1) (y 2)) (+ x y))
```

**Dots.** `.` between the last two elements makes a pair; `.` on both sides of one element is infix notation. **(sketch)**

```racket
'(1 . 2)          ; a pair whose cdr is 2
'(1 2 . (3))      ; '(1 2 3)
(1 . < . 2)       ; reads as (< 1 2) => #t
```

**Layout.** Free-form: no indentation sensitivity, no semicolons, no statement separators. A module is a sequence of S-expressions.

**Keywords.** Racket has no reserved words. Every name below is an ordinary binding exported by `racket/base` or `racket` and can be shadowed, renamed or left out of a language. The fully expanded core forms every module reduces to (Reference §1.2.3.1, as of 9.3) **(real)**:

```text
module  module*  #%plain-module-begin  #%provide  #%require  #%declare
begin  begin0  begin-for-syntax  define-values  define-syntaxes  #%expression
#%plain-lambda  case-lambda  if  let-values  letrec-values  set!
quote  quote-syntax  with-continuation-mark  #%plain-app  #%top
#%variable-reference  #%foreign-inline        ; the last is new in 9.2
```

Implicit forms the expander inserts where the source has no explicit form (*interposition points*):

```text
#%module-begin   around a module body       #%app    around an application (f x)
#%datum          around a literal           #%top    around an unbound identifier
#%top-interaction around REPL input         #%expression, #%plain-app, #%plain-lambda
```

Commonly used syntactic forms from `racket/base` and `racket` (not exhaustive; all are macros or core forms):

```text
define define-values define-syntax define-syntax-rule define-for-syntax define-struct
lambda λ case-lambda let let* letrec let-values let*-values letrec-values letrec-syntaxes+values
let-syntax letrec-syntax local splicing-let parameterize set! set!-values
if cond case when unless and or begin begin0 do
for for* for/list for/vector for/hash for/fold for/foldr for/sum for/and for/or for/first for/last
quote quasiquote unquote unquote-splicing syntax quasisyntax unsyntax unsyntax-splicing
struct match match* match-define match-let match-lambda define/match
with-handlers with-handlers* dynamic-wind let/ec let/cc
module module* module+ require provide only-in except-in prefix-in rename-in all-defined-out all-from-out
contract-out struct-out for-syntax for-template for-label for-meta submod
class class* interface mixin new send define/public define/override init field super-new
unit define-signature invoke-unit
```

Reader dispatch on `#` (the full table is Reference §1.3.1) **(real, abridged)**:

```text
#t #f #true #false     booleans            #\c         character
#( #[ #{               vector              #"..."      byte string
#s(                    prefab struct       #:kw        keyword
#&                     box                 #hash #hasheq #hasheqv #hashalw   hash tables
#rx #px #rx# #px#      regexps             #<<         here string
#e #i #x #o #d #b      number prefixes     #' #` #, #,@  syntax quote forms
#| |#  #;  #!          comments            #0= #0#     graph structure
#lang  #reader         reader extension    #~          compiled code
#ci #cs                case mode           #fl( #fx(   flvector/fxvector (not in source: read only)
```

### 2. Literals

In `#lang racket`, numbers, strings, characters, booleans, keywords, byte strings, regexps, vectors, hash tables, boxes and prefab structs evaluate to themselves (via `#%datum`); lists and symbols need `quote`.

**Numbers.** Exact integers have no size limit; there are no digit separators and no type suffixes. **(real, Reference §1.3.3)**

```racket
-1          ; exact integer
1/2         ; exact rational
1.0         ; inexact (IEEE double, "flonum")
2e5         ; 200000.0
#i5         ; 5.0       (#i: force inexact)
#e2e5       ; 200000    (#e: force exact)
#x2e5       ; 741       (#x hex, #o octal, #b binary, #d decimal)
#b101       ; 5
1+2i        ; exact complex
1/2+3/4i    ; exact complex with rational parts
1.0+3.0e7i  ; inexact complex
```

```racket
+inf.0  -inf.0  +nan.0      ; double-precision specials (sign required)
+inf.f  +nan.f              ; single-flonum specials (only if single-flonums are enabled)
1@1.5708                    ; polar notation (magnitude@angle)
1#.#                        ; # stands for an unknown digit (inexact): 10.0
1.0t0  +inf.t               ; extflonums (80-bit, platform-dependent)
#x1F.8                      ; inexact hex is allowed: 31.5
```

Exponent markers `e d f s l` (and `t` for extflonums). All letters in numbers are case-insensitive.

**Characters.** **(real, Reference §1.3.14)**

```racket
#\a  #\λ  #\space  #\newline  #\tab  #\nul  #\return  #\backspace  #\rubout  #\page  #\vtab
#\u3BB          ; U+03BB by hex (up to 4 digits)
#\U1F600        ; up to 8 hex digits
#\101           ; exactly three octal digits: #\A
```

**Strings.** Mutable when built at run time, immutable as literals. **(real, Reference §1.3.7)**

```racket
"Apple"
"\x41pple"           ; "Apple"
"tab\there\n"        ; escapes: \a \b \t \n \v \f \r \e \" \' \\
"\101"               ; octal, 1–3 digits
"λ \U1F600"     ; \u up to 4 hex digits (surrogate pairs allowed), \U up to 8
"one long \
   line"             ; backslash-newline is elided
```

Here strings: no escapes, terminated by a line containing only the marker. **(sketch, per Reference §1.3.7)**

```racket
#<<END
Raw text with "quotes" and \backslashes\.
END
```

Byte strings take the same escapes except `\u`/`\U`; every character must be 0–255. **(real)**

```racket
#"Apple"            ; (bytes 65 112 112 108 101)
```

No built-in string interpolation. Use `format`/`printf` with `~a` (display), `~s` (write), `~v` (print), `~e`, `~n`; or `~a` from `racket/format`; or `@`-expressions under `#lang at-exp racket` (§17). **(sketch)**

```racket
(format "~a has ~s items" "cart" 3)     ; "cart has 3 items"
(~a "x=" 1 ", y=" 2)                    ; "x=1, y=2"
```

**Booleans, void, empty list.** `#t` `#true` `#f` `#false`. Only `#f` is false; `0`, `""` and `'()` are true. There is no null: `'()` (also `null`, `empty`) is the empty list, and `(void)` produces `#<void>` (no literal syntax).

**Symbols and keywords.** **(sketch)**

```racket
'apple            ; interned symbol
'|two words|      ; symbol with a space
(gensym)          ; fresh uninterned symbol
'#:color          ; a keyword value; unquoted #:color is only allowed as a keyword argument marker
```

**Lists, pairs, quasiquote.** **(sketch)**

```racket
'(1 2 3)                  ; (list 1 2 3)
'(1 . 2)                  ; (cons 1 2)
`(1 ,(+ 1 1) ,@(list 3 4)) ; '(1 2 3 4): quasiquote, unquote, unquote-splicing
`#(a ,(+ 1 2))            ; quasiquote also works inside vectors, hashes, boxes, prefabs
```

**Vectors.** **(real, Reference §1.3.10)**

```racket
#(1 apple 3)           ; (vector 1 'apple 3), immutable as a literal
#3("apple" "banana")   ; length prefix: last element repeats => #("apple" "banana" "banana")
#3()                   ; #(0 0 0)
```

**Hash tables.** Immutable literals; each entry is a dotted pair. **(real, Reference §1.3.12)**

```racket
#hash(("a" . 5))           ; keys compared with equal?
#hasheq((a . 5) (b . 7))   ; eq?
#hasheqv((1 . one))        ; eqv?
#hashalw((k . v))          ; equal-always? (not equal? on mutable values)
```

**Boxes, prefab structs, regexps, graph structure.** **(real, Reference §1.3)**

```racket
#&17                  ; (box 17), immutable as a literal
#s(sprout bean)       ; a prefab struct instance of type `sprout` with one field
#rx".*"  #px"[\\s]*"  ; regexp / Perl-compatible regexp (string syntax, so \\ for \)
#rx#".*" #px#"\\d+"   ; byte regexps
'(#1=100 #1# #1#)     ; (list 100 100 100): #n= labels, #n# refers
'#0=(1 . #0#)         ; a cyclic list (read mode only; rejected in compiled code)
```

**No literal syntax** for sets (`(set 1 2)`, `(seteq ...)`), ranges (`(range 10)`, `(in-range 0 10 2)`), durations or units, records (use structs), tuples (use lists, vectors or multiple values).

### 3. Bindings and declarations

**(sketch)**

```racket
(define x 10)                       ; module-level or internal definition
(define-values (q r) (quotient/remainder 17 5))   ; multiple values: q = 3, r = 2
(set! x 11)                         ; mutation; a module-level variable that is never set! is constant

(let ([a 1] [b 2]) (+ a b))         ; parallel bindings
(let* ([a 1] [b (+ a 1)]) b)        ; sequential
(letrec ([even? (λ (n) (or (zero? n) (odd? (sub1 n))))]
         [odd?  (λ (n) (and (not (zero? n)) (even? (sub1 n))))])
  (even? 10))                       ; mutually recursive
(let-values ([(q r) (quotient/remainder 17 5)]) (list q r))
(let*-values ([(a) 1] [(b c) (values a 2)]) (+ a b c))

(local [(define (helper y) (* y 2))] (helper 3))     ; definitions in expression position
```

Internal definitions: any body (`lambda`, `let`, `when`, `cond` clauses, ...) may start with or interleave `define`s; they behave like `letrec*`. **(sketch)**

```racket
(define (area r)
  (define pi 3.14159)
  (define (sq v) (* v v))
  (* pi (sq r)))
```

Destructuring uses `match-define` / `match-let` (§7). **(sketch)**

```racket
(match-define (list first second) '(1 2))
(match-define (cons head tail) '(a b c))
```

Scope is lexical; inner bindings shadow outer ones, including imported names and syntactic forms: `(let ([if 5]) if)` is `5`. A module may not define the same name twice, and a definition shadows an import of the same name from the module language but conflicts with one from `require`. Dynamic binding uses parameters (§11): `(parameterize ([current-output-port p]) ...)`. Constants: no `const`; immutable data (pairs, literals, `hash`, structs without `#:mutable`) plus the module-level "never `set!`" rule.

### 4. Functions

**Definition forms.** **(sketch)**

```racket
(define (add x y) (+ x y))                     ; required positional parameters
(define (greet name [greeting "Hello"])        ; optional with default
  (string-append greeting ", " name))
(define (connect host #:port [port 80] #:tls? tls?)   ; keyword args: #:port optional, #:tls? required
  (list host port tls?))
(connect "example.com" #:tls? #t)              ; keyword args go anywhere in the call
(define (sum . nums) (apply + nums))           ; variadic: all arguments as a list
(define (log level . msgs) (cons level msgs))  ; required + rest
(define ((adder n) m) (+ n m))                 ; curried define: (adder 1) returns a function
((adder 1) 2)                                  ; 3
```

**Anonymous functions.** **(sketch)**

```racket
(lambda (x) (* x x))
(λ (x [y 1] #:z [z 2] . rest) (list x y z rest))   ; λ is the same as lambda
(case-lambda                                       ; dispatch on argument count
  [(x) x]
  [(x y) (+ x y)]
  [(x . more) (apply + x more)])
(define-values (f g) (values add1 sub1))           ; functions are values
```

**Calls, application, multiple values.** **(sketch)**

```racket
(f 1 2)                                 ; every call is prefix: (function arg ...)
(apply + 1 2 '(3 4))                    ; 10: spread a list as the last arguments
(keyword-apply connect '(#:tls?) '(#t) '("h"))
(values 1 2)                            ; return two values
(call-with-values (λ () (values 1 2)) +)  ; 3
(define-values (a b) (values 1 2))
```

**Partial application, composition, pipelines.** `racket/function` provides `curry`, `curryr`, `compose`, `compose1`, `const`, `thunk`, `identity`, `negate`, `conjoin`, `disjoin`. There is no pipeline operator in the distribution (the `threading` package provides `~>`; not checked for this page). **(sketch)**

```racket
(define add5 (curry + 5))
((compose1 add1 abs) -3)          ; 4: apply abs, then add1
(thunk (displayln "later"))       ; (λ () ...)
(sort '(3 1 2) <)                 ; operators are ordinary functions
```

**Recursion.** Proper tail calls are guaranteed; deep non-tail recursion is fine (stack segments live on the heap). Loops are usually named `let` or `for`. **(sketch)**

```racket
(let loop ([i 0] [acc '()])          ; named let: binds `loop` as a local recursive function
  (if (= i 3) (reverse acc) (loop (add1 i) (cons i acc))))
```

### 5. Types

Racket is dynamically typed. Every value carries a run-time tag checked by primitives; there are no type annotations in `#lang racket` (for those see [Part II](#part-ii-typed-racket)). Types are spoken about through predicates and contracts. **(sketch)**

```racket
(number? 1) (exact-integer? 1) (flonum? 1.0) (string? "") (symbol? 'a) (keyword? '#:k)
(pair? '(1)) (list? '()) (vector? #()) (hash? (hash)) (procedure? car) (void? (void))
(boolean? #f) (char? #\a) (bytes? #"") (box? (box 1)) (struct? v)
(define/contract (f x) (-> exact-nonnegative-integer? string?) (number->string x))
```

Contract combinators play the role of type expressions at run time (§15): `(listof string?)`, `(vectorof real?)`, `(hash/c symbol? number?)`, `(or/c #f string?)` (an optional), `(-> integer? integer?)` (a function), `(cons/c a b)`, `(list/c a b)` (a tuple), `(one-of/c 'a 'b)` (literal union), `(struct/c posn real? real?)`, `(parametric->/c (a) (-> a a))` (generics), `(recursive-contract c)`. Type aliases are definitions: `(define name/c (listof string?))`.

### 6. Data type declarations

**Structs.** **(sketch, grammar from Reference §5.1)**

```racket
(struct posn (x y))                       ; constructor posn, predicate posn?, accessors posn-x posn-y
(struct posn3 posn (z))                   ; subtype: (posn3 1 2 3) is also a posn?
(struct counter ([n #:mutable]))          ; one mutable field: set-counter-n!
(struct point (x y) #:mutable #:transparent)  ; all fields mutable; printable and equal? by fields
(struct leaf (val) #:prefab)              ; prefab: identified by shape, readable as #s(leaf 1)
(struct temp (c)
  #:guard (λ (c name) (unless (real? c) (error name "not real")) c)  ; constructor check
  #:property prop:procedure (λ (self) (temp-c self))                 ; instances are callable
  #:constructor-name make-temp)
(struct node (v [kids #:auto]) #:auto-value '())   ; #:auto field filled by default
```

Other options: `#:sealed` (no subtypes, since 8.0.0.7), `#:authentic` (no impersonators), `#:properties` (since 8.17.0.4), `#:inspector`, `#:name`, `#:extra-name`, `#:extra-constructor-name`, `#:reflection-name`, `#:omit-define-syntaxes`, `#:methods gen:name [defs ...]`. Functional update: `(struct-copy posn p [x 10])`.

**Sum types.** No `enum`/ADT keyword: a sum is a family of structs (optionally with a common supertype), and enumerations are symbols. **(sketch)**

```racket
(struct shape ())
(struct circle shape (r))
(struct rect shape (w h))
(define (area s)
  (match s
    [(circle r) (* 3.14159 r r)]
    [(rect w h) (* w h)]))
(define color/c (or/c 'red 'green 'blue))     ; an "enum" as a contract over symbols
```

**Generic interfaces** (`racket/generic`): interface-style dispatch on struct types. **(sketch)**

```racket
(require racket/generic)
(define-generics shape-like
  (area shape-like)
  (scale shape-like k)
  #:fallbacks [(define (scale s k) s)])
(struct sq (side)
  #:methods gen:shape-like
  [(define (area s) (sqr (sq-side s)))])
(struct pt (x y)
  #:methods gen:custom-write                 ; built-in generic: printing
  [(define (write-proc p port mode) (fprintf port "<~a,~a>" (pt-x p) (pt-y p)))])
```

**Classes and objects** (`racket/class`). **(sketch)**

```racket
(define stack%
  (class object%
    (init [initial '()])                    ; constructor argument
    (define items initial)                  ; private field
    (field [size (length initial)])         ; public field: (get-field size s)
    (super-new)
    (define/public (push! v) (set! items (cons v items)) (set! size (add1 size)))
    (define/public (pop!) (begin0 (car items) (set! items (cdr items))))))
(define s (new stack% [initial '(1 2)]))
(send s push! 0)
(send s pop!)                               ; 0
(define printable<%> (interface () ->string))
(define (loud-mixin %) (class % (super-new) (define/override (pop!) (displayln "pop") (super pop!))))
```

Also: `class*` (implements interfaces), `define/override`, `define/augment`, `define/pubment`, `inherit`, `super`, `inner`, `this`, `send*`, `send/apply`, `is-a?`, `object%`, `mixin`. Typed Racket types classes with row polymorphism (Part II). Units (§17) are first-class linkable components. Deriving: no keyword; `struct` derives constructor, predicate, accessors, `match` patterns and (with `#:transparent`) printing and `equal?`; `serializable-struct` adds serialization; other derivations are macros.

### 7. Patterns

`racket/match` (in `racket`, not `racket/base`). **(sketch, grammar from Reference §9)**

```racket
(match v
  [42 'the-answer]                          ; literal: number, string, char, bytes, keyword, #t/#f, regexp
  ['sym 'a-symbol]                          ; (quote datum): equal? match
  [(list a b c) (+ a b c)]                  ; list of exactly three
  [(list a b ...) b]                        ; ... : zero or more (binds b to a list)
  [(list x ..2) x]                          ; ..k : at least k
  [(list-rest a b rest) rest]               ; also (list* a b rest): improper tail
  [(cons h t) h]
  [(list-no-order 1 x) x]                   ; elements in any order
  [(vector a _ c) (list a c)]               ; _ matches anything without binding
  [(hash "k" v) v]                          ; hash with key "k" (since 8.11.1.10)
  [(hash* ["k" v #:default 0]) v]           ; hash* with per-key options
  [(box b) b]
  [(posn x y) (list x y)]                   ; struct pattern (also (struct posn (x y)))
  [(regexp #rx"^a(.*)" (list _ rest)) rest] ; regexp with submatch pattern
  [(and (? string?) s) s]                   ; (? pred pat ...): predicate test; and = as-pattern
  [(or 1 2 3) 'small]                       ; or-pattern
  [(not (? number?)) 'not-a-number]
  [(app length 2) 'length-two]              ; view pattern: match the function's result
  [`(add ,a ,b) (+ a b)]                    ; quasi-pattern: , escapes to a pattern
  [(list a a) 'same-twice]                  ; non-linear: a must be equal? both times
  [(var x) x]                               ; explicit binder, even if x is a pattern keyword
  [x #:when (positive? x) x]                ; guard
  [x #:do [(define y (* 2 x))] #:when (> y 10) y]   ; #:do adds definitions (since 8.9.0.5)
  [_ 'otherwise])
```

Failure without a match raises `exn:misc:match?`. `(=> fail)` after a pattern binds a procedure that resumes matching with the next clause. Related forms **(sketch)**:

```racket
(match* (x y) [((? number?) (? number?)) (+ x y)] [(_ _) #f])   ; several values at once
(match-define (posn x y) p)
(match-let ([(list a b) '(1 2)]) (+ a b))
(define/match (fact n) [(0) 1] [(n) (* n (fact (sub1 n)))])
(match-lambda [(list x) x] [_ #f])                              ; also match-λ (8.13.0.5)
(define-match-expander polar (λ (stx) ...))                      ; user-defined pattern forms
```

`case` dispatches on `equal?` to literal data, `cond` on tests. Syntax patterns (`syntax-case`, `syntax-parse`) are in §14.

### 8. Expressions and control flow

**(sketch)**

```racket
(if (> x 0) 'pos 'nonpos)                ; both branches required
(when (> x 0) (displayln "pos") 'done)   ; body; result is (void) when false
(unless (> x 0) 'nonpos)
(cond [(< x 0) 'neg]
      [(assoc x table) => cdr]           ; => passes the test's value to a function
      [else 'other])
(case x [(1 2 3) 'small] [(a b) 'letter] [else 'other])   ; equal? against literal data
(and 1 2 #f) (or #f 'x)                  ; short-circuit; return the deciding value
(begin (displayln "a") 'b)               ; sequence, value of the last
(begin0 'first (displayln "then this"))  ; value of the first
(do ([i 0 (add1 i)]) ((= i 3) 'done) (displayln i))   ; Scheme do loop
```

**`for` loops and comprehensions.** Clauses run in parallel (`for`) or nested (`for*`); keywords filter or stop. **(sketch)**

```racket
(for ([i (in-range 3)]) (displayln i))                    ; side effects; result (void)
(for/list ([x '(1 2 3)] #:when (odd? x)) (* x x))         ; '(1 9)
(for/list ([x (in-list '(1 2 3))] [i (in-naturals)]) (cons i x))   ; parallel: stops at shortest
(for*/list ([i 2] [j 2]) (list i j))                      ; nested: '((0 0) (0 1) (1 0) (1 1))
(for/vector ([i 3]) i) (for/hash ([k '(a b)]) (values k #t)) (for/sum ([i 4]) i)
(for/fold ([acc 0] [n 0]) ([x '(1 2 3)]) (values (+ acc x) (add1 n)))   ; two accumulators
(for/foldr ([acc '()]) ([x '(1 2)]) (cons x acc))         ; right fold
(for/first ([x '(1 2 3)] #:when (even? x)) x)             ; 2
(for/and ([x '(1 2)]) (positive? x)) (for/or ...) (for/last ...) (for/product ...)
(for ([x '(1 2 3 4)] #:unless (= x 2) #:break (= x 4)) (displayln x))  ; #:break stops the loop
(for/list ([x '(1 2 3)] #:final (= x 2)) x)               ; '(1 2): include this one, then stop
(for ([a '(1 2)] [b '(x y z)] #:on-length-mismatch 'error) a)  ; since 9.1 (exact values unverified)
```

Sequences: lists, vectors, strings, hashes, ports, ranges and generators are sequences; `in-range`, `in-list`, `in-vector`, `in-string`, `in-hash`, `in-hash-keys`, `in-naturals`, `in-indexed`, `in-lines`, `in-producer`, `in-value`, `in-cycle`, `in-parallel`, `in-slice` name them explicitly (and let the compiler inline them). A bare number `n` means `(in-range n)`.

**Early exit, break, continue.** No `return`/`break`/`continue` keywords. Use `#:break`/`#:final` in `for`, or an escape continuation. **(sketch)**

```racket
(define (find-first pred lst)
  (let/ec return                       ; return is an escape continuation
    (for ([x lst]) (when (pred x) (return x)))
    #f))
```

Blocks are any body; `let`, `when`, `cond` clauses and `lambda` bodies all accept definitions plus expressions. There is no ternary operator (`if` is an expression) and no do-notation (sequencing is direct; effects are ordinary calls).

### 9. Operators

Racket has **no infix operators and no precedence**: `+`, `<`, `=`, `and`, `string-append` are all ordinary names in prefix position. The only syntax with fixity is in the reader:

| Text | Reads as | Notes |
| --- | --- | --- |
| `'x` | `(quote x)` | |
| `` `x `` | `(quasiquote x)` | |
| `,x` | `(unquote x)` | inside quasiquote |
| `,@x` | `(unquote-splicing x)` | inside quasiquote |
| `#'x` | `(syntax x)` | |
| `` #`x `` | `(quasisyntax x)` | |
| `#,x` | `(unsyntax x)` | inside quasisyntax |
| `#,@x` | `(unsyntax-splicing x)` | inside quasisyntax |
| `(a . op . b)` | `(op a b)` | infix dot |
| `(a . b)` | a pair | |

Arithmetic and comparison are variadic functions: `(+ 1 2 3)`, `(- x)`, `(* a b)`, `(/ 1 3)` (exact `1/3`), `(quotient a b)`, `(remainder a b)`, `(modulo a b)`, `(expt 2 10)`, `(< a b c)` (chained), `(= a b)` (numeric), `(eq? a b)` (identity), `(eqv? a b)`, `(equal? a b)` (structural), `(equal-always? a b)`, `(not x)`, `(bitwise-and a b)`, `(bitwise-ior a b)`, `(bitwise-xor a b)`, `(bitwise-not a)`, `(arithmetic-shift a n)`, `(string-append s t)`, `(append l m)`. `and` and `or` are macros (they short-circuit). User-defined "operators" are just definitions with symbolic names: `(define (<=> a b) ...)`. Infix syntax is available as a language (`#lang rhombus`, Part IV).

### 10. Errors

**(sketch)**

```racket
(raise 'any-value)                                    ; raise any value
(error 'parse "bad token: ~s" tok)                    ; exn:fail with "parse: bad token: ..."
(raise-argument-error 'f "positive?" x)               ; standard contract-style message
(raise-user-error 'cli "missing file")                ; exn:fail:user (no stack context shown)
(struct exn:fail:config exn:fail ())                  ; custom exception type
(raise (exn:fail:config "bad config" (current-continuation-marks)))

(with-handlers ([exn:fail:filesystem? (λ (e) 'missing)]   ; predicate → handler
                [exn:fail? (λ (e) (exn-message e))])
  (file->string "/nope"))
(with-handlers* ([...]) body)                         ; handler runs in tail position of the form
(call-with-exception-handler handler thunk)           ; low-level; handler runs at the raise point
(raise v #t)                                          ; continuable: handler's value returns to raise
```

Exception hierarchy: `exn` → `exn:fail` → `exn:fail:contract` (`:arity`, `:divide-by-zero`, `:non-fixnum-result`, `:variable`, `:continuation`, `:blame`), `exn:fail:syntax`, `exn:fail:read`, `exn:fail:filesystem` (`:exists`, `:errno`), `exn:fail:network`, `exn:fail:out-of-memory`, `exn:fail:unsupported`, `exn:fail:user`; and `exn:break` (`:hang-up`, `:terminate`) for asynchronous breaks.

**Cleanup ("finally").** **(sketch)**

```racket
(dynamic-wind
  (λ () (displayln "enter"))       ; runs on every entry, including continuation re-entry
  (λ () (work))
  (λ () (displayln "exit")))       ; runs on every exit: return, exception, escape
(call-with-input-file* "a.txt" (λ (in) (read-line in)))   ; closes the port on any exit
```

There is no `?`/`try` sugar and no `Result` type in the base language. Assertions: `(unless (ok? x) (error ...))`, `(invariant-assertion pred? v)` from `racket/contract`, contracts (§15), and `rackunit` checks in tests.

### 11. Effects, async and concurrency

No effect declarations or effect types. Control effects are built from continuations; concurrency from threads and events.

**Continuations and prompts.** **(sketch, API from Reference §10.4)**

```racket
(call-with-continuation-prompt (λ () (+ 1 (abort-current-continuation tag (λ () 0)))) tag)
(define tag (make-continuation-prompt-tag 'mine))     ; private tags never collide
(call-with-composable-continuation (λ (k) ...) tag)   ; capture up to the prompt; k is multi-shot
(call/cc (λ (k) ...))  (let/cc k ...)                 ; full continuation
(call/ec (λ (k) ...))  (let/ec k ...)                 ; escape-only, valid in its dynamic extent
(call-in-continuation k thunk)                        ; run thunk inside k (7.6+)
(with-continuation-mark 'key 'val body)               ; annotate the current frame (keeps tail position)
(continuation-mark-set-first #f 'key)                 ; read the nearest mark
(require racket/control)
(reset (+ 1 (shift k (k (k 10)))))                    ; 12; also prompt/control, %/fcontrol, shift0 ...
```

**Parameters (dynamic binding).** **(sketch)**

```racket
(define current-region (make-parameter "us-east-1"))
(current-region)                                  ; read
(parameterize ([current-region "eu-west-1"]) (current-region))   ; rebind for a dynamic extent
```

**Generators.** **(sketch)**

```racket
(require racket/generator)
(define g (generator () (for ([i 3]) (yield i)) 'done))
(g) (g) (g) (g)                                   ; 0 1 2 'done
(for/list ([x (in-generator (yield 1) (yield 2))]) x)
```

**Threads, events and channels** (Concurrent ML style). **(sketch)**

```racket
(define t (thread (λ () (displayln "hi"))))       ; coroutine thread, preemptive, one OS thread
(thread-wait t)
(define p (thread (λ () (heavy)) #:pool 'own #:keep 'results))  ; parallel thread with results (9.0+)
(thread-wait p)                                    ; returns heavy's results because of #:keep
(define ch (make-channel))
(thread (λ () (channel-put ch 42)))
(channel-get ch)                                   ; rendezvous
(sync (handle-evt ch (λ (v) (list 'got v)))        ; wait for whichever event is ready first
      (wrap-evt (alarm-evt (+ (current-inexact-milliseconds) 1000)) (λ (_) 'timeout)))
(sync/timeout 1.0 ch)
(choice-evt e1 e2) (guard-evt (λ () e)) (nack-guard-evt (λ (nack) e)) never-evt always-evt
(thread-send t 'msg) (thread-receive)              ; per-thread mailboxes
(define s (make-semaphore 1)) (call-with-semaphore s (λ () 'critical))
(kill-thread t) (break-thread t)                   ; immediate kill vs exn:break
```

**Futures, places, engines.** **(sketch)**

```racket
(define f (future (λ () (for/sum ([i 1000000]) i))))   ; parallel until a blocking operation
(touch f)
(define pl (place ch (place-channel-put ch (* 2 (place-channel-get ch)))))  ; separate instance
(place-channel-put pl 21) (place-channel-get pl)        ; 42; messages are copied, immutable data
(require racket/engine)
(engine-run 100 (engine (λ (suspend) (work))))          ; run for up to 100 ms
```

**Resource scopes.** Custodians own threads, ports, sockets and places; `custodian-shutdown-all` closes them. **(sketch)**

```racket
(define c (make-custodian))
(custodian-limit-memory c (* 64 1024 1024))
(parameterize ([current-custodian c]) (thread work))
(custodian-shutdown-all c)
```

Cancellation is `kill-thread`, `break-thread` (delivers `exn:break`), or custodian shutdown. There is no `async`/`await` syntax; a thread or future is the handle and `sync`/`touch` waits.

### 12. Ownership and memory syntax

None: no ownership, borrowing, lifetimes, linearity or manual freeing; memory is managed by a tracing GC. The related surface syntax is about mutability and escape hatches. **(sketch)**

```racket
(box 1) (set-box! b 2) (unbox b)                ; a mutable cell; (box-immutable 1) is not
(mcons 1 2) (set-mcar! p 3)                     ; mutable pairs are a separate type
(make-vector 3 0) (vector-set! v 0 1)           ; mutable vector; (vector->immutable-vector v)
(make-hash) (hash-set! h 'k 1) vs (hash) (hash-set h 'k 1)   ; mutable vs persistent hash
(make-weak-box v) (make-ephemeron k v) (make-will-executor)  ; reachability-aware references
(require racket/unsafe/ops) (unsafe-vector-ref v 0)          ; skip checks: may crash if misused
(module fast racket/base (#%declare #:unsafe) ...)           ; whole module in unsafe mode
(require ffi/unsafe) (malloc 16 'raw) (free p)               ; manual memory through the FFI (§16)
```

### 13. Modules and visibility

A file is a module whose language is named by `#lang`; `module`, `module*` and `module+` declare submodules. **(sketch)**

```racket
#lang racket/base                       ; module language: initial bindings + reader
(require racket/list                    ; collection path
         "util.rkt"                     ; relative file path (Unix-style slashes)
         (only-in racket/string string-split string-join)
         (except-in racket/set set-map)
         (prefix-in h: net/http-client) ; h:http-sendrecv
         (rename-in racket/base [first car*])   ; (illustrative)
         (submod "server.rkt" config)   ; a submodule of another module
         (submod "." helpers)           ; a submodule of this module
         (file "/abs/path/x.rkt")
         (lib "racket/date")
         (for-syntax racket/base syntax/parse)  ; import at phase 1 (compile time)
         (for-template racket/base)     ; import at phase -1
         (for-label racket/contract)    ; for documentation links only, never instantiated
         (for-meta 2 racket/base))
(provide f g                            ; export by name; everything else is private
         (rename-out [internal-name public-name])
         (except-out (all-defined-out) helper)
         (all-from-out racket/list)
         (prefix-out my: f)
         (struct-out posn)              ; constructor, predicate, accessors, match info
         (contract-out [f (-> integer? integer?)])
         (for-syntax my-helper)
         (protect-out g))               ; only code with a strong inspector may use g

(module+ test (require rackunit) (check-equal? (f 1) 2))   ; merged submodule; run by `raco test`
(module+ main (f 42))                   ; runs when this file is the program
(module* inner #f (f 1))                ; #f: sees the enclosing module's bindings
(module helpers racket/base (provide h) (define (h) 1))   ; independent submodule
```

Visibility is only "provided or not" (plus `protect-out`); there are no `public`/`private` keywords outside classes. There are no namespaces besides modules; `prefix-in` and `rename-in` avoid clashes. Packages are directories with an `info.rkt` (`(define deps '("base"))`) installed with `raco pkg`; a *collection* is a top-level module-path prefix such as `racket` or `net`. `define-runtime-path` names files relative to the source.

### 14. Metaprogramming syntax

**Quoting code.** **(sketch)**

```racket
'(+ 1 2)           ; a list: no binding information
#'(+ 1 2)          ; a syntax object: remembers which + is meant, plus source location
#`(+ 1 #,n)        ; quasisyntax / unsyntax: splice a syntax value into a template
#`(list #,@args)   ; unsyntax-splicing
(quote-syntax x)   ; syntax constant without template processing
```

**Macro definition forms**, from simplest to most general. **(sketch)**

```racket
(define-syntax-rule (swap x y)                   ; one pattern, one template
  (let ([tmp x]) (set! x y) (set! y tmp)))

(define-syntax my-or                             ; several patterns, ellipses, literals list ()
  (syntax-rules ()
    [(_) #f]
    [(_ e) e]
    [(_ e r ...) (let ([t e]) (if t t (my-or r ...)))]))

(define-syntax (swap! stx)                       ; procedural: patterns + arbitrary phase-1 code
  (syntax-case stx ()
    [(_ x y) (and (identifier? #'x) (identifier? #'y))   ; fender (guard)
     #'(let ([tmp x]) (set! x y) (set! y tmp))]))

(require (for-syntax syntax/parse))
(define-syntax (my-let stx)                      ; syntax-parse: syntax classes, generated errors
  (syntax-parse stx
    [(_ ([x:id e:expr] ...) body ...+)
     #:fail-when (check-duplicate-identifier (syntax->list #'(x ...))) "duplicate name"
     #'((λ (x ...) body ...) e ...)]))

(require syntax/parse/define)
(define-syntax-parse-rule (fn x:id rhs:expr) (λ (x) rhs))   ; since 7.9.0.22
```

`syntax-parse` patterns and directives (syntax/parse §1.5) **(sketch)**:

```racket
x:id  e:expr  n:nat  s:str  k:keyword  b:boolean  c:char  i:integer   ; built-in syntax classes
(~var x id)  (~literal define)  (~datum :)                          ; explicit class, literals
(~and p1 p2)  (~or* p1 p2)  (~not p)  (~seq a b) ...                ; combinators, splicing
(~optional (~seq #:size n:nat) #:defaults ([n #'10]))               ; optional keyword args
(~once ...) (~between p 1 3) (~alt a b) ...                         ; ellipsis-head patterns
(~describe "binding pair" p)  (~commit p)  ~!  (~delimit-cut p)     ; error messages and cuts
(~peek p) (~peek-not p) (~rest p) (~bind [x #'1]) (~fail "msg") (~parse p #'e) (~do defn) (~undo e) (~post p)
#:with pat expr  #:attr name expr  #:when e  #:fail-when e "msg"  #:fail-unless e "msg"  #:do [defn]
#:declare x (expr/c #'parameter?)  #:literals (else)  #:datum-literals (:)  #:literal-sets (kernel-literals)
(define-syntax-class binding #:description "binding pair" #:attributes (var rhs)
  (pattern [var:id rhs:expr]))
(define-splicing-syntax-class maybe-size (pattern (~seq #:size n:nat)) (pattern (~seq) #:with n #'10))
```

**Phases and compile-time code.** **(sketch)**

```racket
(begin-for-syntax (define table (make-hash)))   ; definitions at phase 1
(define-for-syntax (helper stx) ...)            ; one phase-1 function
(let-syntax ([m (λ (stx) #'1)]) (m))            ; local macros; also letrec-syntax
(define-syntax tag 'compile-time-value)          ; a non-procedure "static binding"
(syntax-local-value #'tag)                       ; read it from another macro
```

**Breaking hygiene, transformers, reflection.** **(sketch)**

```racket
(require (for-syntax racket/syntax))
(format-id #'name "~a-getter" #'name)            ; build an identifier in the user's context
(datum->syntax stx 'it)                          ; give a symbol stx's lexical context
(syntax->datum stx) (syntax-e stx) (syntax->list stx) (syntax-source stx) (syntax-line stx)
(syntax-property stx 'key 'val)                  ; attach metadata that survives expansion
(free-identifier=? #'a #'b) (bound-identifier=? #'a #'b)
(make-set!-transformer proc)                     ; macros that also intercept (set! id e)
(make-rename-transformer #'other)                ; an alias
(define-syntax-parameter it (λ (stx) (raise-syntax-error #f "only inside aif" stx)))
(syntax-parameterize ([it (make-rename-transformer #'tmp)]) body)   ; anaphoric macros, hygienically
(local-expand stx 'expression '())               ; expand a subform now
(raise-syntax-error 'name "message" stx sub-stx)
(generate-temporaries #'(a b))  (with-syntax ([(t ...) ...]) #'(...))
```

**Run-time evaluation.** **(sketch)**

```racket
(define ns (make-base-namespace))
(eval '(+ 1 2) ns)                               ; 3
(define-namespace-anchor a)
(eval 'x (namespace-anchor->namespace a))        ; evaluate against this module's bindings
(expand #'(when 1 2))                            ; fully expand a syntax object
```

Extension points that are macros themselves: `define-match-expander` (match patterns), `define-sequence-syntax` (for-loop sequences), `define-require-syntax` / `define-provide-syntax` (import/export forms), `#%module-begin` / `#%app` / `#%datum` / `#%top` (redefined by languages), and readers (`#lang`, §17). Attributes and pragmas: `(#%declare #:unsafe)`, `(#%declare #:cross-phase-persistent)`, `(#%declare #:empty-namespace)`, and syntax properties.

### 15. Specification and proof syntax

No proof forms. Contracts are the specification language; tests are a library.

**Contracts.** **(sketch, combinators from Reference §8)**

```racket
(provide
 (contract-out
  [amount (and/c number? positive?)]                         ; flat contract on a value
  [sqrt* (-> (>=/c 0) (>=/c 0))]                              ; function: domain -> range
  [greet (->* (string?) (#:greeting string?) string?)]        ; optional and keyword arguments
  [sum (->* () () #:rest (listof number?) number?)]           ; rest arguments
  [withdraw (->i ([acc account?]                              ; dependent: amt depends on acc
                  [amt (acc) (<=/c (balance acc))])
                 [result account?])]
  [fold (case-> (-> procedure? list? any) (-> procedure? any/c list? any))]
  [id (parametric->/c (a) (-> a a))]                          ; parametricity enforced by sealing
  [struct posn ([x real?] [y real?])]
  #:∃ queue                                                   ; existential: make queue abstract
  [empty-q queue]))
(define/contract (f x) (-> integer? integer?) (* x 2))        ; contract at a definition boundary
(with-contract region ([g (-> integer? integer?)]) (define (g x) x))
(define posint/c (and/c exact-integer? positive?))
(or/c #f string?) (listof string?) (vectorof real?) (hash/c symbol? any/c) (box/c number?)
(cons/c a b) (list/c a b) (one-of/c 'a 'b) (symbols 'a 'b) (struct/c posn real? real?)
(struct/dc node [val real?] [next (val) (or/c #f (node/c val))])   ; dependent field contracts
(flat-named-contract 'even even?) (recursive-contract tree/c) (any/c) (none/c) any
(invariant-assertion (listof string?) xs)                     ; check right here, blame this module
```

**Tests.** **(sketch)**

```racket
(module+ test
  (require rackunit)
  (check-equal? (f 2) 4)
  (check-true (even? 4)) (check-false #f) (check-pred string? "s")
  (check-exn exn:fail? (λ () (error "boom")))
  (check-= 0.1 0.1000001 1e-3)
  (test-case "group" (check-not-false (memv 1 '(1 2)))))
```

Run with `raco test file.rkt`. Typed Racket refinements are in Part II, Rosette assertions and queries in Part III. Redex (`#lang racket` + `(require redex)`) adds `define-language`, `reduction-relation`, `define-metafunction`, `define-judgment-form` and `redex-check` for executable semantics ([verification §4](verification.md#4-redex-executable-semantics)).

### 16. Foreign interface

`ffi/unsafe` describes C types as Racket values; no stubs are generated. **(sketch)**

```racket
(require ffi/unsafe ffi/unsafe/define)
(define libm (ffi-lib "libm" '("6" #f)))                    ; load a shared library (with versions)
(define c-sqrt (get-ffi-obj "sqrt" libm (_fun _double -> _double)))
(define-ffi-definer define-c (ffi-lib #f))                   ; #f: the running process
(define-c strlen (_fun _string -> _size))
(define-c qsort (_fun _pointer _size _size (_fun _pointer _pointer -> _int) -> _void))  ; callback
(define-cstruct _point ([x _int] [y _int]))                  ; make-point, point-x, _point-pointer
(define p (malloc 16 'raw))                                  ; modes: 'raw 'atomic 'nonatomic 'interior ...
(ptr-set! p _int 0 42) (ptr-ref p _int 0) (free p)
(_fun #:blocking? #t _int -> _int)                           ; release the runtime during the call
(require ffi/unsafe/runtime-lib)                              ; define-runtime-lib (since 9.3)
```

`#%foreign-inline` (9.2) is an unsafe core form that reaches the Chez Scheme linklet layer directly; the 9.2 notes also mention internal support for a future, more static "ffi2" interface. There is no JavaScript target in the distribution, so no per-target FFI forms.

### 17. Language-specific forms

**Making a `#lang`.** A language is a module plus a reader. **(sketch, per Guide §17.3)**

```racket
;; mylang/main.rkt — the module language: what bindings user modules start with
#lang racket/base
(provide (except-out (all-from-out racket/base) lambda)
         (rename-out [lambda function] [my-module-begin #%module-begin]))
(define-syntax-rule (my-module-begin form ...) (#%module-begin (displayln "start") form ...))

;; mylang/lang/reader.rkt — reuse Racket's reader, swap the module language
#lang s-exp syntax/module-reader
mylang/main

;; user.rkt
#lang mylang
(map (function (x) (* x 2)) '(1 2 3))
```

```racket
#lang s-exp "mylang/main.rkt"      ; use a module language without writing a reader
#lang reader "literal.rkt"         ; use a reader module directly
(module m 'mylang ...)             ; same thing without #lang
```

A reader exports `read` and `read-syntax` (port → module syntax object) and may parse any text; `get-info` lets it supply coloring, indentation and DrRacket buttons ([metaprogramming §7.3](metaprogramming.md#73-readers-lang-chooses-the-parser-too)).

**`@`-expressions** (Scribble notation, also usable in code via `#lang at-exp racket`). **(sketch)**

```racket
#lang at-exp racket
(define name "world")
@string-append{Hello, @|name|!}    ; @f{text} => (f "Hello, " name "!"); @|e| escapes an expression
@~a{x is @(+ 1 2)}                  ; string interpolation by convention
```

**Units:** first-class, separately linkable components with signatures. **(sketch)**

```racket
(define-signature store^ (get put!))
(define-unit memory-store@ (import) (export store^)
  (define h (make-hash)) (define (get k) (hash-ref h k #f)) (define (put! k v) (hash-set! h k v)))
(define-unit app@ (import store^) (export) (put! 'a 1) (get 'a))
(invoke-unit (compound-unit (import) (export)
               (link [((S : store^)) memory-store@] [() app@ S])))
```

**Serializable data:** `(serializable-struct posn (x y))`, `(serialize v)`, `(deserialize d)`; and `#lang web-server` for serializable continuations ([runtime §6](runtime.md#6-serializable-closures-and-continuations)).

### 18. A complete file

A small stack-machine interpreter with a DSL macro, generics, contracts, matching, a loop and tests. **(sketch)**

```racket
#lang racket/base
;; stack-vm.rkt — a tiny stack machine and a notation for programs
(require racket/contract racket/match racket/generic racket/list
         (for-syntax racket/base syntax/parse))
(provide program
         (contract-out
          [run (->* ((listof instr?)) (#:fuel exact-positive-integer?) (listof integer?))])
         (struct-out push) (struct-out op))

(define-generics instr (describe instr))
(struct push (n) #:transparent
  #:methods gen:instr [(define (describe i) (format "push ~a" (push-n i)))])
(struct op (name) #:transparent
  #:methods gen:instr [(define (describe i) (format "op ~a" (op-name i)))])

(struct exn:vm exn:fail (stack))              ; our own exception type

;; (program 1 2 + 3 *) => (list (push 1) (push 2) (op '+) (push 3) (op '*))
(define-syntax (program stx)
  (define-syntax-class item
    #:description "integer or one of + - * dup"
    #:datum-literals (+ - * dup)
    (pattern n:integer #:with code #'(push n))
    (pattern (~and o (~or + - * dup)) #:with code #'(op 'o)))
  (syntax-parse stx
    [(_ i:item ...) #'(list i.code ...)]))

(define (step instr stack)
  (match* (instr stack)
    [((push n) s) (cons n s)]
    [((op 'dup) (cons a s)) (list* a a s)]
    [((op (and name (or '+ '- '*))) (list* b a s))
     (cons ((case name [(+) +] [(-) -] [(*) *]) a b) s)]
    [(_ s) (raise (exn:vm (format "cannot ~a on ~s" (describe instr) s)
                          (current-continuation-marks) s))]))

(define (run instrs #:fuel [fuel 1000])
  (when (> (length instrs) fuel)
    (raise-argument-error 'run "a shorter program" instrs))
  (for/fold ([stack '()]) ([i (in-list instrs)])
    (step i stack)))

(module+ test
  (require rackunit)
  (check-equal? (run (program 1 2 + 3 *)) '(9))
  (check-equal? (run (program 4 dup *)) '(16))
  (check-exn exn:vm? (λ () (run (program +))))
  (check-equal? (map describe (program 7 -)) '("push 7" "op -")))

(module+ main
  (define result
    (with-handlers ([exn:vm? (λ (e) (eprintf "vm error: ~a\n" (exn-message e)) '())])
      (run (program 6 7 *))))
  (printf "~a\n" (first result)))
```

### 19. Syntax that changed recently or is unstable

| Change | Version |
| --- | --- |
| `match` checks non-linear pattern variables under `...` for equality and rejects mixed ellipsis depths ("could cause existing code to fail") | 9.2 (9.1.0.9) |
| `#%foreign-inline` added to the core forms: code that enumerates core forms must handle it | 9.2 |
| Cross-phase persistent modules may quote extflonums, symbols, characters, keywords, vectors, `hasheq` tables, boxes, prefabs | 9.2 (9.1.0.4) |
| `#:on-length-mismatch` for `for` and its variants | 9.1 |
| `thread` gained `#:pool` (parallel threads) and `#:keep 'results`; `black-box`; `decompile-linklet` | 9.0 |
| `define-runtime-lib` (`ffi/unsafe/runtime-lib`); `#lang` teaching languages recommended over the Language dialog | 9.3 |
| `struct` `#:properties` | 8.17.0.4 |
| `match-λ`, `match-λ*`, `match-λ**` | 8.13.0.5 |
| `hash` and `hash*` match patterns; `hash-table` pattern deprecated | 8.11.1.10 |
| `#:do` in `match` clauses | 8.9.0.5 |
| Reading graph structure in `read-syntax` mode (opt-in) | 8.4.0.8 |
| `struct` `#:sealed` | 8.0.0.7 |
| `define-syntax-parse-rule` replaces the deprecated `define-simple-macro` | 7.9.0.22 |
| Racket BC (bytecode VM) no longer distributed; Racket CS (Chez Scheme) is the only build | August 2025 |

Unstable or experimental: Typed Racket refinements and dependent function types (Part II §15), `ffi2` (internal only), RacketScript (community JS compiler, work in progress).

---

## Part II: Typed Racket

`#lang typed/racket` (or `typed/racket/base`) is Racket's reader and expander plus type syntax; everything in Part I is available with optional annotations. Variants: `typed/racket/shallow` (constant-time shape checks at boundaries), `typed/racket/optional` (no enforcement), and `#lang typed/racket #:with-refinements` (experimental refinements).

### 1. Lexical structure

Same reader as Racket. `:` is an ordinary identifier bound by Typed Racket, so `(: f T)`, `[x : T]` and `(define (f) : T ...)` are plain S-expressions. Type names are capitalized by convention (`Integer`, `Listof`).

### 2. Literals and singleton types

Literals have precise types; any number, boolean, string or quoted value written as a type is a singleton type. **(real, TR Reference §1.2)**

```racket
> #t
- : True
> '#:foo
- : '#:foo
> 0
- : Integer [more precisely: Zero]
```

```racket
(: method (U "GET" "POST"))          ; string singleton union (sketch)
(define method "GET")
(: mode (U 'read 'write))            ; symbol singletons
```

### 3. Bindings

**(sketch, forms from TR Reference §2.1)**

```racket
(: x Integer)               ; declare, then define
(define x 5)
(: y : Integer)             ; alternate (: v : t) form
(define y 6)
(define z : Integer 7)      ; inline annotation
(let ([a : Natural 1] [b 2]) (+ a b))
(let-values ([([q : Integer] [r : Integer]) (quotient/remainder 7 2)]) q)
(ann (+ 1 2) Positive-Integer)   ; annotate an expression
```

### 4. Functions

**(sketch, TR Reference §2.1–2.2)**

```racket
(: add (-> Integer Integer Integer))
(define (add a b) (+ a b))
(define (scale [x : Real] [k : Real 2.0] #:offset [off : Real 0]) : Real   ; optional, keyword
  (+ off (* k x)))
(define (sum . [xs : Integer *]) : Integer (apply + xs))                   ; typed rest
(lambda ([s : String]) (string-append s "!"))                              ; - : (-> String String)
(: id (All (A) (-> A A)))                                                  ; polymorphic
(define (id v) v)
(define #:forall (A B) (pair-up [a : A] [b : B]) : (Pairof A B) (cons a b))
(: f (case-> (-> Integer Integer) (-> String String)))                     ; overloaded
(: g (->* (String) (#:n Integer) String))                                  ; optional/keyword type
(: h (-> String * String))                                                 ; rest of String
(let loop : (Listof Natural) ([acc : (Listof Natural) null] [n : Natural 3])
  (if (zero? n) acc (loop (cons n acc) (sub1 n))))
((inst id String) "x")                                                     ; explicit instantiation
```

### 5. Types

**(sketch, grammar from TR Reference §1)**

```racket
Any Nothing Void Boolean True False Symbol Keyword String Char Bytes Null Path Regexp
Number Complex Real Float Flonum Integer Natural Exact-Rational Positive-Integer Zero One Index Fixnum Byte
(U Integer String)                    ; union (untagged, flattened)
(∩ A B)                               ; intersection
(-> Integer Integer)  (Integer -> Integer)       ; function types (prefix or infix ->)
(-> Any Boolean : String)             ; predicate type with a proposition (occurrence typing)
(-> Any Boolean : #:+ Symbol)         ; one-sided proposition: only the true case narrows
(->* (String) (Integer #:k Symbol) #:rest Real String)   ; optional, keyword, rest
(case-> (-> Integer Integer) (-> String String))
(All (A B) (-> A B (Pairof A B)))     ; polymorphism; (All (A ...) ...) for variadic
(Listof Integer) (List Integer String) (Pairof A B) (Vectorof Real) (Immutable-Vectorof A)
(HashTable Symbol Integer) (Immutable-HashTable K V) (Mutable-HashTable K V) (Setof A)
(Boxof A) (Option A)                  ; (Option A) = (U A False)
(Values Integer String)               ; multiple results
(Rec Tree (U Number (Pairof Tree Tree)))   ; recursive type (must be contractive)
(Parameterof A) (Sequenceof A) (Promise A) (Channelof A) (Evtof A) (Futureof A) (Syntaxof A)
(Struct posn) (Prefab key Type ...) (Class ...) (Object ...) (Instance C) (Opaque pred)
'foo  "GET"  42                       ; singleton types
(Refine [n : Integer] (< n 10))       ; experimental refinement (#:with-refinements)
```

Kinds: no user-visible kind system; type constructors are applied with `(T arg ...)`. No type-level functions, mapped or conditional types, or type classes.

### 6. Data type declarations

**(sketch, TR Reference §2.4–2.6)**

```racket
(struct posn ([x : Real] [y : Real]) #:transparent)
(struct (A) node ([val : A] [next : (Option (node A))]))      ; polymorphic struct
(define-type Shape (U Circle Rect))                            ; alias (also generic: (define-type (Tree A) ...))
(struct Circle ([r : Real])) (struct Rect ([w : Real] [h : Real]))
(define-predicate shape? Shape)                                ; derive a runtime predicate
(define-new-subtype Radians (radians Real))                    ; static-only distinct subtype (experimental)
(define-type Color (U 'red 'green 'blue))                      ; enumeration as a singleton union
```

Typed classes use `(Class (init [x Integer]) [get (-> Integer)])` types, with `#:row-var` for row-polymorphic mixins. Generic interfaces (`define-generics`) are not supported (TR Guide §8.4).

### 7. Patterns

`match` works unchanged; narrowing (occurrence typing) also flows through `if`, `cond`, `when`, `match` predicates, `let`-aliases and immutable struct fields. **(real, TR Guide §5.1)**

```racket
(: flexible-length (-> (U String (Listof Any)) Integer))
(define (flexible-length str-or-lst)
  (if (string? str-or-lst)
      (string-length str-or-lst)
      (length str-or-lst)))
```

A user predicate narrows only if its type carries a proposition: `(: listof-string? (-> (Listof Any) Boolean : (Listof String)))`.

### 8. Expressions and control flow

Same forms; loops take result and clause annotations. **(sketch, TR Reference §2.3)**

```racket
(for/list : (Listof Integer) ([i : Integer (in-range 3)]) (* i i))
(for/fold : Integer ([acc : Integer 0]) ([x (in-list '(1 2 3))]) (+ acc x))
(do : Integer ([i : Integer 0 (add1 i)]) ((= i 3) i))
```

### 9–12. Operators, errors, effects, memory

As Racket. Typed-only error forms **(sketch, TR Reference §2.8)**:

```racket
(cast v String)             ; run-time checked conversion: contract error if v is not a String
(assert v string?)          ; narrow by predicate or raise
(with-asserts ([x string?]) (string-length x))
```

`with-handlers`, threads and continuations are typed (`(let/ec k : Integer ...)`). No ownership syntax.

### 13. Modules and the typed/untyped boundary

**(sketch, TR Reference §2.9)**

```racket
(require/typed racket/base                     ; import untyped code with a type (checked by contract)
  [string-length (-> String Index)])
(require/typed "legacy.rkt"
  [parse (-> String (Listof Symbol))]
  [#:struct point ([x : Real] [y : Real])]
  [#:opaque Conn conn?])                       ; an abstract type recognized by a predicate
(require/typed/provide "legacy.rkt" [render (-> String Void)])
(provide parse-config)                         ; exports to untyped code get contracts automatically
(provide: [helper (-> Integer Integer)])
```

### 14. Metaprogramming

Racket macros work in typed modules (types are checked after expansion), but compile-time code is not type-checked, and macros defined in typed modules cannot be used from untyped modules (TR Guide §8.6).

### 15. Specification: refinements and dependent function types (experimental)

**(real, TR Reference §15.1–15.2)**

```racket
#lang typed/racket #:with-refinements
(: safe-ref1 (All (A) (-> ([v : (Vectorof A)]
                           [n : (v) (Refine [i : Natural]
                                            (< i (vector-length v)))])
                          A)))
(define (safe-ref1 v n) (unsafe-vector-ref v n))
> (safe-ref1 (vector "not safe!") 1)
;; Type Checker: ... Expected: (Refine (z₀ : Nonnegative-Integer) (< z₀ (vector-length x₀)))
;;                   Given:    (Refine (z₀ : One) (= 1 z₀))
```

Propositions: type tests, `car`/`cdr`/`vector-length` paths, `and`/`or`/`implies`, linear integer comparisons.

### 16–19.

FFI: `require/typed` over `ffi/unsafe` bindings. A complete typed file follows the Part I example with annotations added. Recent: `typed/racket/shallow` and `typed/racket/optional` (2022, Greenman PLDI 2022); better expected-type propagation for keyword functions (9.1); corrected `asin`/`acos` types that may reject existing code (9.2); polymorphic struct types printed with type arguments (9.2). Refinements, `define-new-subtype` and dependent function types remain under "Experimental Features".

---

## Part III: Rosette

`#lang rosette/safe` is a lifted core of Racket (modules, `lambda`, `let`, `if`/`cond`/`case`, `set!`, `define`, macros, pairs, lists, vectors, boxes, structs, equality, integers, reals, bitvectors); `#lang rosette` exposes all of Racket, where unlifted operations escape symbolic evaluation and may give wrong answers. Lexical structure, literals, bindings, functions, data, patterns and modules are Racket's; only the additions are listed.

### 2. Literals

**(sketch, Rosette Guide §4)**

```racket
(bv 5 8)                 ; an 8-bit bitvector with value 5
(bv #x0f (bitvector 8))  ; width given as a type
(bitvector 32)           ; the type of 32-bit bitvectors
```

### 3. Symbolic constants

**(real, Rosette Guide §3.2.1)**

```racket
(define-symbolic b boolean?)
(define-symbolic i j integer?)              ; same constants every time this form runs
(define-symbolic y integer? #:length 3)     ; a list of 3 constants: (list y$0 y$1 y$2)
(define-symbolic* k integer?)               ; a fresh constant on every evaluation
(define-symbolic f (~> integer? boolean?))  ; an uninterpreted function
```

### 5. Types

Solvable types: `boolean?`, `integer?`, `real?`, `(bitvector n)`, and function types `(~> d ... r)`. Other values (lists, vectors, structs, procedures) can be symbolic only through *unions*, printed as `(union [b #(1)] [(! b) #(2 3)])`.

### 8. Expressions: lifted operators and quantifiers

**(sketch)**

```racket
(! b) (&& a b) (|| a b) (=> a b) (<=> a b)              ; boolean operators on symbolic values
(bvadd x y) (bvsub x y) (bvmul x y) (bvsdiv x y) (bvsle x y) (bvult x y) (bvshl x y) (concat x y) (extract 7 0 x)
(forall (list x) (> (+ x 1) x))  (exists (list x) (= x 0))   ; quantified formulas
(for/all ([v u]) (map add1 v))                           ; evaluate once per union member
```

### 10/15. Assertions, assumptions and queries

**(sketch, Rosette Guide §3.2)**

```racket
(assume (> j 0))                    ; restricts which executions are legal (blame the caller)
(assert (< (- i j) i) "msg")        ; must hold for legal executions (blame the program)
(vc)                                ; the current verification condition
(clear-vc!) (with-vc body)          ; reset / isolate it
(verify expr)                       ; search for a counterexample: (model ...) or (unsat)
(solve expr)                        ; find a model satisfying all assertions (angelic execution)
(synthesize #:forall (list l h) #:guarantee (check-mid impl l h))   ; fill holes for all inputs
(optimize #:minimize (list cost) #:guarantee (assert (> cost 0)))
(evaluate v sol) (sat? sol) (unsat? sol) (model sol) (complete-solution sol consts)
(solve+)                            ; incremental solving
(current-solver (z3)) (current-bitwidth #f)            ; also cvc4, cvc5, boolector, bitwuzla, stp, yices
```

**Synthesis holes** (`rosette/lib/synthax`). **(real, Rosette Guide §2.3.2)**

```racket
(require rosette/lib/synthax)
(define-grammar (fast-int32 x y)
  [expr (choose x y (?? int32?) ((bop) (expr) (expr)) ((uop) (expr)))]
  [bop  (choose bvadd bvsub bvand bvor bvxor bvshl bvlshr bvashr)]
  [uop  (choose bvneg bvnot)])
(define (bvmid-fast lo hi) (fast-int32 lo hi #:depth 2))
(print-forms sol)                   ; print the program with holes filled
```

Also `(?? type)` (a constant hole), `(choose e ...)`, `define-simple-grammar`, `generate-forms`; `rosette/lib/angelic` provides `choose*` and `rosette/lib/destruct` a `destruct` pattern form.

### 19. Changes

Rosette 4 is not backward compatible with the Rosette 1–3 syntax used in the 2013–2014 papers (Guide footnote). Whether Rosette 4 still has the papers' `debug` query was not verified.

---

## Part IV: Rhombus

`#lang rhombus` (dynamic by default) or `#lang rhombus/static` (static mode). Rhombus 1.1 on Racket 9.3. Rhombus modules and Racket modules import each other.

### 1. Lexical structure (shrubbery notation)

The reader produces *shrubberies*: terms, *groups* (roughly a line), *blocks* (after `:`), and *alternatives* (after `|`). Precedence is not the reader's job. **(real, OOPSLA 2023 §3.1)**

```text
⟨term⟩  ::= ⟨item⟩ | ⟨block⟩ | ⟨alts⟩
⟨item⟩  ::= ⟨atom⟩ | ( ⟨group⟩* ) | [ ⟨group⟩* ] | { ⟨group⟩* } | ' ⟨group⟩* '
⟨group⟩ ::= ⟨item⟩* ⟨block⟩? ⟨alts⟩?        — must be nonempty
⟨block⟩ ::= : ⟨group⟩*
⟨alts⟩  ::= ( | ⟨group⟩* )+
```

**Comments.** **(real, Shrubbery §1.2)**

```rhombus
// line comment
/* block comment /* nestable */ */
#// commented_out(group)   // #// comments out the next group
```

`#!` line comments are allowed (scripts). There are no doc comments in the notation; `fun` and `class` accept a `~doc` option that records documentation information.

**Identifiers, keywords, operators.** Identifiers: Unicode alphanumerics, `_` and emoji, not starting with a digit; `#%` prefix for internal names; `#{list-first}` escapes to a Racket identifier. Keywords are `~name` (a distinct datatype, used for options and named arguments). Operators are runs of Unicode symbol/punctuation characters other than the structural ones; an operator cannot end in `:` (unless all colons) or contain `//` or `/*`. Naming convention: snake_case for functions and forms, PascalCase for classes, interfaces, annotations and syntax classes. **(real, Shrubbery §1.1)**

```rhombus
pi  scissor7  π  underscore_case  camelCase     // identifiers
~base  ~stronger_than                          // keywords
+  .  ->  >=  !^$&%$                           // operators
```

Structural characters, not available in operators **(real)**:

```text
( ) [ ] { } '   ; ,   : |   « »  \   "  # @
```

**Layout.** Indentation-sensitive. **(real, Shrubbery §1.3)**

```rhombus
very_long_variable_name
  + also_very_long_variable_name     // indented line starting with an operator continues the group

if is_rotten(apple)
| get_another()                      // | lines up with the form it belongs to
| take_bite()
  be_happy()

match x | 0: let zero = x; x + zero  // same structure on one line; ; separates groups
        | n: n + 1
match x | 0: fun zero():« x »; x + zero() | n: n + 1   // « » delimit a block on one line
```

`,` separates groups inside `()`, `[]`, `{}` and is required between them (trailing comma allowed); `\` at the end of a line continues it; tabs must be used consistently ("mix tabs" error). Juxtaposition: `1+2` is `1 + 2`, but `1 +2` is `1` followed by the number `+2`.

**Keywords.** No reserved words: `def`, `fun`, `class` and the rest are bindings (Rhombus's own forms are macros). The implicit forms used when a term has no name **(real, Rhombus Reference §2.1)**:

```text
#%literal  #%parens  #%brackets  #%braces  #%quotes  #%call  #%index
#%comp  #%juxtapose  #%block  #%alts  #%module_block  #%interaction  #%dynamism
```

Main forms exported by `rhombus` (not exhaustive): `def let fun operator macro class interface veneer enum namespace annot import export module block if cond when unless match guard guard.let for each try throw check mutable use_static use_dynamic parameterize values`.

### 2. Literals

**(real, Shrubbery §2.2 and §1.1; sketch where marked)**

```rhombus
0  42  -42  1_048_576           // integers, _ separates digits
3.14157  .5  6.022e23            // floats
0xf00ba7ba2  0o377  0b1001       // hex, octal, binary integers
1/2                              // exact fraction (an immediate number, not division)
#inf  #neginf  #nan              // special floats
#true  #false  #void             // booleans and the void value
"This is a string,\n just like you'd expect"   // Racket escapes, plus \U with up to 6 digits; no literal newline
#"a byte string"
#{list-first}  #{1.0t0}          // escape to any non-pair Racket S-expression
```

```rhombus
Char"a"                          // a character (sketch)
#'hello  #'~kw                   // symbol and keyword values
[1, 2, 3]                        // list (persistent, O(log n) access and append)
{"a": 1, "b": 2}                 // map
{"alice", "bob"}                 // set
Array(1, 2, 3)  MutableList(1, 2)  MutableMap{"a": 1}  PairList[1, 2, 3]
0..5  0..=5  0<..5  0..  ..      // ranges: exclusive, inclusive, open start, unbounded
rx'upper+'                       // regular expression
'fun () $body'                   // quoted code (a syntax object), not a string
@str{1 + 1 is @(1 + 1).}         // "1 + 1 is 2.": @-notation for multi-line text and interpolation
```

### 3. Bindings and declarations

**(real, Rhombus Reference §3.6–3.8, abridged)**

```rhombus
def pi = 3.14
def pi:                          // block form: definitions then a result
  let tau = 6.28
  tau/2
def [x, y, z] = [1+2, 3+4, 5+6]  // any binding pattern
def ns :: List = [1+2, 3+4, 5+6] // checked annotation
block:
  let v = 1                      // let: visible only after it; may rebind the same name
  fun get_v(): v
  let v = v+1
  [get_v(), v]                   // [1, 2]
def mutable count = 0            // mutable variable
count := count + 1               // assignment
def mutable n :: Int = 0         // assignments must satisfy Int
let _ as x = 10                  // as: name the whole match (1.1)
namespace geometry:
  export: pi
  def pi = 3.14
def geometry.tau = 2 * geometry.pi   // extend a namespace
```

### 4. Functions

**(real, Rhombus Reference §4.1–4.2 and Guide, abridged)**

```rhombus
fun f(x): x+1
fun f(x, y = x+1): [x, y]                       // default; may refer to earlier arguments
fun transform([x, y],                            // destructuring parameter
              ~scale: factor = 1,                // keyword argument with default
              ~dx: dx = 0):
  [factor*x + dx, y]
transform([1, 2], ~dx: 7)
fun hello :: String                              // multi-case function with one result annotation
| hello(name): "Hello, " +& name
| hello(first, last): hello(first +& " " +& last)
fun is_sorted(lst)
| is_sorted([]): #true
| is_sorted([head]): #true
| is_sorted([head, next, & tail]): head <= next && is_sorted([next, & tail])   // & rest pattern
fun things_to_say() :: (String, String): values("Hi", "Bye")                   // two results
fun (x): x + 1                                   // anonymous function
(_ + 1)                                          // function shorthand: fun (x): x + 1
[1, 3, 2].sort((_ > _))
[3, 1, 2] |> List.sort(_) |> ([0] ++ _ ++ [100]) // pipeline (pipe-forward)
#false ?> List.length                            // ?> : like |> but #false passes through
math.abs <| -4                                   // reverse application
f(& [1, 2])                                      // spread a list into a call (sketch)
```

Options in a function body: `~name`, `~who`, `~doc`, `~unsafe`. Methods are called with `.`: `["a", "b"].length()`.

### 5. Types: annotations

Annotations are run-time checks that also carry *static information*. `::` checks (and converts, for converter annotations); `:~` only asserts static information. **(sketch, Rhombus Reference §5.4)**

```rhombus
fun repeat(str :: String, n :: Nat) :: List: ...
def x :~ Posn = make()          // trust without checking
Int  Nat  NonnegInt  Real  Number  Flonum  String  ReadableString  Symbol  Boolean  Any  Never
List.of(Int)  Map.of(String, Int)  Array.of(Int)  Posn.of(Int, Int)
maybe(Int)                      // Int or #false
Int || String                   // union;  && for intersection
Any.of("hello", "goodbye")      // literal values
matching([_, _])                // values matching a binding pattern
satisfying(fun (x): x > 0)      // a predicate
converting(fun (s :: String) :: Int: String.to_int(s))   // converts on success
annot TwoInt = [Int, Int]       // define an annotation (1.0.0.1; annot.def in rhombus/meta, 1.1)
v is_a Int   v !is_a Int        // test
```

Static mode: under `use_static` or `#lang rhombus/static`, `.`, `[]`, `++`, `in`, `with` and `for` must be resolvable from static information, and calls with the wrong arity are compile errors. **(real, Rhombus Reference §2.2)**

```rhombus
> fun still_bad_lookup(ps :~ List):
    use_static
    ps[0].x
x: no such field or method (based on static information)
```

### 6. Data type declarations

**(sketch, grammar from Rhombus Reference §6)**

```rhombus
class Posn(x, y)                          // constructor, annotation, pattern and namespace
class Line(p1 :: Posn, p2 :: Posn)
class Account(owner, mutable balance = 0, ~currency: currency = #'usd, private secret = 1):
  nonfinal                                // allow subclasses (classes are final by default)
  method deposit(amt): balance := balance + amt
  property total: balance
  constructor (owner): super(owner)       // custom constructor
class Savings(rate):
  extends Account
  override method deposit(amt): super.deposit(amt * (1 + rate))
interface Shape:
  abstract method area()
  method describe(): "area " +& area()
class Square(side):
  implements Shape
  override method area(): side * side
enum Color | red | green | blue           // symbols #'red ... with annotation and patterns
veneer Point2(this :: Pair): ...          // static-only view over an existing representation
p with (x = 10)                           // functional update (static)
```

Other class clauses: `field`, `immutable`, `private`/`protected` members, `final`, `abstract`, `internal`, `opaque`, `prefab`, `authentic`, `serializable`, `binding`, `annotation`, `expression`, `reconstructor`, `dot`, `static_info`.

### 7. Patterns (binding forms)

**(real and sketch, Rhombus Reference §5.2)**

```rhombus
match v
| 0: "zero"                               // literal
| n :: Int when n > 4: "big"              // annotation + guard
| [x, y]: x + y                           // list of exactly two
| [head, & tail]: head                    // rest
| [x, ...]: [x + 1, ...]                  // repetition
| Posn(x, y): x                           // class pattern
| {"alice": p}: p                         // map with key
| 3 || 4: "some"                          // or-pattern
| [_, _] && whole: whole                  // and-pattern names the whole value
| ([a, b], c): a                          // several values (multiple-value match)
| Greek.alpha: "enum member"
| 'go ~fast': "syntax pattern"            // match quoted code
| _: "anything"
| ~else: "fallback"
[1, 2, 3] matches [_, _, _]               // #true
guard.let [_, _, third, & _] = xs | println("too short")
```

### 8. Expressions and control flow

**(real and sketch, Rhombus Reference §5.1, §8.8)**

```rhombus
if x > 0 | "pos" | "nonpos"
cond
| is_raining(): take_umbrella()
| ~else: wear_hat()
when ok | println("yes")
unless ok | println("no")
block:
  let one = 1
  one + one
guard x > 0 | println("negative")         // early exit from the enclosing block
for (v in ["a", "b", "c"]): println(v)
for List (i in 0..3): i * i               // comprehension: reducer List
for Map (i in 0..3): values(i, i +& "!")
for values(sum = 0) (i in [2, 3, 4]): sum + i   // fold
for:
  each i in 0..3
  skip_when i == 1                        // continue
  break_when i == 2                       // break
  keep_let j = i * 2
  println(j)
[x + 1, ...]                              // repetition: map without a loop
```

### 9. Operators

Precedence is declared per operator through *operator orders*; operators with no declared relationship cannot be mixed without parentheses (a syntax error asks for disambiguation). Orders from the Rhombus Meta Reference §6 **(real, abridged)**, strongest first where related:

| Order | Operators | Declared relationships |
| --- | --- | --- |
| `member_access` | `.` `?.` | stronger than everything (`~other`) |
| `exponentiation` | `**` | right-associative; stronger than multiplication, addition, comparison |
| `multiplication` | `*` `/` | stronger than addition, comparison |
| `integer_division` | `div` `rem` `mod` | stronger than addition, comparison; unrelated to `*` `/` `**` |
| `addition` | `+` `-` | stronger than comparison |
| `bitwise_negation` … `bitwise_test` | `bits.not` `bits.and` `bits.or` `bits.(<<)` `bits.(>>)` `bits.(?)` | chained: negation > conjunction > disjunction > shift > test; all stronger than comparison |
| `enumeration` | `..` `..=` `<..` | weaker than arithmetic |
| `concatenation` | `++` `+&` | weaker than comparison, enumeration, arithmetic (as declared) |
| `order_comparison` | `<` `<=` `>` `>=` `.<` `.<=` `.>` `.>=` | |
| `equivalence` | `==` `!=` `===` `.=` `.!=` `is_now` `is_a` `matches` `in` | `!` is stronger than equivalence |
| `logical_negation` | `!` | |
| `logical_conjunction` | `&&` | weaker than comparison, concatenation, enumeration, arithmetic, `!` |
| `logical_disjunction` | `\|\|` | weaker than all of the above and `&&` |
| `pipeline` | `\|>` `?>` `<\|` | weaker than everything |
| `assignment` | `:=` | weaker than everything |

`==` is structural equality, `===` identity, `.=` numeric equality, `is_now` equality on current mutable contents. User-defined operators **(real, Rhombus Reference §4.4)**:

```rhombus
operator x ^^^ y:
  x +& y +& x
operator ^^^:
  ~weaker_than: arithmetic
| x ^^^ y: x +& y +& x
| ^^^ y: "--" +& y +& "--"               // prefix case of the same operator
> 1 ^^^ 2 + 3
"151"
```

Options: `~order`, `~stronger_than`, `~weaker_than`, `~same_as`, `~same_on_left_as`, `~same_on_right_as`, `~associativity` (`~left`, `~right`, `~none`); `operator_order.def` defines new orders.

### 10. Errors

**(sketch, Rhombus Reference §10.1–10.2)**

```rhombus
throw Exn.Fail("bad input", Continuation.Marks.current())   // any value can be thrown; Exn(message, marks)
error(~who: #'parse, "bad token")
try:
  ~initially: println("in")
  risky()
  ~catch exn :: Exn.Fail.Contract: "contract"
  ~catch _: #false
  ~finally: println("out")         // runs on any exit, including continuation jumps
check 1 + 1 ~is 2                  // unit-test form; also ~throws, ~matches, ~is_a, ~prints_like
```

### 11. Effects, async and concurrency

**(sketch, Rhombus Reference §10.3–10.4, §15)**

```rhombus
Continuation.prompt:               // a prompt; ~catch receives escaped values
  ...
Continuation.capture k: ...        // capture a composable continuation up to the prompt
Continuation.in k: ...             // run a body inside a captured continuation
Continuation.escape(v)             // deliver values to the nearest prompt
Continuation.with_mark key = val: ...   // continuation marks
Continuation.barrier: ...
def size = Parameter.make(10)
parameterize { size: 11 }: size()  // dynamic binding
def t = thread:                    // coroutine thread; ~pool: #'own for a parallel thread
  work()
t.wait()                           // also t.kill(), t.break(), t.send(v)
```

Channels, semaphores, synchronizable events and custodians mirror Racket's (Reference §15–16).

### 12. Ownership and memory

None. `mutable` fields and variables, `MutableList`/`MutableMap`/`Array` versus persistent `List`/`Map`/`Set`; `:= ~cas old ~to` for atomic compare-and-set on mutable fields; weak references and will executors as library classes; unsafe mode via `~unsafe` options (Reference §2.4).

### 13. Modules and visibility

**(real, Rhombus Guide §4)**

```rhombus
#lang rhombus
import:
  "cake.rhm" open                  // open: use exports unqualified
  "db/lookup.rhm"                  // qualified as lookup.name
  rhombus/meta open                // macro-definition forms (also brings Rhombus to compile time)
export:
  print_cake
  all_from(rhombus):
    except #%module_block
module main:                       // submodule run when this file is the program
  greeting()
```

`import` modifiers (Rhombus Reference §3.3): `as`, `open`, `only`, `except`, `rename`, `expose`, `only_space`, `except_space`, `meta`, `only_meta`, `meta_label`, `only_meta_label`; `export` supports `all_from`, `all_defined`, `rename`, `except`. Class members use `private`/`protected`; everything not exported from a module is private.

### 14. Metaprogramming syntax

**(real, Rhombus Guide §6.2, §9.1; OOPSLA 2023)**

```rhombus
import: rhombus/meta open
macro 'thunk: $(body :: Block)':   // template-only macro; '…' is a syntax pattern, $ escapes
  'fun () $body'
macro '$left no_fail':             // infix (postfix here), with declared precedence
  ~weaker_than: /
  'try:
     $left
     ~catch _: #false'
expr.macro '$obj . $(field :: Identifier)': resolve_dot(obj, field)   // arbitrary compile-time code
bind.macro '$env ⊢ $expr': '[$env :: Env, $expr :: Expr]'             // a new pattern form
decl.macro 'module_block: $form; ...':                                 // a new #%module_block
  '#%module_block:
     println($(form.to_source_string()))
     ...
     $form
     ...'
match '1 + 2 + 3'
| '$a + $b + 3': [a, b]            // ['1', '2']
```

Also `defn.macro`, `annot.macro`, `repet.macro`, `syntax_class`, `space.enforest` (new binding spaces), `meta:` blocks for compile-time definitions, `syntax_meta.is_static`, and `#lang shrubbery "lang.rhm"` for new languages.

### 15–17.

No proof syntax; annotations and `check` are the specification tools. FFI: the `ffi` library (`rhombus/ffi`, not read for this page). Language-specific: repetitions (`...` in ordinary expressions), binding spaces (one name as constructor, pattern and annotation), `@` text notation.

### 18. A complete file

**(sketch)**: the class, `match`, `for`, `guard` and `check` forms follow the Reference; the `stock:` macro pattern and `Map.values()` in static mode were not checked against the Reference.

```rhombus
#lang rhombus/static
import:
  rhombus/meta open

export:
  Inventory
  restock

class Item(name :: String, mutable qty :: Nat)

class Inventory(items :: Map.of(String, Item)):
  method count(name :: String) :: Nat:
    match items.maybe[name]
    | #false: 0
    | it :: Item: it.qty
  method low(threshold :: Nat) :: List.of(String):
    for List (it in items.values()):
      keep_when it.qty < threshold
      it.name

fun restock(inv :: Inventory, name :: String, n :: Nat) :: Nat:
  guard n > 0 | error(~who: #'restock, "amount must be positive")
  match inv.items.maybe[name]
  | #false: error(~who: #'restock, "unknown item")
  | it :: Item:
      it.qty := it.qty + n
      it.qty

macro 'stock: $(name :: Term) x $(qty :: Term); ...':
  'Inventory({ $name: Item($name, $qty), ... })'

module test:
  def inv = stock: "nail" x 3; "bolt" x 10
  check inv.count("nail") ~is 3
  check inv.low(5) ~is ["nail"]
  check restock(inv, "nail", 4) ~is 7
  check restock(inv, "nail", 0) ~throws "positive"
```

### 19. Recent changes

Rhombus 1.0 (2026-06-22) and 1.1 (2026-08-17). 1.1 added `annot` / `annot.def` (define annotations without meta-time code), the `as` binding form, inherited names bound through the superclass reference in `class`, and scope adjustments in `space.enforest`. Static mode is opt-in per module or block (`use_static`, `#lang rhombus/static`).

---

## Sources

All fetched 2026-12-20 (version shown on each page: Racket 9.3, Rhombus 1.1+9.3).

- Racket Reference: [1.3 The Reader](https://docs.racket-lang.org/reference/reader.html) (read in full), [1.2 Syntax Model](https://docs.racket-lang.org/reference/syntax-model.html) (§1.2.3.1 core forms), [5.1 struct](https://docs.racket-lang.org/reference/define-struct.html), [9 Pattern Matching](https://docs.racket-lang.org/reference/match.html), [10.4 Continuations](https://docs.racket-lang.org/reference/cont.html), [11.1 Threads](https://docs.racket-lang.org/reference/threads.html), [11.5 Places](https://docs.racket-lang.org/reference/places.html), [8 Contracts](https://docs.racket-lang.org/reference/contracts.html) (skimmed); plus the pages listed in this folder's other Sources sections.
- Racket Guide: chapters on modules, contracts, macros, languages, control and concurrency (see [metaprogramming](metaprogramming.md#sources), [effects](effects.md#sources)).
- [syntax/parse](https://docs.racket-lang.org/syntax/stxparse.html): introduction, patterns, specifying syntax, `define-syntax-parse-rule`.
- Typed Racket Reference: [type reference](https://docs.racket-lang.org/ts-reference/type-ref.html), [special forms](https://docs.racket-lang.org/ts-reference/special-forms.html), [Experimental Features](https://docs.racket-lang.org/ts-reference/Experimental_Features.html); Typed Racket Guide (all pages).
- Rosette Guide: [3.2 Solver-Aided Forms](https://docs.racket-lang.org/rosette-guide/ch_syntactic-forms_rosette.html), [Rosette libraries](https://docs.racket-lang.org/rosette-guide/sec_rosette-libs.html), datatype sections.
- Shrubbery Notation: [Quick Overview](https://docs.racket-lang.org/shrubbery/example.html), [Token Parsing](https://docs.racket-lang.org/shrubbery/token-parsing.html).
- Rhombus Reference: [index](https://docs.racket-lang.org/rhombus-reference/index.html), [Implicit Forms](https://docs.racket-lang.org/rhombus-reference/implicit.html), [Static and Dynamic Lookup](https://docs.racket-lang.org/rhombus-reference/Static_and_Dynamic_Lookup.html), [Definitions](https://docs.racket-lang.org/rhombus-reference/Definitions.html), [Functions](https://docs.racket-lang.org/rhombus-reference/ref-function.html), [Function Calls](https://docs.racket-lang.org/rhombus-reference/ref-function-call.html), [Operators](https://docs.racket-lang.org/rhombus-reference/ref-operator.html), [Conditionals](https://docs.racket-lang.org/rhombus-reference/Conditionals.html), [Matching](https://docs.racket-lang.org/rhombus-reference/Matching.html), [Iteration](https://docs.racket-lang.org/rhombus-reference/Iteration.html), [Classes](https://docs.racket-lang.org/rhombus-reference/class.html), [Exceptions](https://docs.racket-lang.org/rhombus-reference/Exceptions.html), [Annotations](https://docs.racket-lang.org/rhombus-reference/Annotations.html), [Equality](https://docs.racket-lang.org/rhombus-reference/Equality.html), [Dot](https://docs.racket-lang.org/rhombus-reference/Dot.html), [Threads](https://docs.racket-lang.org/rhombus-reference/thread.html), [Guards](https://docs.racket-lang.org/rhombus-reference/Guards.html), [Unit Testing](https://docs.racket-lang.org/rhombus-reference/Unit_Testing.html), [Naming Conventions](https://docs.racket-lang.org/rhombus-reference/naming-convention.html); Rhombus Meta Reference [6 Operator Orders](https://docs.racket-lang.org/rhombus-meta/Operator_Orders.html); Rhombus Guide pages on maps, sets, arrays, lists, modules, repetitions, ranges, string interpolation, function shorthand.
- Release notes: [Racket v9.1](https://blog.racket-lang.org/2026/02/racket-v9-1.html), [v9.2](https://blog.racket-lang.org/2026/05/racket-v9-2.html), [v9.3](https://blog.racket-lang.org/2026/08/racket-v9-3.html), v9.0 and Rhombus v1.1 via the [blog](https://blog.racket-lang.org/).

Not verified: no code on this page was run. Marked "(unverified)" or "not checked": `scribble/srcdoc`, the `threading` package, the exact `#:on-length-mismatch` values, the Rhombus `ffi` library, and the full Rhombus `export` grammar. The Racket Reference's full contract, class and unit grammars were skimmed, not read.
