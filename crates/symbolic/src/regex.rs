//! Regular expressions, matched as JavaScript matches them.
//!
//! A pattern is read into a tree and matched by trying, and going back where what follows
//! does not match: the order things are tried in is the one the language's specification
//! gives, so the match found is the one JavaScript finds. A text is its halves of sixteen
//! bits, as JavaScript reads one, and a letter past those is two of them unless the
//! pattern has the `u` flag.
//!
//! What is not followed is refused when the pattern is read, never matched some other way:
//! the `v` and `d` flags, `\p{…}`, an octal escape, the `i` flag beside `u` or beside a
//! letter past ASCII written in the pattern (which letters are one another's capitals is a
//! table that changes), and a letter past sixteen bits where `u` is not set.

use std::sync::Arc;

/// The flags a pattern is written with.
#[derive(Clone, Copy, Default, Debug)]
pub struct Flags {
    pub global: bool,
    pub ignore_case: bool,
    pub multiline: bool,
    pub dot_all: bool,
    pub unicode: bool,
    pub sticky: bool,
}

/// A pattern, read.
pub struct Regex {
    pub source: Arc<str>,
    pub flags: Flags,
    /// The flags as the language writes them back: in its own order.
    pub written: Arc<str>,
    node: Node,
    /// How many groups it keeps what they matched of, the whole match not among them.
    pub groups: usize,
    /// The groups that are named, each with its place.
    pub names: Vec<(String, usize)>,
}

/// What a match found: where it starts and ends, and where each group does.
pub struct Match {
    pub start: usize,
    pub end: usize,
    pub groups: Vec<Option<(usize, usize)>>,
}

enum Node {
    Empty,
    Char(u32),
    Any,
    Class(Vec<Item>, bool),
    Start,
    End,
    Word(bool),
    Group(Box<Node>, Option<usize>),
    Back(usize),
    Look {
        node: Box<Node>,
        ahead: bool,
        negated: bool,
    },
    Seq(Vec<Node>),
    Alt(Vec<Node>),
    Repeat {
        node: Box<Node>,
        min: u32,
        max: Option<u32>,
        greedy: bool,
        from: usize,
        to: usize,
    },
}

#[derive(Clone, Copy)]
enum Item {
    Range(u32, u32),
    Digit(bool),
    Wordy(bool),
    Space(bool),
}

/// Why a pattern is not one the engine matches: it is no pattern at all, which throws, or
/// one that is not followed.
pub type Refused = String;

fn line_end(unit: u32) -> bool {
    matches!(unit, 0x0A | 0x0D | 0x2028 | 0x2029)
}

fn space(unit: u32) -> bool {
    matches!(
        unit,
        0x09..=0x0D | 0x20 | 0xA0 | 0x1680 | 0x2000..=0x200A | 0x2028 | 0x2029 | 0x202F | 0x205F | 0x3000 | 0xFEFF
    )
}

fn wordy(unit: u32) -> bool {
    matches!(unit, 0x30..=0x39 | 0x41..=0x5A | 0x61..=0x7A | 0x5F)
}

/// A letter of ASCII in its other case, where it has one.
fn other_case(unit: u32) -> Option<u32> {
    match unit {
        0x41..=0x5A => Some(unit + 0x20),
        0x61..=0x7A => Some(unit - 0x20),
        _ => None,
    }
}

struct Reader<'a> {
    letters: &'a [char],
    at: usize,
    flags: Flags,
    /// How many groups the whole pattern keeps: counted before it is read.
    total: usize,
    made: usize,
    names: Vec<(String, usize)>,
    /// Whether any group is named: `\k` asks for one by name then.
    named: bool,
    /// The names groups are asked for by, each found once the whole pattern is read.
    asked: Vec<String>,
}

