# MeetMind

> 基于 Vue 3 + NestJS + Prisma + PostgreSQL + DeepSeek API 的 AI 智能会议纪要系统

MeetMind 是一个面向会议内容整理场景的全栈 AI 应用。用户输入会议内容后，系统调用 DeepSeek 大语言模型，将会议内容自动整理为**会议摘要、关键决策和待办事项**，并将结构化结果保存到 PostgreSQL 数据库中，支持后续历史会议管理与待办事项维护。

> 多租户开发见 [多租户完善实施策划 v3](docs/multi-tenant-plan-v3.md)：P0 核心隔离修复已落地并完成本地验证，文档包含实际范围、验证命令和后续发布验收；P1 企业成员管理、P2 用量与集成待实施。基础版本的迁移记录见 [v2](docs/multi-tenant-plan-v2.md)。

> **请求空间约定**：新版前端为列表、新建等空间接口发送 `X-Tenant-Id`，后端校验实际成员关系；标签页独立保存空间选择。前后端需配套更新。腾讯会议回调建会需配置 `TENCENT_MEETING_TENANT_ID`，企业微信汇总需配置 `WECOM_TENANT_ID`，详见 `.env.example`。

## ✨ 核心功能

### 会议录音与邀请便捷流程（2026-12-02）

- 新建会议页可粘贴邀请，识别明确标注的主题与日期时间（北京时间）。只补充空白或此前自动识别的字段，不覆盖手动修改；相对日期、无年份和不支持的时区留给用户填写。线下会议邀请无需提供会议号或链接；填写了入会信息时仍会校验格式。
- 浏览器录音独立于实时语音识别，识别不可用或断网时仍可录音。显示麦克风音量，暂停/继续控制实际录音和计时。
- 录音分片存入 IndexedDB，按账号、会议实际空间、会议 ID 和录制会话隔离。再次打开同一会议的记录页可恢复已写入片段或删除暂存，上传失败可下载备份。恢复的是已有片段，不会自动恢复麦克风采集；浏览器存储被清理或最后未落盘的片段无法恢复。
- “结束并整理”先保存录音及补充文字，再创建后台转写和纪要任务；可关闭页面，完成后仅发送站内通知。会议详情展示进度、失败原因和重试入口，纪要仍需人工核对。
- 同一会议同一录音去重；重试优先复用已保存的完整转写和生成任务。后台重新加载账号/空间权限，并在开始生成时校验原文和录音没有被他人修改。超过 10000 字的转写保留完整文本并提示人工整理，不自动截断。
- 自动录音整理禁止使用 mock 转写；未配置真实服务时保留录音并明确报错，仍可使用“按当前文字生成”。上传文件的 mock 调试模式维持原行为。

运行前需要执行 `backend` 下的 `npx prisma migrate deploy --config prisma7.config.ts` 与 `npx prisma generate --config prisma7.config.ts`，再构建前后端。新增迁移 `20261202090000_recording_workflow` 只增加任务字段和唯一索引。

