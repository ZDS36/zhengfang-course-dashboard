Option Explicit

Dim taskShell, taskFolder, taskCommand
Set taskShell = CreateObject("WScript.Shell")
taskFolder = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
taskCommand = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & taskFolder & "\launch-dashboard.ps1"""
taskShell.Run taskCommand, 0, False
