
These files are required to build, inside the "yyyyy" directories.  there are 2.
UPDATE: some are new, and others have changed paths

build_cpp_binaries.sh     >>>>> not used
build_cpp_cmake.sh        >>>>> works *****
build_cpp_sources.sh      >>>>> unknown
build_cpp_tests.sh        >>>>> not used
install_cpp_binaries.sh   >>>>> copy binaries to ~/cofiswarmdev/dist/bin
bundle_native_libs.sh     >>>>> called by install: copies Homebrew dylibs into dist/bin/lib,
                                rewrites paths to @rpath, so dist/ runs on any arm Mac
native-sources.list       >>>>> unknown
README_yyyyy_build.txt

