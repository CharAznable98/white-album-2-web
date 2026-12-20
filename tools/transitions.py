"""Export the transition shader's alpha input and the separate RGB eyelid image."""
from io import BytesIO
from pathlib import Path
import struct
from PIL import Image

# (first operand & 255) - 128. CATCH uses 78 outside main scripts.
MASKS = (0, 20, 30, 40, 50, 70, 77, 78, 81, 82, 100, 112)


def mask_name(index):
    # f0040 itself is also used in mode 6 to multiply RGB in scene 2001.
    return f"f{index:04d}" + ("_mask" if index == 40 else "")


def mask_plane(source):
    offset, = struct.unpack_from("<I", source, 10)
    w,h,planes,depth,compression = struct.unpack_from("<iiHHI", source, 18)
    if (w,abs(h),planes,compression) != (1280,720,1,0):
        raise ValueError("Unexpected transition bitmap layout")
    if depth == 32:
        # The uncompressed BMP decoder normally discards the reserved byte.
        # WA2 uploads BGRA directly and pf00.psh samples t1.a.
        return Image.frombytes("L",(w,abs(h)),source[offset+3:offset+4*w*abs(h):4],
                               "raw","L",0,-1 if h>0 else 1)
    if depth == 8:
        with Image.open(BytesIO(source)) as indexed:
            return indexed.convert("RGB").getchannel("B")
    raise ValueError(f"Unknown transition depth {depth}")


def export_masks(out: Path, manifest, buf, files):
    folder = out / "assets" / "bgs" / "root"
    folder.mkdir(parents=True, exist_ok=True)
    names = manifest["bgs"]["root"]

    def emit(name, image):
        target = folder / (name+".png")
        temp = target.with_suffix(".tmp")
        image.save(temp, "PNG")
        temp.replace(target)
        if name not in names:
            names.append(name)

    for index in MASKS:
        source = files[f"f{index:04d}.bmp"].payload(buf)
        emit(mask_name(index), mask_plane(source))
        if index == 40:
            with Image.open(BytesIO(source)) as original:
                emit("f0040", original.convert("RGB"))
