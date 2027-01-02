//! What a report says a reader can act on.
//!
//! A proof that is not had says why as data, and a proof that leans on a rule nobody
//! declared says which, as source to paste. What is here turns what `prove.rs` knows into
//! that: a place in the code, the values a solver named, a rule written out as TypeScript.

use crate::model::{At, Model};

/// The place a reason names, where it names one: `line 43, \`.length\` is something only a
/// search runs` is line 43 of the model's file, and the code is `.length`.
pub fn at(model: &Model, said: &str) -> Option<At> {
    let rest = &said[said.find("line ")? + "line ".len()..];
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    let line: u32 = digits.parse().ok()?;
    let code = rest[digits.len()..].strip_prefix(", ").unwrap_or("");
    // One name written as code is given bare: words with code in them are given as they are.
    let bare = code.strip_prefix('`').and_then(|code| code.strip_suffix('`'));
    let code = bare
        .filter(|bare| !bare.contains('`'))
        .unwrap_or(code)
        .to_string();
    let files = &model.program.module.files;
    Some(At {
        file: files
            .get((line / crate::lower::FILE) as usize)
            .or_else(|| files.first())
            .cloned()
            .unwrap_or_default(),
        line: line % crate::lower::FILE,
        code,
    })
}

/// Whose code a proof stopped in, where a reason names it: a command, or a rewrite.
pub fn whose(said: &str) -> Option<String> {
    let rest = said.strip_prefix("the proof stops in ")?;
    let name = rest.split_once(':').map_or(rest, |(name, _)| name);
    (!name.contains(' ')).then(|| name.to_string())
}

/// What a proof follows in place of code it does not, by what the code is known by: the first
/// row one of whose words the code has. `NativeMessages.test.ts` writes each, is told this,
/// does it, and has the rule proved.
const FOLLOWED: &[(&[&str], &str)] = &[
    (
        &[
            "/",
            "Math.floor(…)",
            "Math.ceil(…)",
            "Math.round(…)",
            "Math.trunc(…)",
        ],
        "dividing is not followed, since it rounds: keep the number undivided and multiply the other side",
    ),
    (
        &["by its place", ".at(…)", "a list taken apart"],
        "say it of every item, `list.every((item) => …)`, or keep that item in a field of its own as each event is recorded",
    ),
    (
        &["numbers that may not be whole", "a product of so many numbers"],
        "keep it in whole numbers, as cents are, with `Schema.Int`, or in a `BigDecimal`: both are added up and multiplied exactly",
    ),
    (
        &["reads the place of an item"],
        "take the item alone: `(item) => …`, and keep its place in a field of the item where the rule goes by it",
    ),
    (
        &[
            ".findIndex(…)",
            ".findLastIndex(…)",
            ".indexOf(…)",
            ".lastIndexOf(…)",
        ],
        "ask whether there is one, not where: `list.some((item) => …)`, `list.includes(item)`",
    ),
    (
        &[".find(…)", ".findLast(…)"],
        "ask whether there is one, `list.some((item) => …)`, or say it of every one, `list.every((item) => …)`",
    ),
    (
        &["Math.max(…)", "Math.min(…)"],
        "say it of each: the most is no more than n where `list.every((item) => item <= n)`",
    ),
    (
        &[".reduce(…)"],
        "only a `reduce` that adds is followed: say it of every item, `list.every((item) => …)`, or keep the answer in a field as each event is recorded",
    ),
    (
        &[".filter(…)"],
        "keep the count in a field as each event is recorded, or say it of each two instances with one of the model's `relations`",
    ),
    (
        &["Object.values(…)", "Object.entries(…)", "Object.keys(…)"],
        "name the fields: `[state.a, state.b].every((value) => …)`",
    ),
    (
        &["an object written out"],
        "write the field's name out, in place of `[name]`",
    ),
    (
        &[".join(…)"],
        "ask the list, not the text it makes: `list.includes(item)`, `list.every((item) => …)`",
    ),
    (
        &[
            ".split(…)",
            ".test(…)",
            ".match(…)",
            ".matchAll(…)",
            ".replace(…)",
            ".replaceAll(…)",
        ],
        "ask the text itself: `text.includes(other)`, `text.startsWith(other)`, `text.endsWith(other)`",
    ),
    (
        &["a loop"],
        "use `every`, `some`, `filter`, `map` or a `reduce` that adds, which are followed over any list",
    ),
    (&["a function that takes `...rest`"], "name each argument"),
    (
        &["a state that holds `NaN` or an infinity", "NaN or an infinity"],
        "say the number is finite: `Schema.Finite`, `Schema.Int`, or a least and a most",
    ),
    (
        &["a reaction sends the command of the decision"],
        "send a command of one aggregate from the reaction, and have that aggregate refuse what must not be",
    ),
    (
        &["it reads several instances of"],
        "give each instance the decision reads a name of its own under `reads`",
    ),
    (
        &["ways through it"],
        "split the command into several, or what it decides into fewer branches",
    ),
    (
        &["whichever of two instances' events"],
        "fold what each instance says into a field or a key of its own, so that it is the same whichever comes first",
    ),
    (
        &["only of one over two instances"],
        "say it of two instances at a time: a relation for each two",
    ),
];

/// What to write in place of code a proof does not follow. There is always something: where
/// it is no code there is a better way to write, the answer can be kept in the state.
pub fn followed(code: &str) -> String {
    // What the engine does not run at all has its own row: that is what to write here too.
    if [
        "the operator ",
        "a statement the engine",
        "an expression the engine",
    ]
    .iter()
    .any(|known| code.starts_with(known))
        || code.contains("which the engine has no model for")
    {
        return remedy(code, false).1;
    }
    FOLLOWED
        .iter()
        .find(|(known, _)| {
            known
                .iter()
                .any(|word| if word.len() < 3 { code == *word } else { code.contains(word) })
        })
        .map_or(
            "work it out where the event is recorded, keep it in a field of the state, and read that field here",
            |(_, instead)| instead,
        )
        .to_string()
}

/// What a solver named, as data: `held = 3` for each field is `{ "held": 3 }`.
pub fn fields(said: &[String]) -> serde_json::Value {
    let mut all = serde_json::Map::new();
    for one in said {
        if let Some((field, value)) = one.split_once(" = ") {
            all.insert(field.to_string(), value_of(value));
        }
    }
    serde_json::Value::Object(all)
}

/// A value as a solver writes it, as JSON: a number, a truth, or a text.
fn value_of(written: &str) -> serde_json::Value {
    match written {
        "true" => return serde_json::Value::Bool(true),
        "false" => return serde_json::Value::Bool(false),
        _ => {}
    }
    if let Some(text) = written.strip_prefix('"').and_then(|rest| rest.strip_suffix('"')) {
        return serde_json::Value::String(prove::untext(text));
    }
    if let Ok(whole) = written.parse::<i64>() {
        return serde_json::Value::from(whole);
    }
    match written.parse::<f64>().ok().and_then(serde_json::Number::from_f64) {
        Some(number) => serde_json::Value::Number(number),
        None => serde_json::Value::String(written.to_string()),
    }
}

// ── A rule, written out ────────────────────────────────────────────────────────────────

use crate::ir::{Binary, Body, Closure, Env, Expr, Field, Pattern, Sym, Value};
use crate::model::{Check, Suggested};
use crate::prove::{self, Whom};
use std::collections::BTreeSet;
use std::sync::Arc;

/// A piece of a rule, as it is written out: what an expression of the engine's comes to
/// once what it calls is put in its place.
#[derive(Clone, PartialEq)]
enum T {
    Num(f64),
    Str(String),
    Bool(bool),
    Null,
    Undefined,
    Name(String),
    Member(Box<T>, String),
    Index(Box<T>, Box<T>),
    Call(Box<T>, Vec<T>),
    Cond(Box<T>, Box<T>, Box<T>),
    Bin(Binary, Box<T>, Box<T>),
    And(Box<T>, Box<T>),
    Or(Box<T>, Box<T>),
    Coalesce(Box<T>, Box<T>),
    Not(Box<T>),
    Neg(Box<T>),
    /// A value with some of its fields given anew, `{ ...value, field }`, and an object
    /// written out: each is there only to have a field read of it.
    Over(Box<T>, Vec<(String, T)>),
    Record(Vec<(String, T)>),
}

/// What a name stands for where a rule is written out: the rule's own parameter, or what a
/// function called in it was given.
struct Bound {
    name: Sym,
    value: T,
}

