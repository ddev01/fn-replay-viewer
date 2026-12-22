// @ts-check
// Page bootstrap: scraping a replay, the URL, the update banner and event wiring. The match logic is
// in model.js, rendering in view.js and the Demos panel in demos.js.
import { $, $input, api, setPressed, showStatus, tabButtons } from "./dom.js";
import {
  initDemoTools,
  isDemoNameHidden,
  loadDemos,
  newestOpenableDemo,
  onOpenDemo,
  pageInDemos,
  refreshDemoFlags,
  refreshDemos,
  renderDemos,
  setDemosOpen,
} from "./demos.js";
import { idsEqual } from "./format.js";
import { closeLinkDialog, loadReplayLinks, renderLinkInfo } from "./linking.js";
import { render, renderTimeline } from "./view.js";
import { saveHideBots, state } from "./state.js";
import { initStats, refreshStats, setStatsOpen } from "./stats.js";

const REPLAY_PARAM = "replay";

/** @returns {string | null} */
function replayFromUrl() {
  return new URLSearchParams(location.search).get(REPLAY_PARAM);
}

/**
 * Keeps the address bar on the replay being viewed, so back, forward and the browser's history
 * can reach it. push adds an entry; the default replaces the current one.
 * @param {string | null} name
 * @param {boolean} [push]
 */
function setReplayUrl(name, push) {
  const url = new URL(location.href);
  if (name) url.searchParams.set(REPLAY_PARAM, name);
  else url.searchParams.delete(REPLAY_PARAM);
  if (url.href === location.href) return;
  history[push ? "pushState" : "replaceState"](null, "", url);
}

/** @type {boolean} */
let scraping = false;

/**
 * A click that arrived while a scrape was running; the last one wins.
 * @type {{ path: string, name: string | undefined, push: boolean } | null}
 */
let queuedScrape = null;

/**
 * With no match on screen a failed scrape would leave a blank page and one status line, so say what
 * happened and offer the two ways forward.
 * @param {string} message
 */
function showEmpty(message) {
  if (state.match) return;
  $("empty-text").textContent = message;
  $("empty").hidden = false;
}

/** The app exited or the listener is gone; leaving "Scraping…" or a blank page up would be a lie. */
function showUnreachable() {
  showStatus("Could not reach Replay Viewer.");
  showEmpty("Could not reach Replay Viewer. Is it still running in the tray?");
}

/**
 * Opens the newest replay the sidebar lists. With an account switched off the server's own pick
 * could be one of its replays, so it is only asked when nothing is hidden.
 */
function openNewest() {
  const newest = newestOpenableDemo();
  if (newest) return scrape(newest.path, newest.name);
  if (state.filters.hiddenAccounts.size === 0) return scrape("");
  showEmpty("No replay to show from the accounts that are switched on.");
  return undefined;
}

/**
 * @param {string} path
 * @param {string} [name]
 * @param {boolean} [push] add a history entry instead of replacing the current one
 */
async function scrape(path, name, push) {
  // Two overlapping scrapes race: whichever response arrives last wins, so the roster can
  // show a different demo than the one clicked last. Guard here, not on the button, because
  // the Demos panel calls this directly. Back and forward are real navigation, so the last one
  // is run once the current scrape finishes rather than dropped.
  if (scraping) {
    queuedScrape = { path, name, push: push === true };
    return;
  }
  scraping = true;
  const previousFile = state.currentFile;
  if (name) {
    state.currentFile = name;
    renderDemos();
  }
  // A cached match comes back in ~18ms; flashing "Scraping…" for that reads as a glitch, so
  // the banner only appears once the wait is long enough to notice.
  const bannerDelay = setTimeout(() => showStatus("Scraping…"), 250);
  try {
    const res = await fetch("/api/scrape", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: path || "" }),
    });
    /** @type {Partial<MatchDocument> & Partial<ApiError>} */
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      state.currentFile = previousFile;
      setReplayUrl(previousFile);
      renderDemos();
      const message = data.error || `Scrape failed (${res.status})`;
      showStatus(message);
      showEmpty(message);
      return;
    }
    const cached = res.headers.get("x-replay-cached") === "1";
    showStatus(cached ? "" : "Done", cached ? undefined : 2500);
    state.match = /** @type {MatchDocument} */ (data);
    state.linkData = null;
    closeLinkDialog();
    state.currentFile = state.match.sourceFile || name || null;
    state.focusTeam = null;
    state.focusPlayerId = null;
    state.teamSelected = new Set();
    setReplayUrl(state.currentFile, push);
    render();
    renderDemos();
    loadDemos();
    linkReplay(state.match);
  } catch {
    showUnreachable();
  } finally {
    clearTimeout(bannerDelay);
    scraping = false;
    const next = queuedScrape;
    queuedScrape = null;
    if (next) scrape(next.path, next.name, next.push);
  }
}

/**
 * With linking on, asks once what is known about this replay's players and redraws their rows.
 * @param {MatchDocument} match
 */
async function linkReplay(match) {
  if (!state.linking) return;
  if (await loadReplayLinks(match)) {
    renderLinkInfo();
    refreshDemoFlags();
  }
}

/**
 * Shows the update banner when the app has an update waiting. Silent updates apply on the next
 * launch, so this is the way to take one immediately.
 */
async function loadUpdateBanner() {
  try {
    /** @type {UpdateInfo} */
    const info = await api("GET", "/api/update");
    if (!info.staged && !info.available) return;
    const version = info.stagedVersion || info.available || "";
    $("update-title").textContent = info.staged
      ? `Version ${version} is ready to install`
      : `Version ${version} is available`;
    $("update-detail").textContent = info.staged
      ? "It installs by itself the next time Replay Viewer starts."
      : "Downloading in the background.";
    $("update-banner").hidden = false;
  } catch {
    /* the banner is optional: the tray still handles updates */
  }
}

