import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { run, parseArgs, UsageError } from '../scripts/cli.mjs';
import { ContraClient } from '../scripts/contra-client.mjs';

import { draftsPath, openDrafts } from '../scripts/drafts.mjs';
import { inspectProjects } from '../scripts/examples/inspect-projects.mjs';
import { prepareServiceUpdate } from '../scripts/examples/prepare-service-update.mjs';

const CLI = fileURLToPath(new URL('../scripts/cli.mjs', import.meta.url));
const catalog = [
  { name: 'get_thing', description: 'Reads a thing', annotations: { readOnlyHint: true }, inputSchema: { type: 'object' } },
  { name: 'unmarked_thing', description: 'No annotation' },
  { name: 'thing_prepare', description: 'Drafts', annotations: { readOnlyHint: true } },
  { name: 'thing_confirm', description: 'Executes', inputSchema: { required: ['confirm', 'draftId'] } },
  { name: 'bookmark_thing', description: 'Misannotated', annotations: { readOnlyHint: true } },
];
const text = (value) => ({ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) });
function harness(t, reply = () => ({ content: [text({ draftId: 'd' })] })) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contra-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [], output = [], warnings = [];
  const tokenPath = path.join(dir, 'token.json');
  fs.writeFileSync(tokenPath, JSON.stringify({ access_token: 'fake', client_id: 'fake-client' }));
  const client = { tokenPath, listTools: async () => catalog, callToolRaw: async (...args) => { calls.push(args); return reply(...args); } };
  return { calls, output, warnings, dir, tokenPath, client, go: (...argv) => run(argv, { client, log: (line) => output.push(line), warn: (line) => warnings.push(line) }) };
}

test('tools filters the live catalog and schema prints one entry without calling tools', async (t) => {
  const h = harness(t);
  await h.go('tools', 'reads');
  assert.match(h.output[0], /^get_thing \[read\]/);
  assert.equal(h.output.at(-1), '1 tool(s)');
  await h.go('schema', 'get_thing');
  assert.equal(JSON.parse(h.output.at(-1)).name, 'get_thing');
  assert.equal(h.calls.length, 0);
});

test('read accepts only annotated tools, never prepare or confirm', async (t) => {
  const h = harness(t);
  await h.go('read', 'get_thing', '{"id":1}');
  assert.deepEqual(h.calls[0], ['get_thing', { id: 1 }, { reviewedRead: true }]);
  for (const name of ['unmarked_thing', 'thing_prepare', 'thing_confirm', 'bookmark_thing', 'missing']) await assert.rejects(h.go('read', name), UsageError);
  assert.equal(h.calls.length, 1);
});

test('prepare and confirm are separate, and confirm needs --approved', async (t) => {
  const h = harness(t);
  await assert.rejects(h.go('prepare', 'thing_confirm', '{}'), UsageError);
  await assert.rejects(h.go('confirm', 'thing_prepare', '{"draftId":"d"}', '--approved'), UsageError);
  await assert.rejects(h.go('confirm', 'thing_confirm', '{}'), /--approved/);
  assert.equal(h.calls.length, 0);
  await h.go('prepare', 'thing_prepare', '{}');
  await h.go('confirm', 'thing_confirm', '{"confirm":true,"draftId":"d"}', '--approved');
  assert.deepEqual(h.calls.map(([name]) => name), ['thing_prepare', 'thing_confirm']);
});

test('arguments come from JSON or a file and must be an object', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contra-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'a.json'), '{"a":1}');
  assert.deepEqual(parseArgs(`@${path.join(dir, 'a.json')}`), { a: 1 });
  assert.deepEqual(parseArgs(undefined), {});
  for (const bad of ['[]', 'null', '{', '@/missing/file']) assert.throws(() => parseArgs(bad), UsageError);
});

test('runs through an installed bin symlink and exits 2 on usage errors', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contra-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const link = path.join(dir, 'contra');
  fs.symlinkSync(CLI, link);
  assert.match(execFileSync(process.execPath, [link, '--help'], { encoding: 'utf8' }), /Usage:/);
  assert.equal(spawnSync(process.execPath, [link, 'nonsense']).status, 2);
});

test('tool errors keep the message clean and expose validation text only on request', async () => {
  const client = new ContraClient({ tokenPath: 'unused' });
  client.initialize = async () => {};
  client.send = async () => ({ isError: true, content: [{ type: 'text', text: 'title is too long' }] });
  await assert.rejects(client.callTool('whoami'), (error) => {
    assert.doesNotMatch(error.message, /too long/);
    assert.equal(JSON.stringify(error), '{}');
    assert.equal(error.toolContent, 'title is too long');
    return true;
  });
});

