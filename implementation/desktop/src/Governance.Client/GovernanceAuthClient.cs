using System.IO.Pipes;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Governance.Client;

public sealed class ArmLaunchResult
{
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("armed")] public bool Armed { get; set; }
    [JsonPropertyName("expiresAt")] public long ExpiresAt { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
}

public sealed class ExchangeResult
{
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("csrfToken")] public string? CsrfToken { get; set; }
    [JsonPropertyName("expiresAt")] public long ExpiresAt { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
}

/// <summary>
/// Implements the R2 Native Authentication Contract:
/// - Independent per-process CookieContainer + in-memory CSRF token
/// - Named Pipe ACL verification + single-use atomic arm_launch_unlock
/// - Serialized across dual processes via CurrentUser-scoped named mutex
/// - Exact Host, Origin, Content-Type, and Sec-Fetch-Site headers
/// </summary>
public sealed class GovernanceAuthClient : IDisposable
{
    private readonly CookieContainer _cookies = new();
    private readonly SocketsHttpHandler _handler;
    private readonly HttpClient _http;
    private string? _csrfToken;
    private int _port;
    private string? _pipePath;
    private int _serverPid;

    public bool IsAuthenticated => !string.IsNullOrEmpty(_csrfToken) && HasSessionCookie;
    public int Port => _port;

    public bool HasSessionCookie =>
        _port > 0 &&
        _cookies.GetCookies(new Uri($"http://127.0.0.1:{_port}/"))["gov_session"] is not null;

    internal HttpClient Http => _http;
    internal string? CsrfToken => _csrfToken;

    public GovernanceAuthClient()
    {
        _handler = new SocketsHttpHandler
        {
            CookieContainer = _cookies,
            UseCookies = true,
            AllowAutoRedirect = false,
            UseProxy = false,
        };
        _http = new HttpClient(_handler)
        {
            Timeout = TimeSpan.FromSeconds(10),
        };
    }

    public void ConfigureTarget(int port, string pipePath, int serverPid)
    {
        _port = port;
        _pipePath = pipePath;
        _serverPid = serverPid;
    }

    private static readonly System.Collections.Concurrent.ConcurrentDictionary<int, SemaphoreSlim> InProcessLocks = new();

    public async Task AuthenticateAsync(string pipePath, int port, int serverPid, CancellationToken ct = default)
    {
        ConfigureTarget(port, pipePath, serverPid);

        var sem = InProcessLocks.GetOrAdd(serverPid, _ => new SemaphoreSlim(1, 1));
        if (!await sem.WaitAsync(5000, ct).ConfigureAwait(false))
        {
            throw new GovernanceApiException(429, "Timed out waiting for in-process authentication handshake lock.");
        }

        try
        {
            await Task.Run(() =>
            {
                using var mutex = new Mutex(false, $@"Local\Governance.AuthHandshake.{serverPid}");
                var acquired = false;
                try
                {
                    try
                    {
                        acquired = mutex.WaitOne(TimeSpan.FromMilliseconds(5000));
                    }
                    catch (AbandonedMutexException)
                    {
                        acquired = true;
                    }
                    if (!acquired)
                    {
                        throw new GovernanceApiException(429, "Timed out waiting for local authentication handshake lock.");
                    }

                    var arm = ArmLaunchUnlockOverPipeAsync(pipePath, 5000, ct).GetAwaiter().GetResult();
                    if (!arm.Ok || !arm.Armed)
                    {
                        throw new GovernanceApiException(401, arm.Error ?? "Named Pipe refused to arm launch unlock.");
                    }

                    var req = new HttpRequestMessage(HttpMethod.Post, $"http://127.0.0.1:{port}/api/auth/launcher-exchange");
                    req.Headers.Host = $"127.0.0.1:{port}";
                    req.Headers.TryAddWithoutValidation("Origin", $"http://127.0.0.1:{port}");
                    req.Headers.TryAddWithoutValidation("Sec-Fetch-Site", "same-origin");
                    req.Content = new StringContent("{}", new UTF8Encoding(false), "application/json");

                    using var res = _http.SendAsync(req, ct).GetAwaiter().GetResult();
                    var raw = res.Content.ReadAsStringAsync(ct).GetAwaiter().GetResult();
                    var parsed = JsonSerializer.Deserialize<ExchangeResult>(raw);
                    if (!res.IsSuccessStatusCode || parsed is null || !parsed.Ok || string.IsNullOrWhiteSpace(parsed.CsrfToken))
                    {
                        throw new GovernanceApiException((int)res.StatusCode, parsed?.Error ?? $"Launcher exchange failed (HTTP {(int)res.StatusCode}).");
                    }

                    _csrfToken = parsed.CsrfToken;
                    if (!HasSessionCookie)
                    {
                        throw new GovernanceApiException(401, "Session cookie was not established by launcher exchange.");
                    }
                }
                finally
                {
                    if (acquired)
                    {
                        try { mutex.ReleaseMutex(); } catch { }
                    }
                }
            }, ct).ConfigureAwait(false);
        }
        finally
        {
            sem.Release();
        }
    }

