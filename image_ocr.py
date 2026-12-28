"""One bounded, offline recognition batch. Input URLs come from a public page."""
import base64
import io
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from PIL import Image, ImageOps

HOSTS = frozenset(
    name + ".xhscdn.com"
    for name in (
        "sns-webpic", "sns-webpic-qc", "sns-webpic-hw", "sns-webpic-qn",
        "sns-img-qc", "sns-img-hw", "sns-img-qn", "sns-img-bd",
        "sns-na-i1", "sns-na-i2", "sns-na-i3", "sns-na-i4",
    )
) | {"sns-web-i10.rednotecdn.com"}
MAX_BYTES = 4 * 1024 * 1024
MAX_PIXELS = 18_000_000
MAX_TEXT = 20000


def cdn_url(raw):
    if (not isinstance(raw, str) or len(raw) > 4096 or "\\" in raw
            or not raw.isascii() or any(ord(c) < 33 for c in raw)):
        raise ValueError("invalid URL")
    url = urlsplit(raw)
    if (url.scheme not in {"https", "http"} or url.netloc.lower() not in HOSTS
            or not url.path.startswith("/") or url.fragment):
        raise ValueError("not a public image")
    return url._replace(scheme="https").geturl()


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def download(raw):
    req = Request(cdn_url(raw), headers={"Accept": "image/jpeg,image/webp,image/png"})
    with build_opener(NoRedirect()).open(req, timeout=4) as resp:
        if resp.status != 200 or not resp.headers.get_content_type().startswith("image/"):
            raise ValueError("not an image")
        if int(resp.headers.get("Content-Length", "0")) > MAX_BYTES:
            raise ValueError("size")
        blob = resp.read(MAX_BYTES + 1)
        if len(blob) > MAX_BYTES:
            raise ValueError("size")
        return blob


def decode(blob, preview):
    with Image.open(io.BytesIO(blob), formats=("JPEG", "PNG", "WEBP", "GIF")) as img:
        if max(img.size) > 12000 or img.width * img.height > MAX_PIXELS:
            raise ValueError("dimensions")
        limit = (2048 if img.height > img.width * 2 else 1280) if preview else 960
        img.thumbnail((limit, limit), Image.Resampling.LANCZOS)
        img = ImageOps.exif_transpose(img).convert("RGB")
        img.info.clear()
        return img


def engine():
    import cv2
    from rapidocr_onnxruntime import RapidOCR

    cv2.setNumThreads(1)
    return RapidOCR(intra_op_num_threads=4 if os.name == "nt" else 1,
                    inter_op_num_threads=1, det_limit_type="max")


def chat_layout(img, rows):
    """Identify visible bubble sides, never real identities. Return None on weak evidence."""
    import cv2
    import numpy as np
    import re

    if img is None or len(rows) < 2 or len(rows) > 180:
        return None
    w, h = img.size
    if w < 180 or h < 120:
        return None
    lines = []
    for box, text, *_ in rows:
        points = np.asarray(box, dtype=float)
        if points.shape != (4, 2) or not np.isfinite(points).all():
            return None
        x, y = points.min(axis=0)
        right, bottom = points.max(axis=0)
        lines.append((float(x), float(y), float(right), float(bottom), str(text).strip()))
    rgb = np.asarray(img.convert("RGB"))
    border = np.concatenate((rgb[:, :4], rgb[:, -4:]), axis=1).reshape(-1, 3)
    background = np.median(border, axis=0).astype(np.int16)
    # Separate filled bubbles from empty margins. Text centre alone is misleading.
    mask = (np.max(np.abs(rgb.astype(np.int16) - background), axis=2) > 7).astype(np.uint8)
    kernel = np.ones((max(3, min(7, round(w / 150))),) * 2, np.uint8)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, kernel)
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if len(contours) > 1500:
        return None
    regions = []
    for contour in contours:
        x, y, width, height = cv2.boundingRect(contour)
        if (width < 0.044*w or height < 0.028*w or width > 0.86*w
                or height > 0.70*h or cv2.contourArea(contour) < width * height * .72):
            continue
        regions.append((x, y, x+width, y+height))
    if len(regions) > 110:
        return None
    groups = {}
    for i, (x, y, r, b, _) in enumerate(lines):
        fits = [rect for rect in regions if rect[0]-4 <= x and rect[2]+4 >= r
                and rect[1]-4 <= y and rect[3]+4 >= b and rect[3]-rect[1] >= 1.15*(b-y)]
        if len(fits) == 1:
            groups.setdefault(fits[0], []).append(i)
    bubbles = []
    for rect, members in groups.items():
        x, y, r, b = rect
        if min(x, w-r) > w*.23 or abs(x-(w-r)) < .08*w or r-x < .10*w:
            continue
        left = x < w-r
        # An avatar must be beside this bubble, not text on an adjacent row.
        avatars = []
        for ax, ay, ar, ab in regions:
            side = ar-ax
            gap = (x-ar) if left else (ax-r)
            if (0 <= gap <= .07*w and .045*w <= side <= .155*w
                    and .77*side <= ab-ay <= 1.26*side and abs(y-ay) < .48*side):
                avatars.append((ax,ay,ar,ab))
        if not avatars and r-x <= .155*w and .78 <= (r-x)/(b-y) <= 1.25:
            continue
        bubbles.append((rect, "左" if left else "右", members, bool(avatars)))
    bubbles.sort(key=lambda item: item[0][1])
    if len(bubbles) < 2:
        return None
    if any(a[0][3] > b[0][1] + 0.01*w for a, b in zip(bubbles, bubbles[1:])):
        return None  # Two columns, a table or unclear geometry.
    # Without avatars require repeated alternating, edge-aligned bubbles.
    sides = [side for _,side,_,_ in bubbles]
    if sum(row[3] for row in bubbles) < 2:
        edges = [rect[0] if side == "左" else w-rect[2] for rect,side,_,_ in bubbles]
        if (len(bubbles) < 3 or sum(a != b for a,b in zip(sides, sides[1:])) < 2
                or max(edges) > .20*w or max(edges)-min(edges) > .07*w):
            return None
    result, used = [], set()
    previous = None
    for (x,y,r,b), side, members, avatar in bubbles:
        used.update(members)
        members.sort(key=lambda i: (lines[i][1], lines[i][0]))
        value = " ".join(lines[i][4] for i in members)
        label = side + "侧"
        if previous and not avatar:
            px, pb, pr, ph, prior_side = previous
            aligned = abs((x-px) if side == "左" else (r-pr)) < .045*w
            # A short, aligned secondary card may be a citation. Never invent a speaker.
            if (side == prior_side and aligned and 0 <= y-pb < .045*w and b-y < .94*ph
                    and re.match(r"^[^：:\s]{1,20}[：:]\s*\S", value)):
                label += "·疑似引用"
        result.append((y, "〔" + label + "〕" + value))
        previous = (x,b,r,b-y,side)
    for i, (x,y,r,b,value) in enumerate(lines):
        if i not in used:
            # Preserve unassigned headers, timestamps and avatar text without guessing.
            result.append((y, "〔未归属〕" + value))
    return "\n".join(value for _,value in sorted(result))


