// Windows PowerShell 5.1 / .NET Framework. Only the public NVAPI DRS entry points
// listed in NVIDIA's nvapi_interface.h. No driver binary or SDK is distributed.
using System;
using System.IO;
using System.Runtime.InteropServices;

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
    const int AppNotFound = -166, SettingNotFound = -160, Ambiguous = -182, IncompatibleVersion = -9;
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
        public int Code;
        public bool Saving;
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

        Result Read(string path)
        {
            Application app = new Application { Version = appVersion };
            Find find = Api<Find>(0xeee566b2);
            int found = find(session, path, out profile, ref app);
            if (found == IncompatibleVersion && appVersion == AppV4)
            {
                // Older Windows 10 drivers may predate V4. The V4 allocation
                // safely contains the entire V3 layout. Do not retry V1/V2,
                // which lack the flags needed to reject special applications.
                appVersion = AppV3;
                app = new Application { Version = appVersion };
                found = find(session, path, out profile, ref app);
            }
            if (found == Ambiguous) return new Result { State = "conflict" };
            bool missing = found == AppNotFound;
            if (!missing)
            {
                Check(found);
                RequireLocal();
                info = new Profile { Version = 0x10000 | 4116 };
                Check(Api<ReadProfile>(0x61cd6fd6)(session, profile, ref info));
                if (info.Apps != 1 || String.IsNullOrEmpty(info.Name) || app.Flags != 0 ||
                    !(String.Equals(app.Name, path, StringComparison.OrdinalIgnoreCase) ||
                      String.Equals(app.Name, Path.GetFileName(path), StringComparison.OrdinalIgnoreCase)))
                    return new Result { State = "conflict" };
            }
            Setting setting = new Setting { Version = 0x10000 | 12320 };
            int status = Api<ReadValue>(0x73bf8338)(session, missing ? global : profile, Power, ref setting);
            Result result = new Result { State = missing ? "missing" : "available", Name = missing ? null : info.Name };
            if (status == SettingNotFound) return result;
            Check(status);
            if (setting.Id != Power || setting.Type != 0 || setting.Location > 3) throw new Failure(-1001);
            // Do not change any existing explicit local value, including NVIDIA presets.
            if (!missing && setting.Location == 0)
                result.State = setting.Predefined == 0 && setting.Value == PreferMax ? "max" : "external";
            else if (setting.Value == PreferMax) result.State = "external";
            return result;
        }

        internal Result Run(string mode, string path, string name, bool created, ref bool saving)
        {
            Result before = Read(path);
            if (mode == "inspect") return before;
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
                if (before.State != "available" || before.Name != name) throw new Failure(-1001);
                Setting setting = new Setting {Version = 0x10000 | 12320, Id = Power, Value = PreferMax};
                Check(Api<ChangeValue>(0x577dd202)(session, profile, ref setting));
            }
            else
            {
                if (mode != "restore") throw new Failure(-1001);
                if (before.State != "max" || before.Name != name)
                    return new Result { State = "changed" };
                // Remove only a pristine, newly created single-setting profile. Any other
                // driver setting is retained, even if it appeared after the original save.
                if (created && name.StartsWith("GTM PC ", StringComparison.Ordinal) &&
                    info.Predefined == 0 && info.Settings == 1)
                    Check(Api<RemoveProfile>(0x17093206)(session, profile));
                else
                    Check(Api<RemoveValue>(0xe4a26362)(session, profile, Power));
            }
            saving = true;
            Check(Api<SessionOp>(0xfcbc7e14)(session));
            Reload();
            Result after = Read(path);
            if (apply ? (after.Name != name || after.State != "max")
                      : !(after.State == "missing" || (after.Name == name && after.State == "available")))
                throw new Failure(-1002);
            return after;
        }
    }

    public static Result Execute(string mode, string path, string name, bool created)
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
                return driver.Run(mode, path, name, created, ref saving);
            }
        }
        catch (Failure e) { return new Result { State = "error", Code = e.Code, Saving = saving }; }
    }
}
