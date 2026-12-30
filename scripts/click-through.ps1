# Runs a Windows installer the way a person does, by choosing Next until it closes.
# Usage: click-through.ps1 <installer> <title of its window>
param([string]$Setup, [string]$Title)
Add-Type -Namespace Native -Name User32 -MemberDefinition @'
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string type, string title);
[DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr window, int id);
[DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr window);
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
'@
$process = Start-Process $Setup -PassThru
for ($i = 0; $i -lt 120 -and !$process.HasExited; $i++) {
  Start-Sleep 1
  $window = [Native.User32]::FindWindow('#32770', $Title)
  if ($window -eq [IntPtr]::Zero) { continue }
  $next = [Native.User32]::GetDlgItem($window, 1)
  if ($next -ne [IntPtr]::Zero -and [Native.User32]::IsWindowEnabled($next)) {
    [void][Native.User32]::PostMessage($next, 0xF5, [IntPtr]::Zero, [IntPtr]::Zero) # BM_CLICK
  }
}
if (!$process.HasExited) { Write-Error 'The installer did not finish'; exit 1 }
exit $process.ExitCode
