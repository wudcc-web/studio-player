; Clean up the entries left by the first hand-made installer (v1.0 / v1.1) so Windows shows one Studio Player
!macro customInstall
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\StudioPlayer"
  DeleteRegKey HKCU "Software\StudioPlayer"
  RMDir /r "$SMPROGRAMS\Studio Player"
!macroend
