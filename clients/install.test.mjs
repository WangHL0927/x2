import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const node = (file, args, options) => spawnSync(process.execPath, [file, ...args], { encoding: 'utf8', ...options });
function install(args, env) {
  const result = node(join(here, 'install.mjs'), args, { env });
  assert.equal(result.status, 0, result.stderr);
}

async function temp(t) {
  const root = await mkdtemp(join(tmpdir(), "x2 client's test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('project install updates in place, retains existing content, and removes only its own additions', async t => {
  const project = await temp(t);
  const args = ['--project', project];
  const markdown = 'Project policy with no final newline';
  const existing = {
    hooks: { Stop: [{ hooks: [{ type: 'command', command: 'true' }] }] },
    permissions: { deny: ['Bash(example)'] }
  };
  const agents = join(project, 'AGENTS.md');
  const claudeInstructions = join(project, 'CLAUDE.md');
  const settings = join(project, '.claude', 'settings.json');
  const codexHooks = join(project, '.codex', 'hooks.json');
  const skillFile = join(project, '.agents', 'skills', 'x2-intake', 'SKILL.md');
  await mkdir(join(project, '.claude'));
  const originalSettings = JSON.stringify(existing, null, 2) + '\n';
  await writeFile(settings, originalSettings);
  await writeFile(agents, markdown);
  install([...args, '--dry-run']);
  assert.deepEqual((await readdir(project)).sort(), ['.claude', 'AGENTS.md']);
  assert.equal(await readFile(settings, 'utf8'), originalSettings);
  assert.equal(await readFile(agents, 'utf8'), markdown);

  install(args);
  const files = [agents, claudeInstructions, settings, codexHooks, skillFile,
    join(project, '.claude', 'skills', 'x2-intake', 'SKILL.md'),
    join(project, '.agents', 'skills', 'x2-intake', 'trigger.mjs'),
    join(project, '.claude', 'skills', 'x2-intake', 'trigger.mjs')];
  const installedFiles = await Promise.all(files.map(path => readFile(path, 'utf8')));
  install(args);
  assert.deepEqual(await Promise.all(files.map(path => readFile(path, 'utf8'))), installedFiles);
  const claude = JSON.parse(await readFile(settings, 'utf8'));
  const codex = JSON.parse(await readFile(codexHooks, 'utf8'));
  assert.deepEqual(claude.permissions, existing.permissions);
  assert.deepEqual(claude.hooks.Stop[0], existing.hooks.Stop[0]);
  await writeFile(join(project, 'orca'), '#!/bin/sh\nprintf \'%s\\n\' \'{"result":{"automations":[]}}\'\n', { mode: 0o700 });
  const env = { ...process.env, PATH: project, CLAUDE_CONFIG_DIR: join(project, 'claude-state'), CODEX_HOME: join(project, 'codex-state'),
    X2_INTAKE_TRIGGER: '', X2_INTAKE_EVERY_TURNS: '6' };
  for (const [config, stateHome] of [
    [claude, env.CLAUDE_CONFIG_DIR], [codex, env.CODEX_HOME]
  ]) {
    assert.equal(config.hooks.Stop.at(-1).hooks.length, 1);
    const [stop] = config.hooks.Stop.at(-1).hooks;
    assert.equal(stop.type, 'command');
    assert.equal(stop.timeout, 2);
    assert.equal(stop.async, undefined);
    assert.match([stop.command, ...(stop.args ?? [])].join(' '), /trigger\.mjs/);
    const event = {
      hook_event_name: 'UserPromptSubmit', session_id: 'test-session', turn_id: 'codex-turn', prompt_id: 'claude-turn',
      prompt: '就这样确认'
    };
    const invoke = (handler, payload) => {
      const output = spawnSync(handler.command, handler.args ?? [], {
        shell: !handler.args, input: JSON.stringify(payload), encoding: 'utf8', env
      });
      assert.equal(output.status, 0, output.stderr);
      return output.stdout;
    };
    const [counter] = config.hooks.UserPromptSubmit[0].hooks;
    assert.equal(config.hooks.UserPromptSubmit[0].hooks.length, 1);
    invoke(counter, event);
    const statePath = join(stateHome, 'x2-intake', 'state', 'test-session.json');
    assert.equal(JSON.parse(await readFile(statePath, 'utf8')).turnsSinceCheck, 1);
    const continuation = JSON.parse(invoke(stop, { ...event, hook_event_name: 'Stop' }));
    if (config === claude) assert.equal(continuation.hookSpecificOutput.hookEventName, 'Stop');
    else assert.equal(continuation.decision, 'block');
    if (config === claude) {
      assert.ok(invoke(config.hooks.PreCompact[0].hooks[0], { ...event, hook_event_name: 'PreCompact' }));
    } else {
      assert.equal(config.hooks.PreCompact, undefined);
    }
  }

  const intake = (await readFile(new URL('../server/prompts/intake.md', import.meta.url), 'utf8'))
    .replace(/\r\n?/g, '\n').trim();
  for (const installed of [await readFile(skillFile, 'utf8'),
    await readFile(join(project, '.claude', 'skills', 'x2-intake', 'SKILL.md'), 'utf8')]) {
    assert.match(installed, /`proposed.kind`, `proposed.title`, `proposed.body`, and `proposed.tags`/);
    assert.equal(installed.includes(intake.trim()), true);
  }

  install([...args, '--mcp-server', 'new-x2']);
  const renamed = JSON.parse(await readFile(settings, 'utf8')).hooks;
  assert.equal(renamed.PostToolUse.at(-1).matcher, 'mcp__new-x2__submit');
  assert.equal(renamed.Stop.at(-1).hooks[0].args.at(-1), 'new-x2');

  const beforeDryUninstall = await Promise.all(files.map(path => readFile(path, 'utf8')));
  install([...args, '--uninstall', '--dry-run']);
  assert.deepEqual(await Promise.all(files.map(path => readFile(path, 'utf8'))), beforeDryUninstall);
  install([...args, '--uninstall']);
  install([...args, '--uninstall']);
  assert.deepEqual(JSON.parse(await readFile(settings, 'utf8')), existing);
  assert.equal(await readFile(agents, 'utf8'), markdown);
  await assert.rejects(readFile(skillFile), { code: 'ENOENT' });
  await assert.rejects(readFile(join(project, '.claude', 'skills', 'x2-intake', 'trigger.mjs')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(project, '.agents', 'skills', 'x2-intake', 'trigger.mjs')), { code: 'ENOENT' });
  assert.equal(JSON.parse(await readFile(join(env.CODEX_HOME, 'x2-intake', 'state', 'test-session.json'), 'utf8'))
    .turnsSinceCheck, 0);
  await assert.rejects(readFile(join(project, 'CLAUDE.md')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(project, '.codex', 'hooks.json')), { code: 'ENOENT' });
});

test('global installation uses the host-specific paths', async t => {
  const root = await temp(t);
  const env = { ...process.env, HOME: root, CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex') };
  install(['--global'], env);
  assert.match(await readFile(join(root, 'claude', 'CLAUDE.md'), 'utf8'), /x2-intake:start/);
  assert.match(await readFile(join(root, 'codex', 'AGENTS.md'), 'utf8'), /x2-intake:start/);
  assert.match(await readFile(join(root, 'claude', 'CLAUDE.md'), 'utf8'), /use the x2-intake skill\./);
  const skill = await readFile(join(root, '.agents', 'skills', 'x2-intake', 'SKILL.md'), 'utf8');
  assert.match(skill, /^name: x2-intake$/m);
  assert.doesNotMatch(skill, /\{\{|\$\{/);
  install(['--global', '--uninstall'], env);
  await assert.rejects(readFile(join(root, 'claude', 'settings.json')), { code: 'ENOENT' });
});

test('--no-route leaves the instruction files untouched', async t => {
  const project = await temp(t);
  const agents = join(project, 'AGENTS.md');
  await writeFile(agents, 'Owned by another agent');
  install(['--project', project, '--no-route']);
  assert.equal(await readFile(agents, 'utf8'), 'Owned by another agent');
  await assert.rejects(readFile(join(project, 'CLAUDE.md')), { code: 'ENOENT' });
  assert.ok(JSON.parse(await readFile(join(project, '.codex', 'hooks.json'), 'utf8')).hooks.Stop);
});
