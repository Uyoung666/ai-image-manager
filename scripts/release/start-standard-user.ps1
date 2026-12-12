$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;

public static class StandardReleaseUser {
    [StructLayout(LayoutKind.Sequential)]
    private struct SidAttributes {
        public IntPtr Sid;
        public uint Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfo {
        public int Size;
        public IntPtr Reserved, Desktop, Title;
        public int X, Y, XSize, YSize, XCount, YCount, Fill, Flags;
        public short Show, ReservedSize;
        public IntPtr ReservedBytes, Input, Output, Error;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo {
        public IntPtr Process, Thread;
        public int Pid, ThreadId;
    }

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool CreateRestrictedToken(
        IntPtr existing, uint flags, uint count, ref SidAttributes disabled,
        uint deleteCount, IntPtr deleted, uint restrictCount, IntPtr restrictions,
        out IntPtr token);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool SetTokenInformation(
        IntPtr token, int kind, ref SidAttributes value, int length);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool SetTokenInformation(
        IntPtr token, int kind, IntPtr value, int length);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(
        IntPtr token, int kind, IntPtr value, int size, out int length);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool LookupPrivilegeValue(string system, string name, out long privilege);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(
        string descriptor, uint revision, out IntPtr security, out uint size);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool SetKernelObjectSecurity(IntPtr handle, uint information, IntPtr security);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetSecurityDescriptorDacl(
        IntPtr security, out bool present, out IntPtr dacl, out bool defaulted);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr thread);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr memory);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcessAsUser(
        IntPtr token, string file, StringBuilder command, IntPtr processAttributes,
        IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment,
        string cwd, ref StartupInfo startup, out ProcessInfo process);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcessWithTokenW(
        IntPtr token, uint logonFlags, string file, StringBuilder command,
        uint flags, IntPtr environment, string cwd, ref StartupInfo startup,
        out ProcessInfo process);

    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetEnvironmentStringsW();

    [DllImport("kernel32.dll")]
    private static extern bool FreeEnvironmentStringsW(IntPtr environment);

    private const int Integrity = 25;
    private const int Privileges = 3;
    private const int DefaultDacl = 6;

    private static void Require(bool result) {
        if (!result) throw new Win32Exception(Marshal.GetLastWin32Error());
    }

    private static void Require(bool result, string operation) {
        if (!result) {
            int error = Marshal.GetLastWin32Error();
            throw new Win32Exception(error, operation + ": " + new Win32Exception(error).Message);
        }
    }

    private static byte[] BinarySid(string value) {
        SecurityIdentifier sid = new SecurityIdentifier(value);
        byte[] bytes = new byte[sid.BinaryLength];
        sid.GetBinaryForm(bytes, 0);
        return bytes;
    }

    private static void VerifyToken(IntPtr token) {
        using (WindowsIdentity identity = new WindowsIdentity(token)) {
            WindowsPrincipal principal = new WindowsPrincipal(identity);
            if (principal.IsInRole(WindowsBuiltInRole.Administrator))
                throw new InvalidOperationException("Effective administrator SID is enabled");
        }
        int size;
        GetTokenInformation(token, Integrity, IntPtr.Zero, 0, out size);
        IntPtr buffer = Marshal.AllocHGlobal(size);
        try {
            Require(GetTokenInformation(token, Integrity, buffer, size, out size), "Read token integrity");
            if (new SecurityIdentifier(Marshal.ReadIntPtr(buffer)).Value != "S-1-16-8192")
                throw new InvalidOperationException("Expected Medium integrity");
        } finally { Marshal.FreeHGlobal(buffer); }
        // UAC can still report an elevated origin for a filtered runner token.
        // Validate its actual privileges, groups, integrity and write access.
        VerifyPrivileges(token);
    }

