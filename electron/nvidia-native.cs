// Windows PowerShell 5.1 / .NET Framework. Only the public NVAPI DRS entry points
// listed in NVIDIA's nvapi_interface.h. No driver binary or SDK is distributed.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

public static class GtmNvidia
{
    // NVDRS_PROFILE_V1 and NVDRS_APPLICATION_V4. NVAPI_UnicodeString is 2048 UTF-16 units.
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Profile
    {
        public uint Version;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 2048)] public string Name;
        public uint GpuSupport, Predefined, Apps, Settings;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Application
    {
        public uint Version, Predefined;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 2048)] public string Name;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 2048)] public string FriendlyName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 2048)] public string Launcher;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 2048)] public string Files;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 2048)] public string CommandLine;
    }

    // NVDRS_SETTING_V1, packed to 4 bytes, DWORD fields only. Each value union
    // reserves 4100 bytes (NVDRS_BINARY_SETTING), even for a four-byte value.
    [StructLayout(LayoutKind.Explicit, Size = 12320)]
    struct Setting
    {
        [FieldOffset(0)] public uint Version;
        [FieldOffset(4100)] public uint Id;
        [FieldOffset(4104)] public uint Type;
        [FieldOffset(4108)] public uint Location;
        [FieldOffset(4112)] public uint Predefined;
        [FieldOffset(8220)] public uint Value;
    }

    const uint Power = 0x1057EB71, PreferMax = 1;
    const int InvalidArgument = -5, AppNotFound = -166, SettingNotFound = -160, Ambiguous = -182, IncompatibleVersion = -9;
    // V3 is the prefix of V4 through the Metro / command line flags.
    const uint AppV3 = 0x30000 | 16396, AppV4 = 0x40000 | 20492;
    const uint LoadLibrarySearchSystem32 = 0x800;

    public static bool LayoutValid()
    {
        return IntPtr.Size == 8 && Marshal.SizeOf(typeof(Profile)) == 4116 &&
            Marshal.OffsetOf(typeof(Profile), "Apps").ToInt32() == 4108 &&
            Marshal.SizeOf(typeof(Application)) == 20492 &&
            Marshal.OffsetOf(typeof(Application), "Flags").ToInt32() == 16392 &&
            Marshal.OffsetOf(typeof(Application), "CommandLine").ToInt32() == 16396 &&
            Marshal.SizeOf(typeof(Setting)) == 12320 &&
            Marshal.OffsetOf(typeof(Setting), "Value").ToInt32() == 8220;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern IntPtr LoadLibraryExW(string file, IntPtr reserved, uint flags);
    [DllImport("kernel32.dll", ExactSpelling = true, CharSet = CharSet.Ansi)]
    static extern IntPtr GetProcAddress(IntPtr library, string symbol);
    [DllImport("kernel32.dll")]
    static extern bool FreeLibrary(IntPtr library);

    // x64 Windows uses the same native calling convention for all delegates.
    delegate IntPtr Query(uint id);
    delegate int Simple();
    delegate int Enumerate([Out] IntPtr[] devices, out uint count);
    delegate int CreateSession(out IntPtr session);
    delegate int SessionOp(IntPtr session);
    delegate int Find(IntPtr session, [MarshalAs(UnmanagedType.LPWStr)] string path, out IntPtr profile, ref Application app);
    delegate int EnumApps(IntPtr session, IntPtr profile, uint start, ref uint count, IntPtr applications);
    delegate int ReadProfile(IntPtr session, IntPtr profile, ref Profile info);
    delegate int SpecialProfile(IntPtr session, out IntPtr profile);
    delegate int MakeProfile(IntPtr session, ref Profile info, out IntPtr profile);
    delegate int MakeApp(IntPtr session, IntPtr profile, ref Application app);
    delegate int ReadValue(IntPtr session, IntPtr profile, uint id, ref Setting setting);
    delegate int ChangeValue(IntPtr session, IntPtr profile, ref Setting setting);
    delegate int RemoveValue(IntPtr session, IntPtr profile, uint id);
    delegate int RemoveProfile(IntPtr session, IntPtr profile);

    class Failure : Exception
    {
        internal readonly int Code;
        internal Failure(int code) { Code = code; }
    }

    static void Check(int status) { if (status != 0) throw new Failure(status); }

    public sealed class Result
    {
        public string State;
        public string Name;
        public string Reason;
        public string[] Applications;
        public string Scope;
        public int Code;
        public string Issue;
        public uint Expected, Received;
        public bool Saving;
    }

    static string Normalize(string name)
    {
        return (name ?? "").Replace('/', '\\').ToUpperInvariant();
    }

    // DRS can store just the filename or a relative suffix, e.g. bin\win64\cs2.exe.
    // Never use a basename to retry a failed lookup of the full library path.
    static bool Matches(string path, string name)
    {
        string target = Normalize(path), exe = Normalize(name);
        if (target == exe) return true;
        if (exe.Contains(":") || exe.StartsWith(@"\\", StringComparison.Ordinal)) return false;
        return target.EndsWith('\\' + exe.TrimStart('\\'), StringComparison.Ordinal);
    }

    // Include the complete binding, not just the visible basename. The identity
    // survives a driver reordering its applications but not replacing one.
    static string Identity(Application app)
    {
        return Normalize(app.Name) + "\0" + Normalize(app.Launcher) + "\0" + Normalize(app.Files);
    }

    static string Fingerprint(string[] bindings)
    {
        Array.Sort(bindings, StringComparer.Ordinal);
        using (SHA256 hash = SHA256.Create())
            return BitConverter.ToString(hash.ComputeHash(Encoding.Unicode.GetBytes(String.Join("\0", bindings)))).Replace("-", "");
    }

    static bool SameScope(Result row, string expected)
    {
        // Old journals and new GTM-created profiles can only own one EXE.
        return row.Applications != null && (String.IsNullOrEmpty(expected)
            ? row.Applications.Length == 1 : row.Scope == expected);
    }

    sealed class Driver : IDisposable
    {
        IntPtr library, session, profile, global, basis;
        Query query;
        Simple unload;
        Profile info;
        uint appVersion = AppV4;

        T Api<T>(uint id) where T : class
        {
            IntPtr pointer = query(id);
            if (pointer == IntPtr.Zero) throw new Failure(-3);
            return (T)(object)Marshal.GetDelegateForFunctionPointer(pointer, typeof(T));
        }

        internal void Open()
        {
            if (!LayoutValid()) throw new Failure(-104);
            string file = Path.Combine(Environment.SystemDirectory, "nvapi64.dll");
            library = LoadLibraryExW(file, IntPtr.Zero, LoadLibrarySearchSystem32);
            if (library == IntPtr.Zero) throw new Failure(-2);
            IntPtr symbol = GetProcAddress(library, "nvapi_QueryInterface");
            if (symbol == IntPtr.Zero) throw new Failure(-3);
            query = (Query)Marshal.GetDelegateForFunctionPointer(symbol, typeof(Query));
            Check(Api<Simple>(0x0150e828)());
            unload = Api<Simple>(0xd22bdd7e);
            uint count;
            Check(Api<Enumerate>(0xe5ac921f)(new IntPtr[64], out count));
            if (count == 0) throw new Failure(-6);
            Reload();
        }

        void Reload()
        {
            // Discard the previous session to verify the persisted result, not a local cache.
            if (session != IntPtr.Zero) Check(Api<SessionOp>(0xdad9cff8)(session));
            session = IntPtr.Zero;
            Check(Api<CreateSession>(0x0694d52e)(out session));
            Check(Api<SessionOp>(0x375dbd6b)(session));
            Check(Api<SpecialProfile>(0xda8466a0)(session, out basis));
            Check(Api<SpecialProfile>(0x617bff9f)(session, out global));
        }

        public void Dispose()
        {
            try
            {
                if (session != IntPtr.Zero) Api<SessionOp>(0xdad9cff8)(session);
                if (unload != null) unload();
            }
            finally { if (library != IntPtr.Zero) FreeLibrary(library); }
        }

        void RequireLocal()
        {
            if (profile == IntPtr.Zero || profile == new IntPtr(-1) || profile == global || profile == basis)
                throw new Failure(-1001);
        }

        Result Conflict(string reason)
        {
            return new Result { State = "conflict", Reason = reason, Name = info.Name };
        }

        // A missing extension is safe only for a known companion in the
        // same game family. The selected EXE must still match exactly.
        static bool GameAlias(string path, string name)
        {
            string target = System.IO.Path.GetFileName(path).ToLowerInvariant();
            string alias = name.ToLowerInvariant();
            switch (target)
            {
                case "fortniteclient-win64-shipping.exe":
                    return alias == "fortniteclient-win64-shipping" || alias == "fortniteclient-win64-shipping_eac"
                        || alias == "fortniteclient-win64-shipping_eac_eos" || alias == "fortniteclient-win64-shipping_be"
                        || alias == "fortnitelauncher";
                case "tslgame.exe":
                    return alias == "tslgame" || alias == "tslgame_be";
                case "cs2.exe": case "dota2.exe": case "project8.exe":
                    return alias + ".exe" == target;
                default: return false;
            }
        }

        Result Incomplete(string issue, uint received, int code = 0)
        {
            Result row = Conflict("incomplete");
            row.Issue = issue;
            row.Expected = info.Apps;
            row.Received = received;
            row.Code = code;
            return row;
        }

        // NvAPI_DRS_EnumApplications takes a contiguous array. A one-element
        // buffer and a new call at every index can stop mid-profile. Always
        // start at zero and advance only by the number actually returned.
        Result EnumerateApplications(Application[] items, uint version, bool single)
        {
            EnumApps enumerate = Api<EnumApps>(0x7fa2173a);
            int stride = (int)(version & 0xffff), size = Marshal.SizeOf(typeof(Application));
            int end = items.Length * stride;
            // Each V3 item lacks the command-line field. Reserve one zero-padded
            // V4 slot so marshaling cannot consume the next item's header.
            byte[] buffer = new byte[end + (version == AppV3 ? size : 0)];
            GCHandle pin = GCHandle.Alloc(buffer, GCHandleType.Pinned);
            try
            {
                IntPtr start = pin.AddrOfPinnedObject();
                uint read = 0;
                while (read < info.Apps)
                {
                    uint capacity = single ? 1u : info.Apps - read, count = capacity;
                    if (read != 0) Array.Clear(buffer, 0, (int)capacity * stride);
                    for (int i = 0; i < capacity; i++)
                        Marshal.WriteInt32(start, i * stride, (int)version);
                    int status = enumerate(session, profile, read, ref count, start);
                    if (status != 0) return Incomplete("api", read, status);
                    if (count == 0 || count > capacity) return Incomplete("count", read);
                    for (int i = 0; i < count; i++)
                    {
                        int offset = i * stride;
                        if (version == AppV3)
                        {
                            Buffer.BlockCopy(buffer, offset, buffer, end, stride);
                            offset = end;
                        }
                        items[read++] = (Application)Marshal.PtrToStructure(IntPtr.Add(start, offset), typeof(Application));
                    }
                }
                return null;
            }
            finally { pin.Free(); }
        }

        Result ReadApplications(string path, Application match)
        {
            if (String.IsNullOrWhiteSpace(info.Name)) return Incomplete("name", 0);
            if (info.Apps == 0) return Incomplete("empty", 0);
            if (info.Apps > 64) return Conflict("large");
            if (match.Flags != 0 || !String.IsNullOrEmpty(match.CommandLine)) return Conflict("special");
            if (!Matches(path, match.Name)) return Conflict("path");

            Application[] members = new Application[info.Apps];
            if (info.Apps == 1) members[0] = match;
            else
            {
                // Find and Enum can accept different structure versions.
                // Restart the whole enumeration on a compatibility fallback.
                uint version = appVersion;
                Result error = EnumerateApplications(members, version, false);
                if (error != null && error.Code == IncompatibleVersion && version == AppV4)
                {
                    version = AppV3;
                    error = EnumerateApplications(members, version, false);
                }
                if (error != null && error.Code == InvalidArgument && error.Received == 0)
                    error = EnumerateApplications(members, version, true);
                if (error != null && error.Code == InvalidArgument && error.Received == 0 && version == AppV4)
                {
                    // Older drivers sometimes report -5 in place of -9.
                    error = EnumerateApplications(members, AppV3, false);
                    if (error != null && error.Code == InvalidArgument && error.Received == 0)
                        error = EnumerateApplications(members, AppV3, true);
                }
                if (error != null) return error;
            }

            string[] names = new string[info.Apps], bindings = new string[info.Apps];
            bool matched = false;
            for (uint i = 0; i < info.Apps; i++)
            {
                Application member = members[i];
                if (member.Flags != 0 || !String.IsNullOrEmpty(member.CommandLine)) return Conflict("special");
                if (String.IsNullOrWhiteSpace(member.Name)) return Incomplete("blank", i);
                // DRS appName is an identifier. A predefined companion may be an
                // alias or a binary without the .exe suffix. It is never executed.
                // Keep its full, unmodified binding in the consent fingerprint.
                string file = member.Name.Replace('/', '\\');
                names[i] = file.Substring(file.LastIndexOf('\\') + 1);
                string label = names[i];
                if (String.IsNullOrWhiteSpace(label) || label != label.Trim() || label.EndsWith(".") ||
                    label.IndexOfAny(new char[]{':','*','?','"','<','>','|'}) >= 0 ||
                    file.Contains(@"..\") || file.StartsWith(@"\\", StringComparison.Ordinal))
                    return Incomplete("identifier", i);
                foreach (char ch in file)
                    if (Char.IsControl(ch) || Char.GetUnicodeCategory(ch) == System.Globalization.UnicodeCategory.Format ||
                        ch == '\uFFFD') return Incomplete("identifier", i);
                if (!label.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) && member.Predefined != 1 &&
                    !(label == file && GameAlias(path, label)))
                    return Incomplete("identifier", i);
                string identity = Identity(member);
                if (Array.IndexOf(bindings, identity, 0, (int)i) >= 0) return Incomplete("duplicate", i);
                bindings[i] = identity;
                if (Matches(path, member.Name) && identity == Identity(match)) matched = true;
            }
            if (!matched) return Conflict("path");
            return new Result { State = "available", Name = info.Name, Applications = names, Scope = Fingerprint(bindings) };
        }

        // Retry only from a clean session, never while a new profile is staged.
        // Disappearance or replacement must not turn a failed read into consent.
        Result ReadSnapshot(string path)
        {
            Result row = Read(path);
            if (row.Reason != "incomplete" || (row.Issue != "api" && row.Issue != "count" && row.Issue != "empty"))
                return row;
            Reload();
            Result fresh = Read(path);
            return fresh.Name == row.Name && fresh.State != "missing" ? fresh : row;
        }

        Result Read(string path)
        {
            info = new Profile { Version = 0x10000 | 4116 };
            Application app = new Application { Version = appVersion };
            Find find = Api<Find>(0xeee566b2);
            int found = find(session, path, out profile, ref app);
            bool invalidV4 = found == InvalidArgument && appVersion == AppV4;
            if ((found == IncompatibleVersion || invalidV4) && appVersion == AppV4)
            {
                // Older Windows 10 drivers may predate V4. The V4 allocation
                // safely contains the entire V3 layout. Do not retry V1/V2,
                // which lack the flags needed to reject special applications.
                appVersion = AppV3;
                app = new Application { Version = appVersion };
                found = find(session, path, out profile, ref app);
            }
            if (invalidV4 && found == AppNotFound) throw new Failure(InvalidArgument);
            if (found == Ambiguous) return Conflict("ambiguous");
            bool missing = found == AppNotFound;
            Result result = new Result { State = "missing" };
            if (!missing)
            {
                Check(found);
                if (profile == global || profile == basis) return Conflict("global");
                RequireLocal();
                Check(Api<ReadProfile>(0x61cd6fd6)(session, profile, ref info));
                result = ReadApplications(path, app);
                if (result.State == "conflict") return result;
            }
            Setting setting = new Setting { Version = 0x10000 | 12320 };
            int status = Api<ReadValue>(0x73bf8338)(session, missing ? global : profile, Power, ref setting);
            if (status == SettingNotFound) return result;
            Check(status);
            if (setting.Id != Power || setting.Type != 0 || setting.Location > 3) throw new Failure(-1001);
            // DeleteProfileSetting restores NVIDIA's preset. Never replace a manual override.
            if (!missing && setting.Location == 0 && setting.Predefined == 0)
                result.State = setting.Value == PreferMax ? "max" : "external";
            else if (setting.Value == PreferMax)
            {
                result.State = "external";
                result.Reason = "alreadyMax";
            }
            return result;
        }

        internal Result Run(string mode, string path, string name, bool created, string scope, ref bool saving)
        {
            Result before = ReadSnapshot(path);
            if (mode == "inspect") return before;
            if (before.Reason == "incomplete")
            {
                // A failed read is not proof of an external change. Keep the
                // recovery journal and the precise diagnostic for the caller.
                before.State = "error";
                return before;
            }
            bool apply = mode == "apply";
            if (apply)
            {
                if (created)
                {
                    if (before.State != "missing" || !name.StartsWith("GTM PC ", StringComparison.Ordinal))
                        throw new Failure(-1001);
                    info = new Profile { Version = 0x10000 | 4116, Name = name };
                    Check(Api<MakeProfile>(0xcc176068)(session, ref info, out profile));
                    RequireLocal();
                    Application app = new Application { Version = appVersion, Name = path };
                    Check(Api<MakeApp>(0x4347a9de)(session, profile, ref app));
                    before = Read(path);
                }
                if (before.State != "available" || before.Name != name || !SameScope(before, scope))
                    throw new Failure(-1001);
                Setting setting = new Setting {Version = 0x10000 | 12320, Id = Power, Value = PreferMax};
                Check(Api<ChangeValue>(0x577dd202)(session, profile, ref setting));
            }
            else
            {
                if (mode != "restore") throw new Failure(-1001);
                if (before.State != "max" || before.Name != name || !SameScope(before, scope))
                    return new Result { State = "changed" };
                // Remove only a pristine, newly created single-setting profile. Any other
                // driver setting is retained, even if it appeared after the original save.
                if (created && name.StartsWith("GTM PC ", StringComparison.Ordinal) &&
                    info.Predefined == 0 && info.Apps == 1 && info.Settings == 1)
                    Check(Api<RemoveProfile>(0x17093206)(session, profile));
                else
                    Check(Api<RemoveValue>(0xe4a26362)(session, profile, Power));
            }
            saving = true;
            Check(Api<SessionOp>(0xfcbc7e14)(session));
            Reload();
            Result after = ReadSnapshot(path);
            bool same = after.Name == name && SameScope(after, scope);
            if (apply ? !(same && after.State == "max")
                      : !((created && after.State == "missing") ||
                        (same && (after.State == "available" || after.Reason == "alreadyMax"))))
                throw new Failure(-1002);
            return after;
        }
    }

    public static Result Execute(string mode, string path, string name, bool created, string scope)
    {
        bool saving = false;
        try
        {
            if (String.IsNullOrEmpty(path) || path.Length >= 2048 || !Path.IsPathRooted(path) ||
                !path.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) || (mode != "inspect" &&
                (String.IsNullOrEmpty(name) || name.Length >= 2048))) throw new Failure(-1001);
            using (Driver driver = new Driver())
            {
                driver.Open();
                return driver.Run(mode, path, name, created, scope, ref saving);
            }
        }
        catch (Failure e) { return new Result { State = "error", Code = e.Code, Saving = saving }; }
    }
}
