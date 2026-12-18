[![Onsight Web — a TypeScript web agent for Chrome. Lexmount’s full system scored 99% on Online-Mind2Web.](assets/onsight.svg)](https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF)

[简体中文](README.zh-CN.md) · [Quickstart](#quickstart) · [Interactive report](https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF) · [1,387 task records](https://github.com/lexmount/BrowserAgent-benchmarks/tree/6cb76010a41b951bbf1227917753bd43524b55e2)

**Onsight Web is a TypeScript agent that writes JavaScript as it browses.** Give it a goal in plain language. It can drive Chrome, keep data across pages and return a typed result.

Lexmount’s full system passed **297 of 300 Online-Mind2Web tasks**. Two of the three misses were [a human verification check](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/online-mind2web/results/d730f4ff450da1bd60a836163736ef6a_110325/result.json) and [a blocked cart request](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/online-mind2web/results/2c8ef01a92c71ba9ef2e59bb17eea2b3_110325/result.json). The pass rate was higher on accessible tasks. Both blocks count in the 99% above.

> How many films made the top ten by both worldwide and domestic box office in 2020?

The agent read **200 rows** in one browser call, sorted a copy in its JavaScript session and checked the order against the live site. **Six films** appeared on both lists. [Explore the two rankings](https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF) or [follow the execution trace](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/bu-bench-v1/results/5a0c2db3-a687-4dfe-b7e7-22d01eae23f6/trajectory.txt).

## Quickstart

Use Node.js 22.19 or newer, pnpm 10 and Chrome or Chromium.

```sh
git clone https://github.com/lexmount/Onsight-web.git
cd Onsight-web
pnpm install --frozen-lockfile
pnpm build
pnpm demo
```

The [local demo](examples/local.ts) skips an unavailable $4 pass, selects the cheapest available option and reads back `{"pass":"Lake $8"}`. It drives a real browser with scripted model responses. No API key required.

## Run a live task

Set `OPENAI_API_KEY` in your environment and run `pnpm live`. The [example](examples/live.ts) uses the package built in this checkout. Set `MODEL` to switch providers and supply that provider’s credentials.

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

Use [`followUp()`](src/index.ts#L336) to continue with the same context. Inspect [browser actions](src/page.ts) and [run events](src/events.ts) to see how the agent reached its answer.

> [!IMPORTANT]
> Model-generated JavaScript can access files and the network. Use an isolated environment with limited credentials. Browser domain rules do not sandbox Node.js. Treat saved traces as sensitive.

## Six benchmarks, 1,387 tasks

Lexmount’s full system used DeepSeek V4.1 Flash, hosted tools and Python. The standalone TypeScript engine has yet to run the full suite on its own.

| Benchmark | Tasks | Metric | Score |
| --- | ---: | --- | ---: |
| Online-Mind2Web | 300 | Task success | **99.00%** |
| WebVoyager · 13 sites | 512 | Task success | **97.27%** |
| BU Bench · Binary | 100 | Task success | **92.00%** |
| Odysseys | 200 | Pass rate across 1,225 rubric items | **88.41%** |
| OSWorld-Verified · Subset | 75 | Final state score | **79.99%** |
| BU Bench · Weighted | 200 | Weighted score | **79.38%** |

[Read the report](https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF) · [Verify the scores](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/scripts/verify_scores.py)

## License

[MIT](LICENSE). Based on [Browser Use Pi](https://github.com/browser-use/browser-use-pi).
