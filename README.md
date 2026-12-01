# 隐藏性格测试 · Netlify 部署版

手机可访问的趣味测评网页，带兑换码门禁、剩余次数管理、结果图保存与分享链接。

## 项目结构

```
iceberg-quiz/
├── netlify.toml              # Netlify 构建与路由配置
├── package.json              # 依赖（@netlify/blobs、netlify-cli）
├── public/
│   ├── index.html            # 用户端：兑换码 → 24 题 → 结果页（支持 ?code=xxx 自动填入）
│   ├── claim.html            # 自助领码页：打开自动领码 → 一键跳测试（小红书引流用）
│   └── admin.html            # 后台：批量创建与管理兑换码
└── netlify/functions/
    ├── _lib.mjs              # 公共库（Blobs、鉴权、原子扣减辅助）
    ├── verify-code.mjs       # POST /api/verify-code  验证并扣次数
    ├── claim-code.mjs        # POST /api/claim-code   自助领码（按 IP 每天限 3 个）
    └── admin-codes.mjs       # POST /api/admin-codes  后台管理
```

- **前端**：纯静态 HTML，手机端适配
- **后端**：Netlify Functions（现代 Request/Response 格式）
- **数据库**：Netlify Blobs（key-value 存储，store 名 `iceberg-codes`，Functions 内零配置）
- **并发安全**：扣次数用 `etag` + `onlyIfMatch` 乐观锁，冲突自动重试，避免超发

---

## 部署步骤

> 下面标注 **【需要你手动操作】** 的步骤需要你在浏览器/终端里亲自完成，我会停下来等你。

### 第 1 步：准备 Netlify 账号 【需要你手动操作】

1. 打开 https://app.netlify.com ，用邮箱注册/登录（有 GitHub 账号可直接用 GitHub 登录，更快）。
2. 登录后保持浏览器打开，稍后创建站点会用到。

完成后告诉我「账号已就绪」。

### 第 2 步：把代码传到代码仓库 【需要你手动操作】

Netlify 需要从一个 Git 仓库拉取代码。两种任选其一：

**方式 A（推荐）：GitHub 仓库**
1. 打开 https://github.com/new ，新建一个仓库（例如 `iceberg-quiz`），选择 Private 或 Public 均可，**不要**勾选初始化 README。
2. 复制仓库地址（形如 `https://github.com/你的用户名/iceberg-quiz.git`）。

**方式 B：Gitee / GitLab 等**，同样新建一个空仓库。

把仓库地址发给我，我来把本地代码初始化并提交推送上去（这一步我可以直接做，只需要你提供地址和 Git 凭据配置）。

> 如果你不想用 Git 仓库，也可以走 Netlify CLI 部署：我会在本地安装 netlify-cli，届时 **【需要你手动操作】** 运行 `npx netlify login` 在浏览器里授权。

### 第 3 步：在 Netlify 创建站点 【需要你手动操作】

1. 进入 https://app.netlify.com/sites → 「Add new site」→「Import an existing project」。
2. 选择刚刚的 Git 平台（GitHub/Gitee...），授权并选中 `iceberg-quiz` 仓库。
3. 构建配置一般会自动读取 `netlify.toml`，确认：
   - Build command：**留空**（本项目无需构建）
   - Publish directory：`public`
   - Functions directory：`netlify/functions`（在 netlify.toml 里已配置）
4. 点「Deploy site」，等待完成。

部署完成后，Netlify 会给你一个网址，形如 `https://xxxx-xxxx.netlify.app`。把这个网址发给我。

### 第 4 步：设置管理密码（环境变量）【需要你手动操作】

在 Netlify 站点后台：
1. Site configuration → Environment variables → 「Add a variable」。
2. 添加一条：
   - **Key**：`ADMIN_PASSWORD`
   - **Value**：你自己设定的后台管理密码（例如 `iceberg2026`）
3. 保存后，进入 Deploys 页面点「Trigger deploy」→「Deploy site」重新部署一次，让环境变量生效。

> ⚠️ 不设置这个变量的话，后台接口会全部拒绝访问，兑换码无法创建。

完成后告诉我「密码已设置」。

### 第 5 步：初始化兑换码

环境变量生效后，可以通过后台页面生成第一批兑换码：
- 打开 `https://你的网址/admin.html`
- 用第 4 步设置的密码登录
- 填写数量（如 50）、每个码可用次数（如 1）、前缀（如 ICE），点「生成兑换码」
- 复制生成的码发给用户
- 需要清理时：在列表里勾选后点「删除所选」，或在批量删除栏输入前缀点「删除该前缀」

这一步可以在浏览器里手动完成；如果你愿意，也可以让我通过接口调用来做，但需要你把管理密码告诉我（不建议在聊天里发真实密码）。

---

## 接口说明（供验证）

| 接口 | 方法 | 鉴权 | 作用 |
|---|---|---|---|
| `/api/verify-code` | POST | 无 | 验证兑换码并扣减 1 次；body `{code}` |
| `/api/claim-code` | POST | 无 | 自助领码：自动生成 1 次性码；按 IP 每天限 3 个 |
| `/api/admin-codes` | POST | `x-admin-key` 请求头 | 后台管理；body `{action, ...}` |

## 小红书引流用法（个人号）

1. 把领码页链接 `https://iceberg-quiz.netlify.app/claim.html` 通过**私信**发给用户（笔记正文中不要直接放链接/二维码，容易被限流）。
2. 笔记结尾写引导语，例如：「想知道你的隐藏性格？私信我发你入口 🧊」。
3. 用户打开领码页 → 自动获得一个 1 次性兑换码 → 点「开始测试」自动带入码进入测试。
4. 每日领取有防刷上限（同一 IP 每天 3 个），如需调整可改 `claim-code.mjs` 里的 `DAILY_LIMIT`。

`action` 可选：`list` / `stats` / `create` / `update` / `delete` / `batchDelete`

`batchDelete` 支持两种批量删除方式，均带二次确认，单次最多 500 个：
- `{ "action": "batchDelete", "codes": ["ICE-XXXX", "ICE-YYYY"] }` —— 删除勾选的码
- `{ "action": "batchDelete", "prefix": "ICE" }` —— 删除该前缀的全部码（前缀至少 2 字符）

## 常见问题

- **验证时提示「兑换码不存在」**：确认码已通过后台生成，且没有多余空格（前端会自动转大写）。
- **后台登录失败**：检查 `ADMIN_PASSWORD` 环境变量是否已设置并重新部署。
- **分享链接打开是空白**：确认分享的是站点根网址（`/`），不是某个接口路径。
- **需要修改题目/结果文案**：直接编辑 `public/index.html` 里的 `Q` 数组与各文案常量，重新推送即可自动部署。

---

仅供娱乐，测着玩玩~ 本测试为 DISC、大五人格与冰山模型的趣味简化版，不构成专业评估。
