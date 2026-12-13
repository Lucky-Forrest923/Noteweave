"""Extract text and source coordinates from Office Open XML packages."""
import hashlib, json, posixpath, sys, zipfile
from pathlib import Path
from xml.etree import ElementTree as ET


def extract(file, image_dir):
    with zipfile.ZipFile(file) as z:
        if sum(i.file_size for i in z.infolist()) > 500_000_000:
            raise ValueError("Office 文件解压后过大")

        def xml(name):
            return ET.fromstring(z.read(name))

        def children(node, tag):
            return node.findall(".//{*}" + tag)

        def text(node):
            return "".join(t.text or "" for t in children(node, "t"))

        def related(base):
            folder, name = posixpath.split(base)
            root = xml(posixpath.join(folder, "_rels", name + ".rels"))
            return {
                r.get("Id"): posixpath.normpath(
                    posixpath.join(folder, r.get("Target", ""))
                ).lstrip("/")
                for r in root
                if r.get("TargetMode") != "External"
            }

        def target(row, links):
            return links[next(v for k, v in row.attrib.items() if k.endswith("}id"))]

        if "word/document.xml" in z.namelist():
            lines = [text(p) for p in children(xml("word/document.xml"), "p")]
            return dict(
                kind="other",
                text="\n".join(line for line in lines if line.strip()),
                images=[],
            )
        elif "ppt/presentation.xml" in z.namelist():
            base = "ppt/presentation.xml"
            links = related(base)
            slides = []
            for i, row in enumerate(children(xml(base), "sldId"), 1):
                slide = target(row, links)
                content = xml(slide)
                slide_lines = [
                    line for line in (text(p) for p in children(content, "p")) if line.strip()
                ]
                try:
                    slide_links = related(slide)
                except KeyError:
                    slide_links = {}
                slide_images = []
                for n, blip in enumerate(children(content, "blip"), 1):
                    embed = next(
                        (v for k, v in blip.attrib.items() if k.endswith("}embed")),
                        None,
                    )
                    if embed not in slide_links:
                        continue
                    media = slide_links[embed]
                    data = z.read(media)
                    h = hashlib.sha256(data).hexdigest()
                    ext = posixpath.splitext(media)[1].lower()
                    name = h[:16] + ext
                    out = image_dir / name
                    if not out.exists():
                        out.write_bytes(data)
                    slide_images.append(
                        dict(
                            number=n,
                            name=name,
                            hash=h,
                            size=len(data),
                            ext=ext,
                        )
                    )
                notes_path = next(
                    (v for v in slide_links.values() if "/notesSlides/" in v),
                    None,
                )
                notes_lines = []
                if notes_path:
                    notes_lines = [
                        line
                        for line in (text(p) for p in children(xml(notes_path), "p"))
                        if line.strip()
                    ]
                slides.append(
                    dict(
                        slide=i,
                        text="\n".join(slide_lines),
                        notes="\n".join(notes_lines),
                        images=slide_images,
                    )
                )
            return dict(
                kind="pptx",
                totalSlides=len(slides),
                slides=slides,
                text="",
                images=[],
            )
        else:
            base = "xl/workbook.xml"
            links = related(base)
            strings = (
                [text(n) for n in children(xml("xl/sharedStrings.xml"), "si")]
                if "xl/sharedStrings.xml" in z.namelist()
                else []
            )
            lines = []
            for sheet in children(xml(base), "sheet"):
                lines.append("【工作表 " + sheet.get("name", "") + "】")
                for row in children(xml(target(sheet, links)), "row"):
                    values = []
                    for c in row.findall("{*}c"):
                        v = c.findtext("{*}v", "")
                        if c.get("t") == "s" and v:
                            v = strings[int(v)]
                        if c.get("t") == "inlineStr":
                            v = text(c)
                        formula = c.findtext("{*}f")
                        if formula:
                            v = "=" + formula + (" → " + v if v else "")
                        if v:
                            values.append(c.get("r", "") + " " + v)
                    if values:
                        lines.append(" | ".join(values))
            return dict(
                kind="other",
                text="\n".join(line for line in lines if line.strip()),
                images=[],
            )


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        result = extract(sys.argv[1], Path(sys.argv[2]))
        print(json.dumps(result, ensure_ascii=False))
    except ValueError as error:
        sys.exit(str(error))
