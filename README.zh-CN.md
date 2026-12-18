<p align="center">
  <a href="https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF">
    <img src="assets/onsight-web.zh-CN.svg" alt="Onsight Web — 面向 Chrome 的 TypeScript 网页编码智能体" width="100%">
  </a>
</p>

<p align="center">
  <a href="README.md"><img src="https://img.shields.io/badge/Language-English-1d5bff?style=flat-square" alt="English"></a>
  <a href="https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF"><img src="https://img.shields.io/badge/%E4%BA%A4%E4%BA%92%E5%BC%8F%E6%8A%A5%E5%91%8A-6_%E5%A4%A7%E5%9F%BA%E5%87%86%E4%B8%8E%E9%AB%98%E6%B8%85%E8%A7%86%E9%A2%91-0d9668?style=flat-square" alt="交互式评测报告"></a>
  <a href="https://github.com/lexmount/BrowserAgent-benchmarks/tree/6cb76010a41b951bbf1227917753bd43524b55e2"><img src="https://img.shields.io/badge/%E5%BC%80%E6%BA%90%E8%BD%A8%E8%BF%B9-1%2C387_%E9%A2%98_(1%E7%A7%92%E9%AA%8C%E5%88%86)-0f172a?style=flat-square" alt="1,387 题开源轨迹"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <b>Onsight Web 是一个通过 CDP 驱动 Chrome、并在持久会话中实时编写与执行 JavaScript 的 TypeScript 网页智能体。</b><br>
  告别「每点一下按钮就往返一次大模型」：它在一段代码里串联筛选交互、DOM 就绪等待、多标签页并行读取、跨页计算以及写入后的重开核验。
</p>

<p align="center">
  <a href="#快速开始免密钥">快速开始（免密钥）</a> ·
  <a href="#真实任务演示视频">演示视频</a> ·
  <a href="#核心能力与架构优势">核心能力</a> ·
  <a href="#六大基准成本耗时与业界对比">评测成绩与成本对比</a> ·
  <a href="https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF">双语交互式报告 ↗</a>
</p>

<p align="center">
  <a href="https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF">
    <img src="assets/demo-hero-cryptpad.gif" alt="Onsight Web 抓取 421 场日本职棒赛程、在 JS 中对 3,595 套 12 主场行程排序、在 CryptPad 显示已保存后重开揪出残留测试文字并二次核验全部 12 场比赛" width="100%">
  </a>
</p>

<p align="center">
  <sub><b>网页显示「已保存」之后，真的写进去了吗？</b> 在 <a href="https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/odysseys-v1/results/fc98d55986ef93480fb659db44e070c04f93301a/trajectory.txt">Odysseys 第 094 题</a>（整题推理成本仅 <b>$0.096</b>）中，智能体从 <code>npb.jp</code> 抓取 <b>421 场比赛</b>，用代码对 <b>3,595 套候选行程</b>排序，把覆盖 12 座主场的行程写入 CryptPad。尽管编辑器已提示「Saved」，智能体重开文档后发现顶部仍残留 <a href="https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/odysseys-v1/results/fc98d55986ef93480fb659db44e070c04f93301a/trajectory.txt#L5031-L5059">测试标题与段落</a>，随即清理重写并二次重开，<a href="https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/odysseys-v1/results/fc98d55986ef93480fb659db44e070c04f93301a/trajectory.txt#L5146-L5170">确认 12 场比赛完整无误</a>。</sub>
</p>

---

## 核心能力与架构优势

