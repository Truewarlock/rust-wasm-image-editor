#!/usr/bin/env python3
"""Makes every small test image in fixtures/files. Needs Pillow (made with 11.2).

Usage: python fixtures/generate.py
The results are committed, so tests don't need Python.
"""
import io
import struct
import zlib
from pathlib import Path

from PIL import Image, ImageOps

OUT = Path(__file__).parent / "files"
W, H = 64, 48
SENTINEL = b"SECRET-SENTINEL"


def base_picture():
    """Smooth and asymmetric, with one distinct colour per corner."""
    img = Image.new("RGB", (W, H))
    corners = {(0, 0): (230, 40, 40), (1, 0): (40, 200, 60), (0, 1): (50, 70, 220), (1, 1): (235, 220, 70)}
    for y in range(H):
        for x in range(W):
            c = corners[(int(x >= W // 2), int(y >= H // 2))]
            shade = 1 - 0.3 * (x / W) * (y / H)
            img.putpixel((x, y), tuple(int(v * shade) for v in c))
    return img


# ---- minimal ICC v2 writer ----
def s15(v):
    return struct.pack(">i", round(v * 65536))


def icc(space, tags):
    body, table, offset = b"", b"", 128 + 4 + 12 * len(tags)
    for sig, data in tags:
        data += b"\0" * (-len(data) % 4)
        table += struct.pack(">4sII", sig, offset + len(body), len(data))
        body += data
    size = offset + len(body)
    header = struct.pack(">I4sI4s4s4s", size, b"none", 0x02400000, b"mntr", space, b"XYZ ")
    header += struct.pack(">6H", 2026, 1, 1, 0, 0, 0) + b"acsp" + b"\0" * 28
    header += s15(0.9642) + s15(1.0) + s15(0.8249)
    header += b"\0" * (128 - len(header))
    return header + struct.pack(">I", len(tags)) + table + body


def xyz(x, y, z):
    return b"XYZ \0\0\0\0" + s15(x) + s15(y) + s15(z)


def gamma(g):
    return b"curv\0\0\0\0" + struct.pack(">IH", 1, round(g * 256))


def desc(text):
    t = text.encode() + b"\0"
    return b"desc\0\0\0\0" + struct.pack(">I", len(t)) + t + b"\0" * 78


WHITE = xyz(0.9642, 1.0, 0.8249)
# Display P3 primaries (D50 adapted) with a plain 2.2 gamma.
P3 = icc(b"RGB ", [
    (b"desc", desc("Test wide gamut")), (b"wtpt", WHITE),
    (b"rXYZ", xyz(0.51512, 0.24120, -0.00105)),
    (b"gXYZ", xyz(0.29198, 0.69225, 0.04189)),
    (b"bXYZ", xyz(0.15710, 0.06657, 0.78407)),
    (b"rTRC", gamma(2.2)), (b"gTRC", gamma(2.2)), (b"bTRC", gamma(2.2)),
])
GREY = icc(b"GRAY", [(b"desc", desc("Test grey gamma 1.0")), (b"wtpt", WHITE), (b"kTRC", gamma(1.0))])


def segment(marker, payload):
    return struct.pack(">BBH", 0xFF, marker, len(payload) + 2) + payload


def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def jpeg_bytes(img, **kw):
    b = io.BytesIO()
    img.save(b, "JPEG", quality=95, subsampling=0, **kw)
    return b.getvalue()


def png_bytes(img, **kw):
    b = io.BytesIO()
    img.save(b, "PNG", **kw)
    return b.getvalue()


def write(name, data):
    (OUT / name).write_bytes(data)


def main():
    OUT.mkdir(exist_ok=True)
    img = base_picture()
    write("plain.png", png_bytes(img))
    write("plain.jpg", jpeg_bytes(img))
    write("progressive.jpg", jpeg_bytes(img, progressive=True))

    # For each tag, store the picture so that applying the tag makes it upright.
    T = Image.Transpose
    inverse = {1: None, 2: T.FLIP_LEFT_RIGHT, 3: T.ROTATE_180, 4: T.FLIP_TOP_BOTTOM,
               5: T.TRANSPOSE, 6: T.ROTATE_90, 7: T.TRANSVERSE, 8: T.ROTATE_270}
    for tag, op in inverse.items():
        stored = img if op is None else img.transpose(op)
        exif = Image.Exif()
        exif[0x0112] = tag
        assert ImageOps.exif_transpose(_tagged(stored, exif)).tobytes() == img.tobytes()
        write(f"orientation-{tag}.jpg", jpeg_bytes(stored, exif=exif))
        write(f"orientation-{tag}.png", png_bytes(stored, exif=exif))

    write("wide-gamut.png", png_bytes(img, icc_profile=P3))
    write("wide-gamut.jpg", jpeg_bytes(img, icc_profile=P3))
    write("damaged-profile.png", png_bytes(img, icc_profile=P3[:140] + b"\xff" * 60))

    grey = img.convert("L")
    write("grey.png", png_bytes(grey))
    write("grey.jpg", jpeg_bytes(grey))
    write("grey-profile.png", png_bytes(grey, icc_profile=GREY))
    grey_alpha = grey.copy().convert("LA")
    grey_alpha.putalpha(Image.linear_gradient("L").resize((W, H)))
    write("grey-alpha.png", png_bytes(grey_alpha))
    write("palette.png", png_bytes(img.quantize(16)))

    rgba = img.convert("RGBA")
    rgba.putalpha(Image.linear_gradient("L").resize((W, H)))
    write("transparent.png", png_bytes(rgba))
    write("transparent-wide-gamut.png", png_bytes(rgba, icc_profile=P3))

    # 16-bit RGB, written by hand because Pillow has no such mode.
    raw = b"".join(b"\0" + b"".join(struct.pack(">3H", x * 1024, y * 1365, 65535 - x * 1024) for x in range(W))
                   for y in range(H))
    ihdr = struct.pack(">IIBBBBB", W, H, 16, 2, 0, 0, 0)
    sig = b"\x89PNG\r\n\x1a\n"
    write("sixteen-bit.png", sig + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))

    b = io.BytesIO(); img.save(b, "WEBP", quality=90); write("lossy.webp", b.getvalue())
    b = io.BytesIO(); rgba.save(b, "WEBP", lossless=True, exact=True); write("lossless.webp", b.getvalue())

    write("cmyk.jpg", jpeg_bytes(img.convert("CMYK")))

    # A JPEG with every kind of metadata we can think of.
    exif = Image.Exif()
    exif[0x010F] = SENTINEL.decode() + "-MAKE"
    exif[0x0132] = "2026:01:02 03:04:05"
    exif[0x8825] = {1: "N", 2: (44.0, 25.0, 57.0), 3: "E", 4: (26.0, 6.0, 9.0), 29: "2026:01:02"}
    j = jpeg_bytes(img, exif=exif, icc_profile=P3)
    thumb = jpeg_bytes(img.resize((16, 12)))
    extra = segment(0xE0, b"JFXX\0\x10" + thumb)
    extra += segment(0xE1, b"http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>" + SENTINEL + b"-XMP</x:xmpmeta>")
    extra += segment(0xED, b"Photoshop 3.0\x008BIM\x04\x04" + SENTINEL + b"-IPTC")
    extra += segment(0xFE, SENTINEL + b"-COMMENT")
    write("gps.jpg", j[:2] + extra + j[2:])

    p = png_bytes(rgba, exif=exif, icc_profile=P3)
    first = 8 + 25  # signature and IHDR
    extra = chunk(b"tEXt", b"Comment\0" + SENTINEL)
    extra += chunk(b"iTXt", b"XML:com.adobe.xmp\0\0\0\0\0" + SENTINEL + b"-XMP")
    extra += chunk(b"tIME", struct.pack(">HBBBBB", 2026, 1, 2, 3, 4, 5))
    write("metadata.png", p[:first] + extra + p[first:])

    # Headers that claim far more pixels than allowed.
    ihdr = struct.pack(">IIBBBBB", 16000, 16000, 8, 6, 0, 0, 0)
    write("huge.png", sig + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(b"\0" * 64)) + chunk(b"IEND", b""))
    j = bytearray(jpeg_bytes(img))
    sof = j.index(b"\xff\xc0")
    j[sof + 5:sof + 9] = struct.pack(">HH", 65000, 65000)
    write("huge.jpg", bytes(j))
    webp = bytearray((OUT / "lossless.webp").read_bytes())
    if webp[12:16] == b"VP8L":
        bits = struct.unpack("<I", webp[21:25])[0]
        webp[21:25] = struct.pack("<I", (bits & 0xF0000000) | 16383 | (16383 << 14))
    else:
        raise SystemExit("expected a bare VP8L file")
    write("huge.webp", bytes(webp))


def _tagged(img, exif):
    b = io.BytesIO(png_bytes(img, exif=exif))
    return Image.open(b)


main()
