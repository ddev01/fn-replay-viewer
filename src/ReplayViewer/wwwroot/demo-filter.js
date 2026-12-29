// @ts-check
// The Demos panel's filters: pure functions of the replay list and the filter values, no DOM.
import { prettyPlaylist } from "./format.js";

/**
 * @typedef {{
 *   sizes: Set<string>,
 *   ranked: Set<string>,
 *   builds: Set<string>,
 *   maps: Set<string>,
 *   from: string,
 *   to: string,
 *   minKills: string,
 *   maxKills: string,
 *   hiddenAccounts: Set<string>,
 *   player: string
 * }} DemoFilters
 */

/** @returns {DemoFilters} */
export function emptyFilters() {
  return {
    sizes: new Set(),
    ranked: new Set(),
    builds: new Set(),
    maps: new Set(),
    from: "",
    to: "",
    minKills: "",
    maxKills: "",
    hiddenAccounts: new Set(),
    player: "",
  };
}

/** Lower case letters and digits only, so "Unique FRVR 193!" and "uniquefrvr193" compare equal. */
const squash = (/** @type {string} */ s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/**
 * The fewest typos (insert, delete, replace) with which `pattern` occurs anywhere in `text`: the
 * Sellers edit-distance search, where a match may start and end anywhere in the text.
 * @param {string} text
 * @param {string} pattern
 * @returns {number}
 */
function editDistance(text, pattern) {
  const m = pattern.length;
  const col = Array.from({ length: m + 1 }, (_, i) => i);
  let best = m;
  for (const ch of text) {
    let diag = 0;
    for (let i = 1; i <= m; i += 1) {
      const above = col[i];
      col[i] = Math.min(above + 1, col[i - 1] + 1, diag + (pattern[i - 1] === ch ? 0 : 1));
      diag = above;
    }
    best = Math.min(best, col[m]);
  }
  return best;
}

/**
 * Which of the names a query hits, and how many typos away the closest ones are. A part of a name
 * is enough ("unique", "aura"); a longer query forgives a typo or two, a short one stays exact or
 * every three letters would match half the lobby.
 * @param {string} query
 * @param {readonly string[] | undefined} players
 * @returns {{ distance: number, names: string[] }} distance is Infinity when nothing is close
 */
export function playerHits(query, players) {
  const q = squash(query);
  // An empty pattern occurs everywhere at distance 0, which would hit every name.
  if (!q) return { distance: Infinity, names: [] };
  const allowed = q.length <= 3 ? 0 : q.length <= 6 ? 1 : 2;
  let distance = Infinity;
  /** @type {string[]} */
  let names = [];
  for (const name of players ?? []) {
    const d = editDistance(squash(name), q);
    if (d > allowed || d > distance) continue;
    if (d < distance) names = [];
    distance = d;
    names.push(name);
  }
  return { distance, names };
}

const HIDDEN_KEY = "replayViewer.hiddenAccounts";

/**
 * Accounts the user switched off in the sidebar, kept across restarts so a streamer never has to
 * redo it. Best effort: storage can be blocked, and then nothing is hidden.
 * @returns {Set<string>}
 */
export function loadHiddenAccounts() {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(HIDDEN_KEY) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

/** @param {Set<string>} ids */
export function saveHiddenAccounts(ids) {
  try {
    globalThis.localStorage?.setItem(HIDDEN_KEY, JSON.stringify([...ids]));
  } catch {
    /* storage blocked: the choice lasts until the page closes */
  }
}

/**
 * A replay is hidden when its account is switched off, and also when its account is not known
 * yet (not parsed): showing it could be the very account the user hid.
 * @param {DemoListItem | undefined} demo
 * @param {DemoFilters} f
 * @returns {boolean}
 */
export function isAccountHidden(demo, f) {
  if (!f.hiddenAccounts.size) return false;
  return !demo?.accountId || f.hiddenAccounts.has(demo.accountId);
}

/**
 * @param {DemoListItem[]} demos
 * @returns {{ id: string, name: string, count: number }[]}
 */
export function accountChoices(demos) {
  /** @type {Map<string, { id: string, name: string, count: number }>} */
  const byId = new Map();
  for (const demo of demos) {
    if (!demo.accountId) continue;
    const entry = byId.get(demo.accountId) ?? {
      id: demo.accountId,
      name: demo.accountName || demo.accountId,
      count: 0,
    };
    entry.count += 1;
    byId.set(demo.accountId, entry);
  }
  return [...byId.values()].sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
}

/**
 * What a playlist id says about the match. The ids are Epic's internal names, so this is a
 * best-effort read; an id it cannot read yields nulls and fails any filter on that facet.
 * "BrotherBouquet" is the first-person mode; its Duos queue is the bare id.
 * shortcut: "Habanero" is treated as ranked from the ids seen so far; add ids as they turn up.
 * @param {string | undefined} playlist
 * @returns {{ size: string | null, ranked: string | null, build: string | null }}
 */
export function classifyPlaylist(playlist) {
  if (!playlist) return { size: null, ranked: null, build: null };
  // "NoBuil" is Epic's own typo in some first-person tournament ids.
  const size = /solo/i.test(playlist)
    ? "solo"
    : /duo|^Playlist_BrotherBouquet$/i.test(playlist)
      ? "duos"
      : /trio/i.test(playlist)
        ? "trios"
        : /squad/i.test(playlist)
          ? "squads"
          : null;
  const creative = /playground|creative/i.test(playlist);
  return {
    size,
    ranked: /ranked|habanero/i.test(playlist) ? "ranked" : "unranked",
    build: creative ? null : /no_?buil|zero_?build/i.test(playlist) ? "zerobuild" : "build",
  };
}

/**
 * The queue's name as the game words it, such as "Ranked Zero Build - Duos", with "FPS" for the
 * first-person mode. Ids this cannot read
 * keep their internal name.
 * @param {string} playlist
 * @returns {string}
 */
export function playlistName(playlist) {
  const { size, ranked, build } = classifyPlaylist(playlist);
  const fps = /brotherbouquet/i.test(playlist);
  const known = build === "zerobuild" || fps || /^Playlist_Default/i.test(playlist);
  if (!size || !known) return prettyPlaylist(playlist);
  const mode = [
    ranked === "ranked" ? "Ranked" : "",
    fps ? "FPS" : "",
    build === "zerobuild" ? "Zero Build" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const queue = size[0].toUpperCase() + size.slice(1) + (/tournament/i.test(playlist) ? " Tournament" : "");
  return mode ? `${mode} - ${queue}` : queue;
}

/**
 * The local calendar day of a replay, as YYYY-MM-DD, which is what a date input holds.
 * @param {DemoListItem} demo
 * @returns {string}
 */
function demoDay(demo) {
  const stamp = demo.recordedAt || demo.lastWriteUtc;
  const date = stamp ? new Date(stamp) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * @param {DemoListItem} demo
 * @param {DemoFilters} f
 * @returns {boolean}
 */
function matchesFilters(demo, f) {
  if (isAccountHidden(demo, f)) return false;
  const { size, ranked, build } = classifyPlaylist(demo.playlist);
  if (f.sizes.size && !(size && f.sizes.has(size))) return false;
  if (f.ranked.size && !(ranked && f.ranked.has(ranked))) return false;
  if (f.builds.size && !(build && f.builds.has(build))) return false;
  if (f.maps.size && !(demo.mapName && f.maps.has(demo.mapName))) return false;
  if (f.from || f.to) {
    const day = demoDay(demo);
    if (!day || (f.from && day < f.from) || (f.to && day > f.to)) return false;
  }
  const min = f.minKills === "" ? null : Number(f.minKills);
  const max = f.maxKills === "" ? null : Number(f.maxKills);
  if (min !== null || max !== null) {
    if (demo.elims == null) return false;
    if (min !== null && demo.elims < min) return false;
    if (max !== null && demo.elims > max) return false;
  }
  return true;
}

/**
 * @param {DemoListItem[]} demos
 * @param {DemoFilters} filters
 * @returns {DemoListItem[]}
 */
export function filterDemos(demos, filters) {
  const kept = demos.filter((demo) => matchesFilters(demo, filters));
  if (!squash(filters.player)) return kept;
  // Accuracy first: only the replays holding the closest match stay, so "aura" does not drag in
  // every "Aur..." once someone really is called Aura.
  const scored = kept.map((demo) => ({ demo, d: playerHits(filters.player, demo.players).distance }));
  const best = Math.min(...scored.map((s) => s.d));
  return scored.filter((s) => s.d === best && best !== Infinity).map((s) => s.demo);
}

/**
 * How many filters are narrowing the list, for the badge on the filter button.
 * @param {DemoFilters} f
 * @returns {number}
 */
export function activeFilterCount(f) {
  return (
    [f.sizes, f.ranked, f.builds, f.maps].filter((set) => set.size).length +
    (f.from || f.to ? 1 : 0) +
    (f.minKills !== "" || f.maxKills !== "" ? 1 : 0)
  );
}

/**
 * @param {DemoListItem[]} demos
 * @returns {string[]}
 */
export function mapChoices(demos) {
  const maps = new Set();
  for (const demo of demos) if (demo.mapName) maps.add(demo.mapName);
  return [...maps].sort();
}

/**
 * @param {DemoFilters} f
 * @returns {string}
 */
export function filtersKey(f) {
  return JSON.stringify([
    [...f.sizes],
    [...f.ranked],
    [...f.builds],
    [...f.maps],
    f.from,
    f.to,
    f.minKills,
    f.maxKills,
    [...f.hiddenAccounts],
    f.player,
  ]);
}
