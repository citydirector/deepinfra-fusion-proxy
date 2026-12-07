#!/usr/bin/env node
// Publish this package to npm, and tell a duplicate publish apart from a real failure.
//
//   node scripts/publish-guard.mjs [npm publish args...]
//   e.g. node scripts/publish-guard.mjs --provenance --access public
//
// release.yml runs on a push to main that changes package.json AND on the version
// tag, so two runs can race for the same version. The loser checks the registry,
// gets E404 because npm has not exposed the winner's version yet (it is still
// "staged"/validating), publishes, and the registry answers
//   E409 Cannot publish over previously staged version "x.y.z"
// or E403 You cannot publish over the previously published versions: x.y.z.
//
// That failure is only harmless when the version on the registry is exactly ours.
// So on E409/that E403 this script polls `npm view <name>@<version>` and accepts
// the failure only when the version appears and its gitHead equals this run's
// commit (EXPECTED_GIT_HEAD, else GITHUB_SHA). When the registry exposes no gitHead
// it falls back to dist.integrity against the tarball `npm pack` builds here.
// Anything else (another commit, the version never appears, any other error)
// fails exactly as before, with the original npm output.
//
// Environment (all optional):
//   EXPECTED_GIT_HEAD           commit the published version must come from (default GITHUB_SHA)
//   PUBLISH_GUARD_TIMEOUT_MS    how long to wait for the registry (default 300000)
//   PUBLISH_GUARD_INTERVAL_MS   delay between registry checks (default 20000)
//   GITHUB_STEP_SUMMARY         a line is appended here when a duplicate is intercepted

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DUPLICATE_PATTERNS = [
  /\bE409\b/,
  /409 Conflict/i,
  /cannot publish over (the )?previously (published|staged) versions?/i,
];

export function looksLikeDuplicate(output) {
  return DUPLICATE_PATTERNS.some((re) => re.test(output));
}

function run(cmd, args, { echo = false } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d;
      if (echo) process.stdout.write(d);
    });
    child.stderr.on('data', (d) => {
      stderr += d;
      if (echo) process.stderr.write(d);
    });
    child.on('error', (err) => resolve({ code: 127, stdout, stderr: stderr + String(err) }));
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Escape a value for a GitHub workflow command (::notice:: / ::error::).
const esc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function is404(res) {
  const j = parseJson(res.stdout);
  return j?.error?.code === 'E404' || /\bE404\b/.test(res.stderr);
}

// One registry lookup. Returns { state: 'found', version, gitHead, integrity }
// or { state: 'missing' } (E404) or { state: 'error', detail }.
async function lookup(name, version) {
  const res = await run('npm', ['view', `${name}@${version}`, 'gitHead', 'version', 'dist.integrity', '--json']);
  if (res.code === 0) {
    const j = parseJson(res.stdout);
    if (j && typeof j === 'object' && !Array.isArray(j) && j.version) {
      return { state: 'found', version: j.version, gitHead: j.gitHead, integrity: j['dist.integrity'] };
    }
    if (typeof j === 'string' && j) return { state: 'found', version: j };
    return { state: 'error', detail: `unexpected npm view output: ${res.stdout.trim() || '(empty)'}` };
  }
  if (is404(res)) return { state: 'missing' };
  return { state: 'error', detail: (res.stderr || res.stdout).trim() };
}

let packed;
async function localIntegrity() {
  if (packed !== undefined) return packed;
  const res = await run('npm', ['pack', '--dry-run', '--json', '--ignore-scripts']);
  const j = parseJson(res.stdout);
  packed = (res.code === 0 && Array.isArray(j) && j[0]?.integrity) || null;
  return packed;
}

