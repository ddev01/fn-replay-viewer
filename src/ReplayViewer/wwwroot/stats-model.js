// @ts-check
// The Stats page's numbers: pure functions of the parsed matches, no DOM and no page state.
// match.teamSize is really the number of teams, so squad size always comes from the playlist name.
import { classifyPlaylist } from "./demo-filter.js";
import { prettyPlaylist } from "./format.js";

/** @typedef {"br" | "reload"} Mode */
/** @typedef {{ mode: "all" | Mode, limit: number | null, hiddenAccounts: Set<string> }} StatsOptions */
/** @typedef {{ games: number, placed: number, wins: number, avgPlacement: number | null }} Results */
/** @typedef {Results & { label: string }} Group */
/** @typedef {Results & { id: string, name: string }} Teammate */
/** @typedef {{ id: string, name: string, games: number, judged: number, outplaced: number }} Opponent */
/** @typedef {{ id: string, name: string, elims: number, knocks: number }} Rival */
/** @typedef {{ name: string, metres: number, recordedAt: string | undefined, sourceFile: string }} LongElim */
/** @typedef {{ label: string, players: number, share: number }} PlatformShare */
/**
 * @typedef {Results & {
 *   elims: number,
 *   deaths: number,
 *   playedWith: Teammate[],
 *   playedAgainst: Opponent[],
 *   downedByYou: Rival[],
 *   downedYou: Rival[],
 *   byMode: Group[],
 *   byMap: Group[],
 *   bySquad: Group[],
 *   byWeekday: Group[],
 *   byHour: Group[],
 *   bySurvival: Group[],
 *   afterWin: Group,
 *   afterLoss: Group,
 *   bestWinStreak: number,
 *   currentWinStreak: number,
 *   longestDrySpell: number,
 *   avgFirstElim: number | null,
 *   firstElimGames: number,
 *   knocks: number,
 *   knocksFinished: number,
 *   elimsPerMinute: number | null,
 *   longest: LongElim[],
 *   platforms: PlatformShare[],
 *   botShare: number | null
 * }} Stats
 */
/**
 * One match with everything the statistics look up more than once.
 * @typedef {{
 *   match: MatchDocument,
 *   you: RosterPlayer,
 *   team: TeamRoster,
 *   account: string,
 *   mode: Mode,
 *   placement: number | null,
 *   start: number
 * }} Game
 */

const TOP = 10;
const SESSION_GAP_MS = 2 * 60 * 60 * 1000;
const MODES = { br: "Battle Royale", reload: "Reload" };
const SQUADS = ["Solo", "Duos", "Trios", "Squads", "Other"];
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const HOURS = ["00-03", "03-06", "06-09", "09-12", "12-15", "15-18", "18-21", "21-24"];
const SURVIVAL = ["Under 3 min", "3-6 min", "6-10 min", "10-15 min", "Over 15 min"];

const lower = (/** @type {string | undefined} */ id) => id?.toLowerCase() ?? "";

/**
 * @param {MatchDocument} match
 * @returns {Mode}
 */
export function matchMode(match) {
  if (match.mapName?.startsWith("Reload")) return "reload";
  return match.teams.reduce((sum, t) => sum + t.players.length, 0) < 80 ? "reload" : "br";
}

/**
 * The recorder's account; mirrors AccountOf in MatchCacheIndex.cs, whose ids the sidebar hides by.
 * @param {MatchDocument} match
 * @returns {string | null}
 */
export function accountIdOf(match) {
  for (const team of match.teams) {
    const you = team.players.find((p) => p.isYou);
    if (you) return (you.epicId ?? you.name).toLowerCase();
  }
  return null;
}

/**
 * Event times are server world time. The recording ends about when its last event happens, so that
 * event is taken as the end of the recording; the result is off by the seconds recorded after it.
 * @param {MatchDocument} match
 * @param {number} timeSeconds
 * @returns {number | null}
 */
