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
  $names = $auto::RootElement.FindAll($scope::Children, [System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { "$($_.Current.ClassName): $($_.Current.Name)" }
  throw "No dialog $title. There are: $($names -join '; ')"
}
# The ids of the buttons are the same in every language: 1 is OK, Print or Save.
function Press($dialog) {
  $button = $dialog.FindFirst($scope::Descendants, (New-Object System.Windows.Automation.AndCondition (Condition $auto::AutomationIdProperty '1'), (Condition $auto::ControlTypeProperty ([System.Windows.Automation.ControlType]::Button))))
  if (!$button) { throw 'The dialog has no button to press' }
  $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
}
function Save-As([string]$file) {
  $dialog = Wait-Dialog '^Save'
  Start-Sleep 1
  $edit = $dialog.FindAll($scope::Descendants, (Condition $auto::ControlTypeProperty ([System.Windows.Automation.ControlType]::Edit))) |
    Where-Object { $_.Current.Name -match '^File name' } | Select-Object -First 1
  if (!$edit) { throw 'The dialog has no place for a name' }
  $edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($file)
  Start-Sleep -Milliseconds 500
  Press $dialog
}

switch ($What) {
  'wait' { if ($Value -eq 'print') { [void](Wait-Dialog '^Print') } else { [void](Wait-Dialog '^Save') } }
  'save' { Save-As $Value }
  'print' {
    $dialog = Wait-Dialog '^Print'
    $printer = $dialog.FindAll($scope::Descendants, (Condition $auto::ControlTypeProperty ([System.Windows.Automation.ControlType]::ListItem))) |
      Where-Object { $_.Current.Name -match 'Microsoft Print to PDF' } | Select-Object -First 1
    if ($printer) { $printer.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select(); Start-Sleep 1 }
    else { Write-Output 'Microsoft Print to PDF is not in the list, so this uses the printer that is chosen.' }
    Press $dialog
    Save-As $Value
  }
}
