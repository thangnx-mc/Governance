using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Text;
using Governance.Client;
using Xunit;

namespace Governance.Desktop.Tests;

[Collection("SerialIntegration")]
public sealed class AuthAndClientTests
{
    [Fact]
    public async Task NativeAuth_EnforcesPipeAcl_IndependentDualSessions_AndSessionIsolation()
    {
        var repoRoot = TestHelpers.FindRepoRoot();
        var tmpRoot = TestHelpers.MakeTempDir("gov-p3-auth-");
        var stateDir = Path.Combine(tmpRoot, "state");
        var credDir = Path.Combine(tmpRoot, "creds");
        Directory.CreateDirectory(stateDir);
        Directory.CreateDirectory(credDir);

        Process? serverProc = null;
        try
        {
            var port = TestHelpers.GetFreePort();
            var brokerPort = TestHelpers.GetFreePort();
            var serverScript = Path.Combine(repoRoot, "implementation", "owner-console", "src", "server.js");
            var psi = new ProcessStartInfo
            {
                FileName = TestHelpers.ResolveNode(),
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

            var readyTcs = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
            serverProc = new Process { StartInfo = psi, EnableRaisingEvents = true };
            serverProc.OutputDataReceived += (_, e) =>
            {
                if (e.Data is not null && e.Data.Contains("listening on http://127.0.0.1:", StringComparison.Ordinal))
                    readyTcs.TrySetResult(e.Data);
            };
            serverProc.Start();
            serverProc.BeginOutputReadLine();
            serverProc.BeginErrorReadLine();
            var readyLine = await readyTcs.Task.WaitAsync(TimeSpan.FromSeconds(12));
            var pipePath = TestHelpers.ExtractPipePath(readyLine);
            Assert.StartsWith(@"\\.\pipe\", pipePath, StringComparison.OrdinalIgnoreCase);

            // 1. Unauthenticated GET /api/companion/summary fails closed (401).
            using var unauthHttp = new HttpClient();
            var unauthReq = new HttpRequestMessage(HttpMethod.Get, $"http://127.0.0.1:{port}/api/companion/summary");
            unauthReq.Headers.Host = $"127.0.0.1:{port}";
            var unauthRes = await unauthHttp.SendAsync(unauthReq);
            Assert.Equal(System.Net.HttpStatusCode.Unauthorized, unauthRes.StatusCode);

            // 3. Two independent native clients authenticate concurrently (mutex-serialized single-use arms).
            using var authConsole = new GovernanceAuthClient();
            using var authCompanion = new GovernanceAuthClient();
            await Task.WhenAll(
                authConsole.AuthenticateAsync(pipePath, port, serverProc.Id),
                authCompanion.AuthenticateAsync(pipePath, port, serverProc.Id));

            Assert.True(authConsole.IsAuthenticated);
            Assert.True(authCompanion.IsAuthenticated);

            using var apiConsole = new GovernanceApiClient(authConsole);
            using var apiCompanion = new GovernanceApiClient(authCompanion);

            var ov = await apiConsole.GetOverviewAsync();
            Assert.NotNull(ov);
            var sum = await apiCompanion.GetCompanionSummaryAsync();
            Assert.NotNull(sum.Broker);

            // 4. Logging out Companion revokes ONLY Companion's session; Console remains authenticated.
            await apiCompanion.LogoutAsync();
            Assert.False(authCompanion.IsAuthenticated);

            var ovAfter = await apiConsole.GetOverviewAsync();
            Assert.NotNull(ovAfter);

            // 5. Missing Sec-Fetch-Site on launcher-exchange is rejected (403).
            var badReq = new HttpRequestMessage(HttpMethod.Post, $"http://127.0.0.1:{port}/api/auth/launcher-exchange");
            badReq.Headers.Host = $"127.0.0.1:{port}";
            badReq.Headers.TryAddWithoutValidation("Origin", $"http://127.0.0.1:{port}");
            badReq.Content = new StringContent("{}", Encoding.UTF8, "application/json");
            var badRes = await unauthHttp.SendAsync(badReq);
            Assert.Equal(System.Net.HttpStatusCode.Forbidden, badRes.StatusCode);
        }
        finally
        {
            TestHelpers.TryKillProcess(serverProc);
            try { Directory.Delete(tmpRoot, recursive: true); } catch { }
        }
    }

    [Fact]
    public void PipeAclVerifier_RejectsInvalidAndUnprotectedSddl()
    {
        var bad = NamedPipeAclVerifier.ValidateSddl("O:BAG:SYD:(A;;FA;;;WD)", "S-1-5-21-1000");
        Assert.False(bad.Ok);

        var missingP = NamedPipeAclVerifier.ValidateSddl("O:SYG:SYD:(A;;FA;;;SY)(A;;FA;;;S-1-5-21-1000)", "S-1-5-21-1000");
        Assert.False(missingP.Ok);

        var good = NamedPipeAclVerifier.ValidateSddl("O:SYG:SYD:P(A;;0x1f019f;;;SY)(A;;0x1f019f;;;S-1-5-21-1000)", "S-1-5-21-1000");
        Assert.True(good.Ok);
    }
}
