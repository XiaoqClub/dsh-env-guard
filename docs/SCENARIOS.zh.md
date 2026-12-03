# 故障场景全目录（Symptom → Cause → Fix）

按「症状」查：每条给出根因、插件是否自动处理、以及无法自动处理时的手动步骤。
标注 ✅ 表示 `docker` preset 默认规则覆盖，🟡 表示需要你在配置里加一条规则，⚠️ 表示只能诊断、需要人工处置。

## A. 镜像/可写层被更新覆盖

| # | 症状 | 根因 | 处理 |
|---|---|---|---|
| A1 | 更新后「设置无法保存」，日志 `profile reload requires the root Include entry`，`cordis.patch.yml` 被回滚 | 镜像里的 `dsh-app-boot` 被打回原版，缺少 root-include 回退 | ✅ `appboot-root-include-fallback`（`file-patch`，找不到锚点会拒绝盲写） |
| A2 | `npm install` 挂在 `registry.npmjs.org`，几十秒超时 | 可写层 `/root/.npmrc` 镜像源被重置 | ✅ `npm-registry-mirror`（`ensure-lines`，主机级+profile 级双写） |
| A3 | bili 面板远程访问报「运行在回环地址 / adminRelay」 | `~/.config/billion-context/billion-context.json` 的 `security.adminRelay` 随可写层丢失 | ✅ `billion-context-admin-relay`（`json-set`，只改一个键，其他键逐字节保留） |
| A4 | 其他插件写在可写层的 JSON 配置丢失 | 同上，通用问题 | 🟡 加一条 `json-set`：`file` + `path` + `value`（`createFile: false` 只改已存在文件） |
| A5 | 更新后某个宿主文件被改回原版（自定义补丁类） | 镜像层覆盖 | 🟡 加 `file-patch`：`files` 候选 + `match/replace/marker`；上游改了就报 `anchor-missing` 不会写坏 |

## B. 插件包 / 依赖树

| # | 症状 | 根因 | 处理 |
|---|---|---|---|
| B1 | 插件页「包不可用 / 未运行」，`cannot resolve profile bundle`，`node_modules` 里目录没了但 `package.json` 还在 | pnpm 中断/挂死时删了 bundle 本体 | ✅ `plugin-package-integrity`：`file:` 依赖从本地源拷回；registry 依赖按 `package-lock.json` 的 `resolved` 拉 tarball 解包 |
| B2 | 更新后 `node_modules` 整个消失（卷被重建/挂载错） | 卷丢失 | ✅ 同上：会先报 `(node_modules) missing-dir`，然后按 lockfile 逐个恢复；没有 lockfile 时只能 `pnpm install`（见 B3） |
| B3 | 恢复时报 `(package-lock.json) missing` | lockfile 也丢了，无法确定版本 | ⚠️ 手动 `dsh plugin --profile web install`（会联网按 `package.json` 解析）；或从备份恢复 lockfile |
| B4 | `pnpm install` 整体报错 `ERR_PNPM_NO_MATCHING_VERSION ...`（范围只有 prerelease） | 上游 peer/依赖范围在镜像源上无匹配稳定版 | ✅ 守卫绕开 pnpm 用 tarball；手工时用 `--prefer-offline` 或直接 `npm pack` 安装 |
| B5 | `spawn pnpm ENOENT` | PATH 里没有 pnpm（新镜像工具链变了） | ⚠️ 诊断记录；手工 `corepack enable pnpm` 或换 pnpm 路径 |
| B6 | 插件版本不兼容，装不上/不启用，提示 `engines.dsh` | DSH 运行时版本超出插件声明范围 | ⚠️ 只能诊断。升级插件或按 `dsh` 文档用精确版本豁免（有风险） |
| B7 | 插件前端页面白屏 / 客户端 bundle 缺失 | 客户端产物在 `node_modules/<pkg>` 下被裁掉 | 🟡 用 `file-restore` 从备份恢复整个包目录；或重装该插件 |

## C. 崩溃残留 / 锁 / 临时文件

| # | 症状 | 根因 | 处理 |
|---|---|---|---|
| C1 | 保存设置总是等 2 秒然后回滚；`<profile>/package.json.lock` 存在 | 宿主崩溃/被 kill，锁文件里的 pid 已死，没人释放 | ✅ `stale-lock-cleanup`（读 pid，进程不存在就删；活 pid 绝不碰） |
| C2 | 目录里有一堆 `.<name>.envguard-<pid>.tmp` 或半截文件 | 原子写进行中被 kill | ✅ `temp-file-cleanup`（只删超过 10 分钟的） |
| C3 | 上次崩溃留下孤儿 pnpm 进程占着锁/网络 | 进程没退出 | ⚠️ 诊断记录；手工 `ps` + `kill`（守卫不主动杀进程） |

## D. 卷与环境

| # | 症状 | 根因 | 处理 |
|---|---|---|---|
| D1 | 一切写入报 `EACCES` / `EROFS` | 镜像更新后 uid/gid 变了，卷属主不对 | ✅ `volume-writable` 会报 `warn/error`；⚠️ 修复需要宿主层 `chown`（守卫不越权改权限） |
| D2 | 写入随机失败，日志 `ENOSPC` / `no space left on device` | 磁盘或 inode 耗尽（常见：pnpm store、旧镜像层） | ✅ `disk-space` 报 `warn/error`；手工 `docker system prune`、清 pnpm store |
| D3 | 自定义 `DSH_HOME` 后守卫找不到目录 | 路径不在默认位置 | 🟡 所有路径支持 `${DSH_HOME:}` / `${HOME}` / `~`；显式给 `dep-integrity.root` |
| D4 | 多 profile（web / desktop / sdk）中只有某个坏 | 只修了默认 path | 🟡 把规则 `files` 写成 glob：`${DSH_HOME:}/profiles/*/...`（内置锁清理已这么写） |
| D5 | 时钟漂移导致 TLS 校验失败 / 日志时间错乱 | 容器时间不同步 | ⚠️ 诊断记录 `env`/`node-version`；需宿主层 NTP |

