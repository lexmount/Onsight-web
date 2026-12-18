<p align="center">
  <a href="https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF">
    <img src="assets/onsight-web.zh-CN.svg" alt="Onsight Web — 面向 Chrome 的 TypeScript 网页编码智能体" width="100%">
  </a>
</p>

<p align="center">
  <a href="README.md"><img src="https://img.shields.io/badge/Language-English-1d5bff?style=flat-square" alt="English"></a>
  <a href="https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF"><img src="https://img.shields.io/badge/%E4%BA%A4%E4%BA%92%E5%BC%8F%E6%8A%A5%E5%91%8A-%E5%AE%9E%E5%BD%95%E6%BC%94%E7%A4%BA%E4%B8%8E_6_%E5%A4%A7%E5%9F%BA%E5%87%86-0d9668?style=flat-square" alt="交互式评测报告"></a>
  <a href="https://webextract-api.lexmount.cn/health"><img src="https://img.shields.io/badge/%E9%85%8D%E5%A5%97%E6%8A%BD%E5%8F%96%E5%BC%95%E6%93%8E-WebExtract_RDM-0f766e?style=flat-square" alt="WebExtract RDM"></a>
  <a href="https://github.com/lexmount/BrowserAgent-benchmarks/tree/6cb76010a41b951bbf1227917753bd43524b55e2"><img src="https://img.shields.io/badge/%E5%BC%80%E6%BA%90%E8%BD%A8%E8%BF%B9-1%2C387_%E9%A2%98_(1%E7%A7%92%E9%AA%8C%E5%88%86)-0f172a?style=flat-square" alt="1,387 题开源轨迹"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <b>Onsight Web 是 Lexmount 开源的通用网页智能体（Web Agent）核心引擎，能够驱动真实 Chrome 浏览器在陌生网站上自主完成复杂任务。</b><br>
  无需预先针对特定网站编写规则：用自然语言交代目标——跨页面检索比价、筛选商品、填写多步表单或编辑在线文档——它即可端到端跑通全流程、自检结果并以美分级成本返回结构化数据。
</p>

<p align="center">
  <a href="#什么是-onsight-web">什么是 Onsight Web</a> ·
  <a href="#快速开始免密钥">快速开始（免密钥）</a> ·
  <a href="#真实任务演示">演示视频</a> ·
  <a href="#核心能力与架构优势">核心能力</a> ·
  <a href="#配套引擎webextract-rdm-结构化抽取与并发搜索">WebExtract RDM</a> ·
  <a href="#六大基准成本耗时与业界对比">评测成绩与成本对比</a> ·
  <a href="https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF">双语交互式报告 ↗</a>
</p>

<p align="center">
  <a href="https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF">
    <img src="assets/demo-ikea-bag.gif" alt="Onsight Web 在 IKEA.com 按价格与评分筛选高性价比书桌、点击加购并跳转购物车逐项核实 DOM 数量与金额，全程仅花费 $0.0072" width="100%">
  </a>
</p>

<p align="center">
  <sub><b><code>ikea.com</code> 真实任务实录（18 步 · 总推理成本仅 $0.0072）：</b> 由开源引擎 <code>@lexmount/onsight-web</code> 驱动——处理弹窗、用 JavaScript 按价格与用户评分筛选书桌、点击加购、进入购物车并逐项核验真实 DOM 中的商品数量与金额。在超长程复杂任务（如 <a href="https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/odysseys-v1/results/fc98d55986ef93480fb659db44e070c04f93301a/trajectory.txt">Odysseys 第 094 题</a>，整题仅 <b>$0.096</b>）中，智能体抓取 <b>421 场日本职棒赛程</b>、在代码中对 <b>3,595 套 12 主场行程</b>排序，并在 CryptPad 显示「Saved」后主动重开文档揪出 <a href="https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/odysseys-v1/results/fc98d55986ef93480fb659db44e070c04f93301a/trajectory.txt#L5031-L5059">残留测试文字</a>，清理后二次重开<a href="https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/odysseys-v1/results/fc98d55986ef93480fb659db44e070c04f93301a/trajectory.txt#L5146-L5170">核实全部 12 场比赛无误</a>。</sub>
