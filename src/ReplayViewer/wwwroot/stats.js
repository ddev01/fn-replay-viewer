// @ts-check
// The statistics page: fetches every parsed match while it is open and draws what stats-model.js
// makes of them. Nothing is fetched, computed or kept while it is closed.
import { $, api, setPressed } from "./dom.js";
import { escapeHtml, formatTime } from "./format.js";
import { state } from "./state.js";
import { computeStats } from "./stats-model.js";

/** @typedef {import("./stats-model.js").Stats} Stats */
/** @typedef {import("./stats-model.js").Group} Group */
/** @typedef {{ label: string, value: string, note?: string }} Tile */

/** @type {"all" | "br" | "reload"} */
let mode = "all";
/** @type {number | null} */
let limit = 100;
/** @type {MatchDocument[] | null} */
let matches = null;
/** Bumped by every load and close, so a response that comes back late is dropped. */
let loadId = 0;
/** Where the match page was scrolled to when this page replaced it. */
let matchScroll = 0;

/** @returns {boolean} */
function isOpen() {
  return !$("stats").hidden;
}

/** @param {boolean} open */
export function setStatsOpen(open) {
  if (open === isOpen()) return;
  if (open) matchScroll = scrollY;
  // Hiding the section would drop a focus inside it.
  else if ($("stats").contains(document.activeElement)) $("toggle-stats").focus({ preventScroll: true });
  // app.css hides the match page for as long as this section is shown.
  $("stats").hidden = !open;
  $("toggle-stats").setAttribute("aria-expanded", String(open));
  if (open) {
    refreshStats();
    return;
  }
  loadId += 1;
  matches = null;
  $("stats-body").innerHTML = "";
  scrollTo(0, matchScroll);
}

/** @param {string} text @param {boolean} [retry] */
function showMessage(text, retry) {
  $("stats-message").textContent = text;
  $("stats-retry").hidden = !retry;
}

/** Loads the matches again if the page is open: a delete or an account switch may have happened. */
export async function refreshStats() {
  if (!isOpen()) return;
  loadId += 1;
  const id = loadId;
  // What is already here is redrawn first, so a switched-off account goes away at once.
  renderStats();
  if (!matches) showMessage("Loading…");
  try {
    const data = await api("GET", "/api/stats/matches");
    if (id !== loadId) return;
    // A response cut off half-way parses to an empty object.
    if (!Array.isArray(data)) throw new Error("The response was incomplete.");
    matches = data;
    renderStats();
  } catch (err) {
    if (id !== loadId) return;
    // Numbers already on screen stay; the message says they were not updated.
    showMessage(`Could not load the statistics. ${err instanceof Error ? err.message : err}`, true);
  }
}

/**
 * @param {number} part
 * @param {number} whole
 * @returns {string}
 */
function percent(part, whole) {
  return whole ? `${Math.round((100 * part) / whole)}%` : "–";
}

/**
 * @param {number | null} value
 * @param {number} digits
 * @returns {string}
 */
function decimal(value, digits) {
  return value == null ? "–" : value.toFixed(digits);
}

/**
 * A bar as SVG: its width is an attribute, which the page's Content-Security-Policy allows.
 * @param {number} part
 * @param {number} whole
 * @returns {string}
 */
function percentBar(part, whole) {
  const width = whole ? (100 * part) / whole : 0;
  return `<span class="stats-rate"><svg viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true" focusable="false"><rect width="${width}" height="1" /></svg><span>${percent(part, whole)}</span></span>`;
}

/**
 * @param {string} caption
 * @param {string[]} heads HTML
 * @param {string[][]} rows HTML; the first cell of each row is its header
 * @returns {string}
 */
function table(caption, heads, rows) {
  const body = rows.length
    ? rows
        .map(
          ([head, ...cells]) =>
            `<tr><th scope="row">${head}</th>${cells.map((cell) => `<td>${cell}</td>`).join("")}</tr>`
        )
        .join("")
    : `<tr><td class="none" colspan="${heads.length}">Not enough games yet</td></tr>`;
  return `
    <div class="stats-card"><table>
      <caption>${caption}</caption>
      <thead><tr>${heads.map((head) => `<th scope="col">${head}</th>`).join("")}</tr></thead>
      <tbody>${body}</tbody>
    </table></div>`;
}

/**
 * @param {string} caption
 * @param {string} head
 * @param {Group[]} groups
 * @returns {string}
 */
function groupTable(caption, head, groups) {
  return table(
    caption,
    [head, "Games", "Win rate", "Avg place"],
    groups
      .filter((group) => group.games > 0)
      .map((group) => [
        escapeHtml(group.label),
        String(group.games),
        percentBar(group.wins, group.placed),
        decimal(group.avgPlacement, 1),
      ])
  );
}

/**
 * @param {string} caption
 * @param {import("./stats-model.js").Rival[]} people
 * @returns {string}
 */
function fightTable(caption, people) {
  return table(
    caption,
    ["Player", "Elims", "Knocks"],
    people.map((p) => [escapeHtml(p.name), String(p.elims), String(p.knocks)])
  );
}

/** @param {Tile[]} list @returns {string} */
function tiles(list) {
  return `<dl class="stats-tiles">${list
    .map(
      ({ label, value, note }) =>
        `<div class="stats-card"><dt>${label}</dt><dd>${value}</dd>${note ? `<dd class="note">${note}</dd>` : ""}</div>`
    )
    .join("")}</dl>`;
}

