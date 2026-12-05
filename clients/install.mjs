import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

// The product name is provisional; installed names, markers and helper scripts follow it.
const product = 'x2';
const skillName = product + '-intake';
const begin = `<!-- ${skillName}:start -->`;
const end = `<!-- ${skillName}:end -->`;
const routing = [
  begin,
  'When this conversation yields a user-confirmed decision or correction, a distinctive verified result,',
  `or a reusable project convention, use the ${skillName} skill. Use current conversation evidence only`,
  'and skip retrieval for intake. If nothing qualifies, finish without a draft.',
  end
].join('\n');

const countMarker = `${product} intake · Count turns`;
const stopMarker = `${product} intake · Check for a draft`;
const compactMarker = `${product} intake · Preserve draft evidence`;
const submitMarker = `${product} intake · Note submission`;
const hookMarkers = {
  Stop: [stopMarker],
  UserPromptSubmit: [countMarker],
  PreCompact: [compactMarker],
  PostToolUse: [submitMarker]
};
const skillMarker = `<!-- managed by the ${product} intake installer -->`;
const helperMarker = `// Managed by the ${product} intake installer.`;

async function read(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function route(before, uninstall) {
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

function updateHooks(before, handlers, uninstall) {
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
  for (const [event, entries] of Object.entries(handlers)) {
    const original = hooks[event] ?? [];
    if (!Array.isArray(original) || original.some(group => !isObject(group) || !Array.isArray(group.hooks))) {
      throw new Error('Unexpected hook group structure');
    }
    const groups = original.flatMap(group => {
      const remaining = group.hooks.filter(entry => !hookMarkers[event].includes(entry?.statusMessage));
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
  if (Object.keys(hooks).length) config.hooks = hooks;
  else delete config.hooks;
  return Object.keys(config).length ? JSON.stringify(config, null, 2) + '\n' : null;
}

function managed(before, next, marker, uninstall) {
  if (before !== null && !before.includes(marker)) {
    if (uninstall) return before;
    throw new Error(`A file in ${skillName} is already owned by another installation`);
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
    host: { type: 'string', default: 'all' },
    // Names the MCP server whose submit tool the PostToolUse hook watches.
    'mcp-server': { type: 'string', default: product },
    // Leaves CLAUDE.md and AGENTS.md alone, for hosts whose instructions already cover intake.
    'no-route': { type: 'boolean' },
    'dry-run': { type: 'boolean' },
    uninstall: { type: 'boolean' }
  } });
  if (values.global && values.project !== undefined) throw new Error('Choose --project or --global');
  if (!['claude', 'codex', 'all'].includes(values.host)) throw new Error('--host must be claude, codex, or all');
  if (!/^[a-zA-Z0-9_:-]+$/.test(values['mcp-server'])) throw new Error('Invalid MCP server name');

  const project = values.global ? null : resolve(values.project ?? '.');
  const home = homedir();
  const claude = project ? join(project, '.claude') : resolve(process.env.CLAUDE_CONFIG_DIR || join(home, '.claude'));
  const codex = project ? join(project, '.codex') : resolve(process.env.CODEX_HOME || join(home, '.codex'));
  const agents = join(project ?? home, '.agents');
  const hosts = [
    { name: 'claude', route: join(project ?? claude, 'CLAUDE.md'), settings: join(claude, 'settings.json'),
      skill: join(claude, 'skills', skillName) },
    { name: 'codex', route: join(project ?? codex, 'AGENTS.md'), settings: join(codex, 'hooks.json'),
      skill: join(agents, 'skills', skillName) }
  ].filter(({ name }) => values.host === 'all' || name === values.host);

  let skill = null;
  let trigger = null;
  if (!values.uninstall) {
    // The skill carries the same intake standard the server reviewer applies.
    const intake = (await readFile(new URL('../server/prompts/intake.md', import.meta.url), 'utf8')).trim();
    skill = (await readFile(new URL('./intake/SKILL.md', import.meta.url), 'utf8'))
      .replaceAll('{{product}}', product).replace('{{intake}}', () => intake);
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
    const triggerPath = join(host.skill, 'trigger.mjs');
    const commandHook = (script, statusMessage) => {
      const args = [script, host.name];
      if (script === triggerPath && values['mcp-server'] !== product) args.push(values['mcp-server']);
      const command = isClaude
        ? { command: process.execPath, args }
        : { command: [process.execPath, ...args].map(shellQuote).join(' ') };
      return { type: 'command', timeout: 2, ...command, statusMessage };
    };
    const handlers = {
      Stop: [commandHook(triggerPath, stopMarker)],
      UserPromptSubmit: [commandHook(triggerPath, countMarker)],
      ...(isClaude && {
        PreCompact: [commandHook(triggerPath, compactMarker)],
        PostToolUse: { matcher: `mcp__${values['mcp-server']}__submit`, hooks: [commandHook(triggerPath, submitMarker)] }
      })
    };
    if (!values['no-route']) await plan(host.route, before => route(before, values.uninstall));
    await plan(host.settings, before => updateHooks(before, handlers, values.uninstall));
    await plan(join(host.skill, 'SKILL.md'), before => managed(before, skill, skillMarker, values.uninstall));
    await plan(triggerPath, before => managed(before, trigger, helperMarker, values.uninstall));
  }

  for (const [target, { path, after }] of changes) {
    console.log(`${values['dry-run'] ? 'Would ' : ''}${after === null ? 'remove' : 'write'} ${path}`);
    if (values['dry-run']) continue;
    if (after === null) await rm(target);
    else await write(target, after);
  }
  if (values.uninstall && !values['dry-run']) {
    for (const { skill } of hosts) {
      if (![...changes.values()].some(({ path, after }) => dirname(path) === skill && after === null)) continue;
      await rmdir(skill).catch(error => {
        if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error;
      });
    }
  }
}

run().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
