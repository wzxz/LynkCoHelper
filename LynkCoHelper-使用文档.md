# LynkCoHelper 使用文档

领克 App 每日自动签到、分享任务、积分/成长等级/任务进度查询与消息推送（Bark、飞书、钉钉、企业微信），同时提供 HTTP Web 服务与 Docker 部署方式。

当前提供 **四种运行方式**，任选其一：

| 方案 | 适合谁 | 需要准备 | 运行位置 | 定时由谁控制 |
| --- | --- | --- | --- | --- |
| 方案一：本地 Python 运行 | 有电脑、能装 Python，想快速跑一次 | `deviceId` + `refreshToken` + 签名密钥 | 自己的电脑 | 可选：系统计划任务 / cron |
| 方案二：Docker / Node Web 服务 | 由第三方代码或 AI（如 WorkBuddy）调用 HTTP 接口，多账号按 `key` 管理 | 同方案一；可让服务自动提取签名密钥 | 本机或服务器容器 | 可选：第三方代码 / AI 定时调用 `POST /run`（示例见 WorkBuddy） |
| 方案三：GitHub Actions | 不想开电脑，希望把凭据放在 GitHub Secrets | `deviceId` + `refreshToken` + `LYNKCO_APP_SECRETS` | GitHub 云端 | 当前仅手动 / API 触发（`workflow_dispatch`） |
| 方案四：WorkBuddy 定时触发 Actions | 已用方案三，但希望准点自动执行 | 同方案三 + GitHub 触发凭证 | WorkBuddy → GitHub 云端 | WorkBuddy 定时任务 |

核心逻辑相同：**你只需要提供账号登录态（`deviceId` + `refreshToken`）和 App 签名密钥（`nativeAppKey` + `nativeAppSecret`）**。签名密钥可以用仓库自带的 `extract-appsecret` 工作流提取，也可以由方案二的 Web 服务在配置缺失时自动触发工作流获取。

> 说明：`refreshToken` 约 30 天有效，`token` 约 30 分钟有效。脚本优先使用有效的本地缓存 `token`，缺失或过期时用 `refreshToken` + `deviceId` 自动换新 token，并回写 `token` / `refreshToken` / `tokenExpireAt`。

---

## 一、先用方案一了解两项基础配置

### 1.1 获取 `deviceId` 和 `refreshToken`

这两个值来自领克 App 的登录态，脚本用它们自动续期 token，无需账号密码，也无需每次手动登录。

1. 用抓包工具（Charles / Proxyman / mitmproxy / Stream 等）抓取手机领克 App 的 HTTPS 请求（手机需安装并信任抓包证书）。
2. 打开领克 App 并登录，找到登录请求（域名 `app-services.lynkco.com.cn`，路径形如 `/auth/login/...`）。
3. 在登录响应的 JSON 中取 `refreshToken`：
   - 位于 `data.centerTokenDto.refreshToken`，形如 `bearer` + UUID（共 42 位左右）。
   - **整串复制，包含开头的 `bearer`**，不要截断、不要加空格。
4. 取同一次登录请求中的 `deviceId`：
   - 请求参数中的 `deviceId` / `hardwareDeviceId`，或请求头 `gl_dev_id`。
   - 通常是一串 32 位（或 16 位）十六进制字符。
5. 确认 `refreshToken` 和 `deviceId` **来自同一次登录、同一台设备**，否则续期会失败。

#### 手机抓包步骤（iPhone + ProxyPin）

下面以 **iPhone + ProxyPin** 为例。抓包是将领克 App 的登录和分享记录保存成文件，供后续提取凭据或导入使用。

1. 在 App Store 搜索并安装 **ProxyPin**。

<img src="docs/capture/01-appstore-install.webp" alt="图 02 · 第 1 步：在 App Store 安装 ProxyPin" width="360">

2. 打开 ProxyPin，找到 **HTTPS 代理 → 安装根证书**，按提示下载证书描述文件。

<img src="docs/capture/02-certificate-entry.webp" alt="图 03 · 第 2 步：打开 HTTPS 代理，进入安装根证书" width="360">

3. 打开 iPhone **设置 → 已下载描述文件**，核对是 ProxyPin 的证书，按系统提示安装。如果没有此入口，可到 **通用 → VPN 与设备管理** 中查找。

<img src="docs/capture/04-install-profile.webp" alt="图 04 · 第 3 步：在 iPhone 设置中安装 ProxyPin CA 描述文件" width="360">

4. 进入 **设置 → 通用 → 关于本机 → 证书信任设置**，确认对应证书后开启完全信任，以便 ProxyPin 抓取领克 App 的记录。

<img src="docs/capture/06-trust-certificate.webp" alt="图 05 · 第 4 步：开启 ProxyPin CA 的完全信任" width="360">

5. 回到 ProxyPin，确认 HTTPS 抓包已开启，点击开始按钮。首次出现添加 VPN 配置的提示时，确认应用为 ProxyPin 后允许添加。

<img src="docs/capture/07-start-capture.webp" alt="图 06 · 第 5 步：回到 ProxyPin，点击开始按钮" width="360">

<img src="docs/capture/08-allow-vpn.webp" alt="图 07 · 首次抓包：核对应用名称后允许添加 VPN 配置" width="360">

> 只抓取自己的账号。抓包记录和导出的 HAR 文件含有登录凭据，请不要发给陌生人或公开分享。完成抓包后关闭 ProxyPin 的抓包开关；不再使用时可移除相关证书与配置。本教程的操作路径适用于 iPhone，Android 使用效果尚未验证。

#### 抓取登录和分享记录

先登录领克 App：

1. 保持 ProxyPin 抓包运行，打开领克 App。
2. 如果没有抓到登录记录，可在领克 App 退出后，使用 **手机验证码** 或 **一键登录** 重新登录。
3. 回到 ProxyPin，分别搜索下面的关键词。找到其中一种成功的登录或刷新记录即可。

| 搜索关键词 | 对应操作 |
| --- | --- |
| `mobileCodeLogin` | 手机验证码登录 |
| `onekey/mobileLogin` | 手机一键登录 |
| `refresh` | App 自动刷新登录 |

<img src="docs/capture/10-refresh-request.webp" alt="图 08 · 搜索 refresh，找到登录刷新记录" width="360">

再打开文章分享菜单：

1. 保持抓包运行，回到领克 App，打开一篇可以分享的文章或动态。

<img src="docs/capture/11-lynkco-post.webp" alt="图 09 · 打开领克文章，点击底部分享按钮" width="360">

2. 点击 **分享按钮**，打开分享菜单即可，通常无需发送给联系人。

<img src="docs/capture/12-share-sheet.webp" alt="图 10 · 打开分享菜单，通常无需发给联系人" width="360">

3. 回到 ProxyPin，搜索 **`getShareCode`**，确认出现成功的分享记录。

<img src="docs/capture/13-share-code-request.webp" alt="图 11 · 搜索 getShareCode，确认抓到了分享记录" width="360">

