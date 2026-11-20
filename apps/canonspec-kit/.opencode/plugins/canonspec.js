/**
 * Canonspec plugin for OpenCode: one OpenCode plugin carries both Canonspec plugins.
 *
 * The core part (the canonspec plugin) always loads: its skills, and in a repository with
 * .canonspec.json the core routing, added to the first user message of each top-level session
 * the way superpowers injects its own bootstrap. The dev part (the canonspec-dev plugin, which
 * extends the superpowers skills) loads only for a dev install: its skills and the dev addendum.
 * Outside such a repository it injects nothing.
 *
 * Dev install (canonspec/docs/harness-install.md, "Two plugins (2026-11-20 checks)"):
 * - V2: the plugin options say { "canonspecDev": true } (the installer writes
 *   { package, options } under `plugins`; the ["<spec>", { "canonspecDev": true }] tuple only
 *   under the 1.x `plugin` key); V2 cannot list the other plugins.
 * - V1 (unverified, no 1.x binary was available): superpowers in the `config` hook's
 *   config.plugin (or config.plugins) list, or the same option when V1 passes plugin options.
 *
 * Follows the V1/V2 split of superpowers' .opencode/plugins/superpowers.js (MIT, see
 * LICENSE.superpowers):
 * - V1 (OpenCode 1.x) loads the named export CanonspecPlugin: a `config` hook that adds
 *   the skills dirs, and `experimental.chat.messages.transform` for the injection.
 * - V2 (OpenCode 2.0.4+) loads the default export { id, setup }: setup() adds each skill
 *   through ctx.skill.transform and injects through ctx.session.hook on `context`,
 *   `compaction` and `generate`.
 *
 * No dependencies. The rendered parts come from addendum.generated.js, which the dist build
 * writes next to this file; a source checkout has none and injects nothing.
 */

import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// A plugin missing from a partial build has no dir.
const skillsDir = (name) => path.resolve(__dirname, '../../plugins', name, 'skills');
const skillsDirs = (dev) => [skillsDir('canonspec'), ...(dev ? [skillsDir('canonspec-dev')] : [])];

let CORE_ADDENDUM = null;
let DEV_ADDENDUM = null;
try {
  ({ CORE_ADDENDUM = null, DEV_ADDENDUM = null } = await import('./addendum.generated.js'));
} catch {
  // Source checkout: not built.
}

// Every injected part opens with `<canonspec-addendum plugin="<name>" `, so each guard below finds
// an earlier injection of its own plugin's part and never takes the other's for it.
const CORE_MARKER = '<canonspec-addendum plugin="canonspec" ';
const DEV_MARKER = '<canonspec-addendum plugin="canonspec-dev" ';

const isDevOption = (options) => options?.canonspecDev === true;
// V1 config: an entry of config.plugin / config.plugins is a spec string or [spec, options].
const listsSuperpowers = (config) =>
  [config?.plugin, config?.plugins].some(
    (list) => Array.isArray(list) && list.some((entry) => {
      const spec = Array.isArray(entry) ? entry[0] : entry;
      return typeof spec === 'string' && spec.includes('superpowers');
    }),
  );

