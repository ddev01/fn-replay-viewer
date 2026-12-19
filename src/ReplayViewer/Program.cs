using System.Net;
using ReplayViewer.Core;

namespace ReplayViewer;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        // A parse runs in a child process so a replay the parser stalls on can be killed.
        if (
            args.Length >= 3
            && string.Equals(args[0], ReplayParseProcess.Switch, StringComparison.OrdinalIgnoreCase)
        )
        {
            return ReplayParseCommand.Run(args[1], args[2], args.Length > 3 ? args[3] : null);
        }

        if (HasSwitch(args, UpdateInstaller.InstallSwitch))
        {
            // The app being replaced may still be exiting; its exe cannot be replaced until it is.
            if (UpdateInstaller.WaitPid(args) is { } parent)
            {
                UpdateInstaller.WaitForExit(parent, TimeSpan.FromSeconds(30));
            }

            var exitCode = Install();
            // A failed install still relaunches: the old files were restored, and no app running
            // is worse than an old app running.
            if (HasSwitch(args, UpdateInstaller.RelaunchSwitch))
            {
                RelaunchOrRollBack();
            }

            return exitCode;
        }

        if (HasSwitch(args, "--uninstall"))
        {
            InstallLayout.RemoveStartup();
            InstallLayout.RemoveStartMenuShortcut();
            FileLog.Info("removed Replay Viewer startup registration");
            return 0;
        }

        using var instance = SingleInstance.TryAcquire();
        if (instance is null)
        {
            SingleInstance.OpenBrowser();
            return 0;
        }

        // A verified update staged by a previous run is applied here, before the UI starts, so
        // updating never interrupts a session. The payload's --install relaunches the app.
        var installed = AppPaths.Default.InstalledExePath;
        if (
            !AppConfig.IsDev
            && string.Equals(Environment.ProcessPath, installed, StringComparison.OrdinalIgnoreCase)
            && UpdateChecker.TryGetPending(out var pendingVersion, out var pendingExe)
        )
        {
            UpdateChecker.MarkApplied();
            // A payload staged before a newer version was installed by hand would be a downgrade.
            if (!AppVersion.IsNewer(pendingVersion, AppConfig.Version))
            {
                FileLog.Info($"dropping staged update {pendingVersion}: not newer than {AppConfig.Version}");
            }
            else
            {
                try
                {
                    UpdateInstaller.Apply(pendingExe, installed);
                    FileLog.Info($"applying staged update {pendingVersion}");
                    return 0;
                }
                catch (Exception ex) when (ex is System.ComponentModel.Win32Exception or InvalidOperationException)
                {
                    // Start normally: the payload is cleared below and the next check stages it again.
                    FileLog.Error($"could not start staged update {pendingVersion}", ex);
                }
            }
        }

        // No ready marker here means any payload still pending is a leftover of an update that
        // already applied (the app starts it from there); it is a full copy of the old version.
        // Nothing is staging yet, so this cannot delete a download in progress.
        if (!UpdateChecker.TryGetPending(out _, out _))
        {
            UpdateChecker.ClearPending();
        }

        // Versions before the pending folder moved out of %TEMP% left their payload there.
        UpdateChecker.ClearPending(Path.Combine(Path.GetTempPath(), "ReplayViewerPending"));
        AppPaths.Default.EnsureDirectories();
        ReplayFileAccess.SweepLegacyCopies(
            Path.Combine(Path.GetTempPath(), "ReplayViewer"),
            TimeSpan.FromHours(1)
        );
        ApplicationConfiguration.Initialize();
        var scraper = new MatchScraper();
        // Read once. Absent or invalid means linking is off: the routes 404 and nothing goes out.
        var linking = LinkingConfig.Load(LinkingConfig.DefaultPath);
        // LinkingRoutes first: MatchRoutes claims every /api/ path.
        IHttpRoute[] routes = [new LinkingRoutes(linking), new MatchRoutes(scraper, linking is not null)];
        var host = new ListenerHost(routes);
        try
        {
            host.Start();
        }
        catch (HttpListenerException ex)
        {
            FileLog.Error("failed to bind loopback listener", ex);
            MessageBox.Show(
                $"Could not listen on {AppPaths.ListenPrefix}\n{ex.Message}\n\n"
                    + "Another app, or Replay Viewer running for another signed-in Windows user, "
                    + "is probably using this port. Close it or sign that user out, then start Replay Viewer again.",
                "Replay Viewer",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error
            );
            host.Dispose();
            return 1;
        }

        // Bound and serving, so this version works: the previous one's backups can go. The exe's
        // goes first because it is what the installer's rollback watch looks for.
        try
        {
            File.Delete(installed + InstallPayload.BackupSuffix);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
        InstallPayload.DeleteBackups(AppPaths.Default.RootDirectory, InstallLayout.PreservedDirectoryNames);
        scraper.StartBackfill();
        var tray = new TrayApp(host);
        Application.Run(tray);
        return 0;
    }

    private static bool HasSwitch(string[] args, string name) =>
        args.Any(a => string.Equals(a, name, StringComparison.OrdinalIgnoreCase));

    private static int Install()
    {
        try
        {
            var paths = AppPaths.Default;
            var source = Path.GetDirectoryName(Environment.ProcessPath) ?? AppContext.BaseDirectory;
            InstallLayout.CopyToInstallDir(source, paths);
            // Startup is owned by the installer's autostart task and the tray toggle, so an
            // update never re-enables it. A legacy logon task is migrated, not dropped.
            if (LogonTask.Exists())
            {
                InstallLayout.RegisterStartup(paths);
            }

            FileLog.Info($"installed to {paths.InstalledExePath}");
            return 0;
        }
        catch (Exception ex)
        {
            FileLog.Error("install failed", ex);
            return 1;
        }
    }

    /// <summary>
    /// Starts the installed exe and watches it for up to 10 s. Once bound to its port it deletes
    /// the exe's ".old" backup; exiting while that backup is still there means the new version is
    /// broken, so the previous version is put back and started instead.
    /// </summary>
    private static void RelaunchOrRollBack()
    {
        var paths = AppPaths.Default;
        var exeBackup = paths.InstalledExePath + InstallPayload.BackupSuffix;
        using var app = Relaunch();
        var deadline = DateTime.UtcNow.AddSeconds(10);
        while (app is not null && File.Exists(exeBackup) && DateTime.UtcNow < deadline)
        {
            if (!app.WaitForExit(250) || !File.Exists(exeBackup))
            {
                continue;
            }

            FileLog.Info($"new version exited with {app.ExitCode} before it started listening; rolling back");
            try
            {
                InstallPayload.RestoreBackups(paths.RootDirectory, InstallLayout.PreservedDirectoryNames);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                FileLog.Error("rollback failed", ex);
                return;
            }

            Relaunch()?.Dispose();
            return;
        }
    }

    private static System.Diagnostics.Process? Relaunch()
    {
        try
        {
            return System.Diagnostics.Process.Start(
                new System.Diagnostics.ProcessStartInfo(AppPaths.Default.InstalledExePath)
                {
                    UseShellExecute = false,
                }
            );
        }
        catch (Exception ex) when (ex is System.ComponentModel.Win32Exception or InvalidOperationException)
        {
            FileLog.Error("could not relaunch after install", ex);
            return null;
        }
    }
}
