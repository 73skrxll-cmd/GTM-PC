// Read-only WDDM queries. Layouts follow the Windows SDK d3dkmthk.h for x64.
// Query 31 identifies the adapter. Query 62 reports temperature in tenths of °C.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class GtmAdapter {
    [StructLayout(LayoutKind.Sequential)] struct Adapters { public uint Count; public IntPtr Items; }
    [StructLayout(LayoutKind.Sequential)] struct Adapter { public uint Handle, Low, High, Sources, Preferred; }
    [StructLayout(LayoutKind.Sequential)] struct Query { public uint Handle, Kind; public IntPtr Data; public uint Size; }
    [DllImport("gdi32.dll")] static extern int D3DKMTEnumAdapters2(ref Adapters data);
    [DllImport("gdi32.dll")] static extern int D3DKMTQueryAdapterInfo(ref Query data);
    [DllImport("gdi32.dll")] static extern int D3DKMTCloseAdapter(ref uint handle);
    public class Reading {
        public string Id, Luid;
        public int Tenths;
    }
    static bool Read(uint handle, uint kind, IntPtr data, uint length) {
        for(int p=0; p<length; p+=4) Marshal.WriteInt32(data,p,0);
        Query query = new Query { Handle=handle, Kind=kind, Data=data, Size=length };
        return D3DKMTQueryAdapterInfo(ref query)==0;
    }
    public static Reading[] Get() {
        var result = new List<Reading>();
        const int max=32;
        int stride=Marshal.SizeOf(typeof(Adapter));
        IntPtr items=Marshal.AllocHGlobal(max*stride);
        IntPtr data=Marshal.AllocHGlobal(64);
        var list=new Adapters { Count=max, Items=items };
        try {
            if(D3DKMTEnumAdapters2(ref list)!=0 || list.Count>max)return result.ToArray();
            for(int i=0;i<list.Count;i++){
                Adapter a=(Adapter)Marshal.PtrToStructure(IntPtr.Add(items,i*stride),typeof(Adapter));
                try {
                    // A linked group must not be presented as one identifiable physical GPU.
                    if(!Read(a.Handle,30,data,4)||Marshal.ReadInt32(data)!=1)continue;
                    if(!Read(a.Handle,31,data,28))continue;
                    var row=new Reading {
                        Id=String.Format("VEN_{0:X4}&DEV_{1:X4}",Marshal.ReadInt32(data,4),Marshal.ReadInt32(data,8)),
                        Luid=String.Format("0x{0:x8}_0x{1:x8}",a.High,a.Low)
                    };
                    if(Read(a.Handle,62,data,64))row.Tenths=Marshal.ReadInt32(data,56);
                    result.Add(row);
                } finally { D3DKMTCloseAdapter(ref a.Handle); }
            }
        } finally { Marshal.FreeHGlobal(data); Marshal.FreeHGlobal(items); }
        return result.ToArray();
    }
}
