; O fechamento educado (WM_CLOSE) só esconde o Gestor na bandeja, e o processo continua.
; O instalador encerra o executável de fato e só pede ajuda se ele ainda estiver aberto.
!macro customCheckAppRunning
  StrCpy $R1 0
  fecharGestor:
    nsExec::Exec `%SYSTEMROOT%\System32\cmd.exe /c taskkill /F /IM "${APP_EXECUTABLE_FILENAME}" >nul 2>&1 & tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /NH | find /I "${APP_EXECUTABLE_FILENAME}" >nul`
    Pop $0
    ${If} $0 != 0
      Goto gestorFechado
    ${EndIf}
    IntOp $R1 $R1 + 1
    ${If} $R1 < 6
      Sleep 700
      Goto fecharGestor
    ${EndIf}
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY fecharGestor
    Quit
  gestorFechado:
!macroend

; Firewall da porta e do programa. Sem a regra do programa, o Windows pergunta de novo
; a cada atualização e o "Permitir" de um usuário comum não fica gravado.
; A pasta em ProgramData guarda o segredo da instalação para todos os usuários.
!macro customInstall
  ExecWait 'netsh advfirewall firewall delete rule name="Gestor Estoque Online"'
  ExecWait 'netsh advfirewall firewall delete rule name="Gestor Estoque Online programa"'
  ExecWait 'netsh advfirewall firewall add rule name="Gestor Estoque Online programa" dir=in action=allow program="$INSTDIR\${PRODUCT_FILENAME}.exe" enable=yes profile=any'
  ExecWait 'netsh advfirewall firewall add rule name="Gestor Estoque Online" dir=in action=allow protocol=TCP localport=5078 profile=any'
  CreateDirectory "$PROGRAMDATA\GestorEstoqueOnline"
  ExecWait 'icacls "$PROGRAMDATA\GestorEstoqueOnline" /grant *S-1-5-32-545:(OI)(CI)M'
!macroend

!macro customUnInstall
  ExecWait 'netsh advfirewall firewall delete rule name="Gestor Estoque Online"'
  ExecWait 'netsh advfirewall firewall delete rule name="Gestor Estoque Online programa"'
!macroend

!ifndef BUILD_UNINSTALLER
; A tarefa roda fora do instalador. O Exec direto morre quando o instalador fecha.
Function AbrirAplicativo
  FileOpen $0 "C:\Windows\Temp\gestor-abrir-online.cmd" w
  FileWrite $0 "@echo off$\r$\n"
  FileWrite $0 "ping -n 4 127.0.0.1 >nul$\r$\n"
  FileWrite $0 'start "" "$INSTDIR\${PRODUCT_FILENAME}.exe"$\r$\n'
  FileWrite $0 "schtasks /Delete /F /TN GestorEstoqueOnlineAbrir$\r$\n"
  FileClose $0
  ExecWait 'icacls C:\Windows\Temp\gestor-abrir-online.cmd /grant *S-1-1-0:R'
  ExecWait 'schtasks /Create /F /TN GestorEstoqueOnlineAbrir /SC ONCE /ST 00:00 /IT /TR C:\Windows\Temp\gestor-abrir-online.cmd'
  Exec 'schtasks /Run /TN GestorEstoqueOnlineAbrir'
FunctionEnd

Function .onInstSuccess
  Call AbrirAplicativo
FunctionEnd

Function .onInstFailed
  IfFileExists "$INSTDIR\${PRODUCT_FILENAME}.exe" 0 semApp
  Call AbrirAplicativo
  semApp:
FunctionEnd
!endif