test('invalid flags, missing required fields and inconsistent tool metadata stop before a tool call', async (t) => {
  const h = harness(t);
  h.client.listTools = async () => [...catalog,
    { name: 'update_list_items', annotations: { readOnlyHint: true } },
    { name: 'get_danger', annotations: { readOnlyHint: true, destructiveHint: true } },
    { name: 'get_duplicate' }, { name: 'get_duplicate' }];
  await h.go('tools');
  assert.match(h.output.join('\n'), /thing_prepare \[prepare\]/);
  for (const argv of [
    ['read', 'update_list_items'], ['read', 'get_danger'], ['read', 'get_thing', '--approved'],
    ['confirm', 'thing_confirm', '--approved'], ['confirm', 'thing_confirm', '{"draftId":"d"}', '--approved'],
    ['confirm', 'thing_confirm', '{"draftId":"d","confirm":false}', '--approved'],
    ['confirm', 'thing_confirm', '{}', '--approved='], ['read', 'get_thing', '--full', '--full'],
  ]) await assert.rejects(h.go(...argv), UsageError);
  await assert.rejects(h.go('read', 'get_duplicate'), /more than once/);
  assert.equal(h.calls.length, 0);
});

test('multi-block previews preserve both representations, while images prevent confirmation', async (t) => {
  const h = harness(t, () => ({ structuredContent: { draftId: 'd' },
    content: [text('first'), text('second'), { type: 'image', data: 'binary-canary' }] }));
  await h.go('prepare', 'thing_prepare', '{}');
  assert.match(h.output[0], /draftId[\s\S]*first[\s\S]*second[\s\S]*notShown/);
  assert.doesNotMatch(h.output[0], /binary-canary/);
  assert.match(h.warnings[0], /incomplete/);
  await assert.rejects(h.go('confirm', 'thing_confirm', '{"confirm":true,"draftId":"d"}', '--approved'), /not prepared/);
  assert.equal(h.calls.length, 1);
});

test('draft receipts are scoped to login, tool, id and earliest expiry, and contain no preview', (t) => {
  const { tokenPath } = harness(t);
  let now = 1700000000000;
  const drafts = openDrafts(tokenPath, () => now);
  for (const preview of [{}, { draftId: ' ' }, [{ draftId: 'd' }, { draftId: 'b' }],
    { draftId: 'd', expiresAt: 'invalid' }, { draftId: 'd', expiresAt: new Date(now).toISOString() }]) {
    assert.equal(drafts.record('thing_prepare', preview), undefined);
  }
  assert.equal(drafts.record('thing_prepare', { draftId: 'unique-id', label: 'preview-canary' }), now + 900000);
  const folder = draftsPath(tokenPath);
  const stored = fs.readdirSync(folder).map((name) => name + fs.readFileSync(path.join(folder, name), 'utf8')).join();
  assert.doesNotMatch(stored, /unique-id|preview-canary|fake-client/);
  assert.equal(drafts.claim('different_confirm', 'unique-id'), false);
  assert.equal(drafts.claim('thing_confirm', 'wrong-id'), false);
  drafts.record('thing_prepare', { draftId: 'early', expiresAt: new Date(now + 10).toISOString() });
  now += 10;
  assert.equal(drafts.claim('thing_confirm', 'early'), false);
  fs.writeFileSync(tokenPath, JSON.stringify({ access_token: 'other', client_id: 'switched' }));
  assert.equal(openDrafts(tokenPath, () => now).claim('thing_confirm', 'unique-id'), false);
});

test('a failed confirmation is not retried even when submitted a second time', async (t) => {
  const h = harness(t, (name) => {
    if (name.endsWith('_confirm')) throw new Error('uncertain network result');
    return { content: [text({ draftId: 'd' })] };
  });
  const confirm = () => h.go('confirm', 'thing_confirm', '{"confirm":true,"draftId":"d"}', '--approved');
  await h.go('prepare', 'thing_prepare', '{}');
  await assert.rejects(confirm(), /uncertain/);
  await assert.rejects(confirm(), /already used/);
  assert.equal(h.calls.length, 2);
});