**这两步使用同一个领克账号完成。** 抓到登录记录后直接打开分享菜单，期间不要切换账号或再次退出登录。找到登录请求后，再按本节上面的步骤从请求响应 / 请求参数中提取 `refreshToken` 和 `deviceId`。

也可以运行仓库自带的交互式登录脚本，完成本地极验滑块和短信验证码后，脚本会自动把 `token` / `refreshToken` / `deviceId` 写入 `env.json`：

```bash
python3 lynkco_login.py <手机号>
```

该方式需要 `secrets.loginAppCode` 已配置；`loginAppCode` 只用于滑块登录流程，每日任务不依赖。

有效期与注意事项：

- `refreshToken` 有效期约 **30 天**，到期后重新抓包获取并更新：本地改 `env.json`，Docker 服务重新 `POST /run` 传新值或修改 `server/user.json`，Actions 改 Secret。
- `refreshToken` 等同于账号登录凭证，**不要发给他人、不要提交到公开仓库、不要截图外传**。如不慎泄露，请在领克 App 内退出登录 / 修改密码使其失效，再重新抓包。
- 失效时脚本会报错 `refreshToken 续期失败`，按上面步骤重新获取即可。
- 切换账号时请同时清空 `token` 与 `tokenExpireAt`，避免复用旧账号的缓存 token（Docker Web 服务每次运行前会自动清空）。

### 1.2 准备签名密钥（`nativeAppKey` / `nativeAppSecret`）

首次使用需要配置 App 级共用签名密钥：

- 每日任务必需：`nativeAppKey`、`nativeAppSecret`。
- 可选：`nativeAppCode`（配置后 `refreshToken` 续期优先走 AppCode 静态认证；留空时自动回退到 `nativeAppKey` / `nativeAppSecret` 的 HMAC 签名方案）。
- 仅滑块登录需要：`loginAppCode`（每日任务不依赖）。

密钥取值方式任选其一：

1. **提供方单独发给你的值**：按文档粘贴一次即可。
2. **本地 / CI 自动提取**：运行 `extract-appsecret` 工作流或本地 `tools/extract_appsecret_*.py`，见下文。
3. **Docker / Web 服务自动补齐**：配置中缺失 `nativeAppKey` / `nativeAppSecret` 时，`server/index.js` 会先用 `server/user.json` 中其他账号已有的密钥，或通过本机 `gh` 触发 `extract-appsecret` 工作流并从一次性链接解析回填，见方案二。

#### 用 `extract-appsecret` 工作流提取密钥

仓库自带的 `extract-appsecret` 工作流会在 GitHub 云端全自动完成提取（启动 x86_64 模拟器 → 安装领克 App → 在加固壳常量类断点读取字段），并把结果用**一次性链接**送回给你：

1. 打开你仓库的 **Actions** 页面 → 左侧选择 **extract-appsecret** → 点击 **Run workflow** → 分支选 `main` → 运行。
2. 等待任务完成（一般几分钟到十几分钟；首次运行需要下载模拟器镜像和 APK，可能更久，单次超时上限 60 分钟）。
3. 在运行日志中找到步骤「**生成一次性取件链接（阅后即焚：仅可打开 1 次，10 分钟后失效）**」，日志末尾会打印：

   ```text
   [+] 一次性取件链接（仅可打开 1 次，10 分钟后失效）：
       https://...（链接地址）
   ```

   立刻在浏览器中打开该链接，页面内容形如：

   ```text
   nativeAppKey: xxxxxxxxx
   nativeAppSecret: xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
   ```

   > 链接**只能打开 1 次、10 分钟后失效**，打开后请马上复制内容；如果没打开成功或忘了复制，重新跑一次工作流即可。工作流日志里的密钥值本身是脱敏的，只有一次性链接能拿到明文。
4. 把两个值填入 `env.json` 的 `secrets` 段（或 GitHub Secret `LYNKCO_APP_SECRETS`，或 Web 服务首次请求的 `secrets` 字段）：

   ```json
   "secrets": {
     "nativeAppKey": "取到的 nativeAppKey",
     "nativeAppSecret": "取到的 nativeAppSecret",
     "nativeAppCode": "",
     "loginAppCode": ""
   }
   ```

5. 该工作流每次只输出 `nativeAppKey` / `nativeAppSecret` 两项，不会输出 `nativeAppCode` / `loginAppCode`；这两项对每日签到不是必需的。

> - 本地环境提供 macOS / WSL2 Ubuntu / Windows 版的 `tools/extract_appsecret_*.py` 脚本，效果相同，但需要本地 Android 模拟器环境，普通用户优先用云端方式。
> - 不要在 Issue、讨论或截图里粘贴密钥明文；`env.json` 已被 `.gitignore` 忽略，也不要强制提交它。

---

## 二、方案一：本地运行

### 环境要求

- Windows / macOS / Linux
- Python 3.9 及以上（推荐 3.11 / 3.12，与云端环境一致）
- 能正常访问 `app-services.lynkco.com.cn`、`app-api-gw-toc.lynkco.com` 等领克接口的网络

### 步骤 1：安装依赖

在仓库根目录执行：

```bash
pip install -r LynkCoHelper/requirements.txt
```

依赖为 `requests`、`pycryptodome`、`Pillow`。

### 步骤 2：准备 `env.json`

如果分发包里已经有 `env.json`，直接打开编辑即可；没有的话先复制模板（位于 `LynkCoHelper/env.json.example`）：

```bash
# Windows
copy LynkCoHelper\env.json.example LynkCoHelper\env.json
# macOS / Linux
cp LynkCoHelper/env.json.example LynkCoHelper/env.json
```

最少只需要改 `user` 和 `secrets` 两段：

```json
{
  "user": {
    "refreshToken": "bearerxxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
    "deviceId": "你的deviceId"
  },
  "secrets": {
    "nativeAppKey": "...",
    "nativeAppSecret": "...",
    "nativeAppCode": "",
    "loginAppCode": ""
  }
}
```

配置说明：

- `user.username`、`user.password` 仅账号密码登录参考实现使用，每日任务不依赖，留空即可。
- `user.token`、`user.tokenExpireAt` 由脚本续期成功后自动写入，**不要手填**；切换账号时清空这两个字段。
- 所有脚本默认读取 `LynkCoHelper/env.json`；可通过环境变量 `LYNKCO_ENV_FILE=/绝对路径/env.json` 指定其他配置文件路径（Web 服务正是通过该变量让 Python 读写 `server/env.json`）。
- `secrets` 也可以完全不写进文件，改用环境变量提供（优先级：单独环境变量 > `LYNKCO_APP_SECRETS` > `env.json`）：
  - `LYNKCO_NATIVE_APP_KEY`、`LYNKCO_NATIVE_APP_SECRET`、`LYNKCO_NATIVE_APP_CODE`、`LYNKCO_LOGIN_APP_CODE`
  - 或一个 JSON 字符串 `LYNKCO_APP_SECRETS`，结构同 `env.json` 的 `secrets` 段。
