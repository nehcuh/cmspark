"""Build a thin, relocatable Whisper release input with the Apple Command Line Tools.

Source: https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/5eaee0cc9024eb9e9a99469199920c8b7f5cb9ec
Run with 'uv run --no-project python package-macos-whisper.py SOURCE.tar.gz arm64|x64'.
A Metal candidate is a separate archive: add 'metal-candidate OUTPUT_DIR'. It is not the public package.
The checked-in artifacts use Apple clang 21.0.0 (2100.3.34.2) and the 26.5 SDK.
"""
from __future__ import annotations
from hashlib import sha256
from pathlib import Path
from shutil import copyfile
import json
import os
import subprocess
import sys
import tarfile
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

project = Path(__file__).resolve().parents[2]
revision = "5eaee0cc9024eb9e9a99469199920c8b7f5cb9ec"
CPU_LIBS = ["libwhisper.1.dylib", "libggml.1.dylib", "libggml-cpu.1.dylib", "libggml-base.1.dylib"]


def _plain(path: Path) -> Path:
    """Drop the Windows extended-length prefix so containment matches Node paths."""
    text = str(path)
    if os.name == "nt":
        if text.startswith("\\\\?\\UNC\\"):
            text = "\\\\" + text[8:]
        elif text.startswith("\\\\?\\"):
            text = text[4:]
    return Path(text)


def _nested(child: Path, parent: Path) -> bool:
    child_text = os.path.normcase(os.path.normpath(str(child)))
    parent_text = os.path.normcase(os.path.normpath(str(parent)))
    try:
        return os.path.commonpath([child_text, parent_text]) == parent_text
    except ValueError:
        return False


def candidate_plan(arch: str, mode: str, output_dir: Path | None, vendor_dir: Path) -> dict:
    """Describe the CPU package or a separate unpublished Metal candidate.

    The candidate is never written into the repository. The CPU archive path stays put.
    """
    if arch not in {"arm64", "x64"}:
        raise ValueError("arch")
    vendor = vendor_dir.resolve()
    if mode == "cpu":
        if output_dir is not None:
            raise ValueError("cpu mode writes only the pinned vendor archive")
        return {
            "metal": False,
            "libs": list(CPU_LIBS),
            "cmake_metal": "OFF",
            "output": str(vendor / f"whisper-darwin-{arch}-b5907.zip"),
        }
    if mode != "metal-candidate":
        raise ValueError("mode")
    if arch != "arm64":
        raise ValueError("metal candidate is arm64 only")
    if output_dir is None:
        raise ValueError("metal candidate requires an output directory outside the repository")
    directory = Path(output_dir).resolve()
    nominal = directory / f"whisper-darwin-{arch}-b5907-metal-candidate.zip"
    # A missing archive keeps the resolved directory plus the fixed name.
    # An existing file is resolved too, so a symlink cannot move the write.
    output = nominal.resolve()
    repo = project.resolve()
    if _nested(_plain(output), _plain(repo)) or _nested(_plain(output), _plain(vendor)):
        raise ValueError("metal candidate must be written outside the repository")
    return {
        "metal": True,
        "libs": [*CPU_LIBS, "libggml-metal.1.dylib"],
        "cmake_metal": "ON",
        "output": str(output if nominal.is_symlink() else nominal),
    }


if len(sys.argv) < 3:
    raise SystemExit("usage: package-macos-whisper.py SOURCE.tar.gz arm64|x64 [metal-candidate OUTPUT_DIR]")
source_archive = Path(sys.argv[1])
arch = sys.argv[2]
mode = "cpu"
output_dir = None
if len(sys.argv) > 3:
    mode = sys.argv[3]
    if mode == "metal-candidate":
        if len(sys.argv) != 5:
            raise SystemExit("metal-candidate requires OUTPUT_DIR")
        output_dir = Path(sys.argv[4])
    elif mode != "cpu" or len(sys.argv) != 4:
        raise SystemExit("usage: package-macos-whisper.py SOURCE.tar.gz arm64|x64 [metal-candidate OUTPUT_DIR]")
plan = candidate_plan(arch, mode, output_dir, project / "companion/vendor/whisper")
if os.environ.get("CMSPARK_WHISPER_PLAN_ONLY") == "1":
    print(json.dumps(plan))
    raise SystemExit(0)