## E. 配置 / 清单损坏

| # | 症状 | 根因 | 处理 |
|---|---|---|---|
| E1 | `<profile>/package.json` 坏了（JSON 解析失败），启动直接挂 | 崩溃/断电写了半截 | ✅ `profile-manifest-valid`：损坏就隔离成 `.corrupt-<ts>`，用 `.envguard.bak` 恢复（备份是上一次守卫写过时留下的）|
| E2 | `billion-context.json` 坏了 | 同上 | ✅ `billion-context-json-valid`（隔离+恢复） |
| E3 | `cordis.patch.yml` YAML 解析失败，启动报错 | 手工编辑写坏 / 崩溃 | 🟡 守卫不内置 YAML 解析（零依赖原则）。手工：`cp cordis.patch.yml.envguard.bak cordis.patch.yml` 或删掉最后一段改动后重启 |
| E4 | profile `bundles` 列表里出现重复 id，或禁用的插件被重新启用 | 多次手工编辑/升级 | ⚠️ 只报告，不自动改（改错会丢你的选择）|

## G. 更新与检查
| # | 症状 | 根因 | 处理 |
|---|---|---|---|
| G1 | 「检查更新」页整页红：`npm: fetch failed: github: Client network socket disconnected…`，红点 0.2.2-rc.5 → ? | 更新源（registry.npmjs.org / github.com）走透明代理时 TLS 握手被掐断，网络抖动；不是配置或插件故障 | ✅ 守卫 `diagnostics` 里的 `update-sources` 每轮探测三个源并记入 `status.json`，可区分「网络抖动」与「配置坏」。缓解：稍后重试；「默认下载源」选 npm（npm 源读取 `.npmrc`，守卫已保证其指向镜像） |

| G2 | 装/升级插件报 `ERR_PNPM_NO_MATCHING_VERSION @deepseek-ai/dsh-client-locale@>=0.2.2 <0.3.0-0`，随后 `node_modules` 里包被删（「包不可用」） | 某插件声明了稳定版 `>=0.2.2`，而源上只有 `0.2.2-rc.x` 预发布 | ✅ preset 规则 `pnpm-client-locale-override`（kind `pnpm-override-pin`）把 `pnpm.overrides["@deepseek-ai/dsh-client-locale"]` **对齐当前运行的宿主版本**：宿主是预发布版则固定为该版本，宿主是稳定版则删除该 override——升级宿主后自动跟随，不会留下过期的 pin。实测装/升级 0.8–2.5 秒完成 |
| G3 | `pnpm -v` 突然变成新的大版本（如 12.x），随后插件全部「包不可用」、`node_modules` 几乎空了 | 有东西跑了 `corepack enable`／把 `/usr/local/bin/pnpm` 改成 corepack shim。新 pnpm 裁剪逻辑不同，发现 `.modules.yaml` 不匹配就要求「整目录删除重装」，安装一失败就什么都不剩 | ✅ preset 规则 `pnpm-version-pin`（kind `pnpm-runtime`）从镜像重装固定版本 pnpm（9.15.9）、重指 bin 并写 `packageManager`；`scripts/env-guard-rescue.sh` 几秒重建整棵树 |
| G4 | 更新器提示了一个源上根本没有的版本（例如把 `dsh-skill-mcp-panel@2.3.16` 写进清单，而 npm 最高只有 `2.3.12`），下一次安装删完 `node_modules` 就失败 | GitHub-only 的版本被钉进 `package.json`：pnpm 重新解析→找不到该版本→目录已被删 | ✅ preset 规则 `dependency-version-check`（kind `dep-version-check`）在安装前报出该包名与版本；处置=改钉回源上存在的版本，或让更新器排除该插件 |
| G5 | `node_modules` 空了，守卫插件自身也不在，没有任何东西能自愈 | 鸡生蛋：修复工具就在坏掉的树里面 | ✅ `scripts/env-guard-rescue.sh`（独立脚本，仅需 sh + node）：固定 pnpm、写 `.npmrc` 设置、安装、恢复 `file:` 插件，再交给守卫。必须有 `node-linker=hoisted`——pnpm 9 默认 isolated，插件会解析不到 `zod`/`yaml` |

## F. 无法自动修复时怎么查

1. 看最近一轮报告：`cat $DSH_HOME/env-guard/status.json`（逐条 `action`、备份路径）。
2. 看历史：`tail -50 $DSH_HOME/env-guard/env-guard.log`。
3. 预演一次：`node <pkg>/bin/cli.js --preset docker --dry-run --json`（不写任何东西，报 `would-*`）。
4. 回滚某个被改的文件：`cp <file>.envguard.bak <file>`（首份备份永远是原始态，后续备份带时间戳）。
5. 守卫本身没加载（插件被删/未启用）：先确认 `<profile>/node_modules/dsh-env-guard/lib/index.js` 存在；重启宿主一次；仍不行就 `dsh plugin --profile web add file:<仓库路径>` 重装。
6. 报告里的 `action: "error"` 就是需要人工的那几条——其他项已被自动处理。
