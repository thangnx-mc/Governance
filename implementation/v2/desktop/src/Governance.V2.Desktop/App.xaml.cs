using System.IO;
using System.Windows;
using Governance.V2.CoreClient.Services;
using Governance.V2.CoreClient.ViewModels;

namespace Governance.V2.Desktop;

public partial class App : Application
{
    private StdioCoreBridgeClient? _bridgeClient;

    protected override async void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);

        string? dataDir = null;
        int? smokeExitMs = null;

        for (int i = 0; i < e.Args.Length; i++)
        {
            if (e.Args[i] == "--data-dir" && i + 1 < e.Args.Length)
            {
                dataDir = e.Args[++i];
            }
            else if (e.Args[i] == "--smoke-exit-ms" && i + 1 < e.Args.Length && int.TryParse(e.Args[++i], out var ms))
            {
                smokeExitMs = ms;
            }
        }

        var bridgePath = ResolveBridgePath();
        _bridgeClient = new StdioCoreBridgeClient(bridgePath, dataDir);
        var vm = new WorkspaceViewModel(_bridgeClient);

        var window = new MainWindow(vm);
        MainWindow = window;
        window.Show();

        _ = vm.InitializeWorkspaceAsync();

        if (smokeExitMs is > 0)
        {
            await Task.Delay(smokeExitMs.Value);
            Shutdown(0);
        }
    }

    protected override async void OnExit(ExitEventArgs e)
    {
        if (_bridgeClient is not null)
        {
            await _bridgeClient.DisposeAsync();
        }
        base.OnExit(e);
    }

    private static string ResolveBridgePath()
    {
        var dir = AppContext.BaseDirectory;
        for (int depth = 0; depth < 8 && dir is not null; depth++)
        {
            var candidate = Path.Combine(dir, "bridge", "core-desktop-bridge.js");
            if (File.Exists(candidate)) return candidate;
            var repoCandidate = Path.Combine(dir, "implementation", "v2", "desktop", "bridge", "core-desktop-bridge.js");
            if (File.Exists(repoCandidate)) return repoCandidate;
            dir = Directory.GetParent(dir)?.FullName;
        }
        return Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "bridge", "core-desktop-bridge.js"));
    }
}