// Frontmatter `key: value` lines, enough for name and description (as in superpowers.js).
const splitFrontmatter = (text) => {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { frontmatter: {}, content: text };
  const frontmatter = {};
  let last = null;
  for (const raw of m[1].split('\n')) {
    const line = raw.replace(/\r$/, '');
    const i = line.indexOf(':');
    if (i > 0 && !/^\s/.test(line)) {
      last = line.slice(0, i).trim();
      const value = line.slice(i + 1).trim();
      frontmatter[last] = /^(>[+-]?|\|[+-]?)$/.test(value) ? '' : value;
    } else if (last !== null && line.trim() !== '') {
      frontmatter[last] = `${frontmatter[last]} ${line.trim()}`.trim();
    }
  }
  for (const k of Object.keys(frontmatter)) frontmatter[k] = frontmatter[k].replace(/^(["'])([\s\S]*)\1$/, '$2');
  return { frontmatter, content: m[2] };
};

// .canonspec.json at or above dir, up to the first directory that has .git (the same walk
// as hooks/session-start). Cached per directory: the hooks fire on every agent step.
const _repoCache = new Map();
const inCanonspecRepo = (start) => {
  if (typeof start !== 'string' || start === '') return false;
  if (_repoCache.has(start)) return _repoCache.get(start);
  let dir = path.resolve(start);
  let found = false;
  for (;;) {
    if (fs.existsSync(path.join(dir, '.canonspec.json'))) {
      found = true;
      break;
    }
    if (fs.existsSync(path.join(dir, '.git'))) break;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  _repoCache.set(start, found);
  return found;
};

// Looks up session records from either host (V1 wraps them in an SDK envelope, V2 returns
// them as they are), cached per plugin instance since a session's parent and directory never
// change. Returns null when the lookup fails or returns something else.
const makeSessionLookup = (fetchSession) => {
  const cache = new Map();
  return async (sessionID) => {
    if (!sessionID || typeof fetchSession !== 'function') return null;
    if (cache.has(sessionID)) return cache.get(sessionID);
    try {
      const result = await fetchSession(sessionID);
      if (!result || typeof result !== 'object' || result.error != null) return null;
      const session = 'data' in result ? result.data : result;
      if (!session || typeof session !== 'object' || session.id !== sessionID) return null;
      if (cache.size >= 512) cache.clear();
      cache.set(sessionID, session);
      return session;
    } catch {
      return null;
    }
  };
};

// A task subagent's session has a parentID; superpowers skips those, and so does this.
const isChild = (session) => typeof session?.parentID === 'string' && session.parentID !== '';

const hasPart = (parts, marker) => parts.some((p) => p.type === 'text' && typeof p.text === 'string' && p.text.startsWith(marker));

// The texts still to inject before the first user message's parts, core first: the core part
// always, the dev part when dev is on; a part already there is not added again.
const missingParts = (parts, dev) =>
  [[CORE_MARKER, CORE_ADDENDUM], ...(dev ? [[DEV_MARKER, DEV_ADDENDUM]] : [])]
    .filter(([marker, text]) => text && !hasPart(parts, marker))
    .map(([, text]) => text);

/** V1 plugin (OpenCode 1.x). */
export const CanonspecPlugin = async ({ client, directory } = {}, options) => {
  const lookupSession = makeSessionLookup(client?.session && ((id) => client.session.get({ path: { id } })));
  let dev = isDevOption(options);
  return {
    config: async (config) => {
      dev = dev || listsSuperpowers(config);
      if (Array.isArray(config.skills)) return; // V2 shape: setup() registers the skills
      config.skills = config.skills || {};
      config.skills.paths = config.skills.paths || [];
      for (const dir of skillsDirs(dev)) if (fs.existsSync(dir) && !config.skills.paths.includes(dir)) config.skills.paths.push(dir);
    },

    'experimental.chat.messages.transform': async (_input, output) => {
      try {
        if (!inCanonspecRepo(directory) || !output?.messages?.length) return;
        const firstUser = output.messages.find((m) => m.info?.role === 'user');
        if (!firstUser || !firstUser.parts?.length) return;
        const texts = missingParts(firstUser.parts, dev);
        if (!texts.length) return;
        const session = await lookupSession(firstUser.info.sessionID);
        if (isChild(session)) return;
        firstUser.parts.unshift(...texts.map((text) => ({ ...firstUser.parts[0], type: 'text', text })));
      } catch (err) {
        console.error('[canonspec] addendum injection failed:', err);
      }
    },
  };
};

/** V2 setup (OpenCode 2.0.4+). */
async function setup(ctx) {
  if (!ctx || !ctx.skill || typeof ctx.skill.transform !== 'function' || !ctx.session || typeof ctx.session.hook !== 'function') {
    return; // V1 also calls setup, with a ctx that lacks these; the named export serves V1.
  }
  const dev = isDevOption(ctx.options);

  try {
    const skills = [];
    for (const skillsDir of skillsDirs(dev)) {
      for (const entry of fs.existsSync(skillsDir) ? fs.readdirSync(skillsDir, { withFileTypes: true }) : []) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const file = path.join(skillsDir, entry.name, 'SKILL.md');
        if (!fs.existsSync(file)) continue;
        const { frontmatter, content } = splitFrontmatter(fs.readFileSync(file, 'utf8'));
        skills.push({
          id: entry.name,
          name: frontmatter.name || entry.name,
          ...(frontmatter.description ? { description: frontmatter.description } : {}),
          path: file,
          content,
        });
      }
    }
    await ctx.skill.transform((draft) => {
      for (const skill of skills) {
        try {
          draft.add(skill);
        } catch (err) {
          console.error(`[canonspec] skill "${skill.id}" rejected by host, skipping:`, err);
        }
      }
    });
  } catch (err) {
    console.error('[canonspec] skill registration failed:', err);
  }

  const lookupSession = makeSessionLookup(typeof ctx.session.get === 'function' && ((id) => ctx.session.get({ sessionID: id })));
  const inject = async (event) => {
    try {
      if (!event?.messages?.length) return;
      const firstUser = event.messages.find((m) => m.role === 'user');
      if (firstUser && (!firstUser.content || !firstUser.content.length)) return;
      const texts = missingParts(firstUser ? firstUser.content : [], dev);
      if (!texts.length) return;
      const session = await lookupSession(event.sessionID);
      if (isChild(session)) return;
      // Only the session's own directory decides. When the host does not report one (no session
      // record, no directory in it, no session.get), nothing is injected: the server's directory or
      // the process's cwd may be another repository than the one the session works in.
      // OpenCode 2.3.2 reports it as session.location.directory; earlier V2 builds as session.directory.
      const directory = session?.directory ?? session?.location?.directory;
      if (typeof directory !== 'string' || directory === '' || !inCanonspecRepo(directory)) return;
      const content = texts.map((text) => ({ type: 'text', text }));
      if (firstUser) firstUser.content.unshift(...content);
      else event.messages.push({ role: 'user', content });
    } catch (err) {
      console.error('[canonspec] session hook failed:', err);
    }
  };
  for (const name of ['context', 'compaction', 'generate']) {
    try {
      await ctx.session.hook(name, inject);
    } catch (err) {
      console.error(`[canonspec] session hook registration failed (${name}):`, err);
    }
  }
}

export default { id: 'canonspec', server: CanonspecPlugin, setup };
