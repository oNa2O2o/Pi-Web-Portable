// The sidebar's own UI state for sessions and projects: which session families
// are pinned or archived, which projects are pinned, the order of the project
// groups, the names the user gave projects, and when sessions were last read
// (each browser's unread markers clear against it). It is pi-web's state,
// never written into a session's `.jsonl`, so the pi CLI does not see it. The
// server keeps it in `pi-web-session-state.json` in the agent dir
// (`lib/session-ui-state.ts`); this module holds the types and the pure rules
// both sides apply, so the client can apply a change optimistically exactly as
// the server will. Client-safe: no Node imports.

export const SESSION_UI_STATE_VERSION = 1;
/** The session ids pi writes (UUIDs); same as `lib/session-reader.ts`. */
export const SESSION_ID_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
export const MAX_SESSION_UI_IDS_PER_REQUEST = 500;
/** Longest projectKey or project root a request or the file may carry. */
const MAX_PROJECT_STRING_LENGTH = 4096;
/** Most projectKeys `projectOrder` holds. */
export const MAX_PROJECT_ORDER_KEYS = 1000;
/**
 * Most UTF-8 bytes `projectOrder` takes as JSON. Keys may be 4096 characters,
 * a CJK character is 3 bytes and a Windows `\` doubles in JSON: the count
 * alone would let the list outgrow the file's own size limit, and a file over
 * it can no longer be read or written (pins and archive included).
 */
export const PROJECT_ORDER_MAX_BYTES = 256 * 1024;
/** Most characters (code points) a project's display name may have. */
export const MAX_PROJECT_NAME_LENGTH = 80;
/** Most display names `projectNames` holds. */
export const MAX_PROJECT_NAMES = 1000;
/** Most UTF-8 bytes `projectNames` takes as JSON: its keys are projectKeys, as long as the order's. */
export const PROJECT_NAMES_MAX_BYTES = 256 * 1024;
/**
 * Most sessions `readAt` holds; the oldest reads go first. A read only matters
 * against a marker set after an earlier read, so old ones are cheap to lose.
 */
export const MAX_READ_AT_ENTRIES = 2000;

/** Epoch ms, keyed by the FAMILY ROOT session id. */
export interface SessionUiFamilyState { pinnedAt?: number; archivedAt?: number }
/** Keyed by projectKey (`workspaceKeyOf`). */
export interface SessionUiProjectState { pinnedAt: number; root: string }
export interface SessionUiState {
  version: 1;
  /** Monotonic, bumped by the server on every changing write. */
  revision: number;
  sessions: Record<string, SessionUiFamilyState>;
  projects: Record<string, SessionUiProjectState>;
  /**
   * projectKeys of the sidebar's groups, top first, pinned and other projects
   * in one list (each band keeps the relative order of its own keys). Keys of
   * projects no longer shown stay, so a project that comes back takes its old
   * place. Absent while empty.
   */
  projectOrder?: string[];
  /**
   * Display names by projectKey, shown instead of the folder name (the group
   * menu's Rename…). Only a label: the root, the key and the sessions stay as
   * they are. Absent while empty.
   */
  projectNames?: Record<string, string>;
  /**
   * User-made session folders ("分组") inside a project group, by folder id.
   * Absent while empty.
   */
  folders?: Record<string, SessionUiFolderState>;
  /** Family root id → folder id. Entries whose folder is gone are dropped. Absent while empty. */
  folderOf?: Record<string, string>;
  /**
   * Family root id → manual sort key, set by dragging a session. Families in a
   * group or folder sort by this key, newest first, else by their last
   * activity time (ms), so a dragged session keeps its place. Absent while empty.
   */
  sessionRanks?: Record<string, number>;
  /**
   * When the session was last seen by someone actually looking at a page
   * (the server's epoch ms, keyed by session id; `lib/unread-markers.ts`).
   * Each browser keeps its own unread markers; a read here clears the ones
   * set before it, in every browser. Absent while empty.
   */
  readAt?: Record<string, number>;
}
/**
 * One session folder: the project it lives in, its name, when it was made,
 * an optional manual sort key (`rank`, ms timestamp scale, larger is higher)
 * with when that drag happened (`rankedAt`, so newer member activity can still
 * lift the folder back to the top), and when it was archived (hidden while
 * none of its sessions shows).
 */
export interface SessionUiFolderState { projectKey: string; name: string; createdAt: number; rank?: number; rankedAt?: number; archivedAt?: number }

/** Legacy integer folder ranks (0, 1, 2...) were small indices, not epoch ms timestamps. */
export const FOLDER_TIMESTAMP_RANK_MIN = 1e11;

/**
 * `projectKey`'s folders (archived ones included) in newest-first order:
 * timestamp-scale dragged `rank` (or `createdAt`), newest first.
 */
export function sortedFolderEntries(
  folders: Readonly<Record<string, SessionUiFolderState>>,
  projectKey: string,
): [string, SessionUiFolderState][] {
  const effectiveKey = (folder: SessionUiFolderState): number => {
    if (folder.rank !== undefined && (folder.rankedAt !== undefined || folder.rank >= FOLDER_TIMESTAMP_RANK_MIN)) {
      return folder.rank;
    }
    return folder.createdAt;
  };
  return Object.entries(folders)
    .filter(([, folder]) => folder.projectKey === projectKey)
    .sort(([aId, a], [bId, b]) => {
      const byKey = effectiveKey(b) - effectiveKey(a);
      return byKey || (aId < bId ? -1 : aId > bId ? 1 : 0);
    });
}
/** Most folders the state holds. */
export const MAX_SESSION_FOLDERS = 500;
/** Most family → folder assignments the state holds. */
export const MAX_SESSION_FOLDER_MEMBERS = 20000;
/** Where a moved project goes, next to its anchor. */
export type ProjectMovePosition = "before" | "after";
/** One family's flags before a change, for undo; null = absent. */
export interface SessionUiFlagsSnapshot { id: string; pinnedAt: number | null; archivedAt: number | null }

