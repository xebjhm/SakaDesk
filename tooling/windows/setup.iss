; Inno Setup Script for SakaDesk
; Creates a Windows installer package

#define MyAppName "SakaDesk"
; Version can be overridden via command line: iscc /DAppVersion=1.2.3 setup.iss
#ifndef AppVersion
  #define AppVersion "0.1.0"
#endif
#define MyAppVersion AppVersion
#define MyAppPublisher "xebjhm"
#define MyAppURL "https://github.com/xebjhm/SakaDesk"
#define MyAppExeName "SakaDesk.exe"
; The app holds this named mutex (desktop.py) for its whole lifetime; [Code]
; below waits on it. NAME-SYNC: keep identical to INSTANCE_MUTEX_NAME in
; desktop.py. build.ps1 runs tooling/windows/check_mutex_sync.py as a preflight
; and fails the build on drift.
#define MyAppMutex "SakaDeskInstanceMutex"

[Setup]
; NOTE: The value of AppId uniquely identifies this application.
AppId={{1314045D-48FF-4534-A2A7-4672E8EC1829}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}
DefaultDirName={autopf}\{#MyAppName}
DisableProgramGroupPage=yes
; XREPO-03: do NOT let the user pick an arbitrary existing directory. The
; uninstaller force-removes app-owned subtrees under {app} (see
; [UninstallDelete] / [Code]); if {app} were e.g. C:\Tools or a Documents
; subfolder, that cleanup could touch unrelated pre-existing files. Pinning the
; install dir to {autopf}\SakaDesk keeps {app} app-dedicated.
DisableDirPage=yes
; Run without admin rights (install for current user only)
PrivilegesRequired=lowest
OutputDir=..\..\dist
OutputBaseFilename=SakaDesk-{#MyAppVersion}-Setup
SetupIconFile=SakaDesk.ico
UninstallDisplayIcon={app}\{#MyAppExeName}
Compression=lzma
SolidCompression=yes
WizardStyle=modern
; Show language selection dialog at install
ShowLanguageDialog=yes
; Close running SakaDesk before install/uninstall
CloseApplications=yes
CloseApplicationsFilter=*.exe
; Deliberately NO AppMutex directive. Setup checks AppMutex at startup, before
; PrepareToInstall, and under /SILENT /SUPPRESSMSGBOXES its "app is running"
; prompt defaults to Cancel, so Setup aborts at once. The in-app upgrade
; launches Setup that way while the app is still exiting (it releases the mutex
; only a few seconds later), so AppMutex made the upgrade fail: the app closed
; and nothing was installed or relaunched. PrepareToInstall (install) and
; InitializeUninstall (uninstall) wait on {#MyAppMutex} themselves instead.
; check_mutex_sync.py fails the build if an AppMutex directive comes back.

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"
Name: "japanese"; MessagesFile: "compiler:Languages\Japanese.isl"
; Chinese ISL files are unofficial translations bundled locally
; Source: https://github.com/jrsoftware/issrc/tree/main/Files/Languages/Unofficial
Name: "chinesesimplified"; MessagesFile: "languages\ChineseSimplified.isl"
Name: "chinesetraditional"; MessagesFile: "languages\ChineseTraditional.isl"

[CustomMessages]
; Uninstall cleanup dialog. It names everything step 1 to 4 of the cleanup in
; [Code] deletes, one "%n- " item per kind, the same items in every language:
; a new kind of data in the app's data folder needs an item here.
english.UninstallCleanupPrompt=Would you also like to remove what SakaDesk itself saved on this computer?%n%nThis would remove:%n- Your settings%n- Your sign-ins and translation key%n- The notes you wrote in Memories%n- The dates you added favorites, and your cards and picture choices in Memories%n- Your read positions and saved translations%n- The search index, temporary files and logs%n%nNotes cannot be brought back afterwards. Your backed-up messages, photos, videos and blogs are never touched.%n%nChoose No to keep everything.
japanese.UninstallCleanupPrompt=SakaDesk がこのパソコンに保存したものも、あわせて削除しますか？%n%n削除されるもの:%n- 設定%n- ログイン情報と翻訳用の API キー%n- 「思い出」に書いたメモ%n- お気に入りに追加した日付と、「思い出」のカードや写真の選択%n- 既読の位置と、保存された翻訳%n- 検索インデックス、一時ファイル、ログ%n%nメモは、削除すると元に戻せません。バックアップ済みのメッセージ、写真、動画、ブログには触れません。%n%nすべて残す場合は「いいえ」を選んでください。
chinesesimplified.UninstallCleanupPrompt=要一并移除 SakaDesk 存在这台电脑上的数据吗？%n%n会移除：%n- 设置%n- 登录信息和翻译用的 API 密钥%n- 你在“回忆”里写的便条%n- 加入收藏的日期，以及“回忆”里的卡片和照片选择%n- 已读位置和保存下来的翻译%n- 搜索索引、临时文件和日志%n%n便条移除后无法恢复。已备份的消息、照片、视频和博客不会被动到。%n%n想全部保留，请选“否”。
chinesetraditional.UninstallCleanupPrompt=要一併移除 SakaDesk 存在這台電腦上的資料嗎？%n%n會移除：%n- 設定%n- 登入資訊和翻譯用的 API 金鑰%n- 你在「回憶」寫的便條%n- 加入我的最愛的日期，以及「回憶」裡的卡片和照片選擇%n- 已讀位置和存下來的翻譯%n- 搜尋索引、暫存檔和記錄檔%n%n便條移除後無法復原。已備份的訊息、照片、影片和部落格不會被動到。%n%n想全部保留，請選「否」。
english.UninstallCleanupFailed=Failed to delete application data. You may need to remove it manually at:
japanese.UninstallCleanupFailed=アプリケーションデータの削除に失敗しました。手動で削除する必要がある場合があります：
chinesesimplified.UninstallCleanupFailed=无法删除应用程序数据。您可能需要手动删除：
chinesetraditional.UninstallCleanupFailed=無法刪除應用程式資料。您可能需要手動刪除：
english.UninstallDataRemains=Your synced messages and blog data were not removed. You can find them at:%n%n%1
japanese.UninstallDataRemains=同期済みのメッセージとブログデータは削除されていません。以下のフォルダに残っています：%n%n%1
chinesesimplified.UninstallDataRemains=已同步的消息和博客数据未被删除，仍保存在以下位置：%n%n%1
chinesetraditional.UninstallDataRemains=已同步的訊息和部落格資料未被刪除，仍保存在以下位置：%n%n%1

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
; Source from PyInstaller output (SakaDesk folder)
Source: "..\..\dist\SakaDesk\{#MyAppExeName}"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\dist\SakaDesk\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
; SakaDesk's own licence (GPL-3.0), next to the exe. No installer page; the
; compiler stops when the file is missing.
Source: "..\..\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
; Licence texts of the bundled third-party components, next to the exe: the face
; stack's notices and the generated list of every package (no installer page; the
; build checks the copies inside the bundle).
Source: "..\..\THIRD_PARTY_NOTICES.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\THIRD_PARTY_LICENSES.txt"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; AppUserModelID: "SakaDesk"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon; AppUserModelID: "SakaDesk"

[InstallDelete]
; An upgrade only adds/replaces files; it never removes ones an older version
; shipped. A stale pysaka-<old>.dist-info then sits next to the new one and
; importlib.metadata reports the OLD version (diagnostics said pysaka 0.4.3
; after upgrading to 0.4.4). dist-info dirs are metadata only and [Files]
; reinstalls the current ones, so clearing them first is safe. Deliberately
; narrower than wiping {app}\_internal, which would also delete Playwright's
; runtime-downloaded browser bundle (see [UninstallDelete]).
Type: filesandordirs; Name: "{app}\_internal\*.dist-info"

[UninstallDelete]
; Playwright can download a Chromium bundle at RUNTIME into
; {app}\_internal\playwright\driver\package\.local-browsers (~640 MB), which is
; NOT recorded in [Files]. Inno's uninstaller only removes tracked files, so
; without this it orphans that bundle and can't remove the (now non-empty)
; {app}. XREPO-03: force-remove only the app-owned {app}\_internal subtree (the
; PyInstaller bundle dir, which is where the runtime download lands) rather than
; the whole {app}. Once _internal is gone, Inno removes the remaining tracked
; files and the now-empty {app} normally. Constraining the DelTree to _internal
; (plus DisableDirPage=yes above) means the uninstaller can never recursively
; wipe an unrelated directory the user might have chosen. No user data lives
; under {app} — settings/index/logs are in {localappdata}\SakaDesk and
; session/auth data in {userappdata}\pysaka, both cleaned in [Code] below.
; Runs only during uninstall, never during an in-place upgrade.
Type: filesandordirs; Name: "{app}\_internal"

[Run]
; Interactive install: checkbox to launch after install (skipped in silent mode)
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(MyAppName, '&', '&&')}}"; Flags: nowait postinstall skipifsilent
; Silent install (/SILENT): always relaunch after upgrade completes
Filename: "{app}\{#MyAppExeName}"; Flags: nowait postinstall; Check: IsSilentInstall

[Code]
function IsSilentInstall: Boolean;
begin
  Result := WizardSilent;
end;

// Runs after CloseApplications, before any files are replaced. The app's DLLs in
// {app}\_internal stay memory-mapped (locked) until every SakaDesk process exits
// -- including the headless ProcessPoolExecutor index-build worker, which has no
// window, so Restart Manager (CloseApplications) cannot close it and may leave
// the main window running too. Belt-and-suspenders, and never a force-kill:
//   1. Post WM_CLOSE to the app window so it runs its OWN graceful shutdown
//      (which kills its worker processes, then os._exit releases the mutex).
//      This is exactly what clicking the window's X does -- state is saved, no
//      data loss.
//   2. Wait for the instance mutex to clear (a cleared mutex means the whole
//      process tree is gone).
//   3. If it still won't exit, ABORT with an actionable message BEFORE touching
//      any files. A clean stop the user can fix beats a silent mid-install
//      rollback (which is what happens if we plow ahead into locked DLLs).
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Wnd: HWND;
  Waited: Integer;
begin
  Result := '';

  // 1. Graceful nudge. Exact caption match: the app window is titled "SakaDesk";
  //    this installer's window is not, so we never message ourselves.
  Wnd := FindWindowByWindowName('SakaDesk');
  if Wnd <> 0 then
    PostMessage(Wnd, $0010, 0, 0);  // $0010 = WM_CLOSE

  // 2. Wait up to ~30s for the graceful shutdown (sync stop, uvicorn stop,
  //    worker kills) to release the mutex. The window-close path alone can
  //    take 24s (the wait for the server thread, SERVER_JOIN_TIMEOUT_S) plus
  //    up to 5s per worker process that has to be terminated and then killed.
  //    So an app that uses its whole 24s and has such a worker can still
  //    hold the mutex when this wait ends; step 3 below handles that.
  Waited := 0;
  while (Waited < 60) and CheckForMutexes('{#MyAppMutex}') do
  begin
    Sleep(500);
    Waited := Waited + 1;
  end;
  // Extra grace so the OS can unmap the freed executable images.
  Sleep(500);

  // 3. Still alive? Stop cleanly instead of rolling back mid-install.
  if CheckForMutexes('{#MyAppMutex}') then
    Result := 'SakaDesk is still running and could not be closed automatically.' + #13#10 +
              'Please close it (check the notification area and Task Manager for' + #13#10 +
              'SakaDesk.exe), then run Setup again.';
end;

// Uninstall stand-in for the AppMutex check removed from [Setup]: same prompt
// and default (Cancel) as Inno's built-in check. The uninstaller has no
// PrepareToInstall step, so this is its only guard against removing files the
// running app still holds open.
function InitializeUninstall(): Boolean;
begin
  Result := True;
  while CheckForMutexes('{#MyAppMutex}') do
    if SuppressibleMsgBox(FmtMessage(SetupMessage(msgUninstallAppRunningError), ['{#MyAppName}']),
                          mbError, MB_OKCANCEL, IDCANCEL) <> IDOK then
    begin
      Result := False;
      Exit;
    end;
end;

// Write installer language choice to settings.json so the app uses it as default
procedure CurStepChanged(CurStep: TSetupStep);
var
  SettingsDir, SettingsFile, LangCode, Content: String;
begin
  if CurStep = ssPostInstall then
  begin
    // Map Inno Setup language name to SakaDesk i18n locale code
    if ActiveLanguage = 'japanese' then
      LangCode := 'ja'
    else if ActiveLanguage = 'chinesesimplified' then
      LangCode := 'zh-CN'
    else if ActiveLanguage = 'chinesetraditional' then
      LangCode := 'zh-TW'
    else
      LangCode := 'en';

    SettingsDir := ExpandConstant('{localappdata}\SakaDesk');
    if not DirExists(SettingsDir) then
      ForceDirectories(SettingsDir);

    SettingsFile := SettingsDir + '\settings.json';
    // Only write if settings.json doesn't exist yet (fresh install)
    if not FileExists(SettingsFile) then
    begin
      Content := '{"language": "' + LangCode + '"}';
      SaveStringToFile(SettingsFile, Content, False);
      Log('Wrote default language to settings: ' + LangCode);
    end;
  end;
end;

var
  // True once cmdkey could not be started for a stored sign-in.
  CmdkeyFailed: Boolean;

// cmdkey's exit code is not used: a target that is not stored, the normal case for
// most of them, is an error for it too. LogCredentialsLeft checks the outcome.
procedure DeleteCredential(Target: String);
var
  ResultCode: Integer;
begin
  // System32's cmdkey only: a bare name is looked up in the current folder and
  // on PATH first (security audit 2026-11-13, hardening #63).
  if not Exec(ExpandConstant('{sys}\cmdkey.exe'), '/delete:' + Target, '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
    CmdkeyFailed := True;
end;

// Log whether a stored sign-in of pysaka, pyzaka or zakadesk is still in Windows
// Credential Manager. cmdkey lists each entry as "...:target=<target>", and
// findstr ends with 0 when a line matches and 1 when none does. The list is made
// once on its own first: the pipe only gives findstr's code, so a list that failed
// would look like an empty one.
procedure LogCredentialsLeft;
var
  ResultCode: Integer;
  Checked: Boolean;
begin
  if CmdkeyFailed then
  begin
    Log('Could not start cmdkey: stored sign-ins may still be in Credential Manager.');
    Exit;
  end;

  Checked := Exec(ExpandConstant('{sys}\cmdkey.exe'), '/list', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  if Checked then
    Checked := ResultCode = 0;
  if Checked then
  begin
    Checked := Exec(ExpandConstant('{sys}\cmd.exe'),
      ExpandConstant('/D /C ""{sys}\cmdkey.exe" /list | "{sys}\findstr.exe" /I /L ' +
                     '/C:"=pysaka" /C:"@pysaka" /C:"=pyzaka" /C:"@pyzaka" ' +
                     '/C:"=zakadesk" /C:"@zakadesk""'),
      '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
    if Checked then
      Checked := (ResultCode = 0) or (ResultCode = 1);
  end;

  if not Checked then
    Log('Could not check whether a stored sign-in is still in Credential Manager, code ' + IntToStr(ResultCode) + '.')
  else if ResultCode = 0 then
    Log('Could not delete every stored sign-in from Credential Manager.')
  else
    Log('No stored sign-in was found in Credential Manager.');
end;

// Delete a pysaka credential group across every storage scheme the app has used.
// Current (pysaka >= 0.4.2): each credential has its OWN service "pysaka:<group>",
// which keyring's Windows backend stores at the bare target "pysaka:<group>" (and,
// once re-saved, a migrated copy at "credential@pysaka:<group>").
// Pre-0.4.2 (shared service "pysaka"): target "<group>@pysaka".
procedure DeletePysakaCredential(Group: String);
begin
  DeleteCredential('pysaka:' + Group);
  DeleteCredential('credential@pysaka:' + Group);
  DeleteCredential(Group + '@pysaka');
end;

// Read output_dir from settings.json (simple substring extraction, no JSON parser)
function ReadOutputDir(SettingsFile: String): String;
var
  Content: AnsiString;
  P, Q: Integer;
begin
  Result := '';
  if not FileExists(SettingsFile) then Exit;
  if not LoadStringFromFile(SettingsFile, Content) then Exit;
  P := Pos('"output_dir"', Content);
  if P = 0 then Exit;
  // Find the colon after the key, then the opening quote of the value
  P := Pos(':', Copy(Content, P, Length(Content)));
  if P = 0 then Exit;
  P := Pos('"', Copy(Content, P + Pos(':', Copy(Content, Pos('"output_dir"', Content), Length(Content))), Length(Content)));
  // Simpler approach: find "output_dir" then extract between next pair of quotes after colon
  Result := '';
  Content := Copy(Content, Pos('"output_dir"', Content) + Length('"output_dir"'), Length(Content));
  // Skip to colon
  P := Pos(':', Content);
  if P = 0 then Exit;
  Content := Copy(Content, P + 1, Length(Content));
  // Skip to opening quote
  P := Pos('"', Content);
  if P = 0 then Exit;
  Content := Copy(Content, P + 1, Length(Content));
  // Read until closing quote
  Q := Pos('"', Content);
  if Q = 0 then Exit;
  Result := Copy(Content, 1, Q - 1);
  // Unescape backslashes (JSON uses \\ for \)
  StringChangeEx(Result, '\\', '\', True);
end;

// The form in which two folder paths are compared: lower case, backslashes, no
// backslash at the end, and each non-ASCII character as \uXXXX. The app saves
// settings.json that way, so ReadOutputDir returns such a character escaped
// while a path from the file system holds the character itself.
function PathKey(Path: String): String;
var
  I: Integer;
begin
  Result := '';
  for I := 1 to Length(Path) do
    if Ord(Path[I]) > 126 then
      Result := Result + '\u' + Format('%.4x', [Ord(Path[I])])
    else if Path[I] = '/' then
      Result := Result + '\'
    else
      Result := Result + Path[I];
  Result := Lowercase(RemoveBackslash(Result));
end;

const
  // The sub-folders of the app data folder that the app itself makes, each
  // followed by "|". Only these are deleted: any other folder may be the user's
  // archive, so it stays. tests/test_installer_cleanup.py compares the list with
  // the app's code. "credentials" held the sign-in session in early versions.
  AppDataFolders = 'cache|credentials|faces_tmp|logs|upgrade|webview|';

// Delete the folder Name in Root, unless the saved archive is that folder or lies
// below it (a second guard: Name is always one of the app's own folders).
// ArchiveKey is PathKey(archive folder), or '' when none is saved. False only when
// the folder should go and could not be deleted. The log gets the name, never the
// path, which holds the Windows user name.
function DeleteAppFolder(Root, Name, ArchiveKey: String): Boolean;
var
  Path: String;
begin
  Result := True;
  Path := Root + '\' + Name;
  if not DirExists(Path) then
    Exit;
  if Pos(PathKey(Path) + '\', ArchiveKey + '\') = 1 then
    Log('Left in place because the archive is in it: ' + Name)
  else if DelTree(Path, True, True, True) then
    Log('Deleted the folder: ' + Name)
  else
  begin
    Log('Could not delete the folder: ' + Name);
    Result := False;
  end;
end;

// Delete what the app keeps in its data folder: every file at the top level (an
// archive has only folders there) and the folders in AppDataFolders. False when
// something of that could not be deleted.
function DeleteAppData(DataDir, ArchiveKey: String): Boolean;
var
  Rest: String;
  P: Integer;
begin
  Result := DelTree(DataDir + '\*', False, True, False);
  if Result then
    Log('No file is left at the top level of the app data folder.')
  else
    Log('Could not delete every file at the top level of the app data folder.');

  Rest := AppDataFolders;
  P := Pos('|', Rest);
  while P > 0 do
  begin
    if not DeleteAppFolder(DataDir, Copy(Rest, 1, P - 1), ArchiveKey) then
      Result := False;
    Rest := Copy(Rest, P + 1, Length(Rest));
    P := Pos('|', Rest);
  end;
end;

// The app's own files and folders that are still in the data folder, each path on
// a line of its own, for the message about a failed clean-up. Never the data folder
// itself nor a folder that is not the app's own: the archive may be there, and the
// message suggests removing what it names. '' when nothing of the app is left or
// the folder cannot be listed; the log tells the two apart.
function AppDataLeft(DataDir, ArchiveKey: String): String;
var
  FindRec: TFindRec;
  Path: String;
  Ours: Boolean;
  Listed: Boolean;
  Count: Integer;
begin
  Result := '';
  Count := 0;
  Listed := FindFirst(DataDir + '\*', FindRec);
  if Listed then
  try
    repeat
      Path := DataDir + '\' + FindRec.Name;
      if (FindRec.Attributes and FILE_ATTRIBUTE_DIRECTORY) = 0 then
        Ours := True
      else
        Ours := (Pos('|' + Lowercase(FindRec.Name) + '|', '|' + AppDataFolders) > 0) and
                (Pos(PathKey(Path) + '\', ArchiveKey + '\') <> 1);
      if Ours then
      begin
        Result := Result + #13#10 + Path;
        Count := Count + 1;
      end;
    until not FindNext(FindRec);
  finally
    FindClose(FindRec);
  end;
  if Listed then
    Log('Items of the app that could not be deleted: ' + IntToStr(Count))
  else
    Log('Could not list what is left in the app data folder: list_failed');
end;

// One log line per folder still in the app data folder. A folder that is not the
// app's own is not named: its name is the user's.
procedure LogFoldersLeft(DataDir: String);
var
  FindRec: TFindRec;
begin
  if FindFirst(DataDir + '\*', FindRec) then
  try
    repeat
      if ((FindRec.Attributes and FILE_ATTRIBUTE_DIRECTORY) <> 0) and
         (FindRec.Name <> '.') and (FindRec.Name <> '..') then
      begin
        if Pos('|' + Lowercase(FindRec.Name) + '|', '|' + AppDataFolders) > 0 then
          Log('Still in the app data folder: ' + FindRec.Name)
        else
          Log('Left a folder that is not the app''s own in the app data folder.');
      end;
    until not FindNext(FindRec);
  finally
    FindClose(FindRec);
  end;
end;

// Delete the browser sign-in session below %APPDATA%\<Name>. saka-cli keeps its
// own settings beside it (config_*.json, cli_preferences.json): they stay.
procedure DeleteSignInSession(Name, ArchiveKey: String);
var
  Root: String;
begin
  Root := ExpandConstant('{userappdata}\') + Name;
  if not DirExists(Root) then
    Exit;
  Log('Cleaning the sign-in session of ' + Name + '.');
  DeleteAppFolder(Root, 'auth_data', ArchiveKey);
  RemoveDir(Root);  // only when empty; fails harmlessly otherwise
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  DataDir: String;
  OutputDir: String;
  ArchiveKey: String;
  Left: String;
  SettingsFile: String;
begin
  if CurUninstallStep = usUninstall then
  begin
    // Remove the "Start with Windows" entry the app writes (backend/services/
    // autostart.py: HKCU Run value "SakaDesk"). It is not user data, so it goes
    // regardless of the cleanup prompt below and of silent uninstalls; without
    // this an orphan "SakaDesk" startup item points at the deleted exe. Setup is
    // PrivilegesRequired=lowest, so HKCU is the installing user's hive.
    if RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run',
                      'SakaDesk') then
      Log('Removed the SakaDesk autostart Run value.')
    else
      Log('No SakaDesk autostart Run value to remove.');
  end;

  if CurUninstallStep = usPostUninstall then
  begin
    // Destructive cleanup requires a real, interactive Yes. A plain MsgBox is
    // NOT suppressible (only SuppressibleMsgBox honors /SUPPRESSMSGBOXES), so
    // without this guard a silent uninstall (/SILENT, /VERYSILENT) still popped
    // the cleanup prompt with Yes as the default button — a stray Enter (or an
    // automation pressing the default) wiped credentials + data. Silent runs
    // now skip cleanup entirely, and MB_DEFBUTTON2 makes "No" the default.
    if (not UninstallSilent) and
       (MsgBox(CustomMessage('UninstallCleanupPrompt'),
               mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES) then
    begin
      // 1. Delete ALL credentials from Windows Credential Manager
      //
      // Current pysaka SDK credentials (pysaka/credentials.py, SERVICE_NAME="pysaka"):
      //   login sessions (per group) + the stored AI provider API keys.
      DeletePysakaCredential('hinatazaka46');
      DeletePysakaCredential('sakurazaka46');
      DeletePysakaCredential('nogizaka46');
      DeletePysakaCredential('yodel');
      DeletePysakaCredential('llm_provider_api_key');
      DeletePysakaCredential('llm_provider_api_key_groq');
      //   Pre-0.4.2 shared-service bare target (username stored internally).
      DeleteCredential('pysaka');
      //
      // Legacy pyzaka SDK credentials (old SERVICE_NAME="pyzaka"):
      DeleteCredential('hinatazaka46@pyzaka');
      DeleteCredential('sakurazaka46@pyzaka');
      DeleteCredential('nogizaka46@pyzaka');
      DeleteCredential('yodel@pyzaka');
      DeleteCredential('pyzaka');
      //
      // Legacy SakaDesk credentials (credential_store.py, KEYRING_SERVICE="zakadesk"):
      //   from older app versions that used a separate credential store.
      DeleteCredential('access_token@zakadesk');
      DeleteCredential('app_id@zakadesk');
      DeleteCredential('config_json@zakadesk');
      DeleteCredential('config_chunks@zakadesk');
      DeleteCredential('zakadesk');
      LogCredentialsLeft;

      // 2. Read output_dir from settings.json BEFORE deleting app data
      DataDir := ExpandConstant('{localappdata}\SakaDesk');
      if not DirExists(DataDir) then
        DataDir := ExpandConstant('{localappdata}\zakadesk');
      SettingsFile := DataDir + '\settings.json';
      OutputDir := ReadOutputDir(SettingsFile);
      ArchiveKey := PathKey(OutputDir);

      // 3. Delete the app's own files and folders in its data directory. Not the
      //    whole directory: an old install may have put the archive in it (new
      //    ones are refused there, backend/services/output_dir_policy.py), and
      //    settings.json may be lost or name a newer archive by now.
      //    Files: settings.json, app_state.db (Memories notes, favourite dates,
      //    card pulls, picture choices, per-chat state, saved translations),
      //    search_index.db (also the read positions), memories_index.db and
      //    small ones; folders: see AppDataFolders.
      //    desktop.py releases SQLite + log handles on window close, but
      //    allow extra time for the process to fully exit after CloseApplications.
      Sleep(2000);
      if DirExists(DataDir) then
      begin
        if not DeleteAppData(DataDir, ArchiveKey) then
        begin
          // Retry after another delay — Windows may still hold handles briefly
          Sleep(3000);
          if not DeleteAppData(DataDir, ArchiveKey) then
          begin
            Left := AppDataLeft(DataDir, ArchiveKey);
            if Left <> '' then
              MsgBox(CustomMessage('UninstallCleanupFailed') + Left, mbError, MB_OK);
          end;
        end;
        if RemoveDir(DataDir) then
          Log('Removed the empty app data folder.')
        else
          LogFoldersLeft(DataDir);
      end;

      // 4. Delete the browser session (OAuth cookies, Playwright profile), shared
      //    with saka-cli: %APPDATA%\pysaka\auth_data (legacy: %APPDATA%\pyzaka)
      DeleteSignInSession('pysaka', ArchiveKey);
      DeleteSignInSession('pyzaka', ArchiveKey);

      // 5. Notify user about remaining synced data
      if (OutputDir <> '') and DirExists(OutputDir) then
        MsgBox(FmtMessage(CustomMessage('UninstallDataRemains'), [OutputDir]),
               mbInformation, MB_OK);
    end;
  end;
end;
