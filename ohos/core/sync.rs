use crate::{
    Request,
    repository::{ensure_idle, git},
};
use serde_json::{Value, json};
use std::{
    ffi::{CString, c_char},
    io::Write,
    path::Path,
};
type Result<T> = std::result::Result<T, String>;
unsafe extern "C" {
    fn transfer(
        root: *const c_char,
        ca: *const c_char,
        url: *const c_char,
        user: *const c_char,
        token: *const c_char,
        spec: *const c_char,
        push: i32,
        job: *const c_char,
        depth: i32,
        key: *const c_char,
        pin: *const u8,
        observed: *mut u8,
        recursive: i32,
        origin_len: usize,
        lease: *const c_char,
        prune: i32,
    ) -> i32;
}
pub(super) fn read(p: &Path, args: &[&str]) -> Result<String> {
    let result = git(p, args)?;
    if !result.status.success() {
        return Err("Git 操作失败，请检查分支、仓库状态或目录权限".into());
    }
    Ok(String::from_utf8_lossy(&result.stdout).trim_end().into())
}
fn config(p: &Path, key: &str) -> Result<String> {
    let out = git(p, &["config", "--local", "--get-all", key])?;
    if out.status.code() == Some(1) {
        return Ok(String::new());
    }
    if !out.status.success() {
        return Err("读取配置失败".into());
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim_end().into())
}
pub(super) fn head(p: &Path) -> Result<String> {
    read(p, &["branch", "--show-current"])
}
fn ssh_origin(url: &str) -> Option<usize> {
    let scheme = url.starts_with("ssh://");
    let (authority, path) = url
        .strip_prefix("ssh://")
        .unwrap_or(url)
        .split_once(if scheme { '/' } else { ':' })?;
    let (user, server) = authority.split_once('@')?;
    let host = if let Some((h, port)) = server.split_once(':') {
        if port.parse::<u16>().ok()? == 0 {
            return None;
        }
        h
    } else {
        server
    };
    if !name(user)
        || !name(host)
        || path.is_empty()
        || path.starts_with('-')
        || !path
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/_.-~+".contains(&b))
    {
        return None;
    }
    Some(url.len() - path.len())
}
fn endpoint(url: &str) -> bool {
    if ssh_origin(url).is_some() {
        return true;
    }
    if url.chars().any(|c| c.is_control() || c.is_whitespace())
        || url.contains(['@', '?', '#', '\\'])
    {
        return false;
    }
    if option_env!("GITILLA_BUNDLED_GIT").is_none()
        && std::env::var_os("GITILLA_TEST_FILES").is_some()
        && url.starts_with("file:///")
    {
        return true;
    }
    let Some((host, path)) = url.strip_prefix("https://").and_then(|u| u.split_once('/')) else {
        return false;
    };
    !host.is_empty()
        && !path.is_empty()
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-:".contains(&b))
}
pub(super) fn name(n: &str) -> bool {
    !n.is_empty()
        && n.len() <= 128
        && !n.starts_with(['-', '.'])
        && !n.contains("..")
        && n.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}
