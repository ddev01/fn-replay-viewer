namespace ReplayViewer.Core;

public enum EventKind
{
    Knock,
    Finish,
    SelfElim,
    Revive,
}

public enum FillStatus
{
    None,
    Fill,
    Unknown,
}

public sealed record ParsedReplaySnapshot(
    string SourceFileName,
    string? Playlist,
    int? TeamSize,
    DateTimeOffset? RecordedAt,
    double? SafeZonesStartTime,
    OwnerStatsSnapshot? OwnerStats,
    IReadOnlyList<PlayerSnapshot> Players,
    IReadOnlyList<TeamSnapshot> Teams,
    IReadOnlyList<EventSnapshot> Events,
    double? DurationSeconds = null,
    bool IsCreative = false,
    string? GameSessionId = null
);

public sealed record OwnerStatsSnapshot(
    int? Eliminations,
    double? DamageDealt,
    double? Accuracy,
    int? Assists,
    int? Revives,
    int? DamageTaken
);

public sealed record PlayerSnapshot(
    string? EpicId,
    string? DisplayName,
    string? RawPlatform,
    bool IsReplayOwner,
    bool IsBot,
    bool Disconnected,
    bool Anonymous,
    int? TeamIndex,
    int? Placement,
    string? PartyOwnerId,
    int? Kills,
    int? PlayerNumber = null
);

public sealed record TeamSnapshot(int TeamIndex, int? Placement);

public sealed record EventSnapshot(
    double TimeSeconds,
    EventKind Kind,
    string? ActorId,
    string? ActorName,
    string? TargetId,
    string? TargetName,
    string? Weapon,
    double? Distance,
    string? Cause
);

public sealed record MatchDocument(
    string SourceFile,
    DateTimeOffset ScrapedAt,
    string? Playlist,
    int? TeamSize,
    DateTimeOffset? RecordedAt,
    int? YourPlacement,
    int? TeamPlacement,
    double? SafeZonesStartTime,
    OwnerStatsSnapshot? OwnerStats,
    IReadOnlyList<TeamRoster> Teams,
    IReadOnlyList<MatchEvent> Events,
    double? DurationSeconds = null,
    string? MapName = null,
    string? GameSessionId = null
);

public sealed record TeamRoster(
    int TeamIndex,
    int? Placement,
    IReadOnlyList<RosterPlayer> Players
);

public sealed record RosterPlayer(
    string? EpicId,
    string Name,
    string? Platform,
    int Kills,
    bool IsYou,
    bool IsBot,
    bool Disconnected,
    bool Anonymous,
    FillStatus Fill,
    int? PlayerNumber = null,
    int? Placement = null
);

public sealed record MatchEvent(
    double TimeSeconds,
    EventKind Kind,
    string? ActorId,
    string? ActorName,
    string? TargetId,
    string? TargetName,
    string? Weapon,
    double? Distance,
    string? Cause,
    int? ActorTeam,
    int? TargetTeam
);

public sealed record DemoListItem(
    string Name,
    string Path,
    long Length,
    DateTimeOffset LastWriteUtc,
    string? MapName = null,
    string? Playlist = null,
    DateTimeOffset? RecordedAt = null,
    double? DurationSeconds = null,
    int? Placement = null,
    int? Elims = null,
    bool Cached = false,
    int? TotalPlayers = null,
    bool Unreadable = false,
    string? AccountId = null,
    string? AccountName = null,
    IReadOnlyList<string>? Players = null
);

public sealed record ScrapeResult(MatchDocument Match, bool Cached);

/// <summary>Names removed (replay file and cached copy) and names that could not be.</summary>
public sealed record DeleteResult(IReadOnlyList<string> Deleted, IReadOnlyList<string> Failed);

public interface IMatchScraper
{
    bool BackfillRunning { get; }

    IReadOnlyList<DemoListItem> ListDemos();

    IEnumerable<MatchDocument> StatsMatches();

    DeleteResult DeleteDemos(IReadOnlyList<string> names);

    Task<ScrapeResult> ScrapeAsync(string? replayPath, CancellationToken cancellationToken);

    void StartBackfill();
}