test('CLI stderr hides backend messages unless requested and escapes terminal controls', (t) => {
  const { tokenPath } = harness(t);
  const preload = 'data:text/javascript,' + encodeURIComponent(`
    globalThis.fetch = async (_, options) => {
      const {method,id} = JSON.parse(options.body);
      if (method === 'notifications/initialized') return new Response(null, {status:202});
      const result = method === 'initialize' ? {protocolVersion:'2025-03-26', capabilities:{tools:{}}}
        : method === 'tools/list' ? {tools:[{name:'whoami', annotations:{readOnlyHint:true}}]}
        : {isError:true,content:[{type:'text',text:'canary'+String.fromCharCode(27)+'[31m'}]};
      return Response.json({jsonrpc:'2.0',id,result});
    };`);
  for (const verbose of [false, true]) {
    const result = spawnSync(process.execPath, ['--import', preload, CLI, 'read', 'whoami', ...(verbose ? ['--show-error'] : [])],
      { env: { ...process.env, CONTRA_TOKEN_PATH: tokenPath }, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /whoami failed/);
    assert.equal(result.stderr.includes('canary'), verbose);
    assert.doesNotMatch(result.stderr, /\x1b/);
    assert.equal(result.stdout, '');
  }
});

test('projects defaults to public results even if the server includes draft rows', async () => {
  for (const includeDrafts of [false, true]) {
    const lines = [];
    await inspectProjects(includeDrafts ? ['--include-drafts'] : [], {
      identify: async () => ({ visitor: { userAccount: { profile: { displayUsername: 'test' } } } }),
      list: async (user, args) => {
        assert.deepEqual(args, { includeDrafts, limit: 25 });
        return { projects: [{ title: 'public' }, { title: 'private', isDraft: true }], workPosts: [{ title: 'hidden', isDraft: true }] };
      }, log: (line) => lines.push(line),
    });
    assert.match(lines.join(''), /public/);
    for (const label of ['private', 'hidden']) assert.equal(lines.join('').includes(label), includeDrafts);
  }
});

test('service example refuses empty edits and slug overrides, then uses the full CLI path', async (t) => {
  const h = harness(t);
  const options = { client: h.client, log() {}, warn() {} };
  h.client.listTools = async () => [{ name: 'update_productized_service_prepare', inputSchema: { required: ['slug', 'title'] } }];
  for (const args of [[], ['{}'], ['{"slug":"other","title":"new"}']]) {
    await assert.rejects(prepareServiceUpdate(['--prepare', 'target', ...args], options), UsageError);
  }
  assert.equal(h.calls.length, 0);
  await prepareServiceUpdate(['--prepare', 'target', '{"title":"new"}'], options);
  assert.deepEqual(h.calls, [['update_productized_service_prepare', { slug: 'target', title: 'new' }, { allowMutation: true }]]);
});

test('account examples escape terminal controls and health rejects unexpected drafts', (t) => {
  const { tokenPath } = harness(t);
  const preload = 'data:text/javascript,' + encodeURIComponent(`
    const marker = 'fixture-marker' + String.fromCharCode(27, 91, 51, 49, 109);
    globalThis.fetch = async (_, {body}) => {
      const {method,id,params} = JSON.parse(body);
      if (method === 'notifications/initialized') return new Response(null, {status:202});
      const profile = { displayUsername: marker };
      const values = {
        whoami: { visitor: { userAccount: { profile } } },
        list_services: { services: [{title:marker}] },
        list_portfolio_projects: { projects: [{title:marker, isDraft:true}] },
      };
      const result = method === 'initialize' ? {protocolVersion:'2025-03-26', capabilities:{tools:{}}}
        : method === 'tools/list' ? {tools:Object.keys(values).map(name => ({name,description:marker}))}
        : {structuredContent:values[params.name]};
      return Response.json({jsonrpc:'2.0',id,result});
    };`);
  for (const example of ['whoami', 'inspect-services', 'list-tools', 'health']) {
    const script = path.join(path.dirname(CLI), 'examples', example + '.mjs');
    const result = spawnSync(process.execPath, ['--import', preload, script],
      { env: { ...process.env, CONTRA_TOKEN_PATH: tokenPath }, encoding: 'utf8', timeout: 5000 });
    if (example === 'health') {
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Unexpected services/);
      assert.equal(result.stdout, '');
    } else {
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /fixture-marker/);
      assert.doesNotMatch(result.stdout, /\x1b/);
    }
  }
});

test('one receipt is claimed by exactly one of several processes', async (t) => {
  const { tokenPath } = harness(t);
  const script = `import { openDrafts } from ${JSON.stringify(new URL('../scripts/drafts.mjs', import.meta.url).href)};
    const drafts = openDrafts(${JSON.stringify(tokenPath)});
    process.send('ready');
    process.once('message', (at) => { while (Date.now() < at); process.send(drafts.claim('thing_confirm', 'd')); process.disconnect(); });`;
  for (let round = 0; round < 5; round++) {
    openDrafts(tokenPath).record('thing_prepare', { draftId: 'd' });
    const children = [1, 2, 3].map(() => spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }));
    const results = [];
    let ready = 0;
    await Promise.all(children.map((child) => new Promise((resolve) => {
      child.on('message', (message) => {
        if (message !== 'ready') results.push(message);
        else if (++ready === children.length) { const at = Date.now() + 20; children.forEach((one) => one.send(at)); }
      });
      child.on('exit', resolve);
    })));
    assert.equal(results.length, 3);
    assert.equal(results.filter(Boolean).length, 1);
  }
});

test('receipts opened before a claim cannot restore it, and an older receipt file is replaced', (t) => {
  const { tokenPath } = harness(t);
  fs.writeFileSync(draftsPath(tokenPath), '{}');
  const a = openDrafts(tokenPath), b = openDrafts(tokenPath);
  assert.equal(a.claim('thing_confirm', 'one'), false);
  a.record('thing_prepare', { draftId: 'one' });
  a.record('thing_prepare', { draftId: 'two' });
  assert.equal(a.claim('thing_confirm', 'one'), true);
  b.record('thing_prepare', { draftId: 'three' });
  assert.equal(b.claim('thing_confirm', 'one'), false);
  assert.equal(b.claim('thing_confirm', 'two'), true);
});
