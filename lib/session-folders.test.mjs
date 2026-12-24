import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  FOLDER_SESSION_VISIBLE_LIMIT,
  FOLDER_VISIBLE_LIMIT,
  buildSessionTree,
  folderExpansionKey,
  forgetShownMoreOfFolded,
  isFolderExpanded,
  locateSessionRow,
  showLessFamilies,
  showMoreFamilies,
} = await jiti.import("./session-tree.ts");
const {
  applySessionUiStateRequest,
  emptySessionUiState,
  normalizeSessionUiState,
  parseSessionUiStateRequest,
} = await jiti.import("./session-ui-state-shared.ts");

const BASE = Date.parse("2026-10-01T00:00:00.000Z");

function session(id, { project = "/work/alpha", modified = BASE } = {}) {
  return {
    path: `${project}/${id}.jsonl`, id, cwd: project, projectRoot: project, projectKey: project,
    created: new Date(modified).toISOString(), modified: new Date(modified).toISOString(),
    messageCount: 1, firstMessage: id,
  };
}

function input(sessions, uiState, overrides = {}) {
  return {
    sessions, uiState, runningIds: new Set(), unreadIds: new Set(), selectedSessionId: null,
    currentProject: null, groupExpansion: { "/work/alpha": true }, moreShown: {}, pinnedCollapsed: false,
    ...overrides,
  };
}

function apply(state, body, now = BASE) {
  const parsed = parseSessionUiStateRequest(body);
  assert.ok(parsed.ok, parsed.error);
  return applySessionUiStateRequest(state, parsed.request, now);
}

function describe(rows) {
  return rows.flatMap((row) => {
    if (row.kind === "pinned-header") return [`pinned:${row.count}`];
    if (row.kind === "folder") return [`folder:${row.name}:${row.count}${row.expanded ? "" : " (collapsed)"}`];
    if (row.kind === "session") {
      if (row.context === "pinned") return [`*${row.family.root.id}`];
      return [`${row.folderId ? "  " : ""}${row.family.root.id}`];
    }
    if (row.kind === "group") return [`group:${row.project.name}`];
    if (row.kind === "group-more") return [`more:${row.hidden}`];
    if (row.kind === "folder-more") return [`  folder-more:${row.hidden}${row.canShowLess ? " less" : ""}`];
    if (row.kind === "group-empty") return ["empty"];
    return [];
  });
}

test("folders: new normal sessions stay below pinned and above older folders and sessions; folders default collapsed", () => {
  const sessions = [
    session("pin", { modified: BASE }),
    session("newest", { modified: BASE + 50 }),
    session("in-folder", { modified: BASE + 20 }),
    session("older", { modified: BASE + 10 }),
  ];
  let state = emptySessionUiState();
  ({ state } = apply(state, { action: "set", ids: ["pin"], pinned: true }, BASE + 1));
  ({ state } = apply(state, { action: "create-folder", id: "f1", projectKey: "/work/alpha", name: "Work", ids: ["in-folder"] }, BASE + 5));

  assert.equal(isFolderExpanded("f1", {}), false, "folders default to collapsed");
  assert.deepEqual(describe(buildSessionTree(input(sessions, state)).rows), [
    "pinned:1", "*pin",
    "group:alpha", "newest", "folder:Work:1 (collapsed)", "older",
  ]);

  // Explicitly expanding the folder reveals its member inside.
  const expanded = input(sessions, state, { groupExpansion: { "/work/alpha": true, [folderExpansionKey("f1")]: true } });
  assert.deepEqual(describe(buildSessionTree(expanded).rows), [
    "pinned:1", "*pin",
    "group:alpha", "newest", "folder:Work:1", "  in-folder", "older",
  ]);
});