- `notify` 段（推送渠道，可选）：填对应字段即可推送，不填则跳过：`barkKey`（Bark）、`feiShuWebhook`（飞书机器人）、`dingTalkWebhook`（钉钉机器人）、`weComWebhook`（企业微信机器人）。
- `ai` 段（`provider` / `model` / `apiKey`）为 AI 相关模块的保留配置，当前每日任务不会调用，可不填。

### 步骤 3：运行

```bash
cd LynkCoHelper
python3 lynkco_daily_tasks.py    # 推荐：签到 + 分享 + 积分/成长等级/任务进度查询 + 按配置推送
```

其他可用入口：

```bash
python3 lynkco_helper.py         # 签到 + 连续签到信息 + 自动分享一次（不查询积分、不推送）
python3 lynkco_share.py          # 仅单独触发一次分享任务
python3 lynkco_sign.py           # 仅签到相关调用（含分享，入口同 lynkco_helper.py）
python3 lynkco_login.py <手机号>  # 交互式极验滑块 + 短信验证码登录，写入 env.json
```

首次运行正常会看到：

- `已使用 refreshToken 自动续期获取最新 token。`
- 当日签到结果、分享文章与结果、成长等级、任务进度、积分前后对比
- 推送渠道的发送结果（配置了才会发）

说明：

- 签到/分享完成后默认等待 `LYNKCO_ENERGY_DELAY` 秒（默认 5 秒）再查询积分，避免服务端异步延迟导致积分对比为 0。
- 分享任务使用“简化两步法”（动态获取探索广场最新文章 → `getShareCode` → `shareReporting`），失败时回退或提示；接口返回成功不代表一定加分，每日有次数上限，重复调用不会重复加分。
- 续期得到的新 token / 过期时间会自动写回 `env.json`，下一次运行在 token 未过期（留 60 秒安全余量）时直接复用本地缓存。
- 可选环境变量：

| 变量 | 说明 |
| --- | --- |
| `LYNKCO_ENV_FILE` | 指定 `env.json` 路径，默认 `LynkCoHelper/env.json` |
| `LYNKCO_TOKEN` | 静态 token（约 30 分钟有效），仅在没有可用缓存和 refreshToken 时兜底 |
| `LYNKCO_REFRESH_TOKEN` / `LYNKCO_DEVICE_ID` | 覆盖 `env.json` 中的 refreshToken / deviceId |
| `LYNKCO_TIMEOUT` | 领克接口请求超时秒数，默认 30 |
| `LYNKCO_RETRIES` | 请求超时/断连重试次数，默认 2 |
| `LYNKCO_ENERGY_DELAY` | 签到/分享后查询积分前的等待秒数，默认 5 |
| `LYNKCO_BARK_KEY` / `LYNKCO_BARK_ICON` | Bark Key / 自定义图标 URL |
| `LYNKCO_FEISHU_WEBHOOK` / `LYNKCO_DINGTALK_WEBHOOK` / `LYNKCO_WECOM_WEBHOOK` | 飞书 / 钉钉 / 企业微信机器人 Webhook |
| `LYNKCO_AI_PROVIDER` / `LYNKCO_AI_TIMEOUT` | AI 相关模块配置（每日任务不使用） |

### 步骤 4（可选）：设置每天定时自动运行

- **Windows**：任务计划程序 → 创建基本任务 → 每天固定时间 → 操作选择"启动程序"，程序填 `python` 的完整路径，参数填 `lynkco_daily_tasks.py`，起始位置填 `LynkCoHelper` 目录。
- **macOS / Linux**：用 `crontab -e` 添加一行（示例为每天 08:30）：

  ```cron
  30 8 * * * cd /你的路径/lynk-co-helper/LynkCoHelper && python3 lynkco_daily_tasks.py >> run.log 2>&1
  ```

### 本地常见问题

| 现象 | 原因与处理 |
| --- | --- |
| `缺少必需的签名密钥 NATIVE_APP_...` | `env.json` 的 `secrets` 没填完整，或填的键名不对，或环境变量为空，按 1.2 节补齐 |
| `refreshToken 续期失败……可能是 refreshToken 已过期` | refreshToken 超过约 30 天，重新抓包获取并更新 `env.json` |
| 续期失败且确认没过期 | `deviceId` 与获取 refreshToken 时的设备不一致，核对后重新填写 |
| 运行结果像是旧账号的数据 | `env.json` 里残留了其他账号的 `token` / `tokenExpireAt`，清空这两个字段再运行 |
| 没有收到推送 | `notify` 未配置对应渠道，或 webhook/key 有误；推送失败不影响签到本身 |
| Windows 控制台中文乱码 | 执行 `set PYTHONUTF8=1` 后再运行，或改用 Windows Terminal |

---

## 三、方案二：Docker / Node Web 服务（第三方代码 / AI 调用 HTTP）

**定位**：本方案不要求你在服务器上手动敲命令跑任务，而是把每日任务封装成 HTTP 接口，交给**第三方代码或 AI 助手（示例使用 WorkBuddy）通过 HTTP 请求调用**，并按数字 `key` 管理多个账号。

`server/index.js` 是一个基于 Express 的 HTTP 封装，支持多账号按数字 `key` 保存配置，通过 HTTP 触发每日任务；仓库根目录提供了 `Dockerfile` 与 `docker-compose.yml`，可直接容器化部署。

### 典型使用方式：WorkBuddy / 第三方代码调用多账号

整体链路：

```text
WorkBuddy 定时任务 / 第三方代码
        │  HTTP POST /run  {"key": 1001}
        ▼
Docker / Node Web 服务（server/index.js）
        │  按 key 读取 server/user.json -> 写入 server/env.json
        ▼
Python 每日任务（签到 + 分享 + 查询 + 推送）
        │  刷新后的 token / refreshToken 回写 server/user.json
        ▼
返回 JSON 结果（stdout / stderr / exitCode），日志写入 server/logs/
```

1. **一次性初始化账号**：每个账号分配一个唯一的数字 `key`（如 `1001`、`1002`）。首次请求该 `key` 时传入 `user` / `secrets` / `notify` 配置，服务会把配置保存到 `server/user.json`；之后再调用同一 `key` 只需传 `{"key": 1001}`，账号凭据不会出现在后续的 WorkBuddy 任务或代码里。建议初始化时用 `curl` / 脚本完成，或直接把账号配置写入 `server/user.json`，避免把 `refreshToken` 等敏感信息留在 AI 对话记录中。
2. **日常触发**：让 WorkBuddy 创建每日定时任务，或由第三方代码定时发送 `POST /run`，循环调用需要执行的账号 `key`；服务内部串行执行，多个账号会依次排队，无需自己处理并发。
3. **结果查看与推送**：HTTP 响应返回 `ok`、`exitCode`、`stdout`、`stderr`，WorkBuddy 可据此汇报成功/失败；签到与分享结果仍按该账号 `key` 的 `notify` 配置推送到 Bark / 飞书 / 钉钉 / 企业微信。

#### 示例：WorkBuddy 定时调用多账号

前提：服务已按后文 Docker Compose（或直接运行 Node）启动，并已完成各账号首次配置。

在 WorkBuddy 中创建一个每天执行的自动化任务，描述示例（按实际地址和 key 替换；WorkBuddy 与服务在同一台机器用 `127.0.0.1:5464`，远程服务器换成对应地址）：

