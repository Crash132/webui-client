# Works Windows' own print and save dialogs. See dialogs.mjs.
# Usage: windows-dialogs.ps1 screen <file> | wait print|save | print <file> | save <file>
param([string]$What, [string]$Value)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing

if ($What -eq 'screen') {
  $size = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $picture = New-Object System.Drawing.Bitmap $size.Width, $size.Height
  [System.Drawing.Graphics]::FromImage($picture).CopyFromScreen($size.Location, [System.Drawing.Point]::Empty, $size.Size)
  $picture.Save($Value)
  exit
}

Add-Type -Namespace Native -Name User32 -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
'@

$auto = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]
function Condition($property, $value) { New-Object System.Windows.Automation.PropertyCondition $property, $value }

# A dialog belongs to a window of the app, or to one of its helpers, so it can be a level down.
function Find-Dialog([string]$title) {
  $all = $auto::RootElement.FindAll($scope::Children, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($window in $all) {
    if ($window.Current.ClassName -eq '#32770' -and $window.Current.Name -match $title) { return $window }
    foreach ($inner in $window.FindAll($scope::Children, (Condition $auto::ClassNameProperty '#32770'))) {
      if ($inner.Current.Name -match $title) { return $inner }
    }
  }
}
function Wait-Dialog([string]$title) {
  for ($i = 0; $i -lt 60; $i++) {
    $dialog = Find-Dialog $title
    if ($dialog) { return $dialog }
    Start-Sleep -Milliseconds 500
  }
  throw "No dialog $title. There are: $(Describe-Windows)"
}
function Describe-Windows {
  ($auto::RootElement.FindAll($scope::Children, [System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { "$($_.Current.ClassName): $($_.Current.Name)" }) -join '; '
}
# What is in a window, for when something in it can't be found.
function Describe($element) {
  $all = $element.FindAll($scope::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  ($all | Select-Object -First 80 | ForEach-Object { "$($_.Current.ControlType.ProgrammaticName -replace 'ControlType\.') '$($_.Current.Name)' #$($_.Current.AutomationId) $($_.Current.ClassName)" }) -join '; '
}
# The parts of a dialog can take a moment to be there.
function Wait-Part($dialog, [string]$what, [scriptblock]$is, [switch]$Optional) {
  for ($i = 0; $i -lt 20; $i++) {
    $part = $dialog.FindAll($scope::Descendants, [System.Windows.Automation.Condition]::TrueCondition) | Where-Object $is | Select-Object -First 1
    if ($part) { return $part }
    Start-Sleep -Milliseconds 500
  }
  Write-Output "No $what in: $(Describe $dialog)" | Out-Host
  if (!$Optional) { throw "The dialog has no $what" }
}
function Focus($dialog) {
  [void][Native.User32]::SetForegroundWindow([IntPtr]$dialog.Current.NativeWindowHandle)
  Start-Sleep -Milliseconds 500
}
# Presses OK, Print or Save, which have the id 1 in every language, until the dialog is gone. Which way works depends
# on the dialog, and on whether it is the active window.
function Press($dialog) {
  $window = [IntPtr]$dialog.Current.NativeWindowHandle
  $button = Wait-Part $dialog 'button to press' { $_.Current.AutomationId -eq '1' -and $_.Current.ClassName -eq 'Button' }
  $handle = [IntPtr]$button.Current.NativeWindowHandle
  $ways = [ordered]@{
    'command' = { [void][Native.User32]::PostMessage($window, 0x111, [IntPtr]1, $handle) } # WM_COMMAND, IDOK
    'click' = { Focus $dialog; [void][Native.User32]::PostMessage($handle, 0xF5, [IntPtr]::Zero, [IntPtr]::Zero) } # BM_CLICK
    'Enter' = { Focus $dialog; [System.Windows.Forms.SendKeys]::SendWait('{ENTER}') }
  }
  foreach ($way in $ways.Keys) {
    & $ways[$way]
    for ($i = 0; $i -lt 8; $i++) {
      Start-Sleep -Milliseconds 500
      if (![Native.User32]::IsWindowVisible($window)) { Write-Output "Pressed the button by $way" | Out-Host; return }
    }
  }
  throw "The dialog stays open: $(Describe $dialog)"
}
function Save-As([string]$file) {
  $dialog = Wait-Dialog '^Save'
  Write-Output "Saving in: $($dialog.Current.Name)" | Out-Host
  $edit = Wait-Part $dialog 'place for a name' { $_.Current.ClassName -eq 'Edit' -and ($_.Current.AutomationId -eq '1001' -or $_.Current.Name -match '^File name') }
  # The dialog fills in its own suggestion a little later than it opens.
  Start-Sleep 1
  # Letter by letter over the suggestion: the dialog doesn't notice a text that is set all at once.
  $handle = [IntPtr]$edit.Current.NativeWindowHandle
  [void][Native.User32]::SendMessage($handle, 0xB1, [IntPtr]::Zero, [IntPtr](-1)) # EM_SETSEL
  foreach ($letter in $file.ToCharArray()) { [void][Native.User32]::SendMessage($handle, 0x102, [IntPtr][int]$letter, [IntPtr]1) } # WM_CHAR
  Start-Sleep -Milliseconds 500
  Press $dialog
  for ($i = 0; $i -lt 10 -and !(Test-Path $file); $i++) { Start-Sleep -Milliseconds 500 }
  if (!(Test-Path $file)) {
    $new = Get-ChildItem $HOME, (Split-Path $file) -Recurse -File -Filter *.pdf -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -gt (Get-Date).AddMinutes(-2) }
    Write-Output "Not saved there. New PDFs: $($new.FullName -join '; '). Open: $(Describe-Windows)" | Out-Host
  }
}

switch ($What) {
  'wait' { if ($Value -eq 'print') { [void](Wait-Dialog '^Print') } else { [void](Wait-Dialog '^Save') } }
  'save' { Save-As $Value }
  'print' {
    $dialog = Wait-Dialog '^Print'
    $printer = Wait-Part $dialog 'Microsoft Print to PDF' { $_.Current.Name -match 'Microsoft Print to PDF' } -Optional
    $pattern = $null
    if ($printer -and $printer.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) { $pattern.Select(); Start-Sleep 1 }
    Press $dialog
    Save-As $Value
  }
}
