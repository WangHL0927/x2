import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

// The product name is provisional; installed names, markers and helper scripts follow it.
const product = 'x2';
const intakeDirName = product + '-intake';
const begin = `<!-- ${intakeDirName}:start -->`;
const end = `<!-- ${intakeDirName}:end -->`;

const helperMarker = `// Managed by the ${product} intake installer.`;

// A new file may sit below a linked directory and several missing parents.
async function previewTarget(path) {
  try {
    return await realpath(path);
  } catch (error) {
    if (error.code !== 'ENOENT' || dirname(path) === path) throw error;
    return join(await previewTarget(dirname(path)), basename(path));
  }
}

async function read(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function route(before, mcpServer, uninstall) {
  const routing = [
    begin,
    'When this conversation yields a user-confirmed decision or correction, a distinctive verified result,',
    `or a reusable project convention, call the \`intake_standard\` tool of the ${mcpServer} MCP server (once per session) and submit a draft as it instructs.`,
    'Use current conversation evidence only',
    'and skip retrieval for intake. If nothing qualifies, finish without a draft.',
    end
  ].join('\n');
  const text = before ?? '';
  const start = text.indexOf(begin);
  const finish = text.indexOf(end);
  if ((start < 0) !== (finish < 0) || (start >= 0 && finish < start)) {
    throw new Error(`Invalid ${product} intake ownership markers`);
  }
  if (start >= 0) {
    const tail = text.slice(finish + end.length);
    if (!uninstall) return text.slice(0, start) + routing + tail;
    const prefix = text.slice(0, start);
    const remaining = prefix.replace(/\n\n$/, '') + tail.replace(/^\n(?=$)/, '');
    return remaining || null;
  }
  return uninstall ? before : (text ? text + '\n\n' : '') + routing + '\n';
}

function updateHooks(before, handlers, ownsHook, uninstall, isCursor) {
  if (!before && uninstall) return before;
  let config;
  try {
    config = before === null ? {} : JSON.parse(before);
  } catch {
    throw new Error('Hook settings must be valid JSON');
  }
  const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
  if (!isObject(config) || (config.hooks !== undefined && !isObject(config.hooks))) {
    throw new Error('Unexpected hook settings structure');
  }
  const hooks = config.hooks ?? {};
  let changed = false;
  if (isCursor && !uninstall && !Object.hasOwn(config, 'version')) {
    config.version = 1;
    changed = true;
  }
  for (const [event, entries] of Object.entries(handlers)) {
    const original = hooks[event] ?? [];
    if (isCursor) {
      if (!Array.isArray(original)) throw new Error('Unexpected Cursor hook structure');
      const remaining = original.filter(entry => !ownsHook(entry));
      if (!uninstall) remaining.push(...entries);
      if (JSON.stringify(remaining) === JSON.stringify(original)) continue;
      changed = true;
      if (remaining.length) hooks[event] = remaining;
      else delete hooks[event];
      continue;
    }
    if (!Array.isArray(original) || original.some(group => !isObject(group) || !Array.isArray(group.hooks))) {
      throw new Error('Unexpected hook group structure');
    }
    const groups = original.flatMap(group => {
      const remaining = group.hooks.filter(entry => !ownsHook(entry));
      if (remaining.length === group.hooks.length) return [group];
      return remaining.length ? [{ ...group, hooks: remaining }] : [];
    });
    if (!uninstall) groups.push(Array.isArray(entries) ? { hooks: entries } : entries);
    if (JSON.stringify(groups) === JSON.stringify(original)) continue;
    changed = true;
    if (groups.length) hooks[event] = groups;
    else delete hooks[event];
  }
  if (!changed) return before;
  if (isCursor) return JSON.stringify({ ...config, hooks }, null, 2) + '\n';
  if (Object.keys(hooks).length) config.hooks = hooks;
  else delete config.hooks;
  return Object.keys(config).length ? JSON.stringify(config, null, 2) + '\n' : null;
}

function managed(before, next, marker, uninstall) {
  if (before !== null && !before.includes(marker)) {
    if (uninstall) return before;
    throw new Error(`A file in ${intakeDirName} is already owned by another installation`);
  }
  return uninstall ? null : next;
}

const shellQuote = value => "'" + value.replaceAll("'", "'\"'\"'") + "'";

async function write(path, content) {
  await mkdir(dirname(path), { recursive: true });
  const mode = await stat(path).then(existing => existing.mode & 0o777).catch(error => {
    if (error.code === 'ENOENT') return 0o600;
    throw error;
  });
  const temp = path + '.install-' + randomUUID();
  try {
    await writeFile(temp, content, { mode, flag: 'wx' });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

async function run() {
  const { values } = parseArgs({ options: {
    project: { type: 'string' },
    global: { type: 'boolean' },
    url: { type: 'string' },
    host: { type: 'string', default: 'all' },
    // Matches the MCP server configured in the host.
    'mcp-server': { type: 'string', default: product },
    // Leaves CLAUDE.md and AGENTS.md alone, for hosts whose instructions already cover intake.
    'no-route': { type: 'boolean' },
    'dry-run': { type: 'boolean' },
    uninstall: { type: 'boolean' }
  } });
  if (values.global && values.project !== undefined) throw new Error('Choose --project or --global');
  if (!['claude', 'codex', 'cursor', 'all'].includes(values.host)) throw new Error('--host must be claude, codex, cursor, or all');
  if (values.host === 'cursor') {
    if (!values.global) throw new Error('--host cursor requires --global');
    if (values.url !== undefined) throw new Error('--host cursor does not accept --url');
  }
  const mcpServer = values['mcp-server'];
  if (!/^[a-zA-Z0-9_:-]+$/.test(mcpServer)) throw new Error('Invalid MCP server name');

  if (values.url !== undefined) {
    const url = URL.parse(values.url);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url?.hostname);
    if (!url || !(/^https:\/\//i.test(values.url) || (/^http:\/\//i.test(values.url) && local))) {
      throw new Error('--url must use HTTPS or HTTP on localhost, 127.0.0.1, or [::1]');
    }
  }

  const project = values.global ? null : resolve(values.project ?? '.');
  const home = homedir();
  const claude = project ? join(project, '.claude') : resolve(process.env.CLAUDE_CONFIG_DIR || join(home, '.claude'));
  const codex = project ? join(project, '.codex') : resolve(process.env.CODEX_HOME || join(home, '.codex'));
  const cursor = join(home, '.cursor');
  const hosts = [
    { name: 'claude', route: join(project ?? claude, 'CLAUDE.md'), settings: join(claude, 'settings.json'),
      intakeDir: join(claude, intakeDirName) },
    { name: 'codex', route: join(project ?? codex, 'AGENTS.md'), settings: join(codex, 'hooks.json'),
      intakeDir: join(codex, intakeDirName) },
    { name: 'cursor', settings: join(cursor, 'hooks.json'), intakeDir: join(cursor, intakeDirName) }
  ].filter(({ name }) => name === values.host || (values.host === 'all' && name !== 'cursor'));

  let trigger = null;
  if (!values.uninstall) {
    trigger = await readFile(new URL('./intake/trigger.mjs', import.meta.url), 'utf8');
  }

  const changes = new Map();
  async function plan(path, update) {
    const before = await read(path);
    let after = update(before);
    if (before === after) return;
    if (after === null && (await lstat(path)).isSymbolicLink()) {
      after = path.endsWith('.json') ? '{}\n' : '';
    }
    const target = before === null ? path : await realpath(path);
    const prior = changes.get(target);
    if (prior && prior.after !== after) throw new Error(`Two ${product} installation files resolve to the same target`);
    changes.set(target, { path, after });
  }
  for (const host of hosts) {
    const isClaude = host.name === 'claude';
    const isCursor = host.name === 'cursor';
    const triggerPath = join(host.intakeDir, 'trigger.mjs');
    const commandHook = () => {
      const args = [triggerPath, host.name];
      const url = values.global ? values.url : undefined;
      if (mcpServer !== product || url) args.push(mcpServer);
      if (url) args.push(url);
      const command = isClaude
        ? { command: process.execPath, args }
        : { command: [process.execPath, ...args].map(shellQuote).join(' ') };
      if (isCursor) return { ...command, timeout: 2 };
      return { type: 'command', timeout: 2, ...command };
    };
    const cursorHook = isCursor ? commandHook() : undefined;
    const cursorArgs = isCursor ? shellQuote(triggerPath) + " 'cursor'" : undefined;
    const ownsHook = entry => {
      if (isCursor) {
        // Recognize commands from earlier aliases and Node installations.
        if (entry?.timeout !== 2 || typeof entry.command !== 'string' || Object.keys(entry).length !== 2) return false;
        const args = /^'\/(?:[^']|'"'"')+' (.*)$/su.exec(entry.command)?.[1];
        return args === cursorArgs || (args?.startsWith(cursorArgs) &&
          /^ '[a-zA-Z0-9_:-]+'$/u.test(args.slice(cursorArgs.length)));
      }
      if (isClaude) return entry?.args?.[0] === triggerPath;
      return typeof entry?.command === 'string' && entry.command.includes(` ${shellQuote(triggerPath)} `);
    };
    const handlers = isCursor ? {
      beforeSubmitPrompt: [cursorHook], stop: [cursorHook], preCompact: [cursorHook]
    } : {
      Stop: [commandHook()],
      UserPromptSubmit: [commandHook()],
      ...(isClaude && {
        PreCompact: [commandHook()],
        PostToolUse: { matcher: `mcp__${mcpServer}__submit`, hooks: [commandHook()] }
      })
    };
    if (host.route && !values['no-route']) await plan(host.route, before => route(before, mcpServer, values.uninstall));
    await plan(host.settings, before => updateHooks(before, handlers, ownsHook, values.uninstall, isCursor));
    await plan(triggerPath, before => managed(before, trigger, helperMarker, values.uninstall));
  }

  for (const [target, { path, after }] of changes) {
    console.log(`${values['dry-run'] ? 'Would ' : ''}${after === null ? 'remove' : 'write'} ${path}`);
    if (values['dry-run']) {
      const destination = target === path ? await previewTarget(path) : target;
      if (destination !== path) console.log(`  -> ${destination}`);
      continue;
    }
    if (after === null) await rm(target);
    else await write(target, after);
  }
  if (values.uninstall && !values['dry-run']) {
    for (const { intakeDir } of hosts) {
      if (![...changes.values()].some(({ path, after }) => dirname(path) === intakeDir && after === null)) continue;
      await rmdir(intakeDir).catch(error => {
        if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error;
      });
    }
  }
}

run().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
