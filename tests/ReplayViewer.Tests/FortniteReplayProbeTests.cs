namespace ReplayViewer.Tests;

public class FortniteReplayProbeTests
{
    // These two need a real .replay in the Demos folder, so they skip on CI.
    [Fact]
    public void Parses_a_local_demo_when_present()
    {
        var snapshot = ReadNewestFinished();
        Assert.SkipWhen(snapshot is null, "No finished replay in the Demos folder.");
        Assert.NotEmpty(snapshot!.Players);
    }

    [Fact]
    public void Owner_timeline_does_not_repeat_the_same_elim()
    {
        var snapshot = ReadNewestFinished();
        Assert.SkipWhen(snapshot is null, "No finished replay in the Demos folder.");

        var you = snapshot!.Players.FirstOrDefault(p => p.IsReplayOwner);
        Assert.SkipWhen(you is null, "The newest replay has no replay owner.");
        var rows = snapshot
            .Events.Where(e =>
                string.Equals(e.ActorId, you.EpicId, StringComparison.OrdinalIgnoreCase)
                || string.Equals(e.TargetId, you.EpicId, StringComparison.OrdinalIgnoreCase)
            )
            .OrderBy(e => e.TimeSeconds)
            .ToArray();

        var repeats = rows.GroupBy(e =>
                (
                    e.Kind,
                    Actor: e.ActorId ?? e.ActorName,
                    Target: e.TargetId ?? e.TargetName,
                    Bucket: Math.Floor(e.TimeSeconds)
                )
            )
            .Where(g => g.Count() > 1)
            .Select(g => g.Key)
            .ToArray();
        Assert.Empty(repeats);
    }

    /// <summary>
    /// Newest replay that actually parses. While Fortnite is recording, the newest file is
    /// half written and is rejected, so this walks down the list rather than taking the top.
    /// </summary>
    private static ParsedReplaySnapshot? ReadNewestFinished()
    {
        var demos = DemosFolder.DefaultPath;
        if (!Directory.Exists(demos))
        {
            return null;
        }

        foreach (
            var info in Directory
                .EnumerateFiles(demos, "*.replay", SearchOption.TopDirectoryOnly)
                .Select(p => new FileInfo(p))
                .Where(i => i.Exists && i.Length > 1024)
                .OrderByDescending(i => i.LastWriteTimeUtc)
        )
        {
            try
            {
                // Throw instead of the default Environment.Exit(3), which would end the test host.
                var probe = new FortniteReplayProbe
                {
                    OnStall = () => throw new UnreadableReplayException("stalled"),
                };
                var snapshot = probe.Read(info.FullName);
                // Some finished replays never record an owner, and the Owner_timeline test
                // needs one, so keep looking rather than taking the newest blindly.
                if (snapshot.Players.Any(p => p.IsReplayOwner))
                {
                    return snapshot;
                }
            }
            catch (Exception ex) when (ex is ReplayStillWritingException or UnreadableReplayException)
            {
                // Truncated or unreadable; try the next one down.
            }
        }

        return null;
    }
}
