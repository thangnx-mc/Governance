using System.Windows;

namespace Governance.Host;

public partial class App : Application
{
    private DesktopHostCoordinator? _coordinator;

    protected override async void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        var opts = ParseArgs(e.Args);
        _coordinator = new DesktopHostCoordinator(opts);

        var startRes = await _coordinator.StartOrActivateAsync();
        if (!startRes.Ok)
        {
            if (!opts.HeadlessNoUi)
            {
                MessageBox.Show(
                    startRes.Error ?? "Failed to start Governance Desktop Host.",
                    "Governance Desktop Host",
                    MessageBoxButton.OK,
                    MessageBoxImage.Error);
            }
            Shutdown(1);
            return;
        }

        // If we merely focused an existing Console or relaunched against an existing Host, exit this duplicate Host invocation cleanly.
        if (startRes.Mode is "focused_existing" or "reused_existing_bff")
        {
            Shutdown(0);
            return;
        }

        await _coordinator.RunUntilQuitAsync();
        Shutdown(0);
    }

    private static DesktopHostOptions ParseArgs(string[] args)
    {
        var opts = new DesktopHostOptions();
        for (var i = 0; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "--runtime-dir" when i + 1 < args.Length:
                    opts.RuntimeDir = args[++i];
                    break;
                case "--install-root" when i + 1 < args.Length:
                    opts.InstallRoot = args[++i];
                    break;
                case "--port" when i + 1 < args.Length && int.TryParse(args[i + 1], out var p):
                    opts.Port = p;
                    i++;
                    break;
                case "--broker-port" when i + 1 < args.Length && int.TryParse(args[i + 1], out var bp):
                    opts.BrokerPort = bp;
                    i++;
                    break;
                case "--headless-no-ui":
                    opts.HeadlessNoUi = true;
                    break;
            }
        }
        return opts;
    }
}
