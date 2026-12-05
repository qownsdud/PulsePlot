Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
appScript = baseDir & "\app.py"

sh.CurrentDirectory = baseDir
sh.Run "pythonw.exe """ & appScript & """", 1, False
