; 小萝卜机器人多开安装包：由 scripts/package-bot-manager.cjs 先生成 release\小萝卜机器人多开\ 再编译。
#define AppName "小萝卜机器人多开"
#include "..\release\bot-manager-version.iss"
#define AppExe AppName + ".exe"
#define BuildDir "..\release\" + AppName

[Setup]
AppId={{6b1f3c2e-8d4a-4f7b-9e21-5c0a7d3b9f64}
AppName={#AppName}
AppVersion={#BotManagerVersion}
AppVerName={#AppName} v{#BotManagerVersion}
DefaultDirName={localappdata}\Programs\{#AppName}
DefaultGroupName={#AppName}
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
DisableProgramGroupPage=yes
WizardStyle=modern
SetupIconFile=..\public\app-icon.ico
UninstallDisplayIcon={app}\resources\app\public\app-icon.ico
OutputDir=..\release\installer
OutputBaseFilename={#AppName}-v{#BotManagerVersion}-Setup
Compression=lzma2/ultra64
SolidCompression=yes
LZMADictionarySize=262144
LZMANumFastBytes=273
LZMAUseSeparateProcess=yes
; 升级安装时先关掉正在运行的多开程序（机器人进程会跟着自己退出）。
CloseApplications=yes

[Languages]
Name: "chinesesimplified"; MessagesFile: "ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"

[Files]
Source: "{#BuildDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[InstallDelete]
; 程序文件整套换新（账号数据在 %APPDATA%\小萝卜机器人多开，不受影响）。
Type: filesandordirs; Name: "{app}\resources\app"

[UninstallDelete]
Type: filesandordirs; Name: "{app}\resources\app"

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; IconFilename: "{app}\resources\app\public\app-icon.ico"
Name: "{group}\卸载{#AppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; Tasks: desktopicon; IconFilename: "{app}\resources\app\public\app-icon.ico"

[Run]
Filename: "{app}\{#AppExe}"; Description: "启动{#AppName}"; Flags: nowait postinstall skipifsilent

[Code]
// 卸载时删掉「开机自动打开」写进当前用户启动项的那一条。
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
  begin
    RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', '{#AppName}');
    RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run', '{#AppName}');
  end;
end;