/// A field of a piece: of a value some of whose fields were given anew, the one given.
fn field(of: T, key: &str) -> T {
    match of {
        T::Over(base, given) => match given.into_iter().find(|(name, _)| name == key) {
            Some((_, value)) => value,
            None => field(*base, key),
        },
        T::Record(given) => match given.into_iter().find(|(name, _)| name == key) {
            Some((_, value)) => value,
            None => T::Undefined,
        },
        other => T::Member(Box::new(other), key.to_string()),
    }
}

/// A function written where it is called, with one name for what it is given and one
/// expression for what it gives: its parameter and its body.
fn called(function: &crate::ir::Function) -> Option<(Sym, &Expr)> {
    let [Pattern::Name(param)] = &function.params[..] else {
        return None;
    };
    match &function.body {
        Body::Expr(body) => Some((*param, body)),
        Body::Block(statements) => match &statements[..] {
            [crate::ir::Stmt::Return(Some(body))] => Some((*param, body)),
            _ => None,
        },
    }
}

fn tree(expr: &Expr, names: &crate::ir::Names, bound: &[Bound]) -> Option<T> {
    let of = |expr: &Expr| tree(expr, names, bound).map(Box::new);
    Some(match expr {
        Expr::Lit(Value::Num(number)) => T::Num(*number),
        Expr::Lit(Value::Str(text)) => T::Str(text.to_string()),
        Expr::Lit(Value::Bool(truth)) => T::Bool(*truth),
        Expr::Lit(Value::Null) => T::Null,
        Expr::Lit(Value::Undef) => T::Undefined,
        Expr::Var(name, _) => match bound.iter().rev().find(|one| one.name == *name) {
            Some(one) => one.value.clone(),
            None => T::Name(names.text(*name).to_string()),
        },
        Expr::Member(of_expr, key) => field(tree(of_expr, names, bound)?, names.text(*key)),
        Expr::Index(a, b) => T::Index(of(a)?, of(b)?),
        // An object written out: its fields, over the one it spreads first where it does.
        Expr::Object(fields) => {
            let mut base = None;
            let mut given = Vec::new();
            for one in fields {
                match one {
                    Field::Spread(spread) if base.is_none() && given.is_empty() => {
                        base = Some(tree(spread, names, bound)?);
                    }
                    Field::One(key, value) => {
                        given.push((names.text(*key).to_string(), tree(value, names, bound)?))
                    }
                    _ => return None,
                }
            }
            match base {
                Some(base) => T::Over(Box::new(base), given),
                None => T::Record(given),
            }
        }
        Expr::Call(callee, args, _) => {
            // A function written where it is called is its body, of what it is given.
            let function = match &**callee {
                Expr::Lit(Value::Fn(closure)) => Some(&closure.function),
                Expr::Function(function) => Some(function),
                _ => None,
            };
            if let (Some(function), [arg]) = (function, &args[..]) {
                let (param, body) = called(function)?;
                let mut inner: Vec<Bound> = bound
                    .iter()
                    .map(|one| Bound {
                        name: one.name,
                        value: one.value.clone(),
                    })
                    .collect();
                inner.push(Bound {
                    name: param,
                    value: tree(arg, names, bound)?,
                });
                return tree(body, names, &inner);
            }
            let mut all = Vec::new();
            for arg in args {
                all.push(tree(arg, names, bound)?);
            }
            T::Call(of(callee)?, all)
        }
        Expr::Cond(a, b, c) => T::Cond(of(a)?, of(b)?, of(c)?),
        Expr::Binary(op, a, b) => T::Bin(*op, of(a)?, of(b)?),
        Expr::And(a, b) => T::And(of(a)?, of(b)?),
        Expr::Or(a, b) => T::Or(of(a)?, of(b)?),
        Expr::Coalesce(a, b) => T::Coalesce(of(a)?, of(b)?),
        Expr::Not(a) => T::Not(of(a)?),
        Expr::Neg(a) => T::Neg(of(a)?),
        _ => return None,
    })
}

/// Whether a piece is all something a rule is written with: an object made on the way, of
/// which a field was to be read, is not.
fn plain(tree: &T) -> bool {
    match tree {
        T::Over(..) | T::Record(_) => false,
        T::Member(a, _) | T::Not(a) | T::Neg(a) => plain(a),
        T::Index(a, b) | T::Bin(_, a, b) | T::And(a, b) | T::Or(a, b) | T::Coalesce(a, b) => {
            plain(a) && plain(b)
        }
        T::Cond(a, b, c) => plain(a) && plain(b) && plain(c),
        T::Call(callee, args) => plain(callee) && args.iter().all(plain),
        _ => true,
    }
}

/// The same, with what is known worked out: `"Done" !== "Done" || x` is `x`.
fn simpler(tree: T) -> T {
    let known = |tree: &T| match tree {
        T::Bool(truth) => Some(*truth),
        _ => None,
    };
    let lit = |tree: &T| matches!(tree, T::Num(_) | T::Str(_) | T::Bool(_) | T::Null | T::Undefined);
    match tree {
        T::Bin(op, a, b) => {
            let (a, b) = (simpler(*a), simpler(*b));
            match op {
                Binary::Eq if lit(&a) && lit(&b) => T::Bool(a == b),
                Binary::Ne if lit(&a) && lit(&b) => T::Bool(a != b),
                _ => T::Bin(op, Box::new(a), Box::new(b)),
            }
        }
        T::Or(a, b) => {
            let (a, b) = (simpler(*a), simpler(*b));
            match (known(&a), known(&b)) {
                (Some(true), _) | (_, Some(true)) => T::Bool(true),
                (Some(false), _) => b,
                (_, Some(false)) => a,
                _ => T::Or(Box::new(a), Box::new(b)),
            }
        }
        T::And(a, b) => {
            let (a, b) = (simpler(*a), simpler(*b));
            match (known(&a), known(&b)) {
                (Some(false), _) | (_, Some(false)) => T::Bool(false),
                (Some(true), _) => b,
                (_, Some(true)) => a,
                _ => T::And(Box::new(a), Box::new(b)),
            }
        }
        T::Not(a) => match simpler(*a) {
            T::Bool(truth) => T::Bool(!truth),
            T::Bin(Binary::Eq, a, b) => T::Bin(Binary::Ne, a, b),
            T::Bin(Binary::Ne, a, b) => T::Bin(Binary::Eq, a, b),
            T::Not(inner) => *inner,
            other => T::Not(Box::new(other)),
        },
        T::Cond(test, a, b) => {
            let (test, a, b) = (simpler(*test), simpler(*a), simpler(*b));
            match (known(&test), known(&a), known(&b)) {
                (Some(true), _, _) => a,
                (Some(false), _, _) => b,
                // `c ? true : x` is `c || x`, and `c ? x : true` is `!c || x`.
                (_, Some(true), _) => simpler(T::Or(Box::new(test), Box::new(b))),
                (_, _, Some(true)) => simpler(T::Or(Box::new(T::Not(Box::new(test))), Box::new(a))),
                _ => T::Cond(Box::new(test), Box::new(a), Box::new(b)),
            }
        }
        T::Neg(a) => match simpler(*a) {
            T::Num(number) => T::Num(-number),
            other => T::Neg(Box::new(other)),
        },
        T::Member(of, key) => T::Member(Box::new(simpler(*of)), key),
        T::Index(a, b) => T::Index(Box::new(simpler(*a)), Box::new(simpler(*b))),
        T::Call(callee, args) => T::Call(
            Box::new(simpler(*callee)),
            args.into_iter().map(simpler).collect(),
        ),
        T::Coalesce(a, b) => T::Coalesce(Box::new(simpler(*a)), Box::new(simpler(*b))),
        other => other,
    }
}

/// How tightly a piece binds: one that binds less than where it stands is put in brackets.
fn binds(tree: &T) -> u8 {
    match tree {
        T::Cond(..) => 1,
        T::Coalesce(..) => 2,
        T::Or(..) => 3,
        T::And(..) => 4,
        T::Bin(Binary::Eq | Binary::Ne, ..) => 8,
        T::Bin(Binary::Lt | Binary::Le | Binary::Gt | Binary::Ge, ..) => 9,
        T::Bin(Binary::Add | Binary::Sub, ..) => 11,
        T::Bin(Binary::Mul | Binary::Div | Binary::Rem, ..) => 12,
        T::Not(_) | T::Neg(_) => 14,
        T::Num(number) if *number < 0.0 => 14,
        _ => 18,
    }
}

