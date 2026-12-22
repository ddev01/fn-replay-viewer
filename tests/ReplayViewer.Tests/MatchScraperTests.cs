namespace ReplayViewer.Tests;

public sealed class MatchScraperTests : IDisposable
{
    private readonly string _root = Path.Combine(
        Path.GetTempPath(),
        "ReplayViewerTests",
        Guid.NewGuid().ToString("N")
    );

    private readonly string _demos;
    private readonly string _cache;
    private readonly MatchCacheIndex _index;
    private int _parses;
    private Func<Task<MatchDocument>> _parse;

    public MatchScraperTests()
    {
        _demos = Path.Combine(_root, "demos");
        _cache = Path.Combine(_root, "cache");
        Directory.CreateDirectory(_demos);
        _index = new MatchCacheIndex(Path.Combine(_root, "index"));
        _parse = () => Task.FromResult(Match());
    }

    public void Dispose() => Directory.Delete(_root, recursive: true);

    [Fact]
    public async Task A_parsed_match_is_cached_and_the_second_open_skips_the_parse()
    {
        var path = WriteReplay("a.replay");
        var scraper = NewScraper();

        var first = await scraper.ScrapeAsync(path, TestContext.Current.CancellationToken);
        var second = await scraper.ScrapeAsync(path, TestContext.Current.CancellationToken);

        Assert.False(first.Cached);
        Assert.True(second.Cached);
        Assert.Equal(1, _parses);
    }

    [Fact]
    public async Task Deleting_a_replay_removes_the_file_its_cache_and_its_listing()
    {
        var path = WriteReplay("gone.replay");
        var other = WriteReplay("kept.replay");
        var scraper = NewScraper();
        await scraper.ScrapeAsync(path, TestContext.Current.CancellationToken);

        var key = _index.CacheKeyFor("gone.replay")!;
        Assert.True(MatchCache.Exists(_cache, key));

        var result = scraper.DeleteDemos(["gone.replay", "../escape.replay"]);

        Assert.Equal(["gone.replay"], result.Deleted);
        Assert.Equal(["../escape.replay"], result.Failed);
        Assert.False(File.Exists(path));
        Assert.True(File.Exists(other));
        Assert.False(MatchCache.Exists(_cache, key));
        Assert.DoesNotContain(scraper.ListDemos(), d => d.Name == "gone.replay");
    }

    [Fact]
    public async Task Statistics_get_saved_matches_without_creative_and_only_your_events()
    {
        var scraper = NewScraper();
        MatchEvent Finish(double at, string actor, string target) =>
            new(at, EventKind.Finish, actor, actor, target, target, null, null, null, null, null);
        var you = new RosterPlayer("you", "You", null, 1, true, false, false, false, FillStatus.None);
        var match = Match() with
        {
            Playlist = "Playlist_Habanero_NoBuild_OmegaEntrust_Duos",
            Teams = [new TeamRoster(1, 1, [you])],
            Events = [Finish(10, "YOU", "a"), Finish(20, "a", "b"), Finish(30, "b", "you"), Finish(40, "c", "d")],
        };
        _parse = () => Task.FromResult(match);
        var gone = WriteReplay("reload.replay");
        await RunBackfillAsync(scraper);
        _parse = () => Task.FromResult(match with { MapName = "Creative" });
        WriteReplay("creative.replay");
        await RunBackfillAsync(scraper);

        // Fortnite dropping the file keeps the match; deleting it in the app removes it.
        File.Delete(gone);
        var only = Assert.Single(scraper.StatsMatches());
        scraper.DeleteDemos(["reload.replay"]);

        Assert.Equal("reload.replay", only.SourceFile);
        Assert.Equal("Reload - Doomsday", only.MapName);
        Assert.Equal([10, 30, 40], only.Events.Select(e => e.TimeSeconds));
        Assert.Empty(scraper.StatsMatches());
    }

    [Theory]
    [InlineData("session", "session", 1)]
    [InlineData("session", "other", 2)]
    [InlineData(null, null, 2)] // nothing says these are the same game
    public async Task A_copied_replay_counts_once_in_the_statistics(string? first, string? second, int expected)
    {
        var scraper = NewScraper();
        foreach (var (name, session) in new[] { ("a.replay", first), ("a - Copy.replay", second) })
        {
            _parse = () => Task.FromResult(Match() with { Playlist = "Playlist_NoBuildBR_Duo", GameSessionId = session });
            WriteReplay(name);
            await RunBackfillAsync(scraper);
        }

        Assert.Equal(expected, scraper.StatsMatches().Count());
    }

    [Fact]
    public async Task A_replay_the_parser_stalls_on_is_refused_without_parsing_again()
    {
        var path = WriteReplay("stall.replay");
        _parse = () => throw new UnreadableReplayException("stalls") { IsPermanent = true };
        var scraper = NewScraper();

        await Assert.ThrowsAsync<UnreadableReplayException>(() =>
            scraper.ScrapeAsync(path, TestContext.Current.CancellationToken)
        );
        await Assert.ThrowsAsync<UnreadableReplayException>(() =>
            scraper.ScrapeAsync(path, TestContext.Current.CancellationToken)
        );

        Assert.Equal(1, _parses);
    }

