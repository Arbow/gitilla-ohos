// Management queries run only when the user opens the corresponding menu.
use crate::{Request, repository::ensure_idle, set_identity, staging, sync::*};
use serde_json::{Value, json};
use std::path::Path;
pub const WRITES: &[&str] = &[
    "delete_locals",
    "undo_commit",
    "branch_rename",
    "branch_delete",
    "branch_track",
    "branch_checkout",
    "remote_branch_delete",
    "remote_rename",
    "tag_create",
    "tag_delete",
    "tag_push",
    "tag_remote_delete",
    "checkout_detached",
    "undo_discard",
];
#[derive(serde::Deserialize)]
pub struct Selected {
    name: String,
    id: String,
}

fn local_selection(p: &Path, selected: &[Selected]) -> Result<Vec<String>, String> {
    if selected.is_empty() || selected.len() > 32 {
        return Err("每次请选择 1 至 32 个本地分支".into());
    }
    let checkouts = read(p, &["worktree", "list", "--porcelain", "-z"])?;
    let mut entries = Vec::new();
    for branch in selected {
        check_branch(p, &branch.name)?;
        let key = format!("local:{}", branch.name);
        let reference = format!("refs/heads/{}", branch.name);
        if entries.contains(&key)
            || checkouts
                .split('\0')
                .any(|v| v.strip_prefix("branch ") == Some(&reference))
        {
            return Err("不能删除重复选择或正被工作树使用的分支".into());
        }
        if read(p, &["rev-parse", "--verify", &reference])? != branch.id {
            return Err("分支已更新，请重新预览".into());
        }
        entries.push(key);
    }
    Ok(entries)
}

