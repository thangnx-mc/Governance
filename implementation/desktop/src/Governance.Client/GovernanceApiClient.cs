using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;

namespace Governance.Client;

public interface IGovernanceApiClient : IDisposable
{
    bool IsAuthenticated { get; }
    Task<OverviewResponse> GetOverviewAsync(bool forceRefresh = false, CancellationToken ct = default);
    Task<ComponentsResponse> GetComponentsStatusAsync(bool forceRefresh = false, CancellationToken ct = default);
    Task<BrokerStatusResponse> GetBrokerStatusAsync(bool forceRefresh = false, CancellationToken ct = default);
    Task<CredentialsStatusResponse> GetCredentialsStatusAsync(bool forceRefresh = false, CancellationToken ct = default);
    Task<EdgeNativeMessagingResponse> GetEdgeNativeMessagingStatusAsync(bool forceRefresh = false, CancellationToken ct = default);
    Task<ConnectionsResponse> GetConnectionsAsync(CancellationToken ct = default);
    Task<PetStatusResponse> GetPetStatusAsync(bool forceRefresh = false, CancellationToken ct = default);
    Task<ActionResultResponse> EnablePetAsync(CancellationToken ct = default);
    Task<ActionResultResponse> DisablePetAsync(CancellationToken ct = default);
    Task<BrowserExtensionsStatusResponse> GetBrowserExtensionsStatusAsync(bool forceRefresh = false, CancellationToken ct = default);
    Task<ActionResultResponse> EnableBrowserExtensionsAsync(CancellationToken ct = default);
    Task<ActionResultResponse> DisableBrowserExtensionsAsync(CancellationToken ct = default);
    Task<ActionResultResponse> StartBrowserPairingAsync(string browserId, CancellationToken ct = default);
    Task<ActionResultResponse> CancelBrowserPairingAsync(string browserId, CancellationToken ct = default);
    Task<ActionResultResponse> RepairBrowserIntegrationAsync(string browserId, CancellationToken ct = default);
    Task<ActionResultResponse> ForgetBrowserAsync(string browserId, CancellationToken ct = default);
    Task<TasksResponse> GetTasksAsync(CancellationToken ct = default);
    Task<EventsResponse> GetEventsAsync(long sinceSeq = 0, int limit = 100, CancellationToken ct = default);
    Task<CompanionSummaryResponse> GetCompanionSummaryAsync(CancellationToken ct = default);
    Task<DiagnosticsRunResponse> RunDiagnosticsAsync(CancellationToken ct = default);
    Task<ActionResultResponse> RunAutostartAsync(CancellationToken ct = default);
    Task<ActionResultResponse> StartBrokerAsync(CancellationToken ct = default);
    Task<ActionResultResponse> StopBrokerAsync(bool allowExternalStop = false, CancellationToken ct = default);
    Task<ActionResultResponse> RestartBrokerAsync(CancellationToken ct = default);
    Task<ActionResultResponse> AdoptExternalBrokerAsync(CancellationToken ct = default);
    Task<ActionResultResponse> RecoverStaleLockAsync(CancellationToken ct = default);
    Task<ActionResultResponse> ProbeMcpAsync(CancellationToken ct = default);
    Task<ActionResultResponse> PauseMcpMonitoringAsync(CancellationToken ct = default);
    Task<ActionResultResponse> ProbeExtensionAsync(CancellationToken ct = default);
    Task<ActionResultResponse> PauseExtensionMonitoringAsync(CancellationToken ct = default);
    Task<ActionResultResponse> QuitGovernanceAsync(CancellationToken ct = default);
    Task<bool> TryManualBootstrapAsync(string code, CancellationToken ct = default);
    Task LogoutAsync(CancellationToken ct = default);
}

public sealed class GovernanceApiClient : IGovernanceApiClient
{
    private readonly GovernanceAuthClient _auth;
    private readonly bool _ownsAuth;

    public bool IsAuthenticated => _auth.IsAuthenticated;

    public GovernanceApiClient(GovernanceAuthClient auth, bool ownsAuth = false)
    {
        _auth = auth ?? throw new ArgumentNullException(nameof(auth));
        _ownsAuth = ownsAuth;
    }

    private string Suffix(bool forceRefresh) => forceRefresh ? "?forceRefresh=1" : string.Empty;

    public Task<OverviewResponse> GetOverviewAsync(bool forceRefresh = false, CancellationToken ct = default) =>
        SendAsync<OverviewResponse>(HttpMethod.Get, $"/api/overview{Suffix(forceRefresh)}", null, ct);

    public Task<ComponentsResponse> GetComponentsStatusAsync(bool forceRefresh = false, CancellationToken ct = default) =>
        SendAsync<ComponentsResponse>(HttpMethod.Get, $"/api/lifecycle/components{Suffix(forceRefresh)}", null, ct);

    public Task<BrokerStatusResponse> GetBrokerStatusAsync(bool forceRefresh = false, CancellationToken ct = default) =>
        SendAsync<BrokerStatusResponse>(HttpMethod.Get, $"/api/broker/status{Suffix(forceRefresh)}", null, ct);

