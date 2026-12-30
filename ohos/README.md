# Gitilla 鸿蒙版

从 Gitilla 0.12.0（b05b3ce）移植的鸿蒙 PC 本机试用版。目标为 HarmonyOS 7、API 26、arm64 电脑。保留上游 React 提交图和 Rust 仓库逻辑，使用 ArkTS、ArkWeb 和 N-API 替代 Tauri 宿主。HAP 内置 Rust 工作进程及 Git 2.56.0，运行时无需另外开终端。开发设备上的验收使用调试签名。

## 使用

首次启动会调起系统目录选择器。选择含 .git 目录的仓库，或者直接选择上级工作区。只扫描直接子目录。可以从侧栏重新打开其他工作区。应用保存最近一次工作区的读写授权，重启会先恢复授权，失效时重新选择。未申请全盘访问和网络权限。

- 在侧栏筛选仓库，点击提交查看详情和文件差异。使用 Ctrl+F 搜索提交，图表底部可加载更多。首批 200 条，之后每次增加 500 条。
- 首次确认工作区后可以直接暂存、取消暂存和提交。旧版仅保存了读取授权，升级后需重新确认一次。只打开可信的仓库。Git 会使用仓库自己的配置，依赖外部工具的钩子、过滤器和签名可能失败。
- 姓名与邮箱仅作为本次提交身份，并在提交成功后保存在应用内供下次填写。应用不写入全局 Git 配置。
- 目前覆盖普通本地仓库。尚未适配远程同步与凭据管理、终端、分支写操作、冲突解决、文件编辑、链接工作树和上游的全部菜单。部分提交图控件仍使用英文。支持 .git 文件夹，未支持 .git 指针文件或裸库。仅建议在已备份的可信仓库使用。

## 实现与验证

- Rust 入口是 core/main.rs，桌面仓库代码通过相对路径引入。使用固定签名路径执行 Git。每次只处理一条结构化请求。宿主独立提供授权目录。测量工具禁止变更请求。查询时禁用钩子，关闭 Git 可选锁、懒获取和自动维护。操作在独立进程与 N-API 异步工作队列中执行。
- 提交历史与工作区变更并发加载。一次性读取引用，只有存在 refs/stash 时才直接读取该引用的 reflog。避免 git stash list 间接查找名为 git 的程序。分页扩大时仍按上游逻辑重读当前页。超大仓库及网络盘需另测。
- 开发机使用 HarmonyBrew 的 Node 26、Rust 1.99、Git、patchelf、Python 3，DevEco Command Line Tools 26.0.0.201 与 hdc。先在仓库根目录执行 npm ci --ignore-scripts，再在 ohos 目录运行下列命令。使用本机支持的 Rolldown，跳过缺少鸿蒙二进制的 Lightning CSS 压缩，类型检查使用独立 TypeScript 6.0.3 的 JS 编译器和 web/tsconfig.json。

```bash
cargo build --locked --release --manifest-path core/Cargo.toml
TMPDIR=/tmp GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 cargo test --locked --manifest-path core/Cargo.toml
node tools/access.mjs
python3 tools/smoke.py
# 对指定的可信仓库进行只读测量
python3 tools/bench.py /path/to/trusted/repository
bash tools/build.sh
```

如需签名，构建前设置 SIGN_CONFIG 为项目外的本机 DevEco 签名配置路径，PROFILE 为匹配 org.local.gitilla.port 的调试 Profile 绝对路径。构建成功后执行 bash tools/verify.sh，再执行 bash tools/install.sh。签名材料应放在项目外。公开发行前应按上游 BRANDING.md 处理名称和标识，并补齐所捆绑 Git 及各项原生依赖的许可证、通知和相应源码等分发材料。

## 本机测试记录

2026-12-30，HPR-W72。以下为从选中仓库到提交图就绪后两次动画帧回调的单次计时，不包含系统冷启动或首次授权。测试值会随缓存和系统负载变化。

| 仓库 | 首次显示提交图 |
| --- | ---: |
| mygo | 494 ms |
| wails | 493 ms |
| paseo | 348 ms |
| oh-my-harness（有 stash，修复后） | 361 ms |

mygo 在并发测试期间另一次测得 710 ms。测试前后对比 HEAD、引用、索引和工作区状态。写入操作使用独立测试仓库。用户存储与 /tmp 的硬链接和权限位行为不同，上游扩展测试中涉及硬链接的文件创建和两项权限保持检查在用户存储失败，首版未开放对应的文件编辑与冲突处理功能。原版 npm test 的 Linux 安装脚本测试不识别 HarmonyOS，鸿蒙版直接通过 HAP 安装。
