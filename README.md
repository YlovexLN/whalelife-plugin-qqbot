# WhaleLife 插件：QQ 官方机器人

把 [WhaleLife](https://github.com/iinukami/whalelife) 接入 QQ 开放平台官方机器人（Bot API v2）：
单聊与群内 @ 机器人都能对话，走主干公开的 `ctx.channels` 渠道契约，复用模型、人格、会话与记忆。

- 插件 ID：`qqbot`（显示名「QQ 官方机器人」）
- 版本：0.0.5
- 宿主 API：`1.x`（`apiVersion: 1.x`），依赖服务 `web`、`channels`
- 许可：AGPL-3.0-only（附加条款见 LICENSE-ADDITIONAL）

## 平台支持

纯 Node 内置能力实现（全局 `fetch` 与 `WebSocket`），**没有原生模块、没有运行时依赖、没有构建步骤**，
TypeScript 由 Node 直接剥离类型执行，因此在 Windows 与 Linux 上行为一致。

| 平台 | 实测环境 | 结果 |
| --- | --- | --- |
| Windows | Node v26.13.1 / win32 x64 | `node --test` 92/92 通过 |
| Linux | Node v24.24.0 / linux x64（Alpine 容器） | `node --test` 66/66 通过（0.0.3 时验证） |

宿主运行时要求 Node 24 及以上（全局 `WebSocket` 自 Node 22 起提供）。

## 安装

1. 在控制台「插件」页安装发行包 `qqbot-0.0.5.wlpkg.gz`（或在本地开发时把本目录放到宿主的 `plugins/qqbot/`）。
2. 打开插件设置页「QQ 官方机器人」，填入 AppID 与 AppSecret，保存后插件会重新连接网关。
3. 点「测试连接」确认能拿到 `READY`；页面上会显示连接状态与最近事件。

## 在 QQ 开放平台的准备

1. 到 [QQ 开放平台](https://q.qq.com/) 创建机器人，取得 **AppID** 与 **AppSecret**（Token 鉴权已废弃，本插件只用 Access Token）。
2. 在机器人后台申请 **群/C2C 消息事件**权限。`GROUP_AND_C2C_EVENT` 属于特殊 intents，
   **没有权限时网关会以 4013/4014 直接断开**，这不是插件故障。
3. 未上线前只能连沙箱环境；上线后才对真实用户可见。
4. 单聊要求用户先添加机器人为好友（会收到 `FRIEND_ADD` 事件）。

## 配置项

| 字段 | 说明 | 默认 |
| --- | --- | --- |
| `appId` / `appSecret` | 开放平台凭证；AppSecret 只写不回显 | 空 |
| `enabled` | 关闭后不连接网关，页面与工具仍可用 | `true` |
| `permission` | 回传给主干的权限档位 `off` / `ask` / `full` | `ask` |
| `direct` | 接收单聊消息 | `true` |
| `group` | 接收群内 @ 消息 | `true` |
| `groupSession` | `member` 每位群成员独立会话；`group` 整群共用一个会话 | `member` |
| `allowActiveMessage` | 被动回复窗口结束后是否改发主动消息 | `false` |
| `interject` | 机器人还在回复时的补充是否并进当前轮（插话） | `false` |
| `interjectWindowMs` | 插话开启时的合并窗口（毫秒），窗口内连发的几条合并成一轮；`0` 立即回复 | `350` |
| `maxChars` | 单条发送的最大字符数（平台硬上限），超出按段落切分 | `1800` |
| `segmentEnabled` | 把一条完整回复拆成多条消息依次发送；关闭时保持单条 | `false` |
| `segmentDirect` / `segmentGroup` | 分段在单聊 / 群聊生效 | `true` |
| `segmentMaxChars` | 单段最大字符数（不超过 `maxChars`） | `300` |
| `segmentMinChars` | 尾段短于该长度时并入上一段 | `40` |
| `segmentDelimiters` | 额外分段标点，按字符匹配 | 空 |
| `segmentParagraphs` | 空行（连续两个换行）强制分段，多段回复拆成多条 | `true` |
| `segmentIntervalMs` | 相邻两段的发送间隔（毫秒） | `400` |
| `segmentMaxParts` | 一条回复最多拆成几段；超过就整条不发，避免刷屏 | `8` |
| `deliveryRetention` | 逐段投递账本保留条数（未完成的永远保留） | `100` |
| `allowUsers` / `allowGroups` | 白名单，留空表示不限制 | 空 |

首次连接默认用 `ask`：只填 AppID 与 AppSecret 时，任何人发来的消息都要先在宿主里确认，才会调用工具。想免确认调用，请把权限切成 `full` **并先填白名单**——两个名单都为空时，能联系到机器人的人都会按所选档位进入宿主，影响范围取决于这台宿主启用了哪些工具。已经保存过的配置不会被改动。
| `reconnectMaxMs` | 重连退避上限 | `60000` |
| `requestTimeoutMs` | 单次 HTTP 超时 | `15000` |

配置写在插件数据目录的 `data/config.json`，删除该文件即恢复默认。

> **密钥卫生**：`appSecret` 只保存在这个文件里（Docker 部署时在宿主 `data/plugins/qqbot/data/`），控制台页面只显示「已保存」、不回显内容。
> 不要把该文件提交进仓库、贴进 Issue 或截图；`.gitignore` 已排除 `data/`。怀疑泄漏时到 QQ 开放平台重置 AppSecret，再在设置页填入新值。

## 插话

默认关闭（`interject: false`）。打开后，机器人在生成回复期间，**同一个发送者**再发来一条消息，会作为「本轮用户补充」并进当前这一轮，而不是排队到下一轮：

- 模型在下一轮请求前看到这条补充；如果它已经写好了答复但补充还没到，这次答复会被丢弃并重答——你最终只收到一条合并后的回复。
- 正在执行的工具调用遇到补充会跳过并重新判断，不会盲目执行。
- 同一轮仍然只产生一次投递，因此不额外消耗被动回复次数。
- 群聊里换了发言人不会插话（宿主契约要求同一发送者），那条消息改走新的一轮。
- 宿主不提供 `openTurn` 时自动退回普通接收路径，功能静默失效而不报错。
- **合并窗口**：没有在途轮时，插件先等 `interjectWindowMs`（默认 350 毫秒）再开轮；窗口内又来的消息会顺延窗口并合并进同一轮。这样「刚发完又补一句」不会变成两次回复。代价是每条消息要多等这么久；设为 `0` 即恢复立即回复。窗口只影响「开轮前」，本轮已经在生成时的补充仍然立即并入。

## 分段发送

默认关闭（`segmentEnabled: false`），保持原有单条发送行为。开启后模型仍然只提交一次完整回复，插件在发送前切分：

- **软边界**：`。！？!?；;…` 与单个换行是候选切点，只在累计超过 `segmentMaxChars` 时才切，所以短回复不会被拆成一句一条；`segmentDelimiters` 可追加标点，按字符匹配，正则元字符只当普通字符。
- **硬边界（空行）**：`segmentParagraphs` 默认开启，回复里连续两个及以上换行（含 `\r\n\r\n`）一定会拆成不同消息，且不会被 `segmentMinChars` 合并回去。多段回复因此按人写的那样一条条发出去。
- **长度兜底**：单段超过 `segmentMaxChars` 时优先在换行/空格处断开；没有自然边界就按上限硬切，并保证不切开代理对（emoji）。
- **不丢字**：切分函数内部各段按顺序拼接严格等于原文；真正发送前会去掉每段首尾空白（段内换行保留），所以段落空行只用来切分，不会变成空消息或多余空行。
- **顺序与间隔**：逐段发送，段间等待 `segmentIntervalMs`，每段各占一个 `msg_seq`；宿主取消信号会在段间停止。
- **被动回复窗口**：分段数超过窗口余量时，未开启 `allowActiveMessage` 会在发送第一条前报错；开启后整批改发主动消息。
- **段数上限**：一条回复超过 `segmentMaxParts` 段时整条都不发送（不是截断），避免刷屏或越过平台频控。若超限只是空行分段造成的，会先退回按长度分段再判断，避免多段回复整条发不出去。
- **回执与失败**：每段记录段号、字符数、`msg_id`/`msg_seq` 与结果。平台明确拒绝（4xx / 业务错误码）记「未送达」，网络中断、超时与 5xx 记「结果未知」；失败后不自动重试整条回复，避免重复投递。设置页「上次发送」显示最近一次结果。
- **逐段账本**：带 `deliveryId` 的回复按段落盘（`delivery-<hash>.json` + `deliveries.json` 索引）。同一 `deliveryId` 重新进入时只补发未发送的段，已送达的段不会重复；原文指纹变化、peer 变化、或存在「结果未知」的段时一律拒绝，交给人核对。
- **被动窗口额度**：失败的段不占用 `msg_seq`，不会白白吃掉被动回复次数。

设置页勾选分段后可以看到「最多分段数」，以及当前未完成投递的条数。

## 会话与 peer

| 场景 | peer |
| --- | --- |
| 单聊 | `c2c:<user_openid>` |
| 群聊（`groupSession=member`） | `group:<group_openid>:<member_openid>` |
| 群聊（`groupSession=group`） | `group:<group_openid>` |

发送人用 `user_openid` / `member_openid`；展示用 `senderProfile`（昵称 + 群昵称）。

## 工具

- `qqbot_send({peer, text})`：向指定会话发文本（需 `permission` 允许）。工具是显式的一次性发送，**不分段**，避免模型以为只发了一条却刷出多条消息。
- `qqbot_send_image({peer, url})`：按 URL 上传并发送富媒体（图片/视频/语音/文件按扩展名推断 `file_type`）。
- `qqbot_status()`：网关状态、intents、收发计数与最近事件。

## 对外服务

插件提供 `qqbot` 服务（`apiVersion: "1.0.0"`）：

```ts
ctx.get("qqbot").sendText(peer, text);            // 走配置里的分段规则
ctx.get("qqbot").sendImage(peer, url);
ctx.get("qqbot").status();
ctx.get("qqbot").listDeliveries();                // 未完成的投递（不含正文）
ctx.get("qqbot").deliveryDetail(deliveryId);      // 逐段状态与正文
await ctx.get("qqbot").resumeDelivery(deliveryId); // 显式续发，只补未发送段
```

续发只补发账本里未完成的段；存在「结果未知」的段时直接报错，不做自动重放。

## 能力与限制（务必阅读）

1. **被动回复窗口**：用户消息事件 60 分钟内有效；单聊每条消息最多回 4 次、群 5 次（机器人为群主/管理员时平台放宽到 50 次，本插件取保守值）。
   本插件按 `msg_seq` 递增回复，同一条消息不会重复发送。窗口结束后默认报错，开启 `allowActiveMessage` 才改发主动消息。
   开启分段发送后，每一段各占一次窗口额度。
2. **主动消息频控**：单聊 10qps/20qpm（未认证 5qps/30qpm），每用户每天 1000 条；群 60qpm（未认证 30qpm），每群每天 1000 条。
   用户也可以在自己的 QQ 里关闭「允许主动发送」，关闭后主动消息一律失败。
3. **入站图片**：只接受 PNG/JPEG/WebP，单张 ≤4 MiB、单轮 ≤16 张（与主干渠道契约一致）；GIF、语音转写不做。
   附件下载走全局 `fetch`；下载失败、超限或格式不支持且正文为空时，整条消息会被忽略并记日志，不会以空正文交给主干。
4. **出站富媒体**：只支持公网可访问 URL 的整文件上传；本地文件的分片上传未实现。
5. **不覆盖频道（guild）**：频道子频道消息、频道私信、Markdown/键盘/按钮卡片不在本期范围。
6. **无法读取好友/群成员列表**，也不能主动加好友；这与 OneBot 版 `qq` 插件能力不同，两者不能同时接同一个 QQ 号。
7. 每个机器人建议只在本插件里建立一条网关连接（`shard: [0,1]`，不分片）。

## 故障排查

| 现象 | 原因 |
| --- | --- |
| 设置页显示「没有订阅该事件的权限（4014）」 | 开放平台未申请群/C2C 消息权限 |
| 「机器人已下架，只能连接沙箱环境（4914）」 | 机器人被下架，只能连沙箱 |
| 「机器人已封禁（4915）」 | 机器人被封禁，需申诉解封 |
| 获取 access_token 报 `100016` | AppID 与 AppSecret 不匹配 |
| 获取 access_token 报 `100007` | AppID 无效或机器人状态异常 |
| 发送报 `msg_id 过期` 之类 | 超过 60 分钟被动回复窗口，或次数用尽 |

日志里的事件与错误都会带上可读原因；网关不可重试的错误会停止重连并在设置页说明。

## 开发与测试

```bash
node --test --test-concurrency=1 tests/*.test.ts   # 92 个用例，全部使用假 fetch / 假 WebSocket / 假平台，不联网
```

代码结构：

```
index.ts          插件入口：读配置、装配、注册渠道/页面/工具/服务
src/config.ts     配置模型与校验
src/segment.ts    纯函数分段：自然边界、长度兜底、不丢字
src/auth.ts       access_token 缓存、提前刷新、并发单飞
src/api.ts        网关地址、发消息、富媒体上传
src/gateway.ts    WebSocket 状态机：Hello/Identify/心跳/Resume/重连
src/events.ts     事件归一化、intents、去重
src/inbound.ts    入站：白名单、图片校验、交给主干
src/outbound.ts   出站：peer 路由、分段、msg_seq、窗口
src/page.ts       控制台设置页与接口
src/tools.ts      模型工具
```

## 打包与发布

打包和发布都由 GitHub Actions 完成，不需要本地准备主仓。

### 发版：推标签触发

1. 改 `plugin.yaml` 的 `version`（同时改 `package.json` 与本文开头的版本号），提交并推送到 `main`。
2. 打同版本标签并推送：

   ```sh
   git tag -a v0.0.5 -m "qqbot 0.0.5"
   git push origin v0.0.5
   ```

3. `发布插件包`工作流会核对标签与 `plugin.yaml` 版本一致、跑测试和类型检查、生成 `.wlpkg.gz`、解包自检，再创建正式 Release 并附上安装包、字节数与 SHA-256。

4. Release 建好后，同一个工作流自动触发 `投稿前自测`（linux/x64、linux/arm64、win32/x64）：从 Release 下载正式附件、核对字节数与 SHA-256、在临时宿主里从零安装、验证设置页渲染，再从上一个版本升级确认配置与账本保留。

被拦下的情况：标签与版本不一致、测试失败、该标签已有 Release（附件不可改写，须升版重发）。自测是发布之后的验证，失败不会撤回已发布的 Release，要在下一个版本修正。

### 更新日志：按提交生成

Release 页面上的更新日志由流水线现场生成，不维护手写文档：工作流取**上一个版本标签到本次标签**的非合并提交，按提交标题的类型分组（`feat` 新增、`fix` 修复、`perf`/`refactor` 优化、`revert` 回退、`docs` 文档，其余归入维护或其它），并附上从上一个版本起的完整差异链接。

- 提交标题写成 `类型: 说明`（例如 `fix: 空行不再变成空消息`），写进日志的是冒号后面那段；不写类型也能发版，只是会落到「其它」。
- 生成逻辑在 `.github/scripts/build-notes.mjs`。它要读 `git log`，所以流水线的检出必须带完整历史与标签（`fetch-depth: 0`）；浅克隆或非 git 目录不会挡住发版，只在更新日志处说明读不到历史。
- 本地预览：`PLUGIN_VERSION=0.0.7 GITHUB_REF_NAME=HEAD node .github/scripts/build-notes.mjs`。

### 冒烟：推代码触发

推任意分支或开 PR 会跑 `冒烟测试`：单元测试、`tsc --noEmit`，外加一次**打包预演**（产物只作为 Actions 工件保留 7 天，不发布）。打包问题在打标签之前就能发现。

试装验证在 **linux/x64、linux/arm64、win32/x64** 三个平台上跑：按公开目录里本平台的记录下载正式附件、核对字节数与 SHA-256，再装进临时宿主检查插件状态、设置页渲染与清理。待测版本从公开目录读取而不是写死，所以发完新版它测的就是新版；三个平台跑同一份 Node 驱动（`.github/scripts/trial-check.mjs`），不依赖 `mkfifo` 这类 shell 特性。

### 本地预览

打包器在 WhaleLife 主仓，本仓用 `.github/scripts/build-package.sh` 按固定引用拉取，也可以直接跑：

```sh
bash .github/scripts/build-package.sh . /tmp/qqbot-dist        # 默认主仓 v0.1.15
bash .github/scripts/build-package.sh . /tmp/qqbot-dist v0.1.15
```

也可以在已检出的主仓里直接执行 `node tools/build-community-package.mjs ../whalelife-plugin-qqbot ../release-out`。

- 输出目录必须在**插件目录之外**，落在插件目录内打包器会报「请选择插件目录以外的输出位置」。
- 文件名由插件 ID 与 `plugin.yaml` 的版本决定，例如 `qqbot-0.0.5.wlpkg.gz`。
- 只有与 `plugin.yaml` 版本一致的**正式** Release 才挂这个附件；投稿与复审按主仓 `market/community-packages.md` 走。
- `.github/` 不会进发行包（打包器排除点号开头的路径），`README.md`、`AGENTS.md`、`tests/` 则会进包，所以文档改动只随**下一个版本**生效，已发布的附件不重发。

## 许可

Copyright (c) 2026 iinukami and contributors.
AGPL-3.0-only；文件声明指向 LICENSE-ADDITIONAL 的材料另适用其中的第 7 条附加条款。
详见 [NOTICE.md](NOTICE.md) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
