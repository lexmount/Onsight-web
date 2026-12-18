[![Onsight Web · Browse, compute and verify in Chrome](assets/onsight-web.svg)](https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF)

[简体中文](README.zh-CN.md) · [Quickstart](#quickstart) · [Interactive walkthrough](https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF) · [Benchmarks](#benchmarks)

**Onsight Web is a TypeScript agent that writes JavaScript as it browses.** In a single turn, it can apply a filter in Chrome, wait for the page to update and read the new prices. The data stays available across pages.

## What happens after “Saved”?

In [Odysseys task 094](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/odysseys-v1/results/fc98d55986ef93480fb659db44e070c04f93301a/trajectory.txt#L4), Lexmount’s full system parsed a **421-game schedule** and ranked [3,595 possible schedules](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/odysseys-v1/results/fc98d55986ef93480fb659db44e070c04f93301a/trajectory.txt#L1112-L1162) to visit all 12 home ballparks in Japanese pro baseball.

The editor said “Saved.” When the agent reopened the itinerary, it found [leftover test text](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/odysseys-v1/results/fc98d55986ef93480fb659db44e070c04f93301a/trajectory.txt#L5054-L5059). It rewrote the document, opened it again and [verified all 12 games were there](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/odysseys-v1/results/fc98d55986ef93480fb659db44e070c04f93301a/trajectory.txt#L5167-L5170).

## Inside the TypeScript engine

- **[Parallel browsing](src/lexmount-helpers.ts#L2353)** launches up to 12 tabs together, extracts relevant passages and keeps the sources.
- **[Persistent state](src/repl-transform.ts#L88)** keeps tables and functions across steps. [Checkpoints](src/lexmount-helpers.ts#L1897) preserve partial results on disk.
- **[Delivery checks](src/agent.ts#L525)** validate structured output and flag missing or empty files while the agent can still fix them.
- **[Human control](src/index.ts#L652)** lets you pause, steer and resume. Enable [approval rules](src/core/approval-policy.ts#L184) for selected actions.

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

<details>
<summary>Show the TypeScript example</summary>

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
> Model-generated JavaScript can access files and the network. Use an isolated environment with limited credentials. Browser domain rules do not sandbox Node.js. Treat saved traces as sensitive.

## Benchmarks

Lexmount’s full system ran **1,387 tasks** with DeepSeek V4.1 Flash, hosted tools and Python. The standalone TypeScript engine has yet to run the full suite on its own.

| Benchmark | Tasks | Metric | Score |
| --- | ---: | --- | ---: |
| Odysseys | 200 | Pass rate across 1,225 rubric items | **88.41%** |
| BU Bench · Weighted | 200 | Weighted score | **79.38%** |
| OSWorld-Verified · Subset | 75 | Final state score | **79.99%** |
| BU Bench · Binary | 100 | Task success | **92.00%** |
| WebVoyager · 13 sites | 512 | Task success | **97.27%** |
| Online-Mind2Web | 300 | Task success | **99.00%** |

The archive includes selected retries. Each task counts once. Online-Mind2Web includes a [verification challenge](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/online-mind2web/results/d730f4ff450da1bd60a836163736ef6a_110325/result.json) and a [blocked cart request](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/online-mind2web/results/2c8ef01a92c71ba9ef2e59bb17eea2b3_110325/result.json) as failures. The pass rate was higher on accessible tasks.

[Read the report](https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF) · [Verify the scores](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/scripts/verify_scores.py)

## License

[MIT](LICENSE). Based on [Browser Use Pi](https://github.com/browser-use/browser-use-pi).