```text
每天北京时间 08:00，依次对以下领克账号触发每日任务：
- 账号 1001：POST http://127.0.0.1:5464/run，Content-Type: application/json，请求体 {"key":1001}
- 账号 1002：POST http://127.0.0.1:5464/run，Content-Type: application/json，请求体 {"key":1002}
每个请求等待响应，把返回 JSON 里的 ok、exitCode 和失败时的 stderr 汇总告诉我；
如果某个账号返回非 2xx 或 ok=false，把错误信息一起汇报，不要自动重试超过 1 次。
```

WorkBuddy 创建任务后，可先“立即运行一次”验证；随后每天由它发起 HTTP 请求即可，不需要在 WorkBuddy 中保存账号密码或 token。

多账号首次初始化（命令行示例，可在 WorkBuddy 中让其执行，或自己执行）：

```bash
# 账号 1001 首次配置
curl -X POST http://127.0.0.1:5464/run \
  -H "Content-Type: application/json" \
  -d '{
    "key": 1001,
    "user": {"refreshToken": "bearer账号1的refreshToken", "deviceId": "账号1的deviceId"},
    "secrets": {"nativeAppKey": "你的nativeAppKey", "nativeAppSecret": "你的nativeAppSecret"},
    "notify": {"barkKey": "账号1的Bark Key"}
  }'

# 账号 1002 首次配置（可省略 secrets，服务会复用其他账号已保存的签名密钥）
curl -X POST http://127.0.0.1:5464/run \
  -H "Content-Type: application/json" \
  -d '{
    "key": 1002,
    "user": {"refreshToken": "bearer账号2的refreshToken", "deviceId": "账号2的deviceId"},
    "notify": {"barkKey": "账号2的Bark Key"}
  }'

# 查看已保存的账号 key
curl http://127.0.0.1:5464/keys
```

#### 示例：第三方代码批量调用

```python
import requests

BASE_URL = "http://127.0.0.1:5464"
KEYS = [1001, 1002, 1003]

for key in KEYS:
    resp = requests.post(f"{BASE_URL}/run", json={"key": key}, timeout=700)
    data = resp.json()
    print(key, resp.status_code, data.get("ok"), data.get("exitCode"))
    if not data.get("ok"):
        print(data.get("stderr") or data.get("error"))
```

> 说明：单次执行默认超时 600 秒（`LYNKCO_RUN_TIMEOUT_MS`），客户端请求超时建议设置得比服务端略大；所有账号请求由服务串行执行，多个账号总耗时可能较长，依次等待响应即可。`GET /run?key=1001` 也可用于仅传 key 的 GET 触发。

### 服务行为概览

- 配置以数字 `key` 为键保存在 `server/user.json`（首次请求传入配置，后续只需传 `key`）。
- 每次执行前将对应 `key` 的配置写入 `server/env.json`（通过 `LYNKCO_ENV_FILE` 传给 Python），**并清空 `token` / `tokenExpireAt` 强制用 `refreshToken` 续期**；执行结束后把刷新得到的 `user` 字段回写到 `server/user.json`。
- `nativeAppKey` / `nativeAppSecret` 缺失时：先从 `server/user.json` 中其他已有密钥的账号复制；仍缺失时，通过容器/本机的 `gh` 触发 `extract-appsecret` 工作流，等待完成后从日志解析一次性取件链接并回填 `server/user.json`。
- 所有任务串行执行（避免并发读写 `server/env.json`）。
- 运行日志同时输出到终端和按天分割的日志文件，支持轮转和过期清理。
- `server/user.json`、`server/env.json`、`server/logs/` 已加入 `.gitignore`，不会提交到仓库。

### 方式 A（推荐）：Docker Compose 部署

#### 步骤 1：准备依赖与挂载文件

Dockerfile 会直接 `COPY ./server/node_modules`，因此需要先在宿主机安装 Node 依赖；同时 `docker-compose.yml` 将 `server/user.json`、`server/env.json`、`server/logs` 以单文件/目录方式挂载，首次启动前请确保两个 JSON 文件已存在（内容可为空对象 `{}`）：

```bash
cd /你的路径/lynk-co-helper
cd server && pnpm install && cd ..     # 没有 pnpm 时可用 npm install
mkdir -p server/logs
[ -f server/user.json ] || echo '{}' > server/user.json
[ -f server/env.json ] || echo '{}' > server/env.json
```

> 若宿主机缺少这两个文件，Docker 可能把挂载点创建成目录，导致服务读写失败；已有文件则保留原内容即可。

#### 步骤 2：检查 `docker-compose.yml`

默认配置如下（可按需修改）：

```yaml
services:
  lynk-co-helper:
    build:
      context: .
      dockerfile: Dockerfile
      args:
        VERSION: "3.18"
        ORIGIN: mirrors.ustc.edu.cn
    image: lynk-co-helper:latest
    container_name: lynk-co-helper
    restart: unless-stopped
    ports:
      - "5464:3000"
    environment:
      HOST: 0.0.0.0
      PORT: 3000
      LYNKCO_REPO: wzxz/LynkCoHelper
      PYTHONUNBUFFERED: "1"
      PYTHONUTF8: "1"
    volumes:
      - ./server/user.json:/app/server/user.json
      - ./server/env.json:/app/server/env.json
      - ./server/logs:/app/server/logs
```

要点：

- 宿主机访问端口为 `5464`，对应容器内 `3000`；改端口就改 `ports` 左侧。
- `LYNKCO_REPO` 默认是上游 `wzxz/LynkCoHelper`；如果希望服务自动触发你自己仓库的 `extract-appsecret`，改成 `<你的用户名>/LynkCoHelper`，并提供 `gh` 登录态（在 compose 的 `environment` 增加 `GH_TOKEN: ghp_xxx`，或在容器内 `gh auth login`；也可挂载 `~/.config/gh` 到 `/root/.config/gh`）。
- 不配置自动提取时，只需在首次请求中直接传入 `nativeAppKey` / `nativeAppSecret`，不会调用 `gh`。
- 镜像基于 Alpine 3.18，已安装 `nodejs`、`git`、`python3`、`py3-pip`、`github-cli` 以及 `LynkCoHelper/requirements.txt` 依赖；构建时使用 `VERSION` / `ORIGIN` 指定的 Alpine 源和阿里云 PyPI 镜像。

#### 步骤 3：构建并启动

```bash
docker compose up -d --build
docker compose logs -f
```

健康检查：

```bash
curl http://127.0.0.1:5464/health
# {"ok":true,"service":"LynkCoHelper","endpoint":"POST /run"}
```

停止 / 重启：

```bash
docker compose down
docker compose restart
```

### 方式 B：宿主机直接运行 Node 服务

需要 Node.js、Python 3 及 Python 依赖、GitHub CLI（仅自动提取密钥时需要）。先在 `server` 目录安装依赖：

```bash
cd server && pnpm install   # 或 npm install
cd ..
node server/index.js        # 默认监听 0.0.0.0:3000
```