</p>

---

## 什么是 Onsight Web

现实中的大量线上工作（跨平台查资料比价、操作没有开放 API 的业务后台、填写多步表单、维护在线文档）都必须在真实浏览器里完成：

- **突破聊天大模型与传统爬虫/RPA 的局限**：普通大模型对话无法操作有状态的交互网页；而针对固定页面写死按钮路径的 RPA 脚本，遇到网站改版或突发弹窗就会立刻报错失效。
- **突破第一代「看图单步点击」Web Agent 的高成本瓶颈**：传统网页智能体「每截一张图、每点一下鼠标就请求一次大模型」，做一道几十步的任务往往耗时数分钟、跨页极易忘数据，单次成本高达 `$1–$5`。
- **Onsight Web 的解法**（名字取自攀岩术语 *Onsight*：无需预先试爬，初见陌生路线即一次攀通）：作为 MIT 开源的 TypeScript/Node.js 智能体引擎（`@lexmount/onsight-web`），它让大模型在真实 Chrome 会话中批量执行交互与跨页精确计算，配合亚秒级 **WebExtract RDM** 从百 KB 至 MB 级杂乱网页中直接抽取结构化字段，并在交付前主动核验结果，同时支持人工随时暂停、追加指令或审批敏感操作。

---

## 核心能力与架构优势