test("folders: a folder lifts above normal sessions and other folders when it receives a newer session", () => {
  const sessions = [
    session("pin", { modified: BASE }),
    session("normal-new", { modified: BASE + 50 }),
    session("f1-old", { modified: BASE + 10 }),
    session("f2-old", { modified: BASE + 20 }),
  ];
  let state = emptySessionUiState();
  ({ state } = apply(state, { action: "set", ids: ["pin"], pinned: true }, BASE + 1));
  ({ state } = apply(state, { action: "create-folder", id: "f1", projectKey: "/work/alpha", name: "One", ids: ["f1-old"] }, BASE + 1));
  ({ state } = apply(state, { action: "create-folder", id: "f2", projectKey: "/work/alpha", name: "Two", ids: ["f2-old"] }, BASE + 2));

  // Initially normal-new (50) > Two (20) > One (10).
  assert.deepEqual(describe(buildSessionTree(input(sessions, state)).rows), [
    "pinned:1", "*pin",
    "group:alpha", "normal-new", "folder:Two:1 (collapsed)", "folder:One:1 (collapsed)",
  ]);

  // A new session (100) is created inside folder One -> One lifts to the top (below pinned).
  const withFolderNew = [...sessions, session("f1-fresh", { modified: BASE + 100 })];
  ({ state } = apply(state, { action: "move-to-folder", ids: ["f1-fresh"], folderId: "f1" }, BASE + 100));
  const openOne = input(withFolderNew, state, { groupExpansion: { "/work/alpha": true, [folderExpansionKey("f1")]: true } });
  assert.deepEqual(describe(buildSessionTree(openOne).rows), [
    "pinned:1", "*pin",
    "group:alpha", "folder:One:2", "  f1-fresh", "  f1-old", "normal-new", "folder:Two:1 (collapsed)",
  ]);
});

test("folders: only top 2 folders show by default; older folders fold into show more unless active", () => {
  assert.equal(FOLDER_VISIBLE_LIMIT, 2);
  const sessions = [
    session("s-top", { modified: BASE + 100 }),
    session("m1", { modified: BASE + 80 }),
    session("m2", { modified: BASE + 60 }),
    session("m3", { modified: BASE + 40 }),
    session("m4", { modified: BASE + 20 }),
    session("s-old", { modified: BASE + 10 }),
  ];
  let state = emptySessionUiState();
  ({ state } = apply(state, { action: "create-folder", id: "f1", projectKey: "/work/alpha", name: "F1", ids: ["m1"] }, BASE + 1));
  ({ state } = apply(state, { action: "create-folder", id: "f2", projectKey: "/work/alpha", name: "F2", ids: ["m2"] }, BASE + 2));
  ({ state } = apply(state, { action: "create-folder", id: "f3", projectKey: "/work/alpha", name: "F3", ids: ["m3"] }, BASE + 3));
  ({ state } = apply(state, { action: "create-folder", id: "f4", projectKey: "/work/alpha", name: "F4", ids: ["m4"] }, BASE + 4));

  // Only top 2 folders (F1, F2) show; F3 and F4 fold into "more:2".
  assert.deepEqual(describe(buildSessionTree(input(sessions, state)).rows), [
    "group:alpha", "s-top", "folder:F1:1 (collapsed)", "folder:F2:1 (collapsed)", "s-old", "more:2",
  ]);

  // If an older folder has a running or selected member, it stays visible.
  assert.deepEqual(describe(buildSessionTree(input(sessions, state, { runningIds: new Set(["m4"]) })).rows), [
    "group:alpha", "s-top", "folder:F1:1 (collapsed)", "folder:F2:1 (collapsed)", "folder:F4:1 (collapsed)", "s-old", "more:1",
  ]);

  // Clicking "show more" reveals F3 and F4 in interleaved activity order.
  assert.deepEqual(describe(buildSessionTree(input(sessions, state, { moreShown: { "/work/alpha": 20 } })).rows), [
    "group:alpha", "s-top", "folder:F1:1 (collapsed)", "folder:F2:1 (collapsed)", "folder:F3:1 (collapsed)", "folder:F4:1 (collapsed)", "s-old", "more:0",
  ]);
});

