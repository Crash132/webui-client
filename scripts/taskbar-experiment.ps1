# Temporary: shows what the taskbar makes of an update from 1.5.0 to 1.6.0.
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type -Namespace Native -Name Shell -MemberDefinition @'
[DllImport("shell32.dll", CharSet = CharSet.Unicode)] public static extern void SHChangeNotify(int what, uint flags, string a, string b);
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
'@
$programs = "$env:LOCALAPPDATA\Programs"
$bar = "$env:APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"
$startMenu = [Environment]::GetFolderPath('Programs')
function Shot($name) {
  $screen = [Windows.Forms.Screen]::PrimaryScreen.Bounds
  $image = New-Object Drawing.Bitmap $screen.Width, 60
  $graphics = [Drawing.Graphics]::FromImage($image)
  $graphics.CopyFromScreen(0, $screen.Height - 60, 0, 0, $image.Size)
  $stream = New-Object IO.MemoryStream
  $image.Save($stream, [Drawing.Imaging.ImageFormat]::Png)
  Write-Output "SHOT $name $([Convert]::ToBase64String($stream.ToArray()))"
}
function Links {
  $shell = New-Object -ComObject WScript.Shell
  Get-ChildItem $bar, $startMenu -Filter *.lnk | Where-Object Name -match 'WebUI|Yavlo' | ForEach-Object {
    $link = $shell.CreateShortcut($_.FullName)
    Write-Output "LINK $($_.FullName) -> $($link.TargetPath) | icon $($link.IconLocation)"
  }
}
function RestartExplorer { Stop-Process -Name explorer -Force; Start-Sleep 3; if (!(Get-Process explorer -ErrorAction Ignore)) { Start-Process explorer }; Start-Sleep 8 }

Write-Output "Windows: $([Environment]::OSVersion.Version) explorer: $((Get-Process explorer -ErrorAction Ignore).Id)"
Start-Process (Get-Item old/*.exe).FullName '/S', '/currentuser' -Wait
Get-ChildItem $startMenu -Filter *.lnk | ForEach-Object Name
$layout = "$env:TEMP\layout.xml"
@"
<?xml version="1.0" encoding="utf-8"?>
<LayoutModificationTemplate xmlns="http://schemas.microsoft.com/Start/2014/LayoutModification" xmlns:defaultlayout="http://schemas.microsoft.com/Start/2014/FullDefaultLayout" xmlns:taskbar="http://schemas.microsoft.com/Start/2014/TaskbarLayout" Version="1">
  <CustomTaskbarLayoutCollection PinListPlacement="Replace"><defaultlayout:TaskbarLayout><taskbar:TaskbarPinList>
    <taskbar:DesktopApp DesktopApplicationLinkPath="$startMenu\WebUI Client.lnk" />
  </taskbar:TaskbarPinList></defaultlayout:TaskbarLayout></CustomTaskbarLayoutCollection>
</LayoutModificationTemplate>
"@ | Set-Content $layout
$policy = 'HKLM:\Software\Policies\Microsoft\Windows\Explorer'
New-Item $policy -Force | Out-Null
Set-ItemProperty $policy LockedStartLayout 1 -Type DWord
Set-ItemProperty $policy StartLayoutFile $layout -Type ExpandString
RestartExplorer
Remove-Item $policy -Recurse
Links
Shot 'pinned-old'
$dir = "$programs\WebUI Client"
$pin = "$bar\WebUI Client.lnk"
# The real update, with a picture every half second.
$update = Start-Process (Get-Item new/*.exe).FullName '--updated', '/S' -PassThru
for ($i = 0; $i -lt 16 -and !$update.HasExited; $i++) { Shot ("during-{0:00}" -f $i); Write-Output "STATE $i $(Test-Path "$dir\WebUI Client.exe") $((Get-Item "$dir\Yavlo.exe" -ErrorAction Ignore).Length)"; Start-Sleep -Milliseconds 300 }
$update.WaitForExit(); Start-Sleep 5
Shot 'updated'

function Notify { [Native.Shell]::SHChangeNotify(0x2000, 0x1005, $pin, $null); [Native.Shell]::SHChangeNotify(0x8000000, 0x1000, $null, $null) }
function Rewrite($icon) { # As CreateShortCut in the installer does.
  $link = (New-Object -ComObject WScript.Shell).CreateShortcut($pin)
  $link.TargetPath = "$dir\Yavlo.exe"; $link.IconLocation = $icon; $link.Save()
}
foreach ($way in 'missing', 'empty', 'locked') {
  if ($way -eq 'locked') { $lock = [IO.File]::Open("$dir\Yavlo.exe", 'Open', 'Read', 'None') } else { Move-Item "$dir\Yavlo.exe" "$dir\kept.bin" }
  if ($way -eq 'empty') { New-Item "$dir\Yavlo.exe" | Out-Null }
  Rewrite "$dir\Yavlo.exe,0"; Notify; Start-Sleep 4
  Shot "$way-1-broken"
  if ($way -eq 'locked') { $lock.Close() } else { Move-Item "$dir\kept.bin" "$dir\Yavlo.exe" -Force }
  Start-Sleep 2
  Shot "$way-2-file-is-back"
  Rewrite "$dir\Yavlo.exe,0"; [Native.Shell]::SHChangeNotify(0x8000000, 0, $null, $null); Start-Sleep 3
  Shot "$way-3-as-the-installer"
  Notify; Start-Sleep 3
  Shot "$way-4-notified"
  $app = Start-Process "$dir\Yavlo.exe" -PassThru; Start-Sleep 5
  Shot "$way-5-open"
  Get-Process Yavlo -ErrorAction Ignore | Stop-Process -Force; Start-Sleep 2
  Copy-Item build/icon.ico "$dir\resources\$way.ico" -ErrorAction Ignore
  Rewrite "$env:SystemRoot\System32\notepad.exe,0"; Notify; Start-Sleep 3
  Shot "$way-6-other-picture"
  Rewrite "$dir\Yavlo.exe,0"; Notify; Start-Sleep 3
  Shot "$way-7-and-back"
  RestartExplorer
  Shot "$way-8-explorer"
}