### 接口说明

> 以下示例按 Docker Compose 映射的宿主机端口 `5464`；直接运行 Node 服务时默认端口为 `3000`，把示例中的 `5464` 换成 `3000` 即可。

| 方法与路径 | 作用 |
| --- | --- |
| `GET /`、`GET /health` | 健康检查，返回 `{"ok":true,"service":"LynkCoHelper","endpoint":"POST /run"}` |
| `POST /run` | 执行每日任务。请求体 JSON 必须包含非空字符串 `key`（如 `"1001"` 或 `"qwz"`）；首次可附带配置，后续只需 `{"key": "qwz"}` |
| `GET /run?key=qwz` | 使用已保存的 `key` 执行每日任务（不接收新配置） |
| `DELETE /run?key=qwz` | 删除 `server/user.json` 中该 `key` 的配置；不存在返回 404 |
| `GET /keys` | 返回已保存的 key 列表，不返回配置内容 |

`POST /run` 的配置格式（首次请求）：

- 支持 `body.env` 包裹，或直接在顶层传 `user` / `secrets` / `notify` / `ai` 四个对象。
- 也支持平铺字段别名：`refreshToken`、`deviceId`、`token`、`username`、`password`、`nativeAppKey`、`nativeAppSecret`、`nativeAppCode`、`loginAppCode`、`barkKey`、`feiShuWebhook`、`dingTalkWebhook`、`weComWebhook`、`provider`、`model`、`apiKey`。
- 同一 `key` 再次请求时，传入的字段会按配置段**浅合并**到已有配置上。

首次请求示例：

```bash
curl -X POST http://127.0.0.1:5464/run \
  -H "Content-Type: application/json" \
  -d '{
    "key": 1001,
    "user": {
      "refreshToken": "bearerxxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
      "deviceId": "你的deviceId"
    },
    "secrets": {
      "nativeAppKey": "你的nativeAppKey",
      "nativeAppSecret": "你的nativeAppSecret",
      "nativeAppCode": "",
      "loginAppCode": ""
    },
    "notify": {"barkKey": "你的Bark Key"}
  }'
```

后续请求只需传 `key`：

```bash
curl -X POST http://127.0.0.1:5464/run \
  -H "Content-Type: application/json" \
  -d '{"key": 1001}'
```

其他操作示例：

```bash
curl "http://127.0.0.1:5464/keys"
curl "http://127.0.0.1:5464/run?key=1001"
curl -X DELETE "http://127.0.0.1:5464/run?key=1001"
```

返回说明：

- 任务执行完成：HTTP 状态码根据 Python 进程退出码返回（`0` 返回 200，否则 500），JSON 包含 `ok`、`key`、`exitCode`、`signal`、`stdout`、`stderr`。
- 参数/配置错误：400，返回 `{"ok":false,"error":"..."}`；`DELETE` 的 key 不存在返回 404。
- 首次请求既无已保存配置又未传任何配置字段，返回 400，提示需要先传入 env.json 配置。

### 服务环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | 监听地址 |
| `PORT` | `3000` | 监听端口（compose 内固定 3000，宿主机映射 5464） |
| `CORS_ORIGIN` | `*` | 允许跨域的来源；设置具体来源时会启用 `Vary: Origin` 与 credentials |
| `LYNKCO_PYTHON` | `python3`（Windows 为 `python`） | Python 可执行文件 |
| `LYNKCO_REPO` | 自动探测当前仓库 | 自动提取签名密钥时操作的 GitHub 仓库 `owner/repo`；compose 默认 `wzxz/LynkCoHelper` |
| `LYNKCO_WORKFLOW_REF` | `main` | `extract-appsecret` 工作流所在分支 |
| `LYNKCO_RUN_TIMEOUT_MS` | `600000`（10 分钟） | 单次执行每日任务超时 |
| `LYNKCO_EXTRACT_TIMEOUT_MS` | `3900000`（65 分钟） | 等待 `extract-appsecret` 完成超时 |
| `LYNKCO_LOG_FILE` | `server/logs/server.log` | 日志文件基础路径（实际按天生成 `server-YYYY-MM-DD.log`） |
| `LYNKCO_LOG_MAX_BYTES` | `10485760`（10 MB） | 单日志文件大小上限，超出后轮转为 `.1`、`.2`… |
| `LYNKCO_LOG_RETENTION_DAYS` | `10` | 按天日志保留天数（约每 10 分钟清理一次过期文件） |
| `PYTHONUNBUFFERED` / `PYTHONUTF8` | `1` | 容器内 Python 环境 |

### 日志与故障排查

- 容器日志：`docker compose logs -f`。
- 文件日志：`server/logs/server-YYYY-MM-DD.log`，包含 HTTP 请求、参数错误、任务 stdout/stderr 与 `extract-appsecret` 触发日志。
- 若容器启动后立即失败：检查 `server/user.json` / `server/env.json` 是否是普通文件且可读写、`server/logs` 权限是否正常、镜像构建时 `server/node_modules` 是否存在。
- 若报 `gh ... 执行失败`：说明走到了自动提取密钥分支，但容器/本机没有可用的 `gh` 登录态，或 `LYNKCO_REPO` 没有 Actions 写权限；可以直接在首次请求里传入 `nativeAppKey` / `nativeAppSecret`，或配置 `GH_TOKEN` / 修改 `LYNKCO_REPO`。

### 安全提醒（重要）

服务接口**没有内置鉴权**，数字 `key` 只是账号配置标识，不是访问密码：任何能访问 `/run`、`/keys` 的人都可以触发任务或枚举 key。请仅在可信内网使用，或通过反向代理加访问认证、防火墙限制来源 IP；不要直接把端口暴露到公网。`CORS_ORIGIN` 建议设置为实际使用的前端来源。

---

## 四、方案三：GitHub Actions

仓库内置 `.github/workflows/daily-tasks.yml`（名称 `LynkCoHelperRunner`）。**当前该工作流已移除 `schedule` 定时触发器，仅保留 `workflow_dispatch`**：即默认不会自动按点运行，需要手动触发、由外部定时调用 API 触发（见方案四），或自行加回 `schedule`。原因是 fork 仓库的 Actions 定时触发不稳定。

### 步骤 1：把仓库放到自己的 GitHub 账号下

- 推荐 **Fork**（或使用 GitHub 的 Import Repository 导入为**私有仓库**）。
- 建议使用私有仓库：运行记录和配置只对自己可见。

### 步骤 2：启用 Actions

Fork 之后 Actions 默认是关闭的：

1. 打开你仓库的 **Actions** 页面。
2. 如果看到提示，点击 **I understand my workflows, go ahead and enable them**。
3. 左侧能看到 `LynkCoHelperRunner` 即表示已启用。

### 步骤 3：配置 Secrets

进入 **Settings → Secrets and variables → Actions → New repository secret**，按下表逐个添加。

**必填：**