onOpenDemo((demo) => {
  setStatsOpen(false);
  scrape(demo.path, demo.name, true);
});

/** Closed without opening a replay: an open statistics page may now be out of date. */
function closeDemos() {
  setDemosOpen(false);
  refreshStats();
}

$("update-apply").addEventListener("click", async () => {
  const button = /** @type {HTMLButtonElement} */ ($("update-apply"));
  button.disabled = true;
  try {
    await api("POST", "/api/update/apply");
    $("update-detail").textContent = "Restarting Replay Viewer…";
  } catch (err) {
    // The server's 409 says "No update is ready."; a dead listener says it could not be reached.
    $("update-detail").textContent = err instanceof Error ? err.message : String(err);
    button.disabled = false;
  }
});
// The empty state can follow a failed start (nothing loaded at all), so try the whole start again.
$("empty-retry").addEventListener("click", () => {
  $("empty").hidden = true;
  startPage(loadDemos());
});
$("empty-demos").addEventListener("click", () => setDemosOpen(true));

$input("hide-bots").checked = state.hideBots;
$input("hide-bots").addEventListener("change", () => {
  state.hideBots = $input("hide-bots").checked;
  saveHideBots(state.hideBots);
  render();
});
$("sort-placement").addEventListener("click", () => {
  state.sort = "placement";
  render();
});
$("sort-kills").addEventListener("click", () => {
  state.sort = "kills";
  render();
});
$("toggle-demos").addEventListener("click", () => setDemosOpen(!state.demosOpen));
$("close-demos").addEventListener("click", closeDemos);
$("demos-backdrop").addEventListener("click", closeDemos);
$("demos-panel").addEventListener("scroll", pageInDemos);
initDemoTools();
initStats();
["only-you", "flt-kills", "flt-knocks", "flt-deaths", "team-kills", "team-knocks", "team-deaths"].forEach(
  (id) => $input(id).addEventListener("change", renderTimeline)
);
tabButtons().forEach((btn) => {
  btn.addEventListener("click", () => {
    const tab = btn.dataset.tab;
    if (tab === "game" || tab === "you" || tab === "team") state.tab = tab;
    tabButtons().forEach((b) => {
      setPressed(b, b === btn);
    });
    render();
  });
});

document.addEventListener("keydown", (ev) => {
  if (ev.key !== "Escape") return;
  if (state.demosOpen) {
    closeDemos();
  } else if (!$("stats").hidden) {
    setStatsOpen(false);
    $("toggle-stats").focus({ preventScroll: true });
  }
});
window.addEventListener("focus", () => refreshDemos(true));
document.addEventListener("visibilitychange", () => refreshDemos(true));
document.addEventListener("mousemove", () => refreshDemos(false));
document.addEventListener("wheel", () => refreshDemos(false));
document.addEventListener("keydown", () => refreshDemos(false));

fetch("/api/config")
  .then((res) => (res.ok ? res.json() : null))
  .then((/** @type {ApiConfig | null} */ cfg) => {
    // The tab title is the only on-page sign of a local dev build.
    if (cfg && cfg.dev) {
      document.title = "Replay Viewer (dev)";
    }
    if (cfg && cfg.nameFnPublicUrl) state.nameFnPublicUrl = String(cfg.nameFnPublicUrl).replace(/\/$/, "");
    // The roster may already be on screen without the pencils, so draw it again.
    if (cfg && cfg.linking === true) {
      state.linking = true;
      if (state.match) {
        render();
        linkReplay(state.match);
      }
    }
  })
  .catch(() => {
    /* config is optional: no NameFN links when the endpoint is down */
  });
loadUpdateBanner();
// Show what the server already has, so reloading stays on the same replay. The URL wins when it
// names a replay: that covers a browser restart, where the server has nothing cached yet. With
// neither, open the newest replay the sidebar lists: the server's own pick only looks at files in
// the Demos folder, so it fails when the listed replays are cached copies of deleted files.
// Anything from an account the user switched off is skipped, so it can never be what shows first.
/** @param {Promise<void>} demosLoad */
async function start(demosLoad) {
  // Not api(): a 404 here is the normal "nothing opened yet", not an error.
  const res = await fetch("/api/match");
  /** @type {MatchDocument | null} */
  const last = res.ok ? await res.json() : null;
  await demosLoad;
  const match = last && !isDemoNameHidden(last.sourceFile) ? last : null;
  let wanted = replayFromUrl();
  if (wanted && isDemoNameHidden(wanted)) {
    wanted = null;
    setReplayUrl(null);
  }
  if (match) {
    state.match = match;
    state.currentFile = match.sourceFile || null;
    render();
    renderDemos();
    linkReplay(match);
  }
  if (match && (!wanted || idsEqual(match.sourceFile, wanted))) {
    setReplayUrl(state.currentFile);
    return undefined;
  }
  if (wanted) return scrape(wanted);
  return openNewest();
}
/** @param {Promise<void>} demosLoad */
function startPage(demosLoad) {
  // Only /api/match can throw here: the listener is gone before anything was shown.
  start(demosLoad).catch(showUnreachable);
}
startPage(loadDemos());

window.addEventListener("popstate", () => {
  setStatsOpen(false);
  const wanted = replayFromUrl();
  if (wanted) scrape(wanted);
  else openNewest();
});