    private static void VerifyPrivileges(IntPtr token) {
        long traverse;
        Require(LookupPrivilegeValue(null, "SeChangeNotifyPrivilege", out traverse), "Look up traverse privilege");
        int size;
        GetTokenInformation(token, Privileges, IntPtr.Zero, 0, out size);
        IntPtr buffer = Marshal.AllocHGlobal(size);
        try {
            Require(GetTokenInformation(token, Privileges, buffer, size, out size), "Read token privileges");
            int count = Marshal.ReadInt32(buffer);
            if (count > 1 || (count == 1 && Marshal.ReadInt64(buffer, sizeof(int)) != traverse))
                throw new InvalidOperationException("Unexpected effective privileges on application token");
        } finally { Marshal.FreeHGlobal(buffer); }
    }

    private static void AllowUserTokenAccess(IntPtr token) {
        AllowUserTokenAccess(token, IntPtr.Zero);
    }

    private static void AllowUserTokenAccess(IntPtr token, IntPtr process) {
        // The elevated runner's token DACL can grant access only to Administrators
        // and SYSTEM. After disabling Administrators, Chromium must still be able
        // to open and duplicate its own token to create sandboxed renderers.
        using (WindowsIdentity identity = new WindowsIdentity(token)) {
            IntPtr security;
            uint size;
            Require(ConvertStringSecurityDescriptorToSecurityDescriptor(
                "D:(A;;GA;;;" + identity.User.Value + ")(A;;GA;;;SY)S:(ML;;NW;;;ME)",
                1, out security, out size), "Build user token DACL");
            try {
                // Lower both the token's object label and its integrity field.
                // Chromium opens its own token with TOKEN_ALL_ACCESS.
                Require(SetKernelObjectSecurity(token, 0x14, security), "Set user token DACL and label");
                if (process != IntPtr.Zero)
                    Require(SetKernelObjectSecurity(process, 0x14, security),
                        "Set user process DACL and label");
                bool present, defaulted;
                IntPtr dacl;
                Require(GetSecurityDescriptorDacl(security, out present, out dacl, out defaulted),
                    "Read user token default DACL");
                if (!present || dacl == IntPtr.Zero)
                    throw new InvalidOperationException("User token DACL is missing");
                IntPtr value = Marshal.AllocHGlobal(IntPtr.Size);
                try {
                    Marshal.WriteIntPtr(value, dacl);
                    Require(SetTokenInformation(token, DefaultDacl, value, IntPtr.Size),
                        "Set user token default DACL");
                } finally { Marshal.FreeHGlobal(value); }
            } finally { LocalFree(security); }
        }
    }

    private static void PrepareProcessToken(IntPtr process) {
        IntPtr primary;
        Require(OpenProcessToken(process, 0xF01FF, out primary), "Open suspended application token");
        try {
            // CreateProcessAsUser can duplicate the token into a new object
            // owned by the elevated creator. Configure that actual object
            // before Chromium starts creating its sandboxed children.
            AllowUserTokenAccess(primary, process);
            VerifyToken(primary);
        } finally { CloseHandle(primary); }
    }

    public static object VerifyProcess(int pid) {
        using (Process process = Process.GetProcessById(pid)) {
            IntPtr token;
            Require(OpenProcessToken(process.Handle, 0xF01FF, out token),
                "Open application token with Chromium sandbox access");
            try { VerifyToken(token); } finally { CloseHandle(token); }
            // Read the identity from the same process whose token we verified.
            return new {
                pid = process.Id,
                createdAt = process.StartTime.ToUniversalTime().Ticks.ToString(),
                path = process.MainModule.FileName
            };
        }
    }

    private static void ProbeWrite(string directory) {
        string probe = Path.Combine(directory, ".aim-release-probe-" + Guid.NewGuid());
        using (File.Create(probe, 1, FileOptions.DeleteOnClose)) {}
    }

