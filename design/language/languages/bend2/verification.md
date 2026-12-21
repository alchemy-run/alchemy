# Bend 2: verification

Laws, proofs by rewriting, the LAWS/PROOF workflow, the two checkers and checker speed. Back to [overview](overview.md). Equality types are on [type-system](type-system.md#5-equality-types); BendTT's consistency theorems on [type-system: BendTT](type-system.md#9-bendtt-type--type-consistent-by-affinity).

---

## Laws and proofs

A `law` states a type; the `def` of the same name is a term of that type. `{a == b : T}` is propositional equality, `{==}` is reflexivity (both sides compute to the same term), and `%e : P` rewrites with `e : {a == b : T}` where `P` is the goal with `_` marking the hole. A recursive call is the induction hypothesis. There are no tactics and no proof search.

```python
law comm:
  for +a: Nat
  for +b: Nat
  {add(a, b) == add(b, a) : Nat}

def comm(a, b):
  match a:
    case 0n:
      zero(b)                                    # lemma: {b == add(b, 0n)}
    case 1n+p:
      %succ(b, p) : {1n+add(p, b) == _ : Nat}
      %comm(p, b) : {1n+add(p, b) == 1n+_ : Nat}
      {==}
```

Laws can quantify with side conditions and ask for witnesses:

```python
law page_after_blank:
  for +page: String
  exs head: String                                         # witness returned as (head, proof)
  {head ++ ("\r\n\r\n" ++ page) == Srv.http_response(page) : String}

def Laws.page_after_blank(page):
  ("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close", {==})
```

Other proof forms: `match e:` with no cases closes a branch where `e : Empty`; `?name` prints the goal; `?TODO` leaves it open; `Equal.sym/trans/cong` live in Base.

## The LAWS.bend / PROOF.bend workflow

The convention that Bend markets hardest. The human owns `LAWS.bend` (claims, imports the code, proves nothing) and any `SPEC.bend` helpers the claims are stated in. The AI owns `main.bend` and `PROOF.bend`. `bend PROOF.bend` is the gate: `ALL PROOFS CHECK` or `SOME PROOFS FAIL`.

```python
# LAWS.bend  (human)
import Base
import ./main.bend as Sort
import ./SPEC.bend as Spec

law sort_sorted:
  for +xs: List<&2, Nat>
  Spec.Sorted(Sort.sort(xs))

law sort_perm:
  for +x  : Nat
  for +xs : List<&2, Nat>
  {Spec.count(x, Sort.sort(xs)) == Spec.count(x, xs) : Nat}
```

```python
# PROOF.bend  (AI)
import Base
import ./main.bend as Sort
import ./LAWS.bend as Laws

def Laws.sort_sorted(xs):
  # ... induction on xs, using the evidence le_case returns
```

(`le_case` is on [type-system: pattern matching](type-system.md#3-pattern-matching).) Rules the tool enforces: a `PROOF.bend` beside a `LAWS.bend` must import it; a law with no def is an open claim (fails the gate); a proof that depends on `@unsafe` or foreign code fails the gate and is named. A law left open in one module may be filled in another as `def M.name(..)`, so proofs can ship separately. The demo README states the principle: "a claim must not rely on an editable helper to say what it means".

Two field reports matter. Taelin conceded on HN that laws "only protect what you remember to write". An independent hands-on review found the gate caught an injected off-by-one that sample tests missed, but needed 93 lines of laws and proofs for a 30-line guard, and found U32 arithmetic impractical to prove (only "a few percent" of a real program was in the provable surface).

## The `--verdict` kernel

`bend2/bendtt.lean` (~4,000 lines, Lean v4.34.0, no axioms beyond Lean's) is the kernel, its parser, a `main`, the declarative theory, and the proofs. The theorems are about `Book.check`, the function `main` runs, so "no model stands between the two".

```bash
bend PROOF.bend --verdict     # bend2 checks; safe.ts translates to BendTT text; Lean kernel rechecks
bend PROOF.bend -o PROOF.bendtt   # write the translation so a human can read what a law states
```

| Layer | Proved? |
| --- | --- |
| BendTT kernel in Lean | Yes |
| `bend.ts` (the default checker) | No; "has no proof and may have bugs" |
| Parser and the TS translation (`safe.ts`) to BendTT | No |
| Compiler and C/JS runtimes | No |

The kernel (`bend2/bend.ts`) is human-written; the compiler (`comp.ts`) is "99% AI-written and not yet fully audited". Taelin's launch post warned that "the kernel drifted, so early days exploits are not impossible", and offered a $10k bounty for proving a falsehood. The CHANGELOG records several closed proofs of `Empty` found after launch (a nat-literal pattern against a constructor's arity, template self-instantiation, a user-declared `Nat` admitting `1n`), all fixed in the default checker. The two-checker design is what caught them.

## Checker speed and caching

Bend's headline claim is a fast checker, achieved by no inference, no unification, no tactics, no search. Pinned numbers (M4 Max, 2026-09-09, from `bench/checker/_pin_`):

| Bench | Isabelle | Agda | Lean | Rocq | Bend |
| --- | --- | --- | --- | --- | --- |
| `defs_12800` | >300 s | >300 s | 36.2 s | 6.0 s | 0.30 s |
| `generics_3200` | >300 s | >300 s | 19.2 s | 6.0 s | 0.38 s |
| `proofs_3200` | >300 s | >300 s | >300 s | 9.5 s | 0.83 s |
| `trees_400` | 8.5 s | 3.3 s | 1.3 s | 1.3 s | 0.61 s |

These are machine-generated stress files, not real libraries; the Isabelle numbers were carried over from an older pin. WONTFIX is explicit that the checker is not β-optimal and some terms are exponential; the answer is "fix the representation" (open a value before copying it, keep large constants abstract). Conversion compares both sides with no def unfolded first, and shares equal subterms by class (a Merkle-root equality went from 2^32 steps to 0.07 s; mechanism on [metaprogramming: sharing cells](metaprogramming.md#sharing-cells-conversion-is-a-graph-walk)). `tools/bend-cache` adds a per-def proof cache keyed by hashes of what each check read, not by file or imports.

## What we take

- **Laws as a first-class declaration, checked on every edit,** and the LAWS/SPEC/PROOF split: human-owned claims and spec helpers, agent-owned code and proofs, one gate command. This maps directly onto Domain invariants and resource contracts ([design.md §9.1](../../design.md#91-laws)), and the "claims may not depend on editable helpers" rule should be a gate ([§13.3](../../design.md#133-gates)).
- **A two-checker trust story**: a fast everyday checker plus a small, independently verified kernel that rechecks on demand. This fits our verdict grades ([§3](../../design.md#3-principles), [§9.2](../../design.md#92-trust)).

## What we leave

- **An unaudited, AI-written compiler** as an acceptable trust base; our backends must agree with the kernel's semantics by test and, eventually, by proof.

## Questions for us

1. Should `law` files have **ownership** semantics in our store, like LAWS.bend vs PROOF.bend: a gate that rejects an agent's edit to a law or to anything a law's statement depends on ([open question 18](../../design.md#open-question-18-where-code-lives), [§13.3](../../design.md#133-gates))?
2. Bend's checker-speed claims rest on zero inference. How much of our inference can live in an elaborator outside the trusted kernel while keeping kernel recheck cheap enough for every edit ([§9.3](../../design.md#93-caching-and-early-cutoff))?

## Sources

- Guide: https://github.com/bendlang/bend/blob/main/guide/GUIDE.md
- README: https://github.com/bendlang/bend/blob/main/README.md
- WONTFIX: https://github.com/bendlang/bend/blob/main/WONTFIX.txt
- CHANGELOG (2.0.0–2.0.41): https://github.com/bendlang/bend/blob/main/CHANGELOG.md
- Demo README and laws/proofs: `demos/app_win_is_bug_2d/README.md`, `demos/app_win_is_bug_2d/LAWS.bend`, `demos/proof_insertion_sort/{LAWS,SPEC,main}.bend`, `demos/io_http_server/{LAWS,PROOF}.bend`
- Tool README: `tools/bend-cache/README.md`
- Checker bench pins: https://github.com/bendlang/bend/blob/main/bench/checker/_pin_/apple_m4_max.txt
- 2026-09-16 launch post: https://x.com/VictorTaelin/status/2100374221671051472
- Hacker News launch thread: https://news.ycombinator.com/item?id=49746163
- AkitaOnRails hands-on review: https://akitaonrails.com/en/2026/09/19/new-ai-language-just-released-bend-2/
- Caveat: checker benchmarks are synthetic generated files.
- Full list: [overview](assessment.md#sources)
