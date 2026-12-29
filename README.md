# WhaleLife 插件：QQ 官方机器人

把 [WhaleLife](https://github.com/iinukami/whalelife) 接入 QQ 开放平台官方机器人（Bot API v2）：单聊与群内 @ 机器人都能对话，走主干公开的 `ctx.channels` 渠道契约，复用模型、人格、会话与记忆。

- 插件 ID：`qqbot`（显示名「QQ 官方机器人」）
- 版本：以 `plugin.yaml` 的 `version` 为准（本文不再重复写死）
- 宿主 API：`1.x`（`apiVersion: 1.x`），依赖服务 `web`；默认模式还会使用 `channels` 渠道服务（休眠兼容模式不使用）
- 许可：AGPL-3.0-only（附加条款见 LICENSE-ADDITIONAL）

## 平台支持

纯 Node 内置能力（全局 `fetch` 与 `WebSocket`），**没有原生模块、没有运行时依赖、没有构建步骤**，TypeScript 由 Node 直接剥离类型执行。

| 平台 | 验证方式 |
| --- | --- |
| Windows（win32/x64） | 冒烟测试 + 试装验证（GitHub 托管 runner） |
| Linux x64 | 冒烟测试 + 试装验证（GitHub 托管 runner） |
| Linux arm64 | 冒烟测试 + 试装验证（GitHub 托管 runner） |
| macOS | 未验证，商店目录也没有 darwin 记录 |

宿主运行时要求 Node 24 及以上（全局 `WebSocket` 自 Node 22 起提供）。

## 安装

1. 在控制台「插件」页安装发行包（商店显示当前 `plugin.yaml` 版本，文件名形如 `qqbot-<版本>.wlpkg.gz`）；Docker 部署直接刷新商店即可，目录是运行时拉的。也可以把本目录放到宿主的 `plugins/qqbot/`。
2. 打开设置页「QQ 官方机器人」，填入 AppID 与 AppSecret，保存后插件会重新连接网关。
3. 点「测试连接」确认拿到 `READY`；页面上会显示连接状态与最近事件。

设置页已按 WhaleLife v0.1.35 的《插件 UI 规范》适配（方案 A1，引入宿主 `/ui/plugin-base.css` 与 `.wl-*` 组件，页面模板仍按需懒加载）。在旧版宿主（`/ui/plugin-base.css` 返回 404）下会自动回退到内置的低优先级样式与 `prefers-color-scheme` 配色，主题跟随 `localStorage('wl-theme')` 与宿主主题消息同步；`AppSecret` 不回显，前端动态内容使用 `textContent` 渲染。

## 在 QQ 开放平台的准备

1. 到 [QQ 开放平台](https://q.qq.com/) 创建机器人，取得 **AppID** 与 **AppSecret**（Token 鉴权已废弃，只用 Access Token）。
2. 申请 **群/C2C 消息事件**权限。`GROUP_AND_C2C_EVENT` 属于特殊 intents，**没有权限时网关以 4013/4014 直接断开**，这不是插件故障。
3. 未上线前只能连沙箱；上线后才对真实用户可见。
4. 单聊要求用户先添加机器人为好友（会收到 `FRIEND_ADD` 事件）。

## 配置项

| 字段 | 说明 | 默认 |
| --- | --- | --- |
| `appId` / `appSecret` | 开放平台凭证；AppSecret 只写不回显 | 空 |
| `enabled` | 关闭后不连接网关，页面与工具仍可用 | `true` |
| `permission` | 回传给主干的权限档位 `off` / `ask` / `full` | `ask` |
| `direct` / `group` | 接收单聊消息 / 群内 @ 消息 | `true` |
| `groupSession` | `member` 每位群成员独立会话；`group` 整群共用一个 | `member` |
| `allowActiveMessage` | 被动回复窗口结束后是否改发主动消息 | `false` |
| `interject` | 生成期间的补充是否并进当前轮 | `false` |
| `interjectWindowMs` | 开轮前的合并窗口（毫秒），`0` 立即回复 | `350` |
| `maxChars` | 单条发送最大字符数（平台硬上限） | `1800` |
| `segmentEnabled` | 拆成多条消息依次发送 | `false` |
| `segmentDirect` / `segmentGroup` | 分段在单聊 / 群聊生效 | `true` |
| `segmentMaxChars` | 单段最大字符数（不超过 `maxChars`） | `300` |
| `segmentMinChars` | 尾段短于该长度并入上一段 | `40` |
| `segmentDelimiters` | 额外分段标点，按字符匹配 | 空 |
| `segmentParagraphs` | 空行（连续两个换行）强制分段 | `true` |
| `segmentIntervalMs` | 相邻两段发送间隔（毫秒） | `400` |
| `segmentMaxParts` | 一条回复最多拆几段，超过整条不发 | `8` |
| `deliveryRetention` | 逐段投递账本保留条数（未完成的永远保留） | `100` |
| `allowUsers` / `allowGroups` | 白名单，留空表示不限制 | 空 |
| `reconnectMaxMs` | 重连退避上限 | `60000` |
| `requestTimeoutMs` | 单次 HTTP 超时 | `15000` |
| `hibernationCompatible` | 休眠兼容模式：开启并重载后只保留发送工具与只读设置页，不连网关、不接收消息；保存后重载生效 | `false` |

配置写在插件数据目录的 `data/config.json`，删除该文件即恢复默认。

## 休眠兼容模式（可选，主干 0.1.35+）

`plugin.yaml` 顶层声明了 `hibernation: true`（旧宿主忽略该字段，插件照常常驻运行）。

**默认模式（`hibernationCompatible: false`）保持完整功能**：注册渠道、建立 QQ 网关长连接、提供 `qqbot` 跨插件服务、注册 POST 设置接口、用 `ctx.effect` 清理。这些能力按主干休眠契约会被宿主 **pin 为常驻**（不会休眠），这是本插件作为聊天机器人的正常状态。

如果只想把本插件当作**主动发送通道**（不需要接收 QQ 消息），可在设置页勾选「休眠兼容模式」保存后**重载插件**（或手动把 `data/config.json` 的 `hibernationCompatible` 设为 `true` 后重载）。开启后：

- 不连接 QQ 网关、不接收 QQ 消息，不注册渠道、不提供 `qqbot` 服务、不注册 POST 设置接口，也不使用 `ctx.effect` 与后台定时器；
- 只注册 3 个静态工具（`qqbot_send`、`qqbot_send_image`、`qqbot_status`）与只读 GET 设置页；工具首次调用时才懒加载凭证并直接走 HTTP 接口发送；
- 设置页变为只读（保存/测试按钮禁用），页面会提示当前处于休眠兼容模式；要回到完整模式，请把 `hibernationCompatible` 改回 `false` 并重载插件；
- 空闲时宿主可按「插件管理 → 插件休眠」的空闲时间释放本插件进程，下一次调用工具或访问页面时自动唤醒。

**注意**：修改 `hibernationCompatible` 后必须重载插件才生效；如果在插件休眠期间修改配置（或配置文件损坏回退默认值），下一次唤醒会因入口不一致被宿主拒绝并需要手动重载插件。

**首次连接默认 `ask`**：只填 AppID 与 AppSecret 时，任何人发来的消息都要先在宿主里确认才会调用工具。想免确认，把权限切成 `full` **并先填白名单**——两个名单都为空时，能联系到机器人的人都会按所选档位进入宿主，影响范围取决于这台宿主启用了哪些工具。

> **密钥卫生**：`appSecret` 只存在于 `data/config.json`（Docker 部署在宿主 `data/plugins/qqbot/data/`），控制台只显示「已保存」、不回显。不要提交进仓库、贴进 Issue 或截图；`.gitignore` 已排除 `data/`。怀疑泄漏就到开放平台重置 AppSecret 再填新值。

## 插话与分段

### 插话（`interject`，默认关闭）

机器人生成回复期间，**同一发送者**再发来的消息并入当前轮，最终只产生一条回复：

- 已写好的答复会被丢弃重答；正在执行的工具调用会跳过并重新判断。
- 群聊换发言人不会插话，那条消息走新的一轮；宿主没有 `openTurn` 时静默退回普通接收路径。
- `interjectWindowMs` 是开轮前的合并窗口，窗口内连发合并成一轮，「刚发完又补一句」不会变成两次回复；代价是每条消息要多等这么久，设为 `0` 恢复立即回复。

### 分段发送（`segmentEnabled`，默认关闭）

模型仍只提交一次完整回复，插件在发送前切分：

- **空行硬边界**：`segmentParagraphs` 默认开启，连续两个及以上换行（含 `\r\n\r\n`）一定拆成不同消息，且不会被 `segmentMinChars` 合并回去。
- **软边界**：`。！？!?；;…` 与单个换行是候选切点，只在累计超过 `segmentMaxChars` 时才切，短回复不会被拆成一句一条。
- **长度兜底**：单段超限优先在换行/空格处断开，没有自然边界就按上限硬切，且不切开代理对（emoji）。
- **不丢字**：切分时各段拼接严格等于原文；发送前去掉每段首尾空白，段落空行只用于切分，不会变成空消息。
- **顺序与额度**：逐段发送，段间等 `segmentIntervalMs`，每段各占一个 `msg_seq`；失败的段不占被动回复额度。
- **上限与失败**：超过 `segmentMaxParts` 段时整条不发（不是截断）；平台明确拒绝记「未送达」，网络中断、超时与 5xx 记「结果未知」，都不自动重试，避免重复投递。
- **逐段账本**：带 `deliveryId` 的回复按段落盘，重入时只补未发送的段；原文指纹或 peer 变化、存在「结果未知」段时一律拒绝，交人核对。设置页「上次发送」显示最近一次结果。

## 会话、工具与服务

| 场景 | peer |
| --- | --- |
| 单聊 | `c2c:<user_openid>` |
| 群聊（`groupSession=member`） | `group:<group_openid>:<member_openid>` |
| 群聊（`groupSession=group`） | `group:<group_openid>` |

工具：`qqbot_send({peer,text})`（按插件分段设置发送，开启后含空行的文本会拆成多条）、`qqbot_send_image({peer, url | path | file_data, file_name?, file_type?})`（URL 直传，或本地文件 / base64 经 `file_data` 上传；`file_type` 按魔数与扩展名推断，可显式指定 1 图片 / 2 视频 / 3 语音 / 4 文件）、`qqbot_status()`。

插件服务 `qqbot`（`apiVersion: "1.0.0"`）：

```ts
ctx.get("qqbot").sendText(peer, text);             // 走配置里的分段规则
ctx.get("qqbot").sendImage(peer, url);             // 公网 URL
ctx.get("qqbot").sendImage(peer, "/path/a.png");   // 本地文件路径
ctx.get("qqbot").sendImage(peer, { path: "/path/a.png" });
ctx.get("qqbot").sendImage(peer, { data: base64, name: "a.png" }); // base64 或 Uint8Array
ctx.get("qqbot").status();
ctx.get("qqbot").listDeliveries();                 // 未完成的投递（不含正文）
ctx.get("qqbot").deliveryDetail(deliveryId);       // 逐段状态与正文
await ctx.get("qqbot").resumeDelivery(deliveryId); // 只补未发送段；存在「结果未知」段则报错
```

## 能力与限制

1. **被动回复窗口**：用户消息事件 60 分钟内有效；单聊每条最多回 4 次、群 5 次（机器人是群主/管理员时平台放宽到 50，本插件取保守值）。开启分段后每段各占一次额度。窗口结束后默认报错，开启 `allowActiveMessage` 才改发主动消息。
2. **主动消息频控**：单聊 10qps/20qpm（未认证 5qps/30qpm）、每用户每天 1000 条；群 60qpm（未认证 30qpm）、每群每天 1000 条。用户可在自己 QQ 里关闭「允许主动发送」，关闭后一律失败。
3. **入站图片**：只收 PNG/JPEG/WebP，单张 ≤4 MiB、单轮 ≤16 张；GIF 与语音转写不做。附件下载失败、超限或格式不支持且正文为空时，整条消息忽略并记日志，不会以空正文交给主干。
4. **出站富媒体**：支持公网可访问 URL，以及本地文件 / base64（`file_data`）上传；单文件上限 10 MiB，本地文件整份读入并 base64 编码，分片上传未实现。
5. **不覆盖频道（guild）**：频道消息、频道私信、Markdown/键盘/按钮卡片都不在本期范围。
6. **读不到好友/群成员列表**，也不能主动加好友。这与 OneBot 版 `qq` 插件能力不同，两者不能同时接同一个 QQ 号。
7. 每个机器人建议只建一条网关连接（`shard: [0,1]`，不分片）。

## 故障排查

| 现象 | 原因 |
| --- | --- |
| 「没有订阅该事件的权限（4014）」 | 开放平台未申请群/C2C 消息权限 |
| 「机器人已下架，只能连接沙箱环境（4914）」 | 机器人被下架 |
| 「机器人已封禁（4915）」 | 被封禁，需申诉解封 |
| 获取 access_token 报 `100016` | AppID 与 AppSecret 不匹配 |
| 获取 access_token 报 `100007` | AppID 无效或机器人状态异常 |
| 发送报 `msg_id 过期` 之类 | 超过 60 分钟被动窗口，或次数用尽 |

网关不可重试的错误会停止重连并在设置页说明原因。

## 开发

```bash
node --test --test-concurrency=1 tests/*.test.ts   # 单元测试，全部假 fetch / 假 WebSocket，不联网
npx tsc --noEmit
```

`index.ts` 是入口（读配置、装配、注册渠道/页面/工具/服务）；`src/` 下按职责拆开：`config` 校验、`segment` 分段、`auth`+`api` 开放平台接口、`gateway`+`events` 网关与事件、`inbound`/`outbound` 收发、`page` 设置页、`tools` 模型工具。

## 发布与提审

打包和发布都由 GitHub Actions 完成，本地不需要准备主仓。

### 发版：推标签触发

1. 改 `plugin.yaml` 的 `version`（同时改 `package.json`），提交并推送到 `main`。
2. 用同一个版本号打标签并推送，避免手抄出错：

   ```sh
   version="$(sed -n 's/^version:[[:space:]]*//p' plugin.yaml | head -1)"
   git tag -a "v$version" -m "qqbot $version"
   git push origin "v$version"
   ```

3. `发布插件包` 工作流核对标签与 `plugin.yaml` 版本一致、跑测试与类型检查、打包、解包自检，再创建正式 Release 并附上安装包、字节数与 SHA-256。
4. Release 建好后自动触发 `投稿前自测`（linux/x64、linux/arm64、win32/x64）：下载正式附件、核对字节数与 SHA-256、从零安装、验证设置页渲染，再从上一个版本升级确认配置与账本保留。

被拦下的情况：标签与版本不一致、测试失败、该标签已有 Release（附件不可改写，须升版重发）。自测是发布之后的验证，失败不会撤回已发布的 Release，要在下一个版本修正。

### 提审：记录必须覆盖目标平台

主仓 `market/catalog.json` 的每条 `verifiedReleases` 都要求 `platform` + `arch`，宿主按「`platform` 相同或 `any`」且「`arch` 相同或 `any`」匹配安装计划。所以提审时要保证记录覆盖声明支持的所有平台：

| 部署方式 | 需要的记录 |
| --- | --- |
| Docker（x64 镜像） | `linux/x64` |
| Docker（arm64 镜像） | `linux/arm64` |
| Windows 桌面 | `win32/x64` |
| macOS | `darwin/x64`、`darwin/arm64`（暂未提供） |

- 本仓库口径：`win32/x64`、`linux/x64`、`linux/arm64` 三条，正好对应 `投稿前自测` 的三个平台。**加平台要有该平台的实测依据**，没验过的平台不要写进去。
- 同一版本里不能同时出现 `any/any` 和具体平台记录，校验器会判「同版本的平台匹配重复」。`any/any` 虽能通配全部平台，但语义是「未分平台验证」。
- 商店目录由宿主运行时从主仓 `raw.githubusercontent.com` 拉取，附件从 GitHub Release 下载；**Docker 容器需要能出网**，否则商店报「暂时无法核对社区插件的审核记录」。

### 更新日志：git-cliff 按提交生成

Release 页面的更新日志由 [orhun/git-cliff-action@v4](https://github.com/orhun/git-cliff-action) 生成，配置在 `.github/cliff.toml`：取**上一个版本标签到本次标签**的非合并提交，按提交标题分组（`feat` 新增、`fix` 修复、`perf`/`refactor` 优化、`revert` 回退、`docs` 文档、`test` 测试、`ci`/`build` 构建与集成、`chore`/`style` 维护，其余归「其它」），并附完整差异链接。

- 提交标题写成 `类型: 说明`（如 `fix: 空行不再变成空消息`）；不写类型也能发版，只是会落到「其它」。改分组规则改 `.github/cliff.toml` 的 `commit_parsers`。
- 安装包信息（文件、字节数、SHA-256、版本、打包器）与兼容性两段由发版工作流直接用 shell 拼，更新日志正文全部来自 git-cliff。
- 检出必须带完整历史与标签（`fetch-depth: 0`、`fetch-tags: true`），否则取不到区间提交。
- 本地预览更新日志：`git cliff --config .github/cliff.toml <上一个标签>..HEAD`（需要装 [git-cliff](https://github.com/orhun/git-cliff)）。

### 冒烟：推代码触发

推任意分支或开 PR 会跑 `冒烟测试`：`linux/x64`、`win32/x64`、`linux/arm64` 三平台的单元测试与 `tsc --noEmit`，外加一次打包预演（产物只作工件保留 7 天，不发布）。

纯文档与 CI 自身配置（`**.md`、`.github/ISSUE_TEMPLATE/**`、`.github/workflows/**`、`.github/cliff.toml`、许可文件）不触发 CI——改一行说明或调一条工作流不必跑一遍全平台测试。

`.github/scripts/` **不在跳过范围**：`build-package.sh` 与 `verify-package.mjs` 参与打包，`selftest-*.mjs` 与 `trial-check.mjs` 参与自测，改坏了要靠普通 CI 或下次发版前发现，代价太大。

### 商店试装检查：手动触发

`商店试装检查` 不跟推送跑也不定时跑，需要时在 Actions 里手动触发：按公开目录里本平台的记录下载正式附件、核对字节数与 SHA-256，装进临时宿主检查插件状态、设置页渲染与清理。三个平台跑同一份 Node 驱动（`.github/scripts/trial-check.mjs`），待测版本从公开目录读取而非写死。

它验证的是「商店里已发布的那个版本还能不能装」，跟本次提交无关，所以不跟着每次推送跑；发版后的 `投稿前自测` 会在三个平台上对新版本再做一遍从零安装与升级。

### 本地打包

打包器在主仓，本仓用 `.github/scripts/build-package.sh` 按固定引用拉取：

```sh
bash .github/scripts/build-package.sh . /tmp/qqbot-dist        # 默认主仓 v0.1.15
```

- 输出目录必须在**插件目录之外**，否则打包器报「请选择插件目录以外的输出位置」。
- 文件名由插件 ID 与 `plugin.yaml` 版本决定，形如 `qqbot-<版本>.wlpkg.gz`。
- 只有与 `plugin.yaml` 版本一致的**正式** Release 才挂这个附件；投稿与复审按主仓 `market/community-packages.md` 走。
- `.github/` 不进发行包（打包器排除点号开头的路径），`README.md`、`AGENTS.md`、`tests/` 会进包，所以文档改动只随**下一个版本**生效。

## 许可

Copyright (c) 2026 iinukami and contributors. AGPL-3.0-only；文件声明指向 LICENSE-ADDITIONAL 的材料另适用其中第 7 条附加条款。详见 [NOTICE.md](NOTICE.md) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
