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
Start-Process "$programs\WebUI Client\WebUI Client.exe"
Start-Sleep 8
Shot 'open-old'
Get-Process 'WebUI Client' -ErrorAction Ignore | Stop-Process -Force
Start-Sleep 2
Start-Process (Get-Item new/*.exe).FullName '--updated', '/S', '--force-run' -Wait
Start-Sleep 10
Links
Get-ChildItem "$programs\WebUI Client" -Filter *.exe | ForEach-Object { "$($_.Name) $($_.Length)" }
Shot 'updated'
foreach ($link in Get-ChildItem $bar -Filter 'WebUI Client.lnk') { [Native.Shell]::SHChangeNotify(0x2000, 0x1005, $link.FullName, $null) }
Start-Sleep 4
Shot 'after-updateitem'
foreach ($link in Get-ChildItem $bar -Filter 'WebUI Client.lnk') {
  Copy-Item $link.FullName "$env:TEMP\pin.lnk"; Copy-Item "$env:TEMP\pin.lnk" $link.FullName
}
Start-Sleep 4
Shot 'after-touch'
& ie4uinit.exe -show
Start-Sleep 4
Shot 'after-ie4uinit'
RestartExplorer
Shot 'after-explorer'
