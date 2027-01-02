'use strict';

// The portable launcher waits for the main process. Do not let a delayed
// capture, a stuck read, or another close event keep that process alive.
function attachLifecycle({
  app, fps, reads, isMutating, notifyBusy, reopen, pendingIO=()=>undefined, restoringPower=()=>false,
  schedule=setTimeout, cancel=clearTimeout, defer=setImmediate,
}) {
  let phase='open';
  let window=null, startTimer=null, deadline=null, quitGuard=null;
  let reopenRequested=false;

  function canClose(event) {
    if (phase!=='open'||!isMutating()) return true;
    event.preventDefault();
    notifyBusy();
    return false;
  }

  function finish() {
    if (phase!=='stopping') return;
    phase='quitting';
    cancel(deadline);
    // Drop the lock only after any final capture snapshot has been written.
    app.releaseSingleInstanceLock();
    if (reopenRequested) {
      // If the original portable file was moved, exit normally anyway.
      try { reopen(); } catch {}
    }
    // Never call quit recursively from the native before-quit event.
    // quit() is preferred so Chromium can flush settings normally.
    quitGuard=schedule(()=>app.exit(0),1500);
    app.quit();
  }

  function stop() {
    if (phase!=='open') return;
    phase='stopping';
    cancel(startTimer);
    startTimer=null;
    // Allow time to finish a real ETW capture or restore a temporary power plan.
    deadline=schedule(finish,fps.isCapturing()?10500:restoringPower()?7000:1500);
    reads.abort();
    if (window&&!window.isDestroyed()) window.destroy();
    window=null;
    const complete=()=>defer(finish);
    try { Promise.allSettled([fps.stop(),pendingIO()]).then(complete,complete); }
    catch { complete(); }
  }

  app.on('second-instance',()=>{
    if (phase==='stopping') { reopenRequested=true; return; }
    if (phase!=='open'||!window||window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.on('window-all-closed',stop);
  app.on('before-quit',event=>{
    if (phase==='quitting'||phase==='done'||!canClose(event)) return;
    event.preventDefault();
    stop();
  });
  app.once('quit',()=>{
    phase='done';
    cancel(startTimer);
    cancel(deadline);
    cancel(quitGuard);
  });

  function attach(win) {
    if (phase!=='open') { win.destroy(); return; }
    window=win;
    win.on('close',canClose);
    win.once('closed',()=>{
      window=null;
      stop();
    });
    win.once('ready-to-show',()=>{
      if (phase!=='open'||win.isDestroyed()) return;
      win.show();
      if (phase!=='open'||win.isDestroyed()) return;
      startTimer=schedule(()=>{
        startTimer=null;
        if (phase==='open'&&!win.isDestroyed()) void fps.start().catch(()=>{});
      },4500);
    });
  }
  return {attach,isOpen:()=>phase==='open'};
}
module.exports={attachLifecycle};
