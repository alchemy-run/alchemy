# SPARK: the assurance levels (stone to platinum)

SPARK gives verification a ladder with five named rungs: **stone** (the code is valid SPARK), **bronze** (flow analysis: no uninitialised reads, declared data flow respected, no aliasing interference, functions terminate), **silver** (proof of absence of run-time errors, AoRTE), **gold** (proof of chosen key integrity properties) and **platinum** (full functional correctness). Each rung includes the previous ones, each maps to a GNATprove mode, and AdaCore's adoption guidance recommends bronze for as much code as possible, silver as the default for critical code, gold for selected properties and platinum only where needed. The ladder is unique to SPARK among the languages in this research and is the main reason this extra page exists: it turns "formal verification" from a yes/no into an adoption plan with costs per step.

Back to [overview](overview.md). Mechanisms are explained on [verification](verification.md).

Quotes marked **(real)** come from the SPARK User's Guide (UG) level pages, which are included verbatim in AdaCore's "Implementation Guidance for the Adoption of SPARK" (`docs/guidance/main.rst` in the SPARK repository).

---

## The ladder

**(real, guidance "Choosing an Assurance Target")**

```text
1. SPARK stone    - valid SPARK
2. SPARK bronze   - initialization and correct data flow
3. SPARK silver   - absence of run-time errors (AoRTE)
4. SPARK gold     - proof of key integrity properties
5. SPARK platinum - full functional proof of requirements
```

"Each target builds on the previous one, so that the code subject to SPARK gold should be a subset of the code subject to SPARK silver, which itself is a subset of the code subject to SPARK bronze." The guidance advises "SPARK stone only as an intermediate target during adoption, SPARK bronze for as large a part of the code as possible, SPARK silver as the default target for critical software (subject to costs and limitations), SPARK gold only for a subset of the code subject to specific key integrity (safety/security) properties." Platinum "is not recommended during initial adoption".

| Level | Command | What is guaranteed | What the user writes |
| --- | --- | --- | --- |
| Stone | `gnatprove --mode=check_all` | Code respects the SPARK subset: no side effects in plain functions, pointer ownership, no controlled types, ... | `SPARK_Mode` markers; `Side_Effects` aspects; rewrites of pointer-heavy code |
| Bronze | `--mode=flow` | No uninitialised reads; no interference between parameters and globals; declared `Global`/`Depends` respected; functions terminate (with exceptions noted below) | Optionally `Global`/`Depends`; justifications for false alarms |
| Silver | `--mode=all` | No run-time error: no overflow, index, range, division, discriminant, null, predicate or assertion failure; no unexpected exception | Preconditions mirroring defensive checks, precise types, loop invariants |
| Gold | `--mode=all` | Chosen integrity properties: data invariants, safety automata, security properties | Predicates, invariants, `Post`, `Contract_Cases`, ghost models |
| Platinum | `--mode=all` | Full functional specification proved | Complete contracts, ghost models, lemmas |

"SPARK silver and SPARK gold use the same switches. Indeed, the difference between these targets is not in how GNATprove is run, but in the objectives of verification." The levels are about which *properties* the user has chosen to state and discharge, not about separate tools.

## Stone: valid SPARK

The check is syntactic and semantic legality against the SPARK RM. **(real, UG)** "valid SPARK code may still be incorrect in many ways, such as raising run-time exceptions." The costs listed: "Pointer-heavy code needs to be rewritten to follow the ownership policy or to hide pointers from SPARK analysis, which may be difficult. The initial pass may require large, but shallow, rewrites". GNATmetric counts how many lines are SPARK.

A typical stone violation **(real, explain code E0005)**:

```ada
function F return Integer is
begin
   X := 1; -- error: write to global variable in function
   return 2;
end F;
```

## Bronze: initialisation and data flow

**(real, UG)** "The SPARK code is guaranteed to be free from a number of defects: no reads of uninitialized variables, no possible interference between parameters and global variables, no unintended access to global variables, no infinite loop or recursion in functions."

The UG is precise about where bronze's guarantees stop. They do not extend to code annotated `Skip_Flow_And_Proof`, to branches ending in `pragma Assert (False)`, to exception handlers, to objects with `Relaxed_Initialization`, or to termination specified with `Always_Terminates` with a non-static condition, `Subprogram_Variant`, `Loop_Variant` or `Exceptional_Cases`; those need silver. Flow analysis "is, by construction, limited to local understanding of the code, with no knowledge of values (only code paths) and handling of composite variables is only through calls, rather than component by component, which may lead to false alarms." Analysis "may take a long time, up to an hour on large programs, but it is guaranteed to terminate."

## Silver: absence of run-time errors