// Wait for the registry to show <name>@<version> and decide whether it is ours.
// Returns { duplicate: true, by, value } or { duplicate: false, reason }.
export async function confirmDuplicate({ name, version, sha, timeoutMs, intervalMs, log = console.log }) {
  const deadline = Date.now() + timeoutMs;
  let last = 'the registry was not checked';
  for (let attempt = 1; ; attempt++) {
    const r = await lookup(name, version);
    if (r.state === 'found') {
      if (r.version !== version) return { duplicate: false, reason: `registry answered version ${r.version}, expected ${version}` };
      if (r.gitHead) {
        if (sha && r.gitHead === sha) return { duplicate: true, by: 'gitHead', value: r.gitHead };
        return {
          duplicate: false,
          reason: sha
            ? `${name}@${version} on the registry has gitHead ${r.gitHead}, this run is ${sha}`
            : `${name}@${version} has gitHead ${r.gitHead} but this run's commit is unknown (EXPECTED_GIT_HEAD/GITHUB_SHA unset)`,
        };
      }
      const ours = await localIntegrity();
      if (!ours) return { duplicate: false, reason: 'registry exposes no gitHead and npm pack gave no integrity to compare' };
      if (r.integrity && r.integrity === ours) return { duplicate: true, by: 'integrity', value: ours };
      return {
        duplicate: false,
        reason: `registry exposes no gitHead and dist.integrity ${r.integrity || '(none)'} differs from the packed ${ours}`,
      };
    }
    last = r.state === 'missing' ? `${name}@${version} is not visible on the registry yet (E404)` : `npm view failed: ${r.detail}`;
    const left = deadline - Date.now();
    if (left <= 0) return { duplicate: false, reason: `${last}; gave up after ${Math.round(timeoutMs / 1000)} s` };
    log(`publish-guard: check ${attempt}: ${last}; retrying in ${Math.ceil(Math.min(intervalMs, left) / 1000)} s`);
    await sleep(Math.min(intervalMs, left));
  }
}

export async function main(publishArgs = process.argv.slice(2), env = process.env) {
  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
  const { name, version } = pkg;
  const sha = env.EXPECTED_GIT_HEAD || env.GITHUB_SHA || '';
  const timeoutMs = Number(env.PUBLISH_GUARD_TIMEOUT_MS ?? 300000);
  const intervalMs = Number(env.PUBLISH_GUARD_INTERVAL_MS ?? 20000);

  // Unchanged behaviour: an existing version is skipped, only E404 leads to a publish,
  // any other registry failure stops the job.
  const pre = await run('npm', ['view', `${name}@${version}`, 'version', '--json']);
  if (pre.code === 0) {
    console.log(`${name}@${version} is already published`);
    return 0;
  }
  if (!is404(pre)) {
    process.stderr.write(pre.stderr || pre.stdout);
    console.log(`::error title=npm registry check failed::${esc(`npm view ${name}@${version} failed (exit ${pre.code})`)}`);
    return 1;
  }

  const pub = await run('npm', ['publish', ...publishArgs], { echo: true });
  if (pub.code === 0) return 0;

  const output = `${pub.stdout}\n${pub.stderr}`;
  const fail = (why) => {
    console.log(`::error title=npm publish failed::${esc(`${name}@${version}: ${why}`)}`);
    console.error('---- original npm publish output ----');
    console.error(output.trim());
    return pub.code || 1;
  };

  if (!looksLikeDuplicate(output)) return fail(`npm publish exited ${pub.code}`);

  console.log(`publish-guard: npm publish refused ${name}@${version} as a duplicate; checking that the registry copy is this commit (${sha || 'unknown'})`);
  const verdict = await confirmDuplicate({ name, version, sha, timeoutMs, intervalMs });
  if (!verdict.duplicate) return fail(`duplicate-publish error not confirmed: ${verdict.reason}`);

  const proof = verdict.by === 'gitHead' ? `gitHead ${verdict.value}` : `integrity ${verdict.value}`;
  const message = `${name}@${version} 已由先前的运行发布（${proof}），本次跳过`;
  console.log(`::notice title=重复发布已拦截::${esc(message)}`);
  if (env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `- 重复发布已拦截：\`${name}@${version}\` 已由先前的运行发布（${proof}），本次跳过。\n`);
  }
  return 0;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().then((code) => process.exit(code), (err) => {
    console.log(`::error title=publish-guard crashed::${esc(err?.stack || err)}`);
    process.exit(1);
  });
}