/** @param {string} title @param {string} content @returns {string} */
function section(title, content) {
  return `<section><h3>${title}</h3>${content}</section>`;
}

/** @param {...string} tables @returns {string} */
function grid(...tables) {
  return `<div class="stats-grid">${tables.join("")}</div>`;
}

/** @param {number} n @param {string} noun @returns {string} */
function count(n, noun) {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/** @param {Stats} s @returns {string} */
function statsMarkup(s) {
  const outplaced = `<abbr title="Games where your team placed higher than theirs">Outplaced</abbr>`;
  return [
    tiles([
      { label: "Games", value: String(s.games) },
      { label: "Win rate", value: percent(s.wins, s.placed), note: `${s.wins} of ${s.placed}` },
      { label: "Average placement", value: decimal(s.avgPlacement, 1) },
      {
        label: "Elims per death",
        value: decimal(s.deaths ? s.elims / s.deaths : null, 2),
        note: `${count(s.elims, "elim")}, ${count(s.deaths, "death")}`,
      },
      { label: "Elims per minute", value: decimal(s.elimsPerMinute, 2) },
      {
        label: "Average first elim",
        value: s.avgFirstElim == null ? "–" : `about ${formatTime(s.avgFirstElim)}`,
        note: `in ${count(s.firstElimGames, "game")}`,
      },
    ]),
    section(
      "Players",
      grid(
        table(
          "Played with",
          ["Player", "Games", "Win rate", "Avg place"],
          s.playedWith.map((p) => [
            escapeHtml(p.name),
            String(p.games),
            percent(p.wins, p.placed),
            decimal(p.avgPlacement, 1),
          ])
        ),
        table(
          "Played against",
          ["Player", "Games", outplaced],
          s.playedAgainst.map((p) => [
            escapeHtml(p.name),
            String(p.games),
            p.judged ? `${p.outplaced} of ${p.judged} (${percent(p.outplaced, p.judged)})` : "–",
          ])
        ),
        fightTable("You eliminated", s.downedByYou),
        fightTable("Eliminated you", s.downedYou)
      )
    ),
    section(
      "Trends",
      grid(
        groupTable("By mode", "Mode", s.byMode),
        groupTable("By map", "Map", s.byMap),
        groupTable("By squad size", "Squad", s.bySquad),
        groupTable("By weekday", "Day", s.byWeekday),
        groupTable("By time of day", "Time", s.byHour),
        groupTable("By how long you lasted", "Lasted", s.bySurvival)
      )
    ),
    grid(
      section(
        "Streaks",
        tiles([
          { label: "Best win streak", value: String(s.bestWinStreak) },
          { label: "Current win streak", value: String(s.currentWinStreak) },
          { label: "Longest run without a win", value: count(s.longestDrySpell, "game") },
        ]) + grid(groupTable("Your next game in the same session", "Next game", [s.afterWin, s.afterLoss]))
      ),
      section(
        "Fights",
        tiles([
          {
            label: "Knocks you finished yourself",
            value: percent(s.knocksFinished, s.knocks),
            note: `${s.knocksFinished} of ${s.knocks}`,
          },
        ]) +
          grid(
            table(
              "Longest finishes",
              ["Player", "Distance", "Date"],
              s.longest.map((f) => [
                escapeHtml(f.name),
                `${Math.round(f.metres)} m`,
                f.recordedAt ? escapeHtml(new Date(f.recordedAt).toLocaleDateString()) : "–",
              ])
            )
          )
      ),
      section(
        "Lobbies",
        tiles([{ label: "Bots", value: percent(s.botShare ?? 0, s.botShare == null ? 0 : 1) }]) +
          grid(
            table(
              "Opponents by platform",
              ["Platform", "Players", "Share"],
              s.platforms.map((p) => [escapeHtml(p.label), String(p.players), percentBar(p.share, 1)])
            )
          )
      )
    ),
  ].join("");
}

function renderStats() {
  const { hiddenAccounts } = state.filters;
  $("stats-hidden").hidden = hiddenAccounts.size === 0;
  if (!matches) return;
  const stats = computeStats(matches, { mode, limit, hiddenAccounts });
  let message = "";
  if (matches.length === 0) message = "No games yet.";
  else if (stats.games === 0) message = "No games match these filters.";
  showMessage(message);
  $("stats-body").innerHTML = stats.games ? statsMarkup(stats) : "";
}

/**
 * @param {string} groupId
 * @param {(value: string) => void} pick
 */
function bindChoice(groupId, pick) {
  const buttons = $(groupId).querySelectorAll("button");
  buttons.forEach((button) =>
    button.addEventListener("click", () => {
      buttons.forEach((b) => setPressed(b, b === button));
      pick(button.value);
      renderStats();
    })
  );
}

/** Wires the page's button, filters and retry; called once at startup. */
export function initStats() {
  $("toggle-stats").addEventListener("click", () => setStatsOpen(!isOpen()));
  $("stats-retry").addEventListener("click", () => {
    // The button is about to disappear; without this the keyboard focus would go with it.
    $("stats").focus();
    refreshStats();
  });
  bindChoice("stats-mode", (value) => {
    mode = value === "br" || value === "reload" ? value : "all";
  });
  bindChoice("stats-range", (value) => {
    limit = value ? Number(value) : null;
  });
}
