export type LoadValue=number|null;
export type LoadReport={value:LoadValue;values:LoadValue[];status:'missing'|'sampling'|'pressure'|'busy'|'observed'};
export function assess(points:{at:number;value:LoadValue}[],threshold?:number,condition?:boolean):LoadReport;
export const loadLimits:Record<'cpu'|'thread'|'ram'|'gpu'|'disk',number>;
export function gameAnalysis(samples:{fps:number;point:{cpu:{load:LoadValue;peak:LoadValue};ram:LoadValue;gpu:{name:string;load:LoadValue}[]|null;disks:{number:number;busy:LoadValue;queue:LoadValue}[]}}[]):{median:number;minimum:number;dips:number;matches:{name:string;hits:number;check:string}[]};