| 核心能力 | 解决什么实际问题 | 对应源码 |
| :--- | :--- | :--- |
| **单回合复合 JS 执行** | 在同一次模型调用内完成点击筛选、`page.waitFor` 动态条件等待与更新后的数据提取，显著压缩模型往返步数与端到端延迟。 | [`src/page.ts`](src/page.ts#L431) |
| **跨页面持久 V8 会话** | 表格、变量与自定义函数在切换页面后依然保留；基于 AST 的顶层变量透明重绑定，避免多轮对话中 `const` / `let` 重复声明报错。 | [`src/repl-transform.ts`](src/repl-transform.ts#L88) |
| **宿主隔离并发搜索 `search()`** | REPL 预载 `await search([q1..q8])`，单回合最多并发执行 8 条检索；API 密钥严格隔离在宿主进程内，免去打开浏览器硬撞搜索引擎验证墙。 | [`src/core/search.ts`](src/core/search.ts#L41) |
| **WebExtract RDM 结构化抽取** | REPL 预载 `await webextract(schema, instruction)`，0ms 直采当前标签页渲染态 DOM（保留登录态、Shadow DOM 与 JSON-LD），由 RDM 模型在 0.3–0.7 秒内返回严格遵循 Schema 的 JSON 与原文引文。 | [`src/core/webextract.ts`](src/core/webextract.ts#L697) |
| **12 标签页并行读取与降噪** | 支持最多 12 个页面并发打开与提取，剔除脚本广告噪声并保留 JSON-LD 与表格结构，完整正文落盘备查、仅向模型回传关键词上下文。 | [`src/lexmount-helpers.ts`](src/lexmount-helpers.ts#L2353) |
| **自适应等待与 94.7% 缓存命中** | 用网络/DOM 静默探针替代固定秒数盲等；消除每步动态时间戳对上下文前缀的污染，实现 **94.7% 提示词缓存命中率**。 | [`src/core/budget-delivery.ts`](src/core/budget-delivery.ts#L81) |
| **原子分段保存与交付前自检** | `checkpoint()` 将阶段结果原子写入磁盘，超时或重启不丢进度；交付护栏自动校验结构化 Schema、拦截空文件与占位草稿，并触发重开复核。 | [`src/agent.ts`](src/agent.ts#L529) · [`src/lexmount-helpers.ts`](src/lexmount-helpers.ts#L1897) |
| **人机协同接管与内置录屏** | 运行中支持 `pause()`、`steer()`、手动 `execute()` 与 `resume()`；内置高风险动作审批策略、凭据自动脱敏、不污染页面 DOM 的 DevTools 橙框高亮及 MP4/GIF 导出。 | [`src/index.ts`](src/index.ts#L652) · [`src/core/approval-policy.ts`](src/core/approval-policy.ts#L186) · [`src/video.ts`](src/video.ts#L63) |

---

## 配套引擎：WebExtract RDM 结构化抽取与并发搜索

现代电商与复杂业务网页动辄包含 **400 KB 至 2.2 MB 以上**的深层水合 DOM。如果把原始 HTML 直接塞进通用推理大模型，不仅大量消耗上下文与费用，多轮长程任务的准确率也会急剧衰减。

**WebExtract RDM**（`https://webextract-api.lexmount.cn`）是 Lexmount 专为「重噪声 HTML → 严格 JSON Schema 与逐字引文」打造的高并发结构化抽取引擎，已在 **1,387 题智能体基准实测**以及多行业冷页（**SWDE**）和重型现代电商页（**Zyte 中位 400 KB+ / P90 1.3 MB**）阶梯高并发压测中充分验证：

- **亚秒级结构化抽取（`0.32s–0.67s`）**：即使面对 **2.2 MB** 重型商业网页也能亚秒级返回严格遵循 JSON Schema 的结果，原生支持 `?keepalive=true` 流式心跳防网关超时。
- **0ms 浏览器渲染态 DOM 直采**（[`EXTRACT_DOM_JS`](src/core/webextract.ts#L34)）：直接从当前活跃 Chrome 标签页提取水合后的语义 DOM，完整保留登录态、开放 Shadow DOM、`aria-*`/`data-*` 属性、绝对链接与 `<script type="application/ld+json">`，同时剥离脚本、SVG 与 Base64 噪声。
- **宿主进程凭据隔离与无密钥平滑降级**：检索与抽取密钥始终留在宿主 Node 进程中，绝不进入代码执行子进程；未配置远程凭据时，`webextract()` 自动降级为本地 JSON-LD 与语义 DOM 抽取。
- **既可在 Onsight Web 内一键启用，也可通过公网 HTTPS 独立接入任何数据管线**（健康检查：`GET https://webextract-api.lexmount.cn/health`）：

```ts
const agent = await Onsight.create({
  model: 'openai/gpt-5.4',
  browser: Browser.chromium({ headless: true }),
  llmapiWebextract: {
    url: 'https://webextract-api.lexmount.cn/extract/webextract_jev', // 自动启用 ?keepalive=true
    apiKey: process.env.WEBEXTRACT_API_KEY,
  },
  llmapiSearch: {
    url: process.env.SEARCH_API_URL!,
    apiKey: process.env.SEARCH_API_KEY!,
  },
});

// 在智能体的 JavaScript REPL 中直接调用（0ms 采集当前标签页 -> 严格 JSON + 原文引文）：
// const { data } = await webextract({
//   product: '商品标题',
//   price: '当前售价',
//   citations: [{ topic: '退换货政策', quote: '页面原文逐字句子' }],
// });
```

---

## 真实任务演示

> 前往 **[Onsight Web 双语交互式报告 ↗](https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF)** 可自由切换观看全部三段 1440P 高清 MP4 实录与逐题证据。

### 1. GitHub 趋势榜 4 标签页并行核查与原子检查点自检（`11` 步 · `$0.0038`）

打开 `github.com/trending/typescript`，在 **4 个并行 Chrome 标签页**中同时打开前三大热门仓库（`Leonxlnx/cinetic`、`cloudflare/cloudflare-os`、`morluto/rea`），通过 JavaScript 切换标签页核验各仓库许可证与 README 主标题，并将结构化结果写入本地 JSON 检查点完成自检：

<p align="center">
  <img src="assets/demo-github-parallel.gif" alt="并发打开 4 个 Chrome 标签页核查 GitHub TypeScript 趋势榜前三大仓库并完成 JSON 检查点核验，花费仅 $0.0038" width="100%">
</p>

### 2. 200 行在线票房表双维度重排与持久 V8 集合对账（`10` 步 · `$0.0045`）

打开 Box Office Mojo 2020 全球票房榜（200 部影片），将全球票房前十写入持久 V8 变量，在同一张实时网页表格点击 `Domestic` 表头切换北美票房降序重排，直接在 JavaScript 中算出 `6` 部重叠影片并完成本地 JSON 检查点自检（[对应基准开源轨迹 ↗](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/bu-bench-v1/results/5a0c2db3-a687-4dfe-b7e7-22d01eae23f6/trajectory.txt)）：

<p align="center">
  <img src="assets/demo-boxoffice-57s.gif" alt="在持久 JavaScript 会话内完成 Box Office Mojo 全球与北美双榜前十交叉对账，花费仅 $0.0045" width="100%">
</p>

---

## 六大基准、成本耗时与业界对比

Lexmount 完整生产系统（基于本仓库同源 TypeScript 网页编码内核，配合宿主并发搜索、**WebExtract RDM** 与 Python 协处理，主模型采用 **DeepSeek V4.1 Flash**，冻结提交 `e26c48d2`）在 **6 大权威公网与桌面浏览器基准（共 1,387 道真实任务）** 上完成了官方裁判实测。**全部 1,387 题总推理账单仅 $44.11**（单题中位 `$0.0162` / 均值 `$0.0318`，按官方闲时单价 `$0.003/1M` 缓存命中输入、`$0.15/1M` 未命中输入、`$0.60/1M` 输出核算，整体提示词缓存命中率高达 **94.73%**）。本仓库开源的 `@lexmount/onsight-web` 为独立可运行的 TypeScript 核心引擎包，尚未单独重跑全部 1,387 题。

<p align="center">
  <a href="https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF#scores">
    <img src="assets/benchmark-comparison.zh-CN.svg" alt="六大权威基准 1,387 题精度、耗时、单题成本与业界方案对比全景图" width="100%">
  </a>
</p>

| 评测基准 | 题数 | 主分数（全部执行严格分母） | 单题中位成本 | 单题中位耗时 | 中位回合 | 业界公开方案横向对比与成本优势 |
| :--- | ---: | ---: | ---: | ---: | ---: | :--- |
| **Online-Mind2Web** | 300 | **99.00%** (297/300) | **$0.0155** | 4m 56s | 36.0 | 原分追平 `Aside + GPT-5.5` (99.0%)，超越 `Browser Use Cloud` (98.0%)；成本仅为 `Dassi + Gemini` ($0.32, 96.3%) 的 **1/21** |
| **WebVoyager · 13 站** | 512 | **97.27%** (498/512) | **$0.0082** | 2m 10s | 20.0 | **7 大主流站点 100% 满分**；原分超越 `H Company Surfer 2` (97.1%)；成本仅为 `browser-control + Claude Fable 5` ($1.36, 99.2%) 的 **1/166** |
| **BU Bench · 二元评分** | 100 | **92.00%** (92/100) | **$0.0171** | 4m 32s | 28.0 | 原分超越 `BrowserCode + Claude Opus 4.8` (89.5%)，中位耗时快于 `Aside + GPT-5.5` (6m 01s)；成本仅为 `BU OSS + Claude` ($5.81, 80.0%) 的 **1/340** |
| **Odysseys** | 200 | **88.41%** (1,083/1,225 项) | **$0.0610** | 19m 33s | 89.0 | 原分超越 `BrowserCode + Claude Opus 4.7` (87.4%)；**102/200 题全细则满分**；最难 Hard 组达 **94.70%**（`Skyvern + Opus 5`: 98.1%） |
| **OSWorld-Verified · 子集** | 75 | **79.99%** (59.99/75) | **$0.0102** | 2m 15s | 22.0 | 100% 官方原版评分器；原分超越 `Intelligence-Indeed` (78.2%) 与 `Claude Computer Use` (77.1%)；浏览器×文件协同达 **88.89%** |
| **BU Bench · 加权评分** | 200 | **79.38%** (15,875/20,000 分) | **$0.0586** | 13m 21s | 77.0 | **63 题拿下 100/100 满分**；原分超越 `BrowserCode + Claude Opus 5.5` (75.0%) 与 `BU Cloud` (72.9%)；成本仅为 `GPT-6.1 Sol` ($1.92, 81.3%) 的 **1/33** |

<sub>注：竞品数据引自各基准官方榜单（<a href="https://browser-use.com">browser-use.com</a>、<a href="https://odysseysbench.com/v1/">odysseysbench.com</a>）及各团队公开技术报告。公开归档含局部重试且每题仅计一次；全部 1,387 份原始轨迹、裁判判词与 1,121 张终态截图均可在 <a href="https://github.com/lexmount/BrowserAgent-benchmarks/tree/6cb76010a41b951bbf1227917753bd43524b55e2"><code>lexmount/BrowserAgent-benchmarks</code></a> 通过 <a href="https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/scripts/verify_scores.py"><code>verify_scores.py</code></a> 1 秒本地复算。</sub>

### 六大基准的外部因素影响说明（排除客观不可抗力后的真实能力上限）

上表主分数坚持采用**严格全集分母**——所有遭遇反爬验证墙、源站 HTTP 403、题面历史日期过期及裁判网关风控的任务一律按 `0` 分计入。但由于全部 6 套基准均运行在真实生产网站上，每套基准都客观存在智能体无法控制的外部阻断（凡属混合失误、引用核验归零或结账页安全停步的任务，如 WebVoyager 中 3 道抵达支付页后按安全规范停步的酒店预订题，**一律从严保留为失败，绝不归入外因**）：

<details open>
<summary><b>展开查看全部 6 套基准的外部阻断构成与排除外因后的可达表现</b></summary>

- **Online-Mind2Web** — 排除 **2** 道反爬验证阻断（[Backcountry 首步 AWS WAF 人机验证](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/online-mind2web/results/d730f4ff450da1bd60a836163736ef6a_110325/result.json) 与 [B&amp;H 加购接口 Cloudflare HTTP 403](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/online-mind2web/results/2c8ef01a92c71ba9ef2e59bb17eea2b3_110325/result.json)）后，可达通过率为 **99.66%**（`297 / 298`），300 题中仅 **1** 题纯智能体失误。
- **WebVoyager（13 站）** — 排除 **7** 道客观受阻题（5 道要求预订 2025 历史过期日期或超售票窗口日期如 [Booking--8](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/webvoyager/results/Booking--8/result.json)，以及 [GitHub DataDome 403](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/webvoyager/results/GitHub--40/result.json) 与 [Apple 门店库存接口 HTTP 541](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/webvoyager/results/Apple--9/result.json)）后，可达通过率为 **98.61%**（`498 / 505`，**13 个站点中有 10 站达到 100%**）。
- **BU Bench · 二元评分（100 题）** — 排除 **6** 道客观阻断（5 道 PerimeterX / Bot-or-Not 强人机验证墙如 [#041](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/bu-bench-v1/results/7966e6bd-f197-43d0-9ee5-88fab61c8c36/result.json) 及 1 道无测试账号的 [Temu 全站强制登录墙](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/bu-bench-v1/results/d61e1671-f68b-4c9a-bf8a-ef437f17901c/result.json)）后，可达通过率跃升至 **97.87%**（`92 / 94`，100 题仅 **2** 题纯智能体失误，领先 `Cook Browser` 94.0% 与 `Aside + GPT-5.5` 93.0%）。
- **Odysseys（200 题 · 1,225 评分项）** — 排除 **64** 项单一外因阻断评分项（47 项人机验证、15 项 HTTP 403 拒访、2 项网络/登录门禁，[示例](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/odysseys-v1/results/0ab48db6076089bbcf42047d162009a50eb9ca50/result.json)）及 **1** 项上游裁判网关风控拒判后，可达得分为 **93.36%**（`1,083 / 1,160`；最难 Hard 组高达 **95.18%**）。
- **BU Bench · 加权评分（200 题 · 20,000 分）** — 严格零非外因宽扣，仅排除 32 道题中经逐项核证的 **1,117** 纯外因受阻权重（如 [Tesla 招聘全站 Akamai HTTP 403](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/bu-bench-v2.1/results/bu2-181/result.json)）与 **100** 网关风控不可判权重后，可达得分为 **84.52%**（`15,875 / 18,783`，以 **1/33** 成本超越 `BrowserCode + GPT-6.1 Sol` 的 81.30%）。
- **OSWorld-Verified · 子集（75 题）** — 排除 **4** 道客观阻断（1 道 [Akamai 403 拒访](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/osworld-75/results/cabb3bae-cccb-41bd-9f5d-0f3a9fecd825/result.json)、2 道 [静态金标过期](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/osworld-75/results/d1acdb87-bb67-4f30-84aa-990e56a09c92/result.json) 及 1 道上游 docx 评估脚本缺陷）后，可达得分为 **84.50%**（`59.99 / 71`，超越 `Ouroboros + Claude Sonnet 4.6` 的 83.58%）。

</details>

---

## 快速开始（免密钥）

环境要求：**Node.js ≥ 22.19**、**pnpm 10**，以及本机已安装 **Chrome 或 Chromium**。

```sh
git clone https://github.com/lexmount/Onsight-web.git
cd Onsight-web
pnpm install --frozen-lockfile
pnpm build
pnpm demo
```

[`examples/local.ts`](examples/local.ts) 会启动真实 Chrome 标签页，用 JavaScript 自动跳过售罄的 `$4` 通票、点击最便宜的可用通票并从 DOM 读回 `{"pass":"Lake $8"}`——**无需任何大模型 API 密钥即可体验完整执行闭环**。

## 接入真实大模型

在环境变量中配置 `OPENAI_API_KEY`（或通过 `MODEL` 指定其他模型服务并提供对应凭据），运行 `pnpm live`（[`examples/live.ts`](examples/live.ts)）：

```ts
import { Browser, Onsight, Type } from '@lexmount/onsight-web';

const agent = await Onsight.create({
  model: 'openai/gpt-5.4',
  browser: Browser.chromium({ headless: true }),
  allowedDomains: ['example.org'],
  highlightActions: true,
});

try {
  const result = await agent.run('Open https://example.org/ and read its main heading.', {
    schema: Type.Object({ heading: Type.String() }),
    maxSteps: 6,
  });
  if (result.status !== 'completed') throw new Error(result.error || result.text);
  console.log(result.output);
} finally {
  await agent.close();
}
```

> [!IMPORTANT]
> **安全边界提示**：模型生成的 JavaScript 在 Node.js 进程中运行，可访问文件系统与网络。请在隔离容器或虚拟机中使用最小权限凭据运行。浏览器的 `allowedDomains` 域名白名单仅约束 Chrome 页面导航，不隔离 Node.js 网络调用。运行目录中的轨迹与录屏可能包含敏感页面信息，请妥善保管。

## 开源许可

本项目采用 [MIT 许可证](LICENSE) 开源，基于 [Browser Use Pi](https://github.com/browser-use/browser-use-pi) 构建。
