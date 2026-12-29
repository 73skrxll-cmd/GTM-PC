// Some computers have both integrated AMD graphics and a discrete NVIDIA GPU.
// CPU and motherboard names are deliberately excluded.
export function graphicsAdapters(system){
 const codes=Array.isArray(system?.gpuVendors)?system.gpuVendors:[];
 const names=Array.isArray(system?.gpu)?system.gpu.filter(name=>typeof name==='string'):[];
 return {
  nvidia:codes.includes('VEN_10DE')||names.some(name=>/\b(NVIDIA|GeForce|Quadro)\b/i.test(name)),
  amd:codes.includes('VEN_1002')||names.some(name=>/\b(Radeon|AMD|Advanced Micro Devices)\b/i.test(name))
 };
}