    public Task<CredentialsStatusResponse> GetCredentialsStatusAsync(bool forceRefresh = false, CancellationToken ct = default) =>
        SendAsync<CredentialsStatusResponse>(HttpMethod.Get, $"/api/credentials/status{Suffix(forceRefresh)}", null, ct);

    public Task<EdgeNativeMessagingResponse> GetEdgeNativeMessagingStatusAsync(bool forceRefresh = false, CancellationToken ct = default) =>
        SendAsync<EdgeNativeMessagingResponse>(HttpMethod.Get, $"/api/edge/native-messaging/status{Suffix(forceRefresh)}", null, ct);

    public Task<ConnectionsResponse> GetConnectionsAsync(CancellationToken ct = default) =>
        SendAsync<ConnectionsResponse>(HttpMethod.Get, "/api/connections", null, ct);

    public Task<PetStatusResponse> GetPetStatusAsync(bool forceRefresh = false, CancellationToken ct = default) =>
        SendAsync<PetStatusResponse>(HttpMethod.Get, $"/api/pet/status{Suffix(forceRefresh)}", null, ct);

    public Task<ActionResultResponse> EnablePetAsync(CancellationToken ct = default) =>
        SendAsync<ActionResultResponse>(HttpMethod.Post, "/api/pet/enable", new { confirm = true }, ct);

    public Task<ActionResultResponse> DisablePetAsync(CancellationToken ct = default) =>
        SendAsync<ActionResultResponse>(HttpMethod.Post, "/api/pet/disable", new { confirm = true }, ct);

    public Task<BrowserExtensionsStatusResponse> GetBrowserExtensionsStatusAsync(bool forceRefresh = false, CancellationToken ct = default) =>
        SendAsync<BrowserExtensionsStatusResponse>(HttpMethod.Get, $"/api/browser-extensions/status{Suffix(forceRefresh)}", null, ct);

    public Task<ActionResultResponse> EnableBrowserExtensionsAsync(CancellationToken ct = default) =>
        SendAsync<ActionResultResponse>(HttpMethod.Post, "/api/browser-extensions/enable", new { confirm = true }, ct);

    public Task<ActionResultResponse> DisableBrowserExtensionsAsync(CancellationToken ct = default) =>
        SendAsync<ActionResultResponse>(HttpMethod.Post, "/api/browser-extensions/disable", new { confirm = true }, ct);

    public Task<ActionResultResponse> StartBrowserPairingAsync(string browserId, CancellationToken ct = default) =>
        SendAsync<ActionResultResponse>(HttpMethod.Post, $"/api/browser-extensions/browsers/{Uri.EscapeDataString(browserId)}/pair/start", new { confirm = true }, ct);

    public Task<ActionResultResponse> CancelBrowserPairingAsync(string browserId, CancellationToken ct = default) =>
        SendAsync<ActionResultResponse>(HttpMethod.Post, $"/api/browser-extensions/browsers/{Uri.EscapeDataString(browserId)}/pair/cancel", new { confirm = true }, ct);

    public Task<ActionResultResponse> RepairBrowserIntegrationAsync(string browserId, CancellationToken ct = default) =>
        SendAsync<ActionResultResponse>(HttpMethod.Post, $"/api/browser-extensions/browsers/{Uri.EscapeDataString(browserId)}/repair", new { confirm = true }, ct);

    public Task<ActionResultResponse> ForgetBrowserAsync(string browserId, CancellationToken ct = default) =>
        SendAsync<ActionResultResponse>(HttpMethod.Post, $"/api/browser-extensions/browsers/{Uri.EscapeDataString(browserId)}/forget", new { confirm = true }, ct);

    public Task<TasksResponse> GetTasksAsync(CancellationToken ct = default) =>
        SendAsync<TasksResponse>(HttpMethod.Get, "/api/tasks", null, ct);

    public Task<EventsResponse> GetEventsAsync(long sinceSeq = 0, int limit = 100, CancellationToken ct = default) =>
        SendAsync<EventsResponse>(HttpMethod.Get, $"/api/events?sinceSeq={sinceSeq}&limit={limit}", null, ct);

    public Task<CompanionSummaryResponse> GetCompanionSummaryAsync(CancellationToken ct = default) =>
        SendAsync<CompanionSummaryResponse>(HttpMethod.Get, "/api/companion/summary", null, ct);

    public Task<DiagnosticsRunResponse> RunDiagnosticsAsync(CancellationToken ct = default) =>
        SendAsync<DiagnosticsRunResponse>(HttpMethod.Post, "/api/diagnostics/run", new { }, ct);

    public Task<ActionResultResponse> RunAutostartAsync(CancellationToken ct = default) =>
        SendAsync<ActionResultResponse>(HttpMethod.Post, "/api/lifecycle/autostart", new { }, ct);

