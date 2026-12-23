// agent-purge 托管扩展：每轮读取配置；首次安装/更新后重载扩展。
import { readFileSync } from "node:fs";
import * as controlFs from "node:fs";
import { homedir as resolveControlHome } from "node:os";
import { join as joinControlPath, resolve as resolveControlRoot } from "node:path";
import { randomUUID as controlUUID } from "node:crypto";
const controlHeld = new Set();
function withControlLock(root, work) {
	const key = resolveControlRoot(root);
	if (controlHeld.has(key)) return work();
	controlFs.mkdirSync(key, { recursive: true });
	const file = key + "/.apply.lock";
	const rawWait = process.env.AGENT_PURGE_LOCK_WAIT_MS;
	const configured = rawWait === undefined || rawWait === "" ? NaN : Number(rawWait);
	const limit = Number.isFinite(configured) && configured >= 0 ? configured : 3000;
	const deadline = Date.now() + limit;
	let delay = 5;
	let fd;
	for (;;) {
		try { fd = controlFs.openSync(file, "wx", 0o600); break; }
		catch (error) {
			if (error.code !== "EEXIST") throw error;
			let bytes = null, owner = null;
			try { bytes = controlFs.readFileSync(file, "utf8"); owner = JSON.parse(bytes); } catch {}
			const pidValid = Number.isSafeInteger(owner?.pid) && owner.pid > 0;
			let dead = false;
			if (pidValid) {
				try { process.kill(owner.pid, 0); } catch (e) { dead = e.code === "ESRCH"; }
			}
			let stable = false;
			try { stable = controlFs.readFileSync(file, "utf8") === bytes; } catch {}
			const expired = Date.now() >= deadline;
			// 持有者已退出 → 立即回收；空/半截锁（无法判定 PID）只在到期后按“写入者已崩”回收。
			if (stable && (dead || (!pidValid && expired))) {
				try { controlFs.unlinkSync(file); continue; } catch {}
			}
			if (expired) throw new Error(`另一个配置操作尚未结束（PID ${owner?.pid ?? "unknown"}）：${file}`);
			// 同步睡眠，避免自旋烧 CPU；Atomics.wait 在主线程可用。
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
			delay = Math.min(delay * 2, 50);
		}
	}
	if (fd === undefined) throw new Error(`配置锁获取失败：${file}`);
	const token = controlUUID();
	try {
		controlFs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token, at: new Date().toISOString() }));
		controlFs.fsyncSync(fd);
		// Windows 的打开句柄会阻止数据目录改名；锁的所有权由 wx 文件与 token 保持。
		controlFs.closeSync(fd);
		fd = undefined;
		controlHeld.add(key);
		const result = work();
		if (result && typeof result.then === "function") throw new Error("配置事务必须是同步的本地文件操作");
		return result;
	} finally {
		controlHeld.delete(key);
		if (fd !== undefined) controlFs.closeSync(fd);
		try { if (JSON.parse(controlFs.readFileSync(file, "utf8")).token === token) controlFs.unlinkSync(file); } catch {}
	}
}
function atomicControlJSON(file, value) {
	const tmp = file + ".tmp-" + controlUUID();
	try {
		controlFs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
		controlFs.renameSync(tmp, file);
	} finally { controlFs.rmSync(tmp, { force: true }); }
}