| Secret 名称 | 填什么 |
| --- | --- |
| `LYNKCO_DEVICE_ID` | 1.1 节获取的 `deviceId` |
| `LYNKCO_REFRESH_TOKEN` | 1.1 节获取的 `refreshToken`（整串，包含 `bearer`） |
| `LYNKCO_APP_SECRETS` | 一整行 JSON 字符串，**不要换行**：`{"nativeAppKey":"...","nativeAppSecret":"...","nativeAppCode":"","loginAppCode":""}` |

> `LYNKCO_APP_SECRETS` 取值来源二选一：① 提供方单独发你；② 按 1.2 节跑一次 `extract-appsecret` 工作流，用一次性链接拿到 `nativeAppKey` / `nativeAppSecret`。`nativeAppCode`、`loginAppCode` 没有值时保留空字符串即可（JSON 必须合法，字段名和双引号不能少），脚本会自动回退到 HMAC 签名方案续期。粘贴时注意不要带入换行、中文引号或多余空格。

**可选（推送通知，不配则不发该渠道）：**

| Secret 名称 | 对应渠道 |
| --- | --- |
| `LYNKCO_BARK_KEY` | Bark |
| `LYNKCO_BARK_ICON` | Bark 自定义图标 URL |
| `LYNKCO_FEISHU_WEBHOOK` | 飞书机器人 |
| `LYNKCO_DINGTALK_WEBHOOK` | 钉钉机器人 |
| `LYNKCO_WECOM_WEBHOOK` | 企业微信机器人 |

可选：在 **Settings → Secrets and variables → Actions → Variables** 里添加 `LYNKCO_TIMEOUT`（请求超时秒数，默认 30）和 `LYNKCO_RETRIES`（失败重试次数，默认 2），不添加即用默认值。

### 步骤 4：手动触发一次验证

1. 打开 **Actions → LynkCoHelperRunner → Run workflow**，分支选 `main`，点击 **Run workflow**。
2. 等运行结束，点进这次运行查看 `Run sign-in and notify` 这一步的日志：
   - 出现 `已使用 refreshToken 自动续期获取最新 token。` 即表示凭据有效；
   - 日志中能看到当日签到、分享、成长等级、积分变化和推送结果。
3. 如果日志显示红色报错，对照下表排查。

### 步骤 5：在云端更新 `deviceId` 和 `refreshToken`

`refreshToken` 约 **30 天**过期，或更换设备、更换账号时，需要更新云端保存的值。

**方式 A：GitHub 网页（最简单）**

1. 打开你的仓库 → **Settings → Secrets and variables → Actions**。
2. 在 **Repository secrets** 列表里找到 `LYNKCO_REFRESH_TOKEN`，点击右侧铅笔图标（Update）。
3. 把新的 `refreshToken`（整串，包含 `bearer`）粘贴到 **Value** 输入框 → 点击 **Update secret**。
4. 如果 `deviceId` 也变了（重新登录或换设备），同样更新 `LYNKCO_DEVICE_ID`。
   - 仅过期、设备未变：只更新 `LYNKCO_REFRESH_TOKEN`。
   - 更换设备/重新登录：两个都换成来自同一次登录的值。
5. 回到 **Actions → LynkCoHelperRunner → Run workflow** 手动触发验证。

**方式 B：GitHub CLI（`gh`）**

```bash
# 覆盖 LYNKCO_REFRESH_TOKEN（按提示粘贴新值，回车确认）
gh secret set LYNKCO_REFRESH_TOKEN -R <你的用户名>/LynkCoHelper

# 覆盖 LYNKCO_DEVICE_ID
gh secret set LYNKCO_DEVICE_ID -R <你的用户名>/LynkCoHelper --body "新的deviceId"

# 确认已更新（只显示名称和更新时间，不显示值）
gh secret list -R <你的用户名>/LynkCoHelper

# 手动触发一次验证
gh workflow run daily-tasks.yml -R <你的用户名>/LynkCoHelper --ref main
gh run list -R <你的用户名>/LynkCoHelper --workflow daily-tasks.yml -L 3
```

> 更新 Secret 后无需重新 Fork、无需改 `LYNKCO_APP_SECRETS`。若 `refreshToken` 已过期导致任务连续报错，替换后手动触发即可恢复。

### 步骤 6（可选）：自行加回 Actions 定时

仓库当前没有默认 cron。如果你确认自己的仓库 Actions `schedule` 可用，可以编辑 `.github/workflows/daily-tasks.yml`，在 `on:` 下加回：

```yaml
on:
  schedule:
    - cron: "11 2 * * *"   # 示例：每天北京时间 10:11
  workflow_dispatch:
```

- GitHub Actions 的 cron 一律使用 **UTC 时间**，比北京时间晚 8 小时；换算公式：`北京时间 - 8 小时 = UTC`，若为负数再加 24 小时。
- cron 必须是 5 段格式（分 时 日 月 周），不要写成 6 段；修改必须提交到默认分支 `main` 才生效。
- GitHub 的 schedule 触发不保证准点，常见延迟数分钟到数小时；如果希望准点执行，推荐方案四（或保留 `workflow_dispatch` 只用外部触发）。
- 公开仓库连续 60 天没有任何提交/交互，GitHub 会自动暂停定时任务，到 Actions 页面重新启用或手动触发一次即可恢复。

常用时间对照（北京时间 → cron）：

| 期望执行时间（北京时间） | UTC 时间 | cron 表达式 |
| --- | --- | --- |
| 每天 08:00 | 00:00 | `0 0 * * *` |
| 每天 10:11 | 02:11 | `11 2 * * *` |
| 每天 12:00 | 04:00 | `0 4 * * *` |
| 每天 18:00 | 10:00 | `0 10 * * *` |
| 每天 22:00 | 14:00 | `0 14 * * *` |
| 每天 07:00 | 前一天 23:00 | `0 23 * * *` |

### 其他工作流

| Workflow | 触发 | 作用 |
| --- | --- | --- |
| `extract-appsecret` | 手动 | 全自动提取 `nativeAppKey` / `nativeAppSecret`，通过一次性取件链接返回明文 |
| `extract-gric-key` | 手动（可选输入 `image_abi`，默认 `x86_64`） | 提取 GRIC 签名密钥，通过一次性取件链接返回 `gricSecret`；可配置 Secret `GRIC_HAR_B64` 做离线 HAR 复算校验 |
| `fetch-lynkco-apk` | 手动 | 拉取最新领克 APK 并上传到仓库 Release（`apk-v VERSION` 历史标签与 `apk-latest` 稳定资产） |

> 以上工作流均为 `workflow_dispatch` 手动触发，没有被 `daily-tasks.yml` 自动调用。

### 云端常见问题

