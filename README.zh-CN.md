[![Onsight Web — 用 TypeScript 驱动 Chrome 的网页智能体。Lexmount 完整系统在 Online-Mind2Web 上的通过率为 99%。](assets/onsight.svg)](https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF)

[English](README.md) · [快速开始](#快速开始) · [交互式评测报告](https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF) · [1,387 条任务记录](https://github.com/lexmount/BrowserAgent-benchmarks/tree/6cb76010a41b951bbf1227917753bd43524b55e2)

**Onsight Web 是一个会边浏览、边写 JavaScript 的 TypeScript 网页智能体。** 用一句话告诉它目标，它就能操作 Chrome，跨页面保留数据，按你指定的结构返回结果。

在 Online-Mind2Web 的 300 项任务中，Lexmount 完整系统**通过了 297 项**。3 项未通过的任务中，有 2 项分别遇到[人机验证](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/online-mind2web/results/d730f4ff450da1bd60a836163736ef6a_110325/result.json)和[加购请求被拒](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/online-mind2web/results/2c8ef01a92c71ba9ef2e59bb17eea2b3_110325/result.json)。若只看可正常操作的任务，通过率还会更高。上图的 99% 仍按全部任务计算。

> 2020 年，有多少部电影同时进入全球票房和北美票房前十？

智能体一次读取 **200 行**票房数据，在 JavaScript 会话中对副本重新排序，再与网站给出的排名核对。两份前十榜单共有 **6 部电影**重合。[点选影片查看排名](https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF)，或[查看这道题的完整轨迹](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/bu-bench-v1/results/5a0c2db3-a687-4dfe-b7e7-22d01eae23f6/trajectory.txt)。

## 快速开始

准备好 Node.js 22.19 或更高版本、pnpm 10，以及 Chrome 或 Chromium。

```sh
git clone https://github.com/lexmount/Onsight-web.git
cd Onsight-web
pnpm install --frozen-lockfile
pnpm build
pnpm demo
```

[本地示例](examples/local.ts)会跳过不可选的 4 美元通票，选中最便宜的可用通票，再从页面读回 `{"pass":"Lake $8"}`。浏览器操作真实执行，模型响应已预设，无需 API 密钥。

## 接入模型

在环境变量中设置 `OPENAI_API_KEY`，运行 `pnpm live`。[示例](examples/live.ts)直接引用本仓库构建的包。切换模型时，设置 `MODEL` 并提供对应服务的凭据。

```ts
import { Browser, Onsight, Type } from '@lexmount/onsight-web';

const agent = await Onsight.create({
  model: 'openai/gpt-5.4',
  browser: Browser.chromium({ headless: true }),
  allowedDomains: ['example.org'],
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

用 [`followUp()`](src/index.ts#L336) 延续上一次任务的上下文。通过[浏览器操作](src/page.ts)和[运行事件](src/events.ts)了解智能体如何得到答案。

> [!IMPORTANT]
> 模型生成的 JavaScript 可以访问文件和网络。请使用隔离环境和最小权限的凭据。浏览器域名限制无法隔离 Node.js。运行记录可能含敏感数据，请妥善保管。

## 六组基准，1,387 项任务

这些成绩来自 Lexmount 的完整系统，使用 DeepSeek V4.1 Flash、托管工具和 Python。开源的 TypeScript 引擎尚未单独跑完这套评测。

| 基准 | 题数 | 指标 | 成绩 |
| --- | ---: | --- | ---: |
| Online-Mind2Web | 300 | 任务通过率 | **99.00%** |
| WebVoyager · 13 个网站 | 512 | 任务通过率 | **97.27%** |
| BU Bench · 二元评分 | 100 | 任务通过率 | **92.00%** |
| Odysseys | 200 | 1,225 个评分项的通过率 | **88.41%** |
| OSWorld-Verified · 子集 | 75 | 环境状态得分率 | **79.99%** |
| BU Bench · 加权评分 | 200 | 加权得分率 | **79.38%** |

[阅读双语报告](https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF) · [复核成绩](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/scripts/verify_scores.py)

## 许可

采用 [MIT 许可证](LICENSE)。本项目基于 [Browser Use Pi](https://github.com/browser-use/browser-use-pi) 开发。