impl Reader<'_> {
    fn peek(&self) -> Option<char> {
        self.letters.get(self.at).copied()
    }

    fn eat(&mut self, letter: char) -> bool {
        if self.peek() == Some(letter) {
            self.at += 1;
            true
        } else {
            false
        }
    }

    fn looking(&self, text: &str) -> bool {
        text.chars()
            .enumerate()
            .all(|(by, letter)| self.letters.get(self.at + by) == Some(&letter))
    }

    fn alternatives(&mut self) -> Result<Node, Refused> {
        let mut all = vec![self.sequence()?];
        while self.eat('|') {
            all.push(self.sequence()?);
        }
        Ok(if all.len() == 1 {
            all.remove(0)
        } else {
            Node::Alt(all)
        })
    }

    fn sequence(&mut self) -> Result<Node, Refused> {
        let mut terms = Vec::new();
        while let Some(letter) = self.peek() {
            if letter == '|' || letter == ')' {
                break;
            }
            terms.push(self.term()?);
        }
        Ok(match terms.len() {
            0 => Node::Empty,
            1 => terms.remove(0),
            _ => Node::Seq(terms),
        })
    }

    fn term(&mut self) -> Result<Node, Refused> {
        let from = self.made;
        let (atom, repeats) = self.atom()?;
        let Some((min, max)) = self.quantifier()? else {
            return Ok(atom);
        };
        if !repeats {
            return Err("a regular expression that repeats what matches no letter".into());
        }
        let greedy = !self.eat('?');
        Ok(Node::Repeat {
            node: Box::new(atom),
            min,
            max,
            greedy,
            from,
            to: self.made,
        })
    }

    /// `*`, `+`, `?` and `{n}`, `{n,}`, `{n,m}`: how few and how many times.
    fn quantifier(&mut self) -> Result<Option<(u32, Option<u32>)>, Refused> {
        let found = match self.peek() {
            Some('*') => (0, None),
            Some('+') => (1, None),
            Some('?') => (0, Some(1)),
            Some('{') => {
                let start = self.at;
                self.at += 1;
                let counted = (|| {
                    let min = self.number()?;
                    let max = if self.eat(',') {
                        if self.peek() == Some('}') {
                            None
                        } else {
                            Some(self.number()?)
                        }
                    } else {
                        Some(min)
                    };
                    self.eat('}').then_some((min, max))
                })();
                return match counted {
                    Some((min, max)) if max.is_some_and(|max| max < min) => {
                        Err("a regular expression that repeats more at least than at most".into())
                    }
                    Some(found) => Ok(Some(found)),
                    // Not a count: with `u` that is no pattern, and without it a `{`.
                    None if self.flags.unicode => {
                        Err("a regular expression with a { that counts nothing".into())
                    }
                    None => {
                        self.at = start;
                        Ok(None)
                    }
                };
            }
            _ => return Ok(None),
        };
        self.at += 1;
        Ok(Some(found))
    }

    fn number(&mut self) -> Option<u32> {
        let start = self.at;
        let mut value: u32 = 0;
        while let Some(digit) = self.peek().and_then(|letter| letter.to_digit(10)) {
            value = value.saturating_mul(10).saturating_add(digit);
            self.at += 1;
        }
        (self.at > start).then_some(value)
    }

    /// One thing a pattern matches, and whether it may be repeated.
    fn atom(&mut self) -> Result<(Node, bool), Refused> {
        let Some(letter) = self.peek() else {
            return Err("a regular expression that ends too soon".into());
        };
        self.at += 1;
        Ok(match letter {
            '^' => (Node::Start, false),
            '$' => (Node::End, false),
            '.' => (Node::Any, true),
            '(' => return self.group(),
            '[' => (self.class()?, true),
            '\\' => return self.escape(),
            '*' | '+' | '?' => return Err("a regular expression that repeats nothing".into()),
            '{' | '}' | ']' if self.flags.unicode => {
                return Err("a regular expression with a bracket that closes nothing".into());
            }
            '{' => {
                // Where it would count something, it repeats nothing: that is no pattern.
                self.at -= 1;
                let start = self.at;
                let counts = self.quantifier()?.is_some();
                self.at = start + 1;
                if counts {
                    return Err("a regular expression that repeats nothing".into());
                }
                (Node::Char('{' as u32), true)
            }
            letter => (self.letter(letter as u32)?, true),
        })
    }

    /// A letter written as itself. One past sixteen bits is two halves where `u` is not
    /// set, and what is repeated then is the second half alone: that is not followed.
    fn letter(&self, unit: u32) -> Result<Node, Refused> {
        if unit > 0xFFFF && !self.flags.unicode {
            return Err("a regular expression with a letter past sixteen bits and no u flag".into());
        }
        if unit > 0x7F && self.flags.ignore_case {
            return Err("a regular expression that ignores the case of a letter past ASCII".into());
        }
        Ok(Node::Char(unit))
    }

    fn group(&mut self) -> Result<(Node, bool), Refused> {
        let mut keeps = None;
        let mut look = None;
        if self.eat('?') {
            if self.eat(':') {
            } else if self.eat('=') {
                look = Some((true, false));
            } else if self.eat('!') {
                look = Some((true, true));
            } else if self.looking("<=") {
                self.at += 2;
                look = Some((false, false));
            } else if self.looking("<!") {
                self.at += 2;
                look = Some((false, true));
            } else if self.eat('<') {
                let name = self.name()?;
                if self.names.iter().any(|(held, _)| *held == name) {
                    return Err("a regular expression with two groups of one name".into());
                }
                self.made += 1;
                self.names.push((name, self.made));
                keeps = Some(self.made);
            } else {
                return Err("a regular expression with a group that changes its flags".into());
            }
        } else {
            self.made += 1;
            keeps = Some(self.made);
        }
        let inner = self.alternatives()?;
        if !self.eat(')') {
            return Err("a regular expression with a group that is not closed".into());
        }
        Ok(match look {
            Some((ahead, negated)) => (
                Node::Look {
                    node: Box::new(inner),
                    ahead,
                    negated,
                },
                false,
            ),
            None => (Node::Group(Box::new(inner), keeps), true),
        })
    }

    fn name(&mut self) -> Result<String, Refused> {
        let mut name = String::new();
        while let Some(letter) = self.peek() {
            self.at += 1;
            if letter == '>' {
                return if name.is_empty() {
                    Err("a regular expression with a group of no name".into())
                } else {
                    Ok(name)
                };
            }
            if !(letter.is_ascii_alphanumeric() || letter == '_' || letter == '$') {
                return Err("a regular expression with a group named in letters past ASCII".into());
            }
            name.push(letter);
        }
        Err("a regular expression with a name that is not closed".into())
    }

    fn hex(&mut self, digits: usize) -> Option<u32> {
        let mut value = 0;
        for by in 0..digits {
            value = value * 16 + self.letters.get(self.at + by)?.to_digit(16)?;
        }
        self.at += digits;
        Some(value)
    }

    /// What follows a `\` where a letter is written: the letter it stands for.
    fn escaped(&mut self, letter: char, in_class: bool) -> Result<u32, Refused> {
        Ok(match letter {
            'f' => 0x0C,
            'n' => 0x0A,
            'r' => 0x0D,
            't' => 0x09,
            'v' => 0x0B,
            '0' if !self.peek().is_some_and(|next| next.is_ascii_digit()) => 0,
            'b' if in_class => 0x08,
            '-' if in_class => '-' as u32,
            'c' => match self.peek() {
                Some(control) if control.is_ascii_alphabetic() => {
                    self.at += 1;
                    control as u32 % 32
                }
                _ => return Err("a regular expression with \\c before no letter".into()),
            },
            'x' => match self.hex(2) {
                Some(unit) => unit,
                None => return Err("a regular expression with \\x before no two digits".into()),
            },
            'u' => {
                if self.flags.unicode && self.eat('{') {
                    let mut value: u32 = 0;
                    let mut digits = 0;
                    while let Some(digit) = self.peek().and_then(|letter| letter.to_digit(16)) {
                        value = value.saturating_mul(16).saturating_add(digit);
                        digits += 1;
                        self.at += 1;
                    }
                    if digits == 0 || !self.eat('}') || value > 0x10FFFF {
                        return Err("a regular expression with \\u{ before no letter".into());
                    }
                    value
                } else {
                    let Some(unit) = self.hex(4) else {
                        return Err("a regular expression with \\u before no four digits".into());
                    };
                    // Two halves written one after the other are the letter they make.
                    if self.flags.unicode && (0xD800..0xDC00).contains(&unit) && self.looking("\\u") {
                        let back = self.at;
                        self.at += 2;
                        match self.hex(4) {
                            Some(low) if (0xDC00..0xE000).contains(&low) => {
                                0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00)
                            }
                            _ => {
                                self.at = back;
                                unit
                            }
                        }
                    } else {
                        unit
                    }
                }
            }
            digit if digit.is_ascii_digit() => {
                return Err("a regular expression with an escape written in octal".into());
            }
            'p' | 'P' if self.flags.unicode => {
                return Err("a regular expression that asks what kind of letter one is, with \\p".into());
            }
            'k' if self.flags.unicode || self.named => {
                return Err("a regular expression with \\k where no name follows".into());
            }
            other if self.flags.unicode => {
                if "^$\\.*+?()[]{}|/".contains(other) {
                    other as u32
                } else {
                    return Err(format!(
                        "a regular expression with \\{other}, which escapes nothing"
                    ));
                }
            }
            other => other as u32,
        })
    }

    fn escape(&mut self) -> Result<(Node, bool), Refused> {
        let Some(letter) = self.peek() else {
            return Err("a regular expression that ends on a \\".into());
        };
        self.at += 1;
        Ok(match letter {
            'b' => (Node::Word(false), false),
            'B' => (Node::Word(true), false),
            'd' => (Node::Class(vec![Item::Digit(false)], false), true),
            'D' => (Node::Class(vec![Item::Digit(true)], false), true),
            'w' => (Node::Class(vec![Item::Wordy(false)], false), true),
            'W' => (Node::Class(vec![Item::Wordy(true)], false), true),
            's' => (Node::Class(vec![Item::Space(false)], false), true),
            'S' => (Node::Class(vec![Item::Space(true)], false), true),
            '1'..='9' => {
                self.at -= 1;
                let start = self.at;
                let group = self.number().unwrap_or(0) as usize;
                if group > self.total {
                    self.at = start;
                    return Err("a regular expression with an escape written in octal".into());
                }
                (Node::Back(group), true)
            }
            'k' if self.looking("<") && (self.flags.unicode || self.named) => {
                self.at += 1;
                let name = self.name()?;
                // The group may be written after this: its place is found by its name.
                (Node::Back(usize::MAX - self.pending(name)), true)
            }
            other => {
                let unit = self.escaped(other, false)?;
                (self.letter(unit)?, true)
            }
        })
    }

    /// A name asked for before its group is read: kept, and given a place of its own.
    fn pending(&mut self, name: String) -> usize {
        self.asked.push(name);
        self.asked.len() - 1
    }

    fn class(&mut self) -> Result<Node, Refused> {
        let negated = self.eat('^');
        let mut items = Vec::new();
        loop {
            let Some(letter) = self.peek() else {
                return Err("a regular expression with a [ that is not closed".into());
            };
            if letter == ']' {
                self.at += 1;
                break;
            }
            let first = self.class_atom()?;
            // `a-z`: every letter from one to the other. Where either end is a kind of
            // letter, the `-` is one itself.
            if self.peek() == Some('-') && self.letters.get(self.at + 1).is_some_and(|next| *next != ']') {
                self.at += 1;
                let last = self.class_atom()?;
                match (first, last) {
                    (Item::Range(low, _), Item::Range(high, _)) => {
                        if low > high {
                            return Err("a regular expression with a range written backwards".into());
                        }
                        items.push(Item::Range(low, high));
                    }
                    _ if self.flags.unicode => {
                        return Err("a regular expression with a range to a kind of letter".into());
                    }
                    (first, last) => {
                        items.extend([first, Item::Range('-' as u32, '-' as u32), last]);
                    }
                }
            } else {
                items.push(first);
            }
        }
        if self.flags.ignore_case
            && items
                .iter()
                .any(|item| matches!(item, Item::Range(low, high) if *low > 0x7F || *high > 0x7F))
        {
            return Err("a regular expression that ignores the case of a letter past ASCII".into());
        }
        Ok(Node::Class(items, negated))
    }

    fn class_atom(&mut self) -> Result<Item, Refused> {
        let Some(letter) = self.peek() else {
            return Err("a regular expression with a [ that is not closed".into());
        };
        self.at += 1;
        if letter != '\\' {
            let unit = letter as u32;
            if unit > 0xFFFF && !self.flags.unicode {
                return Err("a regular expression with a letter past sixteen bits and no u flag".into());
            }
            return Ok(Item::Range(unit, unit));
        }
        let Some(escaped) = self.peek() else {
            return Err("a regular expression that ends on a \\".into());
        };
        self.at += 1;
        Ok(match escaped {
            'd' => Item::Digit(false),
            'D' => Item::Digit(true),
            'w' => Item::Wordy(false),
            'W' => Item::Wordy(true),
            's' => Item::Space(false),
            'S' => Item::Space(true),
            other => {
                let unit = self.escaped(other, true)?;
                Item::Range(unit, unit)
            }
        })
    }
}

