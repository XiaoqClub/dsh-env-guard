# dsh-env-guard — 详细说明

## 为什么需要它

在容器里跑、并且有自动更新（Watchtower 或同类）的 DSH 部署有两类状态：

- **卷状态**：`$DSH_HOME`（profile、`node_modules`、凭据）。容器重建后仍在，所有需要持久化的配置都应该放这里。
- **镜像与可写层状态**：烤进镜像的文件，以及运行时写在镜像自有路径下的东西（`/root/.npmrc`、`/root/.config/...`、全局 `node_modules`）。换镜像时全部丢失。

本插件要恢复的每一项，都曾经以这种方式丢过：宿主文件被打回原件、镜像源被重置、JSON 配置消失，最糟的是包管理器中断导致插件包目录被删、而清单还引用着它。

## 一轮自愈做什么

1. 展开路径里的 `~`、`${HOME}`、`${DSH_HOME}`。
2. 按顺序执行规则：`file-patch`、`file-write`、`file-restore`、`ensure-lines`、`json-set`、`json-validate`、`clean-stale-locks`、`tmp-cleanup`、`disk-check`、`dir-check`、`dep-integrity`、`path-check`；随后做环境体检并写入 `diagnostics`。
3. 记录每条规则的动作：`ok`（无需处理）、`patched`、`written`、`set`、`repaired`、`synced-from-local`、`skipped`/`anchor-missing`（可选规则、目标不存在或代码形状变了）、`error`、`repair-incomplete`。
4. 写 `$DSH_HOME/env-guard/status.json`，并向 `env-guard.log` 追加一行。

`dryRun: true` 只做 1–3 步、报 `would-*` 动作，不写任何东西——用来预演一次重启会改什么。

## `dep-integrity` 的修复顺序

刻意绕开 pnpm：

1. **是否存在**：`node_modules/<name>/package.json` 是文件即存在。
2. **`file:` 依赖**：用本地源目录整目录拷回（`fs.cpSync`），并通过比较 `lib/index.js` 保持同步。
3. **registry 依赖**：读 `package-lock.json` → `packages["node_modules/<name>"].resolved`，把 npmjs 主机换成配置的镜像，用内置 `fetch` 下载 tarball、校验 gzip 魔数、`tar --strip-components=1` 解包。
4. **兜底**：仅当 `allowPnpmFallback: true` 时才跑 `pnpm install --prefer-offline`，并报告退出码与仍缺失的包名。

为什么不直接跑 `pnpm install`？实测它会因为不可解析的 peer 范围（一个只有 prerelease 的依赖范围就够）整体报错；在 hoisted `nodeLinker` 下还可能不重建被删掉的 `file:` 依赖目录。lockfile 里的 `resolved` 地址是精确的，永远可用。

## 安全

- 备份：`<file>.envguard.bak`（首份保持原始态，之后带时间戳）。
- 原子写入：同目录临时文件 + `rename`。
- `file-patch` 找不到 `match` 锚点就不写。
- 覆盖不到的故障（症状→根因→处理）见 [SCENARIOS.zh.md](SCENARIOS.zh.md)。
- 自愈过程不抛错；失败只报告，绝不致命。
