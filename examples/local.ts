import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createModels, fauxAssistantMessage, fauxProvider, fauxToolCall,
} from '@earendil-works/pi-ai';
import { Browser, Onsight, Type } from '@lexmount/onsight-web';

// Serve a small, self-contained page. The buttons update the DOM in a real Chrome tab.
const server = createServer((_req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(`<!doctype html><title>Trail passes</title>
    <h1>Choose a day pass</h1>
    <button disabled>Forest $4</button>
    <button>Ridge $12</button>
    <button>Lake $8</button>
    <output></output>
    <script>
      document.addEventListener('click', ({ target }) => {
        document.querySelector('output').value = target.textContent;
      });
    </script>`);
});

const workspace = await mkdtemp(join(tmpdir(), 'onsight-demo-'));
let agent: Onsight | undefined;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/`;

  // Script the model turns so this demo can run with no provider account.
  // Chrome computes the available choices and the selected value at runtime.
  const faux = fauxProvider({ tokensPerSecond: 100_000 });
  const models = createModels();
  models.setProvider(faux.provider);
  const model = faux.getModel();
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: 'toolUse' });
  faux.setResponses([
    call('javascript', {
      code: `
        await page.goto(${JSON.stringify(url)});
        const cheapest = await page.evaluate(() =>
          Array.from(document.querySelectorAll('button:enabled'), el => el.textContent)
            .sort((a, b) => Number(a.split('$')[1]) - Number(b.split('$')[1]))[0]
        );
        const { nodes } = await page.snapshot();
        const choice = nodes.find(n => n.role === 'button' && n.name === cheapest);
        await page.ref(choice.ref).click();
        const selected = await page.evaluate(() => document.querySelector('output').value);
        console.log(selected);
      `,
    }),
    call('finish_from_js', { expression: '({ pass: selected })', success: true }),
  ]);

  agent = await Onsight.create({
    models,
    model: `${model.provider}/${model.id}`,
    browser: Browser.chromium({ headless: true }),
    workspace,
  });
  const result = await agent.run('Select the cheapest available day pass and read the confirmation.', {
    schema: Type.Object({ pass: Type.String() }),
    maxSteps: 4,
    timeoutMs: 30_000,
  });
  if (result.status !== 'completed') throw new Error(result.error || result.text);
  assert.deepEqual(result.output, { pass: 'Lake $8' });
  console.log(JSON.stringify(result.output));
} finally {
  server.close();
  await agent?.close();
  await rm(workspace, { recursive: true, force: true });
}
