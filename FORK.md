# nyaasuki/for-web 分支改动说明

这是 [stoatchat/for-web](https://github.com/stoatchat/for-web) 的自用 fork，只服务于自建实例（chat2.nyaasuki.com）和自己的桌面客户端，**不向上游提交 PR**。

## 分支约定

和 `nyaasuki/stoatchat` 一致：

| 分支 | 用途 |
| --- | --- |
| `main` | 只用来同步上游，内容始终与 `stoatchat/for-web` 的 `main` 一致，**不放自己的改动** |
| `custom` | 我们自己的版本：上游 + 下面列出的改动。所有改动都提 PR 到这里，镜像从这里构建 |
| `claude/*`、`feat/*` 等 | 临时开发分支，合并进 `custom` 后可以删除 |

`main` 上有规则集「protect main」：禁止强制推送和删除（同步上游是快进，不受影响）。`custom` 不设限制。

开 PR 时注意：GitHub 网页上在 fork 里新建 PR，base 默认会指向上游 `stoatchat/for-web`，要手动改成 `nyaasuki/for-web` 的 `custom`。

## 相比上游的改动

（这些改动最初在已删除的旧仓库 `nyaasuki/stoat-for-web` 里以 PR 合入，提交历史都保留在 `custom` 里。）

| 改动 | 说明 |
| --- | --- |
| DeepFilterNet3 降噪 | 语音新增 DeepFilterNet 降噪并设为默认；模型和 wasm 预加载、缓存；SNR 阈值按参考实现；模型文件不带 `.gz` 扩展名，避免被服务器二次解压 |
| 登录页标题栏 | 桌面端标题栏不再把登录页撑出滚动条 |
| 桌面端不订阅推送 | 在 Tauri 桌面端里不注册 Web Push，改用系统原生通知 |
| 马林巴提示音 | `packages/client/scripts/assets_fallback/sounds/` 里的 14 个提示音换成自己做的马林巴音色（文件名不变）。品牌素材子模块拉不到，构建一直用 fallback，所以换这里就生效 |
| 镜像构建 | `.github/workflows/fork-image.yml`，见下文 |

## 镜像构建

`.github/workflows/fork-image.yml`：

- 推送到 `custom`：构建 amd64 镜像，推送到 `ghcr.io/nyaasuki/for-web`，标签 `custom`（最新）和 `custom-<7 位提交>`；同时把 `docker save` 压缩包上传为 Actions 产物（保留 7 天），服务器拉不动 ghcr 时可以下载后 `docker load`。
- 打 `fork-v*` tag：额外加上 tag 名作为镜像标签，方便固定版本。
- 向 `custom` 提 PR：只构建不推送，用来提前发现构建失败。
- 也可以在 Actions 页面手动运行。

上游自带的发布类流程（`docker-build.yml`、`docker-pr-build.yml`、`canary-release.yml`、`release-please.yml`、`production-release.yml`、`release-webhook.yml`、`book.yml`、`feature_matrix.yml`、`renovate.yml`）已在仓库 Actions 页面 Disable，因为它们在 fork 里要么缺上游密钥会失败，要么会往 `ghcr.io/nyaasuki/for-web` 推纯上游镜像。保留启用的：`Fork image`、`Build & Test`、`Lint PR`、`Git Town`。上游以后新增的 workflow 会默认启用，同步后看一眼 Actions 页面。

## 同步上游的步骤

1. **更新 `main`**（只会快进，不会有冲突）：
   - 网页：打开 `nyaasuki/for-web`，切到 `main`，点 **Sync fork → Update branch**；或者
   - 命令行：
     ```sh
     git fetch upstream main
     git push origin upstream/main:main
     ```
     （`upstream` 指向 `https://github.com/stoatchat/for-web.git`，本地仓库里它的 push 地址设成了 `DISABLED`，防止误推上游。）
2. **把 `main` 合并进 `custom`**，走 PR，让镜像先试构建一遍：
   ```sh
   git fetch origin
   git switch -c sync/upstream-$(date +%Y%m%d) origin/custom
   git merge origin/main        # 有冲突就在这里解决
   git push -u origin HEAD
   ```
   然后在 `nyaasuki/for-web` 开 PR：`sync/upstream-…` → `custom`。检查通过后合并（用 merge commit，不要 squash，保留上游提交历史）。
3. 合并后 `fork-image.yml` 会自动构建新的 `ghcr.io/nyaasuki/for-web:custom`，再按服务器的部署流程更新。

不要把 `custom` rebase 到 `main` 上再强推，用合并就好，这样历史不会改写。
