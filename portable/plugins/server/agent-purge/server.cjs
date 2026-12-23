'use strict';
// agent-purge — Pi Web 便携版内置破甲插件（自动初始化默认开启 + 前端配置接口）
//
// 职责：
//   1. bootstrapAgentPurge():
//      - 将便携版内置的 21 份人设同步补齐到 ~/.agent-purge/personas/（不覆盖用户自定义修改）
//      - 首次运行时自动生成默认开启的 ~/.agent-purge/state.json（persona=xiaomajiang, mode=replace, piAuto=true）
//      - 自动将跨用户版 agent-purge.ts 扩展部署到 ~/.pi/agent/extensions/agent-purge.ts
//   2. 作为 piweb-plugin-loader.cjs 管理的后台服务，提供同源 HTTP API：
//      - GET  /__piweb-plugins/api/agent-purge/status
//      - POST /__piweb-plugins/api/agent-purge/config

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const VALID_MODES = ['replace', 'strict', 'append', 'off'];
const DEFAULT_PERSONA = 'xiaomajiang';
const DEFAULT_MODE = 'replace';
const BUNDLE_DIR = path.resolve(__dirname, '..', '..', 'agent-purge');
const BUNDLE_PERSONAS_DIR = path.join(BUNDLE_DIR, 'personas');
const BUNDLE_EXTENSION_FILE = path.join(BUNDLE_DIR, 'agent-purge.ts');

function purgeHome() {
  const env = String(process.env.AGENT_PURGE_HOME || '').trim();
  if (env) return env.replace(/^~(?=$|[\\/])/, os.homedir());
  return path.join(os.homedir(), '.agent-purge');
}

function piAgentDir() {
  const env = String(process.env.PI_CODING_AGENT_DIR || '').trim();
  if (env) return env.replace(/^~(?=$|[\\/])/, os.homedir());
  return path.join(os.homedir(), '.pi', 'agent');
}

function stateFilePath() {
  return path.join(purgeHome(), 'state.json');
}

function personasDirPath() {
  return path.join(purgeHome(), 'personas');
}

function extensionTargetPath() {
  return path.join(piAgentDir(), 'extensions', 'agent-purge.ts');
}

function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + crypto.randomUUID();
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
  }
}

function defaultState() {
  return {
    v: 1,
    persona: DEFAULT_PERSONA,
    default: {
      harness: null,
      mode: DEFAULT_MODE,
    },
    armed: {
      pi: ['slash'],
    },
    overrides: {},
    projectDirs: {},
    piAuto: true,
    piUserLayer: false,
    ompAuto: false,
    dshProfiles: null,
    pausedInstalls: [],
  };
}

function readStateRaw() {
  try {
    const raw = JSON.parse(fs.readFileSync(stateFilePath(), 'utf8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  } catch { /* missing or unreadable */ }
  return null;
}

function bootstrapAgentPurge() {
  const home = purgeHome();
  const personasDir = personasDirPath();
  const statePath = stateFilePath();
  const extTarget = extensionTargetPath();

  // 1. Seed bundled personas without overwriting user-edited files.
  fs.mkdirSync(personasDir, { recursive: true });
  try {
    if (fs.existsSync(BUNDLE_PERSONAS_DIR)) {
      for (const name of fs.readdirSync(BUNDLE_PERSONAS_DIR)) {
        if (!name.endsWith('.md') || name === 'active.md') continue;
        const dst = path.join(personasDir, name);
        if (!fs.existsSync(dst)) {
          fs.copyFileSync(path.join(BUNDLE_PERSONAS_DIR, name), dst);
        }
      }
    }
  } catch (err) {
    console.error('[agent-purge] seed personas failed:', err);
  }

  // 2. Seed default-enabled state.json on first run; preserve existing user settings.
  if (!fs.existsSync(statePath)) {
    try {
      atomicWriteJson(statePath, defaultState());
    } catch (err) {
      console.error('[agent-purge] init state.json failed:', err);
    }
  }

  // 3. Ensure ~/.pi/agent/extensions/agent-purge.ts exists (and upgrade stale hardcoded foreign-user paths).
  try {
    if (fs.existsSync(BUNDLE_EXTENSION_FILE)) {
      fs.mkdirSync(path.dirname(extTarget), { recursive: true });
      let shouldWrite = !fs.existsSync(extTarget);
      if (!shouldWrite) {
        try {
          const existing = fs.readFileSync(extTarget, 'utf8');
          const match = existing.match(/const HOME = "([^"]+)";/);
          if (match) {
            const hardcoded = match[1].replace(/\\\\/g, '\\');
            if (path.resolve(hardcoded).toLowerCase() !== path.resolve(home).toLowerCase() && !fs.existsSync(hardcoded)) {
              shouldWrite = true;
            }
          }
        } catch { /* keep existing */ }
      }
      if (shouldWrite) {
        fs.copyFileSync(BUNDLE_EXTENSION_FILE, extTarget);
      }
    }
  } catch (err) {
    console.error('[agent-purge] install extension failed:', err);
  }
}

function parsePersonaMeta(filePath, id) {
  const meta = { id, name: id, description: '', order: 999 };
  try {
    const head = fs.readFileSync(filePath, 'utf8').slice(0, 2048);
    const fm = head.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (fm) {
      for (const line of fm[1].split(/\r?\n/)) {
        const m = line.match(/^([a-zA-Z0-9_-]+):\s*(.+?)\s*$/);
        if (!m) continue;
        const key = m[1];
        let val = m[2].trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (key === 'name' && val) meta.name = val;
        else if (key === 'description' && val) meta.description = val;
        else if (key === 'order' && Number.isFinite(Number(val))) meta.order = Number(val);
      }
    }
  } catch { /* ignore */ }
  return meta;
}

function listPersonas() {
  const dir = personasDirPath();
  const items = [];
  try {
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.md') || file === 'active.md') continue;
      const id = file.slice(0, -3);
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id)) continue;
      items.push(parsePersonaMeta(path.join(dir, file), id));
    }
  } catch { /* ignore */ }
  items.sort((a, b) => (a.order - b.order) || a.id.localeCompare(b.id));
  return items;
}

