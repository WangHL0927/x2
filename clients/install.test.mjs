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
  const otherTrigger = '/other/x2-intake/trigger.mjs';
  existing.hooks.Stop[0].hooks.push({ type: 'command', command: 'node', args: [otherTrigger, 'claude'] });
  const existingCodex = { hooks: { Stop: [{ hooks: [
    { type: 'command', command: `'node' '${otherTrigger}' 'codex'` }
  ] }] } };
  const claudeTrigger = join(project, '.claude', 'x2-intake', 'trigger.mjs');
  const codexTrigger = join(project, '.codex', 'x2-intake', 'trigger.mjs');
  await mkdir(join(project, '.claude'));
  await mkdir(join(project, '.codex'));
  const originalSettings = JSON.stringify(existing, null, 2) + '\n';
  await writeFile(settings, originalSettings);
  await writeFile(codexHooks, JSON.stringify(existingCodex, null, 2) + '\n');
  await writeFile(agents, markdown);
  install([...args, '--dry-run']);
  assert.deepEqual((await readdir(project)).sort(), ['.claude', '.codex', 'AGENTS.md']);
  assert.equal(await readFile(settings, 'utf8'), originalSettings);
  assert.equal(await readFile(agents, 'utf8'), markdown);

  install(args);
  const files = [agents, claudeInstructions, settings, codexHooks, claudeTrigger, codexTrigger];
  const installedFiles = await Promise.all(files.map(path => readFile(path, 'utf8')));
  install(args);
  assert.deepEqual(await Promise.all(files.map(path => readFile(path, 'utf8'))), installedFiles);
  const claude = JSON.parse(await readFile(settings, 'utf8'));
  const codex = JSON.parse(await readFile(codexHooks, 'utf8'));
  assert.deepEqual(claude.permissions, existing.permissions);
  assert.deepEqual(claude.hooks.Stop[0], existing.hooks.Stop[0]);
  assert.deepEqual(codex.hooks.Stop[0], existingCodex.hooks.Stop[0]);
  await writeFile(join(project, 'orca'), '#!/bin/sh\nprintf \'%s\\n\' \'{"result":{"automations":[]}}\'\n', { mode: 0o700 });
  const env = { ...process.env, PATH: project, CLAUDE_CONFIG_DIR: join(project, 'claude-state'), CODEX_HOME: join(project, 'codex-state'),
    X2_INTAKE_TRIGGER: '', X2_INTAKE_EVERY_TURNS: '6' };
  for (const [config, stateHome, triggerPath] of [
    [claude, env.CLAUDE_CONFIG_DIR, claudeTrigger], [codex, env.CODEX_HOME, codexTrigger]
  ]) {
    for (const groups of Object.values(config.hooks)) {
      for (const { hooks } of groups) {
        for (const entry of hooks) assert.equal(Object.hasOwn(entry, 'statusMessage'), false);
      }
    }
    assert.equal(config.hooks.Stop.at(-1).hooks.length, 1);
    const [stop] = config.hooks.Stop.at(-1).hooks;
    assert.equal(stop.type, 'command');
    assert.equal(stop.timeout, 2);
    assert.equal(stop.async, undefined);
    if (config === claude) assert.equal(stop.args[0], triggerPath);
    else assert.ok(stop.command.includes(triggerPath.replaceAll("'", "'\"'\"'")));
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
    assert.equal(invoke(stop, { ...event, hook_event_name: 'Stop' }), '');
    const { hookSpecificOutput } = JSON.parse(invoke(counter, { ...event, prompt: '下一轮' }));
    assert.equal(hookSpecificOutput.hookEventName, 'UserPromptSubmit');
    if (config === claude) {
      assert.ok(invoke(config.hooks.PreCompact[0].hooks[0], { ...event, hook_event_name: 'PreCompact' }));
    } else {
      assert.equal(config.hooks.PreCompact, undefined);
    }
  }

  await assert.rejects(readdir(join(project, '.claude', 'skills')), { code: 'ENOENT' });
  await assert.rejects(readdir(join(project, '.agents', 'skills')), { code: 'ENOENT' });

  install([...args, '--mcp-server', 'new-x2']);
  const renamed = JSON.parse(await readFile(settings, 'utf8')).hooks;
  assert.equal(renamed.PostToolUse.at(-1).matcher, 'mcp__new-x2__submit');
  assert.equal(renamed.Stop.at(-1).hooks[0].args.at(-1), 'new-x2');
  for (const path of [agents, claudeInstructions]) {
    assert.match(await readFile(path, 'utf8'), /intake_standard.*of the new-x2 MCP server/);
  }

  const beforeDryUninstall = await Promise.all(files.map(path => readFile(path, 'utf8')));
  install([...args, '--uninstall', '--dry-run']);
  assert.deepEqual(await Promise.all(files.map(path => readFile(path, 'utf8'))), beforeDryUninstall);
  install([...args, '--uninstall']);
  install([...args, '--uninstall']);
  assert.deepEqual(JSON.parse(await readFile(settings, 'utf8')), existing);
  assert.equal(await readFile(agents, 'utf8'), markdown);
  await assert.rejects(readFile(claudeTrigger), { code: 'ENOENT' });
  await assert.rejects(readFile(codexTrigger), { code: 'ENOENT' });
  assert.equal(JSON.parse(await readFile(join(env.CODEX_HOME, 'x2-intake', 'state', 'test-session.json'), 'utf8'))
    .turnsSinceCheck, 1);
  await assert.rejects(readFile(join(project, 'CLAUDE.md')), { code: 'ENOENT' });
  assert.deepEqual(JSON.parse(await readFile(codexHooks, 'utf8')), existingCodex);
});

