[![Onsight Web · 在 Chrome 中浏览、计算并核验结果](assets/onsight-web.svg)](https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF)

[English](README.md) · [快速开始](#快速开始) · [交互案例](https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF) · [评测结果](#评测结果)

**Onsight Web 是一个能在浏览网页时写代码的 TypeScript 智能体。** 一段 JavaScript 就能在 Chrome 里点击筛选、等待页面更新、读出新价格。切换页面后，上一页的数据还能接着用。

## 网页显示「已保存」之后呢？

在 [Odysseys 第 094 题](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/odysseys-v1/results/fc98d55986ef93480fb659db44e070c04f93301a/trajectory.txt#L4)中，目标是去日本职棒的 12 座主场各看一场比赛。Lexmount 完整系统读入 **421 场比赛**，用代码对 [3,595 套候选行程排序](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/odysseys-v1/results/fc98d55986ef93480fb659db44e070c04f93301a/trajectory.txt#L1112-L1162)，再把选定的行程写进在线文档。

编辑器显示「已保存」。智能体重开文档，发现[测试文字还在](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/odysseys-v1/results/fc98d55986ef93480fb659db44e070c04f93301a/trajectory.txt#L5054-L5059)。它重写文档后再次打开，确认[测试文字已清除，12 场比赛都在](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/odysseys-v1/results/fc98d55986ef93480fb659db44e070c04f93301a/trajectory.txt#L5167-L5170)。

## 开源引擎能做什么

- **[并行浏览](src/lexmount-helpers.ts#L2353)**　同时打开最多 12 个标签页，提取相关段落，保留正文和出处。
- **[跨页计算](src/repl-transform.ts#L88)**　沿用之前的表格和函数。长任务可以[分段保存](src/lexmount-helpers.ts#L1897)，超时后仍能读取已完成的部分。
- **[交付检查](src/agent.ts#L525)**　校验返回的数据结构，发现引用的文件缺失或为空时，给智能体补救的机会。
- **[人工接手](src/index.ts#L652)**　运行中可以暂停、补充指令、再继续。启用[审批规则](src/core/approval-policy.ts#L184)后，指定操作会先请求确认。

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

<details>
<summary>查看 TypeScript 调用示例</summary>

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

</details>

> [!IMPORTANT]
> 模型生成的 JavaScript 可以访问文件和网络。请使用隔离环境和最小权限的凭据。浏览器域名限制无法隔离 Node.js。运行记录可能含敏感数据，请妥善保管。

## 评测结果

Lexmount 完整系统使用 DeepSeek V4.1 Flash、托管工具和 Python，运行了 **1,387 项任务**。开源的 TypeScript 引擎尚未单独跑完这套评测。

| 基准 | 题数 | 指标 | 成绩 |
| --- | ---: | --- | ---: |
| Odysseys | 200 | 1,225 个评分项的通过率 | **88.41%** |
| BU Bench · 加权评分 | 200 | 加权得分率 | **79.38%** |
| OSWorld-Verified · 子集 | 75 | 环境状态得分率 | **79.99%** |
| BU Bench · 二元评分 | 100 | 任务通过率 | **92.00%** |
| WebVoyager · 13 个网站 | 512 | 任务通过率 | **97.27%** |
| Online-Mind2Web | 300 | 任务通过率 | **99.00%** |

公开记录包含部分重试，每题只计一次。Online-Mind2Web 中的[人机验证](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/online-mind2web/results/d730f4ff450da1bd60a836163736ef6a_110325/result.json)和[加购受阻](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/online-mind2web/results/2c8ef01a92c71ba9ef2e59bb17eea2b3_110325/result.json)均按失败计入。若只看可正常操作的任务，通过率还会更高。

[阅读双语报告](https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF) · [复核成绩](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/scripts/verify_scores.py)

## 许可

采用 [MIT 许可证](LICENSE)。本项目基于 [Browser Use Pi](https://github.com/browser-use/browser-use-pi) 开发。
