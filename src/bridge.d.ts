export type DriverProfile={state:'available'|'active'|'external'|'conflict'|'unsupported'|'pending';message:string;managed:boolean;profileName?:string;applications?:string[]};
export type FpsDay={date:string;average:number|null;durationMs:number;sessions:number};
export type FpsGame={history?:import('../shared/fps-comparison.mjs').FpsSample[];id:string;gameId:string;name:string;startedAt:string;lastAt:string;endedAt:string|null;alive:boolean;partial:boolean;partialEnd:boolean;durationMs:number;recordedMs:number;average:number|null;low1:number|null;low01:number|null;rejected?:number;frames:number;week:FpsDay[]};
export type FpsState={enabled:boolean;supported:boolean;phase:string;message:string;version:string;games:FpsGame[];runningGames:{id:string;name:string;pid:number}[]};
export type SecurityStatus={supported:boolean;checkedAt:string|null;firmware:'uefi'|'legacy'|'unknown';secureBoot:{enabled:boolean|null;source:'firmware'|'windows-boot'|'none';issue:'legacy'|'access'|null};tpm:{present:boolean|null;version:'1.2'|'2.0'|null;enabled:boolean|null;ready:boolean|null;lockedOut:boolean|null;source:'tbs'|'cim'|'get-tpm'|'none'}};
export type TweakProgressEvent={phase:'preparing'|'applying'|'verifying'|'rolling-back';id?:string;completed:number;total:number};
export type RestartRequest={required:boolean;scheduled:boolean;warning:string};
export type AppDialogRequest={id:string;type:'info'|'question'|'warning'|'error';title:string;message:string;detail:string;items:{title:string;detail:string}[];buttons:string[];cancelId:number;defaultId:number};
export type RestartState={pending:boolean;offer?:boolean;scheduled?:boolean;warning?:string;celebration?:{profile:string;count:number;version:'10'|'11'}};
import type {ActivityTarget} from '../shared/activity-target.mjs';
export type ActivityEntry={target?:ActivityTarget;id:string;at:string;kind:string;status:'success'|'error'|'warning'|'cancelled';title:string;detail:string};
export type DriverOffer={id:string;revision:number;title:string;class:string;device?:string;provider?:string;date?:string;current?:string;missing:boolean;blocked:''|'license'|'interactive'};
export type DriverSearch={ok:boolean;updates:DriverOffer[];checkedAt?:number};
export type DriverInstall={ok:boolean;code?:number;message:string;restart?:boolean;cancelled?:boolean};
import type { DriverCategory } from '../shared/drivers.mjs';
import type { System } from './main';
import type { OptimizationInput, OptimizationStatus, OptimizationResult } from './Optimization';
declare global {
 interface Window {
  lagophone?: {
   windowChrome?:boolean;
   whenWindowShown?:()=>Promise<void>;
   fpsStatus?:()=>Promise<FpsState>;
   setFpsEnabled?:(enabled:boolean)=>Promise<FpsState>;
   addFpsGame?:()=>Promise<FpsState>;
   setWindowTheme?:(theme:string)=>Promise<void>;
   onAppDialog?:(cb:(request:AppDialogRequest|{closed:string})=>void)=>()=>void;
   respondAppDialog?:(id:string,response:number)=>Promise<boolean>;
   restartAcknowledge:()=>Promise<{ok:boolean}>;
   restartStatus:()=>Promise<RestartState>;
   restartLater:()=>Promise<{ok:boolean}>;
   restartNow:()=>Promise<{ok:boolean;cancelled?:boolean}>;
   installedApps:()=>Promise<{ok:boolean;apps:Record<string,{name:string;version:string;source:string}>;error?:string}>;
   driverUpdates:(version:'10'|'11',refresh:boolean)=>Promise<DriverSearch>;
   installDriver:(version:'10'|'11',id:string,revision:number)=>Promise<DriverInstall>;
   driverSettings:()=>Promise<void>;
   driverCatalog:(version:'10'|'11')=>Promise<DriverCategory[]>;
   openDriver:(id:string,version:'10'|'11')=>Promise<void>;
   system:()=>Promise<System>;
   securityStatus?:()=>Promise<SecurityStatus>;
   openRecoverySettings?:()=>Promise<void>;
   action:(id:string,version:'10'|'11')=>Promise<string>;
   cancelDownload:(id:string)=>Promise<void>;
   download:(id:string)=>Promise<string>;
   open:(id:string)=>Promise<void>;
   onProgress:(cb:(p:{id:string;percent:number|null;bytes:number})=>void)=>()=>void;
   activities:()=>Promise<{items:ActivityEntry[];warning:string}>;
   clearActivities:()=>Promise<boolean>;
   gameDriver:(action:'inspect'|'apply'|'restore'|'forget',id:string,version:'10'|'11')=>Promise<DriverProfile|{cancelled:true}>;
   gameTool:(action:'graphics'|'startup'|'amd'|'copy',id:string|null,version:'10'|'11')=>Promise<void>;
   gameOptimizationStatus:()=>Promise<OptimizationStatus>;
   restoreGameOptimization:()=>Promise<OptimizationResult>;
   powerOptimizationStatus:()=>Promise<OptimizationStatus & {plans?:Record<string,boolean>}>;
   restorePowerOptimization:()=>Promise<OptimizationResult>;
   onOptimizationProgress?:(callback:(progress:TweakProgressEvent)=>void)=>()=>void;
   optimizationStatus:()=>Promise<OptimizationStatus>;
   optimize:(input:OptimizationInput,version:'10'|'11')=>Promise<OptimizationResult>;
   restoreOptimization:()=>Promise<OptimizationResult>;
   chooseOtherGame:()=>Promise<{id:string;name:string;gamePath:string;existing?:boolean}|null>;
   removeGame:(id:string)=>Promise<OptimizationResult>;
  }
 }
}
