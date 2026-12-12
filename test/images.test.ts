import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { ingest } from "../src/model.ts";

test(
  "独立 EMF、WMF 和 PPTX 内嵌 EMF 都转换为真实 PNG",
  { skip: !process.env.NOTE_TEST_OFFICE },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-emf-test-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    execFileSync(
      process.env.NOTE_PYTHON ||
        (process.platform === "win32" ? "python" : "python3"),
      [
        "-I",
        "-c",
        `
import struct, zipfile
from pathlib import Path
emf = (struct.pack('<II8iIIIIHHIII4i', 1, 108, 0, 0, 120, 80, 0, 0, 3175, 2117,
                   0x464d4520, 0x10000, 152, 3, 1, 0, 0, 0, 0, 1200, 800, 320, 213)
       + struct.pack('<II4i', 43, 24, 10, 10, 110, 70)
       + struct.pack('<IIIII', 14, 20, 0, 0, 20))
Path('shape.EMF').write_bytes(emf)
placeable = struct.pack('<IHhhhhHI', 0x9ac6cdd7, 0, 0, 0, 120, 80, 96, 0)
checksum = 0
for word in struct.unpack('<10H', placeable):
    checksum ^= word
wmf = (placeable + struct.pack('<H', checksum)
       + struct.pack('<HHHIHIH', 1, 9, 0x300, 19, 0, 7, 0)
       + struct.pack('<IH4h', 7, 0x041b, 70, 110, 10, 10)
       + struct.pack('<IH', 3, 0))
Path('shape.wmf').write_bytes(wmf)
with zipfile.ZipFile('slides.pptx', 'w') as deck:
    deck.writestr('ppt/presentation.xml', '<p xmlns:r="urn:r"><sldId r:id="a"/></p>')
    deck.writestr('ppt/_rels/presentation.xml.rels', '<rels><rel Id="a" Target="slides/slide1.xml"/></rels>')
    deck.writestr('ppt/slides/slide1.xml', '<s xmlns:r="urn:r"><blip r:embed="b"/></s>')
    deck.writestr('ppt/slides/_rels/slide1.xml.rels', '<rels><rel Id="b" Target="../media/image.emf"/></rels>')
    deck.writestr('ppt/media/image.emf', emf)
`,
      ],
      { cwd: root },
    );
    for (const name of ["shape.EMF", "shape.wmf", "slides.pptx"]) {
      const { rel, parts } = await ingest(root, path.join(root, name));
      const image = parts.find((part) => part.type === "image_url");
      assert.ok(
        image && image.image_url.url.startsWith("data:image/png;base64,"),
      );
      const png = Buffer.from(image.image_url.url.split(",")[1], "base64");
      assert.equal(png.toString("ascii", 1, 4), "PNG");
      assert.ok(png.readUInt32BE(16) > 100);
      assert.deepEqual(
        fs.readFileSync(path.join(root, rel)),
        fs.readFileSync(path.join(root, name)),
      );
    }
  },
);

test(
  "HEIC 原件归档；聊天收到有效的原尺寸 PNG，损坏的文件不会入库",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-heic-test-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const file = fileURLToPath(
      new URL("./fixtures/card.HEIC", import.meta.url),
    );
    const { rel, parts } = await ingest(root, file);
    assert.deepEqual(
      fs.readFileSync(path.join(root, rel)),
      fs.readFileSync(file),
    );
    const image = parts.find((p) => p.type === "image_url");
    assert.ok(
      image && image.image_url.url.startsWith("data:image/png;base64,"),
    );
    const data = Buffer.from(image.image_url.url.split(",")[1], "base64");
    assert.equal(data.toString("ascii", 1, 4), "PNG");
    assert.deepEqual([data.readUInt32BE(16), data.readUInt32BE(20)], [128, 96]);
    const invalid = path.join(root, "broken.heic");
    fs.writeFileSync(invalid, "invalid");
    await assert.rejects(ingest(root, invalid), /无法解码/);
    assert.equal(fs.readdirSync(path.join(root, "note-sources")).length, 1);
  },
);
