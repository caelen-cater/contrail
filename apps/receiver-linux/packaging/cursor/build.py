#!/usr/bin/env python3
"""Writes a cursor theme with one transparent pixel, for a display without a pointer."""

import struct
from pathlib import Path

HERE = Path(__file__).resolve().parent / "contrail-blank"
NAMES = ["default", "left_ptr", "pointer", "text", "wait", "progress", "grabbing"]

# The Xcursor format: a file header, a table with one entry, and one image chunk.
IMAGE = 0xFFFD0002
SIZE = 24
header = struct.pack("<4sIII", b"Xcur", 16, 0x10000, 1) + struct.pack("<III", IMAGE, SIZE, 28)
image = struct.pack("<IIII", 36, IMAGE, SIZE, 1) + struct.pack("<IIIII", 1, 1, 0, 0, 0) + struct.pack("<I", 0)

(HERE / "cursors").mkdir(parents=True, exist_ok=True)
for name in NAMES:
    (HERE / "cursors" / name).write_bytes(header + image)
(HERE / "index.theme").write_text("[Icon Theme]\nName=Contrail blank\nComment=No pointer on a kiosk\n")
