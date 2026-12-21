# P: syntax

Describes **P 3.1.0** (NuGet, 2026-06-03) and `master` at `05038c8` (2026-11-26); forms that exist only on `master` are marked **master only**. Checked against the ANTLR grammar ([`PLexer.g4`](https://github.com/p-org/P/blob/master/Src/PCompiler/CompilerCore/Parser/PLexer.g4), [`PParser.g4`](https://github.com/p-org/P/blob/master/Src/PCompiler/CompilerCore/Parser/PParser.g4), unchanged since PR #985 on 2026-07-21) and the [P manual](https://p-org.github.io/P/manualoutline/) and [PVerifier language extensions](https://p-org.github.io/P/advanced/PVerifierLanguageExtensions/outline/).

Blocks are **(real)** when copied from the manual, tutorials or regression tests (source named), and **(sketch)** when composed for this page from documented forms. Nothing here was compiled. Where the grammar accepts a form whose meaning no document states, it is marked **(unverified)**. Back to [overview](overview.md).

P is not a general-purpose language: a program is a set of top-level declarations (types, events, machines, specs, functions, modules, tests, and since 3.0 proof declarations) that a checker or prover consumes. The grammar's top level, for orientation. **(real, `PParser.g4`)**

```antlr
program : (topDecl)* EOF ;
topDecl : typeDefDecl | enumTypeDefDecl | eventDecl | eventSetDecl | interfaceDecl
        | implMachineDecl | specMachineDecl | scenarioMachineDecl | funDecl | pureDecl
        | namedModuleDecl | testDecl | implementationDecl | globalParamDecl
        | invariantDecl | invariantGroupDecl | axiomDecl | assumeOnStartDecl | proofBlockDecl ;
```

## 1. Lexical structure

### Comments

```p
// line comment
/* block comment, not nested (lexer: '/*' .*? '*/') */
/*****************************************
 The tutorials use banner block comments as doc comments;
 there is no doc-comment syntax and no doc generator.
*****************************************/
```

### Identifiers and naming

```p
// Iden : [a-zA-Z_] [a-zA-Z0-9_]*      (ASCII only)
machine BankServer { }        // conventions (not enforced): machines and states in PascalCase
event eWithDrawReq;           // events prefixed `e`
type tWithDrawReq = int;      // types prefixed `t`
enum tStatus { SUCCESS }      // enum elements in UPPER_CASE; they are global constants
```

Events, machines, types, functions and enum elements share the global scope. Named modules appear to live in a separate namespace: the FailureDetector tutorial declares `module FailureDetector` beside `machine FailureDetector` **(real, `Tutorial/4_FailureDetector/PSrc/FailureDetectorModules.p`)**.

### Layout

Free-form: whitespace (`[ \t\r\n\f]+`) is skipped; not indentation-sensitive. Statements and declarations end with `;`. Blocks use `{ }`. Within a function body, all `var` declarations come before any statement (`functionBody : { varDecl* statement* }`).

### Keywords (complete, from `PLexer.g4`)

All are reserved tokens; none is contextual in the lexer. Note the capitalised `Lemma`, `Theorem`, `Proof` and the hyphenated `init-condition`.

```text
type names     any bool enum event eventset float int machine interface map set string seq data
statements     announce as assert break case cold continue default defer do else entry exit
               foreach format fun goto halt hot if ignore in keys new observes on print raise
               receive return scenario send sizeof spec start state this type values var
               param pairwise wise while with choose
pverifier      invariant axiom is inflight targets sent Proof prove using Lemma Theorem except
               requires ensures forall exists init-condition pure assume
modules/tests  module implementation test paramtest refines compose union hidee hidei rename
               safe main
machine annot. receives sends creates to
literals       true false null
```

`scenario` is in the lexer on `master` only. `paramtest` and `safe` are tokens with no parser rule that uses them (dead keywords; they still cannot be identifiers).

### Symbols

```text
$$  $  !  &&  ||  ==>  <==>  ==  !=  <=  >=  <  >  ->  =  +=  -=  +  -  *  /  %
{ } [ ] ( ) ; , . :
```

## 2. Literals

```p
// integers: decimal digits only (IntLiteral : [0-9]+); no hex/octal/binary, no separators, no suffixes
var i: int;
i = 42;
i = -7;                 // unary minus applied to the literal 7; there is no negative literal token
// floats: digits '.' digits, or '.' digits (floatLiteral : IntLiteral? '.' IntLiteral); no exponent
var f: float;
f = 10.0;
f = .5;
// f = float(15, 2);    // in the grammar (ExpFloat) but the type checker throws
                        // NotImplementedException("float(x,y) syntax")
// booleans and null
var b: bool;
b = true; b = false;
// null: the value of an unset machine, event, foreign, any or data variable
```

**(sketch)**

```p
// strings: double-quoted; '\' escapes any following character (EscapeSequence : '\\' .)
var s: string;
s = "Failure!!";
s = "say \"hi\"";        // which escapes are interpreted (\n, \t) is not documented (unverified)
s = format("{0} {1}, and {2} is {3}!", h, w, tup.0, tup.1);   // the only interpolation
// a literal may span lines (the lexer excludes only '"' and '\'); the manual's monitor example does:
assert req.rId > previousId,
  format ("Request Ids not monotonically increasing, got {0},
  previously seen Id was {1}", req.rId, previousId);
```

**(real for the `format` lines, `manual/expressions.md`, `manual/monitors.md`)**

```p
// tuples and named tuples: a 1-element tuple needs a trailing comma
(10,)                              // (int,)
("Hello", ("World", "!"))          // (string, (string, string))
(reqId = 10,)                      // (reqId: int,)
(a = x, b = y)                     // (a: int, b: string)
```

**(real, `manual/expressions.md`)**

```p
// enum elements are literals of their enum type
status = ERROR;
// event names are values of type `event`; `halt` is the built-in event
ev = eRequest;
// machine references: `this`, or the result of `new`
client = new Client();
// nondeterministic booleans
b = $;      // any boolean the checker chooses
b = $$;     // "fair" nondeterministic boolean (lexer FAIRNONDET; undocumented, unverified)
```

**(sketch)**

No literal syntax exists for `seq`, `set` or `map`: collections start at their default (empty) value and grow with `+=`. The only list literal is a test parameter's value list, which allows only `bool`, int and negated int elements (`seqPrimitive : BoolLiteral | IntLiteral | SUB IntLiteral`). There are no char, range, regex, bytes, duration, symbol or unit literals.

```p
var s: set[int];
var sq: seq[string];
var m: map[int, string];
s += (1); s += (2);
sq += (0, "first");          // insert at index 0
m[1] = "one";
test param (n in [1, 2, -3], b in [true, false]) tcT [main=Driver]: { Driver };   // value lists
```

**(sketch)**

## 3. Bindings and declarations

```p
// machine-level and function-level variables: `var name, name2: type;`
machine M {
  var count: int;                 // machine field: private to the machine
  var a, b: seq[string];          // several names, one type
  fun F() {
    var x: int;                   // locals first, then statements
    x = 1;
  }
}
// no initialiser syntax: every variable starts at default(T)
// no `let`, no `const`, no immutable variables, no destructuring, no shadowing rules documented
```

**(sketch)**

```p
// global test parameters: read-only globals assigned per generated test case
param nClients: int;
param b1, b2: bool;
// "cannot modify global param" is a compile-time error
```

**(real for `param nClients : int;`, `manual/testcases.md`; error text from `DefaultTranslationErrorHandler.cs`)**

Scopes: global (types, events, enums, machines, specs, functions, modules, tests, params, proof declarations), machine (fields, local functions, states), function (parameters and locals). There is no block scope: locals are declared once per function body, at its top. A handler or entry body is a function body.

## 4. Functions

```p
// named function: global (shared) or inside a machine (local, can read/write the machine's fields)
fun Max(x: int, y: int) : int {
  if(x > y)
    return x;
  else
    return y;
}

fun IncrementX() {          // no return type: returns nothing
  if(x > MAX_INT)
    return;
  x = x + 1;
}
```

**(real, `manual/statements.md`)**

```p
// foreign function: no body; implemented in C# (PChecker) or Java (PEx, PObserve)
fun CreatePriorityQueue(): tPriorityQueue;
fun AddElement(queue: tPriorityQueue, elem: any, priority: int): tPriorityQueue;
// a foreign function that creates machines declares which interface it creates (ModP)
fun MakeServer(): machine creates IServer;        // (sketch; grammar: (CREATES iden)?)
```

**(real for the first two, `Tutorial/PriorityQueue/PSrc/PriorityQueue.p`)**

```p
// anonymous functions: only as entry/exit/handler bodies and receive cases; at most ONE parameter
entry { print "Entering state"; }
entry (payload : (id : int, msg : string)) { print format("{0} {1}", payload.id, payload.msg); }
exit { print "Exiting state"; }                 // exit takes no parameter
on eWarmUpReq do { send controller, eWarmUpCompleted; }
on eWithDrawReq do (req: tWithDrawReq) { pendingWithDraws[req.rId] = req; }

// a named function can stand in for any of them
entry InitHandler;
exit Cleanup;
on eReq do HandleReq;
on eReq goto Busy with LogReq;
```

**(real for the first five lines, `manual/statemachines.md`; sketch for the named forms, grammar `stateBodyItem`)**

Calls: `F(a, b)` as an expression or a statement. All arguments and results are passed **by value** (deep copy). There are no named, optional, default, variadic or implicit parameters; no overloading; no lambdas or closures; no function types or function values; no partial application; no pipelines; operators are not functions. Recursion is allowed (direct or mutual, on the host stack); no tail-call guarantee is documented.

Restrictions the compiler enforces **(real, templates, `DefaultTranslationErrorHandler.cs`)**:

```text
entry, exit, do, and goto handlers take at most 1 parameter; function expects {count}
'raise' is only allowed in functions that do not return a value
state changes are only allowed in functions that do not return a value
```

## 5. Types

The complete type grammar. **(real, `PParser.g4`)**

```antlr
type : SEQ LBRACK type RBRACK                                 # SeqType
     | SET LBRACK type RBRACK                                 # SetType
     | MAP LBRACK keyType=type COMMA valueType=type RBRACK    # MapType
     | LPAREN tupTypes+=type (COMMA tupTypes+=type)* RPAREN   # TupleType
     | LPAREN idenTypeList RPAREN                             # NamedTupleType
     | BOOL | INT | FLOAT | STRING | EVENT | MACHINE | DATA | ANY   # PrimitiveType
     | name=iden                                              # NamedType
     ;
```

```p
var i: int;                 // 64-bit in PChecker; unbounded integer in PVerifier
var f: float;               // C# double
var b: bool;
var s: string;
var e: event;               // any event name
var m: machine;             // any machine reference
var c: Client;              // a machine's own name is a (more precise) reference type
var r: I2;                  // an interface name: reference carrying a receive permission set
var t: (int, bool, int);                    // tuple
var n: (x1: int, x2: bool, x3: int);        // named tuple (disjoint from the positional one)
var sq: seq[string];
var st: set[(key: int, val: any)];
var mp: map[int, seq[int]];
var a: any;                 // top type
var d: data;                // every type with no machine reference inside
var q: tPriorityQueue;      // a foreign (opaque) type
```

**(sketch)**

```p
// aliases: transparent, no new type
type tLookUpRequest = (client: machine, requestId: int, key: string);
type tLookUpRequestX = (client: machine, requestId: int, key: string);   // same type as above
// foreign type: no right-hand side
type tPriorityQueue;
// event sets as permission types: a reference that may be sent these events
eventset ES1 = {E1, E2};
```

**(real, `manual/datatypes.md`, `Tutorial/PriorityQueue`, `Tst/.../EventSets_2.p`)**

Subtyping: `any` is above everything, `data` above every machine-free type, collections are covariant (`seq[int] <: seq[any]`), machine and interface types are ordered by permission sets. Default values: `0`, `0.0`, `false`, `""`, `null` (event, machine, foreign, `any`, `data`), the lowest enum element, field-wise for tuples, empty for collections.

Absent, each stated once: optionals (use `null` or a sentinel), sum/union/intersection types, literal types (enums only), function types, generics and bounds, kinds, type-level operators, newtypes (aliases are transparent), recursive types ("P does not support declaring recursive data types", `manual/foreigntypesfunctions.md`).

## 6. Data type declarations

```p
// enum: elements numbered from 0, or given explicit values; coercible to int with `to`
enum tResponseStatus { ERROR, SUCCESS, TIMEOUT }
enum tHttpStatus { ERROR = 500, SUCCESS = 200, TIMEOUT = 400 }
assert (ERROR to int) == 0;
```

**(real, `manual/datatypes.md`; the manual's second example has a stray `;` after `400`, which the grammar does not accept)**

```p
// records are named tuples, usually named with an alias
type tWithDrawReq = (source: Client, accountId: int, amount: int, rId:int);
type tWithDrawResp = (status: tWithDrawRespStatus, accountId: int, balance: int, rId: int);

// events: a name and at most one payload type
event ePing;
event eRequest: tRequest;
event eResponse: (requestId: int, status: bool);
```

**(real, `Tutorial/1_ClientServer`, `manual/events.md`)**

```p
// interfaces (ModP): a name, a constructor payload type, and the events it receives
interface I1(int) receives E1, E2;
interface I2(int) receives E1;
interface I3() receives;          // empty receive set (grammar: nonDefaultEventList?)  (sketch)

// machines may declare what they receive and send (checked for module composition)
machine M
receives E1, E3;
{
  start state S { entry (x: int) { assert x == 1; } }
}
machine Elevator
sends eSendCommandToResetDoor, eSendCommandToOpenDoor, eStartDoorCloseTimer;
{ /* ... */ }
```

**(real, `Tst/RegressionTests/Feature5ModuleSystem/Correct/InterfaceTest/interface1.p`, `ElevatorMod/Elevator.p`, abridged)**

Machines, specs and scenarios are declared in [§17](#17-language-specific-forms). There are no classes, traits, type classes, protocols, instances, objects, deriving or GADTs.

## 7. Patterns

P has no pattern matching. The nearest forms:

```p
// 1. dispatch on the event name, per state (the handler table is the "match")
on eAddOperation do (trans: tTransaction) { /* ... */ }
on eRemoveOperation, eClear do { /* one handler, several events */ }
// 2. receive cases inside a function
receive {
  case eTimeOut: { success = true; }
  case eStartTimerFailed: { success = false; }
}
// 3. the handler parameter binds the whole payload; fields are read with `.`
on ePong do (pong: (node: Node, trial: int)) { if (pong.node in alive) { /* ... */ } }
// 4. runtime type test: none in programs; `as` casts and fails if wrong
x_i = x as string;
// 5. PVerifier only: `is` tests a machine's state or an event's kind
invariant a4: forall (p: Participant) :: p is Accepted ==> coordinator() is Committed;
```

**(sketch from documented forms)**

No literal, wildcard, constructor, tuple, list, or-, as-, range or view patterns; no guards; no destructuring assignment. Issue [#664](https://github.com/p-org/P/issues/664) (open) asks for even a `case` expression over enums.

## 8. Expressions and control flow

```p
// if / else (a statement, not an expression; no ternary)
if(x > 10) {
    x = x + 20;
}
if(x > 10) { x = 0; } else { x = x + 1; }
if(a) F(); else if(b) G(); else H();      // else-if is `else` + an if statement

// while, with break and continue
i = 0;
while (i < sizeof(s)) {
    if (s[i] == 10) break;
    if (s[i] == 0) { i = i + 1; continue; }
    print format("{0}", s[i]);
    i = i + 1;
}

// foreach over a seq or set (map: iterate keys(m) or values(m)); the variable must be declared;
// iterates over a clone, so the body may mutate the collection; order not guaranteed
foreach(iter in ints) { sum = sum + iter; }
foreach(key in keys(intsM)) { intsM[key] = intsM[key] + delta; }

// return, with or without a value
return;
return x;

// blocks and the empty statement
{ x = 1; y = 2; }
;
```

**(sketch, from `manual/statements.md` forms)**

State-changing control flow:

```p
goto Done;                     // exit current state (run exit), enter Done (run entry)
goto WaitForRequests, lastReqId;   // payload becomes Done's entry parameter
raise eAddOperation, req;      // abort the function stack; handle the event now, before the queue
raise halt;                    // halt this machine
```

**(sketch)**

No `for`, `do-while`, `loop`, comprehension, `switch`/`match`, `with`/`let-in`, do-notation, labelled break or pipelines. `receive` ([§11](#11-effects-async-and-concurrency)) is the only suspension inside a function.

Statement forms, complete. **(real, `PParser.g4`)**

```antlr
statement : LBRACE statement* RBRACE                               # CompoundStmt
          | ASSERT assertion=expr (COMMA message=expr)? SEMI       # AssertStmt
          | ASSUME assumption=expr (COMMA message=expr)? SEMI      # AssumeStmt
          | PRINT message=expr SEMI                                # PrintStmt
          | RETURN expr? SEMI                                      # ReturnStmt
          | BREAK SEMI | CONTINUE SEMI
          | lvalue ASSIGN rvalue SEMI                              # AssignStmt
          | lvalue INSERT LPAREN expr COMMA rvalue RPAREN SEMI     # InsertStmt
          | lvalue INSERT LPAREN rvalue RPAREN SEMI                # AddStmt
          | lvalue REMOVE expr SEMI                                # RemoveStmt
          | WHILE LPAREN expr RPAREN statement
          | FOREACH LPAREN item=iden IN collection=expr RPAREN (INVARIANT invariants+=expr SEMI)* statement
          | IF LPAREN expr RPAREN thenBranch=statement (ELSE elseBranch=statement)?
          | NEW iden LPAREN rvalueList? RPAREN SEMI                # CtorStmt
          | fun=iden LPAREN rvalueList? RPAREN SEMI                # FunCallStmt
          | RAISE expr (COMMA rvalueList)? SEMI
          | SEND machine=expr COMMA event=expr (COMMA rvalueList)? SEMI
          | ANNOUNCE expr (COMMA rvalueList)? SEMI
          | GOTO stateName (COMMA rvalueList)? SEMI
          | RECEIVE LBRACE recvCase+ RBRACE
          | SEMI                                                   # NoStmt
          ;
lvalue : name=iden | lvalue DOT field=iden | lvalue DOT int | lvalue LBRACK expr RBRACK ;
```

The payload position accepts a list (`rvalueList`); the manual documents a single payload, so lists of more than one value are **(unverified)**.

Expressions beyond operators ([§9](#9-operators)):

```p
t.0                     // tuple field by index
n.x1                    // named tuple field
sq[i]  m[k]  st[i]      // seq index, map lookup, set element by position (order not guaranteed)
sizeof(xs)              // length of seq/set/map
keys(m)  values(m)      // seq[K], seq[V]
x in xs   k in m        // membership (map: key)
default(T)              // default value of any type
new Client((id = 1, server = this))   // create a machine; the value is a reference
Foo(10, "haha")         // call
x as string             // downcast from any/data/supertype; fails at check time if wrong
f to int   ERROR to int // coerce float->int, enum->int (only these)
choose()  choose(10)  choose(xs)      // nondeterministic bool / int in [0,10) / element (map: a key)
$   $$   this   halt   null
format("{0}", x)
```

**(sketch, every form from `manual/expressions.md` and `PParser.g4`)**

## 9. Operators

Precedence follows the order of alternatives in the left-recursive `expr` rule (first = tightest). The grammar declares no `<assoc=right>`, so every binary operator is left-associative under ANTLR's default. Highest to lowest:

| Level | Operators | Operands |
| --- | --- | --- |
| 1 | `( )`, `e.f`, `e.0`, `e is S`, `e targets m`, `inflight e`, `sent e`, `e[i]`, `keys()` `values()` `sizeof()` `default()`, `new`, calls | `is`/`targets`/`inflight`/`sent`: PVerifier specs |
| 2 | unary `-`, `!` | `-` on int/float, `!` on bool |
| 3 | `*` `/` `%` | int×int or float×float, never mixed |
| 4 | `+` `-` | numbers; `+` also concatenates strings |
| 5 | `as T`, `to T` | cast, coerce (binds looser than `+`: `a + b to int` is `(a + b) to int`) |
| 6 | `<` `>` `>=` `<=` `in` | numbers (and strings); `in` on collections |
| 7 | `==` `!=` | any type, structural equality |
| 8 | `&&` | |
| 9 | `\|\|` | |
| 10 | `==>` | implication (any boolean context, used in specs) |
| 11 | `<==>` | equivalence |
| 12 | `forall (x: T) :: e`, `exists (x: T) :: e`, `forall new (e: E) :: ...` | PVerifier; body extends as far right as possible |
| — | `choose(...)`, string literals, `format(...)` | primary forms listed after quantifiers in the grammar |

Statement-level operators (not expressions): `=` (assign, copies), `+=` (insert/add), `-=` (remove).

```p
sq += (i, x);    // insert x at index i, 0 <= i <= sizeof(sq)
mp += (x, y);    // add key x with value y (behaviour when x already exists: unverified)
mp[x] = y;       // add or update
st += (x);       // add to set
sq -= (i);       // remove index i
mp -= (x);       // remove key x
st -= (x);       // remove element x
```

**(real, `manual/statements.md`)**

No user-defined operators, no overloading, no bitwise or shift operators, no `++`/`--`, no compound arithmetic assignment (`x += 1` on an int is the collection-insert form and does not type-check). Integer overflow behaviour is undocumented.

## 10. Errors

There are no exceptions, `try`/`catch`, `finally`/`defer` cleanup, result types or `?` operators. A failure ends the schedule and is reported as a bug.

```p
assert (requestId > 1) && (requestId in allRequestsSet);
assert x >= 0, "Expected x to be always positive";
assert (requestId in allRequestsSet),
  format ("requestId {0} is not in the requests set = {1}", requestId, allRequestsSet);
```

**(real, `manual/statements.md`)**

```p
assume x > 0;                  // PVerifier: restrict executions (statement form, since 3.0)
assume x > 0, "positive";      // optional message
raise eError, info;            // the manual likens it to throwing, but the handler is looked up in the
                               // current state's table, never up the call stack
```

**(sketch)**

Other failures need no syntax: an unhandled event, a deadlock in `receive`, a `hot` spec state at the end of a run, a failed `as` cast, `send` to `null`, an index out of range, `choose` on an empty collection, mutating a map key ([verification](verification.md#built-in-properties)). Protocol-level errors are ordinary data, e.g. `enum tWithDrawRespStatus { WITHDRAW_SUCCESS, WITHDRAW_ERROR }` in a response payload.

## 11. Effects, async and concurrency

P has no effect declarations, handlers, `async`/`await`, generators, tasks or channels. Concurrency is machines (actors with FIFO queues) and these statements:

```p
send server, eRequest, (source = this, reqId = 0);   // asynchronous enqueue; a scheduling point
send server, ePing;                                  // event without payload
new Client((id = 1, server = this));                 // create; constructor arg goes to start entry
announce eSystemConverged, payload;                  // deliver to spec monitors only
raise halt;                                          // stop self
send worker, halt;                                   // stop another machine when it dequeues halt
```

**(real/sketch, `manual/statements.md`, `manual/expressions.md`)**

```p
// receive: block inside a function until one of the listed events; all others are deferred meanwhile
fun AcquireLock(lock: machine)
{
    send lock, eAcquireLock;
    receive {
        case eLockGranted: (result: tResponse) { /* case handler */ }
    }
    print "Lock Acquired!";
}

fun WaitForTime(timer: Timer, time: int)
{
    var success: bool;
    send timer, eStartTimer, time;
    receive {
        case eTimeOut: { success = true; }
        case eStartTimerFailed: { success = false; }
    }
}
```

**(real, `manual/statements.md`; the manual omits the `;` after the `print`, which the grammar requires)**

```p
// per-state queue control
defer eWriteTransReq;               // leave it queued while in this state
ignore ePrepareResp, eTimeOut;      // drop it ("short hand for `on E do { }`")
defer halt;                         // `halt` may be deferred/ignored/handled like any event
on halt goto Pong_Halt;             // (real, Tst/RegressionTests/Integration/Correct/SEM_TwoMachines_8)
on null do { }                      // the "null" (default) event: runs when nothing can be dequeued;
                                    // undocumented in the 3.x manual; regression tests and the runtime's
                                    // DefaultEvent support it; not allowed in specs
```

**(sketch, apart from the line marked real)**

Nondeterminism (`$`, `$$`, `choose`) is in [§8](#8-expressions-and-control-flow). Cancellation is `halt`; there are no resource scopes. Spec monitors may not use `$`, `$$`, `this`, `new`, `send`, `announce` or `receive`.

## 12. Ownership and memory syntax

None. Values have copy semantics (assignment, arguments, returns and payloads are deep copies); there are no references to data, pointers, lifetimes, borrows, modes, `unsafe` or allocation syntax. Machines are created with `new` and stopped with `halt`; nothing frees them. P 2.x's `move`/`swap` argument annotations (`F(g_local swap, y move)`) survive only in static-error regression tests and are no longer in the lexer ([memory](memory.md#6-linearity-affinity-uniqueness-in-the-types)). The 2013 `delete` statement is gone.

## 13. Modules and visibility

Files: a project's `.p` files are compiled together as one global scope; there are no `import`/`export` statements, packages or namespaces in the language. The `.pproj` file lists source folders and included projects. **(real, `advanced/PProject.md`)**

```xml
<Project>
  <ProjectName>TwoPhaseCommit</ProjectName>
  <InputFiles>
    <PFile>./PSrc/</PFile>
    <PFile>./PSpec/</PFile>
    <PFile>./PTst/</PFile>
    <PFile>./PForeign/</PFile>
  </InputFiles>
  <OutputDir>./PGenerated/</OutputDir>
  <IncludeProject>../Common/Timer/Timer.pproj</IncludeProject>
  <IncludeProject>../Common/FailureInjector/FailureInjector.pproj</IncludeProject>
</Project>
```

Visibility: machine fields and machine-local functions are private to that machine; everything else is global. There are no visibility modifiers.

"Modules" in P are sets of machines used to build closed systems for tests, not code units. The full module-expression grammar. **(real, `PParser.g4`)**

```antlr
modExpr : LPAREN modExpr RPAREN
        | LBRACE bindslist+=bindExpr (COMMA bindslist+=bindExpr)* RBRACE      # PrimitiveModuleExpr
        | iden                                                                # NamedModule
        | op=COMPOSE mexprs+=modExpr (COMMA mexprs+=modExpr)+
        | op=UNION   mexprs+=modExpr (COMMA  mexprs+=modExpr)+
        | op=HIDEE  nonDefaultEventList IN modExpr
        | op=HIDEI idenList IN modExpr
        | op=ASSERT  idenList IN modExpr
        | op=RENAME  oldName=iden TO newName=iden IN modExpr
        | op=MAIN mainMachine=iden IN modExpr ;
bindExpr : (mName=iden | mName=iden RARROW iName=iden) ;
namedModuleDecl : MODULE name=iden ASSIGN modExpr SEMI ;
```

```p
module client = { Client };
module server = { Server, Timer };
module serverAbs = { AbstractServer -> Server, Timer };   // `new Server(..)` creates AbstractServer
module system = (union client, server);
module checked = assert AtomicitySpec, EventualResponse in TwoPhaseCommit;
module FailureDetector = (union {FailureDetector, Node, Client }, Timer);
implementation impl[main = Main]: (compose Elevator, User);     // ModP: composition (checks interfaces)
implementation impl2[main = Main]: {M -> I2, M -> I3, Main};    // bind machine M to interfaces
module hidden = hidee eInternal in system;                       // hide events      (sketch)
module hiddenI = hidei IServer in system;                        // hide interfaces  (sketch)
module renamed = rename Server to Server2 in system;             // rename           (sketch)
module withMain = main Driver in system;                         // set main machine (sketch)
```

**(real except lines marked sketch; `manual/modulesystem.md`, `FailureDetectorModules.p`, `ElevatorMod/Elevator.p`, `InterfaceTest/interface1.p`)** The manual leaves `compose`, `hidee`, `hidei` and `rename` undocumented ("mostly used for more advanced compositional reasoning"); their exact semantics are in ModP (OOPSLA 2018), not the manual.

## 14. Metaprogramming syntax

None: no macros, quotes, splices, attributes, annotations, pragmas, compile-time blocks, derive or reflection. The only compile-time evaluation is test-parameter expansion ([§17](#tests)). `format` is the only template.

## 15. Specification and proof syntax

Checker-side specifications (`spec`, `scenario`, `hot`/`cold`, `assert`, `announce`, tests) are in [§17](#17-language-specific-forms). The PVerifier forms (since 3.0, August 2025) follow. They are top-level declarations except loop invariants, contracts, `assume` and the predicates.

```p
// pure functions: uninterpreted (no body) or defined by an expression
pure participants(): set[machine];
pure coordinator(): machine;
pure preference(m: machine) : bool;
pure owns(n: Node, k: tKey): bool = k in n.kv;

// initial-state constraints
init-condition forall (m: machine) :: m == coordinator() <==> m is Coordinator;
init-condition forall (c: Coordinator) :: c.yesVotes == default(set[machine]);

// axioms (no name)
axiom forall (q1: set[machine], q2: set[machine]) ::
    isQuorum(q1) && isQuorum(q2) ==> exists (a: machine) :: a in q1 && a in q2;

// global invariants (named)
invariant safety: forall (p1: Participant) :: p1 is Accepted ==> (forall (p2: Participant) :: preference(p2));
invariant never_req_to_coordinator: forall (e: event) :: e is eVoteReq && e targets coordinator() ==> !inflight e;
```

**(real, `PVerifierLanguageExtensions/{pure,init-condition,specification}.md`, `Tutorial/Advanced/{5_Consensus,7_ShardedKV}/PSrc/System.p`)**

```p
// groups of invariants: Lemma and Theorem (capitalised keywords; same grammar)
Lemma system_config {
    invariant one_coordinator: forall (m: machine) :: m == coordinator() <==> m is Coordinator;
    invariant participant_set: forall (m: machine) :: m in participants() <==> m is Participant;
}
Theorem safety {
    invariant unique_lock_holder:
        forall (n1: Node, n2: Node) :: n1.has_lock && n2.has_lock ==> n1 == n2;
}

// proof scripts: optional name; each step is cached; cycles are rejected
Proof {
    prove system_config;
    prove kondo using system_config;
    prove safety using kondo;
    prove default using system_config;     // `default`: P's built-in obligations
}
Proof kondo_proof {
    prove kondo using system_config;
    prove safety using kondo, system_config_participant_set;
}
```

**(real, `proof.md`, `Tutorial/Advanced/8_LockServer`, `2_TwoPhaseCommitVerification/Single`)**

```p
// full proof-step grammar: several targets, all goals, all premises, exclusions
prove a, b using c, d except e;
prove * using *;
```

**(sketch; grammar `proofItem : PROVE (targets | '*' | DEFAULT) (USING (premises | '*'))? (EXCEPT excludes)? ';'`)**

```p
// loop invariants on foreach; `forall new` ranges over events sent by the loop
foreach (p in participants())
    invariant forall new (e: event) :: forall (m: machine) :: e targets m ==> m in participants();
    invariant forall new (e: event) :: e is eVoteReq;
{
    send p, eVoteReq;
}

// contracts: on body-less (foreign/abstract) functions, with a named return value
fun RandomParticipant(s: set[machine])
    return (x: machine);
    ensures x in s;
    requires NotEmpty(s);
```

**(real, `specification.md`; the doc writes `ensures` before `requires`, while the grammar orders `(REQUIRES …)* (ENSURES …)*`, so the doc's order may not parse (unverified))**

```p
// predicates usable in invariants
e is eVoteReq          // event kind; also `m is Accepted` (machine in state) and `m is Coordinator` (type)
e targets m            // event's destination
inflight e             // sent, not yet received
sent e                 // ever sent
c.yesVotes             // machine fields readable only after quantifying over that machine type
```

**(sketch)** Message-chain syntax from the OOPSLA 2023 paper is not in the 3.x grammar. There are no refinement types, ghost code, tactics or `requires`/`ensures` on functions with bodies.

## 16. Foreign interface

```p
type tPriorityQueue;                                                  // foreign type
fun AddElement(queue: tPriorityQueue, elem: any, priority: int): tPriorityQueue;  // global foreign fun
machine Client {
  fun AddIntToQueue(queue: tPriorityQueue, elem: int, p: int): tPriorityQueue;    // machine-local
}
```

**(real, `Tutorial/PriorityQueue`)** Implementations per backend:

```csharp
// PChecker (C#): namespace PImplementation; global functions in a static partial class,
// with the calling StateMachine appended as the last parameter
namespace PImplementation
{
  public static partial class GlobalFunctions
  {
      public static tPriorityQueue CreatePriorityQueue(StateMachine machine)
      {
          machine.LogLine("Creating Priority Queue!");
          return new tPriorityQueue();
      }
  }
  // machine-local functions go in the partial class generated for that machine
  partial class Client
  {
      public static tPriorityQueue AddIntToQueue(tPriorityQueue queue, IPValue elem, PInt priority)
      { queue.Add(new ElementWithPriority(elem, priority)); return queue; }
  }
  // a foreign type implements IPValue (Equals, Clone) and has the P type's name
  public class tPriorityQueue : IPValue { /* ... */ }
}
```

**(real, `Tutorial/PriorityQueue/PForeign/*.cs`, abridged)** PEx and PObserve use Java (`package pex.model; public class PExForeignCode { … }` for PEx). One implementation is needed per backend language. Nondeterminism in foreign code must go through `machine.TryRandom…` (PChecker) or is forbidden (PEx). There is no FFI to C in the current backends.

## 17. Language-specific forms

### Machines and states

State machine grammar. **(real, `PParser.g4`)**

```antlr
implMachineDecl : MACHINE name=iden receivesSends* machineBody ;
machineBody : LBRACE machineEntry* RBRACE;
machineEntry : varDecl | funDecl | stateDecl ;
stateDecl : START? temperature=(HOT | COLD)? STATE name=iden LBRACE stateBodyItem* RBRACE ;
stateBodyItem : ENTRY anonEventHandler | ENTRY funName=iden SEMI
              | EXIT noParamAnonEventHandler | EXIT funName=iden SEMI
              | DEFER nonDefaultEventList SEMI | IGNORE nonDefaultEventList SEMI
              | ON eventList DO funName=iden SEMI | ON eventList DO anonEventHandler
              | ON eventList GOTO stateName SEMI
              | ON eventList GOTO stateName WITH anonEventHandler
              | ON eventList GOTO stateName WITH funName=iden SEMI ;
eventList : eventId (COMMA eventId)* ;
eventId : NullLiteral | HALT | iden ;
```

```p
machine BankServer
{
  var database: Database;

  start state Init {                      // exactly one start state
    entry (initialBalance: map[int, int]){ // `new BankServer(x)` passes x here
      database = new Database((server = this, initialBalance = initialBalance));
      goto WaitForWithdrawRequests;
    }
  }

  state WaitForWithdrawRequests {
    on eWithDrawReq do (wReq: tWithDrawReq) { /* ... */ }
  }
}
```

**(real, `Tutorial/1_ClientServer/PSrc/Server.p`, abridged)**

```p
on eWarmUpCompleted goto CoffeeMakerReady;                               // transition only
on eTimeOut goto WaitForTransactions with { DoGlobalAbort(TIMEOUT); }    // run, then transition
on eSpec_BankBalanceIsAlwaysCorrect_Init goto WaitForWithDrawReqAndResp with (balance: map[int, int]) {
  bankBalance = balance;
}
```

**(real, `manual/statemachines.md`)** Order on a `goto ... with`: run the handler, run the current state's `exit`, enter the target and run its `entry`.

### Specifications: `spec` monitors

```p
spec GuaranteedProgress observes eRequest, eResponse {
    var pendingReqs: set[int];
    start state NopendingRequests {
        on eRequest goto PendingReqs with (req: tRequest){
            pendingReqs += (req.rId);
        }
    }
    hot state PendingReqs {                       // a run must not end here
        on eResponse do (resp: tResponse) {
            assert resp.rId in pendingReqs,
                format ("unexpected rId: {0} received, expected one of {1}", resp.rId, pendingReqs);
            if(resp.status == SUCCESS)
            {
                pendingReqs -= (resp.rId);
                if(sizeof(pendingReqs) == 0)
                    goto NopendingRequests;
            }
        }
        on eRequest goto PendingReqs with (req: tRequest){
            pendingReqs += (req.rId);
        }
    }
}
```

**(real, `manual/monitors.md`)** `spec Name observes E1, E2 { … }`: one global instance; runs synchronously at each `send`/`announce` of an observed event; `hot` marks states that must be left (liveness), `cold` marks the opposite (used by scenarios).

### Coverage: `scenario` monitors (**master only**, PR #985, July 2026)

```p
scenario WriteCommitted observes eWriteTransReq, eWriteTransResp {
  start hot state Init {
    on eWriteTransReq goto SawReq;
    on eWriteTransResp do { }
  }
  hot state SawReq {
    on eWriteTransResp do (r: tWriteTransResp) { if (r.status == SUCCESS) { goto Done; } }
    on eWriteTransReq do { }
  }
  cold state Done {                             // reaching it = the scenario was covered
    on eWriteTransReq do { }
    on eWriteTransResp do { }
  }
}
```

**(real, `eval/fest-scenario-coverage/scenarios/TwoPhaseCommit/Scenarios.p`)** Attached to every test automatically, counted for coverage, exempt from the liveness check.

### Tests

```antlr
testDecl : TEST (PARAM globalParam=param)? (ASSUME assumeExpr=expr)? (twise)? testName=iden
             (LBRACK MAIN ASSIGN mainMachine=iden RBRACK) COLON modExpr SEMI        # SafetyTestDecl
         | TEST testName=iden (LBRACK MAIN ASSIGN mainMachine=iden RBRACK) COLON
             modExpr REFINES modExpr SEMI                                           # RefinementTestDecl ;
twise : (PAIRWISE | LPAREN IntLiteral WISE RPAREN);
```

**(real, `PParser.g4`)**

```p
test tcSingleClient [main=TestWithSingleClient]:
  assert BankBalanceIsAlwaysCorrect, GuaranteedWithDrawProgress in
  (union Client, Bank, { TestWithSingleClient });

param nClients: int;
test param (nClients in [2, 3, 4]) tcParameterizedMultipleClients [main=TestWithConfig]:
  assert BankBalanceIsAlwaysCorrect, GuaranteedWithDrawProgress in
  (union Client, Bank, { TestWithConfig });

test param (pNumClients in [2, 3], pNumParticipants in [3, 4, 5],
           pNumTransPerClient in [1, 2], pFailParticipants in [0, 1])
  assume (pNumParticipants > pNumClients && pFailParticipants < pNumParticipants/2)
  (2 wise) tcParametricTests [main=TestWithConfig]:
  assert AtomicityInvariant, Progress in
  (union TwoPhaseCommit, TwoPCClient, FailureInjector, { TestWithConfig });
```

**(real, `Tutorial/1_ClientServer/PTst/Testscript.p`, `Tutorial/2_TwoPhaseCommit/PTst/TestScripts.p`)**

```p
test param (n in [2, 3], b in [true, false]) pairwise tcPairs [main=Driver]: { Driver, Server };
test tcRefines [main=Driver]: (union Impl, { Driver }) refines (union Abs, { Driver });
```

**(sketch from grammar; the refinement form is undocumented in the manual)** A parameterised test expands into one test per combination, named like `tcParameterizedMultipleClients___nClients_2`.

### Test drivers

A driver is an ordinary machine whose `start` entry builds the world, usually with `choose` for sizes and values, and `announce`s initial state to specs:

```p
machine TestWithMultipleClients
{
  start state Init {
    entry {
      // multiple clients between (2, 4)
      SetupClientServerSystem(choose(3) + 2);
    }
  }
}
```

**(real, `Tutorial/1_ClientServer/PTst/TestDriver.p`)**

## 18. A complete file

A replicated register: a client writes through a primary that forwards to replicas over an unreliable network, with a timer-driven retry, a safety spec, a liveness spec and two tests. **(sketch)**

```p
/* Replicated register model */
type tWrite = (client: machine, rId: int, val: int);
type tAck   = (rId: int, ok: bool);

event eWrite: tWrite;
event eReplicate: (primary: machine, rId: int, val: int);
event eReplicaAck: (replica: machine, rId: int);
event eWriteResp: tAck;
event eTimeOut;
event eStartTimer;

machine Replica {
  var value: int;
  start state Serve {
    on eReplicate do (r: (primary: machine, rId: int, val: int)) {
      value = r.val;
      if ($) send r.primary, eReplicaAck, (replica = this, rId = r.rId);   // ack may be lost
    }
  }
}

machine Primary {
  var replicas: set[machine];
  var acks: set[machine];
  var pending: tWrite;
  var timer: machine;

  start state Init {
    entry (n: int) {
      var i: int;
      while (i < n) { replicas += (new Replica()); i = i + 1; }
      timer = new Timer(this);
      goto Idle;
    }
  }
  state Idle {
    on eWrite goto Replicating with (w: tWrite) { pending = w; }
    ignore eReplicaAck, eTimeOut;
  }
  state Replicating {
    entry {
      var r: machine;
      acks = default(set[machine]);
      foreach (r in replicas) { send r, eReplicate, (primary = this, rId = pending.rId, val = pending.val); }
      send timer, eStartTimer;
    }
    defer eWrite;
    on eReplicaAck do (a: (replica: machine, rId: int)) {
      if (a.rId != pending.rId) return;
      acks += (a.replica);
      if (sizeof(acks) == sizeof(replicas)) {
        send pending.client, eWriteResp, (rId = pending.rId, ok = true);
        goto Idle;
      }
    }
    on eTimeOut goto Replicating;           // retry the whole round
  }
}

machine Timer {
  var owner: machine;
  start state Init { entry (o: machine) { owner = o; goto Wait; } }
  state Wait { on eStartTimer do { if (choose(10) == 0) send owner, eTimeOut; else send this, eStartTimer; } }
}

spec AcksMatchRequests observes eWrite, eWriteResp {
  var seen: set[int];
  start state Watch {
    on eWrite do (w: tWrite) { seen += (w.rId); }
    on eWriteResp do (a: tAck) { assert a.rId in seen, format("unknown rId {0}", a.rId); }
  }
}

spec EveryWriteAnswered observes eWrite, eWriteResp {
  var open: set[int];
  start state Done { on eWrite goto Open with (w: tWrite) { open += (w.rId); } }
  hot state Open {
    on eWrite do (w: tWrite) { open += (w.rId); }
    on eWriteResp do (a: tAck) { open -= (a.rId); if (sizeof(open) == 0) goto Done; }
  }
}

param nReplicas: int;
machine Driver {
  start state Init {
    entry {
      var p: machine;
      p = new Primary(nReplicas);
      send p, eWrite, (client = this, rId = 1, val = choose(5));
    }
    ignore eWriteResp;
  }
}

module Register = { Primary, Replica, Timer };
test param (nReplicas in [1, 2, 3]) tcRegister [main=Driver]:
  assert AcksMatchRequests, EveryWriteAnswered in (union Register, { Driver });
```

The timer's busy self-send in `Wait` mirrors `Tutorial/Common/Timer`, where a `choose(10)` gate is used "to avoid livelocks".

## 19. Syntax that changed recently or is unstable

| Form | Status |
| --- | --- |
| `scenario Name observes … { … }`, `cold` states as coverage targets | Added on `master` (PR #985, 2026-07-21); not in 3.1.0 |
| `pure`, `init-condition`, `invariant`, `axiom`, `Lemma`, `Theorem`, `Proof`/`prove … using … except`, `assume`, `is`, `targets`, `inflight`, `sent`, `forall`/`exists`/`forall new`, `==>`, `<==>`, loop invariants, `requires`/`ensures`/`return (x: T)` | Added in 3.0.0 (2025-08-13) for PVerifier; only a subset of P is accepted by that backend |
| Multi-error type checking | 3.1.0 default; `--strict-errors` restores abort-on-first (a CLI change, not syntax) |
| `float(base, exp)` literal | Parses; the type checker throws `NotImplementedException` |
| `paramtest`, `safe` | Reserved tokens with no grammar rule |
| `compose`, `hidee`, `hidei`, `rename`, `refines`, `interface`, `receives`/`sends`, `creates`, `eventset`, `implementation` | ModP-era (2018) forms; in the grammar and regression tests, undocumented or marked "will be added later" in the manual |
| `on null` default handler | In the grammar, runtime and regression tests; absent from the 3.x manual |
| `$$` fair nondeterminism | In the lexer; undocumented |
| `move`, `swap` argument annotations | Removed (not in the lexer); survive in static-error tests and compiler AST |
| `push` transitions, `pop`, `delete` (P 1.x / 2013) | Not in the lexer; `pop` still appears in a compiler error template |
| CLI `pc -proj:` | P 1.x; replaced by `p compile` / `p check` in 2.x |
| Message-chain syntax (OOPSLA 2023) | Not in the 3.x grammar |

## Sources

All read 2026-12-20 from a shallow clone of [github.com/p-org/P](https://github.com/p-org/P) at `05038c8` (2026-11-26), with the GitHub commit history of `Src/PCompiler/CompilerCore/Parser/` checked on the same day (last change PR #985).

- Grammar: `Src/PCompiler/CompilerCore/Parser/PLexer.g4`, `PParser.g4`; type checker: `TypeChecker/ExprVisitor.cs` (`VisitExpFloat`), `TypeChecker/DeclarationVisitor.cs` (event sets, `null` handlers), `DefaultTranslationErrorHandler.cs`; runtime: `Src/PChecker/CheckerCore/Runtime/StateMachines/{StateMachine.cs,EventQueues/EventQueue.cs}` (default event), `SystematicTesting/ControlledRuntime.cs`
- Manual ([p-org.github.io/P](https://p-org.github.io/P/), `Docs/docs/manual/`): `datatypes`, `events`, `expressions`, `statements`, `functions`, `statemachines`, `monitors`, `modulesystem`, `testcases`, `foreigntypesfunctions`; `advanced/PProject.md`; `advanced/PVerifierLanguageExtensions/{pure,init-condition,specification,proof,twophasecommitverification}.md`
- Tutorials: `1_ClientServer`, `2_TwoPhaseCommit`, `4_FailureDetector`, `Common/Timer`, `PriorityQueue`, `Advanced/{2_TwoPhaseCommitVerification,5_Consensus,7_ShardedKV,8_LockServer}`; `eval/fest-scenario-coverage/scenarios/TwoPhaseCommit/Scenarios.p`
- Regression tests: `Tst/RegressionTests/Feature5ModuleSystem/Correct/{InterfaceTest,ElevatorMod}`, `Feature4DataTypes/StaticError/EventSets_2`, `Feature1SMLevelDecls/Correct/{MoreThan32Events,BugRepro}`, `Integration/Correct/SEM_TwoMachines_8`, `Feature2Stmts/StaticError/linear`
- GitHub: PR [#985](https://github.com/p-org/P/pull/985), issue [#664](https://github.com/p-org/P/issues/664); `ChangeList.md`
- Desai et al., OOPSLA 2018 (ModP), for module operators and permissions
