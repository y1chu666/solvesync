"""Build portable SolveSync archives from the repository root."""

import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile
import zipfile


def build(output, version):
    files = ["configs/config.example.json", "README.md", "README.zh-CN.md"]
    checksums = []
    output.mkdir(parents=True, exist_ok=False)
    with tempfile.TemporaryDirectory() as work:
        for system in ("linux", "darwin", "windows"):
            for arch in ("amd64", "arm64"):
                windows = system == "windows"
                binary = Path(work) / ("solvesync.exe" if windows else "solvesync")
                subprocess.run(
                    ["go", "build", "-trimpath", "-o", str(binary), "./cmd/solvesync"],
                    env=dict(os.environ, CGO_ENABLED="0", GOOS=system, GOARCH=arch),
                    check=True,
                )
                name = f"solvesync_{version}_{system}_{arch}"
                archive = output / (name + (".zip" if windows else ".tar.gz"))
                if windows:
                    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
                        z.write(binary, binary.name)
                        for file in files:
                            z.write(file)
                else:
                    with tarfile.open(archive, "w:gz", compresslevel=5) as tar:
                        tar.add(binary, binary.name)
                        for file in files:
                            tar.add(file)
                digest = hashlib.sha256(archive.read_bytes()).hexdigest()
                checksums.append(f"{digest}  {archive.name}")
    (output / "checksums.txt").write_text("\n".join(checksums) + "\n", encoding="ascii")


if __name__ == "__main__":
    version = "dev"
    if os.getenv("GITHUB_REF_TYPE") == "tag":
        tag = os.environ["GITHUB_REF_NAME"]
        number = r"(?:0|[1-9]\d*)"
        part = rf"(?:{number}|\d*[a-zA-Z-][a-zA-Z0-9-]*)"
        if not re.fullmatch(rf"v{number}\.{number}\.{number}(?:-{part}(?:\.{part})*)?", tag, re.ASCII):
            raise SystemExit("Expected a tag such as v1.0.0 or v1.0.0-beta.1")
        version = tag[1:]
    build(Path(sys.argv[1]), version)
