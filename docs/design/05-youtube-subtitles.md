# YouTube 字幕捕获、翻译与覆盖显示

状态：第一版的方案与进度以 [`docs/plans/m5-youtube-captions.md`](../plans/m5-youtube-captions.md) 为准，冲突时以该方案为准；上传字幕与自动字幕的双语显示、播放器里的开关按钮已实现。本文定义 YouTube 专用路径；真实播放器私有接口、签名与站点结构须在实施时验证。字幕阅读见 [06](06-subtitle-reading.md)，通用翻译见 [01](01-translation-core.md)，跨上下文协议与生命周期见 [13](13-protocols-and-data.md)。

## 2026-12-22 实测修正

完整记录见[实测记录](../reviews/2026-12-22-m5-youtube-captions-spike.md)，与下文冲突时以这里为准：

- 不带 `pot` 直接请求字幕地址，一律返回 200 加空正文，不作为取字幕的手段；成败看正文，不看状态码。
- 字幕关闭时播放器不会请求字幕，「先限时等待观察数据」等不到结果。处理方式见下一节第 1 点：等用户自己打开 CC，不替用户开关。
- 用户日常 Chrome 里的请求不带 `pot` 也能取到字幕，所以不能要求必须有 `pot`；取其他轨时，原请求带了什么参数就照搬什么。
- 令牌在同一视频的各条字幕轨之间通用，换视频即失效，不得跨 videoId 复用。
- 页内切换视频后，`ytInitialPlayerResponse` 仍是上一个视频的，以播放器的 `getPlayerResponse()` 为准。

## 借鉴沉浸式翻译（2026-12-22）

它的完整做法见[实测记录](../reviews/2026-12-22-m5-youtube-captions-spike.md)的对照一节。以下三点与下文冲突时以这里为准：

1. **CC 按钮就是开关。** 用户打开 CC 才取字幕并显示双语，关掉 CC 就一起收起；插件不替用户点 CC，也不改写 `yt-player-caption-persistence`。这样符合「不打扰」的原则，代价是没开 CC 的用户不会自动看到双语字幕。
   - 没有保存过 CC 偏好时，YouTube 会自己打开 CC（实测播放约 16 秒后）。用户 2026-12-22 决定：这时照样显示双语，不区分是谁打开的。
   - 已实测：CC 开着时，页内切换视频和整页打开，播放器都会自己请求字幕，正常流程不需要点按钮。
   - 首个请求早于 `yt-navigate-finish`，监听要一直开着，按请求地址里的 `v` 归到对应视频，并与播放器当前视频核对；重复请求去重，被取消的请求（状态 0）忽略。
   - 播放器默认取的可能就是目标语言字幕，不能直接当原文；原文轨用同一令牌另外取。
   - 退回方案：监听装好之前请求已经发完（例如插件刚启用）时，在 CC 已打开的前提下关、开各一次，播放器会重新请求，最终状态不变。
2. **先找目标语言的人工字幕。** 有就用同一视频的令牌取来当译文，不调用翻译服务；取不到、内容语言不符或与原文对不上时，照常翻译。这只影响译文来源，下文的源轨选择顺序不变。
   - 两条轨的分句不同，要按时间对齐，不能按序号一一对应。实测一个视频里，中英人工字幕起始时间相差 300 毫秒以内的约占七成，与自动字幕相比只有约一半。
   - 待定：目标语言是简体、视频只有繁体人工字幕时，算不算命中。
3. **按句数预翻译。** 除当前句外，至少备好后面若干句，不再只看 ±10 秒，避免语速快时跟不上。沉浸式翻译默认首批 12 句、之后每批 4 句，可作参考；我们的句数在原型里实测后再定。

不采用服务器断句，第一版只用本地规则。

## 目标、责任和依赖

捕获当前视频已有字幕，选取源轨、解析为整数毫秒 cue，按播放位置翻译并显示，支持下载原文 SRT。内容世界管理状态、调度与 UI；页面世界适配播放器及观察网络；后台只执行授权的翻译。两世界通过 [13](13-protocols-and-data.md) 消息协议及 requestId、sessionId、generation 关联；页面数据不被视为可信命令。配置读取和变更遵循 [08](08-configuration-and-ui.md)，语言、字幕样式与开关必须可热更新。

## 数据与流程

```ts
type Track = { id: string; language: string; kind: 'asr' | 'human'; name: string; url: string };
type CueState = SubtitleCue & { state: 'idle' | 'loading' | 'done' | 'error' }; // SubtitleCue 见 13
type VideoSession = { videoId: string; generation: number; cues: CueState[]; active: number | null };
type Capture = { videoId: string; tracks: Track[]; json3?: unknown; observedUrl?: string };
```

