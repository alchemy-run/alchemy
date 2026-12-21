# P: type system

P's type system is small on purpose. The 2013 paper puts it plainly: "The type system of P is, on purpose, kept very simple". It has primitives, tuples and named tuples, three collection types, enums, two universal supertypes (`any` and `data`), opaque foreign types, and machine references whose types carry **permissions**, the set of events a reference may be used to send. There are no user-defined sum types, generics, recursive types, refinements or dependent types. Values have **value semantics**: every assignment copies. Statically, the checker catches shape errors and some permission errors; everything else (casts, null machine references, out-of-range indices, unhandled events) is caught when a checker explores the program, not when the compiler runs. The type system's interesting contribution is the permission discipline that ModP added to make module composition sound.

Back to [overview](overview.md).

Snippets are **(real)** when copied from the cited source and **(sketch)** when written for this page. No snippet was compiled for this research.

## Values and data

Every P type, in one grammar. **(real, `Src/PCompiler/CompilerCore/Parser/PParser.g4`)**

```antlr
type : SEQ LBRACK type RBRACK     # SeqType
     | SET LBRACK type RBRACK     # SetType
     | MAP LBRACK keyType=type COMMA valueType=type RBRACK  # MapType
     | LPAREN tupTypes+=type (COMMA tupTypes+=type)* RPAREN # TupleType
     | LPAREN idenTypeList RPAREN # NamedTupleType
     | BOOL | INT | FLOAT | STRING | EVENT | MACHINE | DATA | ANY   # PrimitiveType
     | name=iden # NamedType
     ;
```

Every variable is initialised to its type's default value, so there is no "uninitialised" state. **(real, `manual/datatypes.md`)**

```p
type tRequest = (client: machine, requestId: int);
type tResponse = (values: map[int, int]);
// initializes x to (client = null, requestId = 0);
x = default(tRequest);
// initializes y to (values = {}), empty map.
y = default(tResponse);
assert x.client == default(machine);
```

| Type | Default | Note |
| --- | --- | --- |
| `int` | `0` | A 64-bit `long` in the C# checker (`PInt`); an unbounded `integer` in PVerifier's UCLID5 encoding (see [soundness](#soundness-and-known-holes)) |
| `float` | `0.0` | A C# `double` |
| `bool`, `string` | `false`, `""` | |
| `event`, `machine` | `null` | A null machine is a legal value; sending to it fails at check time |
| enum | the element with the lowest integer value | Coerces to `int` with `to` |
| tuple, named tuple | each field defaulted | Positional and named tuples are disjoint types |
| `seq`, `set`, `map` | empty | `choose` works on all three; it picks a random key from a map |
| foreign, `any`, `data` | `null` | |

## Numbers and text