    [Fact]
    public async Task A_transient_failure_is_not_remembered_so_the_next_open_parses_again()
    {
        var path = WriteReplay("locked.replay");
        _parse = () => throw new UnreadableReplayException("file in use");
        var scraper = NewScraper();

        await Assert.ThrowsAsync<UnreadableReplayException>(() =>
            scraper.ScrapeAsync(path, TestContext.Current.CancellationToken)
        );
        _parse = () => Task.FromResult(Match());
        var retry = await scraper.ScrapeAsync(path, TestContext.Current.CancellationToken);

        Assert.False(retry.Cached);
        Assert.Equal(2, _parses);
        Assert.DoesNotContain(scraper.ListDemos(), d => d.Unreadable);
    }

    [Fact]
    public async Task Backfill_does_not_brand_a_replay_broken_after_a_transient_failure()
    {
        WriteReplay("busy.replay");
        _parse = () => throw new IOException("sharing violation");
        var scraper = NewScraper();

        await RunBackfillAsync(scraper);
        await RunBackfillAsync(scraper);

        Assert.DoesNotContain(scraper.ListDemos(), d => d.Unreadable);
        // Retried later, not on every pass: each retry costs a process start.
        Assert.Equal(1, _parses);
    }

    [Fact]
    public async Task Backfill_takes_a_just_written_replay_as_soon_as_it_is_unlocked()
    {
        var path = WriteReplay("fresh.replay");
        var scraper = NewScraper();

        using (new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
        {
            await RunBackfillAsync(scraper);
        }

        Assert.Equal(0, _parses);
        await RunBackfillAsync(scraper);
        Assert.Equal(1, _parses);
    }

    [Fact]
    public async Task Backfill_marks_a_replay_broken_after_a_timeout()
    {
        WriteReplay("slow.replay");
        _parse = () => throw new TimeoutException("slow");
        var scraper = NewScraper();

        await RunBackfillAsync(scraper);

        Assert.Contains(scraper.ListDemos(), d => d.Unreadable);
    }

    [Theory]
    [InlineData(420, 420)] // joined seven minutes into the match: show when the recording began
    [InlineData(-3600, -3600)] // Creative: the parsed time is an hour late
    [InlineData(172800, 0)] // a downloaded file's last write is not the end of the recording
    public async Task The_start_shown_is_when_the_recording_began(int joinedAfter, int expected)
    {
        var path = WriteReplay("late.replay");
        var matchStart = new DateTimeOffset(File.GetLastWriteTimeUtc(path), TimeSpan.Zero)
            .AddSeconds(-(joinedAfter + 450));
        _parse = () => Task.FromResult(Match() with { RecordedAt = matchStart, DurationSeconds = 450 });
        var scraper = NewScraper();
        var shown = matchStart.AddSeconds(expected);

        var parsed = await scraper.ScrapeAsync(path, TestContext.Current.CancellationToken);
        var cached = await scraper.ScrapeAsync(path, TestContext.Current.CancellationToken);
        var listed = Assert.Single(scraper.ListDemos()).RecordedAt;
        File.Delete(path);
        var deleted = await scraper.ScrapeAsync(path, TestContext.Current.CancellationToken);

        Assert.Equal(shown, parsed.Match.RecordedAt);
        Assert.Equal(shown, cached.Match.RecordedAt);
        Assert.Equal(shown, listed);
        Assert.Equal(shown, deleted.Match.RecordedAt);
        Assert.Equal(shown, Assert.Single(scraper.ListDemos()).RecordedAt);
    }

    [Fact]
    public async Task A_bad_path_is_an_invalid_path_not_a_server_error()
    {
        var scraper = NewScraper();

        await Assert.ThrowsAsync<InvalidReplayPathException>(() =>
            scraper.ScrapeAsync(Path.Combine(_root, "outside.replay"), TestContext.Current.CancellationToken)
        );
    }

    [Fact]
    public void The_index_survives_a_write_failure()
    {
        // The directory is a file, so the index cannot be written.
        var blocker = Path.Combine(_root, "blocker");
        File.WriteAllText(blocker, "x");
        var index = new MatchCacheIndex(blocker);
        var replay = new DemoListItem("a.replay", "a.replay", 10, DateTimeOffset.UtcNow);

        index.Save(replay, "key", Match());

        Assert.NotNull(index.Get(replay, "key"));
    }

    private MatchScraper NewScraper() =>
        new(
            _demos,
            _cache,
            _index,
            (_, _, _) =>
            {
                _parses++;
                return _parse();
            }
        );

    private string WriteReplay(string name)
    {
        var path = Path.Combine(_demos, name);
        File.WriteAllBytes(path, new byte[2048]);
        return path;
    }

    private static async Task RunBackfillAsync(MatchScraper scraper)
    {
        scraper.StartBackfill();
        var deadline = DateTime.UtcNow.AddSeconds(10);
        while (scraper.BackfillRunning && DateTime.UtcNow < deadline)
        {
            await Task.Delay(20, TestContext.Current.CancellationToken);
        }

        Assert.False(scraper.BackfillRunning);
    }

    private static MatchDocument Match() =>
        new("x.replay", DateTimeOffset.UtcNow, null, null, null, null, null, null, null, [], []);
}
