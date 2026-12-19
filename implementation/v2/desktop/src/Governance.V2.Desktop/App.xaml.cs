using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows;
using System.Windows.Threading;
using Governance.V2.CoreClient.Services;
using Governance.V2.CoreClient.ViewModels;

namespace Governance.V2.Desktop;

public partial class App : Application
{
    private StdioCoreBridgeClient? _bridgeClient;
    private Mutex? _instanceMutex;
    private bool _ownsMutex;

    protected override async void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        DispatcherUnhandledException += OnDispatcherUnhandledException;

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

        var effectiveDataDir = Path.GetFullPath(
            string.IsNullOrWhiteSpace(dataDir)
                ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Governance", "v2")
                : dataDir);

        var mutexName = BuildInstanceMutexName(effectiveDataDir);
        _instanceMutex = new Mutex(initiallyOwned: true, name: mutexName, createdNew: out _ownsMutex);
        if (!_ownsMutex)
        {
            _instanceMutex.Dispose();
            _instanceMutex = null;
            if (smokeExitMs is null or <= 0)
            {
                MessageBox.Show(
                    "Governance V2 Workspace is already running for this data directory.",
                    "Governance V2 Workspace",
                    MessageBoxButton.OK,
                    MessageBoxImage.Information);
            }
            Shutdown(2);
            return;
        }

        var bridgePath = ResolveBridgePath();
        _bridgeClient = new StdioCoreBridgeClient(bridgePath, dataDir);
        var vm = new WorkspaceViewModel(_bridgeClient);

        var window = new MainWindow(vm);
        MainWindow = window;
        window.Show();

        if (!File.Exists(bridgePath))
        {
            vm.ReportStartupError($"Core Desktop Bridge not found at '{bridgePath}'. Re-run the V2 installer or verify installation files.");
        }
        else
        {
            _ = vm.InitializeWorkspaceAsync();
        }

        if (smokeExitMs is > 0)
        {
            await Task.Delay(smokeExitMs.Value);
            Shutdown(0);
        }
    }

    protected override void OnExit(ExitEventArgs e)
    {
        try
        {
            _bridgeClient?.DisposeAsync().AsTask().GetAwaiter().GetResult();
        }
        catch
        {
            // Ignore shutdown races
        }
        finally
        {
            if (_ownsMutex && _instanceMutex is not null)
            {
                try { _instanceMutex.ReleaseMutex(); } catch { }
            }
            _instanceMutex?.Dispose();
            _instanceMutex = null;
            base.OnExit(e);
        }
    }

    private void OnDispatcherUnhandledException(object sender, DispatcherUnhandledExceptionEventArgs e)
    {
        MessageBox.Show(
            $"Unexpected Governance UI error:\n{e.Exception.Message}",
            "Governance V2 Workspace Error",
            MessageBoxButton.OK,
            MessageBoxImage.Error);
        e.Handled = true;
    }

    private static string BuildInstanceMutexName(string normalizedDataDir)
    {
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(normalizedDataDir.ToUpperInvariant()));
        return $"Local\\GovernanceV2Desktop_{Convert.ToHexString(hash)[..16]}";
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
