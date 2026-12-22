// Unit tests for the statistics in wwwroot/stats-model.js. No browser: these run under Node.
import test from "node:test";
import assert from "node:assert/strict";
import { accountIdOf, computeStats, matchMode } from "../../src/ReplayViewer/wwwroot/stats-model.js";

const player = (id, extra = {}) => ({ epicId: id, name: id, kills: 0, isYou: false, isBot: false, ...extra });
const you = (extra = {}) => player("ME", { isYou: true, ...extra });
const team = (teamIndex, players, placement) => ({ teamIndex, players, placement });
const event = (timeSeconds, kind, actorId, targetId, extra = {}) => ({
  timeSeconds,
  kind,
  actorId,
  targetId,
  ...extra,
});

/** @returns {MatchDocument} */
const game = (extra = {}) => ({
  sourceFile: "a.replay",
  recordedAt: "2026-12-01T12:00:00Z",
  mapName: "Reload - Venture",
  durationSeconds: 600,
  teams: [team(1, [you()])],
  events: [],
  ...extra,
});
const stats = (matches, options = {}) =>
  computeStats(matches, { mode: "all", limit: null, hiddenAccounts: new Set(), ...options });
const labels = (groups) => groups.map((g) => [g.label, g.games]);

test("a team is outplaced by its placement, and an unplaced team only when you won", () => {
  const teams = [
    team(1, [you()], 5),
    team(2, [player("below")], 9),
    team(3, [player("above")], 2),
    team(4, [player("alive")]),
  ];
  const outplaced = (extra) =>
    Object.fromEntries(
      stats([game({ teams, ...extra })]).playedAgainst.map((p) => [p.id, [p.judged, p.outplaced]])
    );
  assert.deepEqual(outplaced({ teamPlacement: 5 }), { below: [1, 1], above: [1, 0], alive: [1, 0] });
  assert.deepEqual(outplaced({ yourPlacement: 1 }).alive, [1, 1]);
  assert.deepEqual(outplaced({}), { below: [0, 0], above: [0, 0], alive: [0, 0] });
});

test("teammates, opponents, bots, unknown teams and players without an id are told apart", () => {
  const s = stats([
    game({
      teams: [
        team(1, [you(), player("Mate"), player("bot1", { isBot: true })]),
        team(2, [player("Foe", { platform: "PSN" }), player("bot2", { isBot: true })]),
        team(3, [player(undefined, { name: "No id" })]),
        team(-1, [player("lost")]),
      ],
      events: [
        event(1, "finish", "me", "FOE", { distance: 20000 }),
        event(2, "finish", "me", "bot2", { distance: 90000 }),
        event(3, "knock", "me", "mate"),
        event(4, "knock", "lost", "me"),
        event(5, "selfElim", "me", "me"),
      ],
    }),
  ]);
  assert.deepEqual(
    [s.playedWith, s.playedAgainst, s.downedByYou, s.downedYou].map((list) => list.map((p) => p.id)),
    [["mate"], ["foe"], ["foe"], ["lost"]]
  );
  assert.deepEqual(
    s.longest.map((e) => [e.name, e.metres]),
    [["Foe", 200]]
  );
  assert.deepEqual(s.platforms, [
    { label: "PSN", players: 1, share: 0.5 },
    { label: "Unknown", players: 1, share: 0.5 },
  ]);
  assert.equal(s.botShare, 1 / 3);
  assert.equal(s.deaths, 1);
});

test("people keep one entry across a rename, under their latest name", () => {
  const met = (recordedAt, epicId, name) =>
    game({ recordedAt, teams: [team(1, [you()]), team(2, [player(epicId, { name })])] });
  const s = stats([met("2026-12-01T12:00:00Z", "foe", "Old"), met("2026-12-02T12:00:00Z", "FOE", "New")]);
  assert.deepEqual(s.playedAgainst, [{ id: "foe", name: "New", games: 2, judged: 0, outplaced: 0 }]);
});

test("the mode comes from the map name, then the roster size, never from Habanero", () => {
  const full = [team(1, [you()]), team(2, Array(79).fill(player("x", { isBot: true })))];
  assert.equal(matchMode(game({ teams: full })), "reload");
  assert.equal(
    matchMode(game({ teams: full, mapName: undefined, playlist: "Playlist_Habanero_Solo" })),
    "br"
  );
  assert.equal(matchMode(game({ mapName: undefined })), "reload");
});

test("an unnamed Reload island is one map in every queue", () => {
  const queue = (size) =>
    game({ mapName: undefined, playlist: `Playlist_Habanero_NoBuild_NewIsland_${size}` });
  assert.deepEqual(labels(stats([queue("Solo"), queue("Duos")]).byMap), [["NewIsland", 2]]);
});