fn typed(tree: &T) -> String {
    let within = |inner: &T, least: u8| {
        let text = typed(inner);
        if binds(inner) < least {
            format!("({text})")
        } else {
            text
        }
    };
    match tree {
        T::Num(number) => crate::ir::written(*number),
        T::Str(text) => serde_json::Value::String(text.clone()).to_string(),
        T::Bool(truth) => truth.to_string(),
        T::Null => "null".to_string(),
        T::Undefined => "undefined".to_string(),
        T::Name(name) => name.clone(),
        T::Member(of, key) => format!("{}.{key}", within(of, 17)),
        T::Index(of, key) => format!("{}[{}]", within(of, 17), typed(key)),
        T::Call(callee, args) => format!(
            "{}({})",
            within(callee, 17),
            args.iter().map(typed).collect::<Vec<_>>().join(", ")
        ),
        T::Cond(test, a, b) => format!("{} ? {} : {}", within(test, 2), within(a, 1), within(b, 1)),
        T::Bin(op, a, b) => {
            let sign = match op {
                Binary::Eq => "===",
                Binary::Ne => "!==",
                Binary::Lt => "<",
                Binary::Le => "<=",
                Binary::Gt => ">",
                Binary::Ge => ">=",
                Binary::Add => "+",
                Binary::Sub => "-",
                Binary::Mul => "*",
                Binary::Div => "/",
                Binary::Rem => "%",
            };
            let own = binds(tree);
            format!("{} {sign} {}", within(a, own), within(b, own + 1))
        }
        T::And(a, b) => format!("{} && {}", within(a, 4), within(b, 5)),
        T::Or(a, b) => format!("{} || {}", within(a, 3), within(b, 4)),
        // `??` is not written beside `&&` or `||` without brackets.
        T::Coalesce(a, b) => format!("{} ?? {}", within(a, 5), within(b, 5)),
        T::Not(a) => format!("!{}", within(a, 14)),
        T::Neg(a) => format!("-{}", within(a, 15)),
        // Never written: a rule with one left in it is not written out at all.
        T::Over(..) | T::Record(_) => "{}".to_string(),
    }
}

/// The name a rule's own parameter is written with: the aggregate's, as a variable.
fn parameter(aggregate: &str) -> String {
    let mut name: String = aggregate
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '_')
        .collect();
    if let Some(first) = name.get(..1) {
        name = format!("{}{}", first.to_lowercase(), &name[1..]);
    }
    const TAKEN: [&str; 24] = [
        "class", "function", "new", "delete", "default", "package", "enum", "switch", "case", "import",
        "export", "void", "var", "let", "const", "if", "in", "do", "for", "with", "try", "this", "super",
        "yield",
    ];
    if name.is_empty() || TAKEN.contains(&name.as_str()) || name.starts_with(|c: char| c.is_ascii_digit()) {
        name.push('_');
    }
    name
}

/// A rule nobody declared, as TypeScript to declare it with: `(wallet) => wallet.held <=
/// wallet.balance`. Nothing where it is not one expression of its state.
fn written_rule(model: &Model, check: &Check) -> Option<String> {
    let names = &model.program.names;
    written_as(names, &check.rule, |_| parameter(names.text(check.of)))
}

/// A function of one thing whose body is one expression, as TypeScript: `named` says what
/// to call what it is given, from what it calls it.
fn written_as(names: &crate::ir::Names, rule: &Value, named: impl Fn(&str) -> String) -> Option<String> {
    let Value::Fn(closure) = rule else {
        return None;
    };
    let ([Pattern::Name(param)], Body::Expr(body)) = (&closure.function.params[..], &closure.function.body)
    else {
        return None;
    };
    let written = named(names.text(*param));
    let bound = [Bound {
        name: *param,
        value: T::Name(written.clone()),
    }];
    let body = simpler(tree(body, names, &bound)?);
    plain(&body).then(|| format!("({written}) => {}", typed(&body)))
}

/// A name for a rule nobody declared, made of what it is known by: `Wallet: held is not
/// above balance` is `HeldIsNotAboveBalance`.
fn named(check: &Check) -> String {
    let said = match check.name.split_once(": ") {
        Some((_, said)) => said,
        None => check
            .name
            .rsplit_once('.')
            .map_or(check.name.as_str(), |(_, said)| said),
    };
    said.split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(|word| {
            let mut letters = word.chars();
            match letters.next() {
                Some(first) => format!("{}{}", first.to_uppercase(), letters.as_str()),
                None => String::new(),
            }
        })
        .collect()
}

// ── What a solver found, written out ───────────────────────────────────────────────────

/// What a solver writes: a word, or a list of them.
enum Sexp {
    Word(String),
    List(Vec<Sexp>),
}

fn sexps(text: &str) -> Vec<Sexp> {
    let mut stack: Vec<Vec<Sexp>> = vec![Vec::new()];
    let mut letters = text.chars().peekable();
    while let Some(letter) = letters.next() {
        match letter {
            '(' => stack.push(Vec::new()),
            ')' => {
                if stack.len() > 1 {
                    let done = stack.pop().unwrap_or_default();
                    if let Some(top) = stack.last_mut() {
                        top.push(Sexp::List(done));
                    }
                }
            }
            '"' => {
                let mut word = String::from('"');
                while let Some(next) = letters.next() {
                    word.push(next);
                    if next == '"' {
                        // Two in a row is one, written inside a text.
                        if letters.peek() == Some(&'"') {
                            word.push('"');
                            letters.next();
                        } else {
                            break;
                        }
                    }
                }
                if let Some(top) = stack.last_mut() {
                    top.push(Sexp::Word(word));
                }
            }
            '|' => {
                let word: String = letters.by_ref().take_while(|next| *next != '|').collect();
                if let Some(top) = stack.last_mut() {
                    top.push(Sexp::Word(word));
                }
            }
            letter if letter.is_whitespace() => {}
            letter => {
                let mut word = String::from(letter);
                while let Some(next) = letters.peek() {
                    if next.is_whitespace() || *next == '(' || *next == ')' {
                        break;
                    }
                    word.push(*next);
                    letters.next();
                }
                if let Some(top) = stack.last_mut() {
                    top.push(Sexp::Word(word));
                }
            }
        }
    }
    stack.into_iter().next().unwrap_or_default()
}