/// The flags a text of them names: each once, of the ones followed.
pub fn flags(text: &str) -> Result<Flags, Refused> {
    let mut flags = Flags::default();
    for letter in text.chars() {
        let flag = match letter {
            'g' => &mut flags.global,
            'i' => &mut flags.ignore_case,
            'm' => &mut flags.multiline,
            's' => &mut flags.dot_all,
            'u' => &mut flags.unicode,
            'y' => &mut flags.sticky,
            'd' | 'v' => return Err(format!("a regular expression with the {letter} flag")),
            other => {
                return Err(format!(
                    "a regular expression with a flag that is none, {other}, which throws"
                ));
            }
        };
        if *flag {
            return Err("a regular expression with a flag written twice, which throws".into());
        }
        *flag = true;
    }
    if flags.ignore_case && flags.unicode {
        return Err("a regular expression that ignores case with the u flag".into());
    }
    Ok(flags)
}

impl Regex {
    /// A pattern and its flags, read: or why it is not one the engine matches.
    pub fn new(source: &str, written: &str) -> Result<Regex, Refused> {
        let flags = flags(written)?;
        let letters: Vec<char> = source.chars().collect();
        // How many groups keep what they match: `(` that is not escaped, not in a class,
        // and not followed by `?` unless that names it.
        let (mut total, mut named, mut in_class, mut at) = (0, false, false, 0);
        while at < letters.len() {
            match letters[at] {
                '\\' => at += 1,
                '[' => in_class = true,
                ']' => in_class = false,
                '(' if !in_class => {
                    let name = letters.get(at + 1) == Some(&'?')
                        && letters.get(at + 2) == Some(&'<')
                        && !matches!(letters.get(at + 3), Some('=' | '!'));
                    if letters.get(at + 1) != Some(&'?') || name {
                        total += 1;
                    }
                    named |= name;
                }
                _ => {}
            }
            at += 1;
        }
        let mut reader = Reader {
            letters: &letters,
            at: 0,
            flags,
            total,
            made: 0,
            names: Vec::new(),
            named,
            asked: Vec::new(),
        };
        let mut node = reader.alternatives()?;
        if reader.at != letters.len() {
            return Err("a regular expression with a ) that closes nothing".into());
        }
        // A group asked for by name is the one of that name, wherever it is written.
        let mut places = Vec::new();
        for name in &reader.asked {
            match reader.names.iter().find(|(held, _)| held == name) {
                Some((_, place)) => places.push(*place),
                None => return Err("a regular expression that asks for a group no group is named".into()),
            }
        }
        named_places(&mut node, &places);
        let order: String = "dgimsuvy"
            .chars()
            .filter(|letter| written.contains(*letter))
            .collect();
        Ok(Regex {
            source: Arc::from(source),
            flags,
            written: Arc::from(order),
            node,
            groups: reader.made,
            names: reader.names,
        })
    }

