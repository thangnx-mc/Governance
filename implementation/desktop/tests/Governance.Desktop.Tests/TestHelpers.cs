using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using Governance.Host;

namespace Governance.Desktop.Tests;

internal static class TestHelpers
{
    public static string FindRepoRoot()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        for (var i = 0; i < 10 && dir is not null; i++)
        {
            if (File.Exists(Path.Combine(dir.FullName, "implementation", "owner-console", "src", "server.js")))
            {
                return dir.FullName;
            }
            dir = dir.Parent;
        }
        throw new DirectoryNotFoundException("Could not locate Governance repository root.");
    }

    public static string MakeTempDir(string prefix)
    {
        var path = Path.Combine(Path.GetTempPath(), $"{prefix}{Guid.NewGuid():N}");
        Directory.CreateDirectory(path);
        return path;
    }

    public static int GetFreePort()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        return ((IPEndPoint)listener.LocalEndpoint).Port;
    }

    public static string ResolveNode() =>
        DesktopHostCoordinator.ResolveNodeExecutable(null)
        ?? throw new FileNotFoundException("node.exe not found on test host.");

    public static async Task ProvisionTestCredentialsAsync(string repoRoot, string credDir)
    {
        var manageScript = Path.Combine(repoRoot, "implementation", "extension-host", "bin", "manage-credential.js");
        foreach (var role in new[] { "owner", "worker", "pet", "extension" })
        {
            var psi = new ProcessStartInfo
            {
                FileName = ResolveNode(),
                Arguments = $"\"{manageScript}\" {role} provision --dir \"{credDir}\"",
                WorkingDirectory = repoRoot,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
            };
            using var proc = Process.Start(psi)!;
            await proc.WaitForExitAsync();
            if (proc.ExitCode != 0)
            {
                var err = await proc.StandardError.ReadToEndAsync();
                throw new InvalidOperationException($"Failed to provision test {role} credential: {err}");
            }
        }
    }

    public static async Task<Process> StartIsolatedServerAsync(string repoRoot, int port, int brokerPort, string stateDir, string credDir)
    {
        var serverScript = Path.Combine(repoRoot, "implementation", "owner-console", "src", "server.js");
        var psi = new ProcessStartInfo
        {
            FileName = ResolveNode(),
            Arguments = $"\"{serverScript}\"",
            WorkingDirectory = Path.GetDirectoryName(serverScript)!,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        psi.Environment["OWNER_CONSOLE_PORT"] = port.ToString();
        psi.Environment["BROKER_PORT"] = brokerPort.ToString();
        psi.Environment["BROKER_STATE_DIR"] = stateDir;
        psi.Environment["BROKER_CREDENTIAL_DIR"] = credDir;
        psi.Environment["GOVERNANCE_AUTOSTART"] = "0";

        var ready = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        var proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
        proc.OutputDataReceived += (_, e) =>
        {
            if (e.Data is not null && e.Data.Contains("listening on http://127.0.0.1:", StringComparison.Ordinal))
            {
                ready.TrySetResult(e.Data);
            }
        };
        proc.Exited += (_, _) => ready.TrySetException(new InvalidOperationException($"server.js exited early ({proc.ExitCode})"));
        proc.Start();
        proc.BeginOutputReadLine();
        proc.BeginErrorReadLine();
        using var cts = new CancellationTokenSource(12000);
        await ready.Task.WaitAsync(cts.Token);
        return proc;
    }

    public static string ExtractPipePath(string serverReadyLine)
    {
        var idx = serverReadyLine.IndexOf("pipe: ", StringComparison.Ordinal);
        if (idx < 0) throw new InvalidOperationException($"Pipe path missing from: {serverReadyLine}");
        var rest = serverReadyLine[(idx + "pipe: ".Length)..];
        var end = rest.IndexOf(')');
        return (end >= 0 ? rest[..end] : rest).Trim();
    }

    public static void TryKillProcess(Process? p)
    {
        if (p is null) return;
        try
        {
            if (!p.HasExited)
            {
                p.Kill(entireProcessTree: false);
                p.WaitForExit(3000);
            }
        }
        catch { }
        finally { p.Dispose(); }
    }
}
