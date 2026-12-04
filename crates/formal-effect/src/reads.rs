//! Which aggregates' recorded events any code of the model reads.
//!
//! A rule is given every instance with the events it recorded. A model that
//! keeps them all never runs out of new ones: the same two commands, sent
//! again, leave the same states behind a longer history. Most rules read no
//! history, so an engine keeps one only where the code can read it.
//!
//! The reading is of the code as written, and says "all of them" wherever it
//! cannot tell. An instance is known where a function is given one by a list
//! method of `model.Aggregate`: `bank.Account.flatMap((account) => account.events)`.
//! Its history is read where the code writes `.events` on it. An instance used
//! any other way than through one of its fields could be read anywhere, and so
//! could an `.events` of something the reading does not know.

use crate::ir::*;
use crate::lower::Module;

/// What the reading found: the aggregates whose histories are read, or that it could not tell.
pub struct Histories {
    pub read: Vec<Sym>,
    pub all: bool,
}

struct Reading<'a> {
    aggregates: &'a [Sym],
    events: Sym,
    names: &'a Names,
    /// The names in scope, innermost last: the aggregate each is an instance of, where known.
    scope: Vec<(Sym, Option<Sym>)>,
    found: Histories,
}

pub fn histories(module: &Module, aggregates: &[Sym], names: &Names) -> Histories {
    let Some(events) = names.find("events") else {
        return Histories {
            read: Vec::new(),
            all: false,
        };
    };
    let mut reading = Reading {
        aggregates,
        events,
        names,
        scope: Vec::new(),
        found: Histories {
            read: Vec::new(),
            all: false,
        },
    };
    for (_, expr) in &module.consts {
        reading.expr(expr);
    }
    for declared in module.classes.values() {
        if let Some(definition) = &declared.definition {
            reading.expr(definition);
        }
    }
    for layer in module.layers.values() {
        reading.expr(layer);
    }
    reading.found
}

