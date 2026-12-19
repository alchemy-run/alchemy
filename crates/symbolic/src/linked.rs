//! The solver, built into this program.
//!
//! Built with `--features linked`, the program carries z3 and needs none installed: a
//! script is read by the solver here, and what it says is what `z3 -in` would have.

use std::ffi::{CStr, CString};

/// What the solver says of a script. Each script is read in a solver of its own, so one
/// leaves nothing behind for the next, and two can be read at once.
pub fn eval(script: &str) -> Option<String> {
    let script = CString::new(script).ok()?;
    // What is made here is let go of here, and nothing made is used after it is.
    unsafe {
        let config = z3_sys::Z3_mk_config()?;
        let context = z3_sys::Z3_mk_context(config);
        z3_sys::Z3_del_config(config);
        let context = context?;
        // Left alone, the solver ends the whole program at the first line of a script it
        // cannot read. `z3 -in` says `(error …)` for that line and reads on, and so does
        // this: what it could not answer is then not answered, and nothing more.
        z3_sys::Z3_set_error_handler(context, Some(carry_on));
        let said = z3_sys::Z3_eval_smtlib2_string(context, script.as_ptr());
        let said = (!said.is_null()).then(|| CStr::from_ptr(said).to_string_lossy().into_owned());
        z3_sys::Z3_del_context(context);
        said
    }
}

/// What the solver calls where it cannot read something: nothing is done, so it reads on.
unsafe extern "C" fn carry_on(_: z3_sys::Z3_context, _: z3_sys::Z3_error_code) {}

#[cfg(test)]
mod tests {
    #[test]
    fn a_line_the_solver_cannot_read_is_an_error_said_and_the_rest_is_answered() {
        let said = super::eval(
            "(declare-const a Int)\n(push)\n(assert (> b 0))\n(check-sat)\n(pop)\n\
             (assert (> a 0))\n(check-sat)\n(assert (< a 0))\n(check-sat)\n",
        )
        .expect("the solver answers");
        let lines: Vec<&str> = said.lines().collect();
        assert!(lines[0].starts_with("(error "), "{said}");
        assert_eq!(&lines[1..], ["sat", "sat", "unsat"], "{said}");
    }
}