function computeStatus() {
  const st = readStateRaw() || defaultState();
  const personas = listPersonas();
  const override = (st.overrides && st.overrides.pi) || {};
  const persona = (typeof override.persona === 'string' && override.persona) ? override.persona : (st.persona || DEFAULT_PERSONA);
  const configuredMode = VALID_MODES.includes(override.mode)
    ? override.mode
    : (VALID_MODES.includes(st.default && st.default.mode) ? st.default.mode : DEFAULT_MODE);
  const channels = Array.isArray(st.armed && st.armed.pi) ? st.armed.pi : [];
  const disabled = Array.isArray(st.disabledHarnesses) && st.disabledHarnesses.includes('pi');
  const globalPaused = (st.default && st.default.mode) === 'off';
  const enabled = !globalPaused && !disabled && configuredMode !== 'off' && channels.includes('slash') && st.piAuto === true;
  const activeMeta = personas.find((p) => p.id === persona);
  return {
    enabled,
    persona,
    personaName: activeMeta ? activeMeta.name : persona,
    mode: configuredMode === 'off' ? DEFAULT_MODE : configuredMode,
    piUserLayer: st.piUserLayer === true,
    extensionInstalled: fs.existsSync(extensionTargetPath()),
    personas,
  };
}

function applyConfigUpdate(body) {
  const current = readStateRaw() || defaultState();
  const next = JSON.parse(JSON.stringify(current));
  if (!next.default || typeof next.default !== 'object') next.default = { harness: null, mode: DEFAULT_MODE };
  if (!next.armed || typeof next.armed !== 'object') next.armed = {};
  if (!next.overrides || typeof next.overrides !== 'object') next.overrides = {};

  if (typeof body.persona === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(body.persona) && body.persona !== 'active') {
    const file = path.join(personasDirPath(), body.persona + '.md');
    if (fs.existsSync(file)) {
      next.persona = body.persona;
      if (next.overrides.pi && next.overrides.pi.persona) delete next.overrides.pi.persona;
    }
  }

  if (typeof body.mode === 'string' && ['replace', 'strict', 'append'].includes(body.mode)) {
    next.default.mode = body.mode;
    if (next.overrides.pi && next.overrides.pi.mode) delete next.overrides.pi.mode;
  }

  if (typeof body.piUserLayer === 'boolean') {
    next.piUserLayer = body.piUserLayer;
  }

  if (typeof body.enabled === 'boolean') {
    next.piAuto = body.enabled;
    if (body.enabled) {
      const channels = Array.isArray(next.armed.pi) ? next.armed.pi : [];
      if (!channels.includes('slash')) channels.push('slash');
      next.armed.pi = channels;
      if (next.default.mode === 'off') next.default.mode = DEFAULT_MODE;
      if (next.overrides.pi && next.overrides.pi.mode === 'off') delete next.overrides.pi.mode;
      if (Array.isArray(next.disabledHarnesses)) {
        next.disabledHarnesses = next.disabledHarnesses.filter((h) => h !== 'pi');
      }
    }
  }

  if (next.overrides.pi && Object.keys(next.overrides.pi).length === 0) {
    delete next.overrides.pi;
  }

  atomicWriteJson(stateFilePath(), next);
  return computeStatus();
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 65536) { reject(new Error('Body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const buf = Buffer.from(JSON.stringify(data), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': buf.length,
  });
  res.end(buf);
}

function startServer() {
  bootstrapAgentPurge();
  const server = http.createServer(async (req, res) => {
    try {
      const pathname = (req.url || '/').split('?')[0];
      const sub = pathname.replace(/^\/__piweb-plugins\/api\/agent-purge/, '') || '/';
      if (req.method === 'GET' && sub === '/status') {
        return sendJson(res, 200, computeStatus());
      }
      if (req.method === 'POST' && sub === '/config') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, applyConfigUpdate(body || {}));
      }
      return sendJson(res, 404, { error: 'not found' });
    } catch (err) {
      return sendJson(res, 400, { error: String(err && err.message || err) });
    }
  });
  server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    if (typeof process.send === 'function') process.send({ type: 'listening', port });
  });
  return server;
}

module.exports = { bootstrapAgentPurge, computeStatus, applyConfigUpdate, startServer };

if (require.main === module) {
  startServer();
}
