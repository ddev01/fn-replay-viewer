using ReplayViewer.Core;

namespace ReplayViewer;

internal sealed class MatchScraper : IMatchScraper
{
    // Well under what MatchCache keeps, so a pass never evicts what it just parsed: a fresh replay
    // is skipped, and only new replays are parsed.
    private const int BackfillTake = 200;

    // A replay that stops moving through its data chunks means a stuck parser: the child notices
    // that in about two seconds. This is only the backstop for a child that wedges some other way.
    private static readonly TimeSpan ParseTimeout = TimeSpan.FromSeconds(60);

    // A failure that may be a locked file rather than a bad replay is retried, but not on every
    // pass: each retry costs a process start.
    private static readonly TimeSpan TransientRetryAfter = TimeSpan.FromMinutes(30);

    internal delegate Task<MatchDocument> ParseReplay(
        string path,
        TimeSpan timeout,
        CancellationToken cancellationToken
    );

    private readonly string _demos;
    private readonly string _cacheRoot;
    private readonly MatchCacheIndex _index;
    private readonly ParseReplay _parse;
    private readonly object _gate = new();
    private readonly Dictionary<string, DateTime> _retryAfter = new(StringComparer.OrdinalIgnoreCase);
    private Task? _backfill;

    public MatchScraper(
        string? demosFolder = null,
        string? cacheRoot = null,
        MatchCacheIndex? index = null,
        ParseReplay? parse = null
    )
    {
        _demos = demosFolder ?? DemosFolder.DefaultPath;
        _cacheRoot = cacheRoot ?? MatchCache.DefaultRoot;
        _index = index ?? MatchCacheIndex.Default;
        _parse = parse ?? ReplayParseProcess.ParseAsync;
    }

    public bool BackfillRunning
    {
        get
        {
            lock (_gate)
            {
                return _backfill is { IsCompleted: false };
            }
        }
    }

    public IReadOnlyList<DemoListItem> ListDemos()
    {
        var replays = DemoCatalog
            .ListAll(_demos)
            .Select(WithIndex)
            .ToList();
        var onDisk = replays
            .Select(replay => replay.Name)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);

        // A replay Fortnite deleted is still openable while its match is cached.
        // shortcut: the key cannot be re-derived without the file, so this can serve a match
        // cached by an older version; drop entries when the cache format changes.
        foreach (var entry in _index.All())
        {
            if (
                entry.Failed
                || entry.CacheKey is null
                || onDisk.Contains(entry.Name)
                || !MatchCache.Exists(_cacheRoot, entry.CacheKey)
            )
            {
                continue;
            }

            replays.Add(
                new DemoListItem(
                    entry.Name,
                    Path.Combine(_demos, entry.Name),
                    entry.Length,
                    new DateTimeOffset(entry.LastWriteTicks, TimeSpan.Zero),
                    MapNames.ForPlaylist(entry.Playlist) ?? entry.MapName,
                    entry.Playlist,
                    RecordingStart(
                        entry.RecordedAt,
                        new DateTimeOffset(entry.LastWriteTicks, TimeSpan.Zero),
                        entry.DurationSeconds
                    ),
                    entry.DurationSeconds,
                    entry.Placement,
                    entry.Elims,
                    Cached: true,
                    TotalPlayers: entry.TotalPlayers,
                    AccountId: entry.AccountId,
                    AccountName: entry.AccountName,
                    Players: entry.Players
                )
            );
        }

