import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const checker = fileURLToPath(new URL('../checks/privacy.mjs', import.meta.url));

function repository(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contra-privacy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_SYSTEM: os.devNull,
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
  for (const name of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|COMMON_DIR|PREFIX)$/.test(name)) delete env[name];
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: dir, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const write = (name, text = 'x') => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); };
  const commit = (files) => { write('package.json', JSON.stringify({ files })); git('add', '-A', '-f'); git('commit', '-qm', 'fixture'); return git('rev-parse', 'HEAD'); };
  const check = (tip) => spawnSync(process.execPath, ['checks/privacy.mjs', ...(tip ? ['--pre-push'] : [])],
    { cwd: dir, env, encoding: 'utf8', input: tip ? `refs/heads/x ${tip} refs/heads/x ${'0'.repeat(40)}\n` : '' }).status;
  git('init', '-q');
  write('checks/privacy.mjs', fs.readFileSync(checker, 'utf8'));
  write('README.md'); write('a.mjs'); write('b.mjs');
  return { dir, git, write, commit, check };
}

test('renaming or removing a public file keeps the check and the push working', (t) => {
  const { git, commit, check } = repository(t);
  commit(['a.mjs', 'b.mjs']);
  git('mv', 'a.mjs', 'c.mjs');
  commit(['c.mjs', 'b.mjs']);
  git('rm', '-q', 'b.mjs');
  const tip = commit(['c.mjs']);
  assert.equal(check(), 0);
  assert.equal(check(tip), 0);
});

test('a branch is judged by its own file list, whatever is checked out', (t) => {
  const { git, write, commit, check } = repository(t);
  const old = commit(['a.mjs', 'b.mjs']);
  write('new.mjs');
  const tip = commit(['a.mjs', 'b.mjs', 'new.mjs']);
  git('checkout', '-q', old);
  assert.equal(check(tip), 0);
});

test('unlisted and private paths fail even when a later commit removed them', (t) => {
  for (const [name, listed] of [['clients.json', false], ['.private/x.txt', true], ['my_token.json', true], ['token.json.drafts.json/r.json', true]]) {
    const { git, write, commit, check } = repository(t);
    commit(['a.mjs', 'b.mjs']);
    write(name);
    commit(listed ? ['a.mjs', 'b.mjs', name] : ['a.mjs', 'b.mjs']);
    assert.equal(check(), 1, name);
    git('rm', '-qr', name);
    const tip = commit(['a.mjs', 'b.mjs']);
    assert.equal(check(), 1, name);
    assert.equal(check(tip), 1, name);
  }
});
