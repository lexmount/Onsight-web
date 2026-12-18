import { Browser, Onsight, Type } from '@lexmount/onsight-web';

const model = process.env.MODEL || 'openai/gpt-5.4';
if (model.startsWith('openai/') && !process.env.OPENAI_API_KEY) {
  throw new Error('Set OPENAI_API_KEY for the live example or run pnpm demo for the local one.');
}

const agent = await Onsight.create({
  model,
  browser: Browser.chromium({ headless: true }),
  allowedDomains: ['example.org'],
  workspace: './artifacts/example',
});

try {
  const result = await agent.run('Open https://example.org/ and read its main heading.', {
    schema: Type.Object({ heading: Type.String() }),
    maxSteps: 6,
    timeoutMs: 60_000,
  });
  if (result.status !== 'completed') throw new Error(result.error || result.text);
  console.log(result.output);
} finally {
  await agent.close();
}
