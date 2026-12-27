import test from 'node:test';
import assert from 'node:assert/strict';

import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { authenticateWeb, redactLaunchOutput } from './fixtures/native-web-client.mjs';

// Real headless Chrome. No third-party indexes or existing profile.
// A bundled playwright-core may be selected explicitly; normal installs use devDependencies.
test('official Discover opens on an isolated authenticated Johnason Web profile', { timeout: 80000 }, async t => {
  const { chromium } = await import(process.env.DSH_TEST_PLAYWRIGHT_PATH
    ? pathToFileURL(process.env.DSH_TEST_PLAYWRIGHT_PATH).href : 'playwright-core');
  const root = await mkdtemp(join(tmpdir(), 'dsh-market-discover-'));
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-browser-workspace-'));
  // The market needs no native desktop operator or account login.
  const patch=join(root,'isolated.patch.json');
  await writeFile(patch, JSON.stringify(['ui-cua','cua-runtime','deepseek-account','ui-account-notifications','ui-settings-account'].map(id=>({id,disabled:true}))));
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [fileURLToPath(new URL('../src/cli.mjs', import.meta.url)), 'web', '--data-dir', root, '--workspace',workspace,'--patch',patch,'--port', String(port), '--no-open'], {
    env: { PATH: process.env.PATH, HOME: root, TMPDIR: process.env.TMPDIR }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', bytes => { output += bytes; });
  child.stderr.on('data', bytes => { output += bytes; });
  const exit = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); await exit; });
  const deadline = Date.now() + 30000;
  while (!output.includes(`dsh web: ${url}`)) {
    assert.equal(child.exitCode, null, redactLaunchOutput(output));
    assert.ok(Date.now() < deadline, `Web startup timed out: ${redactLaunchOutput(output)}`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const client = await authenticateWeb(output, url);

  assert.equal((await fetch(url)).status,401);
  const browser=await chromium.launch({headless:true,executablePath:process.env.DSH_TEST_BROWSER_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  t.after(()=>browser.close());
  const page=await browser.newPage({locale:'zh-CN'});
  await client.authenticateBrowser(page.context());
  await page.route('**/*',route=>new URL(route.request().url()).origin===url ? route.continue() : route.abort());
  await page.goto(url);
  page.setDefaultTimeout(15000);
  await page.getByRole('button',{name:'插件',exact:true}).waitFor();
  const next=page.getByRole('button',{name:'继续',exact:true});
  await next.click();
  await page.getByRole('button',{name:'插件',exact:true}).click();
  await page.getByRole('tab',{name:'发现',exact:true}).click();
  await page.getByRole('button',{name:/添加索引源/}).first().click();
  await page.getByRole('dialog',{name:'索引源'}).getByRole('textbox',{name:'源地址'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'插件市场',exact:true}).count(),0);
});