**(real, UG)** "The goal of SPARK silver is to ensure that the program does not raise an unexpected exception at run time. Among other things, this guarantees that the control flow of the program cannot be circumvented by exploiting a buffer overflow, or integer overflow."

The method is to turn defensive checks into preconditions: "defensive code that checks the range of inputs is modeled by a precondition of the form `Input_X in Low_Bound .. High_Bound`." A proved program can then be compiled without checks (`-gnatp`). Silver "can be used to comply with the objectives of certification standards in various domains (DO-178C in avionics, EN 50128 in railway, IEC 61508 ..., ECSS-Q-ST-80C in space, IEC 60880 in nuclear, IEC 62304 in medical, ISO 26262 in automotive). To date, the use of SPARK has been qualified in an EN 50128 context."

Limits named by the UG: analysis "may take a long time, up to a few hours, on large programs"; "Even if a property is provable, automatic provers may nevertheless not be able to prove it ... In practice, these limitations mostly show up on non-linear integer arithmetic (such as division and modulo) and floating-point arithmetic."

A silver session in miniature: the binary search fails index and postcondition checks without invariants and proves clean with them ([verification §5](verification.md#5-loops)).

## Gold: key integrity properties

**(real, UG)** "The goal of SPARK gold is to ensure key integrity properties such as maintaining critical data invariants throughout execution and guaranteeing that transitions between states follow a specified safety automaton. Typically these properties derive from software requirements."

The tools are type predicates, preconditions, postconditions and ghost models. A protocol as a ghost automaton **(real, UG "Models of Control Flow")**:

```ada
type Mailbox_Status_Kind is (Empty, Full) with Ghost;
Mailbox_Status : Mailbox_Status_Kind := Empty with Ghost;

procedure Receive (X : out Message) with
  Pre  => Mailbox_Status = Full,
  Post => Mailbox_Status = Empty;

procedure Send (X : Message) with
  Pre  => Mailbox_Status = Empty,
  Post => Mailbox_Status = Full;
```

The UG's process advice for gold matters for any language that wants verification at scale: "not all developers should be tasked with developing such contracts and proofs, but instead a few developers should be designated for this task", and in high-DAL contexts "one person can define the architecture and low-level requirements (package specs) and another person can develop the corresponding bodies and use GNATprove for verification."

Limits: "Some properties might not be easily expressible in the form of data invariants and subprogram contracts, for example properties of execution traces or temporal properties."

## Platinum: full functional correctness

Platinum has no dedicated UG chapter; the guidance's worked example takes a bounded stack ADT to platinum, proving "no reads of unassigned variables, no array indexing errors, no range errors, no numeric overflow errors, no attempts to push onto a full stack, no attempts to pop from an empty stack, that subprogram bodies implement their functional requirements". In SPARK 26+, `Platinum` is also a natural name for a user-declared assertion level that depends on `Static` (the UG uses exactly that example), so platinum-only ghost code is never compiled in ([verification §7](verification.md#7-ghost-code-and-assertion-levels)).

## Published costs

No AdaCore document gives a cost model per level. The numbers that exist are case reports, mostly from vendors, and mostly from small units.

| Source | Scope | Reported effort | Trust |
| --- | --- | --- | --- |
| Brosgol (AdaCore), "You think your software works? Prove it!", Embedded.com, ~2018, describing Thales pilots | Code generator, gold target (a memory-bounds property) | "Two senior developers, assisted by a SPARK expert, took a half day to reach the Silver level and two days to reach Gold." | Vendor report of a customer pilot; no code size for this one |
| Same | Command-and-control component, 7 KLOC, gold target (an automaton property) | "one day to reach Silver and four days to reach Gold" | Same |
| Same | Radar system, ~300 KLOC, stone target | "A large part of the effort was successfully performed in a few days" | Same |
| Same | Small numerical function, gold target | Not proved automatically; contracts "as long and complex as the code itself" | Same; a negative result |
| Woodcock et al., ACM Computing Surveys 2009, §4.7, from Barnes et al. 2006 | Tokeneer ID Station (NSA, Praxis, 2003; SPARK 2005 era, not SPARK 2014) | 9,939 lines of SPARK for the core plus 16,564 lines of annotations and comments; 260 person-days in total; 203 LOC/day while coding, 38 LOC/day overall; "The number of defects found ... during independent system reliability testing and since delivery in 2003 is two" | Peer-reviewed survey quoting the project's own metrics |
| Muen separation kernel project report (Buerki, Rueegsegger, 2013), per search summary | x86-64 separation kernel, proof of absence of run-time errors | Eight person-months for implementation plus the AoRTE proof (as reported in search results; the report itself was not read) | Unverified here |
| TU Delft thesis "Assessing Formal Verification in SPARK" (search summary) | Algorithms to full functional correctness | 6–14 lines of specification per executable line (insertion sort 100 → 838, quick sort 70 → 966) | Student work, platinum-style; not read in full |

Two readings for a designer: silver and gold on modest components are reported in days, not months, *when a SPARK expert is present*; and platinum-style specification on algorithmic code costs an order of magnitude more lines than the code.

## How the ladder is operated

| Practice | Source |
| --- | --- |
| Scope the analysis per unit or per subprogram with `SPARK_Mode`; `Skip_Proof` and `Skip_Flow_And_Proof` annotations exclude a subprogram from silver or bronze | UG levels pages |
| Run flow analysis nightly; keep the code free of check messages by justifying false alarms with reasons | UG "How to Use GNATprove in a Team" |
| Do not "please the tools": "Users should refrain from changing the program for the benefit of only getting fewer messages from the tools" | Guidance |
| Use `--mode=flow` to hold bronze, `--mode=all` for silver and gold; the summary table's rows ("Data Dependencies", "Initialization", "Run-time Checks", "Functional Contracts") report progress per level | UG output chapter |
| Use assertion levels (`Silver`, `Gold`, `Platinum depends on [Gold, Static]`) to keep each level's ghost code separately switchable | UG "Assertion Levels" |

## Relation to verdict grades

The target design's verdicts (`Proved`, `Checked`, `Sampled`, `Unknown`; [design.md §3](../../design.md#3-principles)) grade the *strength* of evidence for one property. SPARK's levels grade the *breadth* of properties covered. They are orthogonal:

| | Proved | Checked (bounded) | Sampled (tests) | Unknown |
| --- | --- | --- | --- | --- |
| Bronze properties (init, flow) | SPARK: always proved by flow analysis | — | — | Justified false alarms |
| Silver properties (no crash) | SPARK: proof | — | Contracts executed under `-gnata` | Unproved checks |
| Gold/platinum properties | SPARK: proof | — | Contracts executed under `-gnata`; hybrid boundaries | Unproved, justified or assumed |

## What to take (options)

- **A named ladder of property classes**, each with its own tool mode and report line, so a module can declare "this is silver" and CI can hold it there. Cost: the checker must be stratified (legality, flow, proof) and the report must classify every check.
- **"No crash" as a distinct rung below functional correctness.** For a functional language with refinements, the analogue might be "every refinement obligation discharged and every function total".
- **Process guidance as part of the language's documentation**: who writes specs, who writes bodies, when to justify instead of rewriting.

## What to leave (options)

- Levels as documentation only. In SPARK the level is not declared in code; nothing stops a "gold" unit from silently losing a contract. A designer could make the target level an annotation the checker enforces.

## Questions it raises

- Should the target let a module declare its level (`@level silver`) and fail the build when the report regresses below it, as SPARK teams do by convention?
- For IAM inference, is there a ladder too: bronze = effect rows inferred and checked, silver = every resource access proved within declared ARNs, gold = least privilege proved?

## Sources

All read 2026-12-20.

- SPARK repository (`AdaCore/spark2014`, commit `a9c89d7`): `docs/guidance/main.rst` (objectives, "Choosing an Assurance Target", level sections, platinum example introduction), `docs/ug/en/source/stone_level.rst`, `bronze_level.rst`, `silver_level.rst`, `gold_level.rst` (all in full), `docs/ug/en/usage_scenarios.rst` (Thales mention, process scenarios), `share/spark/explain_codes/E0005.md`.
- Brosgol, "You think your software works? Prove it!", Embedded.com (date not printed; image paths suggest 2018-03): https://www.embedded.com/you-think-your-software-works-prove-it/ (Thales pilot figures).
- Woodcock, Larsen, Bicarregui, Fitzgerald, "Formal Methods: Practice and Experience", ACM Computing Surveys 41(4), 2009, draft PDF at http://homepage.cs.uiowa.edu/~tinelli/classes/181/Fall15/Papers/Wood09.pdf, §4.7 and Tables II–III (Tokeneer).
- Muen: project report https://muen.codelabs.ch/muen-report.pdf and AdaCore project page https://www.adacore.com/academia/projects/muen-project (figures from a web search summary, report not opened).
- TU Delft, "Assessing Formal Verification in SPARK": https://repository.tudelft.nl/record/uuid:18b4b3ef-da6e-4bc8-8b2b-01f9a874a5d7 (figures from a web search summary, thesis not opened).
- Not accessible: AdaCore's AVoCS 2018 paper "Climbing the Software Assurance Ladder" (https://www.adacore.com/uploads/papers/spark_avocs_2018.pdf) could not be fetched; the CACM 2024 article's effort section returned HTTP 403.
