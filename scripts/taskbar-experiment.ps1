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
function Close { Get-Process Yavlo, 'WebUI Client' -ErrorAction Ignore | Stop-Process -Force; Start-Sleep 2 }
Start-Process "$dir\WebUI Client.exe"; Start-Sleep 6; Shot 'a1-old-open'; Close
Start-Process (Get-Item new/*.exe).FullName '--updated', '/S', '--force-run' -Wait; Start-Sleep 8
Shot 'a2-updated-to-1.6.0'; Links; Close; Shot 'a3-closed'
Start-Process (Get-Item dist/Yavlo-Setup-*.exe).FullName '--updated', '/S', '--force-run' -Wait; Start-Sleep 10
Shot 'a4-updated-to-the-fix'; Links; Close; Shot 'a5-closed'

# Blank because the file could not be read at the end of the update.
$lock = [IO.File]::Open("$dir\Yavlo.exe", 'Open', 'Read', 'None')
$link = (New-Object -ComObject WScript.Shell).CreateShortcut($pin); $link.Description = 'From the installer'; $link.Save()
[Native.Shell]::SHChangeNotify(0x2000, 0x1005, $pin, $null); [Native.Shell]::SHChangeNotify(0x8000000, 0x1000, $null, $null); Start-Sleep 4
$lock.Close(); Start-Sleep 2
Shot 'b1-unreadable'
Start-Process "$dir\Yavlo.exe"; Start-Sleep 8
Shot 'b2-open'; Close; Shot 'b3-closed'
Start-Process "$dir\Yavlo.exe"; Start-Sleep 6; Shot 'b4-open-again'; Links
