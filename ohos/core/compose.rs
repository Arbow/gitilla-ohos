// Work only on the staged snapshot. Build the proposed history in a private
// index, then advance the current branch once, guarded by its original tip.
use crate::{
    Request,
    repository::{ensure_idle, git_command},
    sync::read,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
pub struct Group {
    summary: String,
    files: Vec<String>,
}

struct Index(PathBuf);
impl Drop for Index {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
impl Index {
    fn run(&self, p: &Path, args: &[&str]) -> Result<String, String> {
        let out = git_command(p)
            .args(args)
            .env("GIT_INDEX_FILE", self.0.join("index"))
            .output()
            .map_err(|_| "无法创建临时索引")?;
        if !out.status.success() {
            return Err("临时索引操作失败，分支未更新".into());
        }
        Ok(String::from_utf8_lossy(&out.stdout).trim().into())
    }
}
fn snapshot(p: &Path) -> Result<(String, String, String), String> {
    ensure_idle(p)?;
    let reference = read(p, &["symbolic-ref", "-q", "HEAD"])?;
    if !reference.starts_with("refs/heads/") {
        return Err("请切换到本地分支".into());
    }
    Ok((
        reference,
        read(p, &["rev-parse", "--verify", "HEAD"])?,
        read(p, &["write-tree"])?,
    ))
}
pub fn run(p: &Path, r: &Request) -> Result<Value, String> {
    if r.op == "ai_context" && !r.id.is_empty() {
        let body = read(
            p,
            &[
                "show",
                "--stat",
                "--patch",
                "--no-ext-diff",
                "--no-textconv",
                "--format=%B",
                &r.id,
            ],
        )?;
        return Ok(json!({"text":body.chars().take(24000).collect::<String>(),"files":[]}));
    }
    if r.op == "ai_context" && r.action == "message" {
        let body = read(p, &["diff", "--cached", "--no-ext-diff", "--no-textconv"])?;
        if body.is_empty() {
            return Err("请先暂存改动".into());
        }
        return Ok(json!({"text":body.chars().take(24000).collect::<String>(),"files":[]}));
    }
    let (reference, head, tree) = snapshot(p)?;
    let output = crate::repository::git(
        p,
        &["diff", "--no-renames", "--name-only", "-z", &head, &tree],
    )
    .map_err(|_| "无法获取文件列表")?;
    if !output.status.success() {
        return Err("读取暂存文件失败".into());
    }
    let raw = String::from_utf8(output.stdout).map_err(|_| "仅支持 UTF-8 文件名")?;
    let files: Vec<_> = raw.split_terminator('\0').collect();
    if files.is_empty() || files.len() > 100 {
        return Err("请选择 1 至 100 个暂存文件".into());
    }
    if r.op == "ai_context" {
        let diff = read(
            p,
            &[
                "diff",
                "--no-renames",
                "--no-ext-diff",
                "--no-textconv",
                &head,
                &tree,
            ],
        )?;
        return Ok(
            json!({"branch":reference,"head":head,"tree":tree,"files":files,"text":diff.chars().take(24000).collect::<String>()}),
        );
    }
    if !r.confirm || r.expected_head != head || r.expected_branch != reference || r.target != tree {
        return Err("分支或暂存内容已改变，请重新生成方案".into());
    }
    crate::set_identity(r)?;
    let mut left: HashSet<&str> = files.into_iter().collect();
    for g in &r.groups {
        if g.files.is_empty()
            || g.summary.trim().is_empty()
            || g.summary.contains(['\r', '\n', '\0'])
            || g.summary.len() > 1024
            || g.files.iter().any(|f| !left.remove(f.as_str()))
        {
            return Err("请检查提交标题、重复或未知文件".into());
        }
    }
    if !left.is_empty() {
        return Err("仍有文件尚未分配".into());
    }
    let dir = std::env::temp_dir().join(format!(
        "gitilla-compose-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    use std::os::unix::fs::DirBuilderExt;
    fs::DirBuilder::new()
        .mode(0o700)
        .create(&dir)
        .map_err(|_| "无法创建私有目录")?;
    let idx = Index(dir);
    let mut parent = head.clone();
    let mut built = read(p, &["rev-parse", "HEAD^{tree}"])?;
    idx.run(p, &["read-tree", &head])?;
    for group in &r.groups {
        let source = format!("--source={tree}");
        let mut args = vec!["--literal-pathspecs", "restore", "--staged", &source, "--"];
        args.extend(group.files.iter().map(String::as_str));
        idx.run(p, &args)?;
        let next = idx.run(p, &["write-tree"])?;
        if next == built {
            return Err("分组未产生有效改动".into());
        }
        parent = read(
            p,
            &[
                "commit-tree",
                &next,
                "-p",
                &parent,
                "-m",
                group.summary.trim(),
            ],
        )?;
        built = next;
    }
    if built != tree || snapshot(p)? != (reference.clone(), head.clone(), tree) {
        return Err("暂存内容变化，分支未更新".into());
    }
    read(
        p,
        &[
            "update-ref",
            "-m",
            "Gitilla: split staged files",
            &reference,
            &parent,
            &head,
        ],
    )?;
    Ok(json!(parent))
}
