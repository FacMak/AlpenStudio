# Telemyra PoC 5 helper: Fusion's OGrafLoader pops a modal "Open File" dialog when created via script,
# which blocks the Resolve scripting API. This watcher cancels (WM_CLOSE) such dialogs for N seconds.
param([int]$Seconds = 200)
Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public class TmWin { public delegate bool P(IntPtr h, IntPtr l);
[DllImport("user32.dll")] public static extern bool EnumWindows(P p, IntPtr l);
[DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
public static int CloseDialogs(uint id, string title){ int n=0; EnumWindows((h,l)=>{uint p; GetWindowThreadProcessId(h,out p);
 if(p==id && IsWindowVisible(h)){var s=new StringBuilder(256); GetWindowText(h,s,256); if(s.ToString()==title){PostMessage(h,0x10,IntPtr.Zero,IntPtr.Zero); n++;}} return true;},IntPtr.Zero); return n;} }
'@
$end = (Get-Date).AddSeconds($Seconds)
while ((Get-Date) -lt $end) {
  $rp = Get-Process Resolve -ErrorAction SilentlyContinue
  if ($rp) { $n = [TmWin]::CloseDialogs([uint32]$rp.Id, 'Open File'); if ($n) { "closed $n dialog(s) at $(Get-Date -f HH:mm:ss)" } }
  Start-Sleep -Milliseconds 500
}
