#!/usr/bin/env python3
"""Build a .vsix package without vsce (works on Node 18 / no toolchain).

A .vsix is a zip containing:
  [Content_Types].xml
  extension.vsixmanifest
  extension/<all extension files>
"""
import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).parent
PKG = json.loads((ROOT / "package.json").read_text())

NAME = PKG["name"]
VERSION = PKG["version"]
PUBLISHER = PKG["publisher"]
DISPLAY = PKG["displayName"]
DESCRIPTION = PKG["description"]
ENGINE = PKG["engines"]["vscode"].lstrip("^").lstrip("~")

OUT = ROOT / f"{NAME}-{VERSION}.vsix"

INCLUDE = ["package.json", "extension.js", "README.md", "LICENSE"]

CONTENT_TYPES = """<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="json" ContentType="application/json" />
  <Default Extension="vsixmanifest" ContentType="text/xml" />
  <Default Extension="md" ContentType="text/markdown" />
  <Default Extension="js" ContentType="application/javascript" />
  <Default Extension="txt" ContentType="text/plain" />
  <Default Extension="" ContentType="text/plain" />
</Types>
"""

CATEGORIES = ",".join(PKG.get("categories", ["Other"]))

MANIFEST = f"""<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="{NAME}" Version="{VERSION}" Publisher="{PUBLISHER}" />
    <DisplayName>{DISPLAY}</DisplayName>
    <Description xml:space="preserve">{DESCRIPTION}</Description>
    <Tags>typst,markdown,preview,tinymist,slides</Tags>
    <Categories>{CATEGORIES}</Categories>
    <GalleryFlags>Public</GalleryFlags>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" Version="[{ENGINE},)" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
  </Assets>
</PackageManifest>
"""

def main():
    if OUT.exists():
        OUT.unlink()
    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", CONTENT_TYPES)
        z.writestr("extension.vsixmanifest", MANIFEST)
        for name in INCLUDE:
            p = ROOT / name
            if not p.exists():
                print(f"  skip (missing): {name}")
                continue
            z.write(p, f"extension/{name}")
            print(f"  added: extension/{name}")
    print(f"\nwrote {OUT.name} ({OUT.stat().st_size} bytes)")

if __name__ == "__main__":
    main()