/// What a solver's term is, written out. `known` are the names in scope with what each
/// stands for, and whether it is a whole number.
fn term(sexp: &Sexp, known: &[(String, T, bool)]) -> Option<(T, bool)> {
    let both = |a: &Sexp, b: &Sexp| Some((term(a, known)?, term(b, known)?));
    // Many joined by one sign, two at a time from the left.
    let folded = |parts: &[Sexp], join: &dyn Fn(T, T) -> T, whole: bool| {
        let mut all = parts.iter().map(|part| term(part, known));
        let (mut made, mut every) = all.next()??;
        for next in all {
            let (next, next_whole) = next?;
            made = join(made, next);
            every &= next_whole;
        }
        Some((made, whole && every))
    };
    match sexp {
        Sexp::Word(word) => {
            if let Some((_, stands, whole)) = known.iter().rev().find(|(name, ..)| name == word) {
                return Some((stands.clone(), *whole));
            }
            match word.as_str() {
                "true" => return Some((T::Bool(true), false)),
                "false" => return Some((T::Bool(false), false)),
                _ => {}
            }
            if let Some(text) = word.strip_prefix('"').and_then(|rest| rest.strip_suffix('"')) {
                // A text with letters written by their numbers is not one this reads.
                if text.contains("\\u") {
                    return None;
                }
                return Some((T::Str(prove::untext(text)), false));
            }
            let number: f64 = word.parse().ok()?;
            Some((T::Num(number), !word.contains('.')))
        }
        Sexp::List(parts) => {
            let (Sexp::Word(head), rest) = (parts.first()?, &parts[1..]) else {
                return None;
            };
            let compared = |op: Binary| {
                let [a, b] = rest else { return None };
                let ((a, _), (b, _)) = both(a, b)?;
                Some((T::Bin(op, Box::new(a), Box::new(b)), false))
            };
            match head.as_str() {
                "and" if rest.is_empty() => Some((T::Bool(true), false)),
                "or" if rest.is_empty() => Some((T::Bool(false), false)),
                "and" => folded(rest, &|a, b| T::And(Box::new(a), Box::new(b)), false),
                "or" => folded(rest, &|a, b| T::Or(Box::new(a), Box::new(b)), false),
                "not" => {
                    let [inner] = rest else { return None };
                    let (inner, _) = term(inner, known)?;
                    // Of whole numbers, what is not at most is more: there is no `NaN` among them.
                    let turned = |op: Binary| match op {
                        Binary::Le => Some(Binary::Gt),
                        Binary::Lt => Some(Binary::Ge),
                        Binary::Ge => Some(Binary::Lt),
                        Binary::Gt => Some(Binary::Le),
                        _ => None,
                    };
                    if let [Sexp::List(inner_parts)] = rest
                        && let [_, a, b] = &inner_parts[..]
                        && let (Some((_, true)), Some((_, true))) = (term(a, known), term(b, known))
                        && let T::Bin(op, a, b) = &inner
                        && let Some(turned) = turned(*op)
                    {
                        return Some((T::Bin(turned, a.clone(), b.clone()), false));
                    }
                    Some((T::Not(Box::new(inner)), false))
                }
                "=>" => {
                    let [a, b] = rest else { return None };
                    let ((a, _), (b, _)) = both(a, b)?;
                    Some((T::Or(Box::new(T::Not(Box::new(a))), Box::new(b)), false))
                }
                "=" => {
                    let [a, b] = rest else { return None };
                    let ((a, _), (b, _)) = both(a, b)?;
                    Some((T::Bin(Binary::Eq, Box::new(a), Box::new(b)), false))
                }
                "distinct" => compared(Binary::Ne),
                "<=" => compared(Binary::Le),
                "<" => compared(Binary::Lt),
                ">=" => compared(Binary::Ge),
                ">" => compared(Binary::Gt),
                "+" => folded(rest, &|a, b| T::Bin(Binary::Add, Box::new(a), Box::new(b)), true),
                "*" => folded(rest, &|a, b| T::Bin(Binary::Mul, Box::new(a), Box::new(b)), true),
                "-" => match rest {
                    [one] => {
                        let (one, whole) = term(one, known)?;
                        Some((T::Neg(Box::new(one)), whole))
                    }
                    _ => folded(rest, &|a, b| T::Bin(Binary::Sub, Box::new(a), Box::new(b)), true),
                },
                // What is left of a whole number divided is never below nothing to a solver,
                // and has the sign of what is divided to JavaScript.
                "mod" => {
                    let [a, by] = rest else { return None };
                    let ((a, whole), (by, _)) = both(a, by)?;
                    let T::Num(number) = by else { return None };
                    if !whole || number <= 0.0 {
                        return None;
                    }
                    let by = || Box::new(T::Num(number));
                    let left = T::Bin(Binary::Rem, Box::new(a), by());
                    let raised = T::Bin(Binary::Add, Box::new(left), by());
                    Some((T::Bin(Binary::Rem, Box::new(raised), by()), true))
                }
                "ite" => {
                    let [test, a, b] = rest else { return None };
                    let (test, _) = term(test, known)?;
                    let ((a, whole_a), (b, whole_b)) = both(a, b)?;
                    Some((
                        T::Cond(Box::new(test), Box::new(a), Box::new(b)),
                        whole_a && whole_b,
                    ))
                }
                "let" => {
                    let [Sexp::List(given), body] = rest else {
                        return None;
                    };
                    let mut scope = known.to_vec();
                    for one in given {
                        let Sexp::List(pair) = one else { return None };
                        let [Sexp::Word(name), value] = &pair[..] else {
                            return None;
                        };
                        let (value, whole) = term(value, known)?;
                        scope.push((name.clone(), value, whole));
                    }
                    term(body, &scope)
                }
                "to_real" => {
                    let [inner] = rest else { return None };
                    term(inner, known)
                }
                _ => None,
            }
        }
    }
}

/// What the solver found a rule rests on, as a rule of the aggregate's state. `paths` are
/// the fields that lead to each thing it is said of, in order.
fn found_rule(model: &Model, of: Sym, said: &str, paths: &[Vec<Sym>]) -> Option<String> {
    let names = &model.program.names;
    let all = sexps(said);
    // `((define-fun Reached ((x!0 Int)) Bool body))`.
    fn defined(all: &[Sexp]) -> Option<&[Sexp]> {
        for one in all {
            if let Sexp::List(parts) = one {
                if matches!(parts.first(), Some(Sexp::Word(head)) if head == "define-fun")
                    && matches!(parts.get(1), Some(Sexp::Word(name)) if name == "Reached")
                {
                    return Some(parts);
                }
                if let Some(found) = defined(parts) {
                    return Some(found);
                }
            }
        }
        None
    }
    let parts = defined(&all)?;
    let [_, _, Sexp::List(params), _, body] = parts else {
        return None;
    };
    if params.len() != paths.len() {
        return None;
    }
    let written = parameter(names.text(of));
    let mut known = Vec::new();
    for (param, path) in params.iter().zip(paths) {
        let Sexp::List(pair) = param else { return None };
        let [Sexp::Word(name), Sexp::Word(kind)] = &pair[..] else {
            return None;
        };
        let mut stands = T::Name(written.clone());
        for field in path {
            stands = T::Member(Box::new(stands), names.text(*field).to_string());
        }
        known.push((name.clone(), stands, kind == "Int"));
    }
    let (body, _) = term(body, &known)?;
    Some(format!("({written}) => {}", typed(&simpler(body))))
}

// ── Which rules nobody declared a proof needs ──────────────────────────────────────────

/// A rule that is proved: one an aggregate or a decision declares, a relation, or one of
/// the model's own, each by its place among the model's.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Proved {
    Check(usize),
    Relation(usize),
    Whole(usize),
}

type Proofs = (Vec<bool>, Vec<usize>, Vec<usize>);

fn proved(model: &Model, found: &Proofs) -> BTreeSet<Proved> {
    let (checks, relations, whole) = found;
    let mut all = BTreeSet::new();
    for (at, held) in checks.iter().enumerate() {
        if *held && model.checks.get(at).is_some_and(|check| !check.helper) {
            all.insert(Proved::Check(at));
        }
    }
    all.extend(relations.iter().map(|at| Proved::Relation(*at)));
    all.extend(whole.iter().map(|at| Proved::Whole(*at)));
    all
}

/// Declare a rule written out as TypeScript, as one nobody declared: it is tried as the
/// others are, and kept where every writer keeps it. Its place among the model's checks.
fn declare(model: &mut Model, of: Sym, name: String, text: &str) -> Option<usize> {
    let source = format!("export const suggested = {text};\n");
    let module = crate::lower::module(
        &crate::lower::parse(source, "suggested.ts").ok()?,
        u32::MAX / crate::lower::FILE,
        Default::default(),
        &mut model.program.names,
    )
    .ok()?;
    if !module.unread.is_empty() {
        return None;
    }
    let function = module.consts.into_iter().find_map(|(_, expr)| match expr {
        Expr::Function(function) => Some(function),
        _ => None,
    })?;
    model.checks.push(Check {
        name,
        of,
        transition: false,
        rule: Value::Fn(Arc::new(Closure {
            function,
            env: Env::default(),
        })),
        lifted: None,
        helper: true,
        eventual: false,
    });
    Some(model.checks.len() - 1)
}

/// The most times everything is proved again to find out which rules a proof needs. Past
/// it, every rule not yet tried without is said to be needed.
const TRIES: usize = 48;

/// For each rule that is proved only with rules nobody declared: the ones it needs, each
/// as source to declare. A rule proved without any is not here.
///
/// Everything is proved again with some of them left out, and what is no longer proved
/// needed them: so it holds for every way of proving, whichever one a rule was proved by.
/// What the solver found is written out, declared as one more of them, and found needed or
/// not the same way. Each rule written out is then declared in place of the one it was
/// written from, and is said only where the proofs still stand: what a report gives to
/// paste is what was proved with.
pub fn inferred(
    model: &mut Model,
    solver: &str,
    passes: Option<&[String]>,
    first: &Proofs,
    again: bool,
) -> Vec<(Proved, Vec<Suggested>)> {
    let kept = prove::hold();
    let before = model.checks.len();
    let found = inferred_of(model, solver, passes, first, again);
    // What was declared here to learn something is left untried from here on.
    prove::without((before..model.checks.len()).collect());
    prove::give_back(&kept);
    found
}