    /// The first match at or after a place: at that place alone where `sticky` is asked.
    /// Nothing where there is none, and an error where finding out takes too long.
    pub fn exec(&self, input: &[u16], from: usize, sticky: bool) -> Result<Option<Match>, Refused> {
        let mut start = from;
        let mut run = Run {
            input,
            flags: self.flags,
            steps: 0,
            depth: 0,
            over: false,
            groups: vec![None; self.groups + 1],
        };
        while start <= input.len() {
            run.groups.fill(None);
            let mut end = 0;
            let found = run.matches(&self.node, start, false, &mut |_, at| {
                end = at;
                true
            });
            if run.over {
                return Err("a regular expression that takes too long to match".into());
            }
            if found {
                return Ok(Some(Match {
                    start,
                    end,
                    groups: run.groups,
                }));
            }
            if sticky {
                break;
            }
            start = self.after(input, start);
        }
        Ok(None)
    }

    /// The place after one: past a whole letter where `u` is set.
    pub fn after(&self, input: &[u16], at: usize) -> usize {
        let pair = self.flags.unicode
            && input.get(at).is_some_and(|unit| (0xD800..0xDC00).contains(unit))
            && input
                .get(at + 1)
                .is_some_and(|unit| (0xDC00..0xE000).contains(unit));
        at + 1 + usize::from(pair)
    }
}

