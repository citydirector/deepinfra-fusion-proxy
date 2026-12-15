// Tests for scripts/publish-guard.mjs, run against a fake `npm` placed first on PATH.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const GUARD = fileURLToPath(new URL('../scripts/publish-guard.mjs', import.meta.url));
const SHA = '8a1a16b5fdaa4a52cc0f4ac1e760af821621dee4';
const OTHER = '0000000000000000000000000000000000000001';
const INTEGRITY = 'sha512-ours==';
const skip = process.platform === 'win32' ? 'the fake npm is a shebang script (POSIX only)' : false;

// The fake npm reads a scenario file and logs every call. Registry lookups made by
// the poll (`npm view … gitHead …`) walk through scenario.views; the last one repeats.
const FAKE_NPM = `#!/usr/bin/env node
const fs = require('fs');
const s = JSON.parse(fs.readFileSync(process.env.FAKE_NPM_SCENARIO, 'utf8'));
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_NPM_LOG, JSON.stringify(args) + '\\n');
let r;
if (args[0] === 'view' && args.includes('gitHead')) {
  const n = Number(fs.existsSync(process.env.FAKE_NPM_COUNTER) ? fs.readFileSync(process.env.FAKE_NPM_COUNTER, 'utf8') : 0);
  fs.writeFileSync(process.env.FAKE_NPM_COUNTER, String(n + 1));
  r = s.views[Math.min(n, s.views.length - 1)];
} else if (args[0] === 'view') r = s.precheck;
else if (args[0] === 'publish') r = s.publish;
else if (args[0] === 'pack') r = s.pack;
else r = { code: 99, stderr: 'fake npm: unexpected ' + args.join(' ') };
if (r.stdout) process.stdout.write(r.stdout);
if (r.stderr) process.stderr.write(r.stderr);
process.exit(r.code || 0);
`;

const E404 = {
  code: 1,
  stdout: JSON.stringify({ error: { code: 'E404', summary: 'No match found for version 0.2.4' } }),
  stderr: 'npm error code E404\nnpm error 404 No match found for version 0.2.4\n',
};
const E409 = {
  code: 1,
  stderr: 'npm notice Publishing to https://registry.npmjs.org/ with tag latest and public access\n'
    + 'npm error code E409\n'
    + 'npm error 409 Conflict - PUT https://registry.npmjs.org/demo-pkg - Cannot publish over previously staged version "0.2.4".\n',
};
const E403_DUP = {
  code: 1,
  stderr: 'npm error code E403\nnpm error 403 403 Forbidden - PUT https://registry.npmjs.org/demo-pkg - You cannot publish over the previously published versions: 0.2.4.\n',
};
const E403_AUTH = {
  code: 1,
  stderr: 'npm error code E403\nnpm error 403 403 Forbidden - PUT https://registry.npmjs.org/demo-pkg - OIDC token exchange failed\n',
};
const found = (fields) => ({ code: 0, stdout: JSON.stringify({ version: '0.2.4', ...fields }) });
const PACK = { code: 0, stdout: JSON.stringify([{ name: 'demo-pkg', version: '0.2.4', integrity: INTEGRITY }]) };

function runGuard(scenario, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-guard-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'npm'), FAKE_NPM, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo-pkg', version: '0.2.4' }));
  fs.writeFileSync(path.join(dir, 'scenario.json'), JSON.stringify(scenario));
  const summary = path.join(dir, 'summary.md');
  const log = path.join(dir, 'calls.log');
  const res = spawnSync(process.execPath, [GUARD, '--provenance', '--access', 'public'], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: bin + path.delimiter + process.env.PATH,
      FAKE_NPM_SCENARIO: path.join(dir, 'scenario.json'),
      FAKE_NPM_LOG: log,
      FAKE_NPM_COUNTER: path.join(dir, 'views.count'),
      GITHUB_SHA: SHA,
      EXPECTED_GIT_HEAD: '',
      GITHUB_STEP_SUMMARY: summary,
      PUBLISH_GUARD_TIMEOUT_MS: '300',
      PUBLISH_GUARD_INTERVAL_MS: '20',
      ...extraEnv,
    },
  });
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const summaryText = fs.existsSync(summary) ? fs.readFileSync(summary, 'utf8') : '';
  fs.rmSync(dir, { recursive: true, force: true });
  return { code: res.status, out: res.stdout + res.stderr, stdout: res.stdout, calls, summary: summaryText };
}

const published = (calls) => calls.filter((c) => c[0] === 'publish');
const polls = (calls) => calls.filter((c) => c[0] === 'view' && c.includes('gitHead'));

test('a new version is published with the given flags', { skip }, () => {
  const r = runGuard({ precheck: E404, publish: { code: 0, stdout: '+ demo-pkg@0.2.4\n' } });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(published(r.calls), [['publish', '--provenance', '--access', 'public']]);
  assert.equal(polls(r.calls).length, 0);
  assert.doesNotMatch(r.out, /::notice|::error/);
});

test('a version already visible on the registry is skipped without publishing', { skip }, () => {
  const r = runGuard({ precheck: { code: 0, stdout: '"0.2.4"' } });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /demo-pkg@0\.2\.4 is already published/);
  assert.equal(published(r.calls).length, 0);
});