test("games are grouped by map, squad size and survival time", () => {
  const s = stats([
    game({ playlist: "Playlist_NoBuildBR_Squad", durationSeconds: 179 }),
    game({ playlist: "Playlist_ShowdownTournament_PiperBootNoBuildDuos_PBM", durationSeconds: 180 }),
    game({ playlist: "Playlist_Mystery_X", mapName: undefined, durationSeconds: 900 }),
  ]);
  assert.deepEqual(labels(s.bySquad), [
    ["Duos", 1],
    ["Squads", 1],
    ["Other", 1],
  ]);
  assert.deepEqual(labels(s.byMap), [
    ["Venture", 2],
    ["Mystery X", 1],
  ]);
  assert.deepEqual(labels(s.bySurvival), [
    ["Under 3 min", 1],
    ["3-6 min", 1],
    ["Over 15 min", 1],
  ]);
});

test("weekdays and hours are local time, in calendar order", () => {
  const at = (day, hour) => game({ recordedAt: new Date(2026, 11, day, hour).toISOString() });
  const s = stats([at(6, 23), at(7, 2), game({ recordedAt: undefined })]); // a Sunday, then a Monday
  assert.deepEqual(labels(s.byWeekday), [
    ["Monday", 1],
    ["Sunday", 1],
  ]);
  assert.deepEqual(labels(s.byHour), [
    ["00-03", 1],
    ["21-24", 1],
  ]);
});

test("hidden accounts and mode are filtered before the limit takes the newest games", () => {
  const at = (day, id, extra) =>
    game({
      recordedAt: `2026-12-0${day}T12:00:00Z`,
      teams: [team(1, [you({ epicId: id, kills: day })])],
      ...extra,
    });
  const nobody = game({ teams: [team(1, [player("x")])] });
  const matches = [at(1, "ME"), at(2, "ME"), at(3, "ME"), at(4, "ALT"), nobody];
  assert.equal(accountIdOf(matches[3]), "alt");
  assert.equal(accountIdOf(nobody), null);
  assert.equal(stats(matches).games, 4);
  assert.equal(stats(matches, { limit: 2, hiddenAccounts: new Set(["alt"]) }).elims, 5);
  assert.equal(stats(matches, { mode: "br" }).games, 0);
});

test("streaks skip unknown placements, and the next game counts only in the same session", () => {
  const at = (time, teamPlacement) => game({ recordedAt: `2026-12-01T${time}:00Z`, teamPlacement });
  const s = stats([
    at("08:00", 1),
    at("10:10", 1), // exactly two hours after the first one ended
    at("10:30", 4),
    at("10:45", undefined),
    at("11:00", 6),
    at("13:11", 1), // a minute too late to follow the loss
  ]);
  assert.deepEqual([s.bestWinStreak, s.currentWinStreak, s.longestDrySpell], [2, 1, 2]);
  assert.deepEqual([s.games, s.placed, s.wins, s.avgPlacement], [6, 5, 3, 13 / 5]);
  assert.deepEqual([s.afterWin.games, s.afterWin.wins], [2, 1]);
  assert.deepEqual([s.afterLoss.games, s.afterLoss.placed], [1, 0]);
});

test("the game before counts even when the mode filter leaves it out", () => {
  const at = (time, mapName, teamPlacement) =>
    game({
      recordedAt: `2026-12-01T${time}:00Z`,
      mapName,
      teamPlacement,
      teams: [team(1, [you()]), team(2, Array(90).fill(player("x")))],
    });
  const matches = [at("08:00", undefined, 1), at("08:20", "Reload - Venture", 5), at("08:40", undefined, 1)];
  const s = stats(matches, { mode: "br" });
  assert.deepEqual([s.games, s.afterWin.games, s.afterLoss.games, s.afterLoss.wins], [2, 0, 1, 1]);
});

test("a knock is finished by your own finish on the same target, once", () => {
  const s = stats([
    game({
      teams: [team(1, [you()]), team(2, [player("a"), player("b")])],
      events: [
        event(40, "finish", "me", "a"), // events arrive unordered
        event(10, "knock", "me", "a"),
        event(20, "knock", "me", "a"),
        event(30, "knock", "me", "b"),
        event(50, "finish", "me", "a"), // a reboot: no knock before this one
      ],
    }),
  ]);
  assert.deepEqual([s.knocks, s.knocksFinished], [3, 1]);
  assert.deepEqual(s.downedByYou, [
    { id: "a", name: "a", elims: 2, knocks: 2 },
    { id: "b", name: "b", elims: 0, knocks: 1 },
  ]);
});

test("event times are measured from the start of the recording", () => {
  const events = [event(5100, "finish", "me", "a"), event(5500, "finish", "x", "y")];
  const s = stats([game({ events }), game({ events, durationSeconds: undefined })]);
  assert.deepEqual([s.avgFirstElim, s.firstElimGames], [200, 1]);
  assert.equal(stats([game({ events, durationSeconds: 300 })]).avgFirstElim, 0);
});

test("no matches give zeros and nulls, not NaN", () => {
  const s = stats([]);
  assert.deepEqual(
    [s.games, s.avgPlacement, s.avgFirstElim, s.elimsPerMinute, s.botShare],
    [0, null, null, null, null]
  );
  assert.deepEqual([s.playedWith, s.byMap, s.longest, s.platforms], [[], [], [], []]);
  assert.deepEqual([s.currentWinStreak, s.afterWin.games], [0, 0]);
});