export type SessionUiStateRequest =
  | { action: "set"; ids: string[]; pinned: boolean }
  | { action: "set"; ids: string[]; archived: boolean }
  /** Undo: writes back exact prior values (null = absent). */
  | { action: "restore"; entries: SessionUiFlagsSnapshot[] }
  | { action: "pin-project"; projectKey: string; root: string; pinned: boolean }
  /** New projects, top first: the ones `projectOrder` lacks go in front of it. Never pushes a key out. */
  | { action: "add-projects"; keys: string[] }
  /**
   * A drag or Move up/down: `projectKey` goes right before or after
   * `anchorKey`. `add` (the moved project's band's unsaved keys, top first) is
   * added first, so the move lands where the user saw it.
   */
  | { action: "move-project"; projectKey: string; anchorKey: string; position: ProjectMovePosition; add: string[] }
  /** A new folder in `projectKey`; `ids` (optional) are moved into it. The client picks the id. */
  | { action: "create-folder"; id: string; projectKey: string; name: string; ids: string[] }
  | { action: "rename-folder"; id: string; name: string }
  /** Removes a folder; its sessions go back to the project's ungrouped list. */
  | { action: "delete-folder"; id: string }
  /**
   * A drag: folder `id` goes right before or after `anchorId` of the same project
   * (or to an explicit timestamp-scale `rank` when interleaved with sessions).
   */
  | { action: "move-folder"; id: string; anchorId?: string; position?: ProjectMovePosition; rank?: number }
  /** Archives a folder (its sessions are archived with "set") or brings it back. */
  | { action: "archive-folder"; id: string; archived: boolean }
  /** Puts families into a folder, or out of any folder with null. */
  | { action: "move-to-folder"; ids: string[]; folderId: string | null }
  /** A drag: into `folderId` (null: out of folders), with new sort keys when placed between rows. */
  | { action: "place-sessions"; ids: string[]; folderId: string | null; ranks?: number[] }
  /** A project's display name; null (or an empty name) removes it, and the folder name shows again. */
  | { action: "rename-project"; projectKey: string; name: string | null }
  /** Someone looking at a page has seen these sessions: their `readAt` becomes the time of the request. */
  | { action: "read"; ids: string[] };

export interface SessionUiStateResponse { state: SessionUiState }

/** Why `POST /api/sessions/ui-state` refused; `error` is English diagnostic text. "full": no room for another project name. */
export type SessionUiStateRefusalReason = "request-denied" | "content-type" | "invalid-request" | "full" | "locked" | "internal";
export interface SessionUiStateErrorResponse { error: string; reason: SessionUiStateRefusalReason }

