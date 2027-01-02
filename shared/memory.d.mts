export type MemoryModule={
 form?:number;kind?:number;ecc?:boolean;
 manufacturer?:string;
 partNumber?:string;
 capacityGiB?:number|null;
 configuredSpeed?:number|null;
 speed?:number|null;
};
export function memoryReport(system:{memory?:MemoryModule[];slots?:number}):{
 modules:{configured:number|null;speed:number|null;model:string;capacity:number|null;slower:boolean}[];
 detail:string;
 slower:boolean;
};
