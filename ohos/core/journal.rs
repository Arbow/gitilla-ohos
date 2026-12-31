use crate::{
    Request, linked, run, set_identity,
    undo::{self, Action, Journal, Move, Outcome},
};
use serde_json::{Value, json};
use std::path::Path;
type Result<T> = std::result::Result<T, String>;

pub fn dispatch(
    root: &Path,
    writable: bool,
    mut r: Request,
    next: &mut Option<String>,
) -> Result<Value> {
    let Some(session) = r.journal.take() else {
        return run(root, writable, r);
    };
    linked::common(root, &r.workspace_root)?;
    if r.op == "repository_undo_state" {
        if session.is_empty() {
            return Ok(json!(undo::UndoState::default()));
        }
        return Ok(json!(Journal::resume(&session)?.state(root)?));
    }
    if !writable {
        return run(root, false, r);
    }
    let journal = Journal::resume(&session)?;
    let result = record(&journal, root, r);
    *next = Some(journal.export()?);
    result
}
fn record(j: &Journal, p: &Path, r: Request) -> Result<Value> {
    use Move::*;
    let action = match r.op.as_str() {
        "repository_undo" if matches!(r.direction.as_str(), "undo" | "redo") => {
            if !r.email.is_empty() {
                set_identity(&r)?
            }
            return Ok(json!(j.apply(
                p,
                r.direction == "undo",
                r.step,
                r.confirm
            )?));
        }
        "repository_reword" => Action::new("reword", &r.summary, Soft),
        "repository_squash" => Action::new("squash", &r.summary, Soft),
        "stash_remove_file" => Action::new("stash-edit", &r.id, Soft).detail(&r.file),
        "compose" => Action::new("commit", "拆分提交", Soft),
        "commit" => Action::new("commit", &r.summary, Soft),
        "amend" => Action::new("amend", &r.summary, Soft),
        "undo_commit" => Action::new("reset", "HEAD~1", Soft).detail("soft"),
        "branch_create" => Action::new("branch-create", &r.branch, Checkout),
        "branch_checkout" => Action::new("branch-create", &r.target, Checkout),
        "branch_switch" => Action::new("checkout", &r.branch, Checkout),
        "checkout_detached" => Action::new("checkout", &r.id, Checkout),
        "branch_rename" => Action::new("branch-rename", &r.target, Checkout),
        "branch_delete" | "delete_locals" => Action::new("branch-delete", &r.branch, Checkout),
        "tag_create" => Action::new("tag", &r.target, Checkout),
        "tag_delete" => Action::new("tag-delete", &r.target, Checkout),
        "stash_save" => Action::stash(&r.summary, (!r.paths.is_empty()).then(|| r.paths.clone())),
        "stash_drop" => Action::new("stash-drop", &r.id, Soft),
        "pull" => {
            let act = Action::new("pull", format!("{}/{}", r.remote, r.target), Keep);
            return j.record(
                p,
                act,
                || run(p, true, r),
                |v| {
                    if v["pendingPull"] == true {
                        Outcome::Pending
                    } else {
                        Outcome::Done
                    }
                },
            );
        }
        "merge_ff" => Action::new("merge", &r.target, Keep),
        "reset" if r.confirm => {
            if !r.email.is_empty() {
                set_identity(&r)?
            }
            let saved = if r.target == "hard" {
                undo::save_local_changes(p)?
            } else {
                None
            };
            Action::new(
                "reset",
                &r.id,
                match r.target.as_str() {
                    "soft" => Soft,
                    "mixed" => Mixed,
                    _ => Keep,
                },
            )
            .detail(&r.target)
            .saved(saved)
        }
        "discard" => {
            let paths = r.paths.clone();
            let data = run(p, true, r)?;
            return j.record(
                p,
                Action::discard_files(paths, data.as_str().map(str::to_owned)),
                || Ok(data),
                |_| Outcome::Done,
            );
        }
        "repository_commit_operation" if r.action != "status" => {
            let start = matches!(r.action.as_str(), "start" | "no-ff" | "fast-forward");
            let abort = r.action == "abort";
            let kind = match r.kind.as_str() {
                "merge" => "merge",
                "rebase" => "rebase",
                "revert" => "revert",
                _ => "cherry-pick",
            };
            let act = Action::new(
                kind,
                r.onto.clone().unwrap_or_else(|| r.ids.join(", ")),
                Keep,
            )
            .detail(&r.action);
            return j.record(
                p,
                act,
                || run(p, true, r),
                |v| match (v["active"].as_bool() == Some(true), start) {
                    (true, true) => Outcome::Pending,
                    (true, false) => Outcome::Ignore,
                    (false, true) => Outcome::Done,
                    (false, false) => Outcome::Settled { aborted: abort },
                },
            );
        }
        _ => return run(p, true, r),
    };
    j.record(p, action, || run(p, true, r), |_| Outcome::Done)
}
