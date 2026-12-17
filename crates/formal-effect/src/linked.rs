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
        let said = z3_sys::Z3_eval_smtlib2_string(context, script.as_ptr());
        let said = (!said.is_null()).then(|| CStr::from_ptr(said).to_string_lossy().into_owned());
        z3_sys::Z3_del_context(context);
        said
    }
}