machine = {"arm64": "arm64", "x64": "x86_64"}[arch]
if sha256(source_archive.read_bytes()).hexdigest() != "2779bca626cadd18674fdd41ffa73e4fbf2dd90df5977d96fd36c97c1c9b68c9":
    raise ValueError("Whisper source archive does not match b5907")
cmake = ["uv", "tool", "run", "--from", "cmake==4.4.5", "cmake"]
sdk = subprocess.check_output(["xcrun", "--sdk", "macosx26.5", "--show-sdk-path"], text=True).strip()
cli = f"cmspark-whisper-darwin-{arch}"
libs = plan["libs"]
with tempfile.TemporaryDirectory() as tmp:
    work = Path(tmp).resolve()
    src, build, generation = work / f"whisper.cpp-{revision}", work / "build", work / "generation"
    with tarfile.open(source_archive) as archive:
        archive.extractall(work, filter="data")
    subprocess.run([*cmake, "-S", src, "-B", build, "-DCMAKE_BUILD_TYPE=Release",
                    f"-DCMAKE_OSX_SYSROOT={sdk}", f"-DCMAKE_OSX_ARCHITECTURES={machine}", "-DCMAKE_OSX_DEPLOYMENT_TARGET=12.0",
                    f"-DCMAKE_C_FLAGS=-ffile-prefix-map={work}=.", f"-DCMAKE_CXX_FLAGS=-ffile-prefix-map={work}=.",
                    "-DCMAKE_SHARED_LINKER_FLAGS=-Wl,-headerpad_max_install_names", "-DCMAKE_EXE_LINKER_FLAGS=-Wl,-headerpad_max_install_names",
                    "-DCMAKE_INSTALL_NAME_DIR=@rpath", "-DCMAKE_BUILD_WITH_INSTALL_NAME_DIR=ON", "-DCMAKE_SKIP_RPATH=ON",
                    "-DBUILD_SHARED_LIBS=ON", "-DGGML_NATIVE=OFF", "-DGGML_OPENMP=OFF", f"-DGGML_METAL={plan['cmake_metal']}", "-DGGML_BLAS=OFF",
                    "-DGGML_ACCELERATE=ON", "-DGGML_AVX2=OFF", "-DGGML_BMI2=OFF", "-DGGML_FMA=OFF", "-DGGML_CCACHE=OFF",
                    "-DWHISPER_BUILD_TESTS=OFF", "-DWHISPER_BUILD_SERVER=OFF"], check=True)
    subprocess.run([*cmake, "--build", build, "--target", "whisper-cli", "--parallel", "5"], check=True)
    (generation / "bin").mkdir(parents=True)
    (generation / "lib").mkdir()
    for name in [cli, *libs]:
        primary = name == cli
        file = generation / ("bin" if primary else "lib") / name
        copyfile(build / "bin" / ("whisper-cli" if primary else name), file)
        file.chmod(0o755)
        change = [] if primary else ["-id", f"@loader_path/{name}"]
        for line in subprocess.check_output(["otool", "-L", file], text=True).splitlines()[1:]:
            dep = line.split(" (compatibility version ")[0].strip()
            if dep.startswith(("/System/Library/", "/usr/lib/")):
                continue
            soname = Path(dep).name
            if soname not in libs:
                raise ValueError(f"unknown Whisper dependency: {dep}")
            if not primary and soname == name:
                continue
            prefix = "@loader_path/../lib" if primary else "@loader_path"
            change.extend(["-change", dep, f"{prefix}/{soname}"])
        subprocess.run(["install_name_tool", *change, file], check=True)
        subprocess.run(["codesign", "--force", "--sign", "-", "--timestamp=none", file], check=True)
        subprocess.run(["codesign", "--verify", "--strict", file], check=True)
        subprocess.run(["lipo", file, "-verify_arch", machine], check=True)
    subprocess.run(["node", project / "scripts/verify-macos-whisper-closure.mjs", generation, cli], check=True)
    subprocess.run(["node", project / "scripts/whisper-generation.mjs", "seal", generation, f"darwin-{arch}"], check=True)
    output = Path(plan["output"])
    with ZipFile(output, "w") as package:
        for f in sorted(generation.rglob("*")):
            if f.is_file():
                info = ZipInfo(f.relative_to(generation).as_posix())
                info.create_system = 3
                info.external_attr = (0o100755 if f.name == cli else 0o100644) << 16
                package.writestr(info, f.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=9)
    for f in [output, generation / "manifest.json", generation / "bin" / cli]:
        print(f"{sha256(f.read_bytes()).hexdigest()}  {f.name}")