fn inferred_of(
    model: &mut Model,
    solver: &str,
    passes: Option<&[String]>,
    first: &Proofs,
    again: bool,
) -> Vec<(Proved, Vec<Suggested>)> {
    let helpers = |model: &Model| -> Vec<usize> {
        prove::taken()
            .into_iter()
            .filter(|at| model.checks.get(*at).is_some_and(|check| check.helper))
            .collect()
    };
    let solved: Vec<_> = prove::found()
        .into_iter()
        .filter(|(at, ..)| first.0.get(*at).copied().unwrap_or(false))
        .collect();
    if helpers(model).is_empty() && solved.is_empty() {
        return Vec::new();
    }
    // The solver said, with each thing it was asked, which rules nobody declared its
    // answer followed from. Where it named none that was kept, no proof leans on one, and
    // nothing is proved again to find that out.
    let leaned: Vec<usize> = prove::leaned(model)
        .into_iter()
        .filter(|at| helpers(model).contains(at))
        .collect();
    if std::env::var_os("SYMBOLIC_SCOPE").is_some() {
        eprintln!(
            "; the solver named {:?}",
            leaned
                .iter()
                .map(|at| model.checks[*at].name.as_str())
                .collect::<Vec<_>>()
        );
    }
    if !again && leaned.is_empty() && solved.is_empty() {
        return Vec::new();
    }
    let everything = proved(model, first);
    // Every way of proving but the one that has the solver find what a rule rests on: what
    // it found is declared, and has to carry the rule as any other rule would.
    let ways: Vec<String> = prove::PASSES
        .iter()
        .filter(|pass| **pass != "found" && passes.is_none_or(|only| only.iter().any(|one| one == *pass)))
        .map(|pass| pass.to_string())
        .collect();
    let tries = std::cell::Cell::new(0usize);
    // The same rules left out of the same model prove the same: what that came to is kept,
    // with what the proofs said of why.
    type Tried = (usize, Vec<usize>, BTreeSet<Proved>, prove::Kept);
    let known: std::cell::RefCell<Vec<Tried>> = std::cell::RefCell::new(Vec::new());
    let run = |model: &Model, mut without: Vec<usize>| {
        without.sort_unstable();
        without.dedup();
        let declared = model.checks.len();
        if let Some((.., found, said)) = known
            .borrow()
            .iter()
            .find(|(of, left, ..)| *of == declared && *left == without)
        {
            prove::give_back(said);
            return found.clone();
        }
        tries.set(tries.get() + 1);
        prove::forget();
        prove::without(without.clone());
        let found = proved(model, &prove::prove(model, solver, Some(&ways)));
        known
            .borrow_mut()
            .push((declared, without, found.clone(), prove::hold()));
        found
    };
    // Each thing the solver found, declared: its place, and the rule it was found for.
    let mut written: Vec<(usize, String)> = Vec::new();
    for (at, said, paths) in &solved {
        let of = model.checks[*at].of;
        if let Some(text) = found_rule(model, of, said, paths) {
            let name = format!(
                "{}: found for {}",
                model.program.names.text(of),
                model.checks[*at].name
            );
            if let Some(place) = declare(model, of, name, &text) {
                written.push((place, text));
            }
        }
    }
    let base = if solved.is_empty() {
        everything.clone()
    } else {
        run(model, Vec::new())
    };
    let aggregate = |model: &Model, of: Sym| model.program.names.text(of).to_string();
    let mut out: Vec<(Proved, Vec<Suggested>)> = Vec::new();
    // What only the solver's own search proves: what it found could not be declared.
    for one in everything.difference(&base) {
        let Proved::Check(at) = one else { continue };
        let without = prove::told(model, solver, Whom::Check(*at)).map(|told| told.why.example);
        out.push((
            *one,
            vec![Suggested {
                aggregate: aggregate(model, model.checks[*at].of),
                name: None,
                rule: None,
                from: "solver",
                without,
            }],
        ));
    }
    let all = helpers(model);
    if all.is_empty() || (again && run(model, all.clone()) == base) {
        return out;
    }
    // One aggregate's at a time, and then one at a time: what can be left out is.
    let mut left_out: Vec<usize> = Vec::new();
    let mut groups: Vec<(Sym, Vec<usize>)> = Vec::new();
    for at in &all {
        let of = model.checks[*at].of;
        match groups.iter_mut().find(|(known, _)| *known == of) {
            Some((_, group)) => group.push(*at),
            None => groups.push((of, vec![*at])),
        }
    }
    let mut needed: Vec<usize> = Vec::new();
    let with = |left_out: &[usize], more: &[usize]| left_out.iter().chain(more).copied().collect::<Vec<_>>();
    // The ones the solver named none of its answers by are left out together, where the
    // proofs stand without them: only the ones it named are then tried one at a time.
    let unnamed: Vec<usize> = all.iter().copied().filter(|at| !leaned.contains(at)).collect();
    if !again && !unnamed.is_empty() && run(model, unnamed.clone()) == base {
        left_out.extend(&unnamed);
        for (_, group) in &mut groups {
            group.retain(|at| leaned.contains(at));
        }
        groups.retain(|(_, group)| !group.is_empty());
    }
    for (_, group) in &groups {
        if tries.get() >= TRIES {
            needed.extend(group);
            continue;
        }
        // With one aggregate's alone, leaving them all out is what was just tried.
        if (groups.len() > 1 || !left_out.is_empty()) && run(model, with(&left_out, group)) == base {
            left_out.extend(group);
            continue;
        }
        for at in group {
            if tries.get() < TRIES && run(model, with(&left_out, &[*at])) == base {
                left_out.push(*at);
            } else {
                needed.push(*at);
            }
        }
    }
    // Which rules need each, and what breaks one without it.
    type Lost = (Proved, Option<crate::model::Example>);
    let mut loses: Vec<(usize, Vec<Lost>)> = Vec::new();
    for at in &needed {
        let lost: Vec<Proved> = if tries.get() < TRIES {
            base.difference(&run(model, with(&left_out, &[*at])))
                .copied()
                .collect()
        } else {
            base.iter().copied().collect()
        };
        let mut all = Vec::new();
        for one in lost {
            let whom = match one {
                Proved::Check(at) => Whom::Check(at),
                Proved::Relation(at) => Whom::Relation(at),
                Proved::Whole(at) => Whom::Rule(at),
            };
            let without = prove::told(model, solver, whom)
                .map(|told| told.why.example)
                .filter(|example| example.state.is_some() || example.input.is_some());
            all.push((one, without));
        }
        loses.push((*at, all));
    }
    // Each rule needed, written out and declared in place of what it was written from.
    let mut texts: Vec<(usize, Option<String>)> = Vec::new();
    let mut stood_in: Vec<usize> = Vec::new();
    for at in &needed {
        if let Some((_, text)) = written.iter().find(|(place, _)| place == at) {
            texts.push((*at, Some(text.clone())));
            continue;
        }
        let text = written_rule(model, &model.checks[*at]);
        let declared = match &text {
            Some(text) => {
                let (of, name) = (
                    model.checks[*at].of,
                    format!("{} as written", model.checks[*at].name),
                );
                declare(model, of, name, text)
            }
            None => None,
        };
        match declared {
            Some(_) => {
                stood_in.push(*at);
                texts.push((*at, text));
            }
            None => texts.push((*at, None)),
        }
    }
    // With every rule nobody declared left out but the ones written out, the proofs stand:
    // or what was written is not what was proved with, and is not said.
    if !stood_in.is_empty() && run(model, with(&left_out, &stood_in)) != base {
        for (at, text) in &mut texts {
            if stood_in.contains(at) {
                *text = None;
            }
        }
    }
    let mut needs: Vec<(Proved, Vec<Suggested>)> = Vec::new();
    for (at, lost) in loses {
        let check = &model.checks[at];
        let solver_found = written.iter().any(|(place, _)| *place == at);
        let text = texts
            .iter()
            .find(|(known, _)| *known == at)
            .and_then(|(_, text)| text.clone());
        for (one, without) in lost {
            let suggested = Suggested {
                aggregate: aggregate(model, check.of),
                name: (!solver_found).then(|| named(check)),
                rule: text.clone(),
                from: if solver_found {
                    "solver"
                } else if check.name.contains(": ") {
                    "guess"
                } else {
                    "kind"
                },
                without,
            };
            match needs.iter_mut().find(|(known, _)| *known == one) {
                Some((_, all)) => all.push(suggested),
                None => needs.push((one, vec![suggested])),
            }
        }
    }
    out.extend(needs);
    out
}