test('a registry failure other than E404 stops before publishing', { skip }, () => {
  const r = runGuard({ precheck: { code: 1, stderr: 'npm error code ETIMEDOUT\n' } });
  assert.equal(r.code, 1);
  assert.match(r.out, /ETIMEDOUT/);
  assert.match(r.out, /::error /);
  assert.equal(published(r.calls).length, 0);
});

test('E409 is intercepted once the registry shows this commit as gitHead', { skip }, () => {
  const r = runGuard({ precheck: E404, publish: E409, views: [E404, E404, found({ gitHead: SHA, 'dist.integrity': 'sha512-x' })] });
  assert.equal(r.code, 0, r.out);
  assert.equal(polls(r.calls).length, 3);
  assert.ok(r.stdout.includes(`::notice title=重复发布已拦截::demo-pkg@0.2.4 已由先前的运行发布（gitHead ${SHA}），本次跳过`), r.out);
  assert.match(r.summary, /重复发布已拦截：`demo-pkg@0\.2\.4` 已由先前的运行发布（gitHead 8a1a16b/);
  assert.ok(!r.calls.some((c) => c[0] === 'pack'), 'gitHead match needs no pack');
});

test('EXPECTED_GIT_HEAD overrides GITHUB_SHA', { skip }, () => {
  const r = runGuard({ precheck: E404, publish: E409, views: [found({ gitHead: OTHER })] }, { EXPECTED_GIT_HEAD: OTHER });
  assert.equal(r.code, 0, r.out);
  assert.match(r.stdout, new RegExp(`gitHead ${OTHER}`));
});

test('E409 with a different gitHead fails and prints the original output', { skip }, () => {
  const r = runGuard({ precheck: E404, publish: E409, views: [found({ gitHead: OTHER })] });
  assert.equal(r.code, 1);
  assert.match(r.stdout, /::error title=npm publish failed::.*not confirmed.*gitHead 0{39}1/);
  assert.match(r.out, /original npm publish output[\s\S]*Cannot publish over previously staged version "0\.2\.4"/);
  assert.doesNotMatch(r.out, /::notice/);
  assert.equal(r.summary, '');
});

test('E409 fails when the version never appears within the wait', { skip }, () => {
  const r = runGuard({ precheck: E404, publish: E409, views: [E404] });
  assert.equal(r.code, 1);
  assert.ok(polls(r.calls).length >= 2, 'it polled more than once');
  assert.match(r.stdout, /::error .*not visible on the registry yet \(E404\); gave up after/);
  assert.doesNotMatch(r.out, /::notice/);
});

test('403 "cannot publish over the previously published versions" falls back to integrity without gitHead', { skip }, () => {
  const r = runGuard({ precheck: E404, publish: E403_DUP, views: [found({ 'dist.integrity': INTEGRITY })], pack: PACK });
  assert.equal(r.code, 0, r.out);
  assert.ok(r.calls.some((c) => c[0] === 'pack' && c.includes('--dry-run') && c.includes('--json')));
  assert.ok(r.stdout.includes(`::notice title=重复发布已拦截::demo-pkg@0.2.4 已由先前的运行发布（integrity ${INTEGRITY}），本次跳过`), r.out);
});

test('without gitHead, a different integrity fails', { skip }, () => {
  const r = runGuard({ precheck: E404, publish: E409, views: [found({ 'dist.integrity': 'sha512-theirs==' })], pack: PACK });
  assert.equal(r.code, 1);
  assert.match(r.stdout, /::error .*dist\.integrity sha512-theirs== differs from the packed sha512-ours==/);
});

test('a gitHead on the registry but no commit for this run fails', { skip }, () => {
  const r = runGuard({ precheck: E404, publish: E409, views: [found({ gitHead: SHA })] }, { GITHUB_SHA: '' });
  assert.equal(r.code, 1);
  assert.match(r.stdout, /::error .*this run's commit is unknown/);
});

test('any other publish failure fails at once without polling', { skip }, () => {
  const r = runGuard({ precheck: E404, publish: E403_AUTH, views: [found({ gitHead: SHA })] });
  assert.equal(r.code, 1);
  assert.equal(polls(r.calls).length, 0);
  assert.match(r.stdout, /::error title=npm publish failed::demo-pkg@0\.2\.4: npm publish exited 1/);
  assert.match(r.out, /OIDC token exchange failed/);
});

test('the duplicate patterns match the real registry messages only', async () => {
  // import() takes a URL; a bare Windows path (D:\...) is read as an unknown scheme.
  const { looksLikeDuplicate } = await import(pathToFileURL(GUARD).href);
  assert.ok(looksLikeDuplicate(E409.stderr));
  assert.ok(looksLikeDuplicate(E403_DUP.stderr));
  assert.ok(looksLikeDuplicate('You cannot publish over the previously published version 1.0.0.'));
  assert.ok(!looksLikeDuplicate(E403_AUTH.stderr));
  assert.ok(!looksLikeDuplicate('npm error code ENEEDAUTH'));
});