pub(super) fn check_branch(p: &Path, b: &str) -> Result<()> {
    if b.is_empty()
        || b.starts_with('-')
        || b == "HEAD"
        || !git(p, &["check-ref-format", &format!("refs/heads/{b}")])?
            .status
            .success()
    {
        return Err("分支名称无效".into());
    }
    Ok(())
}
pub(super) fn clean(p: &Path) -> Result<()> {
    ensure_idle(p)?;
    if !read(p, &["status", "--porcelain", "--untracked-files=normal"])?.is_empty() {
        return Err("请先提交或移走工作区改动，再执行此操作".into());
    }
    Ok(())
}
pub(super) fn urls(p: &Path, n: &str) -> Result<(String, String)> {
    let url = config(p, &format!("remote.{n}.url"))?;
    let push = config(p, &format!("remote.{n}.pushurl"))?;
    Ok((url.clone(), if push.is_empty() { url } else { push }))
}
fn info(p: &Path) -> Result<Value> {
    let branch = head(p)?;
    let mut remotes = vec![];
    for n in read(p, &["remote"])?.lines().filter(|s| name(s)) {
        let (url, push) = urls(p, n)?;
        // Never put URLs with embedded credentials in the UI or error strings.
        remotes.push(json!({"name":n,"url":endpoint(&url).then_some(&url),"push":endpoint(&push).then_some(&push),"separate":push!=url}));
    }
    let locals = read(
        p,
        &[
            "for-each-ref",
            "--format=%(refname:lstrip=2)",
            "refs/heads/",
        ],
    )?;
    let mut upstream = String::new();
    let mut counts = vec![];
    if !branch.is_empty() {
        let upstream_ref = read(
            p,
            &[
                "for-each-ref",
                "--format=%(upstream)",
                &format!("refs/heads/{branch}"),
            ],
        )?;
        upstream = upstream_ref
            .strip_prefix("refs/remotes/")
            .unwrap_or("")
            .to_owned();
        if !upstream.is_empty() {
            if let Ok(s) = read(
                p,
                &["rev-list", "--left-right", "--count", "HEAD...@{upstream}"],
            ) {
                counts = s
                    .split_whitespace()
                    .map(str::to_owned)
                    .collect::<Vec<String>>()
            }
        }
    }
    Ok(
        json!({"branch":branch,"branches":locals.lines().collect::<Vec<_>>(),"remotes":remotes,"upstream":upstream,"counts":counts}),
    )
}
pub(super) fn create(parent: &Path, job: &Path, r: &Request) -> Result<Value> {
    let name = &r.folder;
    if !parent.is_absolute()
        || !parent.symlink_metadata().is_ok_and(|m| m.is_dir())
        || parent.join(".git").symlink_metadata().is_ok()
    {
        return Err("请选择仓库外的工作区".into());
    }
    if name.is_empty()
        || name.trim() != name
        || name.starts_with('.')
        || name.contains(['/', '\\'])
        || name.chars().any(char::is_control)
        || name == "node_modules"
    {
        return Err("请输入工作区内的新文件夹名称".into());
    }
    if r.op == "init" {
        crate::trust_destination(&parent.join(name))?;
        crate::init::init_repository(parent, name, &r.branch)?;
    } else {
        if !r.branch.is_empty() {
            check_branch(parent, &r.branch)?;
        }
        if !(0..=1_000_000).contains(&r.depth) {
            return Err("克隆深度无效".into());
        }
        let dst = parent.join(name);
        std::fs::create_dir(&dst).map_err(|_| "目标目录已存在或不可写")?;
        if let Err(err) = do_network(&dst, r, &r.url, &r.branch, false, Some(job)) {
            // Only remove an empty directory we just reserved.
            let _ = std::fs::remove_dir(&dst);
            return Err(err);
        }
    }
    Ok(json!(name))
}
pub(super) fn network(p: &Path, r: &Request, url: &str, spec: &str, push: bool) -> Result<()> {
    do_network(p, r, url, spec, push, None)
}
fn do_network(
    p: &Path,
    r: &Request,
    url: &str,
    spec: &str,
    push: bool,
    job: Option<&Path>,
) -> Result<()> {
    if !endpoint(url) || r.url != url {
        return Err("请确认远程地址。支持 SSH 或不含密码的 HTTPS 地址".into());
    }
    use base64::{Engine, engine::general_purpose::STANDARD_NO_PAD};
    let ssh = ssh_origin(url);
    let origin_len = ssh.unwrap_or_else(|| url[8..].find('/').unwrap_or(0) + 9);
    let key = CString::new(r.ssh_key.as_str()).map_err(|_| "无效密钥")?;
    let mut observed = [0u8; 32];
    let pin = if ssh.is_some() && !r.fingerprint.is_empty() {
        let value = r.fingerprint.trim().trim_start_matches("SHA256:");
        let bytes = STANDARD_NO_PAD
            .decode(value)
            .map_err(|_| "无效 SHA256 指纹")?;
        if bytes.len() != 32 {
            return Err("无效 SHA256 指纹".into());
        }
        Some(bytes)
    } else {
        None
    };
    if ssh.is_none() && !r.proxy.is_empty() {
        let valid = r
            .proxy
            .strip_prefix("http://")
            .and_then(|p| p.split_once(':'))
            .is_some_and(|(host, port)| {
                !host.is_empty()
                    && host
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
                    && port.parse::<u16>().is_ok_and(|p| p > 0)
            });
        if !valid {
            return Err("HTTP 代理格式应为 http://主机:端口".into());
        }
        // One request per process. Never persist a proxy in repository config.
        unsafe {
            std::env::set_var("https_proxy", &r.proxy);
            std::env::set_var("HTTPS_PROXY", &r.proxy);
        }
    }
    // libgit2 requires the pack directory even for a loose-only repository.
    // Never follow a redirected objects directory outside the selected root.
    if job.is_none() {
        let objects = crate::linked::common(p, &r.workspace_root)?.join("objects");
        let pack = objects.join("pack");
        if !objects.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            return Err("仓库对象目录不可用".into());
        }
        if !push && !pack.try_exists().map_err(|_| "无法访问仓库对象目录")? {
            std::fs::create_dir(&pack).map_err(|_| "无法创建仓库 pack 目录")?;
        }
        if pack.symlink_metadata().is_ok_and(|m| !m.is_dir()) {
            return Err("仓库 pack 目录不可用".into());
        }
    }
    let job = CString::new(job.and_then(Path::to_str).unwrap_or("")).map_err(|_| "无效任务")?;
    let mut ca = tempfile::NamedTempFile::new().map_err(|_| "无法创建证书文件")?;
    ca.write_all(include_bytes!(env!("GITILLA_CA")))
        .map_err(|_| "无法写入证书")?;
    let user = if r.username.trim().is_empty() {
        "git"
    } else {
        r.username.trim()
    };
    let [root, cert, uri, user, token, refs] = [
        p.to_str().unwrap_or(""),
        ca.path().to_str().unwrap_or(""),
        url,
        user,
        r.token.as_str(),
        spec,
    ]
    .map(CString::new);
    let (Ok(root), Ok(cert), Ok(uri), Ok(user), Ok(token), Ok(refs)) =
        (root, cert, uri, user, token, refs)
    else {
        return Err("参数无效".into());
    };
    let lease = CString::new(if r.op == "push" && r.force {
        r.lease.as_str()
    } else {
        ""
    })
    .map_err(|_| "无效租约")?;
    // All strings remain alive until this synchronous call returns.
    let rc = unsafe {
        transfer(
            root.as_ptr(),
            cert.as_ptr(),
            uri.as_ptr(),
            user.as_ptr(),
            token.as_ptr(),
            refs.as_ptr(),
            push as i32,
            job.as_ptr(),
            r.depth,
            if ssh.is_some() {
                key.as_ptr()
            } else {
                std::ptr::null()
            },
            pin.as_ref().map_or(std::ptr::null(), |x| x.as_ptr()),
            observed.as_mut_ptr(),
            r.recursive as i32,
            origin_len,
            lease.as_ptr(),
            (r.prune && r.op == "fetch") as i32,
        )
    };
    match rc {
        0 => Ok(()),
        -105 => Err(format!(
            "SSH 服务器指纹未确认或不匹配。请向管理员核实后填写 SHA256:{}",
            STANDARD_NO_PAD.encode(observed)
        )),
        -106 => Err("主仓库已克隆，子模块未全部检出。请检查同源地址、权限与递归限制。".into()),
        -101 if ssh.is_some() => Err("SSH 密钥认证失败，请检查用户名、私钥格式与口令".into()),
        -107 => Err("远程分支已更新，已停止覆盖。请重新抓取并检查。".into()),
        -104 => Err("克隆已取消".into()),
        -101 => Err("远端需要认证或认证失败，请填写用户名与访问令牌".into()),
        -102 => Err("远端拒绝推送，请先抓取并检查分支保护和提交历史".into()),
        -103 => Err("远端 HTTPS 证书校验失败".into()),
        _ => Err(format!(
            "远程操作失败（{rc}），请检查网络、仓库地址和访问权限"
        )),
    }
}
// A clean porcelain status omits ignored files. Guard path, ancestor and
// directory collisions before integrating a fetched tree (including rebase).
fn protect_ignored(p: &Path, tip: &str) -> Result<()> {
    use std::collections::BTreeSet;
    let failure = "无法检查忽略文件，已停止整合";
    let ignored = git(
        p,
        &[
            "ls-files",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
            "-z",
        ],
    )?;
    if !ignored.status.success() {
        return Err(failure.into());
    }
    if ignored.stdout.is_empty() {
        return Ok(());
    }
    let paths: BTreeSet<&[u8]> = ignored
        .stdout
        .split(|b| *b == 0)
        .filter(|s| !s.is_empty())
        .map(|s| s.strip_suffix(b"/").unwrap_or(s))
        .collect();
    let changes = git(
        p,
        &[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--name-only",
            "--no-renames",
            "-z",
            "HEAD",
            tip,
            "--",
        ],
    )?;
    if !changes.status.success() {
        return Err(failure.into());
    }
    for path in changes.stdout.split(|b| *b == 0).filter(|s| !s.is_empty()) {
        let mut prefix = path.to_vec();
        prefix.push(b'/');
        if paths.contains(path)
            || path
                .iter()
                .enumerate()
                .any(|(i, b)| *b == b'/' && paths.contains(&path[..i]))
            || paths
                .range(prefix.as_slice()..)
                .next()
                .is_some_and(|s| s.starts_with(&prefix))
        {
            return Err(app_error!(
                "merge.error.ignoredFiles",
                path = String::from_utf8_lossy(path)
            ));
        }
    }
    Ok(())
}
fn fast_forward(p: &Path, tracking: &str) -> Result<Value> {
    let tip = read(p, &["rev-parse", "--verify", &tracking])?;
    if git(p, &["merge-base", "--is-ancestor", &tip, "HEAD"])?
        .status
        .success()
    {
        return Ok(json!(true));
    }
    if !git(p, &["merge-base", "--is-ancestor", "HEAD", &tip])?
        .status
        .success()
    {
        return Err("分支已分叉，无法快进，工作区未改动".into());
    }
    protect_ignored(p, &tip)?;
    read(
        p,
        &[
            "merge",
            "--ff-only",
            "--no-edit",
            "--no-overwrite-ignore",
            &tip,
        ],
    )?;
    Ok(json!(true))
}
pub(super) fn run(p: &Path, r: &Request) -> Result<Value> {
    let op = r.op.as_str();
    let n = r.remote.as_str();
    if op == "identity" {
        return Ok(json!({"name":config(p,"user.name")?,"email":config(p,"user.email")?}));
    }
    if op == "workflow_tip" {
        clean(p)?;
        return Ok(json!(read(p, &["rev-parse", "--verify", "HEAD"])?));
    }
    if op == "sync_info" {
        return info(p);
    }
    if op == "branch_create" || op == "branch_switch" {
        check_branch(p, &r.branch)?;
        clean(p)?;
        if op == "branch_create" {
            let start = if r.id.is_empty() { "HEAD" } else { &r.id };
            read(
                p,
                &[
                    "checkout",
                    "--no-overwrite-ignore",
                    "-b",
                    &r.branch,
                    start,
                    "--",
                ],
            )?;
        } else {
            read(
                p,
                &[
                    "checkout",
                    "--no-overwrite-ignore",
                    "--no-guess",
                    &r.branch,
                    "--",
                ],
            )?;
        }
        return Ok(json!(true));
    }
    if op == "merge_ff" {
        clean(p)?;
        check_branch(p, &r.target)?;
        if r.branch.is_empty() || head(p)? != r.branch {
            return Err("请先切换到本地分支".into());
        }
        return fast_forward(p, &format!("refs/heads/{}", r.target));
    }
    if !name(n) {
        return Err("远程名称无效".into());
    }
    let exists = read(p, &["remote"])?.lines().any(|v| v == n);
    if op == "remote_add" {
        if exists || !endpoint(&r.url) {
            return Err("请使用未占用的远程名称及SSH 或无密码 HTTPS 地址".into());
        }
        read(p, &["remote", "add", n, &r.url])?;
        return Ok(json!(true));
    }
    if !exists {
        return Err("未找到所选远程，请刷新".into());
    }
    if op == "remote_remove" {
        read(p, &["remote", "remove", n])?;
        return Ok(json!(true));
    }
    if op == "remote_edit" {
        if !endpoint(&r.url) {
            return Err("请使用SSH 或无密码 HTTPS 地址".into());
        }
        read(p, &["remote", "set-url", n, &r.url])?;
        return Ok(json!(true));
    }
    let (url, push) = urls(p, n)?;
    if op == "fetch" {
        network(
            p,
            r,
            &url,
            &format!("+refs/heads/*:refs/remotes/{n}/*"),
            false,
        )?;
        return Ok(json!(true));
    }
    let b = head(p)?;
    check_branch(p, &b)?;
    if b != r.branch {
        return Err("当前分支已改变，请刷新".into());
    }
    let target = if r.target.is_empty() { &b } else { &r.target };
    check_branch(p, target)?;
    let tracking = format!("refs/remotes/{n}/{target}");
    let remote_ref = format!("refs/heads/{target}");
    let local = format!("refs/heads/{b}");
    if op == "lease_info" {
        if push != url {
            return Err("独立推送地址不支持使用抓取地址的租约".into());
        }
        return Ok(json!(
            read(p, &["rev-parse", "--verify", &tracking]).map_err(|_| "请先抓取目标分支")?
        ));
    }
    if op == "pull" {
        if r.auto_stash {
            ensure_idle(p)?
        } else {
            clean(p)?
        }
        if !r.email.is_empty() {
            crate::set_identity(r)?
        }
        network(p, r, &url, &format!("+{remote_ref}:{tracking}"), false)?;
        if head(p)? != b {
            return Err("分支已改变，已停止拉取".into());
        }
        if r.action.is_empty() && !r.auto_stash {
            return fast_forward(p, &tracking);
        }
        let tip = read(p, &["rev-parse", "--verify", &tracking])?;
        protect_ignored(p, &tip)?;
        let mut args = match r.action.as_str() {
            "merge" => vec!["merge", "--ff", "--no-edit"],
            "rebase" => vec!["rebase", "--no-update-refs"],
            "" | "ff-only" => vec!["merge", "--ff-only", "--no-edit"],
            _ => return Err("未知拉取策略".into()),
        };
        if r.action != "rebase" {
            args.push("--no-overwrite-ignore");
        }
        args.push(if r.auto_stash {
            "--autostash"
        } else {
            "--no-autostash"
        });
        args.push(&tip);
        let result = git(p, &args)?;
        let conflicts = !read(p, &["ls-files", "-u"])?.is_empty();
        if conflicts || !result.status.success() {
            let state = crate::sequencer::read_state(p)?;
            if matches!(state.kind.as_deref(), Some("merge" | "rebase")) {
                return Ok(
                    json!({"pendingPull":true, "message":"拉取尚未完成，请处理冲突后继续或中止操作"}),
                );
            }
            // An autostash can fail to apply after integration has finished.
            // There is no sequencer to continue or abort in this case.
            if conflicts {
                return Ok(json!("拉取已完成，恢复本地改动时发生冲突，请检查贮藏列表"));
            }
        }
        if !result.status.success() {
            return Err("抓取完成，整合未完成，请检查分叉或仓库状态".into());
        }
        return Ok(json!(true));
    } else if op == "push" {
        ensure_idle(p)?;
        let old = read(p, &["rev-parse", "--verify", &local])?;
        let plus = if r.force {
            if !r.confirm
                || url != push
                || r.lease.len() != 40
                || !r.lease.bytes().all(|c| c.is_ascii_hexdigit())
                || read(p, &["rev-parse", "--verify", &tracking])? != r.lease
            {
                return Err("请重新抓取并确认目标分支".into());
            }
            "+"
        } else {
            ""
        };
        network(p, r, &push, &format!("{plus}{local}:{remote_ref}"), true)?;
        if push == url {
            let reference = read(p, &["rev-parse", "--verify", &tracking])
                .unwrap_or_else(|_| "0".repeat(old.len()));
            if (r.force && reference == r.lease)
                || reference == "0".repeat(old.len())
                || git(p, &["merge-base", "--is-ancestor", &reference, &old])?
                    .status
                    .success()
            {
                read(p, &["update-ref", &tracking, &old, &reference])
                    .map_err(|_| "推送已成功，本地跟踪引用更新失败，请重新抓取")?;
            }
            if r.track {
                read(
                    p,
                    &["branch", "--set-upstream-to", &format!("{n}/{target}"), &b],
                )
                .map_err(|_| "推送已成功，设置上游分支失败")?;
            }
        }
    } else {
        return Err("不支持的操作".into());
    }
    Ok(json!(true))
}