impl Reading<'_> {
    fn known(&self, name: Sym) -> Option<Sym> {
        self.scope
            .iter()
            .rev()
            .find(|(bound, _)| *bound == name)
            .and_then(|(_, of)| *of)
    }

    fn mark(&mut self, aggregate: Sym) {
        if !self.found.read.contains(&aggregate) {
            self.found.read.push(aggregate);
        }
    }

    /// The aggregate a list is of: `model.Account`, or what a list method made of one.
    fn list_of(&self, expr: &Expr) -> Option<Sym> {
        match expr {
            Expr::Member(_, key) if self.aggregates.contains(key) => Some(*key),
            Expr::Call(callee, ..) => match &**callee {
                // These give a list of the same instances.
                Expr::Member(of, method)
                    if matches!(self.names.text(*method), "filter" | "slice" | "toSorted") =>
                {
                    self.list_of(of)
                }
                _ => None,
            },
            _ => None,
        }
    }

    /// Bind what a pattern names. One known to be an instance marks its aggregate where the
    /// pattern takes its events; any other that takes `events` could be taking a history.
    fn bind(&mut self, pattern: &Pattern, of: Option<Sym>) {
        match pattern {
            Pattern::Name(name) => self.scope.push((*name, of)),
            Pattern::Ignore => {}
            Pattern::Object(fields, rest) => {
                for (key, inner) in fields {
                    match key {
                        Key::Named(key) if *key == self.events => match of {
                            Some(aggregate) => self.mark(aggregate),
                            None => self.found.all = true,
                        },
                        Key::Named(_) => {}
                        Key::Computed(expr) => {
                            if of.is_some() {
                                self.found.all = true;
                            }
                            self.expr(expr);
                        }
                    }
                    self.bind(inner, None);
                }
                if let Some(rest) = rest {
                    // What is left over of an instance still holds its history.
                    if of.is_some() {
                        self.found.all = true;
                    }
                    self.bind(rest, None);
                }
            }
            Pattern::Array(items, rest) => {
                for inner in items {
                    self.bind(inner, None);
                }
                if let Some(rest) = rest {
                    self.bind(rest, None);
                }
            }
        }
    }

    fn function(&mut self, function: &Function, given: &[Option<Sym>]) {
        let depth = self.scope.len();
        for (at, pattern) in function.params.iter().enumerate() {
            self.bind(pattern, given.get(at).copied().flatten());
        }
        match &function.body {
            Body::Expr(expr) => self.expr(expr),
            Body::Block(statements) => self.block(statements),
        }
        self.scope.truncate(depth);
    }

    fn block(&mut self, statements: &[Stmt]) {
        let depth = self.scope.len();
        for statement in statements {
            match statement {
                Stmt::Let(pattern, expr) => {
                    self.expr(expr);
                    self.bind(pattern, None);
                }
                Stmt::Expr(expr) => self.expr(expr),
                Stmt::Return(expr) => {
                    if let Some(expr) = expr {
                        self.expr(expr);
                    }
                }
                Stmt::If(test, then, otherwise) => {
                    self.expr(test);
                    self.block(then);
                    self.block(otherwise);
                }
                Stmt::Switch(on, cases) => {
                    self.expr(on);
                    for (test, body) in cases {
                        if let Some(test) = test {
                            self.expr(test);
                        }
                        self.block(body);
                    }
                }
                Stmt::Break => {}
            }
        }
        self.scope.truncate(depth);
    }

    fn expr(&mut self, expr: &Expr) {
        match expr {
            Expr::Lit(_) | Expr::Unread(..) => {}
            // An instance used whole: what is done with it is not followed.
            Expr::Var(name, _) => {
                if self.known(*name).is_some() {
                    self.found.all = true;
                }
            }
            Expr::Member(object, key) => match &**object {
                // A field of an instance: its history where the field is `events`.
                Expr::Var(name, _) if self.known(*name).is_some() => {
                    if *key == self.events {
                        let aggregate = self.known(*name).unwrap();
                        self.mark(aggregate);
                    }
                }
                _ => {
                    if *key == self.events {
                        self.found.all = true;
                    }
                    self.expr(object);
                }
            },
            Expr::Index(object, index) => {
                // A field named where the code runs could be `events`.
                if matches!(&**object, Expr::Var(name, _) if self.known(*name).is_some()) {
                    self.found.all = true;
                }
                if matches!(&**index, Expr::Lit(Value::Str(text)) if &**text == "events") {
                    self.found.all = true;
                }
                self.expr(object);
                self.expr(index);
            }
            Expr::Call(callee, args, _) => {
                // A list method of `model.Aggregate` gives its function one instance.
                let given = match &**callee {
                    Expr::Member(of, method) => {
                        self.list_of(of)
                            .and_then(|aggregate| match self.names.text(*method) {
                                "map" | "filter" | "flatMap" | "every" | "some" | "find" | "forEach" => {
                                    Some(vec![Some(aggregate)])
                                }
                                "reduce" => Some(vec![None, Some(aggregate)]),
                                _ => None,
                            })
                    }
                    _ => None,
                };
                self.expr(callee);
                for arg in args {
                    match (arg, &given) {
                        (Expr::Function(function), Some(given)) => self.function(function, given),
                        _ => self.expr(arg),
                    }
                }
            }
            Expr::Function(function) => self.function(function, &[]),
            Expr::Array(items) => {
                for item in items {
                    match item {
                        Item::One(expr) | Item::Spread(expr) => self.expr(expr),
                    }
                }
            }
            Expr::Object(fields) => {
                for field in fields {
                    match field {
                        Field::One(_, expr) | Field::Spread(expr) => self.expr(expr),
                        Field::Computed(key, expr) => {
                            self.expr(key);
                            self.expr(expr);
                        }
                    }
                }
            }
            Expr::New(_, args) => {
                for arg in args {
                    self.expr(arg);
                }
            }
            Expr::Cond(test, then, otherwise) => {
                self.expr(test);
                self.expr(then);
                self.expr(otherwise);
            }
            Expr::Binary(_, left, right)
            | Expr::And(left, right)
            | Expr::Or(left, right)
            | Expr::Coalesce(left, right) => {
                self.expr(left);
                self.expr(right);
            }
            Expr::Not(inner) | Expr::Neg(inner) | Expr::Yield(inner) => self.expr(inner),
            Expr::Template(_, values) => {
                for value in values {
                    self.expr(value);
                }
            }
        }
    }
}
