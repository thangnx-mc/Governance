using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

namespace Governance.Client;

public sealed record PipeAclVerificationResult(bool Ok, string? UserSid, string? Sddl, string? Error);

public static partial class NamedPipeAclVerifier
{
    private const uint READ_CONTROL = 0x00020000;
    private const uint FILE_SHARE_READ_WRITE = 3;
    private const uint OPEN_EXISTING = 3;
    private const int SE_KERNEL_OBJECT = 6;
    private const uint OWNER_GROUP_DACL = 7;
    private const uint SDDL_REVISION_1 = 1;

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern SafeFileHandle CreateFile(
        string lpFileName,
        uint dwDesiredAccess,
        uint dwShareMode,
        IntPtr lpSecurityAttributes,
        uint dwCreationDisposition,
        uint dwFlagsAndAttributes,
        IntPtr hTemplateFile);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern uint GetSecurityInfo(
        SafeFileHandle handle,
        int objectType,
        uint securityInfo,
        out IntPtr pSidOwner,
        out IntPtr pSidGroup,
        out IntPtr pDacl,
        out IntPtr pSacl,
        out IntPtr pSecurityDescriptor);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool ConvertSecurityDescriptorToStringSecurityDescriptor(
        IntPtr securityDescriptor,
        uint requestedStringSdRevision,
        uint securityInformation,
        out IntPtr stringSecurityDescriptor,
        out uint stringSecurityDescriptorLen);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr hMem);

    [GeneratedRegex(@"D:([^(]*)(.*)$", RegexOptions.CultureInvariant)]
    private static partial Regex DaclRegex();

    [GeneratedRegex(@"\(([^)]+)\)", RegexOptions.CultureInvariant)]
    private static partial Regex AceRegex();

    public static PipeAclVerificationResult VerifyHandle(SafeHandle handle)
    {
        if (handle is null || handle.IsInvalid)
        {
            return new PipeAclVerificationResult(false, null, null, "Invalid Named Pipe handle.");
        }

        string userSid;
        try
        {
            userSid = WindowsIdentity.GetCurrent().User?.Value ?? string.Empty;
        }
        catch (Exception ex)
        {
            return new PipeAclVerificationResult(false, null, null, $"Unable to resolve CurrentUser SID: {ex.Message}");
        }
        if (string.IsNullOrWhiteSpace(userSid))
        {
            return new PipeAclVerificationResult(false, null, null, "CurrentUser SID is empty.");
        }

        try
        {
            var rc = GetSecurityInfoHandle(handle, SE_KERNEL_OBJECT, OWNER_GROUP_DACL, out _, out _, out _, out _, out var sd);
            if (rc != 0)
            {
                return new PipeAclVerificationResult(false, userSid, null, $"GetSecurityInfo failed: {new Win32Exception((int)rc).Message}");
            }

            try
            {
                if (!ConvertSecurityDescriptorToStringSecurityDescriptor(sd, SDDL_REVISION_1, OWNER_GROUP_DACL, out var strPtr, out _))
                {
                    var err = Marshal.GetLastWin32Error();
                    return new PipeAclVerificationResult(false, userSid, null, $"ConvertSecurityDescriptorToStringSecurityDescriptor failed: {new Win32Exception(err).Message}");
                }

                try
                {
                    var sddl = Marshal.PtrToStringUni(strPtr) ?? string.Empty;
                    return ValidateSddl(sddl, userSid);
                }
                finally
                {
                    LocalFree(strPtr);
                }
            }
            finally
            {
                LocalFree(sd);
            }
        }
        catch (Exception ex)
        {
            return new PipeAclVerificationResult(false, userSid, null, $"Named Pipe ACL inspection failed: {ex.Message}");
        }
    }

    [DllImport("advapi32.dll", EntryPoint = "GetSecurityInfo", SetLastError = true)]
    private static extern uint GetSecurityInfoHandle(
        SafeHandle handle,
        int objectType,
        uint securityInfo,
        out IntPtr pSidOwner,
        out IntPtr pSidGroup,
        out IntPtr pDacl,
        out IntPtr pSacl,
        out IntPtr pSecurityDescriptor);

    public static PipeAclVerificationResult Verify(string pipePath)
    {
        if (string.IsNullOrWhiteSpace(pipePath) || !pipePath.StartsWith(@"\\.\pipe\", StringComparison.OrdinalIgnoreCase))
        {
            return new PipeAclVerificationResult(false, null, null, "Invalid Windows Named Pipe path.");
        }

        string userSid;
        try
        {
            userSid = WindowsIdentity.GetCurrent().User?.Value ?? string.Empty;
        }
        catch (Exception ex)
        {
            return new PipeAclVerificationResult(false, null, null, $"Unable to resolve CurrentUser SID: {ex.Message}");
        }
        if (string.IsNullOrWhiteSpace(userSid))
        {
            return new PipeAclVerificationResult(false, null, null, "CurrentUser SID is empty.");
        }

        try
        {
            SafeFileHandle? handle = null;
            var lastErr = 0;
            for (var attempt = 0; attempt < 10; attempt++)
            {
                handle = CreateFile(pipePath, READ_CONTROL, FILE_SHARE_READ_WRITE, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero);
                if (!handle.IsInvalid) break;
                lastErr = Marshal.GetLastWin32Error();
                handle.Dispose();
                handle = null;
                // Single-instance NamedPipeServerStream briefly returns ERROR_FILE_NOT_FOUND (2) or ERROR_PIPE_BUSY (231)
                // between Disconnect() and the next WaitForConnection().
                if (lastErr != 2 && lastErr != 231) break;
                Thread.Sleep(50);
            }
            if (handle is null || handle.IsInvalid)
            {
                return new PipeAclVerificationResult(false, userSid, null, $"CreateFile(READ_CONTROL) failed: {new Win32Exception(lastErr).Message}");
            }
            using (handle)
            {
                var rc = GetSecurityInfo(handle, SE_KERNEL_OBJECT, OWNER_GROUP_DACL, out _, out _, out _, out _, out var sd);
                if (rc != 0)
                {
                    return new PipeAclVerificationResult(false, userSid, null, $"GetSecurityInfo failed: {new Win32Exception((int)rc).Message}");
                }

                try
                {
                    if (!ConvertSecurityDescriptorToStringSecurityDescriptor(sd, SDDL_REVISION_1, OWNER_GROUP_DACL, out var strPtr, out _))
                    {
                        var err = Marshal.GetLastWin32Error();
                        return new PipeAclVerificationResult(false, userSid, null, $"ConvertSecurityDescriptorToStringSecurityDescriptor failed: {new Win32Exception(err).Message}");
                    }

                    try
                    {
                        var sddl = Marshal.PtrToStringUni(strPtr) ?? string.Empty;
                        return ValidateSddl(sddl, userSid);
                    }
                    finally
                    {
                        LocalFree(strPtr);
                    }
                }
                finally
                {
                    LocalFree(sd);
                }
            }
        }
        catch (Exception ex)
        {
            return new PipeAclVerificationResult(false, userSid, null, $"Named Pipe ACL inspection failed: {ex.Message}");
        }
    }

    public static PipeAclVerificationResult ValidateSddl(string sddl, string userSid)
    {
        if (string.IsNullOrWhiteSpace(sddl) || string.IsNullOrWhiteSpace(userSid))
        {
            return new PipeAclVerificationResult(false, userSid, sddl, "Missing SDDL or userSid.");
        }

        var daclMatch = DaclRegex().Match(sddl);
        if (!daclMatch.Success)
        {
            return new PipeAclVerificationResult(false, userSid, sddl, "Missing DACL in Named Pipe SDDL.");
        }

        var daclFlags = daclMatch.Groups[1].Value;
        var hasProtectedDacl = daclFlags.Contains('P');
        var aces = AceRegex().Matches(daclMatch.Groups[2].Value).Select(m => m.Groups[1].Value).ToList();

        var allowedExact = new HashSet<string>(StringComparer.Ordinal)
        {
            "A;;0x1f019f;;;SY",
            "A;;FA;;;SY",
            $"A;;0x1f019f;;;{userSid}",
            $"A;;FA;;;{userSid}",
        };

        var unexpected = aces.Where(a => !allowedExact.Contains(a)).ToList();
        var hasSy = aces.Contains("A;;0x1f019f;;;SY") || aces.Contains("A;;FA;;;SY");
        var hasUser = aces.Contains($"A;;0x1f019f;;;{userSid}") || aces.Contains($"A;;FA;;;{userSid}");

        var ok = hasProtectedDacl && aces.Count == 2 && unexpected.Count == 0 && hasSy && hasUser;
        return ok
            ? new PipeAclVerificationResult(true, userSid, sddl, null)
            : new PipeAclVerificationResult(false, userSid, sddl, $"Named Pipe DACL failed CurrentUser+SYSTEM policy: {sddl}");
    }
}