test('global installation uses the host-specific paths', async t => {
  const root = await temp(t);
  const env = { ...process.env, HOME: root, CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex') };
  install(['--global'], env);
  assert.match(await readFile(join(root, 'claude', 'CLAUDE.md'), 'utf8'), /x2-intake:start/);
  assert.match(await readFile(join(root, 'codex', 'AGENTS.md'), 'utf8'), /x2-intake:start/);
  assert.match(await readFile(join(root, 'claude', 'CLAUDE.md'), 'utf8'), /call the `intake_standard` tool/);
  const trigger = await readFile(new URL('./intake/trigger.mjs', import.meta.url), 'utf8');
  assert.equal(await readFile(join(env.CLAUDE_CONFIG_DIR, 'x2-intake', 'trigger.mjs'), 'utf8'), trigger);
  assert.equal(await readFile(join(env.CODEX_HOME, 'x2-intake', 'trigger.mjs'), 'utf8'), trigger);
  await assert.rejects(readdir(join(root, '.agents', 'skills')), { code: 'ENOENT' });
  await assert.rejects(readdir(join(env.CLAUDE_CONFIG_DIR, 'skills')), { code: 'ENOENT' });
  install(['--global', '--uninstall'], env);
  await assert.rejects(readFile(join(root, 'claude', 'settings.json')), { code: 'ENOENT' });
});

test('Cursor installs and runs flat hook commands and uninstalls only matching entries', async t => {
  const root = await temp(t);
  const env = { ...process.env, HOME: root, PATH: root, X2_INTAKE_TRIGGER: '',
    CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex') };
  const cursor = join(root, '.cursor');
  for (const host of [[], ['--host', 'all']]) {
    install(['--global', ...host], env);
    await assert.rejects(readdir(cursor), { code: 'ENOENT' });
  }

  const args = ['--global', '--host', 'cursor'];
  const installAlias = alias => install([...args, '--mcp-server', alias], env);
  const settings = join(cursor, 'hooks.json');
  const trigger = join(cursor, 'x2-intake', 'trigger.mjs');
  const other = { command: `'/custom/bin/node' '${trigger.replaceAll("'", "'\"'\"'")}' 'cursor' 'other-x2'`, timeout: 5 };
  const original = { version: 2, custom: { keep: true }, hooks: { beforeSubmitPrompt: [other] } };
  await mkdir(cursor);
  await writeFile(settings, JSON.stringify(original));
  await writeFile(join(root, 'orca'), '#!/bin/sh\nprintf \'%s\\n\' \'{"result":{"automations":[]}}\'\n', { mode: 0o700 });

  installAlias('local-x2');
  const installed = await readFile(settings);
  const config = JSON.parse(installed);
  const own = config.hooks.beforeSubmitPrompt[1];
  assert.ok(own.command.endsWith("'cursor' 'local-x2'"));
  assert.deepEqual(config, { ...original, hooks: {
    beforeSubmitPrompt: [other, { command: own.command, timeout: 2 }],
    stop: [{ command: own.command, timeout: 2 }], preCompact: [{ command: own.command, timeout: 2 }]
  } });
  installAlias('local-x2');
  assert.deepEqual(await readFile(settings), installed);

  const result = spawnSync(own.command, [], { shell: true, encoding: 'utf8', env,
    input: JSON.stringify({ conversation_id: 'cursor-install', hook_event_name: 'beforeSubmitPrompt', prompt: '检查配置' }) });
  assert.equal(result.status, 0, result.stderr);
  const state = JSON.parse(await readFile(join(cursor, 'x2-intake', 'state', 'cursor-install.json'), 'utf8'));
  assert.equal(state.turnsSinceCheck, 1);

  installAlias('renamed-x2');
  const renamed = await readFile(settings);
  const renamedConfig = JSON.parse(renamed);
  const renamedHook = renamedConfig.hooks.beforeSubmitPrompt[1];
  assert.ok(renamedHook.command.endsWith("'cursor' 'renamed-x2'"));
  assert.deepEqual(renamedConfig, { ...original, hooks: {
    beforeSubmitPrompt: [other, renamedHook], stop: [renamedHook], preCompact: [renamedHook]
  } });
  installAlias('renamed-x2');
  assert.deepEqual(await readFile(settings), renamed);

  install([...args, '--uninstall'], env);
  const uninstalled = await readFile(settings);
  assert.deepEqual(JSON.parse(uninstalled), original);
  install([...args, '--uninstall'], env);
  assert.deepEqual(await readFile(settings), uninstalled);
  await assert.rejects(readFile(trigger), { code: 'ENOENT' });
  for (const options of [['--project', root], ['--global', '--url', 'https://x2.example.com']]) {
    const rejected = node(join(here, 'install.mjs'), ['--host', 'cursor', ...options], { env });
    assert.equal(rejected.status, 1);
  }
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

test('board URL is recorded only on global hooks and rejects remote HTTP', async t => {
  const dir = await temp(t);
  const env = { ...process.env, CLAUDE_CONFIG_DIR: join(dir, 'global-claude'), CODEX_HOME: join(dir, 'global-codex') };
  const url = 'http://127.0.0.1:18787';
  install(['--global', '--url', url], env);
  const claude = JSON.parse(await readFile(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'));
  const codex = JSON.parse(await readFile(join(env.CODEX_HOME, 'hooks.json'), 'utf8'));
  assert.deepEqual(claude.hooks.UserPromptSubmit[0].hooks[0].args.slice(1), ['claude', 'x2', url]);
  assert.ok(codex.hooks.UserPromptSubmit[0].hooks[0].command.endsWith(`'codex' 'x2' '${url}'`));
  const project = join(dir, 'project');
  install(['--project', project, '--url', url], env);
  for (const path of [join('.claude', 'settings.json'), join('.codex', 'hooks.json')]) {
    assert.ok(!(await readFile(join(project, path), 'utf8')).includes(url));
  }
  const rejected = node(join(here, 'install.mjs'), ['--global', '--url', 'http://example.test'], { env });
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /--url/);
});