function intoRecording(match, timeSeconds) {
  if (match.durationSeconds == null) return null;
  const last = match.events.reduce((max, e) => Math.max(max, e.timeSeconds), -Infinity);
  return Math.max(0, timeSeconds - (last - match.durationSeconds));
}

/**
 * @param {MatchDocument} match
 * @returns {Game | null} null when the replay does not say which player you were
 */
function toGame(match) {
  const team = match.teams.find((t) => t.players.some((p) => p.isYou));
  const you = team?.players.find((p) => p.isYou);
  const account = accountIdOf(match);
  if (!team || !you || account == null) return null;
  return {
    match,
    you,
    team,
    account,
    mode: matchMode(match),
    placement: match.teamPlacement ?? match.yourPlacement ?? null,
    start: Date.parse(match.recordedAt ?? ""),
  };
}

/**
 * @param {Game[]} games
 * @returns {Results}
 */
function results(games) {
  let placed = 0;
  let wins = 0;
  let sum = 0;
  for (const { placement } of games) {
    if (placement == null) continue;
    placed += 1;
    sum += placement;
    if (placement === 1) wins += 1;
  }
  return { games: games.length, placed, wins, avgPlacement: placed ? sum / placed : null };
}

/**
 * @template T
 * @param {Map<string, T>} map
 * @param {string} key
 * @param {() => T} create
 * @returns {T}
 */
function getOrAdd(map, key, create) {
  let value = map.get(key);
  if (value === undefined) {
    value = create();
    map.set(key, value);
  }
  return value;
}

/**
 * @param {Game[]} games
 * @param {(game: Game) => string | null | undefined} labelOf games without a label are left out
 * @param {string[]} [order] most games first when absent
 * @returns {Group[]}
 */
function groupBy(games, labelOf, order) {
  /** @type {Map<string, Game[]>} */
  const byLabel = new Map();
  for (const game of games) {
    const label = labelOf(game);
    if (label) getOrAdd(byLabel, label, () => []).push(game);
  }
  const groups = [...byLabel].map(([label, list]) => ({ label, ...results(list) }));
  return groups.sort((a, b) => (order ? order.indexOf(a.label) - order.indexOf(b.label) : b.games - a.games));
}

/** @param {Game} game */
function mapLabel({ match, mode }) {
  if (match.mapName) return match.mapName.replace(/^Reload - /, "");
  if (mode === "br") return MODES.br;
  // A Reload island MapNames.cs does not know yet: its codename, the same for every queue.
  const name = prettyPlaylist(match.playlist).replace(/Habanero|NoBuild|Solo|Duos?|Trios?|Squads?/g, "");
  return name.replace(/\s+/g, " ").trim() || MODES.reload;
}

/** @param {Game} game */
function squadLabel({ match }) {
  const { size } = classifyPlaylist(match.playlist);
  return size ? size[0].toUpperCase() + size.slice(1) : "Other";
}

/** @param {Game} game */
function survivalLabel({ match }) {
  if (match.durationSeconds == null) return null;
  const minutes = match.durationSeconds / 60;
  const bucket = [3, 6, 10, 15].findIndex((limit) => minutes < limit);
  return SURVIVAL.at(bucket); // -1, longer than every limit, is the last bucket
}

/**
 * Games started within one session of a win or a loss. The game before may be one the filters leave
 * out: a Reload win still comes before the Battle Royale game that followed it.
 * @param {Game[]} games newest first
 * @param {Game[]} all every game of the shown accounts, newest first
 * @returns {{ afterWin: Group, afterLoss: Group }}
 */
function afterResults(games, all) {
  const counted = new Set(games);
  /** @type {Game[]} */
  const won = [];
  /** @type {Game[]} */
  const lost = [];
  all.forEach((game, i) => {
    const before = all[i + 1];
    if (!before || before.placement == null || !counted.has(game)) return;
    const end = before.start + (before.match.durationSeconds ?? 0) * 1000;
    if (game.start - end <= SESSION_GAP_MS) (before.placement === 1 ? won : lost).push(game);
  });
  return {
    afterWin: { label: "After a win", ...results(won) },
    afterLoss: { label: "After a loss", ...results(lost) },
  };
}