/// Give each group asked for by name the place its name has.
fn named_places(node: &mut Node, places: &[usize]) {
    match node {
        Node::Back(group) if *group > usize::MAX - places.len().max(1) && !places.is_empty() => {
            *group = places[usize::MAX - *group];
        }
        Node::Group(inner, _) | Node::Look { node: inner, .. } | Node::Repeat { node: inner, .. } => {
            named_places(inner, places);
        }
        Node::Seq(all) | Node::Alt(all) => all.iter_mut().for_each(|each| named_places(each, places)),
        _ => {}
    }
}

/// The most steps a match is tried for, and the deepest it goes: past either it is said
/// not to have been followed.
const STEPS: u64 = 2_000_000;
const DEPTH: usize = 3_000;

struct Run<'a> {
    input: &'a [u16],
    flags: Flags,
    steps: u64,
    depth: usize,
    /// Whether it gave up: it went on too long, or too deep.
    over: bool,
    groups: Vec<Option<(usize, usize)>>,
}

type Then<'k, 'a> = &'k mut dyn FnMut(&mut Run<'a>, usize) -> bool;

impl<'a> Run<'a> {
    /// The letter at a place, going on from it or back from it, and how many halves it is.
    fn letter(&self, at: usize, back: bool) -> Option<(u32, usize)> {
        let input = self.input;
        if back {
            let unit = u32::from(*input.get(at.checked_sub(1)?)?);
            if self.flags.unicode && (0xDC00..0xE000).contains(&unit) && at >= 2 {
                let high = u32::from(input[at - 2]);
                if (0xD800..0xDC00).contains(&high) {
                    return Some((0x10000 + ((high - 0xD800) << 10) + (unit - 0xDC00), 2));
                }
            }
            Some((unit, 1))
        } else {
            let unit = u32::from(*input.get(at)?);
            if self.flags.unicode
                && (0xD800..0xDC00).contains(&unit)
                && let Some(low) = input.get(at + 1).map(|low| u32::from(*low))
                && (0xDC00..0xE000).contains(&low)
            {
                return Some((0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00), 2));
            }
            Some((unit, 1))
        }
    }

    fn same(&self, left: u32, right: u32) -> bool {
        left == right || (self.flags.ignore_case && other_case(left) == Some(right))
    }

    fn within(&self, items: &[Item], negated: bool, unit: u32) -> bool {
        let holds = |unit: u32| {
            items.iter().any(|item| match item {
                Item::Range(low, high) => (*low..=*high).contains(&unit),
                Item::Digit(not) => (0x30..=0x39).contains(&unit) != *not,
                Item::Wordy(not) => wordy(unit) != *not,
                Item::Space(not) => space(unit) != *not,
            })
        };
        let found = holds(unit) || (self.flags.ignore_case && other_case(unit).is_some_and(holds));
        found != negated
    }

    /// Whether one thing that matches a single letter matches the one at a place: where
    /// it leaves off, where it does.
    fn single(&self, node: &Node, at: usize, back: bool) -> Option<usize> {
        let (unit, halves) = self.letter(at, back)?;
        let matched = match node {
            Node::Char(wanted) => self.same(*wanted, unit),
            Node::Any => self.flags.dot_all || !line_end(unit),
            Node::Class(items, negated) => self.within(items, *negated, unit),
            _ => return None,
        };
        matched.then(|| if back { at - halves } else { at + halves })
    }

    fn matches(&mut self, node: &Node, at: usize, back: bool, then: Then<'_, 'a>) -> bool {
        self.steps += 1;
        if self.over || self.steps >= STEPS || self.depth >= DEPTH {
            self.over = true;
            return false;
        }
        self.depth += 1;
        let found = self.matched(node, at, back, then);
        self.depth -= 1;
        found
    }

    fn matched(&mut self, node: &Node, at: usize, back: bool, then: Then<'_, 'a>) -> bool {
        let input = self.input;
        match node {
            Node::Empty => then(self, at),
            Node::Char(_) | Node::Any | Node::Class(..) => match self.single(node, at, back) {
                Some(next) => then(self, next),
                None => false,
            },
            Node::Start => {
                (at == 0 || (self.flags.multiline && line_end(u32::from(input[at - 1])))) && then(self, at)
            }
            Node::End => {
                (at == input.len() || (self.flags.multiline && line_end(u32::from(input[at]))))
                    && then(self, at)
            }
            Node::Word(negated) => {
                let before = at > 0 && wordy(u32::from(input[at - 1]));
                let after = at < input.len() && wordy(u32::from(input[at]));
                ((before != after) != *negated) && then(self, at)
            }
            Node::Group(inner, keeps) => {
                let keeps = *keeps;
                self.matches(inner, at, back, &mut |run, end| {
                    let Some(group) = keeps else { return then(run, end) };
                    let before = run.groups[group];
                    run.groups[group] = Some(if back { (end, at) } else { (at, end) });
                    then(run, end) || {
                        run.groups[group] = before;
                        false
                    }
                })
            }
            Node::Back(group) => {
                // A group that matched nothing is asked for as no letters at all.
                let Some((from, to)) = self.groups.get(*group).copied().flatten() else {
                    return then(self, at);
                };
                let length = to - from;
                let start = if back {
                    match at.checked_sub(length) {
                        Some(start) => start,
                        None => return false,
                    }
                } else {
                    at
                };
                if start + length > input.len() {
                    return false;
                }
                let same = (0..length)
                    .all(|by| self.same(u32::from(input[from + by]), u32::from(input[start + by])));
                same && then(self, if back { start } else { at + length })
            }
            Node::Look { node, ahead, negated } => {
                let before = self.groups.clone();
                let found = self.matches(node, at, !*ahead, &mut |_, _| true);
                if *negated {
                    self.groups = before;
                    !found && then(self, at)
                } else {
                    found
                        && (then(self, at) || {
                            self.groups = before;
                            false
                        })
                }
            }
            Node::Seq(all) => self.sequence(all, at, back, then),
            Node::Alt(all) => {
                for each in all {
                    if self.matches(each, at, back, &mut *then) {
                        return true;
                    }
                }
                false
            }
            Node::Repeat {
                node,
                min,
                max,
                greedy,
                from,
                to,
            } => {
                // What matches one letter is counted, not gone into: as many as there are,
                // and then one fewer at a time until what follows matches.
                if matches!(**node, Node::Char(_) | Node::Any | Node::Class(..)) {
                    let mut ends = vec![at];
                    while max.is_none_or(|max| (ends.len() as u32) <= max) {
                        match self.single(node, *ends.last().unwrap_or(&at), back) {
                            Some(next) => ends.push(next),
                            None => break,
                        }
                    }
                    if (ends.len() as u32) <= *min {
                        return false;
                    }
                    let tries = &ends[*min as usize..];
                    let order: Vec<usize> = if *greedy {
                        tries.iter().rev().copied().collect()
                    } else {
                        tries.to_vec()
                    };
                    for end in order {
                        if then(self, end) {
                            return true;
                        }
                    }
                    return false;
                }
                self.repeat(node, (*min, *max, *greedy), (*from, *to), 0, at, back, then)
            }
        }
    }

    fn sequence(&mut self, all: &[Node], at: usize, back: bool, then: Then<'_, 'a>) -> bool {
        let (next, rest) = match (all.split_first(), all.split_last()) {
            (Some((first, rest)), _) if !back => (first, rest),
            (_, Some((last, rest))) => (last, rest),
            _ => return then(self, at),
        };
        self.matches(next, at, back, &mut |run, end| {
            run.sequence(rest, end, back, then)
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn repeat(
        &mut self,
        node: &Node,
        (min, max, greedy): (u32, Option<u32>, bool),
        (from, to): (usize, usize),
        done: u32,
        at: usize,
        back: bool,
        then: Then<'_, 'a>,
    ) -> bool {
        let more = max.is_none_or(|max| done < max);
        let all = (min, max, greedy);
        if done < min {
            return self.again(node, all, (from, to), done, at, back, then);
        }
        if greedy {
            (more && self.again(node, all, (from, to), done, at, back, &mut *then)) || then(self, at)
        } else {
            then(self, at) || (more && self.again(node, all, (from, to), done, at, back, then))
        }
    }

    /// Once more: what its groups matched the time before is forgotten, and a time that
    /// matches nothing, past the fewest asked for, is not taken.
    #[allow(clippy::too_many_arguments)]
    fn again(
        &mut self,
        node: &Node,
        (min, max, greedy): (u32, Option<u32>, bool),
        (from, to): (usize, usize),
        done: u32,
        at: usize,
        back: bool,
        then: Then<'_, 'a>,
    ) -> bool {
        let before: Vec<_> = self.groups[from + 1..=to].to_vec();
        self.groups[from + 1..=to].fill(None);
        let found = self.matches(node, at, back, &mut |run, end| {
            if end == at && done >= min {
                return false;
            }
            run.repeat(
                node,
                (min, max, greedy),
                (from, to),
                done + 1,
                end,
                back,
                &mut *then,
            )
        });
        if !found {
            self.groups[from + 1..=to].copy_from_slice(&before);
        }
        found
    }
}
