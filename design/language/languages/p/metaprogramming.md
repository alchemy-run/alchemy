# P: metaprogramming

P has almost no metaprogramming: no macros, no quoting, no compile-time execution, no type-level computation, no deriving, and no runtime reflection. Its "meta" layer sits around the language instead. **Module expressions** compute which machines make up a closed system and which machine stands in for another. **Parameterised test declarations** expand into many concrete tests at compile time. **Code generators** derive Java and C# types (`PEvents`, `PTypes`) from P declarations so that log parsers and foreign code can build P values. **PeasyAI** generates P from prose with an LLM, outside the compiler. This page is short because there is little material; it records what exists, and ends with the scorecard against the six goals.

Back to [overview](overview.md).

## Type-level computation: none

Types are closed terms: no type parameters, no type functions, no conditional types. `type T = …` is a transparent alias ([type-system](type-system.md#aliases-are-transparent-and-that-hid-a-bug)). The only computation on types is subtyping against `any`/`data` and permission subsets on machine references.

## Derived structural types: only across the language boundary

P derives nothing *within* P. Each backend, however, derives a host-language type for every P type, and PObserve users program against those. The names are generated from field names. **(real, `Src/PObserve/Examples/LockServerPObserve/.../LockServerParser.java`)**

```java
private PEvents.eLockResp onLockRes(long clientID, long lockID, long rId, String result, PTypes.tLockStatus lockStatus) {
    // ...
    return new PEvents.eLockResp(new PTypes.PTuple_stts_clnt_lock_lckst_rId(lockRespStatus, clientID, lockID,
            lockStatus, rId));
}
```

`PTuple_stts_clnt_lock_lckst_rId` is the Java class generated for the named tuple `(status, clientId, lockId, lockStatus, rId)`. The name is abbreviated from the field names, and a second tuple with the same abbreviated fields gets a `_1` suffix (`PTuple_stts_clnt_lock_lckst_rId_1`, used for `tReleaseResp`). The aliases `tLockResp` and `tReleaseResp` are lost in Java, which is what transparent aliases imply. The pattern is codecs and constructors derived per target from one declaration, but without names a user controls.

## Compile-time execution: test expansion only

Parameterised tests are the one place where the compiler evaluates user expressions: it builds the cross product of parameter values, filters it with `assume`, optionally reduces it with n-wise (pairwise, `(3 wise)`) selection, and names each test. **(real, `Tutorial/2_TwoPhaseCommit/PTst/TestScripts.p`; expansion from `tutorial/twophasecommit.md`)**

```p
test param (pNumClients in [2, 3], pNumParticipants in [3, 4, 5],
           pNumTransPerClient in [1, 2], pFailParticipants in [0, 1])
  assume (pNumParticipants > pNumClients && pFailParticipants < pNumParticipants/2)
  (2 wise) tcParametricTests [main=TestWithConfig]:
  assert AtomicityInvariant, Progress in
  (union TwoPhaseCommit, TwoPCClient, FailureInjector, { TestWithConfig });
```

```
tcParametricTests___pNumClients_2__pNumParticipants_3__pNumTransPerClient_1__pFailParticipants_0
tcParametricTests___pNumClients_3__pNumParticipants_4__pNumTransPerClient_2__pFailParticipants_0
...
```

Parameter values are literals (`seqPrimitive : BoolLiteral | IntLiteral | SUB IntLiteral`), and `param` variables are read-only globals: "cannot modify global param" is a compile error. The compiler has a small constant evaluator for `assume` (`TypeChecker/SimpleExprEval.cs`).

## Module expressions: composing systems

Modules are sets of machine bindings combined by operators. That is configuration-time computation over components, and P's nearest analogue of Layers. **(real, `PParser.g4`)**

```antlr
modExpr : LPAREN modExpr RPAREN
        | LBRACE bindslist+=bindExpr (COMMA bindslist+=bindExpr)* RBRACE      # PrimitiveModuleExpr
        | iden                                                                # NamedModule
        | op=COMPOSE mexprs+=modExpr (COMMA mexprs+=modExpr)+                 # ComposeModuleExpr
        | op=UNION   mexprs+=modExpr (COMMA  mexprs+=modExpr)+                # UnionModuleExpr
        | op=HIDEE  nonDefaultEventList IN modExpr                            # HideEventsModuleExpr
        | op=HIDEI idenList IN modExpr                                        # HideInterfacesModuleExpr
        | op=ASSERT  idenList IN modExpr                                      # AssertModuleExpr
        | op=RENAME  oldName=iden TO newName=iden IN modExpr                  # RenameModuleExpr
        | op=MAIN mainMachine=iden IN modExpr                                 # MainMachineModuleExpr
        ;
bindExpr : (mName=iden | mName=iden RARROW iName=iden) ;
```

The type checker validates composition: a closed module for a test ("module not closed: …"), monitors observing only events some machine in the module sends ("invalid assert: event '…' in observes set of '…' is not in the sends set of the module"), and no private permission leaks (ModP §4). Compared with effect-ts: `{ AbstractBankServer -> BankServer }` is `Layer.succeed(BankServer, abstractImpl)`, and `union` is `Layer.merge`. But the binding is resolved per `new`, so every creation of a `BankServer` *anywhere* in the module creates the abstraction.

## Macros, quoting, staging: none

There are no macros, quotations, splices or user-extensible syntax. `format("{0}", x)` is the only built-in string template.

## Runtime type and code reflection: none in the language

P code cannot inspect a value's type (no `typeof`), a machine's state (outside PVerifier invariants, where `m is State` is a predicate over specification state), or code. The checker runtime records a great deal *about* a run: state entries, sends, dequeues, a JSON trace, DGML graphs of machines and transitions, and per-state coverage (`PCheckerOutput/…/*.coverage.txt`). A model can read none of it.

PVerifier adds a reflective predicate vocabulary for specifications. **(real, `PVerifierLanguageExtensions/specification.md`)**

```p
invariant never_req_to_coordinator: forall (e: event) :: e is eVoteReq && e targets coordinator() ==> !inflight e;
```

`e is eVoteReq`, `e targets m`, `inflight e`, `sent e` and `c is Init` let invariants quantify over messages in flight and over machines' control states. That is reflection over the *global configuration*, available only to the prover.

## DSL support

P is itself a DSL (the PLDI paper calls it "a domain-specific language to write asynchronous event driven code"), and it hosts none. Its own sublanguages are fixed: state-machine syntax, `spec` monitors, `scenario` (on `master`), module expressions, test declarations, and the PVerifier proof language (`Lemma`, `Theorem`, `Proof { prove … using … except … }`, `axiom`). The proof grammar allows `prove *`, `using *` and `except`. **(real, `PParser.g4`)**

```antlr
proofItem : PROVE (targets+=expr (COMMA targets+=expr)* | goalsAll=MUL | goalsDefault=DEFAULT)
            (USING ((premises+=expr (COMMA premises+=expr)*) | premisesAll=MUL))?
            (EXCEPT excludes+=expr (COMMA excludes+=expr)*)? SEMI # ProveUsingCmd ;
```

Proof scripts form a dependency graph, and the compiler rejects cycles ("proof commands form a cycle"). Results are cached per proof step.

## Generating P from outside: PeasyAI

Since P has no metaprogramming, generation happens outside it. PeasyAI is an MCP server that generates types, machines, specs and test drivers from a design document, compiles them, runs PChecker, and iterates on errors, with "ensemble generation (best-of-N candidate selection)" and "1,200+ indexed P code examples" for retrieval (`getstarted/peasyai.md`). Its fix loop has a human fallback. **(real, `getstarted/peasyai.md`)**

> The `peasy-ai-fix-compile-error` and `peasy-ai-fix-checker-error` tools try up to 3 automated fixes. If all fail, they return `needs_guidance: true` with diagnostic questions.

No paper or published evaluation of PeasyAI was found. It is evidence that the P team expects specifications to be machine-written and human-reviewed.

## Limits

| Want | P's answer |
| --- | --- |
| Reuse a protocol for different payload types | Copy it, or use `any` |
| Derive monitors from machines (or the reverse) | Write both by hand |
| Generate the implementation from the model | Not since the C backends |
| Generate log parsers from event declarations | Not provided; each parser is hand-written Java |
| Reflect the model into a proof | Rewrite it in the PVerifier subset |

## Scorecard

Against the six goals: dependent types, mapped types, runtime type reflection, runtime code reflection, literal types, derived structural types.

| Goal | P | Why |
| --- | --- | --- |
| Dependent types | None | No type mentions a value; PVerifier contracts are obligations, not types |
| Mapped types | None | No type-level functions; named tuples only |
| Runtime type reflection | None | `as` casts check at run time but cannot be queried; no `typeof` |
| Runtime code reflection | None in programs; strong in tooling | Traces, DGML, coverage are produced by the checker; specs can reflect on configuration only in PVerifier (`is`, `targets`, `inflight`) |
| Literal types | Minimal | Enums only; no string or number literal types |
| Derived structural types | Only across backends | Java/C# classes derived per P type (`PTypes.PTuple_…`), with generated names |

## Sources

- Grammar and checker: `Src/PCompiler/CompilerCore/Parser/PParser.g4`, `TypeChecker/{ModuleSystemTypeChecker,ParamVisitor,SimpleExprEval,ProofBlockVisitor}.cs` (file list and roles), `DefaultTranslationErrorHandler.cs`; read 2026-12-20
- Docs: `manual/{modulesystem,testcases}.md`, `PVerifierLanguageExtensions/{specification,proof}.md`, `getstarted/peasyai.md`, `tutorial/twophasecommit.md`
- Source: `Src/PObserve/Examples/LockServerPObserve/src/main/java/lockserver/pobserve/parser/LockServerParser.java`, `Tutorial/2_TwoPhaseCommit/PTst/TestScripts.p`
- Desai et al., OOPSLA 2018 (ModP), §2.2 and §4 (module constructors and well-formedness)
