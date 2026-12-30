// Display modes reported by the Windows display driver, per active GDI source.
// No mode setting API is imported. A duplicated display shares its source.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class GtmDisplays {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Device {
        public int Size;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string Name;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string Label;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string Id;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string Key;
    }
    // DEVMODEW with only fields needed here, including dmSize for each query.
    [StructLayout(LayoutKind.Explicit, Size=220)]
    struct Mode {
        [FieldOffset(68)] public ushort Size;
        [FieldOffset(84)] public int Orientation;
        [FieldOffset(168)] public int Bits;
        [FieldOffset(172)] public int Width;
        [FieldOffset(176)] public int Height;
        [FieldOffset(180)] public int Flags;
        [FieldOffset(184)] public int Hz;
    }
    [DllImport("user32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
    static extern bool EnumDisplayDevicesW(string name,uint index,ref Device dev,uint flags);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
    static extern bool EnumDisplaySettingsW(string name,int index,ref Mode mode);
    public sealed class Screen {
        public string label;
        public bool primary;
        public int width, height, hz;
        public int[] rates;
    }
    public static Screen[] Read() {
        var list = new List<Screen>();
        for(uint i=0;i<64;i++){
            var dev=new Device{Size=Marshal.SizeOf(typeof(Device))};
            if(!EnumDisplayDevicesW(null,i,ref dev,0)) break;
            if((dev.Flags&1)==0 || (dev.Flags&8)!=0) continue;
            var current=new Mode{Size=220};
            if(!EnumDisplaySettingsW(dev.Name,-1,ref current)) continue;
            var rates=new SortedSet<int>();
            for(int j=0;j<8192;j++){
                var m=new Mode{Size=220};
                if(!EnumDisplaySettingsW(dev.Name,j,ref m)) break;
                if(m.Width==current.Width && m.Height==current.Height && m.Bits==current.Bits &&
                    m.Orientation==current.Orientation && (m.Flags&2)==0 && m.Hz>1) rates.Add(m.Hz);
            }
            var monitor=new Device{Size=dev.Size};
            var label=EnumDisplayDevicesW(dev.Name,0,ref monitor,0)?monitor.Label:"";
            var values=new int[rates.Count];
            rates.CopyTo(values);
            list.Add(new Screen{label=label,primary=(dev.Flags&4)!=0,width=current.Width,height=current.Height,hz=current.Hz,rates=values});
        }
        return list.ToArray();
    }
}