test("folders: create, move, render, rename and delete", () => {
  const sessions = [session("a", { modified: BASE + 30 }), session("b", { modified: BASE + 20 }), session("c", { modified: BASE + 10 })];
  let state = emptySessionUiState();
  ({ state } = apply(state, { action: "create-folder", id: "f1", projectKey: "/work/alpha", name: "Bugs", ids: ["b"] }, BASE + 1));
  ({ state } = apply(state, { action: "create-folder", id: "f2", projectKey: "/work/alpha", name: "Empty" }, BASE + 15));
  assert.deepEqual(describe(buildSessionTree(input(sessions, state)).rows), [
    "group:alpha", "a", "folder:Bugs:1 (collapsed)", "folder:Empty:0 (collapsed)", "c",
  ]);

  ({ state } = apply(state, { action: "move-to-folder", ids: ["c"], folderId: "f1" }));
  ({ state } = apply(state, { action: "rename-folder", id: "f1", name: "  Fixes " }));
  const expanded = input(sessions, state, { groupExpansion: { "/work/alpha": true, [folderExpansionKey("f1")]: true } });
  assert.deepEqual(describe(buildSessionTree(expanded).rows), [
    "group:alpha", "a", "folder:Fixes:2", "  b", "  c", "folder:Empty:0 (collapsed)",
  ]);

  ({ state } = apply(state, { action: "delete-folder", id: "f1" }));
  assert.equal(state.folderOf, undefined);
  assert.deepEqual(describe(buildSessionTree(input(sessions, state)).rows), [
    "group:alpha", "a", "b", "folder:Empty:0 (collapsed)", "c",
  ]);

  ({ state } = apply(state, { action: "delete-folder", id: "f2" }));
  assert.equal(state.folders, undefined);
});

test("folders: normalize drops invalid folders and dangling members", () => {
  const state = normalizeSessionUiState({
    version: 1, revision: 1, sessions: {}, projects: {},
    folders: { ok: { projectKey: "/p", name: "N", createdAt: 1 }, bad: { projectKey: "/p", name: "", createdAt: 1 } },
    folderOf: { a: "ok", b: "bad", c: "missing" },
  });
  assert.deepEqual(Object.keys(state.folders), ["ok"]);
  assert.deepEqual(state.folderOf, { a: "ok" });
});

test("folders: move to an unknown folder changes nothing; bad requests are refused", () => {
  const { changed } = apply(emptySessionUiState(), { action: "move-to-folder", ids: ["a"], folderId: "nope" });
  assert.equal(changed, false);
  assert.equal(parseSessionUiStateRequest({ action: "create-folder", id: "f", projectKey: "/p", name: "" }).ok, false);
  assert.equal(parseSessionUiStateRequest({ action: "move-to-folder", ids: ["a"], folderId: 3 }).ok, false);
});

test("place-sessions: drag reorders by rank and moves into and out of folders", () => {
  const sessions = [session("a", { modified: BASE + 3 }), session("b", { modified: BASE + 2 }), session("c", { modified: BASE + 1 })];
  let state = emptySessionUiState();
  // c above a: a rank higher than a's time.
  ({ state } = apply(state, { action: "place-sessions", ids: ["c"], folderId: null, ranks: [BASE + 10] }));
  assert.deepEqual(describe(buildSessionTree(input(sessions, state)).rows), ["group:alpha", "c", "a", "b"]);
  ({ state } = apply(state, { action: "create-folder", id: "f1", projectKey: "/work/alpha", name: "Bugs" }, BASE));
  ({ state } = apply(state, { action: "place-sessions", ids: ["b", "c"], folderId: "f1" }));
  const expanded = input(sessions, state, { groupExpansion: { "/work/alpha": true, [folderExpansionKey("f1")]: true } });
  // Folder f1 inherits c's rank (BASE + 10) > a (BASE + 3).
  assert.deepEqual(describe(buildSessionTree(expanded).rows), ["group:alpha", "folder:Bugs:2", "  c", "  b", "a"]);
  ({ state } = apply(state, { action: "place-sessions", ids: ["c"], folderId: null }));
  assert.deepEqual(describe(buildSessionTree(input(sessions, state, { groupExpansion: { "/work/alpha": true, [folderExpansionKey("f1")]: true } })).rows), [
    "group:alpha", "c", "a", "folder:Bugs:1", "  b",
  ]);
  assert.deepEqual(normalizeSessionUiState(JSON.parse(JSON.stringify(state))).sessionRanks, { c: BASE + 10 });
  assert.equal(parseSessionUiStateRequest({ action: "place-sessions", ids: ["a"], folderId: null, ranks: [1, 2] }).ok, false);
  assert.equal(apply(state, { action: "place-sessions", ids: ["a"], folderId: "missing", ranks: [5] }).changed, false);
});