| 现象 | 原因与处理 |
| --- | --- |
| 到了时间任务没跑 | 当前工作流没有 `schedule`，只有 `workflow_dispatch`；请手动 Run workflow，或按方案四让 WorkBuddy/外部定时器主动触发；若自行加了 cron，检查是否在默认分支、Actions 是否启用、是否因 60 天无活动被暂停 |
| 报错 `缺少必需的签名密钥` | 没配置 `LYNKCO_APP_SECRETS`，或 JSON 不是合法的一行格式（常见：换行、中文引号、漏字段） |
| 报错 `refreshToken 续期失败` 或 `两套认证方案均未成功` | `LYNKCO_REFRESH_TOKEN` 已过期或被重置，重新抓包后更新；同时核对 `LYNKCO_DEVICE_ID` 是否一致 |
| 报错 `未找到有效的 token` | `LYNKCO_REFRESH_TOKEN` 或 `LYNKCO_DEVICE_ID` 有一个没配上，或 Secret 名拼写不对 |
| 更新了 Secret 但结果没变 | 确认改的是当前 Fork 仓库的 Secrets（不是上游仓库）；`gh secret set` 带 `-R <你的用户名>/LynkCoHelper`；改完需等下次运行或手动触发 |
| 任务成功但没收到推送 | 对应渠道的可选 Secret 没配，或 key/webhook 有误；查看日志最后的“通知推送结果” |
| `gh secret set` 报错 `HTTP 403` / `must have admin` | 当前登录的 GitHub 账号对该仓库没有管理员权限；确认 `gh auth status` 是仓库所有者 |
| `gh workflow run` 报错 `could not find any workflow` | `-R` 仓库名写错，或该 workflow 文件不在默认分支；确认 `.github/workflows/daily-tasks.yml` 已推送到 `main` |

---

## 五、方案四：WorkBuddy 定时触发 GitHub Actions

**思路**：签到任务仍在 GitHub Actions 的云端 runner 上执行（免开电脑、凭据仍在 GitHub Secrets），但由 WorkBuddy 的定时任务到点后调用 GitHub API（`workflow_dispatch`）主动触发 `LynkCoHelperRunner` 立即运行。适合 fork 后 `schedule` 不触发、GitHub cron 延迟太久，或希望准点执行的情况。

**前置条件**：已按方案三完成 Fork、启用 Actions、配好 Secrets，并手动 Run workflow 验证成功。

### 步骤 1：确认工作流只接受手动/API 触发

当前仓库的 `.github/workflows/daily-tasks.yml` 已经只有 `workflow_dispatch`，无需修改。如果你之前自行加回了 `schedule`，请删掉或注释掉，避免和 WorkBuddy 触发叠加导致同一天跑两次：

```yaml
on:
  # 定时触发改由 WorkBuddy 负责，Actions 只接受手动/API 触发
  # schedule:
  #   - cron: "11 2 * * *"
  workflow_dispatch:
```

### 步骤 2：准备触发凭证（两种方式二选一）

#### 方式 A：本机 GitHub CLI（`gh`，推荐）

适合 WorkBuddy 运行在本机、且本机已登录过 GitHub CLI 的情况，**不需要把任何 Token 写进 WorkBuddy 任务里**。

1. 安装 GitHub CLI（<https://cli.github.com/>），然后登录：

   ```bash
   gh auth login
   ```

   依次选择 GitHub.com → HTTPS → 用浏览器登录（或粘贴 Personal Access Token），按提示完成授权。要求该账号对目标仓库有写权限（仓库所有者即可）。
2. 验证并记下触发命令（把 `<你的用户名>` 换成自己的 GitHub 用户名）：

   ```bash
   gh auth status
   gh workflow run daily-tasks.yml -R <你的用户名>/LynkCoHelper --ref main
   ```

   再查最近运行确认：

   ```bash
   gh run list -R <你的用户名>/LynkCoHelper --workflow daily-tasks.yml -L 3
   ```

   能看到刚创建的 `queued` / `in_progress` 记录，即表示触发链路通畅。

#### 方式 B：Personal Access Token + HTTP 请求

适合无法安装 `gh`，或希望 WorkBuddy 直接发 HTTP 请求的情况。

1. 打开 GitHub **Settings → Developer settings → Personal access tokens**，创建一个 **Fine-grained token**：
   - Repository access：选择 **Only select repositories** → 只勾选 `LynkCoHelper` 仓库；
   - Permissions → Repository permissions：**Actions 设为 Read and write**（触发 `workflow_dispatch` 需要）；**Contents 设为 Read-only**；其他留空或 No access；
   - 设置过期时间（例如 90 天），生成后**立刻复制保存**（页面关闭后不再显示）。
2. 触发命令（`<OWNER>` 换成你的 GitHub 用户名，`<TOKEN>` 换成上一步的 token）：

   ```bash
   curl -X POST \
     -H "Authorization: Bearer <TOKEN>" \
     -H "Accept: application/vnd.github+json" \
     -H "X-GitHub-Api-Version: 2022-11-28" \
     "https://api.github.com/repos/<OWNER>/LynkCoHelper/actions/workflows/daily-tasks.yml/dispatches" \
     -d '{"ref":"main"}'
   ```

   PowerShell 写法（Windows 无 curl 时）：

   ```powershell
   Invoke-RestMethod -Method Post `
     -Uri "https://api.github.com/repos/<OWNER>/LynkCoHelper/actions/workflows/daily-tasks.yml/dispatches" `
     -Headers @{ Authorization = "Bearer <TOKEN>"; Accept = "application/vnd.github+json" } `
     -ContentType "application/json" `
     -Body '{"ref":"main"}'
   ```

3. 返回 **HTTP 204 No Content**（PowerShell 无输出且不报错）即表示触发成功，不是报错；随后到 Actions 页面查看 `LynkCoHelperRunner` 是否出现新的运行记录。

> 不要用浏览器地址栏直接打开这个地址（GET 请求无法触发，会报 404/405）。

### 步骤 3：在 WorkBuddy 中创建每天定时任务

在 WorkBuddy 对话里直接用自然语言描述任务和时间即可，例如（把用户名和命令换成你自己的）：

```text
每天北京时间 08:00，帮我触发 GitHub 仓库 <你的用户名>/LynkCoHelper 的 LynkCoHelperRunner 工作流：
先执行 gh workflow run daily-tasks.yml -R <你的用户名>/LynkCoHelper --ref main，
如果超过 2 分钟仍没有出现新的运行记录，再执行 gh run list -R <你的用户名>/LynkCoHelper --workflow daily-tasks.yml -L 3 检查，
最后把这次是否有新运行、运行状态（queued/in_progress/completed）汇报给我。
```

如果用方式 B（PAT），把触发命令换成：

```text
每天北京时间 08:00，用下面的命令触发 GitHub 仓库 <你的用户名>/LynkCoHelper 的 LynkCoHelperRunner 工作流，
把 HTTP 状态码为 204 记为成功，其他状态把响应内容原样告诉我：
curl -X POST -H "Authorization: Bearer <TOKEN>" -H "Accept: application/vnd.github+json" "https://api.github.com/repos/<你的用户名>/LynkCoHelper/actions/workflows/daily-tasks.yml/dispatches" -d '{"ref":"main"}'
```

WorkBuddy 会在「自动化 / 定时任务」中生成一条每日重复任务（如 `FREQ=DAILY;BYHOUR=8;BYMINUTE=0`）。生成后你可以查看、暂停、修改触发时间，或立即运行一次做验证。

> 定时任务的触发时区以 WorkBuddy 设置里的本地时区为准；建议设置后让 WorkBuddy“立即运行一次”确认整条链路通。