    private static void VerifyMsiAccess(IntPtr token, string root) {
        using (WindowsImpersonationContext standard = WindowsIdentity.Impersonate(token)) {
            ProbeWrite(root);
            try { ProbeWrite(Path.GetDirectoryName(root)); }
            catch (UnauthorizedAccessException) { return; }
            throw new InvalidOperationException("MSI parent is writable by the test user");
        }
    }

    public static int Start(string file, string arguments, string msiRoot) {
        GCHandle admin = GCHandle.Alloc(BinarySid("S-1-5-32-544"), GCHandleType.Pinned);
        byte[] mediumSid = BinarySid("S-1-16-8192");
        GCHandle medium = GCHandle.Alloc(mediumSid, GCHandleType.Pinned);
        IntPtr token = IntPtr.Zero;
        try {
            using (WindowsIdentity runner = WindowsIdentity.GetCurrent()) {
                SidAttributes disabled = new SidAttributes { Sid = admin.AddrOfPinnedObject() };
                Require(CreateRestrictedToken(runner.Token, 1, 1, ref disabled,
                    0, IntPtr.Zero, 0, IntPtr.Zero, out token), "CreateRestrictedToken");
            }
            SidAttributes label = new SidAttributes { Sid = medium.AddrOfPinnedObject(), Attributes = 0x20 };
            Require(SetTokenInformation(token, Integrity, ref label,
                Marshal.SizeOf(typeof(SidAttributes)) + mediumSid.Length), "SetTokenInformation");
            AllowUserTokenAccess(token);
            VerifyToken(token);
            if (!String.IsNullOrEmpty(msiRoot)) VerifyMsiAccess(token, msiRoot);
            StartupInfo startup = new StartupInfo { Size = Marshal.SizeOf(typeof(StartupInfo)) };
            ProcessInfo process;
            string command = "\"" + file + "\" " + arguments;
            bool started = CreateProcessAsUser(token, file, new StringBuilder(command),
                IntPtr.Zero, IntPtr.Zero, false, 4, IntPtr.Zero, Path.GetDirectoryName(file),
                ref startup, out process);
            if (!started && Marshal.GetLastWin32Error() == 1314) {
                // Both APIs receive the same restricted token. This fallback covers
                // runners with impersonation rights but no process quota privilege.
                IntPtr environment = GetEnvironmentStringsW();
                if (environment == IntPtr.Zero)
                    throw new InvalidOperationException("Could not keep the isolated test environment");
                try {
                    Require(CreateProcessWithTokenW(token, 0, file, new StringBuilder(command),
                        0x404, environment, Path.GetDirectoryName(file), ref startup, out process),
                        "CreateProcessWithTokenW");
                } finally {
                    FreeEnvironmentStringsW(environment);
                }
            } else {
                Require(started, "CreateProcessAsUser");
            }
            try {
                PrepareProcessToken(process.Process);
                if (ResumeThread(process.Thread) == UInt32.MaxValue)
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "Resume standard-user application");
                return process.Pid;
            } catch {
                using (Process failed = Process.GetProcessById(process.Pid)) {
                    failed.Kill();
                    failed.WaitForExit();
                }
                throw;
            } finally {
                CloseHandle(process.Thread);
                CloseHandle(process.Process);
            }
        } finally {
            if (token != IntPtr.Zero) CloseHandle(token);
            medium.Free();
            admin.Free();
        }
    }
}
'@

if ($env:AIM_STANDARD_VERIFY_PID) {
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    [StandardReleaseUser]::VerifyProcess([int]$env:AIM_STANDARD_VERIFY_PID) | ConvertTo-Json -Compress
} else {
    $processId = [StandardReleaseUser]::Start(
        $env:AIM_STANDARD_EXECUTABLE,
        $env:AIM_STANDARD_ARGUMENTS,
        $env:AIM_STANDARD_MSI_ROOT
    )
    Write-Output $processId
    $process = [Diagnostics.Process]::GetProcessById($processId)
    try {
        $process.WaitForExit()
        exit $process.ExitCode
    } finally {
        $process.Dispose()
    }
}