test("move-folder: drag reorders folders and newer member activity still lifts the folder back up", () => {
  const sessions = [session("a", { modified: BASE + 5 }), session("m1", { modified: BASE + 1 })];
  let state = emptySessionUiState();
  ({ state } = apply(state, { action: "create-folder", id: "f1", projectKey: "/work/alpha", name: "One", ids: ["m1"] }, BASE));
  ({ state } = apply(state, { action: "create-folder", id: "f2", projectKey: "/work/alpha", name: "Two" }, BASE + 10));

  // Drag f1 above f2 using explicit timestamp-scale rank.
  ({ state } = apply(state, { action: "move-folder", id: "f1", rank: BASE + 20 }, BASE + 20));
  assert.deepEqual(describe(buildSessionTree(input(sessions, state)).rows), [
    "group:alpha", "folder:One:1 (collapsed)", "folder:Two:0 (collapsed)", "a",
  ]);

  // Drag f1 below a.
  ({ state } = apply(state, { action: "move-folder", id: "f1", rank: BASE + 2 }, BASE + 30));
  assert.deepEqual(describe(buildSessionTree(input(sessions, state)).rows), [
    "group:alpha", "folder:Two:0 (collapsed)", "a", "folder:One:1 (collapsed)",
  ]);

  // Legacy small integer rank (0) does not trap an old folder above a newer session.
  const legacy = normalizeSessionUiState({
    ...JSON.parse(JSON.stringify(state)),
    folders: {
      f1: { projectKey: "/work/alpha", name: "One", createdAt: BASE, rank: 0 },
    },
    folderOf: { m1: "f1" },
  });
  assert.deepEqual(describe(buildSessionTree(input(sessions, legacy)).rows), [
    "group:alpha", "a", "folder:One:1 (collapsed)",
  ]);

  // New session inside dragged-down f1 after rankedAt lifts f1 straight back to the top.
  const withNew = [...sessions, session("m2", { modified: BASE + 50 })];
  ({ state } = apply(state, { action: "move-to-folder", ids: ["m2"], folderId: "f1" }, BASE + 50));
  assert.deepEqual(describe(buildSessionTree(input(withNew, state)).rows), [
    "group:alpha", "folder:One:2 (collapsed)", "folder:Two:0 (collapsed)", "a",
  ]);

  // The order survives the file.
  const reread = normalizeSessionUiState(JSON.parse(JSON.stringify(state)));
  assert.equal(reread.folders.f1.rankedAt, BASE + 30);
  assert.equal(parseSessionUiStateRequest({ action: "move-folder", id: "f1", anchorId: "f1", position: "after" }).ok, false);
});

test("locateSessionRow: asks to unfold a collapsed folder containing the target session", () => {
  const sessions = [session("a", { modified: BASE + 10 }), session("b", { modified: BASE + 5 })];
  let state = emptySessionUiState();
  ({ state } = apply(state, { action: "create-folder", id: "f1", projectKey: "/work/alpha", name: "Work", ids: ["b"] }, BASE));
  const locCollapsed = locateSessionRow(input(sessions, state), "b");
  assert.equal(locCollapsed?.unfoldFolderId, "f1");
  const locExpanded = locateSessionRow(input(sessions, state, { groupExpansion: { "/work/alpha": true, [folderExpansionKey("f1")]: true } }), "b");
  assert.equal(locExpanded?.unfoldFolderId, undefined);
});

