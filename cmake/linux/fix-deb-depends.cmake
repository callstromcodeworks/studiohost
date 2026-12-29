# CPack post-build script: make the .deb installable on Ubuntu releases that name Qt's packages differently.
#
# dpkg-shlibdeps writes the Qt package names of the build machine. Ubuntu 24.04 calls them libqt6gui6t64 and
# libqt6widgets6t64; Ubuntu 26.04 (the only Ubuntu that OBS 33 supports) went back to libqt6gui6 and
# libqt6widgets6 and has nothing under the t64 names, so apt refuses a package that asks for those alone.
# Accept either name: "libqt6gui6t64 (>= 6.1.2)" becomes "libqt6gui6t64 (>= 6.1.2) | libqt6gui6 (>= 6.1.2)".

foreach(package IN LISTS CPACK_PACKAGE_FILES)
  if(NOT package MATCHES "\\.deb$")
    continue()
  endif()

  set(work "${package}.unpacked")
  file(REMOVE_RECURSE "${work}")
  execute_process(COMMAND dpkg-deb --raw-extract "${package}" "${work}" COMMAND_ERROR_IS_FATAL ANY)

  file(READ "${work}/DEBIAN/control" control)
  string(REGEX REPLACE "(libqt6(gui|widgets)6)t64( \\([^)]*\\))?" "\\1t64\\3 | \\1\\3" fixed "${control}")

  if(NOT fixed STREQUAL control)
    file(WRITE "${work}/DEBIAN/control" "${fixed}")
    execute_process(
      COMMAND dpkg-deb --root-owner-group --build "${work}" "${package}"
      COMMAND_ERROR_IS_FATAL ANY
    )
  endif()

  file(REMOVE_RECURSE "${work}")
endforeach()