| 核心能力 | 解决什么实际问题 | 对应源码 |
| :--- | :--- | :--- |
| **单回合复合 JS 执行** | 在同一次模型调用内完成点击筛选、`page.waitFor` 动态条件等待与更新后的数据提取，显著压缩模型往返步数与端到端延迟。 | [`src/page.ts`](src/page.ts#L431) |
| **跨页面持久 V8 会话** | 表格、变量与自定义函数在切换页面后依然保留；基于 AST 的顶层变量透明重绑定，避免多轮对话中 `const` / `let` 重复声明报错。 | [`src/repl-transform.ts`](src/repl-transform.ts#L88) |
| **12 标签页并行读取与降噪** | 支持最多 12 个页面并发打开与提取，剔除脚本广告噪声并保留 JSON-LD 与表格结构，完整正文落盘备查、仅向模型回传关键词上下文。 | [`src/lexmount-helpers.ts`](src/lexmount-helpers.ts#L2353) |
| **自适应等待与 94.7% 缓存命中** | 用网络/DOM 静默探针替代固定秒数盲等；消除每步动态时间戳对上下文前缀的污染，实现 **94.7% 提示词缓存命中率**。 | [`src/core/budget-delivery.ts`](src/core/budget-delivery.ts#L81) |
| **原子分段保存与交付前自检** | `checkpoint()` 将阶段结果原子写入磁盘，超时或重启不丢进度；交付护栏自动校验结构化 Schema、拦截空文件与占位草稿，并触发重开复核。 | [`src/agent.ts`](src/agent.ts#L529) · [`src/lexmount-helpers.ts`](src/lexmount-helpers.ts#L1897) |
| **人机协同接管与内置录屏** | 运行中支持 `pause()`、`steer()`、手动 `execute()` 与 `resume()`；内置高风险动作审批策略、凭据自动脱敏、不污染页面 DOM 的 DevTools 橙框高亮及 MP4/GIF 导出。 | [`src/index.ts`](src/index.ts#L652) · [`src/core/approval-policy.ts`](src/core/approval-policy.ts#L186) · [`src/video.ts`](src/video.ts#L63) |

---

## 真实任务演示视频

> 前往 **[Onsight Web 双语交互式报告 ↗](https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF)** 可自由切换观看全部三段 1440P 高清 MP4 实录与逐题证据。

### 1. 穿越 5 层运营商弹窗的复杂电商配置与购物车核验（`$0.019` · `100/100` 满分）

在英国运营商 `ee.co.uk` 选配 **群青色 iPhone 16**、绑定月付套餐与 eSIM，连续稳健越过 Cookie 授权、碎屏险确认、反诈包挽留、消费限额与手机壳加购 5 道弹窗，勾选 **Apple Arcade** 权益包，并在结账前滑出购物车抽屉逐项核实 DOM 明细（[完整开源轨迹 ↗](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/bu-bench-v2.1/results/bu2-144/trajectory.txt)）：

<p align="center">
  <img src="assets/demo-ee-iphone16.gif" alt="EE.co.uk 选配群青色 iPhone 16、月付套餐与 Apple Arcade 并核验购物车抽屉，单题仅花费 $0.019" width="100%">
</p>

### 2. 57 秒、半美分完成在线双榜排序与集合对账（`$0.0056` · `12` 回合）

打开 Box Office Mojo 2020 全球票房榜（200 部影片），将全球票房前十写入持久 V8 变量，在同一张实时表格切换北美票房降序重排，直接在 JavaScript 中算出 6 部重叠影片并完成本地 JSON 检查点自检——全程仅 **57.0 秒、花费 $0.0056**（[完整开源轨迹 ↗](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/bu-bench-v1/results/5a0c2db3-a687-4dfe-b7e7-22d01eae23f6/trajectory.txt)）：

<p align="center">
  <img src="assets/demo-boxoffice-57s.gif" alt="57 秒花费 $0.0056 在持久 JavaScript 会话内完成 Box Office Mojo 全球与北美双榜前十交叉对账" width="100%">
</p>

---

## 六大基准、成本耗时与业界对比

Lexmount 完整生产系统（基于本仓库同源 TypeScript 网页编码内核，配合托管检索/抽取工具与 Python 协处理，主模型采用 **DeepSeek V4.1 Flash**，冻结提交 `e26c48d2`）在 **6 大权威公网与桌面浏览器基准（共 1,387 道真实任务）** 上完成了官方裁判实测。**全部 1,387 题总推理账单仅 $44.11**（单题中位 `$0.0162` / 均值 `$0.0318`，按官方闲时单价 `$0.003/1M` 缓存命中输入、`$0.15/1M` 未命中输入、`$0.60/1M` 输出核算，整体提示词缓存命中率高达 **94.73%**）。本仓库开源的 `@lexmount/onsight-web` 为独立可运行的 TypeScript 核心引擎包，尚未单独重跑全部 1,387 题。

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
