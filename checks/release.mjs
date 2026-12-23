import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, 'package.json')));
const expected = [...pkg.files, 'package.json', 'LICENSE', 'README.md'].sort();

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'contra-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH, HOME: dir, XDG_CONFIG_HOME: dir, APPDATA: dir, TMPDIR: dir,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(dir, 'empty'), GIT_ALLOW_PROTOCOL: 'file',
    npm_config_offline: 'true', npm_config_update_notifier: 'false', npm_config_cache: join(dir, 'cache'),
    npm_config_audit: 'false', npm_config_fund: 'false', npm_config_ignore_scripts: 'true',
  };
  function run(cwd, command, args, shouldFail = false, extraEnv = {}) {
    const result = spawnSync(command, args, { cwd, env: { ...env, ...extraEnv }, encoding: 'utf8', timeout: 30000 });
    if (result.error) throw result.error;
    assert.equal(result.signal, null);
    if (shouldFail) {
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /Privacy check failed/);
      assert.doesNotMatch(result.stderr, /synthetic-preview/);
    } else assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  function copy(file) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    copyFileSync(join(root, file), join(dir, file));
  }
  return { dir, run, copy };
}

test('pack exact public files, install offline and exercise consumer imports and npm run contra', (t) => {
  const { dir, run } = sandbox(t);
  const sdk = join(dir, 'sdk');
  mkdirSync(sdk);
  // Only copy the public sources and repository checks. Never copy a real checkout wholesale.
  for (const file of [...expected, '.gitignore', '.githooks/pre-push', 'checks/privacy.mjs', 'checks/release.mjs']) {
    mkdirSync(dirname(join(sdk, file)), { recursive: true });
    copyFileSync(join(root, file), join(sdk, file));
  }
  for (const file of ['.private/preview.json', 'exports/data.json', 'contra_token.json', '.env', '.contra_token.json.x.tmp',
    'contra_token.json.drafts.json', 'scripts/local-only.mjs', '.agents/private.json']) {
    mkdirSync(dirname(join(sdk, file)), { recursive: true });
    writeFileSync(join(sdk, file), 'synthetic');
  }
  const [pack] = JSON.parse(run(sdk, 'npm', ['pack', '--json', '--offline', '--ignore-scripts']));
  assert.deepEqual(pack.files.map(({ path }) => path).sort(), expected);
  const consumer = join(dir, 'consumer');
  mkdirSync(consumer);
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({ private: true, scripts: { contra: 'contra' } }));
  run(consumer, 'npm', ['install', '--offline', '--ignore-scripts', join(sdk, pack.filename)]);
  assert.match(run(consumer, 'npm', ['run', 'contra', '--', '--help']), /contra confirm/);
  run(consumer, process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import path from 'node:path';
    import { ContraClient, CLIENT_VERSION } from 'contra-mcp-starter';
    import { runAuth } from 'contra-mcp-starter/auth';
    import { defaultTokenPath, resolveTokenPath, writeToken } from 'contra-mcp-starter/scripts/token-store.mjs';
    import { createRequire } from 'node:module';
    assert.equal(createRequire(import.meta.url)('contra-mcp-starter/package.json').version, CLIENT_VERSION);
    assert.equal(typeof ContraClient, 'function');
    assert.equal(typeof runAuth, 'function');
    const file = path.join(process.env.HOME, 'contra-mcp-starter', 'contra_token.json');
    assert.equal(defaultTokenPath(), file);
    writeToken(file, { access_token: 'fake' });
    assert.equal(resolveTokenPath(), file);
    process.env.CONTRA_TOKEN_PATH = path.join(process.env.HOME, 'override.json');
    assert.equal(defaultTokenPath(), process.env.CONTRA_TOKEN_PATH);
    assert.equal(resolveTokenPath(), process.env.CONTRA_TOKEN_PATH);
  `]);
  // Exercise the installed bin with a synthetic catalog and no network access.
  writeFileSync(join(consumer, 'stub.cjs'), `
    globalThis.fetch = async (_, { body }) => {
      const { method, id, params } = JSON.parse(body);
      if (method === 'notifications/initialized') return new Response(null, { status: 202 });
      let result;
      if (method === 'initialize') result = { protocolVersion: '2025-03-26', capabilities: { tools: {} } };
      else if (method === 'tools/list') result = { tools: [{ name: 'whoami', annotations: { readOnlyHint: true } }] };
      else if (method === 'tools/call' && params.name === 'whoami') result = { structuredContent: { user: 'fixture-person' } };
      else throw new Error('Unexpected method');
      return Response.json({ jsonrpc: '2.0', id, result });
    };
  `);
  const output = run(consumer, 'npm', ['run', 'contra', '--', 'read', 'whoami'], false,
    { NODE_OPTIONS: '--require ./stub.cjs' });
  assert.match(output, /fixture-person/);
});

test('local pre-push checks every proposed tip, including removed files and tags', (t) => {
  const { dir, run, copy } = sandbox(t);
  const git = (...args) => run(dir, 'git', args);
  git('init', '-q');
  git('config', 'user.name', 'Local test');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'core.hooksPath', '.githooks');
  git('init', '--bare', '-q', 'target.git');
  for (const file of ['package.json', '.githooks/pre-push', 'checks/privacy.mjs', '.gitignore']) {
    copy(file);
    git('add', file);
  }
  git('commit', '-qm', 'Public paths');
  git('push', 'target.git', 'HEAD:refs/heads/clean');
  mkdirSync(join(dir, '.private'));
  const file = '.private/synthetic-preview.json';
  writeFileSync(join(dir, file), 'synthetic');
  git('check-ignore', file);
  git('add', '-f', file);
  run(dir, process.execPath, ['checks/privacy.mjs'], true);
  git('commit', '-qm', 'Forced private file');
  git('tag', '-a', 'fixture', '-m', 'Fixture');
  git('rm', '-q', file);
  git('commit', '-qm', 'Remove from tip');
  for (const ref of ['HEAD:refs/heads/unsafe', 'refs/tags/fixture']) {
    run(dir, 'git', ['push', 'target.git', 'HEAD~2:refs/heads/another', ref], true);
  }
  assert.equal(git('ls-remote', '--refs', 'target.git').trim().split('\n').length, 1);
  git('push', 'target.git', ':refs/heads/clean');
});