def recognize(img, reader):
    rows, _ = reader(img, use_cls=False)
    rows = [row for row in rows or [] if row[2] >= 0.55 and str(row[1]).strip()]
    if len(rows) == 1 and len(str(rows[0][1]).strip()) == 1 and rows[0][2] < 0.80:
        return {"status": "blank", "text": ""}
    try:
        text = chat_layout(img, rows)
    except Exception:
        text = None
    text = text or "\n".join(str(row[1]).strip() for row in rows)
    if len(text) > MAX_TEXT:
        text = text[:MAX_TEXT] + "\n[单图文字已截断]"
    return {"status": "ok" if text else "blank", "text": text}


def jpeg(img):
    out = io.BytesIO()
    img.save(out, format="JPEG", quality=85)
    return {"status": "ok", "jpeg": base64.b64encode(out.getvalue()).decode("ascii")}


def emit(index, result):
    print(json.dumps({"index": index, **result}, ensure_ascii=True), flush=True)


def main():
    if sys.argv[1:] == ["--check"]:
        # Exercise the detector and recognizer on generated pixels without network I/O.
        import cv2
        import numpy as np
        canvas = np.full((140, 480, 3), 255, dtype=np.uint8)
        cv2.putText(canvas, "2026", (43, 105), cv2.FONT_HERSHEY_SIMPLEX,
                    3.2, (0, 0, 0), 6, cv2.LINE_AA)
        result = recognize(Image.fromarray(canvas), engine())
        if "2026" not in result.get("text", "").replace(" ", ""):
            raise RuntimeError("OCR smoke check failed")
        print("RapidOCR OK")
        return
    if sys.platform.startswith("linux"):
        os.nice(8)
    batch = json.loads(sys.stdin.buffer.readline(128 * 1024))
    preview = batch.get("preview") is True
    urls = batch["urls"][:4 if preview else 20]
    # Keep at most three downloads in flight, and decode one image at a time.
    with ThreadPoolExecutor(max_workers=3) as pool:
        pending = [pool.submit(download, url) for url in urls[:3]]
        reader = None if preview else engine()
        for index in range(len(urls)):
            task = pending.pop(0)
            if index + 3 < len(urls):
                pending.append(pool.submit(download, urls[index + 3]))
            try:
                img = decode(task.result(), preview)
            except Exception:
                result = {"status": "unavailable"}
            else:
                try:
                    result = jpeg(img) if preview else recognize(img, reader)
                except Exception:
                    result = {"status": "failed"}
                finally:
                    img.close()
            # A slow last image must not discard completed results.
            emit(index, result)


if __name__ == "__main__":
    main()
