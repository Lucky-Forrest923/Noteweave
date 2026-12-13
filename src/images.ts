import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { convertOffice } from "./office.ts";

const nativeTypes: Record<string, string> = {
  ".jpg": "jpeg",
  ".jpeg": "jpeg",
  ".jfif": "jpeg",
  ".jpe": "jpeg",
  ".png": "png",
  ".webp": "webp",
};
const convertedTypes = new Set(
  "heic heif hif heics avif gif apng tif tiff bmp dib ico cur icns jp2 j2c j2k jxl dng cr2 cr3 nef arw raf orf rw2 srw pef psd psb tga exr hdr svg svgz pbm pgm ppm pnm pcx xcf"
    .split(" ")
    .map((ext) => "." + ext),
);
const metafiles = new Set([".emf", ".wmf"]);
const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const maxSide = 3072;
const nativeResizeThreshold = 2_000_000;
const nativeMaxSide = 2048;

function downscaleNativeImage(ext: string, bytes: Buffer): string | undefined {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "note-scale-"));
  try {
    const input = path.join(tmp, "source" + ext);
    const output = path.join(tmp, "scaled.jpg");
    fs.writeFileSync(input, bytes);
    const options = { timeout: 45000, stdio: "pipe" as const };
    if (process.platform === "darwin") {
      execFileSync(
        "/usr/bin/sips",
        [
          "-s",
          "format",
          "jpeg",
          "-s",
          "formatOptions",
          "82",
          "-Z",
          String(nativeMaxSide),
          input,
          "--out",
          output,
        ],
        options,
      );
    } else {
      execFileSync(
        "magick",
        [
          input + "[0]",
          "-auto-orient",
          "-resize",
          `${nativeMaxSide}x${nativeMaxSide}>`,
          "-quality",
          "82",
          output,
        ],
        options,
      );
    }
    const scaled = fs.readFileSync(output);
    if (scaled.length > 0 && scaled.length < bytes.length) {
      return "data:image/jpeg;base64," + scaled.toString("base64");
    }
  } catch {
    return undefined;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return undefined;
}

export function imageUrl(
  file: string,
  bytes: Buffer,
  knownImage = false,
): string | undefined {
  const ext = path.extname(file).toLowerCase();
  if (nativeTypes[ext]) {
    if (bytes.length > nativeResizeThreshold) {
      const scaled = downscaleNativeImage(ext, bytes);
      if (scaled) return scaled;
    }
    return (
      "data:image/" + nativeTypes[ext] + ";base64," + bytes.toString("base64")
    );
  }
  if (!convertedTypes.has(ext) && !metafiles.has(ext) && !knownImage)
    return undefined;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "note-image-"));
  try {
    // Use the previously read bytes so the preview and the archived source agree.
    const input = path.join(tmp, "source" + ext);
    fs.writeFileSync(input, bytes);
    let output = path.join(tmp, "preview.png");
    const options = { timeout: 45000, stdio: "pipe" as const };
    if (metafiles.has(ext)) {
      output = convertOffice(input, tmp, "png");
    } else {
      try {
        if (process.platform !== "darwin") throw Error("系统图片解码器不可用");
        const info = execFileSync(
          "/usr/bin/sips",
          ["-g", "pixelWidth", "-g", "pixelHeight", input],
          options,
        ).toString();
        const dimensions = [
          ...info.matchAll(/pixel(?:Width|Height):\s*(\d+)/g),
        ].map((m) => Number(m[1]));
        const resize =
          Math.max(...dimensions) > maxSide ? ["-Z", String(maxSide)] : [];
        execFileSync(
          "/usr/bin/sips",
          ["-s", "format", "png", ...resize, input, "--out", output],
          options,
        );
        if (!fs.readFileSync(output).subarray(0, 8).equals(pngHeader))
          throw Error("系统解码器没有生成 PNG 图像");
      } catch (systemError) {
        try {
          execFileSync(
            "magick",
            [
              input + "[0]",
              "-auto-orient",
              "-resize",
              maxSide + "x" + maxSide + ">",
              output,
            ],
            options,
          );
        } catch (fallbackError) {
          if (process.platform !== "darwin") throw fallbackError;
          throw systemError;
        }
      }
    }
    const preview = fs.readFileSync(output);
    if (!preview.subarray(0, 8).equals(pngHeader))
      throw Error("解码器没有生成 PNG 图像");
    return "data:image/png;base64," + preview.toString("base64");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw Error(
      "无法解码 " +
        path.basename(file) +
        "。" +
        (metafiles.has(ext)
          ? ""
          : "请检查文件或安装 ImageMagick 7 及对应编解码器。") +
        message.slice(0, 450),
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
