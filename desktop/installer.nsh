!macro customHeader
  # NSIS uses the last component of InstallDir when Browse returns a folder.
  InstallDir "$LOCALAPPDATA\Programs\${APP_FILENAME}"
!macroend
