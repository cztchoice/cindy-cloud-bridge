"""Compare a Cindy package with the checked-out plugin without extracting it."""
import argparse
from hashlib import sha256
from pathlib import Path
from stat import S_ISLNK
from zipfile import ZipFile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("package", type=Path)
package = parser.parse_args().package
root = Path(__file__).resolve().parents[1] / "plugin"
expected = {}
for path in root.rglob("*"):
    if path.is_symlink():
        raise SystemExit(f"Unexpected symlink in source: {path}")
    if path.is_file() and path.suffix != ".cindy" and path.name != ".DS_Store":
        expected[path.relative_to(root).as_posix()] = path

with ZipFile(package) as archive:
    names = archive.namelist()
    if not expected or len(names) != len(set(names)) or set(names) != set(expected):
        raise SystemExit("Package file list differs from plugin/ or contains duplicates")
    for entry in archive.infolist():
        source = expected[entry.filename]
        if S_ISLNK(entry.external_attr >> 16) or entry.file_size != source.stat().st_size:
            raise SystemExit(f"Unexpected file type or size: {entry.filename}")
        if archive.read(entry) != source.read_bytes():
            raise SystemExit(f"Content mismatch: {entry.filename}")
print(f"Verified {len(expected)} files. SHA-256: {sha256(package.read_bytes()).hexdigest()}")
