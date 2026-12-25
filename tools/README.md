# Prebuilt tools (Windows x64)

These are release builds of the Rust tools in `rustlift/` for Windows x64:

- `uewasm-cli.exe` — command line driver (`recomp`, `serve`, `test`, `install-emsdk`, …)
- `uewrecomp.exe`, `uewlift.exe` — x86-64 lifter / linker
- `uewbuild.exe` — Emscripten compile/link + page shell writer
- `uewpack.exe` — game file packager
- `uewserve.exe` — local web server / relay

`setup-from-game.bat` (in the outer `drunken_wasm` repository) copies these into
`rustlift/target/release/` when the binaries are missing, so cloning the repository and pointing the setup
script at a downloaded game folder is enough to build the web port (the script also installs the Emscripten SDK
if needed). Rust is not required unless you want to rebuild the tools yourself:

```bat
cargo build --release --manifest-path UEWASM\rustlift\Cargo.toml
```

or run `setup-from-game.bat <game folder> --rebuild-tools`.

Built from the `rustlift` sources in this repository at commit `5d1ad45` (Windows x64, Rust 1.100.1).