        return replays.OrderByDescending(replay => replay.LastWriteUtc).ToArray();
    }

    /// <summary>
    /// Every saved non-Creative match for the statistics page, read one at a time as the response is
    /// written. Events are cut to the recorder's own plus the last one, which marks the end of the
    /// recording; the page does all the counting.
    /// </summary>
    public IEnumerable<MatchDocument> StatsMatches()
    {
        // A copied or renamed replay is a second entry for the same game: the newest one counts.
        var seen = new HashSet<(string Session, string? You)>();
        foreach (var entry in _index.All().OrderByDescending(entry => entry.LastWriteTicks))
        {
            // A Creative match may carry no playlist, so the map name decides.
            if (
                entry.Failed
                || entry.CacheKey is null
                || entry.MapName == "Creative"
                || !MatchCache.TryRead(_cacheRoot, entry.CacheKey, out var match)
                || match is null
                || match.Playlist is null
                || match.MapName == "Creative"
            )
            {
                continue;
            }

            var you = match.Teams.SelectMany(t => t.Players).FirstOrDefault(p => p.IsYou)?.EpicId;
            if (!string.IsNullOrEmpty(match.GameSessionId) && !seen.Add((match.GameSessionId, you)))
            {
                continue;
            }

            var last = match.Events.Count > 0 ? match.Events.MaxBy(e => e.TimeSeconds) : null;
            yield return WithRecordingStart(match, new DateTimeOffset(entry.LastWriteTicks, TimeSpan.Zero)) with
            {
                SourceFile = entry.Name,
                MapName = MapNames.ForPlaylist(match.Playlist) ?? match.MapName,
                Events = match.Events
                    .Where(e => ReferenceEquals(e, last) || IsSameId(e.ActorId, you) || IsSameId(e.TargetId, you))
                    .ToArray(),
            };
        }
    }

    private static bool IsSameId(string? id, string? you) =>
        you is not null && string.Equals(id, you, StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// Deletes the replay file from the Demos folder and its cached match. This is the only place
    /// the app writes to Demos, and only for names the user picked. A file Fortnite still holds
    /// open fails and keeps its cache so the replay stays listed.
    /// </summary>
    public DeleteResult DeleteDemos(IReadOnlyList<string> names)
    {
        var root = Path.GetFullPath(_demos);
        var deleted = new List<string>();
        var failed = new List<string>();
        foreach (var name in names.Distinct(StringComparer.OrdinalIgnoreCase))
        {
            try
            {
                var full = ReplayPaths.ResolveInside(root, name);
                // Top level only, like the list: a nested path is never a listed replay.
                if (!string.Equals(Path.GetDirectoryName(full), root.TrimEnd(Path.DirectorySeparatorChar), StringComparison.OrdinalIgnoreCase))
                {
                    throw new InvalidReplayPathException("Replay path is not in the Demos folder.");
                }

                File.Delete(full);
                var key = _index.CacheKeyFor(name);
                if (key is not null)
                {
                    MatchCache.Delete(_cacheRoot, key);
                }

                _index.Remove(name);
                deleted.Add(name);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidReplayPathException)
            {
                failed.Add(name);
            }
        }

        return new DeleteResult(deleted, failed);
    }

    public async Task<ScrapeResult> ScrapeAsync(
        string? replayPath,
        CancellationToken cancellationToken
    )
    {
        if (!string.IsNullOrWhiteSpace(replayPath) && TryCachedOnly(replayPath, out var cachedOnly))
        {
            StartBackfill();
            var name = Path.GetFileName(replayPath);
            var written = _index.All()
                .Where(entry => string.Equals(entry.Name, name, StringComparison.OrdinalIgnoreCase))
                .Select(entry => (DateTimeOffset?)new DateTimeOffset(entry.LastWriteTicks, TimeSpan.Zero))
                .FirstOrDefault();
            return new ScrapeResult(WithRecordingStart(cachedOnly!, written), Cached: true);
        }

        var path = Resolve(replayPath);
        var replay = Describe(path);

        try
        {
            if (ReplayHeader.TryInspect(path, out var header) && header.IsLive)
            {
                throw new LiveReplayException();
            }
        }
        catch (IOException)
        {
            // The game still holds a lock on a replay it is recording: that is "still writing",
            // not a server fault.
            throw new ReplayStillWritingException();
        }

        // A cached match skips the copy and the parse, which is the whole point: 0.5-3s saved.
        var cacheKey = MatchCache.KeyFor(path);
        if (
            cacheKey is not null
            && MatchCache.TryRead(_cacheRoot, cacheKey, out var cached)
            && cached is not null
        )
        {
            _index.Save(replay, cacheKey, cached);
            // Opening a cached match is still a user action: catch up any games played since
            // the last backfill.
            StartBackfill();
            return new ScrapeResult(WithRecordingStart(cached, replay.LastWriteUtc), Cached: true);
        }

        // A replay the parser stalls on cannot be read by any mode, so refuse it instead of
        // making every click wait for the timeout again.
        if (_index.Get(replay, cacheKey) is { Failed: true })
        {
            throw new UnreadableReplayException(
                "The replay parser stops part-way through this file, so it cannot be opened."
            );
        }

        MatchDocument parsed;
        try
        {
            parsed = await _parse(path, ParseTimeout, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception ex) when (IsPermanent(ex))
        {
            _index.SaveFailure(replay, cacheKey);
            throw;
        }

        SaveIfUnchanged(replay, cacheKey, parsed);
        StartBackfill();
        return new ScrapeResult(WithRecordingStart(parsed, replay.LastWriteUtc), Cached: false);
    }

    private static MatchDocument WithRecordingStart(MatchDocument match, DateTimeOffset? written) =>
        written is { } at
            ? match with { RecordedAt = RecordingStart(match.RecordedAt, at, match.DurationSeconds) }
            : match;

    /// <summary>
    /// The parser's time is when the server's match began (minutes early for a match joined in
    /// progress) or, in Creative, a local time labelled UTC. The last write minus the length is
    /// when this recording began. The stored value stays as parsed, so entries already cached are
    /// corrected too.
    /// </summary>
    private static DateTimeOffset? RecordingStart(
        DateTimeOffset? parsedStart,
        DateTimeOffset written,
        double? durationSeconds
    )
    {
        if (parsedStart is not { } start || durationSeconds is not > 0)
        {
            return parsedStart;
        }

        // A last write a day or more away says nothing about the recording (a downloaded file).
        var recording = written.AddSeconds(-durationSeconds.Value);
        return (recording - start).Duration() < TimeSpan.FromDays(1) ? recording : start;
    }

    public void StartBackfill()
    {
        lock (_gate)
        {
            if (_backfill is { IsCompleted: false })
            {
                return;
            }

            _backfill = Task.Run(BackfillAsync);
        }
    }

    /// <summary>
    /// Entries written before accounts were stored get theirs from the cached match, for replays
    /// still on disk and for ones Fortnite already deleted alike, so nothing is re-parsed.
    /// </summary>
    private void RefreshAccounts()
    {
        foreach (var entry in _index.All())
        {
            if (entry.Failed || entry.CacheKey is null || entry.Schema != MatchCacheIndex.CurrentSchema - 1)
            {
                continue;
            }

            if (MatchCache.TryRead(_cacheRoot, entry.CacheKey, out var cached) && cached is not null)
            {
                _index.UpdateAccount(
                    entry.Name,
                    MatchCacheIndex.AccountOf(cached),
                    MatchCacheIndex.PlayersOf(cached)
                );
            }
        }
    }

    private async Task BackfillAsync()
    {
        RefreshAccounts();
        var replays = DemoCatalog.ListAll(_demos).Take(BackfillTake).ToArray();
        if (replays.Length == 0)
        {
            return;
        }

        var parsed = 0;
        foreach (var replay in replays)
        {
            var cacheKey = MatchCache.KeyFor(replay.Path);
            if (IsDeferred(replay.Name))
            {
                continue;
            }

            try
            {
                if (IsFresh(replay) && RefreshSummary(replay, cacheKey))
                {
                    continue;
                }

                if (replay.Length < 1024)
                {
                    continue;
                }

                // Still being recorded or locked by the game: look again on the next pass.
                try
                {
                    if (ReplayHeader.TryInspect(replay.Path, out var header) && header.IsLive)
                    {
                        continue;
                    }
                }
                catch (IOException)
                {
                    continue;
                }

                var match = await _parse(replay.Path, ParseTimeout, CancellationToken.None)
                    .ConfigureAwait(false);
                if (SaveIfUnchanged(replay, cacheKey, match))
                {
                    parsed++;
                }
            }
            catch (Exception ex)
            {
                FileLog.Info($"backfill skipped {replay.Name}: {ex.Message}");
                if (IsPermanent(ex))
                {
                    _index.SaveFailure(replay, cacheKey);
                }
                else
                {
                    lock (_gate)
                    {
                        _retryAfter[replay.Name] = DateTime.UtcNow + TransientRetryAfter;
                    }
                }
            }
        }

        if (parsed > 0)
        {
            FileLog.Info($"backfill: parsed {parsed}");
        }
    }

    /// <summary>Only a stall or a timeout says this exact file is bad; the rest may pass later.</summary>
    private static bool IsPermanent(Exception ex) =>
        ex is TimeoutException or UnreadableReplayException { IsPermanent: true };

    private bool IsDeferred(string name)
    {
        lock (_gate)
        {
            return _retryAfter.TryGetValue(name, out var until) && until > DateTime.UtcNow;
        }
    }

    /// <summary>
    /// Rebuilds a summary written by an older build from the cached match: the score row reads
    /// the roster. Returns false when only the replay file can supply what is missing.
    /// </summary>
    private bool RefreshSummary(DemoListItem replay, string? cacheKey)
    {
        var entry = _index.Get(replay, cacheKey);
        if (entry is null || entry.Schema >= MatchCacheIndex.CurrentSchema || cacheKey is null)
        {
            return true;
        }

        if (!MatchCache.TryRead(_cacheRoot, cacheKey, out var cached) || cached is null)
        {
            return false;
        }

        // A Creative match has no playlist; only the replay header says a match is Creative.
        if (cached.Playlist is null && cached.MapName is null)
        {
            return false;
        }

        // No placement in a normal match means the recorder is still unknown: the cached summary
        // does not keep the per-player placement that re-parsing would use.
        if (
            cached.Playlist is not null
            && cached.YourPlacement is null
            && cached.TeamPlacement is null
        )
        {
            return false;
        }

        _index.Save(replay, cacheKey, cached);
        return true;
    }

    /// <summary>
    /// Reads the cache for a replay whose .replay file is already gone. Returns false when the
    /// file is still there (the normal path handles it) or nothing is cached for it.
    /// </summary>
    private bool TryCachedOnly(string replayPath, out MatchDocument? match)
    {
        match = null;
        var path = ReplayPaths.ResolveInside(_demos, replayPath);
        if (File.Exists(path))
        {
            return false;
        }

        var key = _index.CacheKeyFor(Path.GetFileName(path));
        return key is not null
            && MatchCache.TryRead(_cacheRoot, key, out match)
            && match is not null;
    }

    private string Resolve(string? replayPath)
    {
        string path;
        if (string.IsNullOrWhiteSpace(replayPath))
        {
            var pick = LatestStableReplay.Pick(_demos);
            if (pick.StillWriting)
            {
                throw new ReplayStillWritingException();
            }

            if (string.IsNullOrWhiteSpace(pick.Path))
            {
                throw new FileNotFoundException("No completed replay found in the Demos folder.");
            }

            path = pick.Path;
        }
        else
        {
            path = ReplayPaths.ResolveInside(_demos, replayPath);
        }

        if (!File.Exists(path))
        {
            throw new FileNotFoundException("Replay file was not found.", path);
        }

        return path;
    }

    private static DemoListItem Describe(string path)
    {
        var info = new FileInfo(path);
        info.Refresh();
        return new DemoListItem(
            info.Name,
            info.FullName,
            info.Length,
            new DateTimeOffset(DateTime.SpecifyKind(info.LastWriteTimeUtc, DateTimeKind.Utc))
        );
    }

    private bool SaveIfUnchanged(DemoListItem before, string? cacheKey, MatchDocument match)
    {
        if (cacheKey is null || !Unchanged(before))
        {
            return false;
        }

        MatchCache.Write(_cacheRoot, cacheKey, match);
        _index.Save(before, cacheKey, match);
        return true;
    }

    private static bool Unchanged(DemoListItem before)
    {
        var after = Describe(before.Path);
        return after.Length == before.Length && after.LastWriteUtc == before.LastWriteUtc;
    }

    private DemoListItem WithIndex(DemoListItem replay)
    {
        var key = MatchCache.KeyFor(replay.Path);
        var entry = _index.Get(replay, key);
        // A file the parser stalls on has no map or scores; saying so beats a bare file name.
        if (entry is { Failed: true })
        {
            return replay with { Unreadable = true };
        }

        if (entry is null || key is null || !MatchCache.Exists(_cacheRoot, key))
        {
            return replay;
        }

        return replay with
        {
            Cached = true,
            MapName = MapNames.ForPlaylist(entry.Playlist) ?? entry.MapName,
            Playlist = entry.Playlist,
            RecordedAt = RecordingStart(entry.RecordedAt, replay.LastWriteUtc, entry.DurationSeconds),
            DurationSeconds = entry.DurationSeconds,
            Placement = entry.Placement,
            Elims = entry.Elims,
            TotalPlayers = entry.TotalPlayers,
            AccountId = entry.AccountId,
            AccountName = entry.AccountName,
            Players = entry.Players,
        };
    }

    private bool IsFresh(DemoListItem replay)
    {
        var key = MatchCache.KeyFor(replay.Path);
        var entry = _index.Get(replay, key);
        return entry is not null
            && (
                entry.Failed
                || (
                    key is not null
                    && entry.Schema >= MatchCacheIndex.CurrentSchema
                    && MatchCache.Exists(_cacheRoot, key)
                )
            );
    }
}
