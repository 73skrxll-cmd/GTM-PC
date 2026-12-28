type Step={id:string;level:number;category:string;feature?:string;service?:string;special?:string;experimental?:boolean;sensitive?:boolean};
type Profile={id:string;level:number;additions:string[]};
export function presetSteps<T extends Step>(profiles:Profile[],profileId:string,available:T[]):T[];
export function systemInput(catalog:{profiles:Profile[];steps:Step[];features:{id:string}[]},selection:string[],profileId?:string):{profile:string;uses:Record<string,boolean>;power:string;game:string;sysmain:boolean;selected:string[]};
export function searchTweaks<T extends Step>(steps:T[],text:string,category:string,selected:Set<string>):T[];
