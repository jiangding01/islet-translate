# 页面 DOM 约定（对外）

整页翻译往网页里插入译文时留下的标记。网页导出工具（如把网页转成 Markdown 的扩展 Inkmark）读取的是页面 DOM 的克隆，拿不到 CSS 效果，只能靠这些标记还原页面上的显示。

**下表是对外约定**：第三方工具依赖这些标记，改名、改结构或改语义都属于不兼容变更，必须在 `CHANGELOG.md` 里单独标出「DOM 约定变更」。代码里设置这些标记的位置（`src/content/render.ts`、`src/content/styles.ts`）都有注释指向本文。锁定测试在 `src/content/render.test.ts` 的「DOM contract」一组。

`et` 是历史前缀，来自旧名 Easy Translate，长期稳定，不随产品名变化（2026-11-19 决定保留）。

## 约定的标记

| 标记 | 语义 |
|---|---|
| `et-tr` 元素 | 一段译文，插在所属原文旁边（块单元插在原文元素的末尾，行内片段插在片段最后一个节点之后）。子树就是译文内容，可能含从原文克隆来的行内元素（`<a>`、`<strong>`、`<code>` 等） |
| `et-tr` 没有 `data-et-inline` | 块级显示：译文另起一行，在所属原文下方 |
| `et-tr[data-et-inline]` | 不另起段落。有两种来源：行内片段（夹在其他内容中间的一段文字），译文紧跟在原文后面；值得翻译的文字全部在绝对定位或固定定位的元素里时（如隐藏的跳转链接、角标，旁边可以有数字、日期、网址），片段就是该元素的内容，`et-tr` 在它里面；flex 或 grid 容器里的单元，译文是容器里单独的一项。导出时按「空格 + 译文」处理即可 |
| `[data-et-only]`（加在原文元素上） | 只看译文：这个元素的**直接子节点**中，除 `et-tr` 以外的都不显示，包括直接文本节点和其他元素。里面没有作为直接子元素的 `et-tr` 时（被网页去掉了），原文照常显示 |
| `et-tr [data-et-dup]` | 译文里与原文重复的大图（`<img>`、`<picture>`）及其旁边的换行（`<br>`）。所属 `et-tr` 的父元素没有 `data-et-only` 时不显示（原图就在旁边），导出时删除；父元素有 `data-et-only` 时原图被隐藏，这里的照常显示 |
| `et-tr[data-et-state]` | 非译文内容，属于插件界面，导出时整个删除。目前有 `data-et-state="error"`（翻译失败占位，文字随界面语言变化，如「未译出 · 重试」）、`data-et-state="loading"`（加载点，无文字，`aria-hidden`）与 `data-et-state="skipped"`（过长未翻译的段末提示，文字随界面语言变化，无按钮） |
| `et-tr` 上的 `lang` | 译文 `et-tr` 的 `lang` 是目标语言（目标语言代码，如 `zh-CN`）；带 `data-et-state` 的占位是插件界面，其 `lang` 为界面语言 |
| `et-isle`、`et-selection`、`et-palette`、`et-pick`、`et-redo` 元素，以及带 `data-et` 属性的元素 | 插件界面（灵岛、划词卡片、指令台、区域选择框、单段重新翻译的按钮与列表、YouTube 双语字幕、字幕列表（含文章）及两者的播放器按钮），除播放器按钮外内容都在 closed shadow DOM 里，克隆后是空元素，导出时可整个删除。`et-palette`、`et-selection` 与输入气泡通常是 `<html>` 的直接子元素；网页有模态对话框（`showModal`）打开时会挂在该对话框里（对话框在 open shadow root 里时也一样），划词或输入框在网页的弹出层（`popover`）、全屏元素里时，`et-selection` 与输入气泡会挂在其中，全屏元素自带 open shadow root 时挂进它的 shadow root。它们与 `et-pick` 都带 `popover="manual"`，显示时处于浏览器的顶层；`et-isle` 始终在 `<html>` 下，不带 `popover`；翻译期间被网页删掉会自己接回，同一次翻译最多 3 次。`et-pick` 是区域选择框的宿主（不挡页面：高亮框与提示条都不接收指针），第一次进入区域选择时才出现，挂法与 `et-palette` 相同；选择期间画高亮框和提示条，选择结束后留在页面上复用，只剩一个空的读屏播报区，不显示任何内容；`et-redo` 是单段重新翻译的按钮与引擎列表，挂法与 `et-palette` 相同，带 `popover="manual"`，只在显示期间存在 |

**补充说明**：

- `data-et-only` 只加在块单元上，按元素逐个判断，不要推断整页处于什么模式。只看译文模式下，下面这些仍然是双语，原文元素上不会有 `data-et-only`：行内片段、flex 或 grid 容器里的单元、翻译失败的段落、过长未翻译的段落、译文里丢了公式、行内代码或大图的段落。
- **只有没有 `data-et-state` 的 `et-tr` 才是译文**。以后新增任何往 `et-tr` 里写非译文内容的状态（提示等；加载中已是 `loading`），都必须带上 `data-et-state="<状态名>"`。
- 失败占位的文字会随界面语言变化（i18n），不要按文字识别，只认 `data-et-state`。
- 网页把带译文的内容复制到别处时，译屿会删掉副本里的 `et-tr`、`data-et-only` 和 `data-et-unclamp`，再按普通内容重新翻译；整页翻译停止时再清一遍。可编辑区域（`contenteditable`）里的副本不动。
- `et-tr` 带 `translate="no"`，避免浏览器自带翻译或其他翻译扩展再翻一遍。

## 不在约定里（可能随时改变，不要依赖）

- YouTube 双语字幕显示时播放器上的 `data-et-captions` 属性，以及字幕层、字幕列表、播放器按钮 `data-et` 的取值。
- `data-et-s`（译文样式：`faded`、`underline`、`highlight` 等）、`data-et-host`（宿主是否深色）、`data-et-unclamp`（解除行数截断）、`data-et-flow`（只看译文时译文与列表符号、标题旁边的日期等同行）、`data-et-line`（被网站锁成单行的标题下面的译文，自己换行）、`data-et-upright`（原文整段是斜体，中文译文改正体）。
- 只看译文时写到原文元素上的内联 `style`（把 margin、padding、宽高等钉成像素或百分比，以及 `--et-mk`、`--et-bf`、`--et-bl`、`--et-af`、`--et-al` 几个变量），以及 `et-tr` 上的 CSS 变量（`--et-fs`、`--et-lh`、`--et-ls`、`--et-ws`）和 `dir="auto"`。
- 注入的样式表内容、动画。
