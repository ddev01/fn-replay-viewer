namespace ReplayViewer.Tests;

public sealed class InstallPayloadTests : IDisposable
{
    private static readonly string[] Preserved = ["logs", "skins", "keep.json"];
    private readonly string _root = Path.Combine(
        Path.GetTempPath(),
        "ReplayViewerTests",
        Guid.NewGuid().ToString("N")
    );

    private string Source => Path.Combine(_root, "source");

    private string Destination => Path.Combine(_root, "destination");

    public InstallPayloadTests() => Directory.CreateDirectory(_root);

    public void Dispose()
    {
        try
        {
            Directory.Delete(_root, recursive: true);
        }
        catch (IOException)
        {
        }
    }

    [Fact]
    public void Sync_copies_new_files_and_overwrites_changed_ones()
    {
        Write(Path.Combine(Source, "ReplayViewer.exe"), "v2");
        Write(Path.Combine(Source, "wwwroot", "app.css"), "new");
        Write(Path.Combine(Destination, "ReplayViewer.exe"), "v1");

        InstallPayload.Sync(Source, Destination, Preserved);

        Assert.Equal("v2", Read(Path.Combine(Destination, "ReplayViewer.exe")));
        Assert.Equal("new", Read(Path.Combine(Destination, "wwwroot", "app.css")));
    }

    [Fact]
    public void Sync_removes_stale_files_and_directories_but_keeps_user_data()
    {
        Write(Path.Combine(Source, "ReplayViewer.exe"), "v2");
        Write(Path.Combine(Destination, "ReplayViewer.exe"), "v1");
        Write(Path.Combine(Destination, "old.dll"), "stale");
        Write(Path.Combine(Destination, "wwwroot", "old.svg"), "stale");
        Write(Path.Combine(Destination, "unins000.dat"), "installer");
        Write(Path.Combine(Destination, "logs", "replay-viewer.log"), "log");
        Write(Path.Combine(Destination, "skins", "hero.png"), "skin");
        Write(Path.Combine(Destination, "keep.json"), "owner file");

        InstallPayload.Sync(Source, Destination, Preserved);
        InstallPayload.DeleteBackups(Destination, Preserved);

        Assert.True(File.Exists(Path.Combine(Destination, "keep.json")));

        Assert.False(File.Exists(Path.Combine(Destination, "old.dll")));
        Assert.Empty(Directory.EnumerateFiles(Path.Combine(Destination, "wwwroot")));
        Assert.True(File.Exists(Path.Combine(Destination, "unins000.dat")));
        Assert.True(File.Exists(Path.Combine(Destination, "logs", "replay-viewer.log")));
        Assert.True(File.Exists(Path.Combine(Destination, "skins", "hero.png")));
    }

    [Fact]
    public void Sync_is_a_no_op_when_source_equals_destination()
    {
        Write(Path.Combine(Source, "ReplayViewer.exe"), "v1");

        InstallPayload.Sync(Source, Source, Preserved);

        Assert.True(File.Exists(Path.Combine(Source, "ReplayViewer.exe")));
    }

    [Fact]
    public void Debug_symbols_are_not_installed()
    {
        Write(Path.Combine(Source, "ReplayViewer.exe"), "v2");
        Write(Path.Combine(Source, "ReplayViewer.pdb"), "symbols");

        InstallPayload.Sync(Source, Destination, Preserved);

        Assert.True(File.Exists(Path.Combine(Destination, "ReplayViewer.exe")));
        Assert.False(File.Exists(Path.Combine(Destination, "ReplayViewer.pdb")));
    }

    [Fact]
    public void Preserved_directories_survive_even_when_the_payload_lacks_them()
    {
        Write(Path.Combine(Source, "ReplayViewer.exe"), "v2");
        Write(Path.Combine(Destination, "logs", "deep", "old.log"), "log");

        InstallPayload.Sync(Source, Destination, Preserved);

        Assert.True(File.Exists(Path.Combine(Destination, "logs", "deep", "old.log")));
    }

    [Fact]
    public void Nested_stale_directories_are_removed_recursively()
    {
        Write(Path.Combine(Source, "ReplayViewer.exe"), "v2");
        Write(Path.Combine(Destination, "wwwroot", "app.css"), "stale");
        Write(Path.Combine(Destination, "wwwroot", "icons", "old.svg"), "stale");

        InstallPayload.Sync(Source, Destination, Preserved);
        InstallPayload.DeleteBackups(Destination, Preserved);
        // The emptied directory goes on the next sync, once its backups are gone.
        InstallPayload.Sync(Source, Destination, Preserved);

        Assert.False(Directory.Exists(Path.Combine(Destination, "wwwroot")));
    }

