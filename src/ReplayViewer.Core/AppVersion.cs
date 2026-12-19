namespace ReplayViewer.Core;

public static class AppVersion
{
    public static bool IsNewer(string tag, string current) =>
        TryParse(tag, out var remote) && Version.TryParse(current, out var local) && remote > local;

    /// <summary>Parses a release tag such as "v1.2.3".</summary>
    public static bool TryParse(
        string tag,
        [System.Diagnostics.CodeAnalysis.NotNullWhen(true)] out Version? version
    )
    {
        var t = tag.Trim();
        if (t.StartsWith('v') || t.StartsWith('V'))
        {
            t = t[1..];
        }

        return Version.TryParse(t, out version);
    }
}
