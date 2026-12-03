# dsh-env-guard · 环境自愈守卫

> [GitHub](https://github.com/xiaoqclub/dsh-env-guard) · Issues: https://github.com/xiaoqclub/dsh-env-guard/issues · License: MIT (© trong)

面向 DeepSeek Harness（`dsh`）容器部署的环境自愈插件。

镜像会被整体替换（Watchtower、`docker pull`、重新部署）：profile 目录通常在挂载卷上能保留，但其余东西不一定——改过的宿主文件恢复成镜像原件、`.npmrc` 被重置、写进可写层的 JSON 配置消失，而一次中断的 `pnpm` 甚至会把插件包目录删掉却仍留在 `package.json` 里（就是「包不可用」）。本插件在每次宿主启动时执行一遍声明式自愈，把这些东西补回去，并保持幂等、原子写入、改动前先备份。

## 安装

```sh
dsh plugin --profile web add dsh-env-guard       # 从 registry 安装
# 或本地源码目录：
dsh plugin --profile web add file:/path/to/dsh-env-guard
```

再把 bundle 加入 profile（插件管理页，或 profile `package.json` 的 `dsh.profile.bundles`）。bundle 的 patch 会插入一个 loader 条目（`id: env-guard`），自愈在模块加载时先跑一遍（早于 cordis 组装插件树），`apply()` 里再跑一遍。首次安装后重启一次宿主（非托管插件不会热加载）。

## 零配置

默认 preset 为 `docker`，就是为这种部署形态准备的；所有规则都是可选的：目标不存在时只报 `skipped`，所以对普通 npm 部署或其他系统同样安全。

| 规则 id | 类型 | 恢复内容 |
|---|---|---|
| `appboot-root-include-fallback` | `file-patch` | `dsh-app-boot` 的 root-include 回退补丁（否则 profile 重载报 *profile reload requires the root Include entry*，表现为「设置无法保存」） |
| `npm-registry-mirror` | `ensure-lines` | `~/.npmrc` 与 `<profile>/.npmrc` 中的 `registry=…` |
| `billion-context-admin-relay` | `json-set` | `security.adminRelay: true`（bili 面板远程访问依赖） |
| `pnpm-override-pin` | 让 `pnpm.overrides[x]` 始终等于当前运行的宿主版本 |
| `pnpm-runtime` | 保持某个**主版本线**（默认 9.x）的 pnpm 装在 `/usr/local/lib/node_modules/pnpm` 并重指 `/usr/local/bin/pnpm`，9.x 的补丁/小版本自动跟随，同时给 profile 写 `packageManager`；更新的主版本只报告不自动采用（跨大版本会整目录重装） |
| `dep-version-check` | 检查每个依赖版本是否真在源上（GitHub-only 的版本会让下一次 install 删库后失败），只报告不改动 |
| `plugin-package-integrity` | `dep-integrity` | `<profile>/node_modules` 下的插件包目录：`file:` 依赖从本地源目录拷回，registry 依赖按 `package-lock.json` 的 `resolved` 地址拉取解包，`file:` 依赖内容漂移自动同步 |
| `profile-manifest-valid` | `json-validate` | `<profile>/package.json` 损坏时隔离成 `.corrupt-<ts>` 并从 `.envguard.bak` 恢复 |
| `billion-context-json-valid` | `json-validate` | 同上，针对 `billion-context.json` |
| `stale-lock-cleanup` | `clean-stale-locks` | 宿主崩溃留下的 `profiles/*/package.json.lock`（死 pid 才删；活 pid 不动）——否则每次保存设置都 2 秒超时回滚 |
| `temp-file-cleanup` | `tmp-cleanup` | 原子写被打断留下的 `.*.envguard-<pid>.tmp`（超过 10 分钟的） |
| `volume-writable` | `dir-check` | 检查 profile 卷仍可写（镜像更新后 uid/gid 漂移会 EACCES） |
| `disk-space` | `disk-check` | 磁盘剩余空间/inode 低于阈值时告警（ENOSPC 会让所有写入失败） |

不需要时设 `preset: none`，完全自定义规则。每条规则在任何情况下都不可能把环境弄坏：目标不存在报 `skipped`、锚点不符报 `anchor-missing` 且不写、写入前先备份、写入原子化。遇到没预见到的情况，先看 [docs/SCENARIOS.zh.md](docs/SCENARIOS.zh.md) 的「症状 → 根因 → 处理」全目录。

## 配置

在 `<profile>/cordis.patch.yml` 中覆盖任意键（loader 对 `config` 是整体替换，不深合并）：

```yaml
- id: env-guard
  name: 'dsh-env-guard'
  config:
    preset: docker          # docker | none
    dryRun: false           # true = 只报告不写入
    log: true               # 每轮追加一行到 $DSH_HOME/env-guard/env-guard.log
    registry: https://registry.npmmirror.com
    rules:                  # 追加在 preset 之后的规则
      - id: my-patch
        kind: file-patch
        file: ${HOME}/some/file.js
        match: 'old line'
        replace: 'new line'
        marker: 'new line'
        optional: true
```

### 规则类型

- **`file-patch`**：`files`（数组，取第一个可读的）或 `file`，配 `match` / `replace` / `marker`。幂等：已含 `marker` 报 `ok`；找不到 `match` 报 `anchor-missing` 且不写（上游代码变样了，交给人看）。`backup: false` 可关备份。
- **`file-write`**：`file`、`content`，内容不同才整体重写。
- **`ensure-lines`**：`files`、`lines: [...]`，只补缺失行，保留文件其余内容；`createFile: false` 不创建文件。
- **`json-set`**：`file`、`path`（数组或点号串）、`value`，只改一个键，其他键原样保留；`createFile: false` 只处理已存在的文件。
- **`dep-integrity`**：`root: profile`（自动探测）或路径，另有 `repairFileDeps`、`repairRegistryDeps`、`syncFileDeps`、`allowPnpmFallback`、`registry`。除非显式 `allowPnpmFallback: true` 且其他策略都失败，不会调用 `pnpm`。
- **`path-check`**：`path`、`expect: exists|absent`，只报告。
- **`file-restore`**：`file`（或 `files`）、可选 `from`；文件缺失时从 `.envguard.bak`（或 `from`）复制回来。已存在则 `ok` 不动。
- **`json-validate`**：`file`、`onInvalid: error|restore-backup`；JSON 解析失败时隔离成 `.corrupt-<ts>`，再按需从备份恢复。
- **`clean-stale-locks`**：`files`（支持 glob）；内容为 pid 且进程不存在 → 删；非 pid 内容超过 `maxAgeMs`（默认 10 分钟）→ 删。
- **`tmp-cleanup`**：`dirs`（支持 glob）、`olderThanMs`（默认 10 分钟）；只删 `.<name>.envguard-<pid>.tmp`。
- **`disk-check`**：`path`、`minFreeMB`（默认 512）、`minFreeInodesPct`（默认 5）；不足时 `warn`（`optional: false` 则 `error`）。
- **`dir-check`**：`path`、`create`（默认 true）；检查目录存在且可写（W_OK）。

### 状态与日志

- `$DSH_HOME/env-guard/status.json`：最近一次报告（逐条动作、备份路径、`ok`、`diagnostics` 环境体检：磁盘、DSH_HOME 可写性、Node 版本、关键环境变量、pnpm 版本、更新源可达性、**DSH 安装树（/opt/dsh 或 /usr/local）**、**docker.sock 与 docker CLI**）。关闭体检设 `diagnostics: false`。
- `$DSH_HOME/env-guard/env-guard.log`：每轮一行的追加日志。

独立运行（可放进 cron 或健康检查）：

```sh
node node_modules/dsh-env-guard/bin/cli.js --preset docker --dry-run --json
```

## 设计要点

- **零依赖、无构建**：`Config` 是手写的 [Standard Schema](https://standardschema.dev) 校验器，任何 registry 都能装，Node ≥ 18.17 直接跑。
- **先备份**：每个被改写的文件都有 `<file>.envguard.bak`（首份备份保持原始态，之后的带时间戳）。
- **原子写入**：同目录 tmp + rename，崩溃不会留下半截文件。
- **不阻断启动**：自愈错误只进日志和 `status.json`，不让 fiber 失败。
- **锚点纪律**：`file-patch` 不瞎猜，上游行变了就报 `anchor-missing`，绝不盲写。

## 发布

```sh
npm pack          # 检查内容
npm publish       # 然后 dsh plugin --profile web add dsh-env-guard
```

版本兼容通过 `engines.dsh`（`>=0.2.1-rc.1 <0.3.0`）声明；运行时升级后同步更新该范围。

## 许可

MIT © trong

## 救援脚本（守卫自己被删时）

守卫本体在 `<profile>/node_modules` 里，目录被清空时它自己也一起没了。
`scripts/env-guard-rescue.sh` 只依赖 shell 与 node：固定 pnpm、写 `.npmrc` 链接方式、跑
`pnpm install`、从 `local/` 恢复 `file:` 插件，最后交给守卫继续。

```sh
sh scripts/env-guard-rescue.sh /root/.dsh/profiles/web
```
