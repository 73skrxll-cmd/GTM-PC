using System;
using System.IO;
using System.Text;
using System.Linq;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
// PresentMon supplies ETW Present intervals. No game memory, hooks or overlay.
public sealed class GTMFpsCollector : IDisposable {
 // Intervals shorter than 0.5 ms are unreliable for this gameplay counter.
 // Average and 1% low use the same validated intervals.
 const double MinFrameMs=0.5;
 public sealed class Chain {
  public readonly string Key=Guid.NewGuid().ToString("N"); public long Count,Rejected;
  public double Sum;
  public Dictionary<long,long> Histogram=new Dictionary<long,long>();
  public bool First=true;
  public void Add(double milliseconds){
   Count++;
   Sum+=milliseconds;
   long bin=(long)Math.Ceiling(milliseconds*10),previous;
   Histogram.TryGetValue(bin,out previous);
   Histogram[bin]=previous+1;
  }
 }
 // Native memory counters are measured in pages, including on 64-bit Windows.
 [StructLayout(LayoutKind.Sequential)]
 struct PerformanceInfo {
  public uint Size;
  public UIntPtr Committed, Limit, Peak, Physical, Available, Cache, Kernel, Paged, Nonpaged, PageSize;
  public uint Handles, Processes, Threads;
 }
 [DllImport("psapi.dll")]
 static extern bool GetPerformanceInfo(out PerformanceInfo info, uint size);
 public static object MemorySample(){
  try{
   PerformanceInfo info;
   if(!GetPerformanceInfo(out info,(uint)Marshal.SizeOf(typeof(PerformanceInfo))))return null;
   ulong page=info.PageSize.ToUInt64();
   return new{used=page*info.Committed.ToUInt64(),limit=page*info.Limit.ToUInt64(),available=page*info.Available.ToUInt64()};
  }catch{return null;}
 }

