namespace Governance.Host;

public sealed record HostRuntimeContext(
    string RuntimeDir,
    int ServerPort,
    int ServerPid,
    string PipePath);

/// <summary>
/// Phase 4 integration boundary for the separate GovernanceCompanion.exe process.
/// Companion must never start another Broker or Supervisor, and Companion failure
/// must never terminate Governance Host, Owner Console, or Broker.
/// </summary>
public interface ICompanionHook
{
    bool IsRunning { get; }
    Task StartCompanionAsync(HostRuntimeContext context, CancellationToken ct = default);
    Task StopCompanionAsync(CancellationToken ct = default);
}

public sealed class NoOpCompanionHook : ICompanionHook
{
    public bool IsRunning => false;
    public Task StartCompanionAsync(HostRuntimeContext context, CancellationToken ct = default) => Task.CompletedTask;
    public Task StopCompanionAsync(CancellationToken ct = default) => Task.CompletedTask;
}