    [Fact]
    public void Locked_stale_file_is_kept_and_logged()
    {
        Write(Path.Combine(Source, "ReplayViewer.exe"), "v2");
        var locked = Path.Combine(Destination, "old.dll");
        Write(locked, "stale");
        var messages = new List<string>();

        using (new FileStream(locked, FileMode.Open, FileAccess.Read, FileShare.None))
        {
            InstallPayload.Sync(Source, Destination, Preserved, messages.Add);
        }

        Assert.True(File.Exists(locked));
        Assert.Contains(messages, m => m.Contains("could not remove stale file", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Copy_waits_for_the_old_version_to_exit()
    {
        Write(Path.Combine(Source, "ReplayViewer.exe"), "v2");
        var destinationFile = Path.Combine(Destination, "ReplayViewer.exe");
        Write(destinationFile, "v1");
        var hold = new FileStream(destinationFile, FileMode.Open, FileAccess.Read, FileShare.None);
        var release = Task.Run(
            async () =>
            {
                await Task.Delay(800, TestContext.Current.CancellationToken);
                hold.Dispose();
            },
            TestContext.Current.CancellationToken
        );

        try
        {
            InstallPayload.Sync(Source, Destination, Preserved);
        }
        finally
        {
            await release;
            hold.Dispose();
        }

        Assert.Equal("v2", Read(destinationFile));
    }

    [Fact]
    public void A_failed_swap_restores_every_file_and_leaves_no_temp_files()
    {
        Write(Path.Combine(Source, "a.txt"), "A2");
        Write(Path.Combine(Source, "b.txt"), "B2");
        Write(Path.Combine(Destination, "a.txt"), "A1");
        var blocked = Path.Combine(Destination, "b.txt");
        Write(blocked, "B1");

        // b.txt cannot be replaced, so a.txt (already swapped by then) must go back to A1.
        using (new FileStream(blocked, FileMode.Open, FileAccess.Read, FileShare.None))
        {
            Assert.Throws<IOException>(() =>
                InstallPayload.Sync(Source, Destination, Preserved, null, 2, TimeSpan.FromMilliseconds(10))
            );
        }

        Assert.Equal("A1", Read(Path.Combine(Destination, "a.txt")));
        Assert.Equal("B1", Read(blocked));
        Assert.Empty(Directory.EnumerateFiles(Destination, "*.new"));
        Assert.Empty(Directory.EnumerateFiles(Destination, "*.old"));
    }

    [Fact]
    public void A_successful_sync_keeps_backups_until_they_are_deleted()
    {
        Write(Path.Combine(Source, "a.txt"), "A2");
        Write(Path.Combine(Destination, "a.txt"), "A1");
        Write(Path.Combine(Destination, "logs", "x.old"), "user data");

        InstallPayload.Sync(Source, Destination, Preserved);

        Assert.Equal("A2", Read(Path.Combine(Destination, "a.txt")));
        Assert.Equal(["a.txt", "a.txt.old"], Directory.EnumerateFiles(Destination).Select(Path.GetFileName).Order());

        InstallPayload.DeleteBackups(Destination, Preserved);

        Assert.Equal(["a.txt"], Directory.EnumerateFiles(Destination).Select(Path.GetFileName));
        Assert.True(File.Exists(Path.Combine(Destination, "logs", "x.old")));
    }

    [Fact]
    public void Restoring_backups_brings_the_previous_version_back()
    {
        Write(Path.Combine(Source, "ReplayViewer.exe"), "v2");
        Write(Path.Combine(Source, "wwwroot", "index.html"), "new page");
        Write(Path.Combine(Destination, "ReplayViewer.exe"), "v1");
        Write(Path.Combine(Destination, "wwwroot", "index.html"), "old page");
        Write(Path.Combine(Destination, "wwwroot", "gone.js"), "only in v1");
        Write(Path.Combine(Destination, "logs", "keep.old"), "user data");

        InstallPayload.Sync(Source, Destination, Preserved);
        InstallPayload.RestoreBackups(Destination, Preserved);

        Assert.Equal("v1", Read(Path.Combine(Destination, "ReplayViewer.exe")));
        Assert.Equal("old page", Read(Path.Combine(Destination, "wwwroot", "index.html")));
        Assert.Equal("only in v1", Read(Path.Combine(Destination, "wwwroot", "gone.js")));
        Assert.Empty(Directory.EnumerateFiles(Destination, "*.old", SearchOption.TopDirectoryOnly));
        Assert.Empty(Directory.EnumerateFiles(Path.Combine(Destination, "wwwroot"), "*.old"));
        Assert.True(File.Exists(Path.Combine(Destination, "logs", "keep.old")));
    }

    [Fact]
    public void Blank_arguments_are_rejected()
    {
        Assert.Throws<ArgumentNullException>(() => InstallPayload.Sync(null!, Destination, Preserved));
        Assert.Throws<ArgumentException>(() => InstallPayload.Sync("  ", Destination, Preserved));
        Assert.Throws<ArgumentNullException>(() => InstallPayload.Sync(Source, null!, Preserved));
        Assert.Throws<ArgumentNullException>(() => InstallPayload.Sync(Source, Destination, null!));
    }

    private static void Write(string path, string content)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, content);
    }

    private static string Read(string path) => File.ReadAllText(path);
}
