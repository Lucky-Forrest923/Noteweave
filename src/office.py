"""Extract text and source coordinates from Office Open XML packages."""
import json, posixpath, sys, zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

def read(file, image_dir, images):
    with zipfile.ZipFile(file) as z:
        if sum(i.file_size for i in z.infolist()) > 160_000_000:
            raise ValueError("Office 文件解压后过大")
        def xml(name):
            return ET.fromstring(z.read(name))
        def children(node, tag):
            return node.findall(".//{*}" + tag)
        def text(node):
            return "".join(t.text or "" for t in children(node,"t"))
        def related(base):
            folder, name = posixpath.split(base)
            root=xml(posixpath.join(folder,"_rels",name+".rels"))
            return {r.get("Id"):posixpath.normpath(posixpath.join(folder,r.get("Target",""))).lstrip("/") for r in root if r.get("TargetMode")!="External"}
        def target(row,links):
            return links[next(v for k,v in row.attrib.items() if k.endswith("}id"))]
        if "word/document.xml" in z.namelist():
            for p in children(xml("word/document.xml"),"p"):
                yield text(p)
        elif "ppt/presentation.xml" in z.namelist():
            base="ppt/presentation.xml"
            links=related(base)
            for i,row in enumerate(children(xml(base),"sldId"),1):
                slide=target(row,links)
                yield "【幻灯片 %d】"%i
                content=xml(slide)
                for p in children(content,"p"):
                    yield text(p)
                try:
                    slide_links=related(slide)
                except KeyError:
                    slide_links={}
                for n, blip in enumerate(children(content, "blip"), 1):
                    embed=next((v for k,v in blip.attrib.items() if k.endswith("}embed")),None)
                    if embed not in slide_links:
                        continue
                    if len(images) >= 48:
                        raise ValueError("PowerPoint 内嵌图片超过 48 张，请分段上传")
                    media=slide_links[embed]
                    name=str(len(images))+posixpath.splitext(media)[1].lower()
                    (image_dir / name).write_bytes(z.read(media))
                    images.append(dict(slide=i, number=n, name=name))
                notes=next((v for v in slide_links.values() if "/notesSlides/" in v),None)
                if notes:
                    yield "【讲者备注】"
                    for p in children(xml(notes),"p"): yield text(p)
        else:
            base="xl/workbook.xml"
            links=related(base)
            strings=[text(n) for n in children(xml("xl/sharedStrings.xml"),"si")] if "xl/sharedStrings.xml" in z.namelist() else []
            for sheet in children(xml(base),"sheet"):
                yield "【工作表 "+sheet.get("name","")+"】"
                for row in children(xml(target(sheet,links)),"row"):
                    values=[]
                    for c in row.findall("{*}c"):
                        v=c.findtext("{*}v","")
                        if c.get("t")=="s" and v: v=strings[int(v)]
                        if c.get("t")=="inlineStr": v=text(c)
                        formula=c.findtext("{*}f")
                        if formula: v="="+formula+(" → "+v if v else "")
                        if v: values.append(c.get("r","")+" "+v)
                    if values: yield " | ".join(values)

if __name__=="__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    images=[]
    try:
        text="\n".join(line for line in read(sys.argv[1], Path(sys.argv[2]), images) if line.strip())
        print(json.dumps(dict(text=text, images=images), ensure_ascii=False))
    except ValueError as error:
        sys.exit(str(error))