    public async Task AuthenticateWithManualBootstrapAsync(int port, string code, CancellationToken ct = default)
    {
        if (port <= 0) throw new ArgumentOutOfRangeException(nameof(port));
        if (string.IsNullOrWhiteSpace(code)) throw new GovernanceApiException(400, "Bootstrap code is required.");
        _port = port;

        var req = new HttpRequestMessage(HttpMethod.Post, $"http://127.0.0.1:{port}/api/auth/bootstrap");
        req.Headers.Host = $"127.0.0.1:{port}";
        req.Headers.TryAddWithoutValidation("Origin", $"http://127.0.0.1:{port}");
        var payload = JsonSerializer.Serialize(new { code = code.Trim() });
        req.Content = new StringContent(payload, new UTF8Encoding(false), "application/json");

        using var res = await _http.SendAsync(req, ct).ConfigureAwait(false);
        var raw = await res.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
        var parsed = JsonSerializer.Deserialize<ExchangeResult>(raw);
        if (!res.IsSuccessStatusCode || parsed is null || !parsed.Ok || string.IsNullOrWhiteSpace(parsed.CsrfToken))
        {
            throw new GovernanceApiException((int)res.StatusCode, parsed?.Error ?? $"Bootstrap unlock failed (HTTP {(int)res.StatusCode}).");
        }

        _csrfToken = parsed.CsrfToken;
    }

    public async Task<bool> TryReauthenticateAsync(CancellationToken ct = default)
    {
        if (_port <= 0 || string.IsNullOrWhiteSpace(_pipePath) || _serverPid <= 0)
        {
            return false;
        }
        try
        {
            await AuthenticateAsync(_pipePath, _port, _serverPid, ct).ConfigureAwait(false);
            return true;
        }
        catch
        {
            _csrfToken = null;
            return false;
        }
    }

    public async Task LogoutAsync(CancellationToken ct = default)
    {
        if (_port <= 0 || string.IsNullOrEmpty(_csrfToken))
        {
            _csrfToken = null;
            return;
        }
        try
        {
            var req = new HttpRequestMessage(HttpMethod.Post, $"http://127.0.0.1:{_port}/api/auth/logout");
            req.Headers.Host = $"127.0.0.1:{_port}";
            req.Headers.TryAddWithoutValidation("Origin", $"http://127.0.0.1:{_port}");
            req.Headers.TryAddWithoutValidation("X-Governance-CSRF", _csrfToken);
            req.Content = new StringContent("{}", new UTF8Encoding(false), "application/json");
            using var _ = await _http.SendAsync(req, ct).ConfigureAwait(false);
        }
        catch
        {
            // Best-effort session revocation on exit.
        }
        finally
        {
            _csrfToken = null;
        }
    }

    public void ClearInMemorySession()
    {
        _csrfToken = null;
    }

    private static async Task<ArmLaunchResult> ArmLaunchUnlockOverPipeAsync(string pipePath, int timeoutMs, CancellationToken ct)
    {
        var shortName = pipePath.StartsWith(@"\\.\pipe\", StringComparison.OrdinalIgnoreCase)
            ? pipePath[@"\\.\pipe\".Length..]
            : pipePath;

        using var client = new NamedPipeClientStream(".", shortName, PipeDirection.InOut, PipeOptions.Asynchronous);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(ct);
        linked.CancelAfter(timeoutMs);

        await client.ConnectAsync(timeoutMs, linked.Token).ConfigureAwait(false);
        var acl = NamedPipeAclVerifier.VerifyHandle(client.SafePipeHandle);
        if (!acl.Ok)
        {
            throw new GovernanceApiException(403, acl.Error ?? "Named Pipe ACL verification failed.");
        }
        var cmdBytes = new UTF8Encoding(false).GetBytes("{\"action\":\"arm_launch_unlock\"}\n");
        await client.WriteAsync(cmdBytes, linked.Token).ConfigureAwait(false);
        await client.FlushAsync(linked.Token).ConfigureAwait(false);

        var buffer = new byte[4096];
        var sb = new StringBuilder();
        while (true)
        {
            var read = await client.ReadAsync(buffer, linked.Token).ConfigureAwait(false);
            if (read <= 0) break;
            sb.Append(Encoding.UTF8.GetString(buffer, 0, read));
            if (sb.ToString().Contains('\n') || sb.Length >= 4096) break;
        }

        var line = sb.ToString().Split('\n')[0].Trim();
        var parsed = JsonSerializer.Deserialize<ArmLaunchResult>(line);
        return parsed ?? new ArmLaunchResult { Ok = false, Error = "Empty response from Named Pipe." };
    }

    public void Dispose()
    {
        _csrfToken = null;
        _http.Dispose();
        _handler.Dispose();
    }
}
