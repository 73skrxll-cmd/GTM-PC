export type FpsSample={
 id:string;gameId:string;startedAt:string;endedAt:string;durationMs:number;frames:number;
 average:number;low1:number|null;low01:number|null;partial:boolean;partialEnd:boolean;alive:boolean;
};
export function completedSamples(gameId:string,history?:FpsSample[]):FpsSample[];
export function comparisonPair(samples:FpsSample[],beforeId?:string,afterId?:string):{before:FpsSample;after:FpsSample}|null;
export function isEarlier(before:FpsSample,after:FpsSample):boolean;
export function compareRates(before:number|null,after:number|null):{change:number;percent:number}|null;
