using System.Diagnostics;
using System.IO;
using Xunit;

namespace Governance.Desktop.Tests;

public sealed class PackagingTests
{
    [Fact]
    public async Task InstallUpgradeUninstall_PreservesCredentialsAndLegacyRollback()
    {
        var repoRoot = TestHelpers.FindRepoRoot();
        var pkgDir = Path.Combine(repoRoot, "implementation", "desktop", "packaging");
        var distDir = Path.Combine(pkgDir, "dist");
        var buildScript = Path.Combine(pkgDir, "build-desktop.ps1");
        var installScript = Path.Combine(pkgDir, "install-desktop.ps1");
        var uninstallScript = Path.Combine(pkgDir, "uninstall-desktop.ps1");

        // Ensure dist exists (build if not yet published).
        if (!File.Exists(Path.Combine(distDir, "GovernanceHost.exe")))
        {
            await RunPowershellAsync($"& '{buildScript}'");
        }

        var tmpRoot = TestHelpers.MakeTempDir("gov-p3-pkg-");
        var installDir = Path.Combine(tmpRoot, "Desktop");
        var desktopDir = Path.Combine(tmpRoot, "UserDesktop");
        var startMenuDir = Path.Combine(tmpRoot, "StartMenu");
        var fakeCredFile = Path.Combine(tmpRoot, "pet-token.dpapi.json");
        var fakeLegacyApp = Path.Combine(tmpRoot, "App", "GovernanceLauncher.exe");
        Directory.CreateDirectory(desktopDir);
        Directory.CreateDirectory(startMenuDir);
        Directory.CreateDirectory(Path.GetDirectoryName(fakeLegacyApp)!);
        await File.WriteAllTextAsync(fakeCredFile, "{\"preserved\":true}");
        await File.WriteAllTextAsync(fakeLegacyApp, "legacy-rollback");

        try
        {
            // 1. Fresh install
            await RunPowershellAsync($"& '{installScript}' -InstallDir '{installDir}' -DesktopDir '{desktopDir}' -StartMenuDir '{startMenuDir}'");
            Assert.True(File.Exists(Path.Combine(installDir, "GovernanceHost.exe")));
            Assert.True(File.Exists(Path.Combine(installDir, "GovernanceConsole.exe")));
            Assert.True(File.Exists(Path.Combine(installDir, "Governance.Client.dll")));
            Assert.True(File.Exists(Path.Combine(desktopDir, "Governance.lnk")));
            Assert.True(File.Exists(Path.Combine(startMenuDir, "Governance.lnk")));

            // 2. Upgrade over existing install
            await RunPowershellAsync($"& '{installScript}' -InstallDir '{installDir}' -DesktopDir '{desktopDir}' -StartMenuDir '{startMenuDir}'");
            Assert.True(File.Exists(Path.Combine(installDir, "GovernanceHost.exe")));

            // 3. Uninstall removes Desktop install & shortcuts while preserving credentials and legacy rollback.
            await RunPowershellAsync($"& '{uninstallScript}' -InstallDir '{installDir}' -DesktopDir '{desktopDir}' -StartMenuDir '{startMenuDir}'");
            Assert.False(Directory.Exists(installDir));
            Assert.False(File.Exists(Path.Combine(desktopDir, "Governance.lnk")));
            Assert.False(File.Exists(Path.Combine(startMenuDir, "Governance.lnk")));
            Assert.True(File.Exists(fakeCredFile));
            Assert.True(File.Exists(fakeLegacyApp));
        }
        finally
        {
            try { Directory.Delete(tmpRoot, recursive: true); } catch { }
        }
    }

    private static async Task RunPowershellAsync(string command)
    {
        var psi = new ProcessStartInfo
        {
            FileName = "powershell.exe",
            Arguments = $"-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command \"{command.Replace("\"", "\\\"")}\"",
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        using var p = Process.Start(psi)!;
        await p.WaitForExitAsync();
        if (p.ExitCode != 0)
        {
            var err = await p.StandardError.ReadToEndAsync();
            var stdout = await p.StandardOutput.ReadToEndAsync();
            throw new InvalidOperationException($"PowerShell failed ({p.ExitCode}): {err}\n{stdout}");
        }
    }
}