test("archive-folder: an archived folder without sessions hides; restoring a member brings it back", () => {
  const sessions = [session("a", { modified: BASE + 2 }), session("b", { modified: BASE + 1 })];
  let state = emptySessionUiState();
  ({ state } = apply(state, { action: "create-folder", id: "f1", projectKey: "/work/alpha", name: "Done", ids: ["b"] }, BASE));
  ({ state } = apply(state, { action: "archive-folder", id: "f1", archived: true }, BASE + 5));
  assert.equal(state.folders.f1.archivedAt, BASE + 5);
  // The sidebar leaves archived families out before it builds the tree.
  assert.deepEqual(describe(buildSessionTree(input([sessions[0]], state)).rows), ["group:alpha", "a"]);
  ({ state } = apply(state, { action: "set", ids: ["b"], archived: true }, BASE + 5));
  ({ state } = apply(state, { action: "set", ids: ["b"], archived: false }, BASE + 6));
  assert.equal(state.folders.f1.archivedAt, undefined);
  assert.deepEqual(describe(buildSessionTree(input(sessions, state)).rows), ["group:alpha", "a", "folder:Done:1 (collapsed)"]);
  const reread = normalizeSessionUiState(JSON.parse(JSON.stringify(apply(state, { action: "archive-folder", id: "f1", archived: true }).state)));
  assert.ok(reread.folders.f1.archivedAt !== undefined);
});

test("folders: expanding a folder shows only the latest 2 sessions by default, with show more/less and active bypass", () => {
  assert.equal(FOLDER_SESSION_VISIBLE_LIMIT, 2);
  const sessions = [
    session("s1", { modified: BASE + 50 }),
    session("s2", { modified: BASE + 40 }),
    session("s3", { modified: BASE + 30 }),
    session("s4", { modified: BASE + 20 }),
    session("s5", { modified: BASE + 10 }),
  ];
  let state = emptySessionUiState();
  ({ state } = apply(state, { action: "create-folder", id: "f1", projectKey: "/work/alpha", name: "Work", ids: ["s1", "s2", "s3", "s4", "s5"] }, BASE));
  const folderKey = folderExpansionKey("f1");
  const open = { "/work/alpha": true, [folderKey]: true };

  // Default open: only latest 2 sessions shown + folder-more:3.
  const initial = buildSessionTree(input(sessions, state, { groupExpansion: open }));
  assert.deepEqual(describe(initial.rows), [
    "group:alpha", "folder:Work:5", "  s1", "  s2", "  folder-more:3",
  ]);
  const moreRow = initial.rows.find((row) => row.kind === "folder-more");
  assert.deepEqual(moreRow, {
    kind: "folder-more",
    key: `more:${folderKey}`,
    folderId: "f1",
    moreKey: folderKey,
    hidden: 3,
    canShowLess: false,
    nextShown: 3,
  });

  // Active (selected / running / unread) older session stays visible inside the folder.
  const withSelected = buildSessionTree(input(sessions, state, { groupExpansion: open, selectedSessionId: "s4" }));
  assert.deepEqual(describe(withSelected.rows), [
    "group:alpha", "folder:Work:5", "  s1", "  s2", "  s4", "  folder-more:2",
  ]);

  // Show more reveals the rest and offers "show less".
  const moreShown = showMoreFamilies({}, folderKey, moreRow.nextShown);
  const expandedAll = buildSessionTree(input(sessions, state, { groupExpansion: open, moreShown }));
  assert.deepEqual(describe(expandedAll.rows), [
    "group:alpha", "folder:Work:5", "  s1", "  s2", "  s3", "  s4", "  s5", "  folder-more:0 less",
  ]);

  // Show less returns to latest 2.
  const collapsedBack = buildSessionTree(input(sessions, state, {
    groupExpansion: open,
    moreShown: showLessFamilies(moreShown, folderKey),
  }));
  assert.deepEqual(describe(collapsedBack.rows), [
    "group:alpha", "folder:Work:5", "  s1", "  s2", "  folder-more:3",
  ]);

  // Folding the folder clears its moreShown entry so reopening starts at latest 2 again.
  const afterFold = forgetShownMoreOfFolded(moreShown, { ...open, [folderKey]: false }, [folderKey]);
  assert.deepEqual(afterFold, {});
});