// ── What a search saw of where a proof failed ──────────────────────────────────────────

use crate::model::{Searched, Seen, Tried, Watch, Watched, Why};

/// What one search saw, put with what the searches before it did.
pub fn watched(into: &mut Vec<Watched>, from: Vec<Watched>) {
    if into.len() < from.len() {
        into.resize(from.len(), Watched::default());
    }
    for (into, from) in into.iter_mut().zip(from) {
        if into.met.is_none() {
            into.met = from.met;
        }
        for (field, seen) in from.seen {
            match into.seen.iter_mut().find(|(known, _)| *known == field) {
                Some((_, known)) => {
                    for value in &seen.values {
                        known.note(value);
                    }
                    known.more |= seen.more;
                    for bound in [seen.least, seen.most].into_iter().flatten() {
                        known.note(&Value::Num(bound));
                    }
                }
                None => into.seen.push((field, seen)),
            }
        }
    }
}

fn seen_json(model: &Model, seen: &[(Sym, Seen)]) -> serde_json::Value {
    let names = &model.program.names;
    let json = |value: &Value| match value {
        Value::Num(number) => serde_json::Number::from_f64(*number)
            .map(|number| match number.as_f64() {
                Some(whole) if whole.fract() == 0.0 && whole.abs() < 9.0e15 => {
                    serde_json::Value::from(whole as i64)
                }
                _ => serde_json::Value::Number(number),
            })
            .unwrap_or(serde_json::Value::Null),
        Value::Str(text) => serde_json::Value::String(text.to_string()),
        Value::Bool(truth) => serde_json::Value::Bool(*truth),
        _ => serde_json::Value::Null,
    };
    let mut all = serde_json::Map::new();
    for (field, seen) in seen {
        let mut values = seen.values.clone();
        // Numbers are said least first.
        values.sort_by(|a, b| match (a, b) {
            (Value::Num(a), Value::Num(b)) => a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal),
            _ => std::cmp::Ordering::Equal,
        });
        let mut one = serde_json::Map::new();
        one.insert("values".to_string(), values.iter().map(json).collect());
        if seen.more {
            one.insert("more".to_string(), serde_json::Value::Bool(true));
            if let (Some(least), Some(most)) = (seen.least, seen.most) {
                one.insert("least".to_string(), json(&Value::Num(least)));
                one.insert("most".to_string(), json(&Value::Num(most)));
            }
        }
        all.insert(names.text(*field).to_string(), serde_json::Value::Object(one));
    }
    serde_json::Value::Object(all)
}

/// Said with a rule one step does not keep: whether the search reached the state the proof
/// failed from, what the fields of its aggregate held in the models reached, and the rules
/// nobody declared that were tried of it. `helpers` are the rules the proofs took.
pub fn searched(
    model: &Model,
    watch: &[Watch],
    watched: &[Watched],
    searched: &Searched,
    helpers: &[usize],
    why: &mut Why,
) {
    if why.reason != prove::Code::NotInductive.text() {
        return;
    }
    let names = &model.program.names;
    let Some(aggregate) = why.example.by.as_ref().and_then(|by| {
        model.aggregates.iter().find(|aggregate| {
            aggregate
                .commands
                .iter()
                .any(|command| names.text(command.class) == by)
        })
    }) else {
        return;
    };
    // The rules nobody declared that were tried of it: none of them rules the state out.
    for (at, check) in model.checks.iter().enumerate() {
        if check.helper && check.of == aggregate.name && !check.name.ends_with(" as written") {
            if check.name.contains(": found for ") {
                continue;
            }
            why.tried.push(Tried {
                name: named(check),
                rule: written_rule(model, check),
                kept: helpers.contains(&at),
            });
        }
    }
    let Some(state) = &why.example.state else {
        return;
    };
    let Some(at) = watch
        .iter()
        .position(|one| one.aggregate == aggregate.name && one.said == *state)
    else {
        return;
    };
    let Some(saw) = watched.get(at) else {
        return;
    };
    why.searched = Some(searched.clone());
    if !saw.seen.is_empty() {
        why.seen = Some(seen_json(model, &saw.seen));
    }
    match &saw.met {
        Some(steps) => {
            why.reached = Some(true);
            why.reached_by = steps.clone();
            // It happens, so no rule that is true rules it out. What is left is the input:
            // the search did not send it, or sent it and the code did something else.
            why.fixes
                .retain(|fix| !matches!(fix, crate::model::Fix::Declare { rule: None, .. }));
            why.fixes.insert(
                0,
                crate::model::Fix::Try {
                    command: why.example.by.clone().unwrap_or_default(),
                    input: why.example.input.clone(),
                },
            );
        }
        // A state some field of which no search holds a state against is not said to be
        // reached or not.
        None if searched.complete && watch[at].exact => why.reached = Some(false),
        None => {}
    }
}

/// Code the engine did not run, as data: `Shop.model.ts:12: the operator **` is the file,
/// the line and the code, with whether the real code throws there, and what to do about it.
pub fn not_run(said: &str) -> crate::model::NotRun {
    // Whose code it is, where that is said first: a rule's, or a part's that is left out.
    let (rule, said) = match said.split_once(" is a rule the engine does not run: ") {
        Some((rule, said)) => (Some(rule.to_string()), said),
        None => (None, said),
    };
    let (part, rest) = match said.split_once(" is left out: ") {
        Some((part, rest)) => (Some(part), rest),
        None => (None, said),
    };
    let placed = rest.split_once(": ").and_then(|(place, code)| {
        let (file, line) = place.rsplit_once(':')?;
        Some((file.to_string(), line.parse::<u32>().ok()?, code))
    });
    let (file, line, code) = match placed {
        Some((file, line, code)) => (Some(file), Some(line), code),
        None => (None, None, rest),
    };
    let (kind, instead) = remedy(code, part.is_some());
    crate::model::NotRun {
        file,
        line,
        code: match part {
            Some(part) => format!("{part} is left out: {code}"),
            None => code.to_string(),
        },
        kind,
        rule,
        instead,
    }
}

/// What a rule has to do with code that was not run: a rule that did not run says what
/// stopped it, and one no proof was had of, where the command it was tried with makes an
/// event the real code throws on, says to see to that first.
pub fn unran(rule: &mut crate::model::RuleReport, not_run: &[crate::model::NotRun]) {
    use crate::model::Fix;
    let place = |one: &crate::model::NotRun| {
        Some(At {
            file: one.file.clone()?,
            line: one.line?,
            code: one.code.clone(),
        })
    };
    if rule.standing == "skipped" && rule.why.is_none() {
        let bare = rule.name.rsplit('.').next().unwrap_or(&rule.name);
        let stopped = not_run.iter().find(|one| {
            one.rule
                .as_deref()
                .is_some_and(|of| of == rule.name || of == bare)
        });
        if let Some(one) = stopped {
            rule.unproved = Some(match (&one.file, one.line) {
                (Some(file), Some(line)) => format!("{file}:{line}: {}", one.code),
                _ => one.code.clone(),
            });
            rule.why = Some(Why {
                reason: "not-run",
                at: place(one),
                fixes: vec![Fix::Rewrite {
                    at: place(one),
                    instead: Some(one.instead.clone()),
                }],
                ..Why::default()
            });
        }
        return;
    }
    let Some(why) = rule.why.as_mut() else { return };
    let Some(records) = why
        .example
        .way
        .as_deref()
        .and_then(|way| way.strip_prefix("records "))
    else {
        return;
    };
    if rule.standing != "checked" {
        return;
    }
    let throws = not_run.iter().find(|one| {
        one.kind == "throws"
            && records
                .split(", then ")
                .any(|event| one.code.starts_with(&format!("new {event}(")))
    });
    if let Some(one) = throws {
        why.fixes.retain(|fix| !matches!(fix, Fix::Try { .. }));
        why.fixes.insert(
            0,
            Fix::Rewrite {
                at: place(one),
                instead: Some(format!("first see to what throws: {}", one.code)),
            },
        );
    }
}

