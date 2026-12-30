; electron-builder adds this to the Windows installer.
;
; Up to version 1.5.0 the app was called WebUI Client. This makes an update from there leave nothing that still
; points to the old .exe. It can't be left to the app, because an update can also be installed without opening it.

!define OLD_NAME "WebUI Client"

!ifndef BUILD_UNINSTALLER

!macro customInit
  ; An update renames the shortcuts that are there, but only if it finds the app's .exe. Otherwise it makes all of
  ; them anew, with the ones that the user had deleted. The old uninstaller clears this empty file away.
  ${if} ${isUpdated}
  ${andIf} ${FileExists} "$INSTDIR\${OLD_NAME}.exe"
  ${andIfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ClearErrors
    FileOpen $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" w
    FileClose $0
    ClearErrors
  ${endIf}
!macroend

; The installer puts the app in a subfolder with its name, unless that is in the path already. An app that is
; installed stays where it is, also in a folder with the old name.
!macro customPageAfterChangeDir
  !undef MUI_PAGE_CUSTOMFUNCTION_PRE
  !define MUI_PAGE_CUSTOMFUNCTION_PRE keepInstallFolder
  Function keepInstallFolder
    ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${if} $0 == ""
    ${orIf} $0 != $INSTDIR
      Call instFilesPre
    ${endIf}
  FunctionEnd
!macroend

!macro pointToNewExe LINK
  ${if} ${FileExists} "${LINK}"
    CreateShortCut "${LINK}" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    WinShell::SetLnkAUMI "${LINK}" "${APP_ID}"
  ${endIf}
!macroend

!macro customInstall
  ${if} $oldShortcutName == "${OLD_NAME}"
    !insertmacro pointToNewExe "$newStartMenuLink"
    !insertmacro pointToNewExe "$newDesktopLink"

    ${if} $installMode == "all"
      SetShellVarContext current
    ${endIf}
    ; Windows finds what is pinned to the taskbar by the name of this file, so it has to keep it.
    !insertmacro pointToNewExe "$QUICKLAUNCH\User Pinned\TaskBar\${OLD_NAME}.lnk"
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endIf}

    ; Opening at sign-in. The app writes this as the path in quotes, and --hidden if it starts in the tray.
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    ${if} $0 != ""
      StrCpy $1 $0 "" -8
      ${if} $1 == "--hidden"
        WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}" '"$appExe" --hidden'
      ${else}
        WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}" '"$appExe"'
      ${endIf}
    ${endIf}
    ClearErrors
    System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
  ${endIf}
!macroend

!endif