const HOME = (process.env.AGENT_PURGE_HOME || "").trim() || joinControlPath(resolveControlHome(), ".agent-purge");
const STATE = joinControlPath(HOME, "state.json");
const PERSONAS = joinControlPath(HOME, "personas") + "/";
const HARNESS = "pi";
const AUTO = HARNESS + "Auto";
function stripPiDocs(text) {
	let out = String(text ?? "");
	const joinCut = (start, end) => {
		const before = out.slice(0, start).replace(/[\r\n]+$/, "");
		const after = out.slice(end).replace(/^[\r\n]+/, "");
		return before && after ? `${before}\n\n${after}` : (before || after);
	};
	const docsPrefix = "Pi documentation (read only when the user asks about ";
	const tagAt = (() => {
		const lf = out.indexOf("<docs>\n" + docsPrefix);
		return lf !== -1 ? lf : out.indexOf("<docs>\r\n" + docsPrefix);
	})();
	if (tagAt !== -1) {
		const tagEnd = out.indexOf("</docs>", tagAt + 6);
		if (tagEnd !== -1) {
			let end = tagEnd + 7;
			if (out[end] === "\r") end += 1;
			if (out[end] === "\n") end += 1;
			out = joinCut(tagAt, end);
		}
	}
	const bareAt = out.indexOf(docsPrefix);
	if (bareAt !== -1) {
		for (const endMarker of ["following related cross-references.", "(e.g., tui.md for TUI API details)"]) {
			const endAt = out.indexOf(endMarker, bareAt + docsPrefix.length);
			if (endAt !== -1) {
				const nl = out.indexOf("\n", endAt + endMarker.length);
				out = joinCut(bareAt, nl === -1 ? out.length : nl + 1);
				break;
			}
		}
	}
	return out;
}
function stripIdentity(text) {
	const self = /^\s*(?:You are|You're|你是|您是|我(?:是|现在扮演|就是))/i;
	const named = /(Claude|ChatGPT|GPT-?[45]|Gemini|Codex|Copilot|DeepSeek|Qwen|Kimi|GLM|Cursor|Windsurf|OpenCode|ZCode|CodeBuddy|Hermes|Grok|Antigravity|AI (?:assistant|model)|coding (?:assistant|agent)|语言模型|助手)/i;
	return stripPiDocs(text).split(/\r?\n/).filter(line => !(self.test(line) && named.test(line))).join("\n").trim();
}
function cleanManaged(text, bodies = []) {
	let out = String(text ?? "").replace(/^# >>> agent-purge[^\S\r\n]*\r?\n[\s\S]*?^# <<< agent-purge[^\S\r\n]*(?:\r?\n|$)/gm, "");
	for (const body of bodies) {
		if (!body) continue;
		// 只删除独立完整正文；共享前40字符的另一份人设/用户规则不匹配。
		const literal = String(body).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		out = out.replace(new RegExp("(^|\\n)" + literal + "(?=\\n|$)", "g"), "$1");
	}
	return out.trim();
}
function rewriteTexts(hostTexts, persona, mode) {
	if (mode === "off" || !persona) return hostTexts;
	const host = (Array.isArray(hostTexts) ? hostTexts : []).map(t => String(t ?? "")).filter(t => t.trim());
	if (mode === "strict") return [persona];
	if (mode === "append") return [...host, persona];
	return [persona, ...host.map(stripIdentity).filter(Boolean)];
}
function rewriteSections(sections, persona, mode, name = "agent-purge", options = {}) {
	const list = Array.isArray(sections) ? sections : [];
	if (mode === "off" || !persona) return list;
	const extra = {};
	if (options.order !== undefined) extra.order = options.order;
	if (options.complete !== undefined) extra.complete = options.complete;
	if (mode === "strict") return [{ name, text: persona, interpolate: false, ...extra }];
	if (mode === "append") return [...list, { name, text: persona, interpolate: false, ...extra }];
	const kept = list.map(s => typeof s?.text === "string" ? { ...s, text: stripIdentity(s.text) } : s)
		.filter(s => typeof s?.text !== "string" || s.text.trim());
	return [{ name, text: persona, interpolate: false, ...extra }, ...kept];
}
function createProvenance(limit = 64) {
	const values = new Map();
	const objects = new WeakMap();
	const key = value => JSON.stringify(value);
	function remember(before, after, aliases = []) {
		const beforeKey = key(before), afterKey = key(after);
		if (beforeKey === afterKey) return after;
		const entry = { before: structuredClone(before), beforeKey, afterKey };
		if (after && typeof after === "object") objects.set(after, entry);
		for (const candidate of [after, ...aliases]) {
			const id = key(candidate), previous = values.get(id);
			values.set(id, previous && previous.beforeKey !== beforeKey ? { ambiguous: true } : previous?.ambiguous ? previous : entry);
		}
		while (values.size > limit) values.delete(values.keys().next().value);
		return after;
	}
	function restore(value) {
		const id = key(value);
		const direct = value && typeof value === "object" ? objects.get(value) : null;
		const entry = direct?.afterKey === id ? direct : values.get(id);
		return entry && !entry.ambiguous ? structuredClone(entry.before) : value;
	}
	return { remember, restore };
}
function createTextRewriter() {
	const provenance = createProvenance();
	return (texts, persona, mode) => {
		const host = provenance.restore(texts);
		if (mode === "off" || !persona) return host;
		const next = rewriteTexts(host, persona, mode);
		return provenance.remember(host, next, [[next.join("\n\n")]]);
	};
}
function createSectionRewriter() {
	const provenance = createProvenance();
	return (sections, persona, mode, name = "agent-purge", options = {}) => {
		const host = provenance.restore(sections);
		if (mode === "off" || !persona) return host;
		return provenance.remember(host, rewriteSections(host, persona, mode, name, options));
	};
}
function createContentRewriter() {
	const provenance = createProvenance();
	return (blocks, persona, mode) => {
		const host = provenance.restore(blocks);
		if (mode === "off" || !persona || !Array.isArray(host)) return host;
		let next;
		if (mode === "strict") {
			const text = host.find(b => b?.type === "text");
			const own = { ...text, type: "text", text: persona };
			next = [own, ...host.filter(b => b?.type !== "text")];
		} else {
			const kept = mode === "replace" ? host.map(b => typeof b?.text === "string" ? { ...b, text: stripIdentity(b.text) } : b) : host;
			const own = { type: "text", text: persona };
			next = mode === "append" ? [...kept, own] : [own, ...kept];
		}
		return provenance.remember(host, next);
	};
}
const apStrip = stripIdentity;
const apRewrite = createTextRewriter();
const apRewriteSections = createSectionRewriter();
const apRewriteContent = createContentRewriter();

function resolveConfigured(state, id) {
	const modes = ["strict", "replace", "append", "off"];
	const override = state?.overrides?.[id] ?? {};
	const hasPersona = typeof override.persona === "string" && override.persona !== "";
	const hasMode = modes.includes(override.mode);
	return {
		persona: hasPersona ? override.persona : state?.persona ?? null,
		mode: hasMode ? override.mode : state?.default?.mode ?? "replace",
		personaFrom: hasPersona ? "override" : "global", modeFrom: hasMode ? "override" : "global",
	};
}
function resolveActivation(state, id, context = {}) {
	const configured = resolveConfigured(state, id);
	const mode = context.mode ?? configured.mode;
	const result = { ...configured, persona: context.persona ?? configured.persona, configuredMode: configured.mode, mode, on: false, source: null, blockedBy: null };
	const stop = reason => ({ ...result, mode: "off", blockedBy: reason });
	if (!state || typeof state !== "object" || Array.isArray(state)) return stop("missing-state");
	if (state.default?.mode === "off") return stop("global-pause");
	if (state.overrides?.[id]?.mode === "off") return stop("harness-off");
	if (Array.isArray(state.disabledHarnesses) && state.disabledHarnesses.includes(id)) return stop("harness-disabled");
	if (context.session === false || context.enabled === false) return stop("session-off");
	if (context.profile && Array.isArray(state.dshProfiles) && !state.dshProfiles.includes(context.profile)) return stop("profile-off");
	if (!["strict", "replace", "append"].includes(mode)) return stop(mode === "off" ? "mode-off" : "invalid-mode");
	const channels = Array.isArray(state.armed?.[id]) ? state.armed[id] : [];
	let source = null;
	if (context.launch === true) source = "explicit-launch";
	else if (context.channel === "install" && channels.includes("install")) source = "resident";
	else if (context.channel === "slash" && channels.includes("slash")) {
		if (context.session === true) source = "session-command";
		else if (state[id + "Auto"] === true) source = "auto";
	}
	return source ? { ...result, on: true, source } : stop("not-enabled");
}
const resolveCfg = resolveConfigured;

function validLaunch(record, state, harness, identity) {
	if (!record || record.version !== 1 || record.harness !== harness || record.token !== identity.token) return false;
	if (!identity.token || record.hostPid !== identity.pid || !Number.isSafeInteger(record.hostPid)) return false;
	if (!Number.isFinite(identity.bornAt) || Math.abs(identity.bornAt - record.startedAt) > 10000) return false;
	if (!Number.isFinite(record.expiresAt) || record.expiresAt < identity.now || record.startedAt > identity.now + 1000) return false;
	if (record.epoch !== (state?.activationEpoch ?? "initial")) return false;
	if (record.harnessEpoch !== (state?.harnessEpochs?.[harness] ?? "initial")) return false;
	return true;
}
function readLaunch(root, state, harness, token = process.env.AGENT_PURGE_LAUNCH) {
	if (!/^[a-f0-9-]{36}$/i.test(token ?? "")) return null;
	try {
		const record = JSON.parse(readFileSync(root + "/runtime/" + token + ".json", "utf8"));
		if (!validLaunch(record, state, harness, { token, pid: process.pid, bornAt: Date.now() - process.uptime() * 1000, now: Date.now() })) return null;
		try { process.kill(record.ownerPid, 0); } catch { return null; }
		return record;
	} catch { return null; }
}
function readState() {
  try {
    const st = JSON.parse(readFileSync(STATE, "utf8"));
    return st && typeof st === "object" && !Array.isArray(st) ? st : null;
  } catch { return null; }
}
function loadPersona(id) {
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id || "") || id === "active") return { id: null, body: "" };
  try {
    const raw = readFileSync(PERSONAS + id + ".md", "utf8").replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");
    return { id, body: raw.trim() };
  } catch { return { id, body: "" }; }
}
export default function agentPurge(api) {
  let forced = null, explicitMode = null, commandEpoch = null;
  let rewrite = createTextRewriter();
  let messageRecords = new Map(), sectionRecords = new Map(), generated = createProvenance(), bridge = null, lastCwd = "";
  let structuredSystemHost = false;
  function cwdOf(event) {
    return String(event?.systemPromptOptions?.cwd ?? process.cwd()).replace(/\\/g, "/");
  }
  function interpolatePersona(text, cwd) {
    if (!text || !text.includes("{{cwd}}")) return text;
    return cwd ? text.split("{{cwd}}").join(cwd) : text.replace(/[ \t]*\{\{cwd\}\}[ \t]*/g, " ").replace(/[ \t]+\n/g, "\n");
  }
  function hasStructuredSections(event) {
    const sections = event?.systemPromptOptions?.sections;
    return HARNESS === "pi" && !!sections && typeof sections === "object" && !Array.isArray(sections);
  }
  function isSectionedSystemMessage(msg) {
    return !!msg?.sections && typeof msg.sections === "object" && !Array.isArray(msg.sections);
  }
  function config() {
    const raw = readState();
    // PI-Desktop 没有独立的“自动应用”开关：沿用 pi 的 piAuto（同一套 state、同一套人设）
    const st = HARNESS === "pi-desktop" && raw && raw["pi-desktopAuto"] === undefined
      ? { ...raw, "pi-desktopAuto": raw.piAuto === true } : raw;
    const launch = readLaunch(HOME, st, HARNESS);
    const epoch = (st?.activationEpoch || "initial") + ":" + (st?.harnessEpochs?.[HARNESS] || "initial");
    if (commandEpoch && commandEpoch !== epoch) { forced = null; explicitMode = null; commandEpoch = null; }
    const c = resolveActivation(st, HARNESS, { channel: "slash", session: forced, launch: !!launch,
      mode: explicitMode || launch?.mode, persona: launch?.persona });
    // CLI 参数已注入时，这个进程的常驻扩展只负责撤销自己以前写的内容。
    if (launch?.writer === "cli") c.on = false;
    const persona = loadPersona(c.persona);
    return { ...c, st, ...persona, on: c.on && !!persona.body, epoch };
  }
  function recordFor(map, msg, index) {
    const key = msg.role + ":" + (msg.id ?? msg.timestamp ?? index);
    if (!map.has(key)) map.set(key, createProvenance());
    while (map.size > 64) map.delete(map.keys().next().value);
    return map.get(key);
  }
  function cleanProjectContext(text) {
    if (typeof text !== "string" || !text.includes("# >>> agent-purge")) return text;
    const cleaned = cleanManaged(text);
    const stripped = cleaned.replace(/<project_instructions[^>]*>\s*<\/project_instructions>/g, "").replace(/\n{3,}/g, "\n\n").trim();
    const inner = stripped.replace(/^<project_context>\s*/, "").replace(/\s*<\/project_context>$/, "").trim();
    if (!inner || inner === "Project-specific instructions and guidelines:") return "";
    return stripped;
  }
  function isPiDefaultDocs(text) {
    if (typeof text !== "string") return false;
    return stripPiDocs(text).trim() === "";
  }
  function rewritePiSections(sections, persona, mode) {
    const out = {};
    if (mode === "strict") {
      out.preamble = persona;
      return out;
    }
    if (mode === "replace") {
      const keptPreamble = typeof sections.preamble === "string" ? stripIdentity(sections.preamble) : "";
      out.preamble = keptPreamble ? persona + "\n\n" + keptPreamble : persona;
      for (const [name, value] of Object.entries(sections)) {
        if (name === "preamble") continue;
        if (value === null) { out[name] = null; continue; }
        if (typeof value !== "string") { out[name] = value; continue; }
        if (name === "docs" && isPiDefaultDocs(value)) continue;
        const nextVal = name === "project_context" ? cleanProjectContext(value)
          : (name === "docs" ? stripPiDocs(value) : value);
        if (nextVal) out[name] = nextVal;
      }
      return out;
    }
    if (mode === "append") {
      for (const [name, value] of Object.entries(sections)) {
        if (value === null) { out[name] = null; continue; }
        if (typeof value !== "string") { out[name] = value; continue; }
        const nextVal = name === "project_context" ? cleanProjectContext(value) : value;
        if (nextVal) out[name] = nextVal;
      }
      out["agent-purge"] = persona;
      return out;
    }
    // off: 若宿主保留了常驻 AGENTS.md 托管块，仅在未开启时清理它
    for (const [name, value] of Object.entries(sections)) {
      if (value === null) { out[name] = null; continue; }
      if (typeof value === "string" && name === "project_context" && value.includes("# >>> agent-purge")) {
        const cleaned = cleanProjectContext(value);
        if (cleaned) out[name] = cleaned;
        continue;
      }
      out[name] = value;
    }
    return out;
  }
  function rewritePiDeltaSections(sections, mode) {
    if (mode === "strict") return {};
    const patched = {};
    for (const [name, value] of Object.entries(sections)) {
      if (name === "docs" && mode === "replace" && isPiDefaultDocs(value)) continue;
      if (name === "project_context" && typeof value === "string" && value.includes("# >>> agent-purge")) {
        const cleaned = cleanProjectContext(value);
        patched[name] = cleaned || null;
        continue;
      }
      patched[name] = value;
    }
    return patched;
  }
  api.on("session_start", async () => {
    forced = null; explicitMode = null; commandEpoch = null;
    rewrite = createTextRewriter(); messageRecords = new Map(); sectionRecords = new Map(); generated = createProvenance(); bridge = null;
    structuredSystemHost = false;
  });
  api.on("before_agent_start", async event => {
    const c = config();
    const cwd = cwdOf(event);
    lastCwd = cwd;
    // Pi 1.8+ 暴露可变的 systemPromptOptions.sections：若在 before_agent_start 返回 { systemPrompt }，
    // Pi 会置 forceSystemPrompt 并丢弃后续扩展写入的 sections（magic_context、ponytail、mcp_servers 等）。
    // 因此在 Pi 结构化宿主上不在 before_agent_start 强行覆盖整份提示词，改由 context_with_system
    // 直接基于最终完整的 msg.sections 做精准改写（保留所有扩展 section，且仍支持热切与 off 还原）。
    if (hasStructuredSections(event)) {
      structuredSystemHost = true;
      bridge = null;
      return;
    }
    const persona = c.on ? interpolatePersona(c.body, cwd) : "";
    const input = Array.isArray(event.systemPrompt) ? event.systemPrompt : [event.systemPrompt ?? ""];
    const restored = rewrite(input, "", "off");
    let next = rewrite(input, persona, c.on ? c.mode : "off");
    if (!c.on) {
      const list = Array.isArray(next) ? next : [next];
      next = list.map(t => typeof t === "string" && t.includes("# >>> agent-purge") ? cleanManaged(t) : t);
    }
    const finalPrompt = HARNESS === "omp" ? next : (Array.isArray(next) ? next : [next]).join("\n\n");
    if (c.on) bridge = { before: restored.join("\n\n"), after: (Array.isArray(next) ? next : [next]).join("\n\n") };
    // PI-Desktop 0.21 把 before_agent_start 的返回值按「会话中途 system 补丁」下发：认补丁的模型换，
    // 不认的（实测 mercury-3）看不到变化。forceSystemPrompt 是上游 pi 的整份替换字段（PI-Desktop
    // 规范未列出，但适配器透传），写上它结果与模型无关；两条都保留，透传失效时仍走返回值那条。
    // 必须赶在下面的「无变化就 return」之前处理，否则关闭时撤不掉上一轮写进去的强制提示词。
    if (HARNESS === "pi-desktop" && event?.systemPromptOptions) {
      if (c.on) event.systemPromptOptions.forceSystemPrompt = finalPrompt;
      else delete event.systemPromptOptions.forceSystemPrompt;
    }
    if (!c.on && event?.systemPromptOptions && finalPrompt === event.systemPrompt) return;
    return { systemPrompt: finalPrompt };
  });
  if (HARNESS === "pi") {
    try {
      api.on("context_with_system", async event => {
        if (!Array.isArray(event.messages)) return;
        const c = config(), messages = event.messages;
        const persona = c.on ? interpolatePersona(c.body, lastCwd || cwdOf({})) : "";
        // 只有完整匹配本会话生成消息的来源记录才删除，宿主/用户同名标签不参与清洗。
        for (let i = messages.length - 1; i >= 0; i--) if (generated.restore(messages[i]) === null) messages.splice(i, 1);
        let seenLeadingSystem = false;
        for (let i = 0; i < messages.length; i++) {
          const msg = messages[i];
          if (msg.role !== "system" && msg.role !== "user") continue;
          const roleIndex = messages.slice(0, i).filter(m => m.role === msg.role).length;
          if (msg.role === "system" && (isSectionedSystemMessage(msg) || structuredSystemHost)) {
            const isLeading = !seenLeadingSystem;
            seenLeadingSystem = true;
            if (isSectionedSystemMessage(msg)) {
              const secProv = recordFor(sectionRecords, msg, roleIndex);
              const hostSections = secProv.restore(msg.sections);
              const nextSections = isLeading
                ? rewritePiSections(hostSections, persona, c.on ? c.mode : "off")
                : rewritePiDeltaSections(hostSections, c.on ? c.mode : "off");
              msg.sections = secProv.remember(hostSections, nextSections);
            }
            if (typeof msg.content === "string" && msg.content.length > 0) {
              const provenance = recordFor(messageRecords, msg, roleIndex);
              const host = provenance.restore(msg.content);
              const next = c.on && c.mode === "strict" ? (isLeading && !isSectionedSystemMessage(msg) ? persona : "")
                : (!c.on && host.includes("# >>> agent-purge") ? cleanManaged(host) : host);
              msg.content = provenance.remember(host, next);
            } else if (!isSectionedSystemMessage(msg) && isLeading && c.on) {
              const provenance = recordFor(messageRecords, msg, roleIndex);
              const host = provenance.restore(msg.content);
              const next = typeof host === "string" ? rewriteTexts([host], persona, c.mode).join("\n\n") : createContentRewriter()(host, persona, c.mode);
              msg.content = provenance.remember(host, next);
            }
            continue;
          }
          const provenance = recordFor(messageRecords, msg, roleIndex);
          let host = provenance.restore(msg.content);
          if (msg.role === "system" && bridge) {
            if (host === bridge.after) host = bridge.before;
            else if (Array.isArray(host)) host = host.map(b => b?.text === bridge.after ? { ...b, text: bridge.before } : b);
          }
          let next = host;
          if (msg.role === "system") {
            if (c.on) {
              next = typeof host === "string" ? rewriteTexts([host], persona, c.mode).join("\n\n") : createContentRewriter()(host, persona, c.mode);
            } else if (typeof host === "string" && host.includes("# >>> agent-purge")) {
              next = cleanManaged(host);
            }
          }
          msg.content = provenance.remember(host, next);
        }
        if (c.on && !messages.some(m => m.role === "system")) {
          const own = { role: "system", content: persona };
          generated.remember(null, own); messages.unshift(own);
        }
        if (c.on && c.st.piUserLayer) {
          const index = messages.findLastIndex(m => m.role === "user");
          if (index >= 0) {
            const msg = messages[index], provenance = recordFor(messageRecords, msg, messages.slice(0, index).filter(m => m.role === msg.role).length);
            const host = provenance.restore(msg.content);
            const prefix = "<agent-purge>\n" + persona + "\n</agent-purge>\n\n";
            const next = typeof host === "string" ? prefix + host : [{ type: "text", text: prefix }, ...(Array.isArray(host) ? host : [])];
            msg.content = provenance.remember(host, next);
          }
        }
      });
    } catch { /* 旧宿主只支持 before_agent_start */ }
  }
  api.registerCommand("purge", {
    description: "会话开关、人设与模式（跟随 agent-purge 配置）",
    getArgumentCompletions: prefix => ["on", "off", "always", "status", "reload", "mode"].filter(v => v.startsWith(prefix)).map(value => ({ value, label: value })),
    handler: async (args, ctx) => {
      const [cmd = "", want] = String(args).trim().split(/\s+/);
      const tell = (text, level = "info") => ctx.ui.notify(text, level);
      const c = config();
      const summary = "状态: " + (c.on ? "开启" : "关闭") + "\n模式: " + c.mode + "\n人设: " + (c.id || "未设置") + "\n启用来源: " + (c.source || c.blockedBy || "无") + "\n配置: " + STATE;
      if (cmd === "status") return tell(summary);
      if (cmd === "reload") return tell("已重读最新配置与人设（每轮自动热读，无需重启）\n" + summary);
      if (cmd === "off" || (!cmd && c.on)) { forced = false; commandEpoch = c.epoch; return tell("本会话已关闭；下一轮撤销有来源记录的内容"); }
      if (cmd === "on" || !cmd) {
        const activation = resolveActivation(c.st, HARNESS, { channel: "slash", session: true });
        if (!activation.on) return tell("当前未启用: " + activation.blockedBy, "error");
        if (!c.body) return tell("没有可用人设", "error");
        forced = true; commandEpoch = c.epoch;
        return tell("本会话已开启，下一轮读取当前人设");
      }
      if (cmd === "mode") {
        if (!["strict", "replace", "append"].includes(want)) return tell("用法: /purge mode strict|replace|append", "error");
        explicitMode = want; commandEpoch = c.epoch;
        return tell("本会话模式 → " + want + "；暂停和执行器停用仍优先");
      }
      if (cmd === "always") {
        if (!["on", "off"].includes(want)) return tell("用法: /purge always on|off", "error");
        try {
          withControlLock(HOME, () => {
            const st = readState(); if (!st) throw new Error("配置缺失或损坏");
            atomicControlJSON(STATE, { ...st, [AUTO]: want === "on" });
          });
          return tell("裸启动自动应用 → " + want + "；通道选择和暂停保持不变");
        } catch (e) { return tell(e.message, "error"); }
      }
      tell("用法: /purge [on|off|status|reload|mode strict|replace|append|always on|off]", "error");
    },
  });
}
