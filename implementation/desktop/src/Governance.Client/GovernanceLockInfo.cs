using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Governance.Client;

public sealed class GovernanceLockInfo
{
    [JsonPropertyName("lockVersion")]
    public int LockVersion { get; set; } = 1;

    [JsonPropertyName("hostType")]
    public string HostType { get; set; } = "desktop-host";

    [JsonPropertyName("hostPid")]
    public int HostPid { get; set; }

    [JsonPropertyName("launcherPid")]
    public int LauncherPid { get; set; }

    [JsonPropertyName("serverPid")]
    public int ServerPid { get; set; }

    [JsonPropertyName("serverPort")]
    public int ServerPort { get; set; }

    [JsonPropertyName("pipePath")]
    public string PipePath { get; set; } = string.Empty;

    [JsonPropertyName("consolePid")]
    public int? ConsolePid { get; set; }

    [JsonPropertyName("startedAt")]
    public string StartedAt { get; set; } = string.Empty;
}

public static class GovernanceRuntimePaths
{
    public static string GetRuntimeDir(string? overrideDir = null)
    {
        if (!string.IsNullOrWhiteSpace(overrideDir))
        {
            return Path.GetFullPath(overrideDir.Trim());
        }
        var envOverride = Environment.GetEnvironmentVariable("GOVERNANCE_RUNTIME_DIR");
        if (!string.IsNullOrWhiteSpace(envOverride))
        {
            return Path.GetFullPath(envOverride.Trim());
        }
        var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if (string.IsNullOrWhiteSpace(localAppData))
        {
            localAppData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "AppData", "Local");
        }
        return Path.Combine(localAppData, "Governance", "owner-console");
    }

    public static string GetLockFilePath(string? runtimeDir = null)
    {
        return Path.Combine(GetRuntimeDir(runtimeDir), ".launcher.lock");
    }

    public static string ComputeRuntimeHash(string? runtimeDir = null)
    {
        var full = GetRuntimeDir(runtimeDir).ToLowerInvariant();
        var bytes = SHA256.HashData(Encoding.UTF8.GetBytes(full));
        return Convert.ToHexString(bytes[..6]).ToLowerInvariant();
    }

    public static GovernanceLockInfo? ReadLockFile(string lockPath)
    {
        if (!File.Exists(lockPath)) return null;
        try
        {
            var raw = File.ReadAllText(lockPath, Encoding.UTF8);
            var parsed = JsonSerializer.Deserialize<GovernanceLockInfo>(raw);
            if (parsed is null || parsed.ServerPid <= 0 || parsed.ServerPort <= 0 || string.IsNullOrWhiteSpace(parsed.PipePath))
            {
                return null;
            }
            return parsed;
        }
        catch
        {
            return null;
        }
    }

    public static void WriteLockFileAtomic(string lockPath, GovernanceLockInfo info)
    {
        var dir = Path.GetDirectoryName(lockPath);
        if (!string.IsNullOrWhiteSpace(dir))
        {
            Directory.CreateDirectory(dir);
        }
        var json = JsonSerializer.Serialize(info, new JsonSerializerOptions { WriteIndented = true });
        var tmp = $"{lockPath}.tmp-{Environment.ProcessId}-{Guid.NewGuid():N}";
        File.WriteAllText(tmp, json + Environment.NewLine, new UTF8Encoding(false));
        File.Move(tmp, lockPath, overwrite: true);
    }

    public static void TryDeleteLockFile(string lockPath)
    {
        try
        {
            if (File.Exists(lockPath))
            {
                File.Delete(lockPath);
            }
        }
        catch
        {
            // Ignore best-effort cleanup failure.
        }
    }
}
