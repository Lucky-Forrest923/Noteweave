import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export function convertOffice(file: string, directory: string, format: string) {
  const executable =
    process.env.NOTE_SOFFICE ||
    [
      "/Applications/LibreOffice.app/Contents/MacOS/soffice",
      ...[process.env.ProgramFiles, process.env["ProgramFiles(x86)"]]
        .filter((dir): dir is string => Boolean(dir))
        .map((dir) => path.join(dir, "LibreOffice", "program", "soffice.com")),
      path.join(
        os.homedir(),
        ".cache/codex-runtimes/codex-primary-runtime/dependencies/bin/override/soffice",
      ),
    ].find((entry) => fs.existsSync(entry)) ||
    "soffice";
  try {
    execFileSync(
      executable,
      [
        "-env:UserInstallation=" +
          pathToFileURL(path.join(directory, "profile")).href,
        "--headless",
        "--convert-to",
        format,
        "--outdir",
        directory,
        path.resolve(file),
      ],
      { stdio: "pipe", timeout: 120000 },
    );
    const output = path.join(
      directory,
      path.basename(file, path.extname(file)) + "." + format.split(":")[0],
    );
    if (!fs.existsSync(output)) throw Error("未生成转换文件");
    return output;
  } catch (error) {
    throw Error(
      "LibreOffice 转换失败。请确认已安装 LibreOffice，或通过 NOTE_SOFFICE 指定其路径。",
      { cause: error },
    );
  }
}