pub fn run(p: &Path, r: &Request) -> Result<Value, String> {
    let b = r.branch.as_str();
    let t = r.target.as_str();
    let n = r.remote.as_str();
    let cmd = |args: &[&str]| read(p, args);
    let expect = |reference: &str| -> Result<(), String> {
        if r.id.is_empty() || cmd(&["rev-parse", "--verify", reference])? != r.id {
            return Err("引用已改变，请刷新后重试".into());
        }
        Ok(())
    };
    if WRITES.contains(&r.op.as_str()) {
        ensure_idle(p)?
    }
    if r.op.starts_with("branch_") || r.op == "remote_branch_delete" {
        check_branch(p, b)?
    }
    if r.op.starts_with("tag_") {
        check_branch(p, t)?
    }
    let local = format!("refs/heads/{b}");
    let tag = format!("refs/tags/{t}");
    let tracked = format!("refs/remotes/{n}/{b}");
    let remote = || -> Result<String, String> {
        if !name(n) {
            return Err("无效远程名称".into());
        }
        Ok(urls(p, n)?.1)
    };
    match r.op.as_str() {
        "references" => {
            let raw = cmd(&[
                "for-each-ref",
                "--format=%(refname)%09%(objectname)%09%(upstream:short)%09%(symref)",
                "refs/heads",
                "refs/tags",
                "refs/remotes",
            ])?;
            let refs: Vec<_> = raw
                .lines()
                .filter_map(|s| {
                    let mut a = s.split('\t');
                    let key = a.next()?;
                    let id = a.next()?;
                    let upstream = a.next().unwrap_or("");
                    if !a.next().unwrap_or("").is_empty() {
                        return None;
                    }
                    let (kind, name) = key.strip_prefix("refs/")?.split_once('/')?;
                    Some(json!({"kind":kind,"name":name,"id":id,"upstream":upstream}))
                })
                .collect();
            return Ok(json!(refs));
        }
        "head_message" => {
            let text = cmd(&["log", "-1", "--format=%H%x00%s%x00%b", "--"])?;
            let mut parts = text.splitn(3, '\0');
            return Ok(
                json!({"id":parts.next(),"summary":parts.next(),"description":parts.next()}),
            );
        }
        "deletion_preview" => {
            let entries = local_selection(p, &r.branches)?;
            let losses = crate::branches::preview_branch_deletion(p, &entries)?;
            // A shared commit may be lost by the group even when no one branch owns it.
            let mut args = vec!["rev-list".to_string(), "--count".to_string()];
            args.extend(r.branches.iter().map(|x| x.id.clone()));
            args.push("--not".into());
            args.extend(r.branches.iter().map(|x| format!("--exclude={}", x.name)));
            args.extend([
                "--branches".into(),
                "--remotes".into(),
                "--tags".into(),
                "HEAD".into(),
            ]);
            let total = cmd(&args.iter().map(String::as_str).collect::<Vec<_>>())?;
            return Ok(
                json!({"losses":losses,"total":total,"head":cmd(&["rev-parse","--verify","HEAD"])?}),
            );
        }
        "delete_locals" if r.confirm => {
            let entries = local_selection(p, &r.branches)?;
            expect("HEAD")?;
            crate::branches::delete_branches(p, &entries, r.force, true)?;
        }
        "undo_commit" if r.confirm => {
            expect("HEAD")?;
            if head(p)? != b || b.is_empty() {
                return Err("当前分支已更新".into());
            }
            crate::branches::update_branch(p, "undo-commit", "commit", &r.id, "")?;
        }
        "branch_loss" => {
            expect(&local)?;
            return Ok(json!(cmd(&[
                "rev-list",
                "--count",
                &format!("HEAD..{local}")
            ])?));
        }
        "branch_delete" => {
            expect(&local)?;
            if !r.confirm || head(p)? == b {
                return Err("无法删除当前分支或未经确认的分支".into());
            }
            crate::branches::delete_branches(p, &[format!("local:{b}")], r.force, true)?;
        }
        "branch_rename" => {
            expect(&local)?;
            check_branch(p, t)?;
            cmd(&["branch", "-m", "--", b, t])?;
        }
        "branch_track" => {
            expect(&local)?;
            if t.is_empty() {
                cmd(&["branch", "--unset-upstream", "--", b])?;
            } else {
                check_branch(p, t)?;
                cmd(&[
                    "branch",
                    &format!("--set-upstream-to=refs/remotes/{t}"),
                    "--",
                    b,
                ])?;
            }
        }
        "branch_checkout" => {
            clean(p)?;
            check_branch(p, t)?;
            if !name(n) {
                return Err("无效远程名称".into());
            }
            expect(&tracked)?;
            cmd(&[
                "checkout",
                "--no-overwrite-ignore",
                "--track",
                "-b",
                t,
                &tracked,
                "--",
            ])?;
        }
        "remote_rename" => {
            if !name(n) || !name(t) {
                return Err("无效远程名称".into());
            }
            cmd(&["remote", "rename", n, t])?;
        }
        "remote_branch_delete" if r.confirm => {
            let push = remote()?;
            expect(&tracked)?;
            network(p, r, &push, &format!(":refs/heads/{b}"), true)?;
            cmd(&["update-ref", "-d", &tracked, &r.id])?;
        }
        "tag_details" => {
            expect(&tag)?;
            return Ok(json!(cmd(&[
                "for-each-ref",
                "--count=1",
                "--format=%(contents)",
                &tag
            ])?));
        }
        "tag_create" if !r.id.is_empty() => {
            if r.summary.trim().is_empty() {
                cmd(&["tag", "--", t, &r.id])?;
            } else {
                set_identity(r)?;
                cmd(&["tag", "-a", "-m", &r.summary, "--", t, &r.id])?;
            }
        }
        "tag_delete" if r.confirm => {
            expect(&tag)?;
            cmd(&["update-ref", "-d", &tag, &r.id])?;
        }
        "tag_push" | "tag_remote_delete" if r.confirm => {
            let push = remote()?;
            expect(&tag)?;
            let spec = if r.op == "tag_push" {
                format!("{tag}:{tag}")
            } else {
                format!(":{tag}")
            };
            network(p, r, &push, &spec, true)?;
        }
        "checkout_detached" if !r.id.is_empty() => {
            clean(p)?;
            cmd(&["checkout", "--no-overwrite-ignore", "--detach", &r.id, "--"])?;
        }
        "undo_discard" if !r.id.is_empty() => staging::restore_discarded_files(p, &r.id)?,
        _ => return Err("操作未确认或目标不可用".into()),
    }
    Ok(json!(true))
}