/** @param {Game[]} games newest first */
function streaks(games) {
  const won = games.filter((g) => g.placement != null).map((g) => g.placement === 1);
  const longestRun = (/** @type {boolean} */ value) => {
    let run = 0;
    let best = 0;
    for (const w of won) {
      run = w === value ? run + 1 : 0;
      best = Math.max(best, run);
    }
    return best;
  };
  const lastLoss = won.indexOf(false);
  return {
    bestWinStreak: longestRun(true),
    currentWinStreak: lastLoss < 0 ? won.length : lastLoss,
    longestDrySpell: longestRun(false),
  };
}

/**
 * @param {MatchDocument[]} matches
 * @param {StatsOptions} options
 * @returns {Stats}
 */
export function computeStats(matches, { mode, limit, hiddenAccounts }) {
  // Newest first, so the first name seen for an id is its latest, and the stable sorts below leave
  // ties in most-recently-seen order.
  const all = matches
    .map(toGame)
    .filter((g) => g !== null)
    .filter((g) => !hiddenAccounts.has(g.account))
    .sort((a, b) => (b.start || 0) - (a.start || 0));
  const games = all.filter((g) => mode === "all" || g.mode === mode).slice(0, limit ?? undefined);

  /** @type {Map<string, string>} */
  const names = new Map();
  /** @type {Map<string, Game[]>} */
  const teammates = new Map();
  /** @type {Map<string, { games: number, judged: number, outplaced: number }>} */
  const opponents = new Map();
  /** @type {Map<string, { elims: number, knocks: number }>} */
  const downedByYou = new Map();
  /** @type {Map<string, { elims: number, knocks: number }>} */
  const downedYou = new Map();
  /** @type {Map<string, number>} */
  const platforms = new Map();
  /** @type {(Omit<LongElim, "name"> & { id: string })[]} */
  const longest = [];
  /** @type {number[]} */
  const firstElims = [];
  let elims = 0;
  let deaths = 0;
  let knocks = 0;
  let knocksFinished = 0;
  let timedElims = 0;
  let timedSeconds = 0;
  let humans = 0;
  let bots = 0;

  for (const game of games) {
    const { match, you, team: yourTeam, placement } = game;
    elims += you.kills;
    if (match.durationSeconds) {
      timedElims += you.kills;
      timedSeconds += match.durationSeconds;
    }

    /** @type {Map<string, { player: RosterPlayer, mate: boolean }>} */
    const roster = new Map();
    for (const team of match.teams) {
      // Team -1 collects players whose team is unknown, so it says nothing about who was with whom.
      const teamsKnown = team.teamIndex !== -1 && yourTeam.teamIndex !== -1;
      const mate = teamsKnown && team === yourTeam;
      const opponent = teamsKnown && team !== yourTeam;
      for (const player of team.players) {
        if (player.isYou) continue;
        if (opponent && player.isBot) bots += 1;
        if (opponent && !player.isBot) {
          humans += 1;
          const platform = player.platform || "Unknown";
          platforms.set(platform, (platforms.get(platform) ?? 0) + 1);
        }

        const id = lower(player.epicId);
        if (!id || roster.has(id)) continue;
        roster.set(id, { player, mate });
        if (player.isBot) continue;
        if (player.name && !names.has(id)) names.set(id, player.name);
        if (mate) getOrAdd(teammates, id, () => []).push(game);
        if (opponent) {
          const entry = getOrAdd(opponents, id, () => ({ games: 0, judged: 0, outplaced: 0 }));
          entry.games += 1;
          if (placement != null) {
            entry.judged += 1;
            // The recording stops soon after you are out, so an unplaced team outlived yours.
            if (placement === 1 || (team.placement ?? 0) > placement) entry.outplaced += 1;
          }
        }
      }
    }

    const youId = lower(you.epicId);
    if (!youId) continue;
    /** @type {number | null} */
    let firstElim = null;
    /** @type {Set<string>} */
    const openKnocks = new Set();
    for (const e of match.events.slice().sort((a, b) => a.timeSeconds - b.timeSeconds)) {
      const actor = lower(e.actorId);
      const target = lower(e.targetId);
      if (target === youId && (e.kind === "finish" || e.kind === "selfElim")) deaths += 1;
      if (actor === target || (actor !== youId && target !== youId)) continue;
      if (e.kind !== "finish" && e.kind !== "knock") continue;

      const dealt = actor === youId;
      if (dealt) {
        const victim = target || lower(e.targetName);
        if (e.kind === "knock") {
          knocks += 1;
          openKnocks.add(victim);
        } else {
          firstElim ??= e.timeSeconds;
          if (openKnocks.delete(victim)) knocksFinished += 1;
        }
      }

      const id = dealt ? target : actor;
      const other = roster.get(id);
      if (!other || other.player.isBot || other.mate) continue;
      const entry = getOrAdd(dealt ? downedByYou : downedYou, id, () => ({ elims: 0, knocks: 0 }));
      entry[e.kind === "finish" ? "elims" : "knocks"] += 1;
      if (dealt && e.kind === "finish" && e.distance != null) {
        const { recordedAt, sourceFile } = match;
        longest.push({ id, metres: e.distance / 100, recordedAt, sourceFile });
      }
    }
    const intoGame = firstElim == null ? null : intoRecording(match, firstElim);
    if (intoGame != null) firstElims.push(intoGame);
  }

  /**
   * @template T
   * @param {Map<string, T>} map
   * @param {(a: T, b: T) => number} compare
   * @returns {{ id: string, name: string, value: T }[]}
   */
  const top = (map, compare) =>
    [...map]
      .map(([id, value]) => ({ id, name: names.get(id) ?? "", value }))
      .filter((p) => p.name)
      .sort((a, b) => compare(a.value, b.value))
      .slice(0, TOP);
  const topRivals = (/** @type {typeof downedYou} */ map) =>
    top(map, (a, b) => b.elims - a.elims || b.knocks - a.knocks).map(({ value, ...who }) => ({
      ...who,
      ...value,
    }));

  return {
    ...results(games),
    elims,
    deaths,
    playedWith: top(teammates, (a, b) => b.length - a.length).map(({ value, ...who }) => ({
      ...who,
      ...results(value),
    })),
    playedAgainst: top(opponents, (a, b) => b.games - a.games).map(({ value, ...who }) => ({
      ...who,
      ...value,
    })),
    downedByYou: topRivals(downedByYou),
    downedYou: topRivals(downedYou),
    byMode: groupBy(games, (g) => MODES[g.mode], Object.values(MODES)),
    byMap: groupBy(games, mapLabel),
    bySquad: groupBy(games, squadLabel, SQUADS),
    byWeekday: groupBy(games, (g) => WEEKDAYS[(new Date(g.start).getDay() + 6) % 7], WEEKDAYS),
    byHour: groupBy(games, (g) => HOURS[Math.floor(new Date(g.start).getHours() / 3)], HOURS),
    bySurvival: groupBy(games, survivalLabel, SURVIVAL),
    ...afterResults(games, all),
    ...streaks(games),
    avgFirstElim: firstElims.length ? firstElims.reduce((a, b) => a + b, 0) / firstElims.length : null,
    firstElimGames: firstElims.length,
    knocks,
    knocksFinished,
    elimsPerMinute: timedSeconds ? timedElims / (timedSeconds / 60) : null,
    longest: longest
      .filter((e) => names.has(e.id))
      .sort((a, b) => b.metres - a.metres)
      .slice(0, TOP)
      .map(({ id, ...elim }) => ({ name: names.get(id) ?? "", ...elim })),
    platforms: [...platforms]
      .sort((a, b) => b[1] - a[1])
      .map(([label, players]) => ({ label, players, share: players / humans })),
    botShare: humans + bots ? bots / (humans + bots) : null,
  };
}
