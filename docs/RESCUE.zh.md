# 救援：守卫跑不起来时如何重建 profile

守卫本身是一个插件，从 `<profile>/node_modules/dsh-env-guard` 加载。一次安装把
`node_modules` 清空，守卫随之消失——修复工具就躺在被弄坏的东西里面。
`scripts/env-guard-rescue.sh` 用来打断这个死循环，只依赖 `sh` 与 `node`。

```sh
sh scripts/env-guard-rescue.sh /root/.dsh/profiles/web
```

按顺序做五件事：

1. **pnpm** — 若 `<prefix>/lib/node_modules/pnpm` 缺失或版本不对（`ENVGUARD_PNPM`，默认
   `9.15.9`），从镜像（`ENVGUARD_REGISTRY`，默认 npmmirror）下载 `pnpm-<v>.tgz` 解包，并把
   `<prefix>/bin/pnpm` 重指过去。这一步用来抵消 `corepack enable` 把 pnpm 换成新大版本。
2. **`.npmrc`** — 补齐本布局必须的几行：`registry=<镜像>`、`node-linker=hoisted`、
   `auto-install-peers=false`、`strict-peer-dependencies=false`。
3. **安装** — `pnpm install --prefer-offline --config.confirmModulesPurge=false`。目录已经坏
   了，没有可保留的东西，所以直接免掉交互确认。
4. **`file:` 插件** — 对 `local/*/` 里每个 `node_modules/<name>` 已缺失的包从源目录拷回
   （pnpm 在整目录重装后不一定会重建 `file:` 链接）。
5. **交接** — 执行 `node node_modules/dsh-env-guard/bin/cli.js`，让其余规则生效（app-boot
   补丁、npmrc 镜像、billion-context 中继、依赖完整性、pnpm 版本、依赖版本检查）。守卫仍
   缺失时先从 `local/dsh-env-guard` 拷一份。

实测演练（本仓库自身环境）：`rm -rf node_modules` → 脚本 → **3.7 秒**，197 个 hoisted
条目，守卫 `ok=true`。

## 什么时候用

- 插件页所有插件都显示「包不可用」，`node_modules` 看起来是空的。
- `pnpm -v` 报出一个你没装过的版本（corepack 拉了新大版本）。
- `pnpm install` 在非交互环境下卡在 `The modules directory … will be removed and
  reinstalled from scratch. Proceed?`。

## 它刻意不做的事

- 不改你的依赖**版本**（那是 manifest 的事）。
- 不装 `package.json` + lockfile 以外的包。
- 不删除 `<profile>` 与 pnpm 安装前缀之外的数据或配置。
