Option Explicit

Dim taskShell, taskFolder, nodeCommand, psCommand, runErr
Set taskShell = CreateObject("WScript.Shell")
taskFolder = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
nodeCommand = "node.exe """ & taskFolder & "\lib\launcher.js"""
On Error Resume Next
taskShell.Run nodeCommand, 0, False
runErr = Err.Number
On Error GoTo 0
If runErr <> 0 Then
  psCommand = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & taskFolder & "\launch-dashboard.ps1"""
  taskShell.Run psCommand, 0, False
End If
