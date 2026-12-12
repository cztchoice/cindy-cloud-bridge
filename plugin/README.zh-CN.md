# 云桥

在 Gemini 或 ChatGPT 中讨论方案，让本机 Cindy 在独立会话中执行。你可以共享已有项目、查看代码改动，也可以沿用原任务继续修改。

[GitHub 仓库](https://github.com/myczh-1/cindy-cloud-bridge) · [使用指南](https://github.com/myczh-1/cindy-cloud-bridge/blob/v1.3.1/docs/guide.md) · [安全说明](https://github.com/myczh-1/cindy-cloud-bridge/blob/v1.3.1/SECURITY.md) · [许可条款](https://github.com/myczh-1/cindy-cloud-bridge/blob/v1.3.1/LICENSE)

首次安装仅监听本机。新任务默认 Ask，模型沿用 Cindy。文件写入、目录、会话和公网通道默认关闭。升级保留原设置。

## 使用云桥

在 Cindy 的任务菜单里点「共享给云端」，或在当前会话说「用云桥共享当前对话，参与讨论」「共享整个项目，包含今后的对话」「取消当前对话的云端共享」。在 Gemini 或 ChatGPT 中让它列出共享项目，按项目名称查阅最近讨论和改动。

- 仅对话开放问答记录。参与讨论增加目录读取。协同执行允许向原会话追加指令，Agent 可能按原权限修改文件。独立文件白名单不会随撤销会话共享而撤销。
- 项目按完全相同的工作目录匹配。默认仅当前已有会话，勾选后也包含新会话。单独取消会话共享可排除它，恢复默认后重新跟随项目。限时授权到期后恢复继承。所有连接到本实例的客户端共享授权范围。
- 新项目由 dispatch_task 创建，云端可自动读取和续发。权限按本地设置及 Cindy 允许的上限执行。已有任务传 task_id 续发，先核对项目再派活。未授权的旧任务可通过原会话共享并追加指令。
- 共享对话前检查历史消息中的敏感内容。授权目录请避开凭据、个人主目录和云桥运行数据。

## 一、它提供什么

本地 MCP 端点（默认 `127.0.0.1:8788/mcp`），经 Cloudflare Tunnel 映射到 HTTPS。云端可用的工具：

| 工具 | 作用 |
| --- | --- |
| `list_projects` / `get_project_context` | 发现项目和任务，查看最近对话、文件及 Git 状态 |
| `search_context` | 在授权范围内检索历史问答 |
| `continue_task` / `archive_task` | 继续任务或归档并结束协作 |
| `list_roots` | 列出当前可访问的目录（白名单 + 已授权会话的工作目录）与待批准请求 |
| `list_sessions` | 仅列出共享会话和允许追加指令的会话 |
| `get_context` | 读取已授权会话的最近对话 |
| `dispatch_task` | 在 Cindy 里新建任务并派活给本地 Agent，返回 `task_id` / `run_id` |
| `send_to_session` | 向已授权接管的会话追加指令（默认关闭） |
| `get_task` / `cancel_task` | 查询或停止派活 |
| `get_diff` | git 状态与 diff，默认排除锁文件与构建产物 |
| `read_file` / `write_file` / `list_dir` / `find_files` | 白名单目录内的读写与查找（写入默认关闭） |
| `get_tunnel_status` | 仅在本机管理通道 |

## 二、首次配置（三步）

### 1. 打通公网通道

在插件详情的「设置 → 公网通道」中选择一种模式。

**A. quick 模式（零配置，适合先跑通）**
模式选 `quick` →「保存并重连通道」。会拿到一个 `https://xxx.trycloudflare.com` 地址。
每次重启地址会变。按 [Cloudflare 的说明](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)，临时隧道不支持 SSE，Gemini 联调优先用固定域名。

**B. named 模式（固定域名，推荐长期用）**
1. 到 [Cloudflare Zero Trust](https://one.dash.cloudflare.com) → Networks → Tunnels → 新建隧道
2. 该隧道的 Public Hostname 设为你的域名，Service 填 `http://127.0.0.1:8788`
3. 复制隧道 token，粘到设置的「隧道 Token」，模式选 `named`，域名填你刚配的那个
4. 点「保存并重连通道」

> 如果你的域名不经过 Cloudflare，也可以用 `external` 模式：自己跑 cloudflared/其它反代，插件只填公网地址并做健康检查。

### 2. 授权目录

云端的文件类工具必须落在下列目录里：

- **Cindy 项目**：设置页「Cindy 项目」里点「加入文件白名单」，按项目授权，不用记路径
- **会话目录**：参与讨论与协同执行可读关联目录，直接写入仍需独立白名单
- **待授权目录**：云端访问未授权目录时会在设置页排队，点「允许」即可放行
- 特例才用「手动加目录」

`list_roots` 让云端自己先看清可用范围。

### 3. 连接 Gemini 或 ChatGPT

在云桥面板复制 MCP 地址。在客户端添加自定义 MCP 服务器，选择 OAuth，填写带 /mcp 的 HTTPS 地址。云桥设置和面板都提供两张配对卡。

| 客户端 | 客户端 ID | 默认权限 |
| --- | --- | --- |
| Gemini | `cloud-bridge` | 协同执行 |
| ChatGPT | `cloud-bridge-chatgpt` | 参与讨论 |

在对应的卡片上点「复制密钥」，直接粘贴到客户端的 OAuth 密钥框。不要粘到聊天里。只有已开放自定义 MCP 和预设 OAuth 客户端的账号才能连接。ChatGPT 网页端可查看 [OpenAI 连接说明](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)。

- 从 1.2 升级时，云桥会在首次启动时读取仍保留的配置与配对。若旧数据已被系统清理，需重新配置。1.1.2 及更早版本的授权不能沿用，升级后请重新配对。客户端密钥仅用于 OAuth，不能用作 Bearer 令牌。
- 每个客户端首次配对时绑定回调地址。如删除后重建应用导致回调变化，请单独重置对应密钥。
- 仅读对话仅可列出、阅读和搜索已共享会话。参与讨论增加项目、代码与任务结果读取。协同执行允许派活、续发和操作已授权任务。执行及直接写入还需要全局写入开关和文件白名单。云端不能管理隧道。
- 多个客户端共用已共享项目和会话。降低客户端权限会立即限制后续调用，升高权限会惠及该客户端已授权的连接。更换账户时先撤销旧连接。撤销不会停止已经提交的本地任务。
- 「重置密钥」使该客户端的旧密钥及所有令牌失效。「撤销」还会停用该客户端。另一客户端不受影响。配置和客户端密钥保存在当前系统用户的 `~/.cloud-bridge` 目录。不要共享、打包或上传这个目录。

## 三、安全边界

- **path**：所有 `workdir` 必须落在授权目录内，`realpath` 后校验，拒绝 `..` 与符号链接逃逸
- **写入**：默认关闭
- **会话读取**：默认不授权，逐条勾选
- **会话接管**：默认关闭，逐条勾选；插话会带「来自插件」来源标签
- **鉴权**：OAuth 授权码与 PKCE S256；无凭据一律 401 且不泄露工具清单
- **审计**：面板显示最近调用（工具 / 耗时 / 结果码）

## 四、依赖与环境

- 托管通道需要本机安装 `cloudflared`（macOS：`brew install cloudflared`；`quick` 模式同样需要）
- 需要 Cindy ≥ 0.1.174
- 插件以 `resident` 方式运行一个 Node worker（会监听 127.0.0.1:8788），不需要另装 Node

## 断线后怎么办

- 固定域名和临时地址的托管进程意外退出时，云桥在 2 秒后重试，连续失败时逐步延长，最长间隔 60 秒。面板显示下次重试时间。手动点「关闭」会取消重试并关闭随插件启动自动连接。
- 固定域名恢复后地址不变。临时地址可能变化，请重新复制 MCP 地址并更新客户端。自行转发的服务需要你自行恢复。
- 如果 Cindy 工作进程崩溃，插件收到崩溃通知后会尝试恢复本地服务，并按已保存的自动连接设置启动通道。Cindy 自身退出时，需先重新打开 Cindy。
- 断线期间提交过任务，恢复后先查询原任务进度，避免重复派发。云桥不会自动重发任务。

## 五、常见问题

- **Gemini 提示不支持该身份验证方法**：说明客户端没走 OAuth。确认服务地址填到 `/mcp`，客户端 ID 填 `cloud-bridge`，密钥从 Gemini 配对卡复制。
- **云端报 E_PERM**：去设置页「待授权目录」点允许，或把该目录对应的 Cindy 项目加入白名单。
- **通道连不上**：设置页点「保存并重连通道」看返回的错误；named 模式检查 token 与 Public Hostname 是否指向 `127.0.0.1:8788`。
- **重启后地址变了**：quick 模式固有行为，换 named 模式即可。

## 使用许可

Copyright 2026 myczh-1。云桥采用 Apache License 2.0 加 Commons Clause 1.0。允许个人使用、组织内部使用、修改和按条款免费分享。未经另行授权，不得向第三方有偿提供价值全部或主要来自云桥功能的产品或服务。分发时请保留许可和署名。完整条款见包内 `LICENSE.txt`。
