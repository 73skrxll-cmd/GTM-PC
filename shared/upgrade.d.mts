import type {System} from '../src/main';
import type {Measurement} from '../src/Sensors';
type Tip={id:string;category:string;title:string;reason:string;check:string;action?:string};
export function recommendations(system:System,measurement?:Measurement,health?:{disks:{name:string;grade:string}[]}):{label:string;cards:Tip[]};
