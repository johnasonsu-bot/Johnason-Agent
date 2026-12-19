#!/usr/bin/env node
// Keep native Web launch credentials out of Terminal output and log files.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join, resolve } from 'node:path';
const [cli, data, port = '3107'] = process.argv.slice(2);
if (!cli || !data || !isAbsolute(cli) || !isAbsolute(data) || !/^\d+$/.test(port) || +port < 1 || +port > 65535) {
  console.error('启动参数无效：需要配套 CLI、独立数据目录和有效端口。');
  process.exit(1);
}
const runtimePath = new URL('./runtime.json', import.meta.url);
if (existsSync(runtimePath)) {
  try {
    const expected = JSON.parse(readFileSync(runtimePath, 'utf8'));
    const root = resolve(dirname(cli), '../../..');
    if (realpathSync(cli) !== realpathSync(expected.cli) || process.versions.node !== expected.nodeVersion || !expected.sources?.length) throw new Error();
    for (const source of expected.sources) {
      if (isAbsolute(source.path) || source.path.split('/').includes('..') || !/^[a-f0-9]{64}$/.test(source.sha256)) throw new Error();
      const actual = createHash('sha256').update(readFileSync(join(root, source.path))).digest('hex');
      if (actual !== source.sha256) throw new Error();
    }
  } catch {
    console.error('配套运行时与本构筑不一致。请重新构筑配套包；不会回退到其他 DSH 或启动旧配置。');
    process.exit(1);
  }
}
const child = spawn(process.execPath, [cli, 'web', '--data-dir', data, '--workspace', join(data, 'workspace'),
  '--desktop-pilot', '--pilot-mailbox', join(data, 'desktop-pilot-mailbox'), '--port', port], {
  // A separate process group receives one forwarded signal, not the terminal
  // broadcast plus another forwarded copy. Web input happens in its browser.
  cwd: join(data, 'workspace'), detached: true, stdio: ['ignore', 'pipe', 'pipe'],
});
let prefix = '', ready = false;
const receive = bytes => {
  if (ready) return;
  prefix = (prefix + bytes.toString()).slice(-8192);
  if (prefix.includes(`dsh web: http://127.0.0.1:${port}`)) {
    ready = true; prefix = '';
    console.log('DSH 测试服务已就绪；请使用自动打开的浏览器窗口（已授权入口）。');
  }
};
child.stdout.on('data', receive);
child.stderr.on('data', receive);
let stopping = false;
const stop = signal => {
  if (stopping) return;
  stopping = true;
  child.kill(signal);
};
process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGHUP', () => stop('SIGTERM'));
child.on('error', () => { console.error('无法启动配套 DSH 运行时。'); process.exitCode = 1; });
child.on('exit', (code, signal) => {
  prefix = '';
  if (!ready) console.error('DSH 尚未就绪即退出；请检查 Node 版本、配套构筑和端口是否被占用。启动凭据未写入日志。');
  else console.log('DSH 测试服务已停止；本次测试数据已保留。');
  process.exitCode = code ?? (signal === 'SIGINT' || signal === 'SIGTERM' ? 0 : 1);
});