### 步骤 4：验证与日常维护

1. 手动让 WorkBuddy 立即跑一次，或等到定时的第一个触发点。
2. 打开 GitHub **Actions → LynkCoHelperRunner**，确认出现由 `workflow_dispatch` 触发的运行记录，且日志显示签到、分享、推送正常。
3. 日常维护不变：`refreshToken` 约每 30 天过期，按方案三步骤 5 更新云端 Secrets 即可，WorkBuddy 定时任务本身不需要改动。
4. 若使用 PAT（方式 B）：PAT 到期或失效后同样需要重新生成并替换到 WorkBuddy 任务描述中；使用方式 A（`gh` 登录）则不涉及任务内改动，重新 `gh auth login` 即可。

### 方案四常见问题

| 现象 | 原因与处理 |
| --- | --- |
| 触发命令返回 204，但 Actions 没出现新运行 | 确认 workflow 文件在默认分支 `main` 上且处于启用状态；确认 `ref` 填的是存在的分支（`"ref":"main"`） |
| 返回 401 / `Bad credentials` | PAT 填错、过期或复制时带了空格/换行，重新生成后更新到 WorkBuddy 任务里 |
| 返回 403 | PAT 权限不足：Fine-grained token 需对目标仓库授予 **Actions: Read and write**；或 `gh` 登录的账号不是仓库所有者 |
| 返回 404 | 仓库名、分支名或 workflow 文件名写错；workflow 路径必须与 `.github/workflows/` 下的实际文件名一致（`daily-tasks.yml`） |
| `gh` 报 `not logged into any GitHub hosts` | 本机未登录：执行 `gh auth login`；或在 WorkBuddy 任务里改用方式 B 的 curl/PowerShell 命令 |
| 一天执行了两次 | 你自行加回了 Actions 自带 `schedule`，和 WorkBuddy 触发叠加了；删掉或注释 `schedule` |
| 到点了 WorkBuddy 没触发 | 检查 WorkBuddy 自动化是否处于启用状态、触发时间是否设对；让 WorkBuddy 立即运行一次排查 |

---

## 六、四种方案如何选择

- **只想快速跑一次 / 不放心把凭据放云端**：选**方案一**，本地执行，凭据只存在自己电脑的 `env.json` 里。
- **想让第三方代码或 AI（如 WorkBuddy）通过 HTTP 管理并触发多账号，同时由服务自动保存刷新后的 token**：选**方案二**（Docker Compose 最省事），首次按 `key` 初始化各账号配置，日常让 WorkBuddy / 代码定时调用 `POST /run`（只传 `{"key": ...}` 即可）。
- **想长期自动签到、不想每天开电脑**：选**方案三**把凭据放 GitHub Secrets，但当前工作流只有手动/API 触发，需配合方案四或自行加回 `schedule`。
- **已用方案三，但发现定时不准或 fork 后 schedule 不触发**：选**方案四**，由 WorkBuddy 定时主动触发 Actions，执行环境和凭据仍留在 GitHub 云端。

四种方案底层用的是同一套账号凭据和每日任务逻辑，可以只选一种；同时使用（如本地和云端都跑）不会重复加分。

---

## 七、可选：GRIC 车辆接口

`LynkCoHelper/geely_gric.py` 是独立的吉利 GRIC 网关模块，使用自己的签名配置 `geely_env.json`，不替代上面的每日签到配置。需要先复制模板：

```bash
cp LynkCoHelper/geely_env.json.example LynkCoHelper/geely_env.json
```

模板可解析但敏感字段留空，不能直接联网。填写 `gricSecret`（GRIC HMAC 密钥）和 `lynkcoAppsecret`（领克 access-code 请求头的 appsecret），并确保 `env.json` 中的领克登录态及原生签名密钥已配置。`geely_env.json` 已被 `.gitignore` 忽略，不要提交。

常用命令（在 `LynkCoHelper` 目录执行）：

```bash
python3 geely_gric.py auth          # 领克登录态 -> access-code -> GRIC JWT，写回配置
python3 geely_gric.py vehicle-init  # 获取默认车辆并生成 identifier/series，写回配置
python3 geely_gric.py hb            # 验证 GRIC 请求（需要有效凭据和车辆配置）
python3 geely_gric.py detail        # 车辆详情
python3 geely_gric.py status        # 最新车辆状态
python3 geely_gric.py favorite      # 收藏车辆列表
python3 geely_gric.py msg           # 消息数量
```

主要环境变量（优先级高于 `geely_env.json` 中对应字段）：

| 环境变量 | `geely_env.json` 字段 | 用途 |
| --- | --- | --- |
| `GEELY_GRIC_SECRET` | `gricSecret` | GRIC 请求签名密钥 |
| `GEELY_LYNKCO_APPSECRET` | `lynkcoAppsecret` | access-code 请求头 |
| `GEELY_GRIC_JWT` | `authorization` | GRIC JWT；显式设置时跳过缓存/自动续期 |
| `GEELY_DEVICE_ID` | `device.id` | 设备 ID |
| `GEELY_VEHICLE_IDENTIFIER` / `GEELY_VEHICLE_SERIES` | `vehicle.identifier` / `vehicle.series` | 已加密 VIN / Base64 车型代码 |
| `GEELY_VEH_AES_KEY` / `GEELY_VEH_AES_IV` | `vehicle.aesKey` / `vehicle.aesIv` | 可选的车辆加密算法覆盖值 |
| `GEELY_TIMEOUT` / `GEELY_RETRIES` | 无 | GRIC 请求超时秒数（默认 30）/ 重试次数（默认 2） |

密钥失效或轮换后，可运行仓库的 `extract-gric-key` 工作流重新提取（一次性链接返回 `gricSecret`），拿到后更新 `geely_env.json` 或环境变量。

---

## 八、安全提醒

- `deviceId`、`refreshToken`、`nativeAppKey`、`nativeAppSecret`、`LYNKCO_APP_SECRETS`、`geely_env.json` 中的密钥、GitHub PAT、Bark Key 与各 Webhook 均为敏感信息：
  - 本地只放在 `env.json` / `geely_env.json`（均被 `.gitignore` 忽略，**不要强制提交**）；
  - Docker 服务只放在 `server/user.json` / `server/env.json`（同样已忽略）或环境变量；
  - Actions 只放在 GitHub Secrets（PAT 可只存在本机 `gh` 登录态中）；
  - **不要写进代码、workflow 文件、公开聊天或截图**。
- Web 服务没有内置鉴权，不要直接暴露公网；如必须远程访问，请加反向代理认证和 HTTPS，并限制端口来源。`server/logs/` 可能包含账号运行上下文，注意保护日志文件权限。
- 方案四方式 B 的 PAT 建议设置过期时间、只授权单个仓库的 Actions 权限；若任务描述里需要写明命令，注意不要把 PAT 明文发到群聊或公开页面。
- 不要把填好真实凭据的 `env.json` 打包发人；分享项目时请删除这些文件或清空字段。
- 本项目仅供学习研究使用，使用造成的一切后果由使用者自行承担。
