import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { run, parseArgs, UsageError } from '../scripts/cli.mjs';
import { ContraClient } from '../scripts/contra-client.mjs';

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
  const client = { tokenPath, listTools: async () => catalog, callToolRaw: async (...args) => { calls.push(args); return reply(...args); } };
  return { calls, output, warnings, dir, tokenPath, go: (...argv) => run(argv, { client, log: (line) => output.push(line), warn: (line) => warnings.push(line) }) };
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
