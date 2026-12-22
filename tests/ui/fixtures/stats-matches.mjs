// GET /api/stats/matches payload: 120 generated MatchDocuments, newest first. Every third one is a
// Battle Royale game (100 players), the rest are Reload; every tenth is a win.
// They come in pairs an hour apart, so each pair is one session.
const ME = "8a1f2b3c4d5e6f708192a3b4c5d6e7f8";
const id = (n) => n.toString(16).padStart(32, "0");
export const HTML_NAME = '<img src=x onerror="document.title=1">';
const NAMES = [HTML_NAME, "Bolt", "Rook", "A very long display name 32 chars", "ナイト", "Sable"];
const PLATFORMS = ["PC", "PlayStation", "Xbox", "Switch"];

const player = (n, i) => ({
  epicId: id(n),
  name: NAMES[n - 1] ?? `Player ${n}`,
  platform: PLATFORMS[(n + i) % 4],
  kills: n % 3,
  isYou: false,
  isBot: n % 5 === 0,
  disconnected: false,
  anonymous: false,
  fill: "none",
});

export default Array.from({ length: 120 }, (_, i) => {
  const br = i % 3 === 0;
  const place = i % 10 === 0 ? 1 : 2 + (i % 17);
  const foe = { targetId: id(3 + (i % 4)), targetName: "x", targetTeam: 1 };
  const me = { actorId: ME, actorName: "Nova", actorTeam: 0 };
  return {
    sourceFile: `game-${i}.replay`,
    scrapedAt: "2026-11-01T09:00:00+00:00",
    playlist: br ? "Playlist_NoBuildBR_Duo" : "Playlist_Habanero_NoBuild_PiperBoot_Squads",
    mapName: br
      ? undefined
      : ["Reload - Surf City", "Reload - Venture", "Reload - Oasis"][i % 4] || undefined,
    recordedAt: new Date(Date.UTC(2026, 9, 31, 20) - (i * 5 - (i % 2) * 4) * 3600e3).toISOString(),
    durationSeconds: 150 + ((i * 97) % 1000),
    teamPlacement: place,
    teams: [
      {
        teamIndex: 0,
        placement: place,
        players: [
          { ...player(900, i), epicId: ME, name: "Nova", isYou: true, isBot: false, kills: i % 7 },
        ].concat(player(1 + (i % 2), i)),
      },
      {
        teamIndex: 1,
        placement: place === 1 ? 2 : i % 2 ? 1 : 40,
        players: Array.from({ length: br ? 98 : 38 }, (__, n) => player(n + 3, i)),
      },
    ],
    events: [
      { timeSeconds: 160, kind: "knock", ...me, ...foe, distance: 900 + i * 210 },
      { timeSeconds: 170, kind: i % 3 ? "finish" : "knock", ...me, ...foe, distance: 900 + i * 210 },
      {
        timeSeconds: 300,
        kind: place === 1 ? "knock" : "finish",
        actorId: id(3 + (i % 3)),
        actorName: "x",
        actorTeam: 1,
        targetId: ME,
        targetName: "Nova",
        targetTeam: 0,
      },
    ],
  };
});
