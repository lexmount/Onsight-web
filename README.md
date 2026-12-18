<p align="center">
  <a href="https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF">
    <img src="assets/onsight-web.svg" alt="Onsight Web — TypeScript Web Agent for Chrome" width="100%">
  </a>
</p>

<p align="center">
  <a href="README.zh-CN.md"><img src="https://img.shields.io/badge/%E8%AF%AD%E8%A8%80-%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-1d5bff?style=flat-square" alt="简体中文"></a>
  <a href="https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF"><img src="https://img.shields.io/badge/Interactive_Report-6_Benchmarks_%26_HD_Demos-0d9668?style=flat-square" alt="Interactive Report"></a>
  <a href="https://github.com/lexmount/BrowserAgent-benchmarks/tree/6cb76010a41b951bbf1227917753bd43524b55e2"><img src="https://img.shields.io/badge/Public_Traces-1%2C387_Tasks_(1s_Audit)-0f172a?style=flat-square" alt="1,387 Public Traces"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <b>Onsight Web is a TypeScript web agent that writes and executes JavaScript in a persistent session while driving Chrome over CDP.</b><br>
  Instead of burning one LLM round-trip per click, it chains DOM mutations, live readiness waits, parallel tab reads, cross-page computation, and post-save reload checks in code.
</p>

<p align="center">
  <a href="#quickstart">Quickstart (No API Key)</a> ·
  <a href="#real-world-demos">Demo Videos</a> ·
  <a href="#why-onsight-web">Core Capabilities</a> ·
  <a href="#benchmarks-cost--industry-comparison">Benchmarks &amp; Cost</a> ·
  <a href="https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF">Interactive Report ↗</a>
</p>

<p align="center">
  <a href="https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF">
    <img src="assets/demo-hero-cryptpad.gif" alt="Onsight Web parsing 421 NPB baseball games, ranking 3,595 schedules in JS, catching leftover test text after CryptPad showed Saved, and reloading to verify all 12 games" width="100%">
  </a>
</p>

<p align="center">
  <sub><b>What happens after a web app says “Saved”?</b> In <a href="https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/odysseys-v1/results/fc98d55986ef93480fb659db44e070c04f93301a/trajectory.txt">Odysseys #094</a> (total inference cost <b>$0.096</b>), the agent parsed <b>421 live baseball games</b> on <code>npb.jp</code>, ranked <b>3,595 valid 12-stadium trips</b> in JavaScript, and wrote the itinerary into CryptPad. Although the editor displayed “Saved”, reloading the document exposed <a href="https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/odysseys-v1/results/fc98d55986ef93480fb659db44e070c04f93301a/trajectory.txt#L5031-L5059">leftover test text</a>. The agent scrubbed it, saved again, and <a href="https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/odysseys-v1/results/fc98d55986ef93480fb659db44e070c04f93301a/trajectory.txt#L5146-L5170">re-verified all 12 games</a> on a second reload.</sub>
</p>

---

## Why Onsight Web

