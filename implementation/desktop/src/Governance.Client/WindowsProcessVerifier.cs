using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32.SafeHandles;
using FILETIME = System.Runtime.InteropServices.ComTypes.FILETIME;

namespace Governance.Client;

public sealed record ProcessInspectionResult(
    string Status,
    int Pid,
    string? ExecutablePath,
    string? OwnerSid,
    DateTimeOffset? CreationTimeUtc,
    string? Error);

public static class WindowsProcessVerifier
{
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    private const uint TOKEN_QUERY = 0x0008;
    private const int TokenUser = 1;

    [StructLayout(LayoutKind.Sequential)]
    private struct SID_AND_ATTRIBUTES
    {
        public IntPtr Sid;
        public uint Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct TOKEN_USER
    {
        public SID_AND_ATTRIBUTES User;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern SafeProcessHandle OpenProcess(uint dwDesiredAccess, bool bInheritHandle, int dwProcessId);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool QueryFullProcessImageName(
        SafeProcessHandle hProcess,
        uint dwFlags,
        StringBuilder lpExeName,
        ref uint lpdwSize);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetProcessTimes(
        SafeProcessHandle hProcess,
        out FILETIME lpCreationTime,
        out FILETIME lpExitTime,
        out FILETIME lpKernelTime,
        out FILETIME lpUserTime);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(SafeProcessHandle processHandle, uint desiredAccess, out SafeAccessTokenHandle tokenHandle);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(
        SafeAccessTokenHandle tokenHandle,
        int tokenInformationClass,
        IntPtr tokenInformation,
        uint tokenInformationLength,
        out uint returnLength);

    public static ProcessInspectionResult Inspect(int pid)
    {
        if (pid <= 0)
        {
            return new ProcessInspectionResult("INSPECTION_FAILED", pid, null, null, null, "Invalid PID.");
        }

        using var hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (hProc.IsInvalid)
        {
            var err = Marshal.GetLastWin32Error();
            if (err == 87) // ERROR_INVALID_PARAMETER -> process does not exist
            {
                return new ProcessInspectionResult("NOT_FOUND", pid, null, null, null, null);
            }
            return new ProcessInspectionResult("INSPECTION_FAILED", pid, null, null, null, $"OpenProcess failed with Win32 error {err}.");
        }

        if (!GetProcessTimes(hProc, out var ftCreate, out var ftExit, out _, out _))
        {
            return new ProcessInspectionResult("INSPECTION_FAILED", pid, null, null, null, "GetProcessTimes failed.");
        }

        var exitTicks = (((long)ftExit.dwHighDateTime) << 32) | (uint)ftExit.dwLowDateTime;
        if (exitTicks != 0)
        {
            return new ProcessInspectionResult("NOT_FOUND", pid, null, null, null, null);
        }

        var createTicks = (((long)ftCreate.dwHighDateTime) << 32) | (uint)ftCreate.dwLowDateTime;
        var createdUtc = DateTimeOffset.FromFileTime(createTicks).ToUniversalTime();

        var sb = new StringBuilder(1024);
        var size = (uint)sb.Capacity;
        string? exePath = QueryFullProcessImageName(hProc, 0, sb, ref size) ? sb.ToString() : null;
        string? ownerSid = TryGetProcessOwnerSid(hProc);

        return new ProcessInspectionResult("FOUND", pid, exePath, ownerSid, createdUtc, null);
    }

    private static string? TryGetProcessOwnerSid(SafeProcessHandle hProc)
    {
        if (!OpenProcessToken(hProc, TOKEN_QUERY, out var hToken))
        {
            return null;
        }
        using (hToken)
        {
            GetTokenInformation(hToken, TokenUser, IntPtr.Zero, 0, out var len);
            if (len == 0) return null;
            var buf = Marshal.AllocHGlobal((int)len);
            try
            {
                if (!GetTokenInformation(hToken, TokenUser, buf, len, out _)) return null;
                var tu = Marshal.PtrToStructure<TOKEN_USER>(buf);
                return new SecurityIdentifier(tu.User.Sid).Value;
            }
            finally
            {
                Marshal.FreeHGlobal(buf);
            }
        }
    }

    public static bool VerifyExpectedProcess(int pid, string? expectedExeBasename, string? expectedStartedAtIso)
    {
        var info = Inspect(pid);
        if (info.Status != "FOUND" || string.IsNullOrWhiteSpace(info.ExecutablePath) || string.IsNullOrWhiteSpace(info.OwnerSid))
        {
            return false;
        }
        var currentSid = WindowsIdentity.GetCurrent().User?.Value;
        if (string.IsNullOrWhiteSpace(currentSid) || !string.Equals(info.OwnerSid, currentSid, StringComparison.Ordinal))
        {
            return false;
        }
        if (!string.IsNullOrWhiteSpace(expectedExeBasename))
        {
            var actualBase = Path.GetFileName(info.ExecutablePath);
            if (!string.Equals(actualBase, expectedExeBasename, StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }
        }
        if (!string.IsNullOrWhiteSpace(expectedStartedAtIso) &&
            DateTimeOffset.TryParse(expectedStartedAtIso, out var expectedStart) &&
            info.CreationTimeUtc.HasValue)
        {
            if (info.CreationTimeUtc.Value > expectedStart.AddSeconds(10))
            {
                return false;
            }
        }
        return true;
    }
}
