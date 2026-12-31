!macro customUnInstall
  ${IfNot} ${isUpdated}
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Ban co muon xoa du lieu va cau hinh trong %LOCALAPPDATA%\Governance khong?$\r$\n$\r$\nChon No (khuyen nghi) de giu lai du lieu, lich su va khoa." IDNO keep_user_data
    RMDir /r "$LOCALAPPDATA\Governance"
    keep_user_data:
  ${EndIf}
!macroend