const hasOwn = (record: object, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Epoch ms as the file and requests carry them. */
function isTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isSessionId(value: unknown): value is string {
  return typeof value === "string" && SESSION_ID_PATTERN.test(value);
}

/** `__proto__` would set the record's prototype instead of adding a key. */
function isProjectString(value: unknown): value is string {
  return typeof value === "string"
    && value.length > 0
    && value.length <= MAX_PROJECT_STRING_LENGTH
    && value !== "__proto__";
}

// C0 and C1 controls (tab and line breaks among them) and the Unicode line
// and paragraph separators: a display name is one line of text.
const NOT_ONE_LINE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/**
 * A project display name as it is stored: trimmed, one line, at most
 * MAX_PROJECT_NAME_LENGTH characters. Null for none (null, or nothing but
 * spaces): the folder name shows. Undefined when `value` is no name, which a
 * request is refused for and the file drops.
 */
export function projectDisplayName(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  if (!name) return null;
  if (NOT_ONE_LINE.test(name) || [...name].length > MAX_PROJECT_NAME_LENGTH) return undefined;
  return name;
}

/** The display name `state` holds for `projectKey`, if any. */
export function storedProjectName(state: SessionUiState, projectKey: string): string | undefined {
  const names = state.projectNames;
  return names && hasOwn(names, projectKey) ? names[projectKey] : undefined;
}

const utf8 = new TextEncoder();

/** What one key adds to `projectOrder` as JSON: the quoted, escaped key and its comma. */
function orderEntryBytes(key: string): number {
  return utf8.encode(JSON.stringify(key)).length + 1;
}

/** `projectOrder` as JSON: its brackets and entries, one comma fewer than entries. */
function orderBytes(order: readonly string[]): number {
  let bytes = 1;
  for (const key of order) bytes += orderEntryBytes(key);
  return bytes;
}

function orderFits(count: number, bytes: number): boolean {
  return count <= MAX_PROJECT_ORDER_KEYS && bytes <= PROJECT_ORDER_MAX_BYTES;
}

/** The first of `keys` that fit both limits; a key too long for the bytes left is skipped. */
function fitProjectOrder(keys: readonly string[]): string[] {
  const kept: string[] = [];
  let bytes = 1;
  for (const key of keys) {
    if (kept.length >= MAX_PROJECT_ORDER_KEYS) break;
    const size = orderEntryBytes(key);
    if (bytes + size > PROJECT_ORDER_MAX_BYTES) continue;
    kept.push(key);
    bytes += size;
  }
  return kept;
}

/** What one name adds to `projectNames` as JSON: the quoted key, its colon, the quoted name and a comma. */
function nameEntryBytes(key: string, name: string): number {
  return utf8.encode(JSON.stringify(key)).length + utf8.encode(JSON.stringify(name)).length + 2;
}

/** `projectNames` as JSON: its braces and entries, one comma fewer than entries. */
function namesBytes(names: Record<string, string>): number {
  let bytes = 1;
  for (const [key, name] of Object.entries(names)) bytes += nameEntryBytes(key, name);
  return bytes;
}

function namesFit(count: number, bytes: number): boolean {
  return count <= MAX_PROJECT_NAMES && bytes <= PROJECT_NAMES_MAX_BYTES;
}

export function emptySessionUiState(): SessionUiState {
  return { version: SESSION_UI_STATE_VERSION, revision: 0, sessions: {}, projects: {} };
}

function normalizeFamily(value: unknown): SessionUiFamilyState | null {
  if (!isPlainObject(value)) return null;
  const family: SessionUiFamilyState = {};
  if (isTimestamp(value.pinnedAt)) family.pinnedAt = value.pinnedAt;
  if (isTimestamp(value.archivedAt)) family.archivedAt = value.archivedAt;
  return family.pinnedAt === undefined && family.archivedAt === undefined ? null : family;
}

function normalizeProject(value: unknown): SessionUiProjectState | null {
  if (!isPlainObject(value) || !isTimestamp(value.pinnedAt) || !isProjectString(value.root)) return null;
  return { pinnedAt: value.pinnedAt, root: value.root };
}

/** Tolerant: returns a clean state from unknown JSON, dropping malformed entries; null if the root shape is unusable. */
export function normalizeSessionUiState(value: unknown): SessionUiState | null {
  if (!isPlainObject(value)) return null;
  // Another version may mean other rules; it is not read as this one.
  if (value.version !== undefined && value.version !== SESSION_UI_STATE_VERSION) return null;
  if (value.sessions !== undefined && !isPlainObject(value.sessions)) return null;
  if (value.projects !== undefined && !isPlainObject(value.projects)) return null;
  const state = emptySessionUiState();
  const revision = value.revision;
  if (typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0) state.revision = revision;
  for (const [id, entry] of Object.entries(value.sessions ?? {})) {
    if (!isSessionId(id)) continue;
    const family = normalizeFamily(entry);
    if (family) state.sessions[id] = family;
  }
  for (const [key, entry] of Object.entries(value.projects ?? {})) {
    if (!isProjectString(key)) continue;
    const project = normalizeProject(entry);
    if (project) state.projects[key] = project;
  }
  // Anything but an array reads as no order: it is cheap to rebuild, and no
  // reason to set pins and archive aside with a file taken for corrupt.
  if (Array.isArray(value.projectOrder)) {
    const seen = new Set<string>();
    const keys = value.projectOrder.filter((key): key is string => {
      if (!isProjectString(key) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const order = fitProjectOrder(keys);
    if (order.length > 0) state.projectOrder = order;
  }
  // Like the order: anything but an object reads as no names, and the first
  // ones that fit both limits are kept.
  if (isPlainObject(value.projectNames)) {
    const names: Record<string, string> = {};
    let count = 0;
    let bytes = 1;
    for (const [key, entry] of Object.entries(value.projectNames)) {
      const name = projectDisplayName(entry);
      if (!isProjectString(key) || typeof name !== "string") continue;
      const size = nameEntryBytes(key, name);
      if (!namesFit(count + 1, bytes + size)) continue;
      names[key] = name;
      count++;
      bytes += size;
    }
    if (count > 0) state.projectNames = names;
  }
  if (isPlainObject(value.folders)) {
    const folders: Record<string, SessionUiFolderState> = {};
    let count = 0;
    for (const [id, entry] of Object.entries(value.folders)) {
      if (count >= MAX_SESSION_FOLDERS) break;
      if (!isSessionId(id) || !isPlainObject(entry)) continue;
      const name = projectDisplayName(entry.name);
      if (!isProjectString(entry.projectKey) || typeof name !== "string" || !isTimestamp(entry.createdAt)) continue;
      const folder: SessionUiFolderState = { projectKey: entry.projectKey, name, createdAt: entry.createdAt };
      if (typeof entry.rank === "number" && Number.isFinite(entry.rank)) folder.rank = entry.rank;
      if (isTimestamp(entry.rankedAt)) folder.rankedAt = entry.rankedAt;
      if (isTimestamp(entry.archivedAt)) folder.archivedAt = entry.archivedAt;
      folders[id] = folder;
      count++;
    }
    if (count > 0) {
      state.folders = folders;
      if (isPlainObject(value.folderOf)) {
        const folderOf: Record<string, string> = {};
        let members = 0;
        for (const [id, folderId] of Object.entries(value.folderOf)) {
          if (members >= MAX_SESSION_FOLDER_MEMBERS) break;
          if (!isSessionId(id) || typeof folderId !== "string" || !hasOwn(folders, folderId)) continue;
          folderOf[id] = folderId;
          members++;
        }
        if (members > 0) state.folderOf = folderOf;
      }
    }
  }
  if (isPlainObject(value.sessionRanks)) {
    const ranks: Record<string, number> = {};
    let count = 0;
    for (const [id, rank] of Object.entries(value.sessionRanks)) {
      if (count >= MAX_SESSION_FOLDER_MEMBERS) break;
      if (!isSessionId(id) || typeof rank !== "number" || !Number.isFinite(rank)) continue;
      ranks[id] = rank;
      count++;
    }
    if (count > 0) state.sessionRanks = ranks;
  }
  // Like the order: anything but an object reads as no reads.
  if (isPlainObject(value.readAt)) {
    const reads: Record<string, number> = {};
    for (const [id, at] of Object.entries(value.readAt)) {
      if (isSessionId(id) && isTimestamp(at)) reads[id] = at;
    }
    const capped = capReadAt(reads);
    if (Object.keys(capped).length > 0) state.readAt = capped;
  }
  return state;
}

/** A folder's name: like a project's display name, but never empty. */
export function folderDisplayName(value: unknown): string | undefined {
  const name = projectDisplayName(value);
  return typeof name === "string" ? name : undefined;
}

/** `reads` with at most MAX_READ_AT_ENTRIES entries, the newest kept. */
function capReadAt(reads: Record<string, number>): Record<string, number> {
  const entries = Object.entries(reads);
  if (entries.length <= MAX_READ_AT_ENTRIES) return reads;
  entries.sort((a, b) => b[1] - a[1]);
  return Object.fromEntries(entries.slice(0, MAX_READ_AT_ENTRIES));
}

type ParseResult = { ok: true; request: SessionUiStateRequest } | { ok: false; error: string };

function parseIds(value: unknown): { ok: true; ids: string[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length === 0) return { ok: false, error: "ids must be a non-empty array" };
  if (value.length > MAX_SESSION_UI_IDS_PER_REQUEST) {
    return { ok: false, error: `ids may hold at most ${MAX_SESSION_UI_IDS_PER_REQUEST} session ids` };
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const id of value) {
    if (!isSessionId(id)) return { ok: false, error: "ids must be session ids" };
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return { ok: true, ids };
}

function parseSnapshotValue(value: unknown): number | null | undefined {
  if (value === null) return null;
  return isTimestamp(value) ? value : undefined;
}

/** A list of projectKeys: at most MAX_SESSION_UI_IDS_PER_REQUEST, each a project string, deduped keeping the first. */
function parseProjectKeys(value: unknown, name: string, allowEmpty: boolean): { ok: true; keys: string[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) {
    return { ok: false, error: `${name} must be ${allowEmpty ? "an" : "a non-empty"} array` };
  }
  if (value.length > MAX_SESSION_UI_IDS_PER_REQUEST) {
    return { ok: false, error: `${name} may hold at most ${MAX_SESSION_UI_IDS_PER_REQUEST} projectKeys` };
  }
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const key of value) {
    if (!isProjectString(key)) {
      return { ok: false, error: `${name} must hold non-empty strings of at most ${MAX_PROJECT_STRING_LENGTH} characters` };
    }
    if (seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return { ok: true, keys };
}

/** Validates an untrusted body. ids: non-empty, unique after dedupe, each matches SESSION_ID_PATTERN, at most MAX_SESSION_UI_IDS_PER_REQUEST. projectKey/root/anchorKey and every key of keys/add: non-empty strings <= 4096 chars, at most MAX_SESSION_UI_IDS_PER_REQUEST of them. name: null or a string projectDisplayName() takes, stored as it returns it. */
export function parseSessionUiStateRequest(body: unknown): ParseResult {
  if (!isPlainObject(body)) return { ok: false, error: "Expected a JSON object" };
  switch (body.action) {
    case "set": {
      const hasPinned = hasOwn(body, "pinned");
      if (hasPinned === hasOwn(body, "archived")) return { ok: false, error: "Send exactly one of pinned or archived" };
      const value = hasPinned ? body.pinned : body.archived;
      if (typeof value !== "boolean") return { ok: false, error: `${hasPinned ? "pinned" : "archived"} must be a boolean` };
      const ids = parseIds(body.ids);
      if (!ids.ok) return ids;
      return {
        ok: true,
        request: hasPinned
          ? { action: "set", ids: ids.ids, pinned: value }
          : { action: "set", ids: ids.ids, archived: value },
      };
    }
    case "restore": {
      const raw = body.entries;
      if (!Array.isArray(raw)) return { ok: false, error: "entries must be an array" };
      if (raw.length > MAX_SESSION_UI_IDS_PER_REQUEST) {
        return { ok: false, error: `entries may hold at most ${MAX_SESSION_UI_IDS_PER_REQUEST} sessions` };
      }
      const entries: SessionUiFlagsSnapshot[] = [];
      const seen = new Set<string>();
      for (const entry of raw) {
        if (!isPlainObject(entry) || !isSessionId(entry.id)) return { ok: false, error: "Each entry needs a session id" };
        // Two prior values for one family would leave which one wins to chance.
        if (seen.has(entry.id)) return { ok: false, error: "entries must name each session once" };
        seen.add(entry.id);
        const pinnedAt = parseSnapshotValue(entry.pinnedAt);
        const archivedAt = parseSnapshotValue(entry.archivedAt);
        if (pinnedAt === undefined || archivedAt === undefined) {
          return { ok: false, error: "pinnedAt and archivedAt must be timestamps or null" };
        }
        entries.push({ id: entry.id, pinnedAt, archivedAt });
      }
      return { ok: true, request: { action: "restore", entries } };
    }
    case "pin-project": {
      if (!isProjectString(body.projectKey)) {
        return { ok: false, error: `projectKey must be a non-empty string of at most ${MAX_PROJECT_STRING_LENGTH} characters` };
      }
      if (!isProjectString(body.root)) {
        return { ok: false, error: `root must be a non-empty string of at most ${MAX_PROJECT_STRING_LENGTH} characters` };
      }
      if (typeof body.pinned !== "boolean") return { ok: false, error: "pinned must be a boolean" };
      return { ok: true, request: { action: "pin-project", projectKey: body.projectKey, root: body.root, pinned: body.pinned } };
    }
    case "add-projects": {
      const keys = parseProjectKeys(body.keys, "keys", false);
      if (!keys.ok) return keys;
      return { ok: true, request: { action: "add-projects", keys: keys.keys } };
    }
    case "move-project": {
      const { projectKey, anchorKey, position } = body;
      if (!isProjectString(projectKey) || !isProjectString(anchorKey)) {
        return { ok: false, error: `projectKey and anchorKey must be non-empty strings of at most ${MAX_PROJECT_STRING_LENGTH} characters` };
      }
      if (projectKey === anchorKey) return { ok: false, error: "projectKey and anchorKey must differ" };
      if (position !== "before" && position !== "after") return { ok: false, error: "position must be \"before\" or \"after\"" };
      const add = body.add === undefined ? { ok: true as const, keys: [] } : parseProjectKeys(body.add, "add", true);
      if (!add.ok) return add;
      return { ok: true, request: { action: "move-project", projectKey, anchorKey, position, add: add.keys } };
    }
    case "rename-project": {
      if (!isProjectString(body.projectKey)) {
        return { ok: false, error: `projectKey must be a non-empty string of at most ${MAX_PROJECT_STRING_LENGTH} characters` };
      }
      const name = projectDisplayName(body.name);
      if (name === undefined) {
        return { ok: false, error: `name must be null or one line of at most ${MAX_PROJECT_NAME_LENGTH} characters` };
      }
      return { ok: true, request: { action: "rename-project", projectKey: body.projectKey, name } };
    }
    case "create-folder": {
      if (!isSessionId(body.id)) return { ok: false, error: "id must be a folder id" };
      if (!isProjectString(body.projectKey)) {
        return { ok: false, error: `projectKey must be a non-empty string of at most ${MAX_PROJECT_STRING_LENGTH} characters` };
      }
      const name = folderDisplayName(body.name);
      if (name === undefined) return { ok: false, error: `name must be one line of 1 to ${MAX_PROJECT_NAME_LENGTH} characters` };
      let ids: string[] = [];
      if (body.ids !== undefined && !(Array.isArray(body.ids) && body.ids.length === 0)) {
        const parsed = parseIds(body.ids);
        if (!parsed.ok) return parsed;
        ids = parsed.ids;
      }
      return { ok: true, request: { action: "create-folder", id: body.id, projectKey: body.projectKey, name, ids } };
    }
    case "rename-folder": {
      if (!isSessionId(body.id)) return { ok: false, error: "id must be a folder id" };
      const name = folderDisplayName(body.name);
      if (name === undefined) return { ok: false, error: `name must be one line of 1 to ${MAX_PROJECT_NAME_LENGTH} characters` };
      return { ok: true, request: { action: "rename-folder", id: body.id, name } };
    }
    case "delete-folder": {
      if (!isSessionId(body.id)) return { ok: false, error: "id must be a folder id" };
      return { ok: true, request: { action: "delete-folder", id: body.id } };
    }
    case "move-folder": {
      if (!isSessionId(body.id)) return { ok: false, error: "id must be a folder id" };
      if (body.rank !== undefined) {
        if (typeof body.rank !== "number" || !Number.isFinite(body.rank)) {
          return { ok: false, error: "rank must be a finite number" };
        }
        return { ok: true, request: { action: "move-folder", id: body.id, rank: body.rank } };
      }
      if (!isSessionId(body.anchorId)) return { ok: false, error: "id and anchorId must be folder ids" };
      if (body.id === body.anchorId) return { ok: false, error: "id and anchorId must differ" };
      if (body.position !== "before" && body.position !== "after") return { ok: false, error: "position must be \"before\" or \"after\"" };
      return { ok: true, request: { action: "move-folder", id: body.id, anchorId: body.anchorId, position: body.position } };
    }
    case "archive-folder": {
      if (!isSessionId(body.id)) return { ok: false, error: "id must be a folder id" };
      if (typeof body.archived !== "boolean") return { ok: false, error: "archived must be a boolean" };
      return { ok: true, request: { action: "archive-folder", id: body.id, archived: body.archived } };
    }
    case "move-to-folder": {
      const ids = parseIds(body.ids);
      if (!ids.ok) return ids;
      if (body.folderId !== null && !isSessionId(body.folderId)) return { ok: false, error: "folderId must be a folder id or null" };
      return { ok: true, request: { action: "move-to-folder", ids: ids.ids, folderId: body.folderId as string | null } };
    }
    case "place-sessions": {
      const ids = parseIds(body.ids);
      if (!ids.ok) return ids;
      if (body.folderId !== null && !isSessionId(body.folderId)) return { ok: false, error: "folderId must be a folder id or null" };
      let ranks: number[] | undefined;
      if (body.ranks !== undefined) {
        if (!Array.isArray(body.ranks) || body.ranks.length !== ids.ids.length
          || !body.ranks.every((rank) => typeof rank === "number" && Number.isFinite(rank))) {
          return { ok: false, error: "ranks must be one finite number per id" };
        }
        ranks = body.ranks as number[];
      }
      return { ok: true, request: { action: "place-sessions", ids: ids.ids, folderId: body.folderId as string | null, ...(ranks ? { ranks } : {}) } };
    }
    case "read": {
      const ids = parseIds(body.ids);
      if (!ids.ok) return ids;
      return { ok: true, request: { action: "read", ids: ids.ids } };
    }
    default:
      return { ok: false, error: "action must be \"set\", \"restore\", \"pin-project\", \"add-projects\", \"move-project\", \"rename-project\", \"create-folder\", \"rename-folder\", \"delete-folder\", \"move-folder\", \"archive-folder\", \"move-to-folder\", \"place-sessions\" or \"read\"" };
  }
}

function sameFamily(a: SessionUiFamilyState | undefined, b: SessionUiFamilyState): boolean {
  return a?.pinnedAt === b.pinnedAt && a?.archivedAt === b.archivedAt;
}

/** Stores `next` for `id` (an empty entry is removed) and says whether that changed anything. */
function writeFamily(sessions: Record<string, SessionUiFamilyState>, id: string, next: SessionUiFamilyState): boolean {
  const previous = hasOwn(sessions, id) ? sessions[id] : undefined;
  const empty = next.pinnedAt === undefined && next.archivedAt === undefined;
  if (empty) {
    if (!previous) return false;
    delete sessions[id];
    return true;
  }
  if (sameFamily(previous, next)) return false;
  sessions[id] = next;
  return true;
}

function nextFamily(
  previous: SessionUiFamilyState | undefined,
  request: Extract<SessionUiStateRequest, { action: "set" }>,
  now: number,
): SessionUiFamilyState {
  const next: SessionUiFamilyState = { ...previous };
  if ("pinned" in request) {
    if (!request.pinned) {
      delete next.pinnedAt;
    } else if (next.pinnedAt === undefined || next.archivedAt !== undefined) {
      // Pin and archive exclude each other: pinning an archived family restores it.
      next.pinnedAt = now;
      delete next.archivedAt;
    }
    return next;
  }
  if (request.archived) {
    // Archiving again refreshes the time, so a family that came back with new activity can be archived again.
    next.archivedAt = now;
    delete next.pinnedAt;
  } else {
    delete next.archivedAt;
  }
  return next;
}

function copyState(state: SessionUiState): SessionUiState {
  const sessions: Record<string, SessionUiFamilyState> = {};
  for (const [id, entry] of Object.entries(state.sessions)) sessions[id] = { ...entry };
  const projects: Record<string, SessionUiProjectState> = {};
  for (const [key, entry] of Object.entries(state.projects)) projects[key] = { ...entry };
  const copy: SessionUiState = { ...state, sessions, projects };
  // Only when present: an explicit undefined would not equal an absent field.
  if (state.projectOrder) copy.projectOrder = [...state.projectOrder];
  if (state.projectNames) copy.projectNames = { ...state.projectNames };
  if (state.folders) {
    const folders: Record<string, SessionUiFolderState> = {};
    for (const [id, entry] of Object.entries(state.folders)) folders[id] = { ...entry };
    copy.folders = folders;
  }
  if (state.folderOf) copy.folderOf = { ...state.folderOf };
  if (state.sessionRanks) copy.sessionRanks = { ...state.sessionRanks };
  if (state.readAt) copy.readAt = { ...state.readAt };
  return copy;
}

function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((key, index) => key === b[index]);
}

/** Stores `order` (an empty one removes the field) and says whether that changed anything. */
function writeProjectOrder(state: SessionUiState, order: string[]): boolean {
  if (sameOrder(state.projectOrder ?? [], order)) return false;
  if (order.length === 0) delete state.projectOrder;
  else state.projectOrder = order;
  return true;
}

/**
 * Stores `name` for `key` (null removes it; no names left removes the field)
 * and says whether that changed anything. A name that would take the names
 * past either limit is not stored: no other project's name is pushed out.
 */
function writeProjectName(state: SessionUiState, key: string, name: string | null): boolean {
  const names = { ...state.projectNames };
  const previous = hasOwn(names, key) ? names[key] : undefined;
  if (previous === (name ?? undefined)) return false;
  if (name === null) {
    delete names[key];
  } else {
    names[key] = name;
    if (!namesFit(Object.keys(names).length, namesBytes(names))) return false;
  }
  if (Object.keys(names).length === 0) delete state.projectNames;
  else state.projectNames = names;
  return true;
}

/** `keys` that `order` lacks, each once, in their order. */
function missingProjectKeys(order: readonly string[], keys: readonly string[]): string[] {
  const present = new Set(order);
  const missing: string[] = [];
  for (const key of keys) {
    if (present.has(key)) continue;
    present.add(key);
    missing.push(key);
  }
  return missing;
}

/**
 * "add-projects": the keys `order` lacks go in front, in their order. Nothing
 * is pushed out, so adding stays idempotent. When not all of them fit, the
 * last ones that do are added: those render right above the saved keys, so
 * the ones left out (unsaved, and unsaved keys render first in their band)
 * keep their place on screen.
 */
function withProjectsAdded(order: readonly string[], keys: readonly string[]): string[] {
  const missing = missingProjectKeys(order, keys);
  let count = order.length;
  let bytes = orderBytes(order);
  let first = missing.length;
  while (first > 0) {
    const size = orderEntryBytes(missing[first - 1]);
    if (!orderFits(count + 1, bytes + size)) break;
    count++;
    bytes += size;
    first--;
  }
  return [...missing.slice(first), ...order];
}

/**
 * `key` right before or after `anchor`. A missing anchor goes to the top
 * first, which is where an unsaved project renders.
 */
function withProjectMoved(order: readonly string[], key: string, anchor: string, position: ProjectMovePosition): string[] {
  const list = order.filter((item) => item !== key);
  if (!list.includes(anchor)) list.unshift(anchor);
  const index = list.indexOf(anchor);
  list.splice(position === "before" ? index : index + 1, 0, key);
  return list;
}

/**
 * Where a project goes when it changes band, next to the boundary: a pin at
 * the bottom of the pinned band (after the last pinned key), an unpin at the
 * top of the others (before the first key not pinned). `pinned` holds the
 * pinned projects after the change.
 */
function withProjectRebanded(order: readonly string[], key: string, pinned: Record<string, SessionUiProjectState>, nowPinned: boolean): string[] {
  const list = order.filter((item) => item !== key);
  let index: number;
  if (nowPinned) {
    index = 0;
    list.forEach((item, position) => {
      if (hasOwn(pinned, item)) index = position + 1;
    });
  } else {
    index = list.findIndex((item) => !hasOwn(pinned, item));
    if (index < 0) index = list.length;
  }
  list.splice(index, 0, key);
  return list;
}

/**
 * `order` within both limits: keys the request does not name go from the end
 * first; if the named ones alone are too many, the first of them that fit stay.
 */
function capProjectOrder(order: string[], keep: ReadonlySet<string>): string[] {
  let count = order.length;
  let bytes = orderBytes(order);
  if (orderFits(count, bytes)) return order;
  const dropped = new Set<number>();
  for (let index = order.length - 1; index >= 0 && !orderFits(count, bytes); index--) {
    if (keep.has(order[index])) continue;
    dropped.add(index);
    count--;
    bytes -= orderEntryBytes(order[index]);
  }
  const kept = order.filter((_, index) => !dropped.has(index));
  return orderFits(count, bytes) ? kept : fitProjectOrder(kept);
}

/**
 * Pure. Returns a NEW state (never mutates input) and whether anything changed. Does NOT touch revision.
 * The project order never depends on `now`, and its requests are relative
 * (keys added if missing, one key placed next to one anchor), so a replay or
 * another window's write in between gives the same placements.
 */
export function applySessionUiStateRequest(
  state: SessionUiState,
  request: SessionUiStateRequest,
  now: number,
): { state: SessionUiState; changed: boolean } {
  const next = copyState(state);
  let changed = false;
  switch (request.action) {
    case "set":
      for (const id of request.ids) {
        const previous = hasOwn(next.sessions, id) ? next.sessions[id] : undefined;
        if (writeFamily(next.sessions, id, nextFamily(previous, request, now))) changed = true;
      }
      // A session brought back from the archive brings its folder back too.
      if ("archived" in request && !request.archived && unarchiveFoldersOf(next, request.ids)) changed = true;
      break;
    case "restore":
      for (const entry of request.entries) {
        const family: SessionUiFamilyState = {};
        if (entry.pinnedAt !== null) family.pinnedAt = entry.pinnedAt;
        if (entry.archivedAt !== null) family.archivedAt = entry.archivedAt;
        if (writeFamily(next.sessions, entry.id, family)) changed = true;
      }
      if (unarchiveFoldersOf(next, request.entries.filter((entry) => entry.archivedAt === null).map((entry) => entry.id))) changed = true;
      break;
    case "pin-project": {
      const { projectKey, root } = request;
      const previous = hasOwn(next.projects, projectKey) ? next.projects[projectKey] : undefined;
      if (request.pinned) {
        if (previous?.root !== root) {
          next.projects[projectKey] = { pinnedAt: now, root };
          changed = true;
        }
      } else if (previous) {
        delete next.projects[projectKey];
        changed = true;
      }
      // A project that changes band gets a saved place next to the boundary
      // (a new root for a pinned project is no change of band), never at the
      // cost of another key: a full list leaves a project it lacks unsaved.
      const rebanded = request.pinned ? previous === undefined : previous !== undefined;
      if (rebanded && next.projectOrder) {
        const order = withProjectRebanded(next.projectOrder, projectKey, next.projects, request.pinned);
        if (orderFits(order.length, orderBytes(order)) && writeProjectOrder(next, order)) changed = true;
      }
      break;
    }
    case "add-projects":
      if (writeProjectOrder(next, withProjectsAdded(next.projectOrder ?? [], request.keys))) changed = true;
      break;
    case "move-project": {
      const { projectKey, anchorKey, position, add } = request;
      const order = next.projectOrder ?? [];
      const moved = withProjectMoved([...missingProjectKeys(order, add), ...order], projectKey, anchorKey, position);
      const named = new Set([projectKey, anchorKey, ...add]);
      if (writeProjectOrder(next, capProjectOrder(moved, named))) changed = true;
      break;
    }
    case "rename-project": {
      // A parsed request's name is clean already; the client's optimistic
      // copy goes through the same rule, so a name the server refuses changes nothing.
      const name = projectDisplayName(request.name);
      if (name !== undefined && writeProjectName(next, request.projectKey, name)) changed = true;
      break;
    }
    case "create-folder": {
      const name = folderDisplayName(request.name);
      const folders = next.folders ?? {};
      if (name === undefined || hasOwn(folders, request.id)) break;
      if (Object.keys(folders).length >= MAX_SESSION_FOLDERS) break;
      folders[request.id] = { projectKey: request.projectKey, name, createdAt: now };
      next.folders = folders;
      changed = true;
      if (request.ids.length > 0) writeFolderMembers(next, request.ids, request.id);
      break;
    }
    case "rename-folder": {
      const name = folderDisplayName(request.name);
      const folder = next.folders && hasOwn(next.folders, request.id) ? next.folders[request.id] : undefined;
      if (name !== undefined && folder && folder.name !== name) {
        folder.name = name;
        changed = true;
      }
      break;
    }
    case "delete-folder": {
      if (!next.folders || !hasOwn(next.folders, request.id)) break;
      delete next.folders[request.id];
      if (Object.keys(next.folders).length === 0) delete next.folders;
      if (next.folderOf) {
        for (const [id, folderId] of Object.entries(next.folderOf)) if (folderId === request.id) delete next.folderOf[id];
        if (Object.keys(next.folderOf).length === 0) delete next.folderOf;
      }
      changed = true;
      break;
    }
    case "move-folder": {
      const folders = next.folders;
      if (!folders || !hasOwn(folders, request.id)) break;
      if (request.rank !== undefined) {
        const folder = folders[request.id];
        if (folder.rank === request.rank && folder.rankedAt === now) break;
        folder.rank = request.rank;
        folder.rankedAt = now;
        changed = true;
        break;
      }
      if (!request.anchorId || !hasOwn(folders, request.anchorId)) break;
      const projectKey = folders[request.id].projectKey;
      if (folders[request.anchorId].projectKey !== projectKey) break;
      const ids = sortedFolderEntries(folders, projectKey).map(([id]) => id).filter((id) => id !== request.id);
      const index = ids.indexOf(request.anchorId);
      ids.splice(request.position === "before" ? index : index + 1, 0, request.id);
      ids.forEach((id, pos) => {
        // Assign descending timestamp-scale ranks so folders interleave cleanly with sessions.
        const rank = now - pos;
        if (folders[id].rank === rank && folders[id].rankedAt === now) return;
        folders[id].rank = rank;
        folders[id].rankedAt = now;
        changed = true;
      });
      break;
    }
    case "archive-folder": {
      const folder = next.folders && hasOwn(next.folders, request.id) ? next.folders[request.id] : undefined;
      if (!folder) break;
      if (request.archived) {
        folder.archivedAt = now;
        changed = true;
      } else if (folder.archivedAt !== undefined) {
        delete folder.archivedAt;
        changed = true;
      }
      break;
    }
    case "move-to-folder":
      if (writeFolderMembers(next, request.ids, request.folderId)) changed = true;
      break;
    case "place-sessions": {
      if (request.folderId !== null && !(next.folders && hasOwn(next.folders, request.folderId))) break;
      if (writeFolderMembers(next, request.ids, request.folderId)) changed = true;
      if (request.ranks) {
        const ranks = { ...next.sessionRanks };
        request.ids.forEach((id, index) => {
          const rank = request.ranks![index];
          if (hasOwn(ranks, id) && ranks[id] === rank) return;
          if (!hasOwn(ranks, id) && Object.keys(ranks).length >= MAX_SESSION_FOLDER_MEMBERS) return;
          ranks[id] = rank;
          changed = true;
        });
        if (Object.keys(ranks).length > 0) next.sessionRanks = ranks;
      }
      break;
    }
    case "read": {
      // Never back in time: a read replayed late, or a clock that stepped back, keeps the later one.
      const reads = { ...next.readAt };
      for (const id of request.ids) {
        const previous = hasOwn(reads, id) ? reads[id] : undefined;
        if (previous !== undefined && previous >= now) continue;
        reads[id] = now;
        changed = true;
      }
      if (changed) next.readAt = capReadAt(reads);
      break;
    }
  }
  return { state: next, changed };
}

/** Clears the archive mark of the folders `ids` are filed in; true when any had one. */
function unarchiveFoldersOf(state: SessionUiState, ids: readonly string[]): boolean {
  const { folders, folderOf } = state;
  if (!folders || !folderOf) return false;
  let changed = false;
  for (const id of ids) {
    if (!hasOwn(folderOf, id)) continue;
    const folderId = folderOf[id];
    const folder = hasOwn(folders, folderId) ? folders[folderId] : undefined;
    if (folder?.archivedAt === undefined) continue;
    delete folder.archivedAt;
    changed = true;
  }
  return changed;
}

/** Puts `ids` into `folderId` (or out of any folder with null); true when anything changed. */
function writeFolderMembers(state: SessionUiState, ids: readonly string[], folderId: string | null): boolean {
  if (folderId !== null && !(state.folders && hasOwn(state.folders, folderId))) return false;
  const folderOf = { ...state.folderOf };
  let changed = false;
  for (const id of ids) {
    const current = hasOwn(folderOf, id) ? folderOf[id] : undefined;
    if (folderId === null) {
      if (current !== undefined) {
        delete folderOf[id];
        changed = true;
      }
    } else if (current !== folderId) {
      if (current === undefined && Object.keys(folderOf).length >= MAX_SESSION_FOLDER_MEMBERS) continue;
      folderOf[id] = folderId;
      changed = true;
    }
  }
  if (!changed) return false;
  if (Object.keys(folderOf).length === 0) delete state.folderOf;
  else state.folderOf = folderOf;
  return true;
}

/**
 * `items` in slices of at most `size` (a request's limit), in order. A change
 * to more families than one request may carry ("Archive sessions older than 7
 * days" in a busy project, and its Undo) is sent as several requests.
 */
export function chunkForSessionUiRequests<T>(items: readonly T[], size = MAX_SESSION_UI_IDS_PER_REQUEST): T[][] {
  const step = Math.max(1, Math.floor(size));
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += step) chunks.push(items.slice(start, start + step));
  return chunks;
}

/** Snapshot of the current flags for undo; each id once, in the order given. */
export function snapshotSessionUiFlags(state: SessionUiState, ids: readonly string[]): SessionUiFlagsSnapshot[] {
  const seen = new Set<string>();
  const snapshot: SessionUiFlagsSnapshot[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const entry = hasOwn(state.sessions, id) ? state.sessions[id] : undefined;
    snapshot.push({ id, pinnedAt: entry?.pinnedAt ?? null, archivedAt: entry?.archivedAt ?? null });
  }
  return snapshot;
}
