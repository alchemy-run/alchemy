# C# and F#: syntax

Describes **C# 15** (.NET 11, November 2026; preview features marked) and **F# 11** (with F# 11.2 previews marked), as of 2026-12-20.
Checked against the [C# language reference](https://learn.microsoft.com/dotnet/csharp/language-reference/) and [C# standard (draft v8)](https://learn.microsoft.com/dotnet/csharp/language-reference/language-specification/readme), and the [F# language reference](https://learn.microsoft.com/dotnet/fsharp/language-reference/) and [F# language specification 4.1](https://fsharp.org/specs/language-spec/) (older than the compiler; newer forms from the "What's new" pages).

Labels: **(real)** = copied from the reference or the docs' inline examples; **(sketch)** = composed for this page from documented forms, not compiled; **(unverified)** = a form or version number not confirmed against a current source. Version tags ("C# 12", "F# 8") mark when a form arrived; anything untagged predates C# 9 / F# 6.

Contents: [Part I: C#](#part-i-c) · [Part II: F#](#part-ii-f) · [Sources](#sources)

---

# Part I: C#

## 1. Lexical structure

```csharp
// line comment
/* block comment (does not nest) */
/// <summary>XML doc comment on the next declaration.</summary>
/// <param name="x">Tags: summary, param, returns, remarks, example, see cref="T"/>, inheritdoc …</param>
/** multi-line XML doc comment (rare) */
```

**Identifiers.** Unicode letters, digits, `_`; must not start with a digit. `@` lets a keyword be an identifier (`@class`, `@if`). Case-sensitive. Conventions (not rules): `PascalCase` for types, members, namespaces; `camelCase` for locals and parameters; `_camelCase` for private fields; `I` prefix for interfaces; `T` prefix for type parameters; `Async` suffix for task-returning methods.

**Layout.** Free-form: whitespace is insignificant, statements end with `;`, blocks use `{ }`. The one newline-sensitive form is a preprocessor directive (`#if …`), which must start its own line, and raw string literals, whose closing `"""` sets the indentation.

**Keywords (reserved, 77)** — usable as identifiers only with `@` **(real, keyword reference)**:

```
abstract  as        base      bool      break     byte      case      catch     char      checked
class     const     continue  decimal   default   delegate  do        double    else      enum
event     explicit  extern    false     finally   fixed     float     for       foreach   goto
if        implicit  in        int       interface internal  is        lock      long      namespace
new       null      object    operator  out       override  params    private   protected public
readonly  ref       return    sbyte     sealed    short     sizeof    stackalloc static   string
struct    switch    this      throw     true      try       typeof    uint      ulong     unchecked
unsafe    ushort    using     virtual   void      volatile  while
```

**Contextual keywords** — keywords only in a context; new keywords are added this way so old programs keep compiling **(real, keyword reference)**:

```
add  allows  alias  and  ascending  args  async  await  by  closed  descending  dynamic  equals
extension  field  file  from  get  global  group  init  into  join  let  managed  nameof  nint
not  notnull  nuint  on  or  orderby  partial  record  remove  required  safe  scoped  select
set  unmanaged  union  value  var  when  where  with  yield
```

Recent ones: `record`/`init` (C# 9), `required`/`file`/`scoped` (C# 11), `allows` (C# 13), `field`/`extension` (C# 14), `union`/`closed` (C# 15), `safe` (C# 15 preview).

## 2. Literals

**(sketch, from the built-in types reference)**

```csharp
// integers: decimal, hex, binary; `_` separators anywhere between digits
int     a = 1_000_000;
int     h = 0xFF_EC_DE_5E;
int     b = 0b_1010_0001;
uint    u = 42u;          // U
long    l = 42L;          // L (lowercase l allowed, warns)
ulong   ul = 42UL;        // UL, LU, ul, lu …
// no suffix: first of int, uint, long, ulong that fits; no literal suffix for byte/short/nint/BigInteger
byte    small = 200;      // a constant that fits converts implicitly; `byte x = 300;` is CS0031

// reals
double  d = 1.5, e = 1e-3, d2 = 2D;    // default real type is double
float   f = 1.5f;                       // F
decimal m = 19.99m;                     // M
// no hex floats; Half has no literal

// characters (UTF-16 code units)
char c1 = 'a', c2 = '\n', c3 = '\u0041', c4 = '\x41', c5 = '\e';  // \e = U+001B, C# 13
// escapes: \' \" \\ \0 \a \b \e \f \n \r \t \v \uXXXX \UXXXXXXXX \xH[H][H][H]

// strings
string s1 = "line\tTab \"quoted\"";
string s2 = @"C:\no\escapes ""doubled quote""";        // verbatim: may span lines
string s3 = $"Hello {name}, {total,10:C2} {(ok ? "y" : "n")}";   // interpolation: {expr,align:format}
string s4 = $@"{dir}\file.txt";                          // interpolated verbatim ($@ or @$)
string s5 = """
    Raw: "quotes" and \backslashes\ are literal.
    Indentation up to the closing quotes is removed.
    """;                                                  // C# 11
string s6 = $$"""{ "name": "{{name}}" }""";              // C# 11: $$ means {{ }} interpolates, { is literal
ReadOnlySpan<byte> u8 = "GET "u8;                         // C# 11: UTF-8 bytes; not a const
// interpolation holes may contain newlines (C# 11); constant interpolated strings are const (C# 10)

// other
bool t = true, f2 = false;
object? n = null;
int z = default;                 // the default literal (C# 7.1); default(T) is the long form

// tuples (System.ValueTuple)
var pt = (1, "a");
var named = (X: 1, Y: 2);        // element names are compile-time only
(int, string) typed = (1, "a");

// collection expressions (C# 12): target-typed to arrays, List<T>, Span<T>, ImmutableArray<T> …
int[] arr = [1, 2, 3];
List<int> list = [.. arr, 4];                                     // .. spreads
Span<int> span = [1, 2];
HashSet<string> set = [with(StringComparer.OrdinalIgnoreCase), "a", "A"];   // C# 15: constructor args

// older initializer forms
var arr2  = new[] { 1, 2, 3 };
var grid  = new int[2, 3];                       // rectangular array
var jag   = new int[][] { [1], [2, 3] };         // jagged array
var lst   = new List<int> { 1, 2, 3 };           // collection initializer (calls Add)
var dict  = new Dictionary<string, int> { ["a"] = 1, ["b"] = 2 };   // index initializer
var anon  = new { Name = "x", Count = 3 };       // anonymous type (unnameable)
var p     = new Point(1, 2) { Label = "p" };     // object initializer after a constructor
Point q   = new(1, 2);                           // target-typed new (C# 9)

// ranges and indices (System.Range / System.Index)
var last   = arr[^1];       // index from end
var middle = arr[1..^1];    // range; `..` alone is everything
Range r    = 2..;
```

No regex, set, map, duration, symbol or unit literals; those are library types (`new Regex(...)`, `TimeSpan.FromSeconds(5)`).

## 3. Bindings and declarations

```csharp
// (sketch)
int x = 1;               // mutable local, explicit type
var y = 2;               // inferred local (still statically typed)
const int Max = 10;      // compile-time constant: primitives, string, enums, null
x = 3; x += 1; x++;      // locals are mutable; there is no immutable local (`readonly` is fields only)

// declarations inside expressions
if (int.TryParse(s, out var n)) Use(n);        // out variable
if (obj is string str) Use(str);               // pattern variable
var (q, rem) = Math.DivRem(7, 2);              // deconstruction into new locals
(int a, var b) = (1, "two");                   // mixed
(x, y) = (y, x);                               // deconstructing assignment (swap)
_ = Compute();                                 // discard
var (_, second) = pair;

// ref locals and scoped
ref int slot = ref arr[0];                     // alias to storage
ref readonly int ro = ref arr[0];
scoped Span<int> tmp = stackalloc int[4];      // C# 11: may not escape

// fields (in types)
private readonly List<int> _items = [];        // assign once, in declaration or constructor
private static int s_count;
public const string Name = "svc";
public static readonly TimeSpan Timeout = TimeSpan.FromSeconds(5);
```

**Scoping.** Block-scoped (`{ }`), and a name can't be reused in a nested block while the outer one is in scope: C# forbids shadowing a local with a local (CS0136). Lambdas and local functions may not shadow enclosing locals before C# 8; since C# 8, a lambda/local-function *parameter* may (sketch, from the lambda reference). Pattern and `out` variables in an `if` condition are scoped to the enclosing block.

## 4. Functions

```csharp
// (sketch)
// methods
public int Add(int a, int b) { return a + b; }
public int Add3(int a, int b, int c) => a + b + c;           // expression-bodied member
public static T Max<T>(T a, T b) where T : IComparable<T> => a.CompareTo(b) >= 0 ? a : b;

// parameters
void Log(string msg, int level = 0, [CallerMemberName] string? caller = null) { }  // optional with default
Log("hi", level: 2);                                          // named argument
int Sum(params int[] xs) => xs.Sum();                         // variadic
int Sum2(params ReadOnlySpan<int> xs) { /* … */ return 0; }   // params collections, C# 13
void Swap(ref int a, ref int b) { (a, b) = (b, a); }          // by reference, read/write
double Dot(in Vec a, in Vec b) => a.X * b.X;                  // by reference, read-only
bool TryGet(string k, out int v) { v = 0; return false; }     // must assign
void Look(ref readonly Vec v) { }                             // C# 12
Swap(ref p, ref q); TryGet("k", out var v2); Look(in vec);    // call-site markers

// extension methods (classic) and extension blocks (C# 14)
public static class StringExt
{
    public static bool IsBlank(this string s) => string.IsNullOrWhiteSpace(s);
}
public static class Seq
{
    extension<T>(IEnumerable<T> source)                       // receiver
    {
        public bool IsEmpty => !source.Any();                 // extension property
        public T this[int i] => source.ElementAt(i);          // extension indexer, C# 15
    }
    extension<T>(IEnumerable<T>)                              // static extensions
    {
        public static IEnumerable<T> operator +(IEnumerable<T> l, IEnumerable<T> r) => l.Concat(r);
    }
}

// local functions
int Fact(int n)
{
    return Go(n, 1);
    static int Go(int n, int acc) => n <= 1 ? acc : Go(n - 1, acc * n);  // static: captures nothing
}

// lambdas
Func<int, int> sq = x => x * x;
Func<int, int, int> add = (a, b) => a + b;
Action hello = () => Console.WriteLine("hi");
Func<int, int> st = static x => x + 1;                        // C# 9: may not capture
Func<int, int, int> first = (a, _) => a;                      // discard parameter, C# 9
var parse = (string s) => int.Parse(s);                       // natural type Func<string,int>, C# 10
var choose = object (bool b) => b ? 1 : "one";                // explicit return type, C# 10
var inc = (int x, int by = 1) => x + by;                      // default parameter, C# 12
var f2 = [Pure] (int x) => x;                                 // attribute on a lambda, C# 10
TryParse<int> tp = (text, out result) => int.TryParse(text, out result);  // modifiers w/o types, C# 14
Func<Task<int>> af = async () => { await Task.Delay(1); return 1; };

// anonymous method (C# 2 form), delegates, method groups
Func<int, int> old = delegate (int x) { return x + 1; };
public delegate bool Predicate2<in T>(T value);               // delegate type declaration
Func<string, int> len = Measure;                              // method group conversion

// recursion is ordinary; no tail-call guarantee in C#
```

There is no currying, partial application or pipeline operator; chaining uses methods (`xs.Where(...).Select(...)`). Operators are not first-class functions (wrap them: `(a, b) => a + b`).

## 5. Types

```csharp
// (sketch)
// built-in aliases → System types
bool  byte  sbyte  short  ushort  int  uint  long  ulong  nint  nuint   // nint/nuint: C# 9
char  float  double  decimal  string  object  dynamic  void

// nullable
int?    maybe = null;        // System.Nullable<int>: a real wrapper struct
string? name  = null;        // annotation only (nullable reference types)

// arrays, pointers, functions
int[]   one;   int[,] two;   int[][] jagged;
int*    ptr;                         // unsafe
Func<int, string> f;   Action<int> a;   Predicate<int> p;
delegate*<int, int> fp;              // function pointer, C# 9, unsafe
delegate* unmanaged[Cdecl]<int, int> nfp;

// tuples
(int Count, string Label) t;   ValueTuple<int, string> t2;

// aliases (file-scoped; any type since C# 12)
using Point2 = (int X, int Y);
using Ids = System.Collections.Generic.List<int>;
global using Json = System.Text.Json.JsonSerializer;   // C# 10

// generics and constraints
class Repo<TKey, TValue>
    where TKey : notnull, IEquatable<TKey>
    where TValue : class, new()
{ }
void M<T>() where T : struct { }             // also: class, class?, unmanaged, notnull, default (overrides)
void N<T, U>() where T : U { }               // naked type parameter bound
void R<T>(T x) where T : allows ref struct { }   // anti-constraint, C# 13
interface IProducer<out T> { T Get(); }      // covariant (interfaces/delegates only)
interface IConsumer<in T> { void Put(T x); } // contravariant
interface IAdd<TSelf> where TSelf : IAdd<TSelf> { static abstract TSelf operator +(TSelf a, TSelf b); }  // C# 11

// type operators in expressions
typeof(List<>)   typeof(int)   default(T)   sizeof(int)   nameof(List<>)   // nameof unbound: C# 14
```

No union-of-literal types, intersection types, type-level functions, higher-kinded types or type-level numbers. Unions of named types: `union` (§6). Newtypes are single-field `readonly record struct`s.

## 6. Data type declarations

```csharp
// (sketch)
// class: reference type, single inheritance
public class Animal(string name)                       // primary constructor, C# 12 (classes/structs)
{
    public string Name { get; } = name;
    public virtual string Speak() => "...";
}
public sealed class Dog(string name) : Animal(name), IComparable<Dog>
{
    public override string Speak() => "woof";
    public int CompareTo(Dog? other) => string.Compare(Name, other?.Name);
}
public abstract class Shape { public abstract double Area { get; } }
public static class Util { public static int Twice(int x) => 2 * x; }
file class Helper { }                                  // visible in this file only, C# 11

// struct: value type
public struct Mutable { public int X; }
public readonly struct Money(decimal amount, string ccy) { public decimal Amount { get; } = amount; }
public ref struct Window(Span<byte> buf) { public Span<byte> Buf = buf; }   // stack-only
public readonly ref struct Reader { private readonly ref byte _start; }    // ref field, C# 11

// records: value equality, ToString, Deconstruct, with
public record Person(string First, string Last);          // record class, positional (init props)
public record class Person2 { public required string Name { get; init; } }
public record struct Pt(int X, int Y);                    // mutable positional props
public readonly record struct Id(Guid Value);
public sealed record Admin(string First, string Last, int Level) : Person(First, Last);

// closed hierarchies, C# 15
public closed record class Result<T>;
public sealed record class Ok<T>(T Value) : Result<T>;
public sealed record class Err<T>(string Error) : Result<T>;

// unions of existing types, C# 15
public union Pet(Cat, Dog, Bird);
public union Number(int, double) { public double AsDouble => this switch { int i => i, double d => d }; }
[Union] public struct IntOrText { public IntOrText(int i) => Value = i; public IntOrText(string s) => Value = s; public object? Value { get; } }

// enums: named integral constants (open: any value casts in)
public enum Color { Red, Green = 5, Blue }
public enum Small : byte { A, B }
[Flags] public enum Perm { None = 0, Read = 1, Write = 2, All = Read | Write }

// interfaces: abstract, default (C# 8), static abstract/virtual (C# 11), private members
public interface IShape
{
    double Area { get; }
    string Describe() => $"area {Area}";                  // default implementation
    static abstract IShape Unit { get; }
    static IShape Make() => throw null!;                  // non-virtual static
}

// members
public class Account
{
    private decimal _balance;
    public decimal Balance { get => _balance; private set => _balance = value; }
    public string Owner { get; init; } = "";               // init-only, C# 9
    public required string Iban { get; set; }             // must be set by initializer, C# 11
    public string Note { get; set => field = value.Trim(); } = "";   // `field`, C# 14
    public int this[int i] => i;                           // indexer
    public event EventHandler? Changed;                    // field-like event
    public event EventHandler Closed { add { } remove { } }   // custom accessors
    public Account() { }                                   // constructor
    public Account(string owner) : this() => Owner = owner;   // chaining
    static Account() { }                                   // static constructor
    ~Account() { }                                         // finalizer
    public void Deconstruct(out string owner, out decimal bal) => (owner, bal) = (Owner, Balance);
    public static Account operator +(Account a, decimal d) => a;                 // operator
    public static Account operator checked +(Account a, decimal d) => a;         // checked operator, C# 11
    public void operator +=(decimal d) => _balance += d;                         // instance compound op, C# 14
    public static implicit operator decimal(Account a) => a.Balance;             // conversion
    public static explicit operator Account(decimal d) => new() { Iban = "" };
    public partial void OnSaved();                         // partial method (type must be partial)
}

// partial types and members (split across files; generators fill them)
public partial class Generated { public partial string Name { get; set; } }   // partial property, C# 13
public partial class Generated { public partial Generated(int x); }            // partial ctor, C# 14

// modifiers: abstract sealed static virtual override new(hiding) readonly const volatile extern
//            unsafe async partial required file closed
```

No deriving clause: records generate their members; other derivations come from source generators keyed on attributes.

## 7. Patterns

Used after `is`, in `switch` statements and expressions. **(sketch, from the patterns reference)**

```csharp
x is null              x is not null          // constant / negated
x is 42                x is "GET"             x is Color.Red          // constant
x is int i             x is string { Length: > 0 } s                  // declaration, property
x is int               x is IDisposable                               // type pattern (C# 9)
x is > 0 and < 10      x is < 0 or > 100                               // relational + logical (C# 9)
x is not (0 or 1)                                                     // parenthesized
p is { Address.City: "Oslo" }                                         // extended property, C# 10
p is { } nonNull                                                       // "not null" with binding
p is Point(0, var y)   p is (> 0, > 0)                                // positional (Deconstruct / tuple)
xs is [1, 2, ..]       xs is [var first, .., var last]                // list + slice, C# 11
xs is [_, _, .. var rest]   xs is []                                  // discard, empty
s is ['a' or 'A', ..]                                                 // nested
x is var anything                                                     // var pattern (always matches)
(a, b) switch { (0, _) => "a zero", (_, 0) => "b zero", _ => "neither" }   // tuple patterns

// switch statement with guards
switch (shape)
{
    case Circle { Radius: 0 }:
    case Square { Side: 0 }:
        Console.WriteLine("empty"); break;
    case Circle c when c.Radius > 10:
        Console.WriteLine("big"); break;
    case null:
        break;
    default:
        break;
}
```

Precedence among pattern combinators: `not` binds tighter than `and`, which binds tighter than `or`. `_` is a discard pattern only in `switch` expressions and nested positions; at top level in `is` use `var _`. No or-patterns that bind variables, no view patterns, no range patterns (use `>= a and <= b`).

## 8. Expressions and control flow

```csharp
// (sketch)
if (a) { } else if (b) { } else { }
var r = cond ? x : y;                                    // conditional
ref var rr = ref cond ? ref x : ref y;                   // ref conditional

var label = n switch                                     // switch expression (C# 8)
{
    < 0           => "neg",
    0             => "zero",
    > 0 and < 10  => "small",
    _             => "big",
};

while (i < 10) i++;
do { i--; } while (i > 0);
for (int j = 0, k = 10; j < k; j++, k--) { }
foreach (var item in items) { }
foreach (var (key, value) in dict) { }                  // deconstruction in foreach
foreach (ref var e in span) e++;                         // ref iteration over spans
await foreach (var row in stream) { }                    // IAsyncEnumerable<T>
await foreach (var row in stream.ConfigureAwait(false)) { }

// jumps
break;  continue;  return;  return value;
goto label;  goto case 3;  goto default;
outer: for (int r2 = 0; r2 < h; r2++)                     // labeled break/continue, C# 15
    for (int c = 0; c < w; c++)
        if (Blocked(r2, c)) continue outer; else if (Goal(r2, c)) break outer;

// iterators
IEnumerable<int> Evens() { for (int i = 0; ; i += 2) { if (i > 100) yield break; yield return i; } }

// null operators
var city = person?.Address?.City;                        // null-conditional member
var first = list?[0];                                    // null-conditional index
var nm = name ?? "anon";                                 // null-coalescing
cache ??= new();                                         // null-coalescing assignment
customer?.Order = GetOrder();                            // null-conditional assignment, C# 14
var sure = maybe!;                                       // null-forgiving (no runtime effect)

// blocks: statements only; no block expressions. Expression bodies: `=>` on members.
// checked/unchecked blocks and expressions
checked { total += big; }    int w2 = unchecked(a * b);

// misc expressions
var copy = rec with { X = 1 };                           // non-destructive mutation
var t = typeof(int); var name2 = nameof(Account.Balance);
var obj = x as string;                                   // safe cast → null
var forced = (string)o;                                  // cast → InvalidCastException
string Describe() => throw new NotImplementedException();   // throw expression
```

There is no `let … in`, no do-notation other than `async`/`await` and LINQ query syntax (§17), and no comprehension syntax beyond LINQ and collection expressions with spreads.

## 9. Operators

Highest to lowest precedence **(real, operators reference)**:

| Category | Operators | Associativity |
| --- | --- | --- |
| Primary | `x.y` `f(x)` `a[i]` `x?.y` `x?[y]` `x++` `x--` `x!` `new` `typeof` `checked` `unchecked` `default` `nameof` `delegate` `sizeof` `stackalloc` `x->y` | left |
| Unary | `+x` `-x` `!x` `~x` `++x` `--x` `^x` `(T)x` `await` `&x` `*x` `true`/`false` | right (prefix) |
| Range | `x..y` | none |
| `switch`, `with` | `e switch { … }` `e with { … }` | left |
| Multiplicative | `*` `/` `%` | left |
| Additive | `+` `-` | left |
| Shift | `<<` `>>` `>>>` (C# 11) | left |
| Relational, type-testing | `<` `>` `<=` `>=` `is` `as` | left |
| Equality | `==` `!=` | left |
| Logical / bitwise AND | `&` | left |
| Logical / bitwise XOR | `^` | left |
| Logical / bitwise OR | `\|` | left |
| Conditional AND | `&&` | left |
| Conditional OR | `\|\|` | left |
| Null-coalescing | `??` | right |
| Conditional | `c ? t : f` | right |
| Assignment, lambda | `=` `+=` `-=` `*=` `/=` `%=` `&=` `\|=` `^=` `<<=` `>>=` `>>>=` `??=` `=>` | right |

Operands are evaluated left to right regardless of precedence; `&&`, `||`, `??`, `??=`, `?.`, `?[]`, `?:` evaluate operands conditionally.

**User-defined operators.** Only the existing symbols can be overloaded, with fixed precedence; you cannot invent new ones.

```csharp
// (sketch) overloadable: + - ! ~ ++ -- true false (unary); + - * / % & | ^ << >> >>> == != < > <= >= (binary);
// compound assignments (C# 14, instance void operators); implicit/explicit conversions; checked variants (C# 11).
// Not overloadable: && || (derived from & | true false), ?: ?? = . () [] (use indexers), is as new typeof.
// Pairs must be declared together: == with !=, < with >, <= with >=, true with false.
public static Vec operator *(Vec v, double k) => new(v.X * k, v.Y * k);
public static bool operator true(Flag f) => f.On;  public static bool operator false(Flag f) => !f.On;
```

## 10. Errors

```csharp
// (sketch)
throw new InvalidOperationException("bad state");
ArgumentNullException.ThrowIfNull(arg);                          // throw helpers (library)
ArgumentOutOfRangeException.ThrowIfNegative(count);

try { Risky(); }
catch (FileNotFoundException e) when (e.FileName?.EndsWith(".json") == true) { }   // exception filter
catch (IOException) { throw; }                                   // rethrow, keeps the stack trace
catch (Exception e) { throw new AppException("wrapped", e); }   // inner exception
catch { }                                                        // catch-all (any object)
finally { Cleanup(); }

using (var f = File.OpenRead(p)) { }                            // try/finally + Dispose
using var g = File.OpenRead(p);                                  // declaration: disposed at end of block (C# 8)
await using var conn = await db.OpenAsync();                    // IAsyncDisposable

checked { a += b; }                                              // OverflowException on overflow
Debug.Assert(x > 0, "x must be positive");                       // removed in release builds
```

No checked exceptions, no `Result`/`?` operator; `Try*` methods with `out` parameters and `bool` returns are the convention.

## 11. Effects, async and concurrency

```csharp
// (sketch)
async Task<int> FetchAsync(HttpClient http, CancellationToken ct)
{
    var body = await http.GetStringAsync("/n", ct);
    return int.Parse(body);
}
async ValueTask<int> CachedAsync() => _cached ?? await LoadAsync();
async void OnClick(object? s, EventArgs e) { }        // only for event handlers

var a = FetchAsync(http, ct); var b = FetchAsync(http, ct);   // both started (tasks are hot)
int[] both = await Task.WhenAll(a, b);
var firstDone = await Task.WhenAny(a, b);
await Task.Delay(TimeSpan.FromSeconds(1), ct);
await task.ConfigureAwait(false);
ct.ThrowIfCancellationRequested();

async IAsyncEnumerable<int> Ticks([EnumeratorCancellation] CancellationToken ct = default)
{ for (var i = 0; ; i++) { await Task.Delay(100, ct); yield return i; } }

// threads and synchronization
var t = Task.Run(() => Work());
private readonly Lock _gate = new();                 // System.Threading.Lock, .NET 9 / C# 13
lock (_gate) { _count++; }
Interlocked.Increment(ref _count);
private volatile bool _stop;
var ch = Channel.CreateUnbounded<int>();             // System.Threading.Channels (library)
await ch.Writer.WriteAsync(1); await foreach (var v in ch.Reader.ReadAllAsync()) { }
Parallel.ForEach(items, item => Process(item));
```

No effect declarations, handlers, actors or structured-concurrency syntax; cancellation is a `CancellationToken` parameter. Runtime async (.NET 11) changes how `async` methods compile (`<Features>runtime-async=on</Features>`), not their syntax.

## 12. Ownership and memory syntax

```csharp
// (sketch)
void F(ref int x, in Big b, out int y, ref readonly Big c) { y = 0; }   // by-reference parameters
ref int Find(int[] a) => ref a[0];                    // ref return
ref int r = ref Find(arr);                            // ref local
r = ref other;                                        // ref reassignment (C# 7.3)
Span<byte> buf = stackalloc byte[256];                // stack buffer as a span (safe)
scoped ref int s = ref x;                             // C# 11: may not escape
[UnscopedRef] public ref int Field => ref _f;         // widen escape (on struct members)
public ref struct Cursor { public ref int Pos; }      // ref field, C# 11

// unsafe code (needs <AllowUnsafeBlocks>)
unsafe
{
    int v = 5;
    int* p = &v;                                       // address-of
    *p = 6;                                            // dereference
    Point* pp = &pt; pp->X = 1;                        // member through pointer
    int* raw = stackalloc int[8];                      // pointer stackalloc
    fixed (byte* bp = bytes) { bp[0] = 1; }            // pin a managed array
    int size = sizeof(Point);
}
unsafe struct Buf { public fixed byte Data[16]; }     // fixed-size buffer
[InlineArray(8)] struct Eight<T> { private T _e0; }   // safe inline array, C# 12
[SkipLocalsInit] void Fast() { }
[StructLayout(LayoutKind.Explicit)] struct U { [FieldOffset(0)] public int I; [FieldOffset(0)] public float F; }

// C# 15 memory-safety preview (LangVersion preview + updated-memory-safety-rules)
public static unsafe int Read(byte* p) { unsafe { return *(int*)p; } }   // `unsafe` member = caller obligation
static readonly int Sig = unsafe(ReadSig());          // unsafe expression
safe extern static int Native(int x);                  // `safe` on an audited extern (preview; exact placement unverified)
```

No lifetimes, borrows, moves or linear markers beyond `scoped`/`[UnscopedRef]`; allocation is `new` (GC heap) or `stackalloc`.

## 13. Modules and visibility

```csharp
// (sketch)
namespace Shop.Billing;                      // file-scoped namespace, C# 10
namespace Shop { namespace Inner { } }       // block form, nestable

using System.Text;                            // import a namespace
using static System.Math;                     // import static members: Sqrt(2)
using Sb = System.Text.StringBuilder;         // alias
global using System.Linq;                     // applies to every file in the project, C# 10
extern alias V1;                              // assembly alias
var x = global::System.Math.PI;               // root namespace qualifier

// top-level statements (C# 9): one file per program may start with statements
Console.WriteLine($"args: {args.Length}");    // `args` is implicit

// access modifiers
public            // anyone
internal          // same assembly (default for top-level types)
protected         // this type and derived types
private           // this type (default for members)
protected internal   // derived OR same assembly
private protected    // derived AND same assembly (C# 7.2)
file              // this source file, types only (C# 11)
[assembly: InternalsVisibleTo("Shop.Tests")]
```

The unit of compilation and versioning is the **assembly** (a project, `.csproj`); packages are NuGet. A file-based app (`dotnet run app.cs`, .NET 10) is a single file with `#:` directives (§14).

## 14. Metaprogramming syntax

```csharp
// (sketch)
// attributes
[Obsolete("use V2", error: false)]
[Serializable, DebuggerDisplay("{Name}")]
[return: NotNullIfNotNull(nameof(input))] string? Norm(string? input) => input;
[assembly: AssemblyVersion("1.0.0")]   [module: SkipLocalsInit]
[property: JsonPropertyName("id")]     // target on a positional record parameter
[field: NonSerialized]  [param: NotNull]  [method: Pure]  [type: Serializable]  [event: …]  [typevar: …]
[Validator<Order>] class OrderValidator { }   // generic attribute, C# 11
[AttributeUsage(AttributeTargets.Property)] sealed class TagAttribute(string v) : Attribute { }

// compile-time names and caller info
nameof(x)  nameof(Type.Member)  nameof(List<>)
void Log([CallerMemberName] string m = "", [CallerFilePath] string f = "",
         [CallerLineNumber] int l = 0, [CallerArgumentExpression(nameof(cond))] string e = "") { }

// expression trees (quotation by target type)
Expression<Func<int, bool>> e = n => n < 5;
var tree = Expression.Lambda<Func<int, bool>>(Expression.LessThan(p, Expression.Constant(5)), p);

// reflection
typeof(Order).GetProperties();  obj.GetType();  Activator.CreateInstance(t);
dynamic d = GetJson(); int n = d.items.Count;        // late binding through the DLR

// source generators fill partial declarations
[GeneratedRegex(@"\d+")] private static partial Regex Digits();
[JsonSerializable(typeof(Order))] internal partial class Ctx : JsonSerializerContext { }
[LibraryImport("libc")] private static partial int getpid();
// a generator itself is a class marked [Generator] implementing IIncrementalGenerator

// interceptors (generated code, opted in via <InterceptorsNamespaces>)
[InterceptsLocation(version: 1, data: "…")]
public static void Intercepted(this Builder b, string s) { }

// preprocessor directives
#define TRACE
#undef TRACE
#if DEBUG && !NET8_0_OR_GREATER
#elif NET11_0
#else
#endif
#region Helpers
#endregion
#nullable enable | disable | restore [annotations | warnings]
#pragma warning disable CS0168, IDE0051
#pragma warning restore CS0168
#pragma checksum "file.cs" "{guid}" "bytes"
#error Unsupported platform
#warning Deprecated path
#line 200 "Generated.cs"   #line default   #line hidden   #line (1, 1) - (5, 60) 10 "page.razor"

// file-based apps (.NET 10): ignored by the compiler, read by `dotnet run`
#!/usr/bin/env dotnet
#:package Humanizer@2.14.1
#:property LangVersion=preview
```

No macros, no compile-time execution in the language itself (generators run as compiler plugins), no quasi-quotes or splices.

## 15. Specification and proof syntax

None in the language. The nearest forms are nullable-analysis attributes and assertions **(sketch)**:

```csharp
bool TryFind(string k, [MaybeNullWhen(false)] out Item item) { item = default; return false; }
[MemberNotNull(nameof(_conn))] void Open() => _conn = new();
[DoesNotReturn] static void Fail() => throw new();
Debug.Assert(n >= 0);
// System.Diagnostics.Contracts (Contract.Requires/Ensures) is legacy and unenforced on .NET Core.
// Tests are attributes from libraries: [Fact], [Theory] + [InlineData] (xUnit), [Test] (NUnit), [TestMethod] (MSTest).
```

Verified C# exists only outside the language (Dafny compiles *to* C#).

## 16. Foreign interface

```csharp
// (sketch)
[DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
static extern int MessageBox(IntPtr hWnd, string text, string caption, uint type);   // runtime marshalling

[LibraryImport("libsqlite3", StringMarshalling = StringMarshalling.Utf8)]
private static partial int sqlite3_open(string path, out IntPtr db);                  // source-generated, .NET 7

[UnmanagedCallersOnly(CallConvs = [typeof(CallConvCdecl)])]
static int Callback(int x) => x * 2;                                                  // callable from native
delegate* unmanaged[Cdecl]<int, int> cb = &Callback;

[StructLayout(LayoutKind.Sequential, Pack = 1)] struct Header { public ushort Tag; public uint Len; }
[ComImport, Guid("…"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IFoo { }
[GeneratedComInterface] partial interface IBar { }                                     // .NET 8
// WebAssembly/JS: [JSImport("globalThis.console.log")] static partial void Log(string s);   [JSExport]
```

## 17. Language-specific forms: LINQ query syntax

Translated to method calls before type checking (C# standard §12.22.3). **(sketch, from the query keywords reference)**

```csharp
var q =
    from c in customers                              // range variable; `from Customer c in xs` inserts Cast<Customer>()
    from o in c.Orders                               // SelectMany
    let total = o.Lines.Sum(l => l.Price)            // Select into a transparent identifier
    where total > 100                                // Where
    join r in regions on c.RegionId equals r.Id      // Join (equality only)
    join p in payments on o.Id equals p.OrderId into ps   // GroupJoin
    orderby total descending, c.Name                 // OrderByDescending(...).ThenBy(...)
    group new { c.Name, total } by r.Name into g     // GroupBy, then continuation
    select new { Region = g.Key, Count = g.Count() };   // Select

var ids = from x in xs select x.Id;                  // trivial select
var bySize = from w in words group w by w.Length;    // query may end in group
```

Clauses: `from`, `let`, `where`, `join … in … on … equals … [into]`, `orderby … [ascending|descending]`, `select`, `group … by …`, `into` (continuation). Any type with suitably named `Select`/`SelectMany`/`Where`/`Join`/`GroupBy`/`OrderBy`/`ThenBy`/`Cast` methods (including extension methods) supports the syntax; on `IQueryable<T>` the lambdas become expression trees.

## 18. A complete file

**(sketch)**

```csharp
#nullable enable
using System.Collections.Concurrent;
using System.Text.Json.Serialization;

namespace Inventory;

public readonly record struct Sku(string Value)
{
    public static Sku Parse(string s) =>
        s is [>= 'A' and <= 'Z', >= 'A' and <= 'Z', '-', .. var rest] && rest.Length > 0
            ? new(s) : throw new FormatException($"bad SKU: {s}");
}

public closed record StockEvent(Sku Sku, DateTimeOffset At);
public sealed record Received(Sku Sku, DateTimeOffset At, int Qty) : StockEvent(Sku, At);
public sealed record Shipped(Sku Sku, DateTimeOffset At, int Qty, string OrderId) : StockEvent(Sku, At);
public sealed record Adjusted(Sku Sku, DateTimeOffset At, int Delta, string Reason) : StockEvent(Sku, At);

[JsonSerializable(typeof(StockEvent[]))]
internal partial class InventoryJson : JsonSerializerContext;

public interface IStockStore
{
    IAsyncEnumerable<StockEvent> ReadAsync(Sku sku, CancellationToken ct = default);
}

public sealed class StockService(IStockStore store, ILogger<StockService> log)
{
    private readonly ConcurrentDictionary<Sku, int> _cache = new();

    public static int Apply(int level, StockEvent e) => e switch
    {
        Received { Qty: > 0 } r            => level + r.Qty,
        Shipped s when s.Qty <= level      => level - s.Qty,
        Shipped s                          => throw new InvalidOperationException(
                                                  $"oversold {s.Sku.Value} on {s.OrderId}"),
        Adjusted { Delta: var d }          => checked(level + d),
        Received                           => level,
    };

    public async ValueTask<int> LevelAsync(Sku sku, CancellationToken ct = default)
    {
        if (_cache.TryGetValue(sku, out var cached)) return cached;

        var level = 0;
        await foreach (var e in store.ReadAsync(sku, ct).ConfigureAwait(false))
            level = Apply(level, e);

        log.LogDebug("level {Sku} = {Level}", sku.Value, level);
        return _cache[sku] = level;
    }

    public async Task<IReadOnlyList<(Sku Sku, int Level)>> LowAsync(
        IEnumerable<Sku> skus, int threshold = 5, CancellationToken ct = default)
    {
        var levels = await Task.WhenAll(skus.Select(async s => (s, await LevelAsync(s, ct))));
        return [.. from x in levels where x.Item2 < threshold orderby x.Item2 select x];
    }
}
```

## 19. Syntax that changed recently or is unstable

| Version | Added / changed |
| --- | --- |
| C# 15 (.NET 11) | `union` declarations and `[Union]` custom unions; `closed` classes; extension indexers; collection-expression `with(...)` arguments; labeled `break`/`continue`; non-virtual static interface members on older runtimes |
| C# 15 preview | Memory-safety rules: `unsafe` members as caller obligations, `unsafe(expr)`, `safe` keyword, pointer declaration/`&`/`fixed`/`sizeof` no longer need `unsafe` (`<LangVersion>preview</LangVersion>` + `updated-memory-safety-rules`) |
| C# 14 (.NET 10) | `extension` blocks (properties, static members, operators); `field` keyword; null-conditional assignment `a?.b = c`; `nameof(List<>)`; implicit span conversions; modifiers on untyped lambda parameters; partial constructors and events; user-defined compound assignment operators; `#:`/`#!` for file-based apps |
| C# 13 (.NET 9) | `params` collections; `System.Threading.Lock` in `lock`; `\e`; `^` in object initializers; `ref`/`unsafe` in iterators and async; `ref struct` interfaces; `allows ref struct`; partial properties/indexers; `[OverloadResolutionPriority]` |
| C# 12 (.NET 8) | Primary constructors for classes/structs; collection expressions; `ref readonly` parameters; default lambda parameters; alias any type; `[InlineArray]`; interceptors (experimental, stable in the .NET 9.0.2xx SDK) |
| C# 11 (.NET 7) | Raw strings; list patterns; `required`; generic attributes; UTF-8 literals; `file` types; `ref` fields and `scoped`; static abstract interface members; `>>>`; checked operators; newlines in interpolation holes |
| Deprecated / discouraged | `async void` outside event handlers; `System.Diagnostics.Contracts`; `#pragma warning` without IDs; `lock` on `this` or strings (analyzer); `dynamic` in AOT apps (warnings) |
| Breaking in C# 14 | `field` and `extension` are keywords in their contexts (use `@field`); new span conversions can change overload resolution |

---

# Part II: F#

F# 11 on .NET 11. Sections mirror Part I, abridged where F# has nothing to add.

## 1. Lexical structure

```fsharp
// line comment
(* block comment, (* nests *) *)
/// XML doc comment (plain text or <summary> tags)
```

**Identifiers.** Letters, digits, `_`, `'` (after the first character: `x'`). ` ``double backticks`` ` allow any characters, including spaces and keywords (common for test names). Case matters semantically in patterns: an uppercase identifier in a pattern is looked up as a union case or literal; lowercase binds a variable. Conventions: `camelCase` values and functions, `PascalCase` types, modules, union cases and members.

**Layout.** Indentation-sensitive ("light" syntax): the *offside rule* — a construct's body must be indented further than the column where the construct begins; a line at the same column starts a new item. Tabs are not allowed. `;` separates items on one line (list elements, record fields, sequential expressions). The older verbose syntax (`begin … end`, `let … in`, `done`) is still accepted; F# 11 removed non-strict indentation mode.

```fsharp
let f x =
    let y = x + 1     // body indented past `let`
    y * 2             // same column: next expression in the sequence
```

**Keywords** (reserved) **(real, keyword reference)**:

```
abstract and as assert base begin class default delegate do done downcast downto elif else end
exception extern false finally fixed for fun function global if in inherit inline interface
internal lazy let let! match match! member module mutable namespace new not null of open or
override private public rec return return! select static struct then to true try type upcast
use use! val void when while with yield yield! const
```

Reserved for OCaml compatibility (identifiers under `--mlcompatibility`): `asr land lor lsl lsr lxor mod sig`. Reserved for future use: `break checked component const constraint continue event external include mixin parallel process protected pure sealed tailcall trait virtual`. `select` is contextual (query expressions); `const` is a keyword only for type-provider arguments. Also used: `and!`, `while!` (F# 8), `__SOURCE_DIRECTORY__`-style identifiers.

## 2. Literals

**(real, F# literals table, abridged)**

```fsharp
86y  86uy  86s  86us  86  86l  86u  86ul  123n  0x2D3Fun  86L  86UL   // sbyte byte int16 uint16 int uint nativeint unativeint int64 uint64
0xFF  0o777  0b1010  1_000_000                                       // bases and separators
4.14F  4.14f  2.3e+32f  infinityf  4.14  2.3E+32  infinity  nan      // float32, float
0x00000000lf  0x0000000000000000LF                                   // float bit patterns
9999999999999999999999999999I  0.7833M  0.7833m                      // bigint, decimal
'a'  '\u0061'  '\n'  'a'B                                            // char, byte
"text\n"  @"c:\no\escapes"  """has "quotes" inside"""  "ascii"B      // strings, byte[]
$"Hello {name}"  $"%d{count} items"  $"%0.2f{price}"                 // interpolation, typed holes
$$"""{ "id": {{id}} }"""                                            // extended interpolation, F# 8
"multi
line"                                                                // strings may span lines
true  false  ()  null                                                // bool, unit, null (interop)
3.0<m/s>  5<kg>                                                     // literal with a unit of measure
```

```fsharp
// collections (sketch)
[1; 2; 3]            [1..10]          [0..2..10]       [10 .. -1 .. 0]   // lists and ranges
[ for x in 1..5 -> x * x ]                                               // list comprehension
[| 1; 2; 3 |]        [| for i in 0..9 do if i % 2 = 0 then yield i |]    // arrays
seq { 1..10 }        seq { for x in xs do yield! [x; x] }                // lazy sequences
Map [ "a", 1; "b", 2 ]     set [1; 2; 3]     dict [ "k", 1 ]             // map/set/dict functions
(1, "a")   struct (1, "a")                                               // tuples, struct tuples
{ Name = "x"; Age = 3 }    {| Name = "x"; Age = 3 |}                     // record, anonymous record
1 :: [2; 3]   [1] @ [2]                                                   // cons, append
```

No regex or duration literals (library types); type providers (`RegexTyped<"…">`) can check literal patterns at compile time.

## 3. Bindings and declarations

```fsharp
// (sketch)
let x = 1                         // immutable value
let mutable count = 0             // mutable local or module value
count <- count + 1                // assignment
let r = ref 0                     // reference cell; r.Value <- 1 (`!r` / `:=` give advisories since F# 6)
let a, b = 1, 2                   // tuple destructuring
let { Name = n } = person         // record destructuring
let (Some v) = tryGet ()          // incomplete pattern: warning FS0025
let [<Literal>] Port = 8080       // compile-time constant (usable in patterns/attributes)
let x = x + 1                     // shadowing is allowed (a new binding)
let lazyValue = lazy (expensive ())   // Lazy<'T>; force with lazyValue.Value
use file = File.OpenRead path     // disposed at end of scope
do printfn "module init"          // do binding
```

Bindings are scoped to the rest of the enclosing block (by indentation). Module-level `let`s are public by default.

## 4. Functions

```fsharp
// (sketch)
let add x y = x + y                       // curried: int -> int -> int
let add3 (x: int) (y: int) : int = x + y  // annotated
let addT (x, y) = x + y                   // one tupled argument
let inc = add 1                           // partial application
let rec fact n = if n <= 1 then 1 else n * fact (n - 1)
let rec isEven n = n = 0 || isOdd (n - 1)
and isOdd n = n <> 0 && isEven (n - 1)    // mutual recursion
[<TailCall>]                              // F# 8: warn if not tail-recursive
let rec loop acc n = if n = 0 then acc else loop (acc + n) (n - 1)
let inline sq x = x * x                   // inlined; enables SRTP
let inline zero<'a when 'a: (static member Zero: 'a)> () = 'a.Zero   // statically resolved member constraint

fun x -> x + 1                            // lambda
fun x y -> x + y
function | 0 -> "zero" | _ -> "other"     // lambda that matches its argument
xs |> List.map _.Name                     // `_.Member` shorthand lambda, F# 8

// pipelines and composition
xs |> List.filter isOdd |> List.map sq    // forward pipe
List.sum <| [1; 2]                        // backward pipe
(1, 2) ||> add                            // tuple pipes: ||>, |||>
let f = sq >> string                      // composition; << for reverse
(+) 1 2                                   // operators as functions
List.fold (+) 0 xs

// methods on types allow named, optional and ParamArray arguments
type Api =
    static member Get(url: string, ?timeout: int, [<Struct>] ?retries: int) =   // ?opt: option; [<Struct>]: voption (F# 10)
        let t = defaultArg timeout 30
        t
    static member Sum([<ParamArray>] xs: int[]) = Array.sum xs
Api.Get("u", timeout = 5)                 // named argument
Api.Get("u", ?timeout = None)             // pass an option explicitly
```

## 5. Types

```fsharp
// (sketch)
int  int64  float  float32  decimal  bool  char  string  byte  sbyte  int16  uint  bigint  unit  obj  exn
int * string                              // tuple type
struct (int * string)                     // struct tuple
int -> string                             // function type
'a list   list<'a>   int[]   int[,]   seq<int>   Map<string, int>   Set<int>
int option   int voption   Result<int, string>
string | null                             // nullable reference, F# 9 (with --checknulls)
float<m/s>                                // unit-annotated
{| Name: string; Age: int |}              // anonymous record type
type Id = int                             // abbreviation (alias, not a newtype)
type Pair<'a> = 'a * 'a
#seq<int>                                 // flexible type: seq<int> or any subtype
'T when 'T : comparison                   // constraints: comparison equality struct not struct null
'T when 'T :> IDisposable                 //   (subtype) unmanaged delegate enum (:  new: unit -> 'T)
^T when ^T : (static member (+): ^T * ^T -> ^T)   // SRTP member constraint
let f<'T> (x: 'T) = x                     // explicit type parameters
typeof<int>   typedefof<list<_>>   sizeof<int>   nameof x   Unchecked.defaultof<'T>
```

No higher-kinded types, no type-level computation; type providers compute types from static arguments.

## 6. Data type declarations

```fsharp
// (sketch)
// records: immutable, structural equality and comparison
type Point = { X: float; Y: float }
[<Struct>] type SPoint = { X: float; Y: float }
type Person = { Name: string; mutable Age: int } member p.Greet() = $"hi {p.Name}"
let p2 = { p with Age = 4 }                          // copy and update
let p3 = { p with Address.City = "Oslo" }            // nested update, F# 8
type Endpoint = { Host: string; Port: int }
type Client = { ...Endpoint; TimeoutSeconds: int }   // type spread, F# 11
let c = { ...endpoint; TimeoutSeconds = 30 }         // value spread, F# 11

// discriminated unions
type Shape =
    | Circle of radius: float
    | Rect of width: float * height: float
    | Empty
    member s.Area = match s with Circle r -> System.Math.PI * r * r | Rect (w, h) -> w * h | Empty -> 0.
type Tree<'a> = Leaf | Node of Tree<'a> * 'a * Tree<'a>
[<Struct>] type Opt = | Has of v: int | Nothing      // struct DU
type CustomerId = CustomerId of System.Guid          // single-case newtype
// shape.IsCircle : bool (generated, F# 9)

// enums (explicit values required)
type Color = Red = 0 | Green = 1 | Blue = 2

// exceptions
exception NotFound of key: string

// classes
type Account(owner: string, initial: decimal) =     // primary constructor
    inherit Base()
    let mutable balance = initial                    // private let bindings
    do printfn "created"                             // constructor side effect
    new(owner) = Account(owner, 0m)                  // secondary constructor
    member _.Owner = owner                           // property
    member val Notes = "" with get, set              // auto-property
    member val Balance = 0m with public get, private set   // per-accessor access, F# 10
    member this.Deposit(amount) = balance <- balance + amount
    member _.Item with get (i: int) = i               // indexer: acct[3]
    static member Zero = Account("none")
    abstract Describe: unit -> string
    default this.Describe() = owner
    override this.ToString() = owner
    interface System.IDisposable with
        member _.Dispose() = ()
    [<CLIEvent>] member _.Changed = changed.Publish

[<AbstractClass>] type Animal() = abstract Speak: unit -> string
[<Sealed>] type Leaf() = class end
[<Struct>] type V(x: float) = member _.X = x
type IShape = abstract Area: float                   // interface (all-abstract type)
type IAddable<'T when 'T :> IAddable<'T>> = static abstract (+): 'T * 'T -> 'T   // static abstract, F# 7

// object expressions: implement an interface inline
let d = { new System.IDisposable with member _.Dispose() = printfn "bye" }

// type extensions
type System.String with
    member s.Shout() = s.ToUpper()                   // optional extension (any assembly)
[<Extension>] type Ext = [<Extension>] static member Twice(s: string) = s + s   // C#-visible

// mutually recursive types
type A = { B: B option } and B = { A: A option }
```

Equality, comparison, hashing and `ToString` are generated for records and unions; attributes opt out: `[<ReferenceEquality>]`, `[<NoEquality>]`, `[<NoComparison>]`, `[<CustomEquality>]`, `[<CustomComparison>]`.

## 7. Patterns

**(sketch, from the pattern-matching reference)**

```fsharp
match v with
| 0 | 1 -> "small"                          // constant, or-pattern
| n when n < 0 -> "neg"                     // variable with guard
| Port -> "the literal"                     // [<Literal>] identifier
| _ -> "other"                              // wildcard

match shape with
| Circle r -> r                             // union case
| Rect (width = w) -> w                     // named field
| Empty -> 0.

match xs with
| [] -> 0                                   // empty list
| [x] -> x                                  // list pattern
| x :: rest -> x                            // cons
match arr with [| a; b |] -> a + b | _ -> 0 // array pattern
match t with (a, _) as whole -> a           // tuple, as-pattern
match p with { Name = "root" } -> true | _ -> false   // record pattern
match o with
| :? string as s -> s                       // type test
| :? int -> "int"
| null -> "null"                            // null pattern
| Null -> "" | NonNull s -> s               // F# 9 nullness active patterns
match x with (a, b) & (_, 0) -> a           // and-pattern
match k with nameof Account -> 1 | _ -> 0   // nameof pattern
match (n: int) with x -> x                  // annotated pattern

// active patterns
let (|Even|Odd|) n = if n % 2 = 0 then Even else Odd            // total, up to 7 cases
let (|Int|_|) (s: string) = match System.Int32.TryParse s with true, v -> Some v | _ -> None   // partial
let (|Positive|_|) n = n > 0                                     // partial returning bool, F# 9
let (|DivBy|_|) d n = if n % d = 0 then Some () else None        // parameterized
match "42" with Int n -> n | _ -> 0
match 15 with DivBy 3 & DivBy 5 -> "fizzbuzz" | _ -> ""
```

## 8. Expressions and control flow

```fsharp
// (sketch) everything is an expression
let sign = if n > 0 then 1 elif n < 0 then -1 else 0
let s = match x with Some v -> v | None -> 0
for i in 1 .. 10 do printfn "%d" i
for i = 0 to 9 do ()                        // also `downto`
for i in 0 .. 2 .. 10 do ()
for k, v in Map.toSeq m do ()               // pattern in for
while running do step ()
// no break/continue/return: use recursion, Seq.tryFind, or a mutable flag
let result =                                 // a block is a sequence of expressions; last is the value
    let y = 2
    printfn "computing"
    y * 3
ignore (f ())                                // discard a non-unit value explicitly (warning otherwise)
let v = (if cond then a else b) |> string
assert (x > 0)                               // Debug-only check
let mutable i = 0 in i <- 1                  // verbose `let … in`
```

## 9. Operators

Lowest to highest precedence **(real, symbol and operator reference)**; *op* stands for any operator characters following the leading one:

| Operator | Associativity |
| --- | --- |
| `as` | right |
| `when` | right |
| `\|` (pipe in match) | left |
| `;` | right |
| `let` | nonassociative |
| `function`, `fun`, `match`, `try` | nonassociative |
| `if` | nonassociative |
| `not` | right |
| `->` | right |
| `:=` | right |
| `,` | nonassociative |
| `or`, `\|\|` | left |
| `&`, `&&` | left |
| `:>`, `:?>` | right |
| `<`*op*, `>`*op*, `=`, `\|`*op*, `&`*op*, `&`, `$` (incl. `<<<`, `>>>`, `\|\|\|`, `&&&`, `\|>`, `>>`) | left |
| `^`*op* (incl. `^^^`) | right |
| `::` | right |
| `:?` | not associative |
| `-`*op*, `+`*op* | (infix) |
| `*`*op*, `/`*op*, `%`*op* | left |
| `**`*op* | right |
| `f x` (application, incl. `lazy x`, `assert x`) | left |
| `\|` (pattern match) | right |
| prefix `+`*op* `-`*op* `%` `%%` `&` `&&` `!`*op* `~`*op* | left |
| `.` | left |
| `f(x)` | left |
| `f<types>` | left |

Common operators: arithmetic `+ - * / % **`; comparison `= <> < > <= >=` (structural); boolean `&& || not`; bitwise `&&& ||| ^^^ ~~~ <<< >>>`; functions `|> <| ||> <|| |||> <||| >> <<`; types `:> :?> :?`; lists `:: @`; strings `+` and `^` (concat); assignment `<-`; quotations `<@ @> <@@ @@> % %%`; nullable query operators `?=? ?> …`; dynamic `?` (no built-in implementation).

**User-defined operators.** Any sequence of `! % & * + - . / < = > ? @ ^ | ~` (plus `$`) can be defined; precedence comes from the leading characters (leading `.` ignored).

```fsharp
// (sketch)
let (|>>) x f = f x |> ignore            // precedence of `|`op: like |>
let ( *. ) a b = a * b                   // spaces needed around * to avoid a comment
type V = { X: float } with
    static member (+) (a: V, b: V) = { X = a.X + b.X }
    static member (~-) (a: V) = { X = -a.X }    // unary: ~-, ~+, ~~ (negation), ~~~
```

## 10. Errors

```fsharp
// (sketch)
raise (System.ArgumentException "bad")
failwith "boom"                                  // Failure exception
invalidArg "x" "must be positive"   invalidOp "state"   nullArg "x"
try risky () with
| :? System.IO.IOException as e -> handle e
| NotFound key -> printfn "%s" key               // F# exception pattern
| Failure msg -> printfn "%s" msg
| e -> reraise ()                                // rethrow keeping the trace (inside `with`)
try work () finally cleanup ()                   // no combined try/with/finally: nest them
let r : Result<int, string> = Ok 1               // Result for expected errors
r |> Result.map ((+) 1) |> Result.bind validate
match r with Ok v -> v | Error e -> failwith e
Option.defaultValue 0 (Some 3)
```

## 11. Effects, async and concurrency

```fsharp
// (sketch) computation expressions provide the effect syntax
let fetch (url: string) = async {               // cold Async<'T>: runs when started
    use client = new HttpClient()
    let! body = client.GetStringAsync url |> Async.AwaitTask
    return body.Length
}
let fetchT (url: string) = task {               // hot Task<'T>
    let! a = getA ()
    and! b = getB ()                             // concurrent await, F# 10
    use! conn = openAsync ()                     // async dispose
    do! Task.Delay 100
    match! tryLoad () with                       // bind and match
    | Some x -> return x + a + b
    | None -> return! fallback ()                // delegate to another task
}
let loop = task { while! hasMore () do do! step () }   // while!, F# 8
seq { yield 1; yield! [2; 3] }                   // generators
fetch "u" |> Async.RunSynchronously
[ fetch "a"; fetch "b" ] |> Async.Parallel
let agent = MailboxProcessor.Start(fun inbox -> async { while true do let! msg = inbox.Receive() in printfn "%A" msg })
lock syncObj (fun () -> count <- count + 1)
```

## 12. Ownership and memory syntax

```fsharp
// (sketch)
let f (x: byref<int>) = x <- x + 1               // read/write by reference
let g (x: inref<Big>) = x.Value                  // read-only by reference
let h (x: outref<int>) = x <- 0                  // write-only
let mutable n = 0
f &n                                             // address-of a mutable local
[<Struct; IsByRefLike>] type Window(span: Span<byte>) = member _.Span = span   // stack-only struct
let buf = Span<byte>(NativePtr.toVoidPtr (NativePtr.stackalloc<byte> 64), 64)  // stackalloc (unsafe module)
use ptr = fixed arr                              // pin; NativePtr.get/set (warning FS9 "unverifiable")
let inline apply ([<InlineIfLambda>] f) x = f x  // no closure allocation when inlined
```

## 13. Modules and visibility

```fsharp
// (sketch)
namespace Shop.Billing                          // first declaration of a file

module Invoice =                                 // nested module
    let total xs = List.sum xs

module Shop.Utils                                // top-level module (whole file)
[<AutoOpen>] module Prelude = let id' x = x      // opened automatically with its namespace
[<RequireQualifiedAccess>] module Http = let get u = u
namespace rec Shop.Model                         // recursive namespace: forward references

open System
open System.IO
open type System.Math                            // import static members, F# 5
#nowarn "40"

// access: public (default), internal, private (to the enclosing type/module)
let private helper x = x
type internal Hidden() = class end
type Account private (id: int) = member _.Id = id    // private constructor
```

**File order matters**: a file may only use declarations from files listed above it in the `.fsproj`. **Signature files** (`.fsi`) declare a module's public surface:

```fsharp
// Invoice.fsi (sketch)
module Shop.Invoice
val total : decimal list -> decimal
type Line = { Sku: string; Qty: int }
```

## 14. Metaprogramming syntax

```fsharp
// (sketch)
[<Obsolete("use v2")>]  [<EntryPoint>]  [<Literal>]  [<Measure>]  [<Struct>]  [<RequireQualifiedAccess>]
[<assembly: InternalsVisibleTo("Tests")>] do ()
[<ReflectedDefinition>] let rule x = x > 0      // store the quotation in the assembly

// quotations and splices
let e : Expr<int> = <@ 1 + 2 @>                   // typed
let u : Expr = <@@ 1 + 2 @@>                      // untyped
let n = 10
let g = <@ fun x -> x + %(Expr.Value n |> Expr.Cast) @>   // % splices a typed Expr, %% an untyped one
match e with Patterns.Call (_, mi, args) -> mi.Name | _ -> ""

// type providers: static arguments in angle brackets
type Orders = FSharp.Data.CsvProvider<"orders.csv">
type R = RegexTyped< @"(?<Area>\d{3})">

// computation expression builders
type MaybeBuilder() =
    member _.Bind(m, f) = Option.bind f m
    member _.Return x = Some x
    member _.MergeSources(a, b) = Option.map2 (fun x y -> x, y) a b   // enables and!
    [<CustomOperation("ensure")>] member _.Ensure(m, [<ProjectionParameter>] p) = Option.filter p m
let maybe = MaybeBuilder()

// compiler directives
#if DEBUG
#elif RELEASE                                     // #elif, F# 11
#else
#endif
#nowarn "FS0025"   #warnon "FS0025"               // scoped warn directives, F# 10
#line 25 "file.fs"
#r "nuget: FSharp.Data"   #load "Lib.fsx"   #time "on"   #help   #version   // F# Interactive / scripts
```

No macros; code generation is type providers, quotations, and (via MSBuild) generators such as Myriad.

## 15. Specification and proof syntax

None beyond `assert`, units of measure, and the type system. Property-based tests use FsCheck (library); verified F# exists outside the language (F\* extracts to F#).

## 16. Foreign interface

```fsharp
// (sketch)
open System.Runtime.InteropServices
[<DllImport("libc", CallingConvention = CallingConvention.Cdecl)>]
extern int getpid()
[<DllImport("user32.dll")>]
extern int MessageBox(nativeint hWnd, string text, string caption, uint32 typ)
// .NET libraries are called directly: System.IO.File.ReadAllText "x"
// JavaScript via Fable (separate compiler): [<Emit("console.log($0)")>] let log (x: obj) = jsNative
```

## 17. Language-specific forms

**Query expressions** (a builder with `Quote`, translated to LINQ expression trees) **(sketch)**:

```fsharp
query {
    for c in db.Customers do
    join o in db.Orders on (c.Id = o.CustomerId)
    where (o.Total > 100m)
    sortByDescending o.Total
    select (c.Name, o.Total)
    take 10
}
// other operators: groupBy, groupValBy, distinct, exists, all, count, head, headOrDefault,
// leftOuterJoin, groupJoin, sumBy, averageBy, minBy, maxBy, skip, thenBy, nth, contains …
```

**Units of measure** **(sketch, from the reference)**:

```fsharp
[<Measure>] type m
[<Measure>] type s
[<Measure>] type N = kg m / s^2                 // derived unit
let g = 9.81<m/s^2>
let toKm (d: float<m>) = d / 1000.0<m/km>
let generic (x: float<'u>) = x * 2.0            // unit-polymorphic
float 3.0<m>                                     // strip units
LanguagePrimitives.FloatWithMeasure<m> 3.0       // add units
```

**printf formats** are type-checked: `printfn "%s is %d years" name age` (`%A` structural print, `%O` ToString, `%f %x %b %c %i %e %g %M`).

**Slicing**: `arr[1..3]`, `arr[..2]`, `arr[2..]`, `arr[^1]` (from end, F# 6, version unverified), `matrix[0, *]`; `arr.[0]` is the pre-F# 6 form.

## 18. A complete file

**(sketch)**

```fsharp
module Inventory.Stock

open System
open System.Threading.Tasks

[<Measure>] type unit_

type Sku = private Sku of string
module Sku =
    let (|Valid|_|) (s: string) =
        s.Length > 3 && Char.IsLetter s[0] && s[2] = '-'
    let parse = function
        | Valid as s -> Ok (Sku s)
        | s -> Error $"bad SKU: {s}"
    let value (Sku s) = s

type StockEvent =
    | Received of sku: Sku * qty: int<unit_>
    | Shipped of sku: Sku * qty: int<unit_> * orderId: string
    | Adjusted of sku: Sku * delta: int<unit_> * reason: string

type StockError =
    | Oversold of orderId: string * short: int<unit_>
    | UnknownSku of string

let apply (level: int<unit_>) event : Result<int<unit_>, StockError> =
    match event with
    | Received (_, q) -> Ok (level + q)
    | Shipped (_, q, order) when q > level -> Error (Oversold (order, q - level))
    | Shipped (_, q, _) -> Ok (level - q)
    | Adjusted (_, d, _) -> Ok (level + d)

let replay events =
    events |> List.fold (fun acc e -> acc |> Result.bind (fun l -> apply l e)) (Ok 0<unit_>)

type IStore =
    abstract Read: Sku -> Task<StockEvent list>

let level (store: IStore) (raw: string) = task {
    match Sku.parse raw with
    | Error msg -> return Error (UnknownSku msg)
    | Ok sku ->
        let! events = store.Read sku
        return replay events
}

let lowStock (store: IStore) threshold skus = task {
    let! levels = skus |> List.map (fun s -> level store s) |> Task.WhenAll
    return
        [ for s, r in Seq.zip skus levels do
            match r with
            | Ok l when l < threshold -> yield s, l
            | _ -> () ]
        |> List.sortBy snd
}

[<EntryPoint>]
let main argv =
    let store = { new IStore with member _.Read _ = Task.FromResult [ Received (Sku "AB-1", 3<unit_>) ] }
    let low = (lowStock store 5<unit_> (List.ofArray argv)).Result
    for sku, l in low do printfn $"%s{sku} %d{int l}"
    0
```

## 19. Syntax that changed recently or is unstable

| Version | Added / changed |
| --- | --- |
| F# 11 (.NET 11) | Record spreads (`...Type`, `...expr`); `#elif`; parallel compilation on by default; numbered language versions start at F# 8 and non-strict indentation mode is removed |
| F# 11.2 preview | Extension members satisfy SRTP constraints; record constructors (`Person(Name = …)`); `reraise ()` in computation-expression handlers after an await; `[<RequireNamedArguments>]` enforcement; runtime-async builders |
| F# 10 (.NET 10) | `#warnon` and scoped `#nowarn`; access modifiers on auto-property accessors; `[<Struct>]` optional parameters (`voption`); typed `let!`/`use!`/`and!` without parentheses; `use! _`; `and!` in `task`; `*Final` tail-call builder members; bare `{ 1..10 }` deprecated (FS3873); attribute targets enforced |
| F# 9 (.NET 9) | Nullable reference types (`string \| null`, `Null`/`NonNull` patterns, `--checknulls`); generated `.IsCase` properties; partial active patterns may return `bool` |
| F# 8 (.NET 8) | `_.Member` lambda shorthand; nested record copy-and-update; `while!`; extended interpolation (`$$"""…"""`); `[<TailCall>]`; static members in interfaces |
| Deprecated | `!` and `:=` on reference cells (advisory since F# 6); `arr.[i]` (still valid, `arr[i]` preferred since F# 6); omitted `seq` (FS3873); OCaml-compatibility keywords as identifiers need `--mlcompatibility` |

---

## Sources

Read 2026-12-20 from the `dotnet/docs` repository (`main`), the source of learn.microsoft.com, plus the folder's research pages.

- C#: [keywords](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/), [operators and precedence](https://learn.microsoft.com/dotnet/csharp/language-reference/operators/), [patterns](https://learn.microsoft.com/dotnet/csharp/language-reference/operators/patterns), [collection expressions](https://learn.microsoft.com/dotnet/csharp/language-reference/operators/collection-expressions), [raw strings](https://learn.microsoft.com/dotnet/csharp/language-reference/tokens/raw-string), [interpolated strings](https://learn.microsoft.com/dotnet/csharp/language-reference/tokens/interpolated), [integral types and literals](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/integral-numeric-types), [union](https://learn.microsoft.com/dotnet/csharp/language-reference/builtin-types/union), [closed](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/closed), [extension](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/extension), [jump statements](https://learn.microsoft.com/dotnet/csharp/language-reference/statements/jump-statements), [declarations](https://learn.microsoft.com/dotnet/csharp/language-reference/statements/declarations), [query keywords](https://learn.microsoft.com/dotnet/csharp/language-reference/keywords/query-keywords), [preprocessor directives](https://learn.microsoft.com/dotnet/csharp/language-reference/preprocessor-directives), [unsafe code](https://learn.microsoft.com/dotnet/csharp/language-reference/unsafe-code), what's new in [C# 13](https://learn.microsoft.com/dotnet/csharp/whats-new/csharp-13), [C# 14](https://learn.microsoft.com/dotnet/csharp/whats-new/csharp-14), [C# 15](https://learn.microsoft.com/dotnet/csharp/whats-new/csharp-15); [C# standard draft v8](https://learn.microsoft.com/dotnet/csharp/language-reference/language-specification/readme) (query expression translation).
- F#: [keyword reference](https://learn.microsoft.com/dotnet/fsharp/language-reference/keyword-reference), [symbol and operator reference](https://learn.microsoft.com/dotnet/fsharp/language-reference/symbol-and-operator-reference/), [literals](https://learn.microsoft.com/dotnet/fsharp/language-reference/literals), [strings](https://learn.microsoft.com/dotnet/fsharp/language-reference/strings), [interpolated strings](https://learn.microsoft.com/dotnet/fsharp/language-reference/interpolated-strings), [pattern matching](https://learn.microsoft.com/dotnet/fsharp/language-reference/pattern-matching), [active patterns](https://learn.microsoft.com/dotnet/fsharp/language-reference/active-patterns), [computation expressions](https://learn.microsoft.com/dotnet/fsharp/language-reference/computation-expressions), [code quotations](https://learn.microsoft.com/dotnet/fsharp/language-reference/code-quotations), [units of measure](https://learn.microsoft.com/dotnet/fsharp/language-reference/units-of-measure), [record spreads](https://learn.microsoft.com/dotnet/fsharp/language-reference/record-spreads), [object expressions](https://learn.microsoft.com/dotnet/fsharp/language-reference/object-expressions), [signature files](https://learn.microsoft.com/dotnet/fsharp/language-reference/signature-files), [compiler directives](https://learn.microsoft.com/dotnet/fsharp/language-reference/compiler-directives), [byrefs](https://learn.microsoft.com/dotnet/fsharp/language-reference/byrefs), what's new in [F# 10](https://learn.microsoft.com/dotnet/fsharp/whats-new/fsharp-10) and [F# 11](https://learn.microsoft.com/dotnet/fsharp/whats-new/fsharp-11); [F# language specification 4.1](https://fsharp.org/specs/language-spec/) (layout rules; predates F# 5).
- This folder: [type-system](./type-system.md), [metaprogramming](./metaprogramming.md), [effects](./effects.md), [runtime](./runtime.md), [memory](./memory.md).

Not verified against a compiler: every **(sketch)** block. Specifically unverified: the exact placement of the C# 15 `safe` keyword on `extern` members; the C# shadowing rule's interaction with lambda parameters; F# `^` index-from-end version; F# `fixed`/`NativePtr.stackalloc` details; the F# `when 'T : (static member Zero: 'T)` property-style SRTP form; the `[<Extension>]` member shape; Fable's `Emit` signature; the count of 77 reserved C# keywords (counted from the reference list).
