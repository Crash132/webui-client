param($way)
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
  Get-ChildItem $bar, $startMenu -Filter *.lnk | Where-Object Name -match 'WebUI|Yavlo|Chat' | ForEach-Object {
    $link = $shell.CreateShortcut($_.FullName)
    Write-Output "LINK $($_.FullName) -> $($link.TargetPath) | icon $($link.IconLocation)"
  }
}
function RestartExplorer { Stop-Process -Name explorer -Force; Start-Sleep 3; if (!(Get-Process explorer -ErrorAction Ignore)) { Start-Process explorer }; Start-Sleep 8 }

Write-Output "Windows: $([Environment]::OSVersion.Version) explorer: $((Get-Process explorer -ErrorAction Ignore).Id)"
Start-Process (Get-Item old/*.exe).FullName '/S', '/currentuser' -Wait
Get-ChildItem $startMenu -Filter *.lnk | ForEach-Object Name
Copy-Item "$startMenu\WebUI Client.lnk" "$env:TEMP\Chat.lnk"
$layout = "$env:TEMP\layout.xml"
@"
<?xml version="1.0" encoding="utf-8"?>
<LayoutModificationTemplate xmlns="http://schemas.microsoft.com/Start/2014/LayoutModification" xmlns:defaultlayout="http://schemas.microsoft.com/Start/2014/FullDefaultLayout" xmlns:taskbar="http://schemas.microsoft.com/Start/2014/TaskbarLayout" Version="1">
  <CustomTaskbarLayoutCollection PinListPlacement="Replace"><defaultlayout:TaskbarLayout><taskbar:TaskbarPinList>
    <taskbar:DesktopApp DesktopApplicationLinkPath="$env:TEMP\Chat.lnk" />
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
$pin = "$bar\Chat.lnk"
Start-Process (Get-Item new/*.exe).FullName '--updated', '/S' -Wait; Start-Sleep 3
$id = 1 # The .exe's only group of icons.
function Item { [Native.Shell]::SHChangeNotify(0x2000, 0x1005, $pin, $null) }
function Rewrite($icon) {
  $link = (New-Object -ComObject WScript.Shell).CreateShortcut($pin)
  $link.TargetPath = "$dir\Yavlo.exe"; $link.IconLocation = $icon; $link.Save(); Item
}
function Describe { $l = (New-Object -ComObject WScript.Shell).CreateShortcut($pin); Write-Output "STATE $args | $($l.TargetPath) | $($l.IconLocation) | $($l.Description)" }
function Electron($steps) { & npx electron scripts/taskbar-write.cjs $pin "$dir\Yavlo.exe" $steps | Out-String | ForEach-Object { "STATE electron $_".Trim() } }
function Break {
  RestartExplorer
  $lock = [IO.File]::Open("$dir\Yavlo.exe", 'Open', 'Read', 'None')
  Rewrite "$dir\Yavlo.exe,0"; [Native.Shell]::SHChangeNotify(0x8000000, 0x1000, $null, $null); Start-Sleep 3
  $lock.Close(); Start-Sleep 1
}
# The first time it is a blue placeholder, and only after that a white page.
Break; Rewrite "$dir\Yavlo.exe,0"; Start-Sleep 4
foreach ($n in 1, 2, 3) {
  Break; Shot "$way-$n-1-blank"
  switch ($way) {
    'touch' { (Get-Item "$dir\Yavlo.exe").LastWriteTime = Get-Date; Electron 'same' }
    'other-exe' { Rewrite "$dir\Uninstall Yavlo.exe,0" }
    'later' { Start-Sleep 25; Electron 'same' }
    'clear-cache' { & ie4uinit.exe -ClearIconCache; & ie4uinit.exe -show; Electron 'same' }
    'recreate' { Copy-Item $pin "$env:TEMP\p.lnk"; Remove-Item $pin; Copy-Item "$env:TEMP\p.lnk" $pin; Item }
    'explorer' { RestartExplorer }
    default { Electron $way }
  }
  Start-Sleep 4; Shot "$way-$n-2-after"; Describe after
  Remove-Item "$dir\Yavlo.exe.ico" -ErrorAction Ignore
}