Arithmetic is `+ - * / %` on `int` or on `float`, never mixed. A 3.1.0 error message. **(real, PR #973, "after" output)**

```
[Error:] [PSrc/Bad.p:16:31] operator '+' requires both operands to be int or both float; got int and string
```

The message is slightly wrong for `+`: the type checker also accepts `string + string` (and string comparisons), as `ExprVisitor.cs` shows; the tutorials concatenate `format(…) + format(…)`. `to` coerces `float` to `int` and enums to `int`, and nothing else. Strings are built with `format("{0} …", args)` and `+`. The manual lists no other string functions (no length, substring or split). Overflow behaviour of `int` is not documented. The C# checker uses `long` with C#'s default unchecked arithmetic, so overflow presumably wraps there (**unverified**; not tested for this page).

## Records: tuples and named tuples

Named tuples are the only record type. They are structural, and two named tuples with different field names are different types. **(real, `manual/datatypes.md`)**

```p
// named tuple with three fields
var namedTupleEx: (x1: int, x2: bool, x3: int);
namedTupleEx = (x1 = 20, x2 = false, x3 = 21);
namedTupleEx.x1 = namedTupleEx.x1 + namedTupleEx.x3;
```

> Tuple and Named tuple types are disjoint, i.e., a tuple of type `(int, bool, int)` cannot be assigned to a variable of tuple `(x1: int, x2: bool, x3: int)` … a named tuple of type `(x1: int, x2: bool, x3: int)` cannot be assigned to a variable of tuple `(y1: int, y2: bool, y3: int)`.

There is no record spread, no field update syntax (fields are assigned in place on a copy), no optional fields, and no width subtyping.

## Unions, literals and sum types: absent

P has enums (named integer constants) and nothing else in this family. A payload that can be one of several shapes is written as separate events, or as `any` plus a runtime `as` cast. An open issue asks for even a `case` expression over enums. **(real, issue [#664](https://github.com/p-org/P/issues/664), opened 2023-10-09, open on 2026-12-20)**

> I want to suggest a language enhancement - "case expressions" (or maybe "switch expressions"). … In P it will probably be used primarily for enums, but this feature doesn't need to be limited just to them … (More so, in P if-then-else is a statement, and this will be an expression.)

In practice the **event** is P's tagged union: an `event` name plus a typed payload, dispatched by the handler table of the current state. The **state** is the other one: which handlers apply depends on it, and specifications test it with `m is Accepted` in PVerifier ([verification](verification.md#pverifier-proofs-by-induction)).

| TypeScript | P |
| --- | --- |
| `"GET" \| "POST"` literal unions | `enum tMethod { GET, POST }` (integers, coercible) |
| `{ kind: "a", x } \| { kind: "b", y }` with narrowing | Two events `eA: (x: int)` and `eB: (y: int)`, each with its own handler |
| `unknown` + type guard | `any` + `e as T`, a runtime "dynamic type-cast error" when wrong |
| Exhaustive `switch` with `never` | "Unhandled event" errors, found by the checker per state, not by the compiler |

## The universal supertypes `any` and `data`

`any` is the top type, and `data` is the supertype of every type with no machine reference inside. **(real, `manual/datatypes.md`)**

> `data` is a supertype of `(key: string, value: int)` but not `(key: string, client: machine)`.

Collections are covariant ("`seq[any]` is a super type of `seq[int]`"). That is sound only because P has value semantics: a `seq[int]` passed as `seq[any]` is a copy, so writing a string into it cannot corrupt the original. Downcasts are checked at run time. **(real, `manual/expressions.md`)**

```p
type tRecord = (key: int, val: any);
var st: set[tRecord];
var st_i: set[(key: int, val: string)];
st += ((key = 1, val = "hello"));
st_i = st as set[(key: int, val: string)];   // checked during exploration
```

`any` is how P writes generic code: the tutorials' broadcast helpers take `message: event, payload: any`. Nothing checks that the payload's type matches the event's declared payload type at that call. **(real, `NetworkFunctions.p`)**

```p
fun ReliableBroadCast(ms: set[machine], ev: event, payload: any) {
  var i: int;
  while (i < sizeof(ms)) {
    send ms[i], ev, payload;     // payload type checked only if `ev` is statically known
    i = i + 1;
  }
}
```

## Machine references, interfaces and permissions

A machine reference is a value with a type. The plain type is `machine`; a machine's own name (`Client`) is a more precise type. In ModP, references are typed by **interfaces**, named sets of events a machine is willing to receive. Machines declare which events they `receives` and `sends`. Undocumented in the manual, present in the grammar and in regression tests. **(real, `Tst/RegressionTests/Feature5ModuleSystem/Correct/InterfaceTest/interface1.p`)**

```p
event E1;
event E2;
event E3;

interface I1(int) receives E1, E2;
interface I2(int) receives E1;
interface I3(int) receives E3;

machine Main {
	start state S {
		entry {
			var x: I2;
      var y: I2;
			y = x to I2;
      x = new I2(1);       // `new` of an interface; the module binds it to a machine
      new I3(1);
		}
	}
}

machine M
receives E1, E3;
{
  start state S {
    entry (x: int) {
      assert x == 1;
    }
  }
}

implementation impl[main = Main]: {M -> I2, M -> I3, Main};
```

ModP's rule is that the static type of a reference *is* its permission: the set of events that may be sent through it. A send succeeds only if the event is in that set, and only if every reference inside the payload carries permissions the event allows. **(real, ModP §3.2)**

> the modified send operation send t,e,v succeeds only if: (1) e is in the permissions of machine identifier t, to ensure t receives only those events that are in its receives set, and (2) all permissions embedded in v are in A(e) … the type of a machine-identifier represents the permission stored in it. Thus, the static type of the payload associated with an event can be used to infer the permissions embedded in it.

Widening a reference to more permissions is rejected at compile time. **(real, message template, `DefaultTranslationErrorHandler.cs`)**

```
illegal coerce: permissions of '{oldType}' are not a superset of '{newType}' (e.g., event '{outlierEvent}')
```

This is a capability discipline (holding a reference = holding the right to send certain events) enforced by types, which is relevant to IAM-from-types ([design.md §11.2](../../design.md#112-iam-from-effect-rows)). Its purpose in ModP was narrower: to prevent "private permission leakage" so that hiding events in a module preserves refinement. The runtime carries the permissions too: `PMachineValue` holds a `List<string> Permissions` next to the machine id (`Runtime/Values/PMachineValue.cs`).

## Events and payload typing

An event declares at most one payload type, and `send`/`raise`/`goto` check the payload against it when the event is a known constant. **(real, issue [#782](https://github.com/p-org/P/issues/782), compiler output)**

```
Parsing ...
Type checking ...
[Error:]
[PSrc/Main.p:5:11] got type: any, expected: int
```

That issue reports a hole: `x = null` for `x: int` is rejected, but `x == null` compiles. Since 3.1.0 an event with no payload prints as `expected: (no value)`. Handlers take at most one parameter. **(real, template)**

```
entry, exit, do, and goto handlers take at most 1 parameter; function expects {count}
```

## Generics, traits, type classes: absent

There is no parametric polymorphism, no overloading, and no interfaces in the OO sense (P's `interface` means a receive set). Code reuse is through global functions over concrete types or over `any`, and through foreign functions. Recursive types are not supported, so trees and linked lists go to the foreign language. **(real, `manual/foreigntypesfunctions.md`)**

> P does not support declaring recursive data types, and hence, implementing a linked-list or a tree like data-structure in P is hard. Hence, we recommend programmers to implement such types as foreign types.

## Foreign types

`type tName;` with no right-hand side declares an opaque type that a C# or Java class implements. A foreign type must implement `Equals` and `Clone`, which the runtime uses to keep value semantics. **(real, `Tutorial/PriorityQueue/PForeign/PriorityQueue.cs`)**

```csharp
/* tPriorityQueue type implementation:
 * (1) An implementation of a foreign type must have the same name as the declaration in the P program.
 * (2) It must be implemnented in the `PImplementation` namespace and must extend the `IPrtValue` interface.
 * (3) Implementing the `IPrtValue` interface basically requires the programmer to provide two functions in the foreign
 *  type, `Equals and Clone`.
 */
public class tPriorityQueue : IPValue
```

Because of value semantics, a foreign "mutating" operation must return the new value. **(real, `Tutorial/PriorityQueue/PSrc/PriorityQueue.p`, `PTst/Client.p`)**

```p
type tPriorityQueue;
fun AddElement(queue: tPriorityQueue, elem: any, priority: int): tPriorityQueue;
// ...
queue = AddElement(queue, "Hello", 1);
```

## Dependent and refinement types: absent

No type mentions a value. The nearest things: PVerifier's `pure` functions with `requires`/`ensures` contracts, which are proof obligations, not types ([verification](verification.md#pverifier-proofs-by-induction)); and `assume` expressions on parameterised tests, which filter configurations. **(real, `Tutorial/2_TwoPhaseCommit/PTst/TestScripts.p`)**

```p
test param (pNumClients in [2, 3], pNumParticipants in [3, 4, 5],
           pNumTransPerClient in [1, 2], pFailParticipants in [0, 1])
  assume (pNumParticipants > pNumClients && pFailParticipants < pNumParticipants/2)
  (2 wise) tcParametricTests [main=TestWithConfig]:
  assert AtomicityInvariant, Progress in
  (union TwoPhaseCommit, TwoPCClient, FailureInjector, { TestWithConfig });
```

## Ownership and linearity: once present, now gone

Today there is no ownership in the surface language: value semantics replaces it ([memory](memory.md#6-linearity-affinity-uniqueness-in-the-types)). Remnants show that P 2.x once had `move` and `swap` annotations for passing values without copying. Static-error regression tests still use the syntax, the compiler AST still has `MoveAssignStmt` and `SwapAssignStmt`, and error templates still mention "linear arguments". The lexer has no `move` or `swap` token. **(real, `Tst/RegressionTests/Feature2Stmts/StaticError/linear/linear.p`, abridged)**

```p
g = g_local swap;
F(g_local swap, y move);
g = g_local move;
```

```
'print' is a pure statement and does not accept linear arguments
string interpolation does not support linear arguments
```

When and why they were removed is not documented (**unverified**). The compiler now generates moves itself, for temporaries only ([memory](memory.md#3-who-frees-and-when)).

## Machine-scoped field access in specifications

In PVerifier, a machine field may be read only after quantifying over that machine type, so that "selecting on an incorrect subtype" cannot happen. **(real, `PVerifierLanguageExtensions/twophasecommitverification.md`)**

> `forall (c: Coordinator) :: c.yesVotes == default(set[machine])` is legal but `forall (c: machine) :: c.yesVotes == default(set[machine])` is not … Undefined behavior in formal verification can lead to surprising results that can be really hard to debug, so in P we syntactically disallow this kind of undefined behavior altogether.

## Soundness and known holes

| Hole | Effect | Caught by |
| --- | --- | --- |
| `as` casts from `any`/`data` | Wrong type at run time | Checker exploration ("dynamic type-cast error") |
| `null` machine references | `send` to `null` fails; the C# runtime asserts `target != null` | Checker, only on explored schedules |
| `x == null` for `x: int` compiles (#782) | Meaningless comparison | Nothing |
| Transparent aliases | Mixed-up ids (below) | Nothing |
| `int` is 64-bit in PChecker and unbounded in PVerifier | A proof about `integer` may not hold for the checked/implemented `long` (for example on overflow) | Nothing; undocumented |
| Payload through `any` in a generic `send` | Wrong payload for the event | Checker, if a handler casts it |
| Foreign `Clone` that does not deep-copy | Shared mutation across machines, breaking value semantics | Nothing |

### Aliases are transparent, and that hid a bug

`type T = …` names a type without creating one: "the compiler does not distinguish between the two types" (`manual/datatypes.md`). The PObserve example spec in P's own repository declares a map keyed by `tLockId` and indexes it by request id. Both aliases are `int`, so it type-checks. **(real, `Src/PObserve/Examples/LockServerPObserve/src/main/PSpec/LockServerCorrect.p`)**

```p
type tLockId = int;
// ...
spec ResponseOnlyOnRequest observes eLockReq, eLockResp, eReleaseReq, eReleaseResp {
  var pendingLockRequests: map[tLockId, tLockReq];
  // ...
    on eLockReq do (req: tLockReq) {
      pendingLockRequests[req.rId] = req;      // keyed by rId, declared as tLockId
    }
```

The spec still works, because only the key's role is misnamed. The point is that the declared intent cannot be checked. A nominal newtype (an option for the new language) would reject the line.

## Comparison

| Concern | P | TypeScript + effect | Option for a new language |
| --- | --- | --- | --- |
| Records | Named tuples, structural, no width subtyping | Structural with width subtyping | Rows |
| Sum types | Events and enums only | Literal and discriminated unions | ADTs + literal unions |
| Generic code | `any` + casts | Generics, conditional and mapped types | Dependent functions |
| Nominal ids | No (aliases are transparent) | Brands by cast | Newtypes |
| Capabilities in types | Interface permissions on references | `R` in `Effect<A, E, R>` | Effect rows as IAM |
| Mutation | Value semantics, copy on assign | Shared mutable objects | Pure values |

## Sources

- P manual (`Docs/docs/manual/`): `datatypes`, `events`, `expressions`, `statements`, `functions`, `foreigntypesfunctions`, `modulesystem`, `testcases`, read in full, 2026-12-20; `PVerifierLanguageExtensions/{specification,twophasecommitverification}`
- Grammar: `Src/PCompiler/CompilerCore/Parser/PParser.g4`, `PLexer.g4`; error templates: `Src/PCompiler/CompilerCore/DefaultTranslationErrorHandler.cs`; runtime values: `Src/PChecker/CheckerCore/Runtime/Values/{PInt,PFloat,PMachineValue}.cs`; PVerifier type mapping: `Backend/PVerifier/Uclid5CodeGenerator.cs` (`TypeToString`)
- Tests and tutorials: `Tst/RegressionTests/Feature5ModuleSystem/Correct/InterfaceTest/interface1.p`, `Tst/RegressionTests/Feature2Stmts/StaticError/linear/linear.p`, `Tutorial/PriorityQueue`, `Tutorial/Common/FailureInjector`, `Tutorial/2_TwoPhaseCommit`
- GitHub: issues [#664](https://github.com/p-org/P/issues/664), [#782](https://github.com/p-org/P/issues/782); PR [#973](https://github.com/p-org/P/pull/973)
- Desai et al., PLDI 2013, §3.3 "Type system and erasure"; Desai et al., OOPSLA 2018 (ModP), §2.1 and §3.2
