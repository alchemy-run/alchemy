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
    let code = rest[digits.len()..]
        .strip_prefix(", ")
        .map(|code| {
            code.strip_suffix(" is something only a search runs")
                .unwrap_or(code)
        })
        .unwrap_or("")
        .trim_matches('`')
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

/// What to write in place of code a proof does not follow, where that is known.
pub fn instead(code: &str) -> Option<String> {
    let known: &[(&str, &str)] = &[
        (
            ".length",
            "how long a text is is not followed: compare the text itself, or keep the count in the state as a whole number",
        ),
        (
            "/",
            "dividing is not followed, since it rounds: keep the number undivided and multiply the other side",
        ),
        (
            "a loop over a list that is not known whole",
            "use `every`, `some`, `filter`, `map` or a `reduce` that adds, which are followed over any list",
        ),
        (
            "a loop that ends on a value that is not known",
            "loop over something whose length is known, or say it without a loop",
        ),
        ("a function that takes `...rest`", "name each argument"),
        (
            "a state that holds `NaN` or an infinity",
            "say the number is finite: `Schema.Finite`, `Schema.Int`, or a least and a most",
        ),
    ];
    known
        .iter()
        .find(|(what, _)| *what == code)
        .map(|(_, instead)| instead.to_string())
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
        return serde_json::Value::String(text.replace("\"\"", "\""));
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
}

/// What a name stands for where a rule is written out: the rule's own parameter, with the
/// fields a caller gave it other values for.
struct Bound {
    name: Sym,
    written: String,
    fields: Vec<(Sym, T)>,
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
            // The whole of a value some of whose fields were given anew has no one name.
            Some(one) if one.fields.is_empty() => T::Name(one.written.clone()),
            Some(_) => return None,
            None => T::Name(names.text(*name).to_string()),
        },
        Expr::Member(of_expr, key) => {
            if let Expr::Var(name, _) = &**of_expr
                && let Some(one) = bound.iter().rev().find(|one| one.name == *name)
            {
                return Some(match one.fields.iter().find(|(field, _)| field == key) {
                    Some((_, given)) => given.clone(),
                    None => T::Member(
                        Box::new(T::Name(one.written.clone())),
                        names.text(*key).to_string(),
                    ),
                });
            }
            T::Member(of(of_expr)?, names.text(*key).to_string())
        }
        Expr::Index(a, b) => T::Index(of(a)?, of(b)?),
        // A rule called with a state some of whose fields are given anew is its body, of that.
        Expr::Call(callee, args, _) => match (&**callee, &args[..]) {
            (Expr::Lit(Value::Fn(closure)), [Expr::Object(fields)]) => {
                let ([Pattern::Name(param)], Body::Expr(body)) =
                    (&closure.function.params[..], &closure.function.body)
                else {
                    return None;
                };
                let mut from = None;
                let mut given = Vec::new();
                for field in fields {
                    match field {
                        Field::Spread(Expr::Var(name, _)) if from.is_none() && given.is_empty() => {
                            from = bound.iter().rev().find(|one| one.name == *name);
                        }
                        Field::One(key, value) => given.push((*key, tree(value, names, bound)?)),
                        _ => return None,
                    }
                }
                let from = from?;
                if !from.fields.is_empty() {
                    return None;
                }
                let inner = [Bound {
                    name: *param,
                    written: from.written.clone(),
                    fields: given,
                }];
                tree(body, names, &inner)?
            }
            _ => {
                let mut all = Vec::new();
                for arg in args {
                    all.push(tree(arg, names, bound)?);
                }
                T::Call(of(callee)?, all)
            }
        },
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
    let Value::Fn(closure) = &check.rule else {
        return None;
    };
    let ([Pattern::Name(param)], Body::Expr(body)) = (&closure.function.params[..], &closure.function.body)
    else {
        return None;
    };
    let written = parameter(names.text(check.of));
    let bound = [Bound {
        name: *param,
        written: written.clone(),
        fields: Vec::new(),
    }];
    let body = simpler(tree(body, names, &bound)?);
    Some(format!("({written}) => {}", typed(&body)))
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
                return Some((T::Str(text.replace("\"\"", "\"")), false));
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
        &source,
        "suggested.ts",
        u32::MAX / crate::lower::FILE,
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
) -> Vec<(Proved, Vec<Suggested>)> {
    let kept = prove::hold();
    let before = model.checks.len();
    let found = inferred_of(model, solver, passes, first);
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
    if let Ok(path) = std::env::var("SYMBOLIC_FEEDBACK") {
        use std::io::Write;
        if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(
                file,
                "taken {:?} helpers {:?} solved {}",
                prove::taken()
                    .iter()
                    .map(|at| model.checks[*at].name.clone())
                    .collect::<Vec<_>>(),
                helpers(model)
                    .iter()
                    .map(|at| model.checks[*at].name.clone())
                    .collect::<Vec<_>>(),
                solved.len()
            );
        }
    }
    if helpers(model).is_empty() && solved.is_empty() {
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
    let run = |model: &Model, without: Vec<usize>| {
        tries.set(tries.get() + 1);
        prove::forget();
        let said = format!("{without:?}");
        prove::without(without);
        let got = proved(model, &prove::prove(model, solver, Some(&ways)));
        if let Ok(path) = std::env::var("SYMBOLIC_FEEDBACK") {
            use std::io::Write;
            if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
                let _ = writeln!(
                    file,
                    "  without {said} ways {ways:?}: {} proved, taken {:?}",
                    got.len(),
                    prove::taken()
                );
            }
        }
        got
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
    if all.is_empty() || run(model, all.clone()) == base {
        return out;
    }
    // One aggregate's at a time, and then one at a time: what can be left out is.
    let mut groups: Vec<(Sym, Vec<usize>)> = Vec::new();
    for at in &all {
        let of = model.checks[*at].of;
        match groups.iter_mut().find(|(known, _)| *known == of) {
            Some((_, group)) => group.push(*at),
            None => groups.push((of, vec![*at])),
        }
    }
    let mut left_out: Vec<usize> = Vec::new();
    let mut needed: Vec<usize> = Vec::new();
    let with = |left_out: &[usize], more: &[usize]| left_out.iter().chain(more).copied().collect::<Vec<_>>();
    for (_, group) in &groups {
        if tries.get() >= TRIES {
            needed.extend(group);
            continue;
        }
        // With one aggregate's alone, leaving them all out is what was just tried.
        if groups.len() > 1 && run(model, with(&left_out, group)) == base {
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