 // The Windows foreground sample must cover the entire Present interval.
 // ETW can deliver older frames after Alt+Tab. Keep transition times in QPC
 // ticks, and leave the uncertainty between samples outside both windows.
 [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
 sealed class Span { public long Start,End; public int Pid; }
 readonly List<Span> spans=new List<Span>();
 System.Threading.Timer sampler;
 bool filtering;
 long lastSample;
 int currentPid;
 readonly Dictionary<string,long> changed=new Dictionary<string,long>();
 long globalChange;
 public void ObserveWindow(long stamp,int pid,bool visible,bool minimized){
  lock(gate){
   if(stamp<=lastSample)return;
   filtering=true;
   if(!visible||minimized)pid=0;
   if(pid!=currentPid||stamp-lastSample>Stopwatch.Frequency/4){
    currentPid=pid;
    if(pid>0)spans.Add(new Span{Pid=pid,Start=stamp,End=stamp});
   }else if(pid>0)spans[spans.Count-1].End=stamp;
   lastSample=stamp;
   while(spans.Count>256||spans.Count>0&&spans[0].End<stamp-30*Stopwatch.Frequency)spans.RemoveAt(0);
  }
 }
 void Sample(object ignored){
  long at=Stopwatch.GetTimestamp();
  try{
   IntPtr window=GetForegroundWindow();uint pid=0;
   bool visible=window!=IntPtr.Zero&&IsWindowVisible(window)&&!IsIconic(window)&&
     GetWindowThreadProcessId(window,out pid)!=0&&window==GetForegroundWindow();
   ObserveWindow(at,(int)pid,visible,false);
  }catch{ObserveWindow(at,0,false,true);}
 }
 bool Accept(int pid,string id,double ms,string[] row){
  if(!filtering)return true; // Offline CSV parser. Start() always arms the sampler.
  int column;long stamp,cut;
  if(!columns.TryGetValue("QPCTime",out column)||column>=row.Length||
     !long.TryParse(row[column],out stamp)||stamp<=0)return false;
  changed.TryGetValue(id,out cut);
  double start=stamp-ms*Stopwatch.Frequency/1000.0;
  if(start<Math.Max(cut,globalChange))return false;
  if(stamp>lastSample&&sampler!=null)Sample(null);
  for(int i=spans.Count-1;i>=0;i--){
   Span span=spans[i];
   if(span.Start>stamp)continue;
   return span.Pid==pid&&start>=span.Start&&stamp<=span.End;
  }
  return false;
 }
 public void Split(string id){
  lock(gate){
   long now=Stopwatch.GetTimestamp();
   if(id=="*")globalChange=now;else changed[id]=now;
   foreach(Session item in active.Values.Where(s=>s.Alive&&(id=="*"||s.GameId==id))){
    item.Alive=false;item.EndedAt=item.LastAt;
   }
  }
 }
 // PresentMon --v1_metrics --qpc_time reports the timestamp of Present, not
 // stdout reception. This keeps menu frames outside the scene despite ETW lag.
 sealed class Scene {
  public string Id,SessionId;
  public long Start,End;
  public Dictionary<string,Chain> Chains=new Dictionary<string,Chain>();
 }
 Scene scene;
 public bool BeginScene(string id,string sessionId,long startUtcMs,int seconds){
  lock(gate){
   if(seconds!=60&&seconds!=120||!sessions.Any(s=>s.Id==sessionId&&s.Alive))return false;
   long now=Stopwatch.GetTimestamp();
   double delay=startUtcMs-(DateTime.UtcNow.Ticks-621355968000000000L)/10000.0;
   if(delay<0||delay>15000)return false;
   long start=now+(long)(delay*Stopwatch.Frequency/1000);
   scene=new Scene{Id=id,SessionId=sessionId,Start=start,End=start+seconds*Stopwatch.Frequency};
   return true;
  }
 }
 public void CancelScene(){lock(gate){scene=null;}}
 public object SceneSnapshot(){
  lock(gate){
   if(scene==null)return null;
   Chain chain=scene.Chains.Values.OrderByDescending(c=>c.Count).FirstOrDefault()??new Chain();
   return new{id=scene.Id,done=Stopwatch.GetTimestamp()>=scene.End+2*Stopwatch.Frequency,
    count=chain.Count,sumMs=chain.Sum,rejected=chain.Rejected,
    histogram=chain.Histogram.ToDictionary(p=>p.Key.ToString(CultureInfo.InvariantCulture),p=>p.Value)};
  }
 }
 void AddSceneFrame(Session session,string address,string[] row,double milliseconds){
  int column; long stamp;
  if(scene==null||scene.SessionId!=session.Id||!columns.TryGetValue("QPCTime",out column)||
     column>=row.Length||!long.TryParse(row[column],out stamp))return;
  if(stamp>scene.End||stamp<=scene.Start||stamp-scene.Start<milliseconds*Stopwatch.Frequency/1000.0)return;
  Chain track;
  if(!scene.Chains.TryGetValue(address,out track)){track=new Chain();scene.Chains[address]=track;}
  if(milliseconds<MinFrameMs)track.Rejected++;
  else track.Add(milliseconds);
 }
 public sealed class Session { public string Id,GameId,Name,Location,StartedAt,GameStartedAt,CaptureStartedAt,LastAt,EndedAt; public int Pid; public bool Alive=true; public Process Game; public Dictionary<string,Chain> Chains=new Dictionary<string,Chain>(); }
 readonly object gate=new object(); readonly Dictionary<string,string[]> games=new Dictionary<string,string[]>(StringComparer.OrdinalIgnoreCase); readonly List<Session> sessions=new List<Session>(); readonly Dictionary<int,Session> active=new Dictionary<int,Session>();
 readonly string captureStartedAt=DateTime.UtcNow.ToString("o");
 Dictionary<string,int> columns; Process child; string errors=""; public bool HeaderSeen {get;private set;} public int InvalidRows {get;private set;}
 public GTMFpsCollector(string[] exes,string[] ids,string[] names){for(int i=0;i<exes.Length;i++)games[exes[i]]=new[]{ids[i],names[i]};}
 static string[] Csv(string value){var result=new List<string>();var field=new StringBuilder();bool quote=false;for(int i=0;i<value.Length;i++){char c=value[i];if(c=='"'){if(quote&&i+1<value.Length&&value[i+1]=='"'){field.Append('"');i++;}else quote=!quote;}else if(c==','&&!quote){result.Add(field.ToString());field.Clear();}else field.Append(c);}result.Add(field.ToString());return result.ToArray();}
 public void Feed(string line){if(String.IsNullOrWhiteSpace(line))return;lock(gate){try{
  var row=Csv(line.TrimStart('\uFEFF'));
  if(row[0].Equals("Application",StringComparison.OrdinalIgnoreCase)){columns=new Dictionary<string,int>(StringComparer.OrdinalIgnoreCase);for(int i=0;i<row.Length;i++)columns[row[i]]=i;HeaderSeen=columns.ContainsKey("msBetweenPresents")&&columns.ContainsKey("ProcessID")&&columns.ContainsKey("SwapChainAddress");return;}
  if(!HeaderSeen)return;
  string exe=Path.GetFileName(row[columns["Application"]]);string[] game;if(!games.TryGetValue(exe,out game))return;
  int pid;double milliseconds;if(!Int32.TryParse(row[columns["ProcessID"]],out pid)||pid<=0||!Double.TryParse(row[columns["msBetweenPresents"]],NumberStyles.Float,CultureInfo.InvariantCulture,out milliseconds)||Double.IsNaN(milliseconds)||Double.IsInfinity(milliseconds)||milliseconds<=0||milliseconds>86400000){InvalidRows++;return;}
  if(!Accept(pid,game[0],milliseconds,row))return;
  Session session;if(!active.TryGetValue(pid,out session)||!session.Alive||session.GameId!=game[0]){
   session=new Session{Id=Guid.NewGuid().ToString("N"),GameId=game[0],Name=game[1],Pid=pid,CaptureStartedAt=captureStartedAt,StartedAt=DateTime.UtcNow.ToString("o")};
   try{session.Game=Process.GetProcessById(pid);session.GameStartedAt=session.Game.StartTime.ToUniversalTime().ToString("o");}catch{}
   try{session.Location=session.Game.MainModule.FileName;}catch{}
   active[pid]=session;sessions.Add(session);
  }
  session.LastAt=DateTime.UtcNow.ToString("o");string address=row[columns["SwapChainAddress"]];Chain chain;if(!session.Chains.TryGetValue(address,out chain)){if(session.Chains.Count>=16){InvalidRows++;return;}chain=new Chain();session.Chains[address]=chain;}
  if(chain.First){chain.First=false;return;} // interval may begin before capture.
  if(scene!=null)AddSceneFrame(session,address,row,milliseconds);
  if(milliseconds<MinFrameMs){InvalidRows++;chain.Rejected++;return;}
  chain.Add(milliseconds);
 }catch{InvalidRows++;}}}
 public void Start(string binary,string arguments){
  filtering=true;
  Sample(null);
  sampler=new System.Threading.Timer(Sample,null,40,40);
  child=new Process();child.StartInfo=new ProcessStartInfo{FileName=binary,Arguments=arguments,UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true};child.OutputDataReceived+=(s,e)=>{if(e.Data!=null)Feed(e.Data);};child.ErrorDataReceived+=(s,e)=>{if(e.Data!=null){lock(gate){if(errors.Length<4000)errors+=e.Data+"\n";}}};child.Start();try{child.PriorityClass=ProcessPriorityClass.BelowNormal;}catch{}child.BeginOutputReadLine();child.BeginErrorReadLine();}
 public bool Exited {get{return child==null||child.HasExited;}} public string Error {get{lock(gate)return errors;}} public int ExitCode {get{return Exited&&child!=null?child.ExitCode:0;}}
 public object[] Snapshot(bool ending){lock(gate){var result=new List<object>();foreach(var session in sessions){if(session.Alive&&session.Game!=null){try{if(session.Game.HasExited){session.Alive=false;session.EndedAt=session.Game.ExitTime.ToUniversalTime().ToString("o");}}catch{}}
  Chain chain=session.Chains.Values.OrderByDescending(c=>c.Count).FirstOrDefault();if(chain==null||chain.Count==0)continue;
  result.Add(new{ id=session.Id,chainKey=chain.Key,span=currentPid==session.Pid&&spans.Count>0?spans[spans.Count-1].Start.ToString(CultureInfo.InvariantCulture):null,pid=session.Pid,location=session.Location,foregroundOnly=filtering,focused=session.Alive&&!ending&&currentPid==session.Pid,gameId=session.GameId,name=session.Name,startedAt=session.StartedAt,gameStartedAt=session.GameStartedAt,captureStartedAt=session.CaptureStartedAt,lastAt=session.LastAt,endedAt=session.EndedAt,alive=session.Alive&&!ending,partialEnd=ending&&session.Alive,count=chain.Count,sumMs=chain.Sum,rejected=chain.Rejected,histogram=chain.Histogram.ToDictionary(p=>p.Key.ToString(CultureInfo.InvariantCulture),p=>p.Value) });
 }return result.ToArray();}}
 public void Stop(string binary,string sessionName){
  if(child==null)return;
  try{using(var stop=new Process()){stop.StartInfo=new ProcessStartInfo{FileName=binary,Arguments="--session_name "+sessionName+" --terminate_existing_session --no_console_stats",UseShellExecute=false,CreateNoWindow=true};stop.Start();if(!stop.WaitForExit(2500))stop.Kill();}}catch{}
  try{if(!child.WaitForExit(1500))child.Kill();child.WaitForExit(1000);}catch{}
 }
 public void Dispose(){if(sampler!=null)sampler.Dispose();try{if(child!=null)child.Dispose();}catch{}foreach(var s in sessions){try{if(s.Game!=null)s.Game.Dispose();}catch{}}}
}