页面世界包装 fetch 和 XHR，观察 player 和 timedtext 成功响应，fetch 使用 clone，XHR 保留原处理器；记录视频身份、轨道、响应及必要请求上下文。桥只接受白名单消息，校验来源、结构与会话，不允许页面发起任意后台请求。优先播放器响应/当前视频缓存，其次初始响应及页面 HTML；所有回退必须核对 videoId。选轨后构造 JSON3 URL，复用观察到的播放器上下文和音轨令牌；不记录或输出完整签名 URL。优先使用有效缓存；无 pot 时先限时等待观察数据，再 fetch JSON3。正文无效时切换原生 CC 并限时观察，再按最新上下文重组 URL 重试一次；首次 fetch 抛错按新设计也可进入受总截止时间约束的恢复。音轨按 vssId 或语言加 kind 匹配 pot/potc，匹配项缺令牌时可回退最近观察 URL；上下文使用最近 timedtext 参数，缺项再取播放器配置。失败时显示可重试错误，不声称站点支持必然有效。

```text
onVideo(videoId):
  cancel old session; generation++
  capture = await bridge.capture(videoId, bounded deadline)
  groups = [tracks excluding CC-marked names, all tracks]
  track = K(tracks, normalizedSourceLanguage) or Rt(tracks)
  K: examine non-CC group then all tracks; within each group select
     matching ASR, then matching non-ASR, then any matching track
  Rt: use non-CC group if nonempty, otherwise all tracks; select first ASR or first track
  json = await fetchOrObserveJSON3(track, bounded deadline)
  cues = parseJSON3(json) or parse supported fallback format
  publish only if session and generation still current
onTime(currentTimeSeconds):
  tMs = round(currentTimeSeconds * 1000)
  cue = cursor lookup (current, next, then binary search)
  render cue; always schedule the current matching cue when idle
  also schedule other idle cues starting within tMs ± 10000 ms
```

JSON3 是主路径，原始毫秒归一为整数毫秒；所有 cue 均满足 `endMs > startMs`。带标点或足够多词段以标点结束的 ASR 按词 offset 切段：间隔超过 1200ms、句末标点、超过 30 字符且逗号结尾或累计超过 100 字符时分段；无标点 ASR 事件两两合并，有 offset 时按最大 offset 推导事件时长，无时长默认 5 秒。非 ASR 缺时长时依次尝试小于 60 秒的下一条起点差、视频剩余时长，再默认 5 秒。音乐标记保留为独立段并按文本权重分配时间。通用格式解析作为 fallback，支持 VTT、SRT、XML/TTML 和普通 cue；它不意味着其他站点已有接入。校验非空文本、有限时间及 endMs > startMs，稳定排序并生成 cue 身份；重叠时明确采用最先匹配的单条显示。源语言与目标语言按统一语言规则相同则跳过翻译，显示策略由原文/译文开关决定。

## 默认值、边界与生命周期

播放窗口默认 ±10 秒；网络和桥请求设有限截止时间。字幕协调层每句至多三次完整逻辑尝试，所有 provider、队列和 SDK 网络调用共同消耗 [01](01-translation-core.md) 的同一重试预算；关闭 SDK 自动重试，不允许三层相乘。取消、鉴权或配额错误立即终止，不重试；仅可安全重试的错误按预算退避。失败进入 error 并允许用户手动发起新任务；旧递归重试没有把子 Promise 接回父 Promise，首次 false 后可能永不完成，不能复用。后台并发与缓存遵循 [01](01-translation-core.md)。缓存键至少包含 videoId、轨道、语言和翻译配置身份，设置容量及有效期；不得把带签名 URL、账户凭据写入诊断。播放器切换、SPA 导航、关闭或配置变化时取消队列、解绑监听、恢复 hook（仅在仍为自己的包装时），并丢弃旧 generation 回包。广告期间隐藏覆盖层，结束后按当前时间恢复。

下载只导出当前源 cue 的 SRT，时间格式 `HH:MM:SS,mmm`，不受译文开关影响；空列表提示无内容。注入失败不得遗留阻止重试的加载标记。

## 旧行为与设计差异

| 项目 | 旧行为 | 新设计 |
| --- | --- | --- |
| 选轨 | 先非 CC 组，再全部；组内 ASR 优先，人工优先参数在 YouTube 路径无效 | 保持组序及组内优先级，UI 不承诺人工优先 |
| 捕获 | fetch/XHR 捕获上下文；请求回退部分无全局等待上限 | 校验视频身份，统一截止与取消 |
| 翻译 | ±10 秒窗口；递归 Promise 存在悬挂缺陷 | 保留窗口，使用有界可取消重试 |
| 缓存 | 部分 session 缓存仅按 videoId，可能跨语言污染 | 按轨道及翻译配置隔离并限期 |

## 验收

- 非 CC 人工轨与 CC ASR 同时存在时选前者；同组人工/ASR 选 ASR；无匹配语言时按组回退。
- fetch 与 XHR fixture 均可捕获且原页面响应不受影响；缺令牌、无效 JSON3、CC 回退、超时均有确定结果。
- JSON3 ASR、音乐标记、重叠与缺时长、VTT cue settings；seek后始终调度当前命中cue，另调度窗口内cue，持续超过20秒的长cue中段跳转也可翻译；验证总网络调用不超过统一预算，取消、鉴权和配额不重试；三次失败后不悬挂。
- 快速切换视频及关闭时旧响应不写入；源 SRT 的时间、文本正确，注入失败后可重试。
