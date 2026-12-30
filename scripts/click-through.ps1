# Runs a Windows installer the way a person does, by choosing Next until it closes.
# Usage: click-through.ps1 <installer>
param([string]$Setup)
Add-Type -Namespace Native -Name User32 -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr window, int id);
[DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr window);
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
'@
$process = Start-Process $Setup -PassThru
for ($i = 0; $i -lt 90 -and !$process.HasExited; $i++) {
  Start-Sleep 1
  $process.Refresh()
  if ($process.HasExited -or $process.MainWindowHandle -eq [IntPtr]::Zero) { continue }
  $next = [Native.User32]::GetDlgItem($process.MainWindowHandle, 1)
  Write-Output "$($process.MainWindowTitle): $next"
  if ($next -ne [IntPtr]::Zero -and [Native.User32]::IsWindowEnabled($next)) {
    [void][Native.User32]::PostMessage($next, 0xF5, [IntPtr]::Zero, [IntPtr]::Zero) # BM_CLICK
  }
}
if (!$process.HasExited) { Write-Output 'The installer did not finish'; exit 1 }
exit $process.ExitCode