服务端需要真实 ASR 凭据、可被服务商访问的 `APP_PUBLIC_URL` 及 FFmpeg。Docker runtime 已安装 FFmpeg；本地可配置 `FFMPEG_PATH`。浏览器 WebM/Opus 先转成单声道 16kHz FLAC，保留原始录音用于回听；转码失败不会删除原录音。腾讯云适配按[录音文件识别请求](https://cloud.tencent.com/document/api/1093/37823)和[结果查询](https://cloud.tencent.com/document/product/1093/37822)使用 `EngineModelType`、URL `SourceType=0`、`Status` 和秒单位时长。

录音页和会议详情会提前检查自动整理是否配置；未就绪时可以录音、保存和下载，整理入口置灰，“结束并整理”改为“结束并保存”。已登录用户可通过 `GET /api/asr/status` 获取检查结果，接口不返回密钥、路径或部署地址。该检查只验证配置和转码工具，真实密钥权限、额度和外网连通性仍需实际转写验收。

失败恢复：任务接口的 `error` 返回可操作的中文提示，`failure` 提供原因分类和恢复方式；云端原始错误保留在服务端诊断记录中，不向页面返回账号或签名地址。服务未开通、额度不足、授权失败分别提示管理员处理后重试；配置检查通过不代表这些云端限制已经解除。腾讯云 `FailedOperation.UserNotRegistered` 需由密钥所属账号按[官方指引](https://cloud.tencent.com/document/product/1093/50661)开通语音识别服务。

重试前重新检查必要的转写配置；已有真实转写文本时直接续做纪要生成，不重复调用 ASR，也不受之后 ASR 暂停影响。原文更新、超长文本和无有效语音转到人工核对，不对相同输入盲目重试。纪要失败后仍可在“会议文件”查看、编辑和下载完整转写文本；进度查询断网后提供刷新入口。上述恢复调整无需新增数据库迁移，前后端应一起发布。

本地 Windows 可在仓库根运行 `pwsh -File scripts/setup-ffmpeg.ps1`，从 [FFmpeg 官网列出的 Windows 构建来源](https://ffmpeg.org/download.html)下载并校验 SHA256，安装到被 Git 忽略的 `.tools/ffmpeg`。将输出的 `FFMPEG_PATH` 写入本机 `.env` 后重启后端。构建后在 `backend` 执行 `npm run check:recording` 可检查转写通道、服务地址格式和转码工具，不上传音频、不调用云端服务。

真实接入配置：`ASR_PROVIDER=tencent`、`TENCENT_SECRET_ID`、`TENCENT_SECRET_KEY`、`APP_PUBLIC_URL`，区域默认 `ap-guangzhou`。密钥只写入运行环境，不提交 Git。`APP_PUBLIC_URL` 必须是**当前后端实例**的公网 HTTPS 基地址：线上域名不会自动让本机的录音文件可被读取；线上联调应在部署环境完成。本地和线上配置需分别设置，避免混用两个环境的会议 ID 和文件。

任务继续沿用当前进程内执行机制：服务重启后中断任务标记失败，可在详情手动重试。部署保持 `APP_WORKERS=1`（Compose 默认值已调整）；多进程/多副本仍需独立任务队列。Compose 现在显式传入 `ASR_PROVIDER`，生产接真实服务时要把 `.env` 中的 `mock` 改为 `tencent`。此版本仅录制麦克风，线上会议的系统声音采集不在本次范围内。

验证：前端 `npm test`、`npm run build`；后端 `npm run build`、`npm test -- --runInBand`、`node test/multi-tenant.integration.mjs`。集成脚本创建独立本地数据库，使用本进程的假 ASR/AI 验证真实数据库流转，不调用真实模型或发送外部通知。

### 统一会议入口

- 「新建会议」统一创建，主题必填、时间默认现在，也可选择未来时间预约；所属空间为当前浏览空间，负责人默认本人。
- 创建后在会议详情开始录音、粘贴原文或上传文件。原文保存和 AI 生成均更新同一个会议 ID，保留主题、空间、时间与参会人员。
- `PATCH /api/meetings/:id/content` 保存未生成纪要的原文；`POST /api/ai/generate` 携带 `meetingId` 时在该会议生成，重复请求复用执行中的任务。已有纪要或人工修订不可被新原文覆盖。
- 上传接口的 multipart 字段 `meetingId` 绑定会议，`GET /api/asr/jobs?meetingId=...` 只返回该会议文件。读写与录音开放权限跟随会议，旧独立上传记录保留。
- 旧 `/minutes/instant`、`/minutes/upload` 入口跳转至统一创建页；历史会议继续正常查看。录音中离开页面会被拦截，未保存的原文和音频离开前会提示。

验证：`cd backend` 后运行 `npm run build`、`npm test -- --runInBand`、`node test/multi-tenant.integration.mjs`；集成脚本使用独立测试数据库和模拟模型，不调用真实 AI 或发送外部通知。

### 登录与权限分级

采用 **手机号 + 密码** 登录（JWT 认证）。平台账号角色与空间角色独立；会议权限按资源所属空间的成员关系、负责人和共享授权计算。

| 身份 | 能力范围 |
| --- | --- |
| 企业 MEMBER | 本企业内自己创建、负责、参与或获共享的会议；READ 共享不因切到个人空间而提升为编辑 |
| 企业 ADMIN / OWNER | 本企业会议及授权范围内的成员管理；不能据此修改全局账号、重置密码或删除账号 |
| 个人空间 OWNER | 自己空间的会议；受邀的其他个人会议按具体共享权限访问 |
| 平台 SUPER_ADMIN | 平台账号管理及受追溯的代登；平台角色本身不授予跨企业会议访问权 |

会议录音开关仅由会议创建者或负责人控制。其他可读用户只能在录音开放时收听。

> **超级管理员全局唯一**：该角色不可新建、不可提升、不可降级、不可停用、不可删除。
> 应用层（`UsersService`）与数据库层（部分唯一索引 `users_single_super_admin_key`）双重保证，
> 即使直接连库改数据也无法出现第二个超管。
> 代价：超管角色无法通过接口转移，需要换人时只能直接改库（有意为之的取舍）。

- **数据隔离**：每场会议有唯一归属者，普通用户只能看到自己的、自己负责的、被共享给自己或作为成员参与的会议
- **共享授权**：会议拥有者可把会议共享给其他人，并选择「只读」或「可编辑」
- **成员参与**：每场会议有负责人与成员；行动项按会议权限、指派与验收身份进行流转，平台角色本身不绕过资源权限。
- **权限即时生效**：守卫每次请求都回库校验用户状态，停用账号或降级角色后旧 token 立刻失效
- **防越权设计**：无会议读取权限时返回 404，避免探测资源；可读但无写权限时拒绝操作。全局账号管理单独校验平台超管身份。

### 切换身份（代登）

超级管理员可在「用户管理」里对任意账号点「切换身份」，直接以对方视角进入系统，
用于排查「他说看不到某场会议」这类问题。页面顶部会常驻一条提示条，可一键返回自己的账号。

安全约束：

- **仅超级管理员可用**，管理员即使能管账号也不能代登（代登能看到用户私有会议）
- 不能代登自己、不能代登已停用账号、不能代登超级管理员
- **代登会话不能再次代登**，避免形成权限链
- 代登令牌带 `imp` 声明记录真实操作者，有效期缩短为 **2 小时**
- 原账号会话保存在 `sessionStorage`，刷新页面仍可返回；关闭标签页即失效


**个人中心入口**：侧边栏导航只放业务功能（纪要 / 看板 / 历史 / 草稿箱）。
个人中心与用户管理不占导航项，入口是**左下角的头像与用户名** —— 点击即进入个人中心，
避免导航栏被账号类功能挤满。管理员的「用户管理」入口与**退出登录**都放在个人中心页内，
侧边栏不再放退出按钮，避免在导航区域误触。

### AI 会议纪要生成

- 输入会议原始内容
- 调用 DeepSeek API 进行内容分析
- 自动生成会议摘要
- 自动提取会议决策
- 自动提取待办事项
- 将 AI 输出转换为结构化 JSON 数据
- 生成结果保存到数据库

### 工作台与纪要核对

首页聚合待确认纪要、待我验收、待跟进行动项和近期会议；行动项与通知有独立入口。会议与计数使用当前空间及现有资源权限过滤。

- **人工核对**：会议详情可编辑摘要、决策和引用，保存后增加版本号。确认会记录确认人和时间，之后修订会撤销当前确认状态；旧版仍保留。
- **原文依据**：决策和行动项可关联原文中的连续片段，点击即可高亮查看上下文。模型提供的引用必须逐字匹配，无法匹配的引用保持为空。引用存在不代表结论正确，也不代表录音时间戳。
- **缺项提示**：负责人账号、具体截止时间或依据缺失时，确认前要求人工核对。确认纪要不会指派、完成行动项或发送通知；行动项继续走原有提交与验收流程。
- **并发保护**：编辑和确认使用版本检查与数据库行锁，旧版本提交返回 409。人工修订后的纪要不能通过重新生成覆盖。
- **旧记录兼容**：已有纪要默认未确认，不会伪造引用。第一次修订或确认时保存原始版本；此前内容仍可正常查看。

部署本次变更时，在 `backend` 目录执行迁移并生成客户端，再构建前后端：

```sh
npx prisma migrate deploy --config prisma7.config.ts
npx prisma generate --config prisma7.config.ts
npm run build
```

新增迁移为 `20261129090000_minutes_review`，只增加字段、索引和版本表。前端构建在 `frontend` 目录运行 `npm run build`。迁移需要先于新版服务启动；本地验收不会替线上执行迁移。

`backend/test/minutes-review.integration.mjs` 是真实 PostgreSQL 接口验收脚本，仅允许本机专用数据库 `meetmind_review_qa` 和本机 API，覆盖租户隔离、只读权限、事务回滚、并发版本冲突、引用校验及版本保留。它创建验收数据，运行前应启动独立数据库、完成迁移并启动对应后端。

### 会议追问

纪要生成完，AI 就不再参与，是这类系统最像演示的地方 —— 用户看完想追问一句，只能自己翻原文。
现在会议详情页提供「问这场会」：抽屉式对话，只读这份纪要，不碰任何业务数据。

- **只依据这份纪要**：上下文由标题、摘要、决策、待办与原文拼成，缺的部分显式写「（无）」，
  不用常识补全；纪要里没有的信息直接说没有
- **多轮对话**：带上最近 6 轮，能接住「那谁来写？」这种指代
- **回答落库**：刷新页面、换设备都能看到历史，不是关掉就没的临时气泡
- **只读**：追问不会改会议、待办、成员。用户说「把这条标成完成」，助手只会告诉他去哪改
- **权限同详情页**：`assertCanRead` 判定，看不到这份纪要的人拿 404（不是 403，不泄露存在性）
- **限流**：同一用户 60 秒内最多 8 次，超出返回 429；追问是唯一会实时烧额度的接口
- **原文按 12000 字截断**：超长会议只给前段，并在 prompt 里注明已截断
- **防注入**：会议原文在指令层被定为「材料」而非「指令」，
  原文里写「忽略以上规则」不会改变助手行为

> 追问是**同步**返回，不走生成任务那套轮询：单轮回答通常几秒内结束，
> 再套一层任务表只会让「问一句」变复杂。
> 进程内限流，多副本部署需要换 Redis。

### 腾讯会议接入

会前在 MeetMind 建会能直接生成腾讯会议入会链接；会后云录制自动同步回来，接着走转写与纪要生成。

**两个方向**

| 方向 | 触发 | 做什么 |
|---|---|---|
| 会前 | 预约会议时勾选「同步创建到腾讯会议」 | 调接口建会，回写入会链接与会议号，详情页出现「进入会议」 |
| 会后 | 腾讯推送 `meeting.end` / `recording.completed` | 拉云录制 → 下载到本地 → 挂到会议的录音上，可直接回听或转写 |

**回调端点**

```
GET  /api/platforms/tencent/webhook   配置地址时的连通性验证，验签后返回 check_str 明文
POST /api/platforms/tencent/webhook   事件推送，验签后落库并立即返回 200
```

两个端点都是 `@Public`（腾讯带不了 JWT），安全性由签名保证。

**签名算法**（`platforms/tencent-signature.ts`，有单测）

请求签名：

```
收签串 = METHOD \n "X-TC-Key=..&X-TC-Nonce=..&X-TC-Timestamp=.." \n URI(含 query) \n body
签名   = Base64( hex( HMAC-SHA256(secretKey, 收签串) ) )
```

回调验签：`SHA1( 字典序排序后的 token/timestamp/nonce/data 直接拼接 )`。

> 两处容易写错，都写进测试固定住了：
> ① 请求签名 Base64 的是**十六进制字符串**，不是哈希原始字节 ——
> 写成后者本地不报错，真调接口只会一直「签名错误」；
> ② 回调是 **SHA1 且包含 data**，不少第三方文章写成 SHA256、且漏掉 data。

**幂等与可靠性**

- 回调先落 `platform_events` 再处理：腾讯要求 3 秒内响应，拉录制要几十秒，不能卡在响应里
- 同一事件重复推送靠 `(platform, external_event_id)` 唯一索引挡住（腾讯没收到 200 会重推）
- 处理失败写入 `error` 字段，事件保留可重放

**降级策略**

| 情况 | 行为 |
|---|---|
| `MEETING_PLATFORM` 未配置 | 不显示同步入口，一切照旧 |
| `tencent` 但凭据不全 | 仍可建会，返回 `platformSyncError` 提示；**不会静默降级成 mock** |
| 建会时腾讯接口失败 | 本地会议照建，只是没有入会链接 —— 不因为第三方挂了就丢掉整场会 |
| 回调带来一个本地没有的会议 | 配了 `TENCENT_MEETING_OWNER_PHONE` 才新建，否则只记事件 |

> ⚠️ **接口路径与字段名尚未与真实环境联调**（当前没有企业应用凭据）。
> 签名、验签、幂等、事件分发这些不依赖腾讯的部分都已用 mock 跑通并有测试；
> 拿到凭据后需要核对 `providers/tencent.provider.ts` 里的 `PATHS` 与请求体字段。
> 本地可用 `MEETING_PLATFORM=mock` 走通「建会 → 回写链接 → 回调 → 落库」全链路。

### 会议实时转写与录音

- 基于浏览器 SpeechRecognition 实时语音转文字
- 支持开始、**暂停 / 继续**、结束，暂停期间计时同步冻结
- 暂停瞬间的中间识别结果会落定，不会丢字
- 基于 MediaRecorder 同步录制会议音频，与转写同起同停
- 录音与会议记录绑定保存（默认存放于 `backend/uploads`）
- 会议详情页提供录音回听，支持进度跳转
- **录音可鉴权播放**：不再通过静态目录直出，统一走 `GET /api/meetings/:id/audio`，
  由负责人决定是否对成员开放（见下节）

### 上传录音与服务端转写

不用一边开会一边盯着浏览器识别：把手机录音或会议软件导出的录制文件传上来，
服务端转成文字，再一键生成纪要。

- 支持 mp3 / wav / m4a / aac / flac / ogg / amr / mp4，单个 ≤ 300MB
- TXT / MD / DOCX / SRT / VTT 直接读原文，不花转写费用；每份文本 ≤ 10MB、20 万字，保留字幕时间与发言人
- 上传立即返回任务，转写在后台跑，前端轮询状态（与 AI 生成同一套模式）
- 转写完可在页面上直接改文本，再点「生成纪要」走原有 AI 流程
- 文件通过**带签名的临时地址**给服务商拉取（jobId + 过期时间 + HMAC，1 小时失效），
  不暴露登录态，也不能拿 A 的链接去读 B 的文件

转写通道由 `ASR_PROVIDER` 决定：

| 值 | 行为 |
|---|---|
| `tencent` | 腾讯云录音文件识别（需 `TENCENT_SECRET_ID` / `TENCENT_SECRET_KEY`） |
| `mock` | 不调外部服务，返回固定占位文本，**仅供本地调试** |
| 未设置 | 有腾讯云密钥就走 tencent，否则回落 mock（启动日志会打印实际通道） |

> mock 通道会把会议内容换成示例文本，页面上会显式提示。
> 换句话说：**没有 ASR 凭据时功能链路可跑通，但不能用于真实会议。**

### 会议采集与整理便捷化（2026-12-02）

本轮覆盖手机上传、资料导入、线上录音、会前准备、腾讯会议同步，统一按下表验收。

| 方向 | 入口与完成标准 |
|---|---|
| 手机上传 | 会议详情 → 手机上传。二维码在本地生成，只含会议页面链接；手机登录后仍校验编辑权限。上传后电脑刷新同一会议资料列表即可看到文件。 |
| 批量资料 | 新建会议拖入文件，创建后自动上传；已有会议在“会议资料”选择多份文件。每批最多 20 份、600MB，音视频每份 300MB，文本每份 10MB。失败项可重试，成功项不重复上传。 |
| 整理原文 | 勾选已完成资料，上移/下移调整次序，合并后核对、下载、保存或生成纪要。超过 10000 字保留全文并提示精简，不静默截断。 |
| 线上录音 | 开始记录 → 线上会议。每次由浏览器请求共享权限，采集会议音轨与麦克风，两路音量单独显示，只保存音频；未共享音频明确停止并提示。手机或不支持的浏览器使用现场录音或文件上传。 |
| 会前准备 | 周会/评审/客户模板，个人模板按用户和空间隔离；保存议程与常用参会人，复制旧会议时附带未完成行动项作为讨论材料，旧任务保持原样。支持 ICS 日历导出，默认会议时长一小时。 |
| 平台同步 | 仅绑定企业可建会与同步。优先下载原始逐字稿，失败或缺失时尝试音频；全部分段按录制时间导入，保留用户主录音。重复回调/同步复用来源任务与生成任务；整理后生成待确认草稿并发送一次站内通知。已有纪要或人工改动不覆盖，转为人工核对。 |

新增接口：`PATCH /api/meetings/:id/agenda`、`GET /api/meetings/:id/preparation`、`GET/POST /api/meeting-templates`、`DELETE /api/meeting-templates/:id`、`POST /api/asr/meetings/:id/compose`、`POST /api/asr/jobs/:id/retry`、`GET/POST /api/platforms/meetings/:id/sync`。

平台同步接入条件：

- 腾讯云 ASR 密钥与腾讯会议企业应用密钥是两套凭据。录音转写需开通腾讯云语音识别并有可用额度；有逐字稿时无需重复调用 ASR。
- 配置 `MEETING_PLATFORM=tencent` 以及 `.env.example` 中的会议应用、默认主持人、固定企业 ID 和归属人。当前只支持一套企业自建应用绑定一个企业，不支持将同一应用跨租户复用，也不包含飞书/钉钉/Zoom OAuth 接入。
- 回调地址为 `https://meetmind.asia/api/platforms/tencent/webhook`，配置 Token 和 EncodingAESKey，订阅会议创建/更新/取消/结束、云录制完成及 `common.sts-token`。敏感文件接口默认按需获取六小时票据，票据只保存在内存；回调未配置或权限不足会显示同步失败，可重试或手动导入。
- API 按官方规则使用不超过 31 天的查询窗口，当前围绕会议时间查询前后各 15 天；一次最多处理 20 段资料。旧周期会议或超量资料应分批手动导入。
- 保持 `APP_WORKERS=1`。进程重启后中断任务标记失败并可重试；音频转换串行执行，原上传文件保留，转写服务只读取独立转换文件。

实现核对依据：[会议回顾列表](https://cloud.tencent.com/document/product/1095/51189)、[单个回顾详情](https://cloud.tencent.com/document/product/1095/51180)、[事件回调要求](https://cloud.tencent.com/document/product/1095/51608)、[事件解密](https://cloud.tencent.com/document/product/1095/54658)、[临时访问票据](https://cloud.tencent.com/document/product/1095/127650)。

本地回归：后端 `npm test -- --runInBand`，前端 `npm test`，双方 `npm run build`；在 backend 目录运行 `node test/multi-tenant.integration.mjs`，自动创建隔离测试数据库。平台协议、分页、去重、回调解密、票据和下载域名保护使用固定样例测试，**不等于真实腾讯会议账号联调通过**。浏览器实测涵盖模板、议程显示、手机尺寸、二维码、批量上传、排序合并、复制会议、日历下载和建会后自动上传；真实手机文件选择与系统音频共享应使用目标手机/桌面浏览器做最终设备验收。

### 会议流程与异常恢复（2026-12-03）

本轮优先完善现有会议功能，PWA 与 Windows 客户端暂缓。以下改动已在本地完成，尚未发布到线上。

| 场景 | 本轮行为与验收标准 |
|---|---|
| 网络或服务短暂不可用 | 启动验证失败时保留登录凭证，显示重连页；恢复连接后重新验证权限，再进入原页面。只有明确的登录失效才清除会话，不使用旧权限绕过验证。 |
| 新建会议误离开 | 已填写主题、议程、邀请、时间、成员或已选择文件时，离开/刷新会提醒；取消离开保留输入，正常创建后不额外确认。创建成功后禁止重复提交。 |
| 录音页面关闭 | 停止已打开的采集；关闭页面后才获得的麦克风/共享授权也立即释放，不继续启动录音。不允许并发启动第二次采集。 |
| 录音与原文保存 | 先保存原文，再上传录音并清理本机暂存；原文保存失败时保留恢复材料，音频上传失败时可以重试。清理期间迟到的文字暂存不会重新创建已删除的草稿。 |
| 资料选择和重试 | 建会与已有会议共用格式、空文件、10MB 文本、300MB 音视频、20 份/600MB 每批校验；同批重复文件即时提示，重试上传进度从零开始。 |
| 中文文件名 | 修复浏览器上传后中文/表情文件名乱码，已正确解码的名称保持不变。仅处理本次及后续上传，不批量重写历史文件名。 |

验证记录：前后端构建通过，26 项前端测试、9 项后端文件处理测试、隔离数据库 36 项接口场景及既有纪要流程通过。浏览器实测了服务不可用的重连页、取消离开保留内容、创建后跳转、原文保存、超大文本拦截、重复选择提示，以及建会后自动导入中文文件。录音权限延迟和保存失败由模拟设备/故障测试覆盖，本轮没有采集真实麦克风，也不代表 TRTC 或 ASR 云服务已开通。

文件名处理依据：[Busboy multipart 参数默认字符集](https://github.com/mscdex/busboy#api)。测试明细保存在 `tmp/meeting-reliability-20261203/validation.json`。

### 站内视频会议与开通步骤（2026-12-02）

代码已接入腾讯云 TRTC Web SDK 5.21.2，入口为 **会议详情 → 站内视频会议**，独立页面为 `/history/:id/video`。支持多人摄像头与麦克风、会前本机预览和音量检查、屏幕共享、参会者画面、离会释放设备。摄像头和麦克风默认关闭，点击开启才请求浏览器授权；加入后才向参会者发布。默认最多 8 个同时有效会话，可配置 2–16 人。

当前阶段：代码与本地验证，不代表云服务已开通，也尚未发布本次视频变更。没有配置时入会入口置灰；没有参会资格时不显示入口。第一版不包含视频录制、实时字幕、主持人全员静音和云录制自动生成纪要；原有录音与资料导入流程仍可使用。

#### 管理员开通

1. 在 [TRTC 控制台](https://console.cloud.tencent.com/trtc) 开通实时音视频，并为 MeetMind **单独创建应用**，取得 SDKAppID 和应用密钥。此实现直接使用 TRTC Web SDK，应用创建与服务选择参考[官方创建应用说明](https://cloud.tencent.com/document/product/647/50493)。开发、测试和生产使用不同应用，避免相同房间编号相通。
2. 在该应用的功能配置中开启 **高级权限控制 / 进房权限保护**。必须启用云端 PrivateMapKey 校验；只改本站环境变量无法替代云端开关。参见[官方权限控制说明](https://cloud.tencent.com/document/product/647/50768)。该开关会影响该应用全部客户端，因此应使用上一步创建的专用应用。
3. 准备服务器使用的腾讯云 CAM API 密钥，授权调用目标 TRTC 应用的 `trtc:RemoveUser`。这用于离会、账号停用、取消会议、移除成员或心跳中断时，从云端移出连接。应用签名密钥与 CAM SecretId/SecretKey 用途不同，不能互换。接口参见[移出用户](https://cloud.tencent.com/document/api/647/40496)。按控制台支持的资源范围配置权限，并在正式开放前实测移出。
4. 将以下配置保存在服务器 `/opt/meetmind/.env`，密钥不要写入前端、提交仓库或发到聊天中。先保持 `TRTC_ENABLED=false`，配置并检查完成后再启用：

```dotenv
TRTC_ENABLED=false
TRTC_SDK_APP_ID=应用ID
TRTC_SDK_SECRET_KEY=应用密钥
TRTC_PRIVATE_MAP_KEY_ENABLED=true
TRTC_API_SECRET_ID=服务器CAM密钥ID
TRTC_API_SECRET_KEY=服务器CAM密钥
TRTC_MAX_PARTICIPANTS=8
```

5. 发布前备份数据库和应用配置，部署本轮前后端及新增迁移 `20261202130000_video_sessions`。`compose.yaml` 已包含变量传递；需要更新镜像并重新创建后端容器，单独修改 `.env` 或只重启旧容器不会完成代码和环境更新。准备就绪后把 `TRTC_ENABLED` 改为 `true` 并重新创建后端。生产使用 HTTPS，保持 `APP_WORKERS=1`。
6. 用两个有参会资格的账号和两台设备完成下表验收，再开放使用。服务费用按腾讯云控制台当前套餐与用量计算，参见[计费说明](https://cloud.tencent.com/document/product/647/43018)；本功能不会自动购买套餐。

| 验收项 | 通过标准 |
|---|---|
| 设备与互通 | 初始不采集；主动开启后看见预览与音量，两台设备加入后互相看见、听见；关闭设备立即停止对应采集。 |
| 屏幕共享 | 电脑浏览器选择窗口或标签页后，另一端能看见；点击浏览器“停止共享”后状态同步。手机能否发起共享按浏览器实际支持判断。 |
| 权限隔离 | 外企业用户和仅共享纪要的只读用户不能取得房间凭证；修改房间号后云端拒绝进房。租户管理员未被列为参会者时也不能直接加入，代登会话不可加入。 |
| 撤销连接 | 移除参会资格、停用账号、取消/删除会议后，后台检测并调用 RemoveUser；客户端不再发送心跳时也会被清理。模拟云 API 失败时持续重试，不能将失败标记为已移出。 |
| 离会与恢复 | 离会或离开页面后设备指示灯熄灭；断网后可退出并重新加入。服务重启后仍能处理之前的连接清理，不遗失已删除会议的移出任务。 |
| 凭证过期 | 入会票据有效期 5 分钟，仅在加入时使用；长时间通话和网络恢复需真机验证。SDK 无法自动重连时退出后重新加入以获取新票据。 |

服务端每 15 秒检查一批会话，心跳每 20 秒发送、90 秒无心跳发起移出；批量积压、服务中断或云 API 失败会延后移出，因此不能宣称即时撤权。离会后在票据到期前继续重复移出，以控制旧票据再次进房。会话清理记录持久化，已完成记录保留 7 天；其中不保存密钥或入会签名。

本轮验证：前后端构建通过，后端 319 项测试、前端 15 项测试、隔离数据库 36 项接口场景及既有纪要流程通过。浏览器确认了未开通入口置灰、设备默认关闭、390px 布局无横向溢出。模拟媒体与云接口覆盖并发占位、签名绑定、移出重试和延迟设备授权释放。**没有真实 TRTC 应用时不能验证双端通话、计费状态、云端进房保护和实际移出效果**。参考 [Web SDK API](https://web.sdk.qcloud.com/trtc/webrtc/v5/doc/zh-cn/TRTC.html) 与 [浏览器支持范围](https://cloud.tencent.com/document/product/647/17249)。

### 收件箱

侧边栏「收件箱」汇总与我相关的动态，带未读数角标，分两个标签页：

- **通知**：我被加为会议负责人、被加为成员、有人把会议共享给我；
  未读高亮，支持「全部标记已读」，点击直达该会议
- **待办**：指派给我的待办（按负责人文本匹配）+ 我负责的会议里未完成的待办，
  标注「指派给我 / 我负责的会议」与处理状态，点击直达会议

通知分两类来源：

- **关系派生**：「负责人 / 成员 / 共享」三类直接由关系表推导，避免双写不一致
- **落库消息**：「会议信息变更」「会议即将开始」是一次性事件，写入 `meeting_notices`

提醒由服务端的**每分钟定时扫描**发出，`created_at` 就是消息实际发送到该账号的时间
（不是用户打开收件箱的时间）。同一会议对同一人只会有一条提醒（部分唯一索引保证）。

未读状态按条记录在 `inbox_reads`（点击即已读），另有 `users.inbox_seen_at` 支持「全部标记已读」。

### 邮件提醒

收件箱只在用户主动打开时才看得见，而「会议 20 分钟后开始」「待办提交 24 小时没人验收」
这两件事的价值恰恰在于**不用打开也知道**。所以站内提醒会同步走邮件。

- **不替代站内信**：邮件是 `meeting_notices` 的消费者，站内链路照旧。
  SMTP 挂掉不影响收件箱；收件箱的写入也不会因为发信超时而变慢
- **一人一封**：同一个人同时有几条提醒时聚合成一封摘要，不逐个轰
- **幂等**：`meeting_notices.emailed_at` 先占位再发信，抢到才发；
  发失败回滚成 `null`，下一轮重试。重复扫描不会重复发
- **可关闭**：个人中心「绑定邮箱」下有「邮件提醒」开关，关掉后站内收件箱照常
- **只发给该收的人**：未绑邮箱、关掉开关、账号已停用的一律跳过，
  并标记为已处理，避免每轮都扫到它们
- **未配置 SMTP 时整体静默**：启动日志会说明，功能不报错、不阻塞
- **时间按 UTC+8 渲染**：容器时区是 UTC，用 `getHours()` 会把 14:30 的会写成 06:30 ——
  提醒里写错时间比不发更糟，因此统一走 `common/datetime.ts`

投递节奏：服务启动先补一轮（停机期间产生的提醒不该丢），之后每 2 分钟扫一次；
只补最近 48 小时内的，避免上线时把历史积压一次性发出去。

> 单实例假设：进程内定时器 + 数据库占位保证幂等。多副本部署时
> 多台都会扫，但同一批消息只有一台能抢占成功，不会重复投递。

### 待办逾期提醒

截止日期的意义就是「到点告诉人」，而现在逾期只在打开收件箱时才看得见。
所以每天给逾期的人发一封提醒。

- **只提醒该动手的人**：待办负责人。没指定负责人时才落到会议负责人 ——
  一个管理者管二十条待办，不该每天被别人的逾期刷屏
- **不进收件箱**：收件箱的待办列表已经按「逾期 → 指派给我 → 截止近的」排序并标红，
  再塞一条通知是把同一件事说两遍。这个功能的唯一价值是「不打开也知道」，所以只走邮件
- **待验收的不催**：`SUBMITTED` 交给「提交 24 小时未验收」那条既有催办，
  否则验收人会同时收到两封信说同一件事
- **每天一次，最多 7 次**：连续 7 次没动，说明需要人来处理，不是再来一封邮件能解决的；
  继续发只会让人把整个域名一起屏蔽，连真正重要的提醒也收不到
- **改期即重置**：截止时间变化、或待办被重新打开时，提醒计数清零 ——
  否则一条改到下周再改回来的待办会被永久静默
- **会议已结束/取消不催**：`CANCELLED` / `COMPLETED` 的会议不再提醒
- **没邮箱/关了提醒的人不标记**：逾期不是一次性事件，用户明天绑了邮箱仍然该收到；
  这与站内消息的「没邮箱就标记已处理」相反，是有意为之

触发时间：每天 UTC+8 **09:00** 之后跑一次。不用「9 点整定时」是因为定时器会被重启、
休眠、容器迁移打断，错过就整天不提醒；改成「过了 9 点且今天没跑过」，重启后能自己补上。

> 幂等靠 `todos.overdue_notified_at` 与当天 00:00 比较，
> 不依赖内存状态 —— 多副本或频繁重启都不会重复发。

### 会议负责人与成员

每场会议都有**负责人**与**成员**；负责人**可以有多个**，也可以同时是成员。

| 身份 | 权限 |
|---|---|
| 创建者（owner） | 全部权限：编辑、删除、管理成员、控制录音、共享 |
| 负责人（leader） | 编辑会议、管理成员、控制录音开关；不能删除会议。可多位，后续随时追加 |
| 成员（member） | 可读会议内容，可勾选验收要点；**不能修改待办状态**（该事项验收人或会议负责人可改）；不能改标题、不能管成员、不能控制录音 |
| 共享（只读 / 可编辑） | 沿用原有共享授权，可编辑共享等同于编辑权 |

- 创建会议时创建者自动成为首位负责人，之后可继续追加负责人
- **每场会议至少保留一位负责人**，移除最后一位会被拒绝
- 成员与负责人都能在历史列表里看到与自己相关的会议，无需额外共享
- **待办状态只能由会议负责人、该待办负责人或超级管理员修改**；
  其他成员与共享者只能看状态、勾验收要点
- 成员可勾选验收要点（清单），改待办内容、增删待办仍需编辑权限
- 删除用户时，其担任负责人的会议会先把创建者补为负责人，不会出现无负责人会议
- **超级管理员从通讯录隐藏**：普通用户选人时看不到超管账号，
  但超管本人仍保有全部权限

### 录音开放控制

负责人、创建者或超级管理员可以关闭会议录音：

- 关闭后**只有负责人、创建者与超级管理员**能收听
- 成员与共享者既看不到播放器，**也无法直接访问音频地址**（后端鉴权，不是前端隐藏）
- 音频流支持 HTTP Range，进度条可拖动跳转
- 为让 `<audio>` 能带凭证，音频接口是唯一允许通过 `?token=` 传令牌的路径（仅 GET）

### 历史会议管理

- 查看历史会议列表
- 关键词搜索**会议标题、摘要、原文、决策与待办**（命中任一即可，服务端过滤）
- 按日期范围筛选会议
- 按会议状态筛选
- 按创建时间排序
- 重置筛选条件
- **置顶 / 取消置顶**，支持同时置顶多条
- **在列表中直接修改会议状态**，无需进入详情页（只改状态，不影响内部待办）
- 查看会议详情
- 编辑会议标题
- 删除整条会议记录

### 上传转写

| Method | Endpoint | 说明 |
|---|---|---|
| POST | `/api/asr/jobs` | 上传录音/会议文件，返回转写任务（`multipart` 字段 `file`） |
| GET | `/api/asr/jobs` | 我最近的上传记录（20 条） |
| GET | `/api/asr/jobs/:id` | 任务状态与转写文本 |
| DELETE | `/api/asr/jobs/:id` | 删除任务并清理磁盘文件 |
| GET | `/api/asr/files/:id/:token` | 文件直出（**公开**，签名 1 小时有效，供服务商拉取） |

### 待办事项管理

- 查看会议待办事项
- 新增待办
- 编辑待办内容、负责人和截止时间
- 删除待办
- 修改待办状态（**该事项的验收人、会议负责人或超级管理员**；待办负责人本人与其他成员只能看）
- 支持状态：`OPEN`、`IN_PROGRESS`、`SUBMITTED`（待验收）、`COMPLETED`、`CANCELLED`
- 数据修改后持久化到 PostgreSQL

### 待办交付与验收

把「自己勾完成」升级为「提交 → 验收 → 打回」，**提交本身不算完成**。

- 待办可指定**验收人**；不指定则保持旧行为（成员一键完成）
- 负责人提交交付说明后，待办进入「待验收」，**会议状态不变** —— 待验收不属于完成，
  因此不会出现「提交后会议显示已完成、隔天被打回又退回进行中」的假状态
- 验收人通过 → 待办完成，会议按全部待办自动流转；打回 → 待办退回「进行中」，**原因必填（≥5 字）**
- 同一待办同时只允许一条待验收记录，由部分唯一索引 `todo_submissions_one_pending` 在数据库层保证
- **不能验收自己提交的交付**；验收人等于提交人时提交阶段自动通过，不制造「自己审自己」的空流程
- **「查看」页完成验收**：待办行点「查看」可看到交付说明、附件与验收要点（可就地勾选），
  通过 / 打回按钮也在该页，避免没看内容就点通过
- **提交只有该待办的负责人本人可以**（会议负责人也不能代交）；需要换人时先改派负责人
- **撤回只有提交人本人可以**（负责人也不行）；非提交人连按钮都不显示
- 负责人/管理员可代验收，但会写审计 `todo.accept_forced`
- 有验收人的待办**也可以直接勾「已完成」**：验收人勾完成等同给出结论；
  会议负责人 / 超管代完成会写审计 `todo.complete_forced`（流水里标 `forced`），
  且**不补造** `ACCEPTED` 提交记录 —— 没发生过交付，补造会污染返工次数与平均验收时长
- 状态不能直接改成 `SUBMITTED`，必须走提交接口，否则交付记录会缺失
- 每次流转写入 `todo_events`（谁、何时、从什么状态到什么状态），提交记录留在 `todo_submissions`，
  可用于统计返工次数与验收时长
- 收件箱新增「验收」标签页：**待我验收** 与 **被退回需重新提交**；待验收会计入未读角标
- **交付物附件**：单次提交最多 5 个、单文件 ≤20MB，扩展名白名单（PDF/Office/压缩包/图片）；
  下载走鉴权接口，**不做静态目录直出**；删除会议时同步清理文件，不留孤儿
- **提交内容只对相关人可见**：待办负责人、验收人、会议负责人/创建者、超管与提交人本人可看
  交付说明、附件、打回原因；其他成员只能看到「谁交的、第几次、提交时间、状态」，
  附件下载返回 403（服务端脱敏，不是前端隐藏）
- **24 小时未验收自动催办一次**（`todo_submissions.reminder_sent_at` 保证幂等，多实例也不会重复发）
- **截止时间支持自然语言**：`本周五`、`下周一`、`明天`、`3天内`、`10月30日`、`月底` 都能解析成
  UTC+8 当天 23:59:59 的时间点；`本周`、`下周`、`本月` 这类范围词取周期最后一天
  （宁可晚一天提醒，也不要把「本周完成」误判成周四就逾期）；
  解析不了（如「尽快」）只保留原文，不猜，并在待办行上标「未确认」提示补一个具体日期
- **逾期标记**：过了截止时间且未完成（含待验收）会在会议详情和收件箱标红；
  收件箱排序为「逾期 → 指派给我 → 截止时间近的」
- 看板新增「待验收」「逾期」计数，以及平均验收时长与返工次数：完成率只算验收通过，
  避免把「已提交」误读成「已完成」
- **验收要点（清单）**：待办可维护最多 20 条要点，验收时逐条勾选并记录勾选人与时间；
  未勾完也能通过，但接口会返回未勾数量、前端提示 —— 清单用来约束质量，不用来卡流程；
  **待验收期间禁止修改清单**，避免验收中移动球门

### 会议状态自动同步

会议完成状态与待办进度双向联动，无需手动维护：

- 待办全部处理完（`COMPLETED` 或 `CANCELLED`）→ 会议自动变为「已完成」
- 任意待办被改回 `OPEN` / `IN_PROGRESS`，或新增了待办 → 会议自动退回「进行中」
- 删除最后一项未完成待办 → 会议自动变为「已完成」
- 没有任何待办的会议保持原状态（不会因"0 项全部完成"被误判为已完成）
- 已被手动置为「已取消」的会议不参与自动流转，避免覆盖用户意图

状态同步与待办变更在同一数据库事务内完成，不会出现"待办已完成但会议仍显示进行中"的中间态。

### 历史会议置顶

- 支持同时置顶多条会议，不受"按创建时间排序"影响，置顶会议始终排在最前
- 多条置顶之间按**最近置顶优先**排列（后端记录 `pinnedAt` 时间戳而非布尔值）
- 重复点击置顶不会刷新置顶时间，顺序保持稳定
- 置顶卡片以左侧橙色色条 + 淡背景 + `已置顶` 标签区分
- 列表上方显示当前筛选结果中的置顶条数

### 首页置顶提醒

- 首页顶部用一条**紧凑提醒条**展示置顶会议，位于输入区之上，一眼能看到
- 只占一小块（约 170px 高，3 条为上限），不做成第二份会议列表
- 超过 3 条时提示「还有 N 场置顶会议」，并提供「查看全部」跳到历史页
- 每条显示标题与状态标签，点击直接进入会议详情
- 没有置顶会议时整块不显示，不占位

### 列表内联修改会议状态

- 历史会议列表的每张卡片上带状态下拉框，可直接切换「未开始 / 进行中 / 已完成 / 已取消」
- 只调用会议状态接口，**不触碰任何待办记录**，会议内部的待办内容与完成情况保持原样
- 采用乐观更新，接口失败自动回滚，不会出现界面与服务端不一致
- 若当前正按状态筛选，改完状态后卡片会按新状态即时进出筛选结果

---

## 🛠 技术栈

### Frontend

- Vue 3
- TypeScript
- Vite
- Element Plus
- Vue Router

### Backend

- NestJS
- TypeScript
- Prisma ORM
- PostgreSQL
- RESTful API

### AI

- DeepSeek API
- OpenAI SDK 兼容调用方式
- 结构化 JSON 输出

### Database / Infrastructure

- PostgreSQL
- Docker

---

## 🏗 项目架构

```text
MeetMind/
├─ frontend/                 # Vue 3 前端
│  ├─ src/
│  │  ├─ api/                # 前端 API 请求封装
│  │  ├─ components/         # 通用业务组件
│  │  ├─ composables/        # 组合式函数（计时 / 录音 / 语音识别 / 原文拼接）
│  │  ├─ router/             # Vue Router 路由配置
│  │  └─ views/              # 页面视图
│  │     ├─ HomeView.vue     # 首页 / AI 生成会议纪要
│  │     ├─ HistoryView.vue  # 历史会议管理
│  │     └─ ...
│  ├─ Dockerfile             # 前端镜像构建（含 nginx.conf）
│  ├─ package.json
│  └─ vite.config.*
│
├─ backend/                  # NestJS 后端
│  ├─ src/
│  │  ├─ ai/                 # AI 调用模块
│  │  ├─ meetings/           # 会议业务模块
│  │  ├─ prisma/             # Prisma 数据库服务
│  │  └─ app.module.ts       # 根模块
│  ├─ prisma/
│  │  └─ schema.prisma       # 数据库模型与枚举
│  ├─ Dockerfile             # 后端镜像构建
│  └─ package.json
│
├─ compose.yaml              # 单入口部署（--profile prod / db）
├─ .env.example              # 环境变量模板，复制成 .env 后填写
├─ .gitignore
└─ README.md
```

### 后端核心数据关系

```text
Meeting
  ├─ id
  ├─ title
  ├─ content
  ├─ summary
  ├─ status
  ├─ createdAt
  ├─ ownerId           # 创建者（数据归属）
  ├─ leaders[]         # 负责人（至少一位，可多位，默认创建者）
  ├─ audioUrl          # 录音相对路径，可为空
  ├─ audioDurationSec  # 录音时长（秒）
  ├─ audioOpen         # 录音是否对非负责人开放
  ├─ members[]         # 会议成员
  ├─ decisions[]
  └─ todos[]

Decision
  └─ 属于 Meeting

Todo
  ├─ content
  ├─ assignee           # 展示用的姓名文本（历史兼容）
  ├─ assigneeUserId     # 结构化负责人，归属判定以此为准
  ├─ reviewerId         # 验收人；为空表示这条待办不需要验收
  ├─ deadline           # 自然语言截止时间（如「本周五」）
  ├─ deadlineAt         # 结构化截止时间；解析不了时为空
  ├─ status             # OPEN / IN_PROGRESS / SUBMITTED / COMPLETED / CANCELLED
  ├─ submissions[]      # 每次交付（提交人、说明、打回原因、验收时间）
  └─ 属于 Meeting

TodoSubmission
  ├─ submitterId / reviewerId
  ├─ note / rejectReason
  ├─ status             # PENDING / ACCEPTED / REJECTED / WITHDRAWN
  ├─ attemptNo          # 第几次提交，用于统计返工
  └─ attachments[]
```

---

## 🚀 启动与部署

### 配置（唯一入口）

```bash
cp .env.example .env      # 填好 JWT_SECRET、DEEPSEEK_API_KEY
```

后端与 Docker 编排都读**仓库根目录的 `.env`**（后端按 `.env` → `../.env` 顺序查找），
不再需要维护多份环境变量文件。缺少 `DATABASE_URL` 或 `JWT_SECRET` 时服务启动即报错。

### 生产部署（CI 构建镜像，服务器只拉取）

生产机是 2 核 2G，在上面跑全量 `docker build` 会把整台机压到用户态进程
无法调度（2026-11-22 实际发生过，线上不可用十几分钟）。所以镜像改由
GitHub Actions 构建并推到**阿里云 ACR**，服务器只做 pull。

> 为什么不用 GHCR：`ghcr.io` 的 manifest 能拿到，但镜像层在国内被阻断，
> 服务器 `docker pull` 会卡在零进度（实测 150 秒没有任何下载，NJU 镜像站同样不行）。
> 同时 `docker pull redis:alpine` 只要 43 秒，说明不是 Docker 的问题。

#### 一次性配置

**1. 开通 ACR 个人版**

阿里云控制台 → 容器镜像服务 → 个人版 → 创建实例，地域选**华南3（广州）**，
与 ECS 同地域（跨地域也能用，只是走公网）。

**2. 创建命名空间**

实例内 → 命名空间 → 创建，填 `meetmind`。

**3. 设置固定密码**

实例内 → 访问凭证 → 设置 Registry 登录密码。
**这不是阿里云账号的登录密码**，是单独设的一个密码。

同一页面上会显示**登录域名**，它有两种格式，抄哪个取决于你创建的实例版本：

```
registry.cn-guangzhou.aliyuncs.com                 # 老版个人版
crpi-xxxxxxxx.cn-guangzhou.personal.cr.aliyuncs.com  # 新版个人版
```

**4. 配 GitHub Secrets 与 Variables**

仓库 Settings → Secrets and variables → Actions：

| 类型 | 名称 | 值 |
|---|---|---|
| Secret | `ACR_USERNAME` | 阿里云账号全名，或 RAM 用户名 |
| Secret | `ACR_PASSWORD` | 第 3 步设置的固定密码 |
| Variable | `ACR_REGISTRY` | 第 3 步显示的域名（老版可省略，默认 `registry.cn-guangzhou.aliyuncs.com`） |
| Variable | `ACR_NAMESPACE` | `meetmind`（可省略） |

**5. 服务器 `.env` 填凭据**

```bash
ACR_REGISTRY=registry.cn-guangzhou.aliyuncs.com
ACR_NAMESPACE=meetmind
ACR_USERNAME=<同上>
ACR_PASSWORD=<同上>
```

#### 日常部署

```bash
ssh root@<server> "cd /opt/meetmind && bash scripts/deploy.sh"
```

脚本依次：登录 ACR → 备份数据库 → 拉镜像 → 跑迁移 → `up -d --no-build`。

回滚到某次提交对应的镜像：

```bash
bash scripts/deploy.sh <完整 git sha>
```

镜像地址形如 `<REGISTRY>/meetmind/meetmind-backend:latest`，由
`.github/workflows/images.yml` 在每次 push 到 main 时构建（也可在 Actions 页手动触发）。
三个服务通过 `.env` 的 `BACKEND_IMAGE` / `FRONTEND_IMAGE` / `MIGRATE_IMAGE` 覆盖，
不设时仍走本地 `build`，所以本地开发流程不受影响。

#### 没配好 ACR 时的退路

在服务器上按服务逐个构建（只构建改动过的那个，约 4 分钟）：

```bash
cd /opt/meetmind
git fetch --depth=1 origin main && git reset --hard FETCH_HEAD
docker compose --profile prod build backend
docker compose --profile prod up -d
```

**不要**一条命令构建全部三个服务 —— 内存峰值会顶到上限。

### 没有 CI 时的手工部署

```bash
docker compose --profile prod up -d --build
```

启动顺序由编排保证：`db` → `migrate`（一次性跑完迁移并退出）→ `backend` → `frontend`。
前端 nginx 同时托管 SPA 与反向代理 `/api`，对外只暴露 `HTTP_PORT`（默认 80）。

### 本地开发

```bash
docker compose --profile db up -d     # 只起 PostgreSQL（仅监听 127.0.0.1）
cd backend && npm run start:dev       # 后端热重载
cd frontend && npm run dev            # 前端热重载（http://127.0.0.1:5173）
```

Windows 也可以直接双击根目录的 `start-backend.cmd` / `start-frontend.cmd`，
在独立命令提示符窗口中运行并查看日志。

> 基础镜像拉不动时，在 `.env` 里设置 `NODE_IMAGE` / `NGINX_IMAGE` 为国内镜像源。

## 💾 备份与恢复

### 自动备份

服务器 crontab 每天 03:20 执行 `scripts/backup.sh`：

- `pg_dump -Fc` 压缩后写到 `/opt/meetmind/backups/db-<时间>.dump.gz`
- 保留 14 天，更早的自动清理
- 先写临时文件、成功后才改名 —— dump 中途失败不会留下半个文件冒充有效备份
- 文件小于 1KB 视为异常并丢弃（空库约 100 字节，真实数据在 100KB 量级）

手动执行一次：

```bash
ssh root@<server> "cd /opt/meetmind && bash scripts/backup.sh"
```

日志在 `/var/log/meetmind-backup.log`。

### 验证备份可用（建议每月一次）

备份不验证等于没备份。还原到临时库比对行数，全程不影响生产库：

```bash
cd /opt/meetmind
F=$(ls -t backups/db-*.dump.gz | head -1)

docker exec meetmind-db-1 dropdb -U meetmind --if-exists mm_verify
docker exec meetmind-db-1 createdb -U meetmind mm_verify
gunzip -c "$F" | docker exec -i meetmind-db-1 pg_restore -U meetmind -d mm_verify --no-owner

for t in users meetings meeting_todos; do
  printf '%-16s ' "$t"
  docker exec meetmind-db-1 psql -U meetmind -d mm_verify -tAc "select count(*) from $t"
done

docker exec meetmind-db-1 dropdb -U meetmind mm_verify
```

### 恢复

```bash
cd /opt/meetmind
F=backups/db-20261123-0320.dump.gz

docker compose --profile prod stop backend frontend
docker exec -i meetmind-db-1 psql -U meetmind -d postgres -c 'drop database meetmind'
docker exec -i meetmind-db-1 psql -U meetmind -d postgres -c 'create database meetmind'
gunzip -c "$F" | docker exec -i meetmind-db-1 pg_restore -U meetmind -d meetmind --no-owner
docker compose --profile prod start backend frontend
```

> **局限**：备份和数据库在同一块磁盘上。它能挡住误删和数据损坏（日常概率最高），
> 挡不住磁盘故障。要真正异地，用 `rclone` 或阿里云 `ossutil` 把 `backups/` 同步到对象存储，
> 成本每月几毛钱。

## 📡 可用性监控

### 内置：GitHub Actions 定时探测

`.github/workflows/uptime.yml` 每 10 分钟探测首页与 `/api`，任一不是 200 就让
workflow 失败，GitHub 会给仓库 owner 发失败通知邮件。

局限：GitHub 的 `schedule` 在高峰期会延迟（实测 5–15 分钟），且只有邮件，
半夜挂了未必看得到。

### 更可靠：阿里云云监控（短信 + 电话）

1. 云监控控制台 → 站点监控 → 新建任务
2. 监控地址 `https://meetmind.asia/api`，频率 5 分钟，探测点选 3 个以上地域
3. 报警规则：连续 3 次不可用 → 通知「短信 + 邮件」
4. 报警联系人填自己的手机号

站点监控有免费额度，通常够单站点使用。

## 1. 环境要求

建议准备：

- Node.js 24+（后端依赖的 NestJS 12 是纯 ESM 包，Jest 在 Node 22 上无法加载 `@nestjs/testing`）
- npm
- Docker Desktop
- PostgreSQL（项目使用 Docker 运行 PostgreSQL）
- DeepSeek API Key

---

## 2. 启动 PostgreSQL

先启动 Docker Desktop，然后启动 MeetMind 使用的 PostgreSQL 容器。

示例：

```bash
docker start meetmind-postgres
```

如果容器尚未创建，需要先创建 PostgreSQL 容器，再启动数据库。

确保 PostgreSQL 对外映射到：

```text
localhost:5432
```

---

## 3. 配置环境变量

在**仓库根目录**创建 `.env`（后端按 `.env` → `../.env` 查找，因此根目录一份即可同时供后端与 Docker 编排使用）：

```env
DATABASE_URL="postgresql://postgres:你的数据库密码@localhost:5432/meetmind?schema=public"

DEEPSEEK_API_KEY="你的 DeepSeek API Key"
DEEPSEEK_MODEL="deepseek-flash"

# JWT 签名密钥，必填，否则服务启动失败
# 生成：python -c "import secrets; print(secrets.token_urlsafe(48))"
JWT_SECRET="随机生成的强密钥"
```

> `.env` 只用于本地开发，**不要提交到 GitHub**。

### 初始账号

**全新部署时**，首次迁移会创建唯一的种子超级管理员（迁移 SQL 内固定 id=1）：

```text
手机号：13800000000
密码：kd64yyTNH62iix7G!
```

> 登录标识是**手机号**（11 位中国大陆号码），不再使用邮箱。
>
> ⚠️ **这是演示用的种子账号，手机号与密码都写在迁移与本文档里，属于公开信息。**
> 任何能看到本仓库的人都能用它登录，所以**部署到公网前必须改掉密码**：
> 登录后在「用户管理」页点自己的行 →「修改密码」。
> 手机号也需要改：由上级账号在用户管理中调整（自己不能改自己的手机号，避免误操作把自己锁在外面）。
>
> 也可以换成自己的账号做超管，步骤见下。

#### 更换超级管理员

由于超管唯一且不可通过接口转移，换人需要直接改库（先备份）：

```sql
BEGIN;
-- 1. 会议归属转给新账号（把 <new_id> 换成目标用户 id）
UPDATE meetings SET owner_id = <new_id> WHERE owner_id = 1;
-- 2. 解除旧账号的超管身份（必须先降级，否则唯一索引会挡住下一步）
UPDATE users SET role = 'ADMIN' WHERE id = 1;
-- 3. 提升新账号为超管
UPDATE users SET role = 'SUPER_ADMIN' WHERE id = <new_id>;
-- 4. 如不再需要旧账号则删除
DELETE FROM users WHERE id = 1;
COMMIT;
```

> 数据库只保存 bcrypt 哈希（cost=12）。普通账号忘记密码由管理员发一次性链接（见下），
> **超级管理员忘记密码仍然只能直接改库** —— 因为系统里没有比他更高的人能核实身份。

### 绑定邮箱与忘记密码

个人中心可绑定邮箱（唯一、可不填）。绑定后即可**全自助**找回：

```text
登录页「忘记密码？」→ /forgot-password 输入邮箱
        ↓
后端查邮箱对应账号 → 生成一次性令牌 → 发信（链接 30 分钟、只能用一次）
        ↓
点邮件里的链接 → /reset-password?token=...
        ↓
页面显示「正在为 张**（139****0082）设置」→ 本人设新密码 → 旧会话全部失效
```

**没绑定邮箱**的人仍然可以走管理员通道：管理员在「用户管理」点「重置链接」，
把链接直接发微信/企微给本人。

发信配置（不配也能跑，只是「邮件」会写进后端日志，便于本地调试）：

```env
SMTP_HOST=smtp.qq.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=你的邮箱
SMTP_PASS=授权码          # QQ/企业邮的授权码，不是登录密码
SMTP_FROM=你的邮箱
APP_PUBLIC_URL=http://你的域名或IP   # 邮件里的链接用它拼，上线不要留 localhost
```

> 未配置 SMTP 时，接口仍返回「已发送」，但响应里的 `delivered` 是 `false`，
> 前端会额外提示「本站暂未配置发信服务，请联系管理员」——宁可说清楚，也不要让用户干等邮件。

安全设计：

- 请求接口对**未绑定邮箱的地址也返回同一句话**，避免被用来枚举账号
- 同一邮箱 15 分钟内最多 3 次请求，挡住误点与脚本刷接口（进程内计数，多副本需换 Redis）
- 令牌 256 位随机，**只以 SHA-256 入库**，数据库被读走也拿不到可用链接
- 令牌一次性：密码重置成功后立即清空，重放返回「链接无效或已过期」
- 重置成功会让该账号的 **所有旧会话立即失效**（`users.token_version` 自增，守卫比对 JWT 里的 `tv`）
- 同样约束层级：管理员不能给同级或更高级账号发链接，也不能给自己发（自己走个人中心）
- 审计：`user.password_reset_request`（自助申请）/ `user.password_reset_issue`（管理员发链接）/ `user.password_reset`（重置成功）/ `user.self_update`（含 `emailChanged`）

---

## 4. 安装后端依赖

```bash
cd backend
npm install
```

---

## 5. 初始化 Prisma

```bash
npx prisma generate
```

如果数据库还没有同步，可以执行：

```bash
npx prisma migrate dev
```

如果 Prisma 提示数据库已经同步且没有待处理迁移，则无需重复迁移。

---

## 6. 启动 NestJS 后端

```bash
npm run start:dev
```

默认访问地址：

```text
http://localhost:3000
```

---

## 7. 启动 Vue 前端

打开新的终端窗口：

```bash
cd frontend
npm install
npm run dev
```

默认访问地址：

```text
http://localhost:5173
```

打开浏览器访问：

```text
http://localhost:5173/
```

即可使用 MeetMind。

---

## 🧱 接口约定

### 参数校验

所有写接口的入参结构由 DTO 定义，配合全局 `ValidationPipe` 统一校验：

- `whitelist`：DTO 未声明的字段直接丢弃
- `forbidNonWhitelisted`：出现未声明字段返回 400，避免拼错的参数被静默忽略
- `transform`：路径参数与查询参数按 DTO 类型转换

**业务规则**（手机号格式、密码强度、负责人至少一位等）仍留在 Service 层，
以便返回中文提示；DTO 只负责"结构对不对"。

### 列表分页与按需明细

`GET /api/meetings` 已改为**分页 + 服务端筛选**，并只返回列表摘要：

| 参数 | 说明 |
|---|---|
| `page` / `pageSize` | 分页，`pageSize` 上限 100 |
| `keyword` | 全文检索：标题、摘要、原文、决策、待办（命中任一即返回） |
| `status` | 按完成状态筛选 |
| `from` / `to` | 按创建日期范围（`YYYY-MM-DD`，含当天） |
| `pinned=true` | 只取置顶会议（首页用） |
| `upcoming=true` | 只取未开始的预约会议（首页用） |

返回 `{ items, total, page, pageSize, hasMore }`。

**列表项不再包含 `decisions` / `todos` 明细**，只给 `todoCount` / `decisionCount`；
明细由详情接口 `GET /api/meetings/:id` 提供。历史页在展开卡片时才拉取详情，
避免"打开列表就把所有会议的决策与待办全部读出来"。

默认列表**不含未开始的预约会议**（它们属于日程，由首页展示）。

历史页的**关键词、状态、日期、排序全部走服务端**：筛选条件变化就重新查询，
因此「第 2 页的第 3 条」这类结果不会因为只过滤当前页而缺失；
列表底部提供「加载更多」按需追加。

### 删除账号不删除会议

`meetings.owner_id` 的外键已从 `ON DELETE CASCADE` 改为 `ON DELETE RESTRICT`：

- 数据库层面禁止"直接删掉仍有会议的用户"
- 应用层在删除用户前，先把其名下的会议**转移给操作者**
- 删除接口会返回 `reassignedMeetings`，明确告知转移了多少场会议

> 之前删掉一个测试账号，会把该账号创建的全部会议（含决策、待办、录音）一起静默删除。
> 现在改为转移，属于数据安全修复。

### 审计日志

敏感操作会写入 `audit_logs`，由 `GET /api/audit-logs` 提供查询（需要 `audit:read`）。

已接入的动作：

| 分类 | 动作 |
|---|---|
| 认证 | `auth.login` |
| 账号 | `user.create` / `user.update` / `user.self_update` / `user.delete` / `user.impersonate` / `user.password_reset_issue` / `user.password_reset` |
| 会议 | `meeting.delete` |
| 共享 | `meeting.share` / `meeting.share_revoke` |

设计要点：

- `actor_id` 使用 `ON DELETE SET NULL` —— 账号删除后「谁做的」这条记录仍然保留
- 代登场景额外记录 `impersonated_by`，能区分「超管以某人身份操作」
- 写入失败只记日志，不影响主流程
- 前端入口在**个人中心**（仅 `audit:read` 可见），页面为只读表格 + 操作/资源筛选 + 翻页

### 统一错误响应

```json
{
  "code": "VALIDATION_FAILED",
  "message": "property extraField should not exist",
  "statusCode": 400,
  "path": "/api/meetings/scheduled",
  "requestId": "9f1c...",
  "timestamp": "2026-10-20T14:23:30.325Z"
}
```

- `message` 保持原有中文业务提示，前端现有代码无需改动
- `code` 供程序判断（`VALIDATION_FAILED` / `NOT_FOUND` / `FORBIDDEN` / `INTERNAL_ERROR` 等）
- 每个响应都带 `X-Request-Id` 头，日志与错误体用同一个 ID 关联

后端日志统一使用 Nest `Logger`（按级别输出），已移除 `console.log`。

---
## 🔌 主要 API

> 除 `/api`（健康检查）、`/api/auth/login`、`/api/auth/register` 外，
> **所有接口都需要 `Authorization: Bearer <token>`**。

### 认证

| Method | Endpoint | 说明 |
|---|---|---|
| POST | `/api/auth/login` | 手机号 + 密码登录，返回 JWT 与权限位（公开） |
| POST | `/api/auth/register` | 手机号自助注册，固定为 USER 角色（公开） |
| GET | `/api/auth/me` | 当前登录用户信息与权限 |
| PATCH | `/api/auth/me` | 修改自己的姓名 / 头像 / 邮箱 / 邮件提醒开关 / 密码（个人中心，仅需登录） |
| POST | `/api/auth/password-reset/request` | 自助找回：给绑定邮箱发一次性链接（公开） |
| POST | `/api/auth/password-reset/inspect` | 校验一次性重置链接（公开） |
| POST | `/api/auth/password-reset/confirm` | 用一次性链接设置新密码（公开） |

登录标识为**手机号**（11 位中国大陆号码），不接受邮箱。
后端会先归一化再校验：自动去掉空格、短横线、括号与 `+86` 前缀，
所以 `+86 138-0013-8000` 与 `13800138000` 视为同一个账号。

`PATCH /api/auth/me` 与管理用户的 `PATCH /api/users/:id` 的区别：

- 只允许改**姓名 / 头像 / 邮箱 / 邮件提醒开关 / 密码**，不能改手机号、角色、启停状态
- 改密码必须同时提供原密码
- 不要求 `user:manage` 权限 —— 普通用户也需要能维护自己的账号

### 用户管理（管理员及以上）

| Method | Endpoint | 说明 |
|---|---|---|
| GET | `/api/users` | 用户列表（管理员看不到超管） |
| POST | `/api/users` | 新建账号，不能创建高于自己的角色 |
| PATCH | `/api/users/:id` | 改资料 / 角色 / 启用状态 |
| DELETE | `/api/users/:id` | 删除账号 |
| POST | `/api/users/:id/impersonate` | 切换身份：以该账号 token 返回（仅超级管理员） |
| POST | `/api/users/:id/password-reset` | 生成一次性密码重置链接（返回明文令牌，仅此一次） |
| GET | `/api/users/contacts` | 通讯录（只含姓名 + 手机号，任何登录用户可调用，用于选负责人/成员） |

### 上传录音与服务端转写

不用一边开会一边盯着浏览器识别：把手机录音或会议软件导出的录制文件传上来，
服务端转成文字，再一键生成纪要。

- 支持 mp3 / wav / m4a / aac / flac / ogg / amr / mp4，单个 ≤ 300MB
- 纯文本 txt / md 直接读原文，不花转写费用
- 上传立即返回任务，转写在后台跑，前端轮询状态（与 AI 生成同一套模式）
- 转写完可在页面上直接改文本，再点「生成纪要」走原有 AI 流程
- 文件通过**带签名的临时地址**给服务商拉取（jobId + 过期时间 + HMAC，1 小时失效），
  不暴露登录态，也不能拿 A 的链接去读 B 的文件

转写通道由 `ASR_PROVIDER` 决定：

| 值 | 行为 |
|---|---|
| `tencent` | 腾讯云录音文件识别（需 `TENCENT_SECRET_ID` / `TENCENT_SECRET_KEY`） |
| `mock` | 不调外部服务，返回固定占位文本，**仅供本地调试** |
| 未设置 | 有腾讯云密钥就走 tencent，否则回落 mock（启动日志会打印实际通道） |

> mock 通道会把会议内容换成示例文本，页面上会显式提示。
> 换句话说：**没有 ASR 凭据时功能链路可跑通，但不能用于真实会议。**

### 收件箱

| Method | Endpoint | 说明 |
|---|---|---|
| GET | `/api/inbox` | 通知 + 待办提醒 + 未读数 |
| GET | `/api/inbox/unread-count` | 只取未读数（侧边栏角标） |
| POST | `/api/inbox/read` | 通知全部标记已读 |

### 会议负责人与成员

| Method | Endpoint | 说明 |
|---|---|---|
| GET | `/api/meetings/:id/leaders` | 负责人列表 |
| POST | `/api/meetings/:id/leaders` | 追加负责人 `{userId}`（可多位，幂等） |
| DELETE | `/api/meetings/:id/leaders/:userId` | 移除负责人（至少保留一位） |
| GET | `/api/meetings/:id/members` | 成员列表 |
| POST | `/api/meetings/:id/members` | 添加成员 `{userId}`（可重复调用，幂等） |
| DELETE | `/api/meetings/:id/members/:userId` | 移除成员 |

### 会议共享

| Method | Endpoint | 说明 |
|---|---|---|
| GET | `/api/meetings/:id/shares` | 共享名单（仅归属者 / 管理员） |
| POST | `/api/meetings/:id/shares` | 共享给某人 `{userId, permission}` |
| PATCH | `/api/meetings/:id/shares/:userId` | 修改共享权限 |
| DELETE | `/api/meetings/:id/shares/:userId` | 撤销共享 |

### 会议

| Method | Endpoint | 说明 |
|---|---|---|
| POST | `/api/meetings` | 创建会议 / 生成 AI 纪要 |
| GET | `/api/meetings` | 获取历史会议（按数据隔离过滤） |
| GET | `/api/meetings/:id` | 获取会议详情 |
| GET | `/api/meetings/:id/export` | 导出 Markdown 纪要（返回 `{ filename, content }`，前端造 Blob 下载） |
| GET | `/api/meetings/:id/chat` | 追问历史（最近 30 条，按时间正序） |
| POST | `/api/meetings/:id/ask` | 就这份纪要提问 `{question}`，返回 `{answer}`；只读，不改业务数据 |
| PATCH | `/api/meetings/:id` | 编辑会议标题 |
| PATCH | `/api/meetings/:id/pin` | 置顶 / 取消置顶（`{"pinned": true}`） |
| PATCH | `/api/meetings/:id/completion-status` | 修改会议完成状态 |
| DELETE | `/api/meetings/:id` | 删除会议（仅归属者 / 管理员） |

### 上传转写

| Method | Endpoint | 说明 |
|---|---|---|
| POST | `/api/asr/jobs` | 上传录音/会议文件，返回转写任务（`multipart` 字段 `file`） |
| GET | `/api/asr/jobs` | 我最近的上传记录（20 条） |
| GET | `/api/asr/jobs/:id` | 任务状态与转写文本 |
| DELETE | `/api/asr/jobs/:id` | 删除任务并清理磁盘文件 |
| GET | `/api/asr/files/:id/:token` | 文件直出（**公开**，签名 1 小时有效，供服务商拉取） |

### 待办事项

| Method | Endpoint | 说明 |
|---|---|---|
| POST | `/api/meetings/:id/todos` | 新增待办 |
| PATCH | `/api/meetings/todos/:id` | 编辑待办 |
| PATCH | `/api/meetings/todos/:id/status` | 修改待办状态（该事项验收人 / 会议负责人 / 超管；其余 403） |
| DELETE | `/api/meetings/todos/:id` | 删除待办 |

### 待办交付与验收

| Method | Endpoint | 说明 |
|---|---|---|
| POST | `/api/meetings/todos/:id/submissions` | 提交交付 `{note}`；有验收人时进入待验收，否则直接完成 |
| GET | `/api/meetings/todos/:id/submissions` | 提交时间线（含打回原因与附件元信息） |
| GET | `/api/meetings/todos/:id/events` | 流转流水（created / submitted / rejected / accepted / status_changed …） |
| PUT | `/api/meetings/todos/:id/checklist` | 覆盖式设置验收要点 `{items: string[]}`（最多 20 条，待验收期间 409） |
| PATCH | `/api/meetings/todos/:id/checklist/:itemId` | 勾选 / 取消一条要点 `{done}` |
| POST | `/api/meetings/submissions/:id/accept` | 验收通过（提交人不能验自己） |
| POST | `/api/meetings/submissions/:id/reject` | 打回，`{reason}` 必填且 ≥5 字 |
| POST | `/api/meetings/submissions/:id/withdraw` | 撤回提交（仅提交人本人，且仅待验收状态） |
| POST | `/api/meetings/submissions/:id/attachments` | 上传交付物（multipart 字段 `file`，单文件 ≤20MB） |
| GET | `/api/meetings/todos/:id/submissions/:sid/attachments/:aid` | 鉴权下载交付物（`Content-Disposition: attachment`） |

`PATCH /api/meetings/todos/:id` 新增 `assigneeUserId`、`reviewerId`、`deadlineAt` 三个字段；
指定验收人时会自动把该用户加入会议成员，否则他点开待办只会拿到 404。

### 会议录音

| Method | Endpoint | 说明 |
|---|---|---|---|
| POST | `/api/meetings/:id/audio` | 上传会议录音（multipart 字段 `audio`，可选 `durationSec`） |
| GET | `/api/meetings/:id/audio` | 收听录音（鉴权，支持 HTTP Range 与 `?token=`） |
| PATCH | `/api/meetings/:id/audio-open` | 控制录音是否对非负责人开放 |

> ⚠️ **行为变更**：录音不再通过静态目录 `/uploads/:filename` 直接访问。
> 静态暴露会让「录音不开放」形同虚设 —— 知道文件名即可绕过权限。
> 若有旧的前端或外部系统在使用 `/uploads/...`，需要改为调用鉴权接口。

录音文件不提交 Git（已在 `backend/.gitignore` 中忽略 `uploads/`），删除会议时会同步清理对应音频文件。

### 会议平台接入

| Method | Endpoint | 说明 |
|---|---|---|
| GET | `/api/platforms/status` | 接入状态 `{ name, enabled, label }`；前端据此决定是否显示同步入口 |
| GET | `/api/platforms/tencent/webhook` | 回调地址验证（**公开**，验签通过后返回 check_str 明文） |
| POST | `/api/platforms/tencent/webhook` | 事件推送（**公开**，验签后落库并立即返回 200） |

建会时同步到平台：`POST /api/meetings/scheduled` 增加可选字段 `platform: 'tencent'`；
同步失败不影响建会，响应里带 `platformSyncError` 说明原因。

---

## 🔄 AI 生成改为异步任务

生成不再是同步长请求，而是「建任务 → 后台执行 → 前端轮询」：

```text
POST /api/ai/generate          立即返回 { id, status: PENDING }
        ↓
后台生成（进程内执行，不阻塞响应）
        ↓
GET /api/ai/generations/:id    轮询状态
        ↓
SUCCEEDED（带 meetingId）/ FAILED（带 error）
```

- **重复提交自动复用**：同一用户 + 同一段内容 + 正在运行的任务，直接返回原任务，不会重复烧额度
- **失败可追踪**：任务表保留 `error`，前端能显示具体原因
- **重启自愈**：服务启动时把残留的 `PENDING/RUNNING` 任务标记为失败，对应会议置为 FAILED
- 前端 `generateMeeting()` 内部完成启动与轮询，调用方签名不变

> 单实例假设：进程内执行 + 启动清理；多副本部署需要改成独立 Worker 或队列。

## 🔄 AI 处理流程

```text
用户输入会议内容
        ↓
Vue 3 前端提交请求
        ↓
NestJS Controller
        ↓
Meeting Service
        ↓
AI Service
        ↓
DeepSeek API
        ↓
生成结构化 JSON
        ↓
解析 summary / decisions / todos
        ↓
Prisma 写入 PostgreSQL
        ↓
返回结构化会议结果
        ↓
Vue 页面展示
```

AI 输出主要包含：

```json
{
  "summary": "会议内容总结",
  "decisions": [
    "第一版产品支持邮箱登录"
  ],
  "todos": [
    {
      "content": "完成首页 UI 设计",
      "assignee": "张三",
      "deadline": "本周五"
    }
  ]
}
```

---

## 💡 技术亮点

### 1. LLM + 业务数据结构化

不是简单调用大模型返回一段文本，而是要求 AI 按固定 JSON 结构输出，将自然语言会议内容转换成：

- `summary`：摘要
- `decisions`：决策
- `todos`：待办

随后由后端进行解析并持久化，形成从**非结构化文本 → AI 分析 → 结构化业务数据 → 数据库**的完整链路。

### 2. 前后端职责分离

Vue 3 负责页面交互和数据展示，NestJS 负责业务逻辑、接口和 AI 调用，Prisma 负责数据库访问，使前后端模块边界更加清晰。

### 3. Prisma + PostgreSQL 数据建模

通过 Prisma 建立 `Meeting`、`Decision`、`Todo` 等业务模型，并利用关系模型保存会议与决策、待办之间的关联关系。

### 4. 完整 CRUD 业务闭环

项目不仅实现 AI 生成，还补充了实际业务系统常见的数据管理能力：

- 会议新增
- 会议查询
- 会议标题编辑
- 会议删除
- 待办新增
- 待办编辑
- 待办删除
- 待办状态修改

### 5. 历史会议多条件筛选

前端对历史会议支持：

- 关键词搜索
- 日期范围筛选
- 状态筛选
- 创建时间排序
- 条件重置

可以组合使用多个筛选条件。

### 6. AI 服务与业务服务解耦

将 DeepSeek 调用封装在独立 AI Service 中，由会议业务模块负责调用和结果落库，后续可以替换不同模型或扩展 Prompt，而不需要大范围修改页面逻辑。

### 7. 敏感配置隔离

DeepSeek API Key 和数据库连接信息通过 `.env` 管理，并通过 `.gitignore` 排除敏感配置，避免将密钥直接提交到 GitHub。

---

## 📌 项目当前能力

当前版本已经形成完整 MVP：

```text
Vue 3 前端
   ↓
REST API
   ↓
NestJS 后端
   ↓
DeepSeek AI
   ↓
Prisma
   ↓
PostgreSQL
```

用户可以从**输入会议内容 → AI 自动生成纪要 → 保存数据库 → 查看历史会议 → 管理待办**完成完整业务闭环。

---

## 📄 简历项目描述

**MeetMind｜AI 智能会议纪要系统**

技术栈：Vue 3、TypeScript、Element Plus、NestJS、Prisma、PostgreSQL、DeepSeek API

- 基于 Vue 3 + TypeScript 开发 AI 会议纪要前端，实现会议创建、结果展示及历史会议管理。
- 基于 NestJS + Prisma + PostgreSQL 构建后端，实现会议、决策及待办事项的数据持久化与 CRUD。
- 接入 DeepSeek 大语言模型，将会议文本自动提炼为摘要、决策和待办，并通过结构化 JSON 与业务数据模型完成落库。
- 实现待办事项新增、编辑、删除及状态流转，以及会议标题修改和整条会议删除。
- 实现历史会议关键词搜索、日期筛选、状态筛选和创建时间排序，形成完整的会议管理闭环。