/// The few of these names most like one: those that share the most pairs of letters with it.
fn nearest(name: &str, mut all: Vec<&'static str>) -> Vec<&'static str> {
    let pairs = |name: &str| -> BTreeSet<(char, char)> {
        let lower: Vec<char> = name.to_lowercase().chars().collect();
        lower.windows(2).map(|two| (two[0], two[1])).collect()
    };
    let wanted = pairs(name);
    all.sort_by_key(|other| {
        let other = pairs(other);
        let shared = other.intersection(&wanted).count();
        std::cmp::Reverse(200 * shared / (other.len() + wanted.len()).max(1))
    });
    all.truncate(6);
    all
}

/// Whether code that was not run is at fault itself, and what to do about it.
fn remedy(code: &str, left_out: bool) -> (&'static str, String) {
    let table = |kinds: &[&str], name: &str| {
        kinds
            .iter()
            .find_map(|kind| crate::support::instead(kind, name))
            .map(str::to_string)
    };
    // What a message itself says to write.
    let written = code
        .split_once(": write ")
        .map(|(_, instead)| format!("write {instead}"))
        .or_else(|| {
            code.split_once(": give ")
                .map(|(_, instead)| format!("give {instead}"))
        });
    if code.starts_with("new ") && code.contains(") throws: ") {
        return (
            "throws",
            "refuse the input before it is made, or have its schema allow it".to_string(),
        );
    }
    if code.contains("which throws") {
        return (
            "throws",
            written.unwrap_or_else(|| {
                "the real code throws here too: test for it first, or have a schema rule the value out"
                    .to_string()
            }),
        );
    }
    const LEFT_OUT: &[(&str, &str)] = &[
        (
            "gives no answers for",
            "name it under `externals`, and give what it answers a schema values can be made for",
        ),
        (
            "a service nothing here provides",
            "declare what it asks as a `Domain.ExternalSystem` and name it under `externals`, or provide it in the handler",
        ),
        (
            "is no aggregate or view of the model",
            "name what it reads among the model's `aggregates` or `views`",
        ),
        (
            "is not run in a search",
            "nothing in the model is at fault: `real: { layer }` runs it on the real model",
        ),
        (
            "nothing in the model starts it",
            "start it from a policy, or name the keys an operator starts it under",
        ),
        ("no value is made for", "give its schema `examples`"),
    ];
    if let Some((_, instead)) = LEFT_OUT.iter().find(|(known, _)| code.contains(known)) {
        return ("left-out", written.unwrap_or_else(|| instead.to_string()));
    }
    let instead = if let Some(operator) = code.strip_prefix("the operator ") {
        table(&["binary", "unary", "logical"], operator)
    } else if let Some(form) = code
        .strip_prefix("a statement the engine does not run: ")
        .or_else(|| code.strip_prefix("an expression the engine does not run: "))
    {
        table(&["syntax"], form)
    } else {
        written
    };
    // What JavaScript has of its own and a model has no use for, by its name.
    const KNOWN: &[(&str, &str)] = &[
        ("Array.from", "spread it into a list: `[...items]`"),
        (
            ".sort",
            "say it of every item, `list.every((item) => …)`: a rule seldom goes by the order",
        ),
        (
            ".toSorted",
            "say it of every item, `list.every((item) => …)`: a rule seldom goes by the order",
        ),
        (
            "JSON",
            "compare the fields themselves: a rule that reads text made of them reads less",
        ),
        (
            "Date",
            "take the time a handler is given: `now` in `decide`, `at` in `evolve`",
        ),
        (
            "Math.random",
            "make it where the command is sent, and send it as a field",
        ),
        (
            "crypto",
            "make it where the command is sent, and send it as a field",
        ),
        ("console", "log from a policy or a projection, with `Effect.log`"),
    ];
    let named = code.split([',', '(', ' ']).next().unwrap_or_default();
    let instead = instead.or_else(|| {
        KNOWN
            .iter()
            .find(|(known, _)| {
                named
                    .strip_prefix(known)
                    .is_some_and(|rest| rest.is_empty() || rest.starts_with('.'))
            })
            .map(|(_, instead)| instead.to_string())
    });
    // A member of a module some of which is run: the rest of it that is.
    let instead = instead.or_else(|| {
        let (module, member) = named.split_once('.').filter(|(module, _)| !module.is_empty())?;
        let others = crate::support::others(module);
        const SAID: usize = 12;
        match others.len() {
            0 => None,
            1..=SAID => Some(format!(
                "write it with what the engine runs of {module}: {}",
                others.join(", ")
            )),
            many => Some(format!(
                "write it with another of the {many} functions of {module} the engine runs: the nearest are {}",
                nearest(member, others).join(", ")
            )),
        }
    });
    (
        if left_out { "left-out" } else { "unsupported" },
        instead.unwrap_or_else(|| {
            "write it another way, or work it out where the command is sent and send the answer: the real code may be right, and the engine has no way to run this"
                .to_string()
        }),
    )
}

// ── A rule that is broken ──────────────────────────────────────────────────────────────

/// Where a function of the model is written, and what it is where it is one expression.
fn written_at(model: &Model, function: &Value) -> Option<At> {
    let Value::Fn(closure) = function else { return None };
    let line = closure.function.line().filter(|line| *line > 0)?;
    Some(At {
        file: model
            .program
            .module
            .files
            .get((line / crate::lower::FILE) as usize)?
            .clone(),
        line: line % crate::lower::FILE,
        code: written_as(&model.program.names, function, str::to_string).unwrap_or_default(),
    })
}

/// What a rule that is broken is told with: what the last step was, what was held before it
/// and after, the rule itself, and what would mend it. `trace` is the sequence that breaks it.
pub fn broken(
    model: &Model,
    rule: Option<&Value>,
    (name, kind): (&str, &str),
    trace: &[String],
    fault: Option<&crate::model::Fault>,
) -> Why {
    use crate::model::{Example, Fault, Fix};
    let program = &model.program;
    let names = &program.names;
    let at = rule.and_then(|rule| written_at(model, rule));
    let mut why = Why {
        reason: "broken",
        rule: at.clone(),
        ..Why::default()
    };
    // What only the engine's own steps are: a reaction, time, an order, a view behind.
    let reacts = |step: &&String| step.trim_start().starts_with(['↳', '⏲', '⟳', '⏱', '⇄']);
    let last = trace.last();
    let mut mend = None;
    match fault {
        Some(Fault::Step {
            id,
            before,
            after,
            command,
            events,
        }) => {
            why.example.state = Some(before.json(names));
            why.after = Some(after.json(names));
            if let Some(command) = command {
                let by = program.tag_of(command).map(|tag| tag.to_string());
                let decides = by.as_deref().and_then(|by| decided_by(model, name, by));
                why.example = Example {
                    by: by.clone(),
                    way: (!events.is_empty()).then(|| {
                        let tags: Vec<String> = events
                            .iter()
                            .filter_map(|event| program.tag_of(event))
                            .map(|tag| tag.to_string())
                            .collect();
                        format!("records {}", tags.join(", then "))
                    }),
                    input: Some(command.json(names)),
                    ..why.example
                };
                why.id = id.as_deref().map(str::to_string);
                if let Some(command) = by {
                    let (by, at) =
                        decides.unwrap_or_else(|| (name.split('.').next().unwrap_or(name).to_string(), None));
                    mend = Some(Fix::Refuse { command, by, at });
                }
            } else {
                why.id = id.as_deref().map(str::to_string);
            }
        }
        Some(Fault::Held(all)) => {
            let mut held = serde_json::Map::new();
            for (of, value) in all {
                held.insert(of.clone(), value.json(names));
            }
            why.after = Some(serde_json::Value::Object(held));
        }
        None => {}
    }
    match last {
        // It is false before anything is sent.
        None => why.fixes.push(match name.split_once('.') {
            Some((aggregate, _)) => Fix::Initial {
                aggregate: aggregate.to_string(),
            },
            None => Fix::React { step: String::new() },
        }),
        // Nothing is left to react, so what is missing is a step that never comes.
        Some(_) if kind == "eventually" => why.fixes.push(Fix::Settle),
        Some(step) if reacts(&step) => why.fixes.push(Fix::React {
            step: step.trim().to_string(),
        }),
        // A rule of the model is told of a command by the step that sent it.
        Some(step) if mend.is_none() => {
            let command = step.split(' ').next().unwrap_or(step);
            mend = Some(match decided_by(model, name, command) {
                Some((by, at)) => Fix::Refuse {
                    command: command.to_string(),
                    by,
                    at,
                },
                // A rewrite, or what else an operator runs.
                None => Fix::React {
                    step: step.trim().to_string(),
                },
            });
        }
        Some(_) => {}
    }
    // An aggregate can refuse what a reaction sends too: that is said after the reaction.
    why.fixes.extend(mend);
    why.fixes.push(Fix::Relax { at });
    why
}

/// Whose `decide` takes a command that broke a rule, and where that is written.
fn decided_by(model: &Model, rule: &str, command: &str) -> Option<(String, Option<At>)> {
    let names = &model.program.names;
    let declares = rule.split('.').next().unwrap_or(rule);
    let takes = |one: &crate::model::Command| names.text(one.tag) == command;
    let decision = model.decisions.iter().find(|one| takes(&one.command));
    if let Some(decision) = decision {
        return Some((
            names.text(decision.name).to_string(),
            written_at(model, &decision.decide),
        ));
    }
    let mut takers = model
        .aggregates
        .iter()
        .filter(|one| one.commands.iter().any(takes))
        .collect::<Vec<_>>();
    takers.sort_by_key(|one| names.text(one.name) != declares);
    let taker = takers.first()?;
    let handler = names
        .find(command)
        .and_then(|command| taker.decide.get(command))
        .and_then(|handler| written_at(model, handler));
    Some((names.text(taker.name).to_string(), handler))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What a solver's answer is written out as, said of one whole number named `at`.
    fn written(said: &str) -> Option<String> {
        let known = [(
            "x!0".to_string(),
            T::Member(Box::new(T::Name("s".to_string())), "at".to_string()),
            true,
        )];
        let all = sexps(said);
        let (body, _) = term(all.first()?, &known)?;
        Some(typed(&simpler(body)))
    }

    #[test]
    fn a_solvers_answer_is_written_as_typescript() {
        // What z3 gives for a walker that steps in twos.
        assert_eq!(
            written("(and (not (= x!0 5)) (not (= x!0 3)) (not (<= x!0 (- 1))))").as_deref(),
            Some("s.at !== 5 && s.at !== 3 && s.at > -1")
        );
        // What is left of a whole number divided is never below nothing to a solver.
        assert_eq!(
            written("(= (mod x!0 2) 0)").as_deref(),
            Some("(s.at % 2 + 2) % 2 === 0")
        );
        assert_eq!(
            written("(let ((a!1 (+ x!0 1))) (or (>= a!1 3) (= x!0 0)))").as_deref(),
            Some("s.at + 1 >= 3 || s.at === 0")
        );
        assert_eq!(
            written("(=> (> x!0 2) (< x!0 9))").as_deref(),
            Some("!(s.at > 2) || s.at < 9")
        );
        assert_eq!(
            written("(ite (= x!0 1) (= x!0 2) true)").as_deref(),
            Some("s.at !== 1 || s.at === 2")
        );
        // What it has no way to write is not written.
        assert_eq!(written("(forall ((y Int)) (> x!0 y))"), None);
        assert_eq!(written("(= (div x!0 2) 1)"), None);
        assert_eq!(written("(= (mod x!0 0) 1)"), None);
    }

    #[test]
    fn a_piece_is_bracketed_where_it_binds_less() {
        let name = |text: &str| Box::new(T::Name(text.to_string()));
        let sum = T::Bin(Binary::Add, name("a"), name("b"));
        assert_eq!(
            typed(&T::Bin(Binary::Mul, Box::new(sum.clone()), name("c"))),
            "(a + b) * c"
        );
        assert_eq!(
            typed(&T::Bin(Binary::Sub, name("c"), Box::new(sum.clone()))),
            "c - (a + b)"
        );
        assert_eq!(typed(&T::Bin(Binary::Sub, Box::new(sum), name("c"))), "a + b - c");
        let either = T::Or(name("a"), name("b"));
        assert_eq!(
            typed(&T::And(Box::new(either.clone()), name("c"))),
            "(a || b) && c"
        );
        assert_eq!(typed(&T::Coalesce(Box::new(either), name("c"))), "(a || b) ?? c");
        assert_eq!(
            typed(&T::Not(Box::new(T::Bin(Binary::Lt, name("a"), name("b"))))),
            "!(a < b)"
        );
        assert_eq!(
            typed(&T::Bin(Binary::Sub, name("a"), Box::new(T::Num(-1.0)))),
            "a - -1"
        );
        assert_eq!(typed(&T::Str("a \"b\"".to_string())), r#""a \"b\"""#);
    }

    #[test]
    fn what_is_known_is_worked_out() {
        let tag = || Box::new(T::Str("Done".to_string()));
        let rest = || Box::new(T::Name("rest".to_string()));
        // `"Done" !== "Done" || rest` is `rest`, and `"Done" === "Done" && rest` is too.
        assert!(simpler(T::Or(Box::new(T::Bin(Binary::Ne, tag(), tag())), rest())) == *rest());
        assert!(simpler(T::And(Box::new(T::Bin(Binary::Eq, tag(), tag())), rest())) == *rest());
        // `c ? true : rest` is `c || rest`.
        let test = || Box::new(T::Name("c".to_string()));
        assert_eq!(
            typed(&simpler(T::Cond(test(), Box::new(T::Bool(true)), rest()))),
            "c || rest"
        );
        assert_eq!(
            typed(&simpler(T::Cond(test(), rest(), Box::new(T::Bool(true))))),
            "!c || rest"
        );
        // A field of an object written out is the field it was given.
        let over = T::Over(rest(), vec![("_tag".to_string(), T::Str("Done".to_string()))]);
        assert!(field(over.clone(), "_tag") == T::Str("Done".to_string()));
        assert_eq!(typed(&field(over.clone(), "pages")), "rest.pages");
        assert!(!plain(&over));
    }

    #[test]
    fn a_name_is_made_of_what_a_rule_says() {
        let check = |name: &str| Check {
            name: name.to_string(),
            of: Sym(0),
            transition: false,
            rule: Value::Null,
            lifted: None,
            helper: true,
            eventual: false,
        };
        assert_eq!(
            named(&check("Wallet: held is not above balance")),
            "HeldIsNotAboveBalance"
        );
        assert_eq!(
            named(&check("Job: pages is not below nothing, of Asked")),
            "PagesIsNotBelowNothingOfAsked"
        );
        assert_eq!(
            named(&check("Job.ADoneJobHasPages of Asked")),
            "ADoneJobHasPagesOfAsked"
        );
        assert_eq!(parameter("Wallet"), "wallet");
        assert_eq!(parameter("UsernameClaim"), "usernameClaim");
        assert_eq!(parameter("Class"), "class_");
    }

    /// Code that was not run is a place, whose it is, whether the real code throws there too,
    /// and always something to do about it.
    #[test]
    fn code_that_was_not_run_is_a_place_and_what_to_do() {
        let one = not_run("Shop.model.ts:12: the operator **");
        assert_eq!((one.file.as_deref(), one.line), (Some("Shop.model.ts"), Some(12)));
        assert_eq!((one.kind, one.code.as_str()), ("unsupported", "the operator **"));
        assert_eq!(one.instead, "multiply it out, a * a");

        let one = not_run("Page.HasBits is a rule the engine does not run: Shop.model.ts:9: the operator |");
        assert_eq!((one.rule.as_deref(), one.line), (Some("Page.HasBits"), Some(9)));
        assert_eq!(one.instead, "keep each flag in a field of its own, a boolean");

        let one = not_run("Shop.model.ts:3: new Took({ n: 5 }) throws: `n` is 5");
        assert_eq!((one.kind, one.line), ("throws", Some(3)));
        let one = not_run("a match of a value no case is written for, which throws");
        assert_eq!((one.kind, one.file.is_none()), ("throws", true));
        let one = not_run(".length read of null, which throws: write ?. where it may not be there");
        assert_eq!(
            (one.kind, one.instead.as_str()),
            ("throws", "write ?. where it may not be there")
        );

        // A member the engine has no model for is told the ones there are.
        let one = not_run("Shop.model.ts:4: Effect.race, which the engine has no model for");
        assert!(one.instead.contains("functions of Effect"), "{}", one.instead);
        let one = not_run("Shop.model.ts:4: Array.from, which the engine has no model for");
        assert!(one.instead.contains("[...items]"), "{}", one.instead);
        let one = not_run("Desk is left out: yield* Clock, a service nothing here provides");
        assert_eq!(one.kind, "left-out");
        assert!(one.instead.contains("ExternalSystem"), "{}", one.instead);
        // And what no table knows is still told something.
        assert!(!not_run("half a letter cut out of a text").instead.is_empty());
    }
}