| Capability | What It Does in Practice | Engine Source |
| :--- | :--- | :--- |
| **Compound JS Turns** | Executes filter clicks, live DOM predicate waits (`page.waitFor`), and structured table reads inside a single model turn—cutting LLM round-trips and latency. | [`src/page.ts`](src/page.ts#L431) |
| **Persistent Cross-Page State** | Keeps variables, parsed datasets, and helper functions alive across navigations in a V8/Node REPL. AST top-level rebinding avoids `const`/`let` redeclaration crashes across turns. | [`src/repl-transform.ts`](src/repl-transform.ts#L88) |
| **12-Tab Parallel Reading** | Opens up to 12 pages concurrently, strips script/layout noise while keeping JSON-LD and tables, saves full Markdown sources on disk, and returns targeted keyword passages. | [`src/lexmount-helpers.ts`](src/lexmount-helpers.ts#L2353) |
| **Adaptive Waits & 94.7% Cache Hit** | Replaces blind fixed sleeps with network/DOM quiescence probes and keeps step prompts free of clock-timestamp noise—driving a **94.7% prompt cache hit rate**. | [`src/core/budget-delivery.ts`](src/core/budget-delivery.ts#L81) |
| **Checkpoints & Delivery Guardrails** | `checkpoint()` atomically persists partial JSON progress against timeouts; pre-delivery checks enforce TypeBox schemas, reject placeholder text, verify referenced files, and prompt reload verification. | [`src/agent.ts`](src/agent.ts#L529) · [`src/lexmount-helpers.ts`](src/lexmount-helpers.ts#L1897) |
| **Human Control & Session Video** | `pause()`, `steer()`, manual `execute()`, `resume()`, inline approval rules for high-risk actions, credential redaction, DevTools action highlights invisible to page DOM, and MP4/GIF recording export. | [`src/index.ts`](src/index.ts#L652) · [`src/core/approval-policy.ts`](src/core/approval-policy.ts#L186) · [`src/video.ts`](src/video.ts#L63) |

---

## Real-World Demos

> Watch all three full-resolution HD MP4 recordings with interactive controls in the **[Onsight Web Interactive Report ↗](https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF)**.

### 1. Dynamic Commercial SPA Configurator Across 5 Modals (`$0.019` · `100/100` Score)

Navigating `ee.co.uk` to configure an **iPhone 16 in Ultramarine**, lock a monthly airtime plan + eSIM, bypass five carrier consent and upsell dialogs (cookies, insurance, Scam Guard, spend cap, phone case), attach the **Apple Arcade** add-on, and verify every basket line item in the live DOM before stopping safely pre-checkout ([full trajectory ↗](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/bu-bench-v2.1/results/bu2-144/trajectory.txt)):

<p align="center">
  <img src="assets/demo-ee-iphone16.gif" alt="Configuring iPhone 16 Ultramarine, airtime plan, and Apple Arcade on EE.co.uk and verifying the live basket drawer for $0.019" width="100%">
</p>

### 2. 57-Second In-Browser Dual-Sort Table Reconciliation (`$0.0056` · `12` Turns)

Opening Box Office Mojo's live 200-row 2020 Worldwide table, capturing the Worldwide Top 10 into persistent V8 memory, re-sorting the **exact same table** by Domestic gross, computing the 6-film intersection in JavaScript, and auditing workspace JSON checkpoints—completed in **57.0 seconds for half a cent** ([full trajectory ↗](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/bu-bench-v1/results/5a0c2db3-a687-4dfe-b7e7-22d01eae23f6/trajectory.txt)):

<p align="center">
  <img src="assets/demo-boxoffice-57s.gif" alt="Reconciling Box Office Mojo Worldwide vs Domestic Top-10 rankings in persistent JavaScript in 57 seconds for $0.0056" width="100%">
</p>

---

## Benchmarks, Cost & Industry Comparison

Lexmount’s full production system (pairing this TypeScript browser-coding kernel with hosted search/extraction tools and a Python co-processor on **DeepSeek V4.1 Flash**, frozen commit `e26c48d2`) was evaluated across **6 live web and desktop-browser benchmarks (1,387 tasks total)**. Total inference spend across all 1,387 tasks was **$44.11** (`$0.0162` median / `$0.0318` mean per task, **94.73% prompt cache hit rate** at official off-peak pricing: `$0.003/1M` cached input, `$0.15/1M` uncached input, `$0.60/1M` output). The standalone `@lexmount/onsight-web` package ships the open-source TypeScript engine and has not yet been benchmarked in isolation across all 1,387 tasks.

<p align="center">
  <a href="https://yours.lexmount.cn/artifact-site/s/AvuJI6aSM_PF#scores">
    <img src="assets/benchmark-comparison.svg" alt="6-Benchmark Accuracy, Speed, Cost and Competitor Comparison across 1,387 Live Tasks" width="100%">
  </a>
</p>

| Benchmark | Tasks | Strict Score (All Tasks) | Median Cost / Task | Median Wall Time | Median Turns | Published Industry Context & Cost Ratio |
| :--- | ---: | ---: | ---: | ---: | ---: | :--- |
| **Online-Mind2Web** | 300 | **99.00%** (297/300) | **$0.0155** | 4m 56s | 36.0 | Ties `Aside + GPT-5.5` (99.0%), beats `Browser Use Cloud` (98.0%); **1/21×** cost of `Dassi + Gemini` ($0.32, 96.3%) |
| **WebVoyager · 13 sites** | 512 | **97.27%** (498/512) | **$0.0082** | 2m 10s | 20.0 | **7 sites at 100%** raw pass; beats `H Company Surfer 2` (97.1%); **1/166×** cost of `browser-control + Claude Fable 5` ($1.36, 99.2%) |
| **BU Bench · Binary** | 100 | **92.00%** (92/100) | **$0.0171** | 4m 32s | 28.0 | Beats `BrowserCode + Claude Opus 4.8` (89.5%) raw, faster than `Aside + GPT-5.5` (6m 01s); **1/340×** cost of `BU OSS + Claude` ($5.81, 80.0%) |
| **Odysseys** | 200 | **88.41%** (1,083/1,225 rubrics) | **$0.0610** | 19m 33s | 89.0 | Beats `BrowserCode + Claude Opus 4.7` (87.4%) raw; **102/200 tasks 100% perfect**; Hard subset **94.70%** (`Skyvern + Opus 5`: 98.1%) |
| **OSWorld-Verified · Subset** | 75 | **79.99%** (59.99/75) | **$0.0102** | 2m 15s | 22.0 | Unmodified official evaluator; beats `Intelligence-Indeed` (78.2%) & `Claude Computer Use` (77.1%); Browser×File **88.89%** |
| **BU Bench · Weighted** | 200 | **79.38%** (15,875/20,000 pts) | **$0.0586** | 13m 21s | 77.0 | **63 tasks at 100/100**; beats `BrowserCode + Claude Opus 5.5` (75.0%) & `BU Cloud` (72.9%); **1/33×** cost of `GPT-6.1 Sol` ($1.92, 81.3%) |

<sub>Competitor metrics are taken from public benchmark leaderboards (<a href="https://browser-use.com">browser-use.com</a>, <a href="https://odysseysbench.com/v1/">odysseysbench.com</a>) and vendor technical reports under each team's published evaluation protocol. Our archive includes selected retries and counts each task once; recompute every number locally in ~1 second via <a href="https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/scripts/verify_scores.py"><code>verify_scores.py</code></a>.</sub>

### External Blockers Across All 6 Benchmarks (Why Accessible-Task Accuracy Is Even Higher)

Every headline score in the table above keeps **100% of tasks in the denominator**—counting anti-bot walls, HTTP 403s, expired benchmark dates, and unjudged content-filter refusals as `0`. Because all six suites interact with live commercial websites, each suite encountered objective external blockers outside agent control (while mixed errors, citation-guard zeros, and safety pre-checkout stops were **strictly kept as failures**):

<details open>
<summary><b>View audited external blockers &amp; accessible-task performance across all 6 benchmarks</b></summary>

- **Online-Mind2Web** — **99.66%** (`297 / 298`) when excluding **2** anti-bot walls: an [AWS WAF human check on Backcountry](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/online-mind2web/results/d730f4ff450da1bd60a836163736ef6a_110325/result.json) and a [Cloudflare HTTP 403 cart block on B&amp;H Photo](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/online-mind2web/results/2c8ef01a92c71ba9ef2e59bb17eea2b3_110325/result.json). Only **1** pure agent failure occurred across all 300 tasks.
- **WebVoyager (13 sites)** — **98.61%** (`498 / 505`, with **10 of 13 websites at 100%**) when excluding **7** external blockers: 5 tasks requesting historical 2025 or out-of-window calendar dates ([Booking--8](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/webvoyager/results/Booking--8/result.json)) plus 2 hard server blocks ([GitHub DataDome 403](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/webvoyager/results/GitHub--40/result.json), [Apple pickup API HTTP 541](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/webvoyager/results/Apple--9/result.json)). Three Booking tasks where the agent reached checkout and stopped before submitting personal payment details remain counted as failures.
- **BU Bench · Binary (100 tasks)** — **97.87%** (`92 / 94`, ranking #1 above `Cook Browser` 94.0% and `Aside + GPT-5.5` 93.0%) when excluding **6** verified external blocks: 5 PerimeterX / Bot-or-Not CAPTCHA walls ([example](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/bu-bench-v1/results/7966e6bd-f197-43d0-9ee5-88fab61c8c36/result.json)) and 1 [mandatory login redirect wall on Temu](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/bu-bench-v1/results/d61e1671-f68b-4c9a-bf8a-ef437f17901c/result.json) without test credentials. Only **2** pure agent errors across 100 tasks.
- **Odysseys (200 tasks · 1,225 rubrics)** — **93.36%** (`1,083 / 1,160` rubrics; Hard subset **95.18%**) when excluding **64** single-cause external-blocked rubrics (47 CAPTCHA/anti-bot, 15 HTTP 403 denials, 2 network/login walls; [example](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/odysseys-v1/results/0ab48db6076089bbcf42047d162009a50eb9ca50/result.json)) and **1** upstream judge content-filter refusal.
- **BU Bench · Weighted (200 tasks · 20,000 pts)** — **84.52%** (`15,875 / 18,783` pts, surpassing `BrowserCode + GPT-6.1 Sol` 81.30% at **1/33×** the cost) when excluding **1,117** audited external-blocked weight across 32 tasks (such as [Akamai HTTP 403 across Tesla Careers](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/bu-bench-v2.1/results/bu2-181/result.json)) and **100** unjudged gateway content-filter weight, with zero non-external scope deductions.
- **OSWorld-Verified · Subset (75 tasks)** — **84.50%** (`59.99 / 71`, surpassing `Ouroboros + Claude Sonnet 4.6` 83.58%) when excluding **4** verified blockers: 1 [Akamai 403 denial](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/osworld-75/results/cabb3bae-cccb-41bd-9f5d-0f3a9fecd825/result.json), 2 [stale static gold references](https://github.com/lexmount/BrowserAgent-benchmarks/blob/6cb76010a41b951bbf1227917753bd43524b55e2/osworld-75/results/d1acdb87-bb67-4f30-84aa-990e56a09c92/result.json), and 1 upstream docx evaluator defect.

</details>

---

## Quickstart

Requires **Node.js ≥ 22.19**, **pnpm 10**, and **Chrome / Chromium**.

```sh
git clone https://github.com/lexmount/Onsight-web.git
cd Onsight-web
pnpm install --frozen-lockfile
pnpm build
pnpm demo
```

[`examples/local.ts`](examples/local.ts) launches a real Chrome tab, skips a disabled `$4` pass, selects the cheapest available pass via JavaScript, and reads back `{"pass":"Lake $8"}`—**no API key required**.

## Run With a Live Model

Set `OPENAI_API_KEY` (or configure `MODEL` + your provider's API key) and run `pnpm live` ([`examples/live.ts`](examples/live.ts)):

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
> **Security Boundary**: Model-generated JavaScript executes in Node.js with filesystem and network access. Run inside an isolated container or VM with least-privilege credentials. Browser `allowedDomains` rules restrict Chrome navigation, not Node.js sockets. Treat saved workspace traces and recordings as sensitive.

## License

Released under the [MIT License](LICENSE). Built on [Browser Use Pi](https://github.com/browser-use/browser-use-pi).
