import base64
import io
import unittest
from unittest.mock import patch

from PIL import Image
from image_ocr import (MAX_BYTES, NoRedirect, cdn_url, decode, download, jpeg,
                       recognize)


class GuardTests(unittest.TestCase):
    def test_only_explicit_https_cdn_with_clean_authority(self):
        for host in ("sns-webpic-qc.xhscdn.com", "sns-web-i10.rednotecdn.com"):
            self.assertEqual(cdn_url("http://" + host + "/a?x=1"),
                             "https://" + host + "/a?x=1")
        for value in (
            None, "https://127.0.0.1/test", "file:///etc/hosts",
            "http://sns-img-qc.xhscdn.com:444/image",
            "https://user@sns-img-qc.xhscdn.com/a",
            "https://sns-img-qc.xhscdn.com.example.com/a",
            "https://sns-img-qc.xhscdn.com\\@example.com/a",
            "https://sns-img-qc.xhscdn.com/a\nHeader",
            "data:image/png;base64,xx", "//example.com/a",
        ):
            with self.assertRaises(ValueError):
                cdn_url(value)
        self.assertIsNone(NoRedirect().redirect_request(None, None, 302, None, None, None))

    @patch("image_ocr.build_opener")
    def test_never_reads_oversize_or_html(self, opener):
        url = "https://sns-img-qc.xhscdn.com/a"
        resp = opener.return_value.open.return_value.__enter__.return_value
        resp.status = 200
        for ct, size in (("text/html", "150"), ("image/png", str(MAX_BYTES + 1))):
            resp.headers.get_content_type.return_value = ct
            resp.headers.get.return_value = size
            with self.assertRaises(ValueError):
                download(url)
            resp.read.assert_not_called()
        resp.headers.get.return_value = "0"
        resp.read.return_value = b"x" * (MAX_BYTES + 1)
        with self.assertRaises(ValueError):
            download(url)
        resp.read.assert_called_once_with(MAX_BYTES + 1)

    def test_dimensions_and_safe_preview(self):
        buf = io.BytesIO()
        Image.new("L", (12001, 1)).save(buf, format="PNG")
        with self.assertRaises(ValueError):
            decode(buf.getvalue(), True)
        buf = io.BytesIO()
        Image.new("RGB", (2000, 10)).save(buf, format="JPEG", comment=b"secret")
        image = decode(buf.getvalue(), True)
        self.assertEqual(image.width, 1280)
        result = base64.b64decode(jpeg(image)["jpeg"])
        self.assertTrue(result.startswith(b"\xff\xd8"))
        self.assertNotIn(b"secret", result)

    def test_bubbles_and_quote_use_geometry_not_the_text_center(self):
        from PIL import ImageDraw
        im = Image.new("RGB", (800, 950), "#eeeeee")
        pen = ImageDraw.Draw(im)
        for left, y in ((True, 110), (False, 260), (True, 530)):
            x = 120 if left else 285
            a = 30 if left else 690
            pen.rectangle((x, y, x+390, y+85), fill="white" if left else "#aaffcc")
            pen.rectangle((a, y, a+68, y+68), fill="#414973")
        pen.rectangle((291,355,675,414),fill="#dcdcdc")
        def line(x, y, text):
            return [[[x,y],[x+85,y],[x+85,y+28],[x,y+28]], text, .93]
        rows = [line(140,132,"明天？"), line(305,282,"好"), line(312,369,"甲：明天？"),
                line(140,550,"三点"), line(320,680,"时间不确定")]
        output = recognize(im, lambda *a, **k: (rows, None))["text"]
        self.assertIn("〔右侧〕好", output)
        self.assertIn("〔左侧〕三点", output)
        self.assertIn("〔右侧·疑似引用〕甲：明天？", output)
        self.assertIn("〔未归属〕时间不确定", output)

    def test_plain_document_and_uncertain_single_glyph(self):
        im = Image.new("RGB", (600, 1000), "white")
        box = [[10, 12], [130, 12], [130, 45], [10, 45]]
        rows = [[box, "Title", .97], [box, "Message", .92]]
        self.assertEqual(recognize(im, lambda *a, **k:(rows,None))["text"], "Title\nMessage")
        self.assertEqual(recognize(im, lambda *a, **k:([[box,"P",.66]],None))["status"], "blank")
        self.assertEqual(recognize(im, lambda *a, **k:([[box,"好",.98]],None))["text"], "好")

    def test_empty_and_long_results(self):
        self.assertEqual(recognize(None, lambda *a, **k: (None, None))["status"], "blank")
        rows = [[[], "guess", 0.3], [[], "好" * 2600, 0.99]]
        text = recognize(None, lambda *a, **k: (rows, None))["text"]
        self.assertNotIn("guess", text)
        self.assertEqual(text, "好" * 2600)
        rows[1][1] = "字" * 20001
        text = recognize(None, lambda *a, **k: (rows, None))["text"]
        self.assertEqual(text.splitlines()[0], "字" * 20000)
        self.assertIn("已截断", text)


if __name__ == "__main__":
    unittest.main()
