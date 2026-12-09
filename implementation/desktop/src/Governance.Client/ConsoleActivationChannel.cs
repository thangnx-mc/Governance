using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Governance.Client;

public sealed class ConsoleIpcMessage
{
    [JsonPropertyName("action")]
    public string Action { get; set; } = string.Empty;
}

/// <summary>
/// CurrentUser + SYSTEM ACL-protected Named Pipe for non-secret local UI coordination
/// (ACTIVATE_CONSOLE / QUIT_ALL / PING). Never carries credentials or tokens.
/// </summary>
public sealed class ConsoleActivationChannel : IDisposable
{
    private readonly string _shortPipeName;
    private readonly CancellationTokenSource _cts = new();
    private Task? _listenTask;

    public string PipePath => $@"\\.\pipe\{_shortPipeName}";

    public ConsoleActivationChannel(string runtimeHash, string roleSuffix = "console")
    {
        _shortPipeName = $"governance-desktop-{roleSuffix}-{runtimeHash}";
    }

    public void StartListening(Func<string, Task> onAction)
    {
        if (_listenTask is not null) return;
        _listenTask = Task.Run(async () =>
        {
            var security = CreateCurrentUserPipeSecurity();
            while (!_cts.IsCancellationRequested)
            {
                try
                {
                    using var server = NamedPipeServerStreamAcl.Create(
                        _shortPipeName,
                        PipeDirection.InOut,
                        1,
                        PipeTransmissionMode.Byte,
                        PipeOptions.Asynchronous,
                        1024,
                        1024,
                        security);

                    await server.WaitForConnectionAsync(_cts.Token).ConfigureAwait(false);
                    var buf = new byte[1024];
                    var read = await server.ReadAsync(buf, _cts.Token).ConfigureAwait(false);
                    if (read > 0)
                    {
                        var line = Encoding.UTF8.GetString(buf, 0, read).Trim();
                        var msg = JsonSerializer.Deserialize<ConsoleIpcMessage>(line);
                        if (msg is not null && (msg.Action == "ACTIVATE_CONSOLE" || msg.Action == "QUIT_ALL" || msg.Action == "PING"))
                        {
                            await onAction(msg.Action).ConfigureAwait(false);
                            var ack = Encoding.UTF8.GetBytes("{\"ok\":true}\n");
                            await server.WriteAsync(ack, _cts.Token).ConfigureAwait(false);
                            await server.FlushAsync(_cts.Token).ConfigureAwait(false);
                        }
                    }
                }
                catch (OperationCanceledException)
                {
                    break;
                }
                catch
                {
                    await Task.Delay(50, _cts.Token).ConfigureAwait(false);
                }
            }
        }, _cts.Token);
    }

    public static async Task<bool> SendActionAsync(string pipePath, string action, int timeoutMs = 1500, CancellationToken ct = default)
    {
        if (action is not ("ACTIVATE_CONSOLE" or "QUIT_ALL" or "PING"))
        {
            return false;
        }
        var acl = NamedPipeAclVerifier.Verify(pipePath);
        if (!acl.Ok) return false;

        var shortName = pipePath.StartsWith(@"\\.\pipe\", StringComparison.OrdinalIgnoreCase)
            ? pipePath[@"\\.\pipe\".Length..]
            : pipePath;

        using var client = new NamedPipeClientStream(".", shortName, PipeDirection.InOut, PipeOptions.Asynchronous);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(ct);
        linked.CancelAfter(timeoutMs);
        try
        {
            await client.ConnectAsync(timeoutMs, linked.Token).ConfigureAwait(false);
            var payload = new UTF8Encoding(false).GetBytes(JsonSerializer.Serialize(new ConsoleIpcMessage { Action = action }) + "\n");
            await client.WriteAsync(payload, linked.Token).ConfigureAwait(false);
            await client.FlushAsync(linked.Token).ConfigureAwait(false);
            var buf = new byte[256];
            var read = await client.ReadAsync(buf, linked.Token).ConfigureAwait(false);
            return read > 0 && Encoding.UTF8.GetString(buf, 0, read).Contains("\"ok\":true", StringComparison.Ordinal);
        }
        catch
        {
            return false;
        }
    }

    private static PipeSecurity CreateCurrentUserPipeSecurity()
    {
        var security = new PipeSecurity();
        security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        var userSid = WindowsIdentity.GetCurrent().User!;
        var sysSid = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
        security.AddAccessRule(new PipeAccessRule(userSid, PipeAccessRights.FullControl, AccessControlType.Allow));
        security.AddAccessRule(new PipeAccessRule(sysSid, PipeAccessRights.FullControl, AccessControlType.Allow));
        return security;
    }

    public void Dispose()
    {
        _cts.Cancel();
        _cts.Dispose();
    }
}