    public Task<ActionResultResponse> StartBrokerAsync(CancellationToken ct = default) =>
        SendAsync<ActionResultResponse>(HttpMethod.Post, "/api/broker/start", new { confirm = true }, ct);

    public Task<ActionResultResponse> StopBrokerAsync(bool allowExternalStop = false, CancellationToken ct = default) =>
        SendAsync<ActionResultResponse>(HttpMethod.Post, "/api/broker/stop", new { confirm = true, allowExternalStop }, ct);

    public Task<ActionResultResponse> RestartBrokerAsync(CancellationToken ct = default) =>
        SendAsync<ActionResultResponse>(HttpMethod.Post, "/api/broker/restart", new { confirm = true }, ct);

    public Task<ActionResultResponse> AdoptExternalBrokerAsync(CancellationToken ct = default) =>
        SendAsync<ActionResultResponse>(HttpMethod.Post, "/api/broker/adopt", new { }, ct);

    public Task<ActionResultResponse> RecoverStaleLockAsync(CancellationToken ct = default) =>
        SendAsync<ActionResultResponse>(HttpMethod.Post, "/api/broker/recover-stale-lock", new { confirm = true }, ct);

    public Task<ActionResultResponse> ProbeMcpAsync(CancellationToken ct = default) =>
        SendAsync<ActionResultResponse>(HttpMethod.Post, "/api/mcp/probe", new { }, ct);

    public Task<ActionResultResponse> PauseMcpMonitoringAsync(CancellationToken ct = default) =>
        SendAsync<ActionResultResponse>(HttpMethod.Post, "/api/mcp/stop", new { confirm = true }, ct);

    public Task<ActionResultResponse> ProbeExtensionAsync(CancellationToken ct = default) =>
        SendAsync<ActionResultResponse>(HttpMethod.Post, "/api/extension/probe", new { }, ct);

    public Task<ActionResultResponse> PauseExtensionMonitoringAsync(CancellationToken ct = default) =>
        SendAsync<ActionResultResponse>(HttpMethod.Post, "/api/extension/stop", new { confirm = true }, ct);

    public Task<ActionResultResponse> QuitGovernanceAsync(CancellationToken ct = default) =>
        SendAsync<ActionResultResponse>(HttpMethod.Post, "/api/lifecycle/quit", new { confirm = true }, ct);

    public async Task<bool> TryManualBootstrapAsync(string code, CancellationToken ct = default)
    {
        if (_auth.Port <= 0) return false;
        await _auth.AuthenticateWithManualBootstrapAsync(_auth.Port, code, ct).ConfigureAwait(false);
        return true;
    }

    public Task LogoutAsync(CancellationToken ct = default) => _auth.LogoutAsync(ct);

    private async Task<T> SendAsync<T>(HttpMethod method, string pathAndQuery, object? body, CancellationToken ct, bool allowRetryOn401 = true)
    {
        if (_auth.Port <= 0)
        {
            throw new GovernanceApiException(401, "Owner Console target port is not configured.");
        }

        var req = new HttpRequestMessage(method, $"http://127.0.0.1:{_auth.Port}{pathAndQuery}");
        req.Headers.Host = $"127.0.0.1:{_auth.Port}";
        if (method != HttpMethod.Get && method != HttpMethod.Head)
        {
            req.Headers.TryAddWithoutValidation("Origin", $"http://127.0.0.1:{_auth.Port}");
            if (!string.IsNullOrEmpty(_auth.CsrfToken))
            {
                req.Headers.TryAddWithoutValidation("X-Governance-CSRF", _auth.CsrfToken);
            }
            var json = JsonSerializer.Serialize(body ?? new { });
            req.Content = new StringContent(json, new UTF8Encoding(false), "application/json");
        }

        using var res = await _auth.Http.SendAsync(req, ct).ConfigureAwait(false);
        if (res.StatusCode == HttpStatusCode.Unauthorized && allowRetryOn401)
        {
            if (await _auth.TryReauthenticateAsync(ct).ConfigureAwait(false))
            {
                return await SendAsync<T>(method, pathAndQuery, body, ct, allowRetryOn401: false).ConfigureAwait(false);
            }
        }

        var raw = await res.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
        if (!res.IsSuccessStatusCode)
        {
            string? msg = null;
            string? code = null;
            try
            {
                using var doc = JsonDocument.Parse(raw);
                if (doc.RootElement.TryGetProperty("error", out var errProp)) msg = errProp.GetString();
                if (doc.RootElement.TryGetProperty("code", out var codeProp)) code = codeProp.GetString();
            }
            catch { }
            throw new GovernanceApiException((int)res.StatusCode, msg ?? $"HTTP {(int)res.StatusCode}", code);
        }

        var parsed = JsonSerializer.Deserialize<T>(raw);
        if (parsed is null)
        {
            throw new GovernanceApiException(500, "Empty JSON response from Owner Console BFF.");
        }
        return parsed;
    }

    public void Dispose()
    {
        if (_ownsAuth) _auth.Dispose();
    }
}
