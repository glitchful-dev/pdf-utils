"""Makes the encrypted fixtures with qpdf (through pikepdf), so the tests don't check our library against itself.

    pip install pikepdf reportlab pillow && python tests/fixtures/make.py
"""
import io, pathlib
import pikepdf
from PIL import Image, ImageDraw
from reportlab.pdfgen import canvas

here = pathlib.Path(__file__).parent
buf = io.BytesIO()
c = canvas.Canvas(buf, pagesize=(200, 200), invariant=1)
for n in (1, 2, 3):
    c.drawString(40, 100, f"Locked page {n}")
    c.showPage()
c.save()

E = pikepdf.Encryption
for name, encryption in {
    "rc4-40": E(user="secret", owner="owner", R=2, aes=False, metadata=False),
    "rc4-128": E(user="secret", owner="owner", R=3, aes=False, metadata=False),
    "aes-128": E(user="secret", owner="owner", R=4),
    "aes-256": E(user="sécret", owner="owner", R=6),
    "restricted": E(user="", owner="owner", R=6, allow=pikepdf.Permissions(extract=False)),
}.items():
    with pikepdf.open(io.BytesIO(buf.getvalue())) as pdf:
        pdf.save(here / f"{name}.pdf", encryption=encryption)

# A phone photo held upright: stored sideways (red ends up at the top), with orientation 6 and a GPS position.
photo = Image.new("RGB", (60, 40), "blue")
ImageDraw.Draw(photo).rectangle((0, 0, 19, 39), fill="red")
exif = Image.Exif()
exif[0x0112] = 6
exif[0x010F] = "SecretCamera"
exif.get_ifd(0x8825)[1] = "N"
photo.save(here / "phone.jpg", exif=exif, quality=95)
