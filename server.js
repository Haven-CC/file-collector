const express = require("express");
const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const { execFile } = require("child_process");

const app = express();
app.use(express.json({ limit: "10mb" }));

app.use(express.static(path.join(__dirname))); // Serve all files in root as static

app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(204).end();
  next();
});

const DEFAULT_EXTS = [
  ".jpg",
  ".jpeg",
  ".png",
  ".gif",
  ".webp",
  ".bmp",
  ".tif",
  ".tiff",
  ".heic",
  ".pdf",
  ".txt",
  ".md",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".ppt",
  ".pptx",
  ".zip",
  ".rar",
  ".7z",
  ".csv",
  ".json",
  ".xml",
  ".mp4",
  ".mov",
  ".mkv",
  ".avi",
  ".mp3",
  ".wav",
  ".flac"
];

function normalizeExts(exts) {
  const list = Array.isArray(exts) ? exts : DEFAULT_EXTS;
  const normalized = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().toLowerCase();
    if (!trimmed) continue;
    normalized.push(trimmed.startsWith(".") ? trimmed : `.${trimmed}`);
  }
  return Array.from(new Set(normalized));
}

async function ensureDirExists(dirPath) {
  await fsp.mkdir(dirPath, { recursive: true });
}

async function statDir(dirPath) {
  const st = await fsp.stat(dirPath);
  if (!st.isDirectory()) {
    const err = new Error("Not a directory");
    err.code = "ENOTDIR";
    throw err;
  }
  return st;
}

async function walkImages(sourceDir, exts) {
  const results = [];
  const errors = [];
  const byExt = {};

  const stack = [sourceDir];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(current, { withFileTypes: true });
    } catch (e) {
      errors.push({ path: current, error: String(e && e.message ? e.message : e) });
      continue;
    }

    for (const ent of entries) {
      const absPath = path.join(current, ent.name);
      if (ent.isDirectory()) {
        stack.push(absPath);
        continue;
      }
      if (!ent.isFile()) continue;
      const ext = path.extname(ent.name).toLowerCase();
      if (!exts.includes(ext)) continue;
      let st;
      try {
        st = await fsp.stat(absPath);
      } catch (e) {
        errors.push({ path: absPath, error: String(e && e.message ? e.message : e) });
        continue;
      }
      const relPath = path.relative(sourceDir, absPath);
      results.push({
        absPath,
        relPath,
        size: st.size,
        mtimeMs: st.mtimeMs,
        ext
      });
      byExt[ext] = (byExt[ext] || 0) + 1;
    }
  }

  return {
    images: results,
    errors,
    stats: {
      sourceDir,
      exts,
      matched: results.length,
      byExt
    }
  };
}

function sanitizeFilename(name) {
  return name.replace(/[<>:"|?*]/g, "_");
}

function buildPrefixPathName(relPath) {
  const normalized = relPath.replace(/[\\/]/g, "_");
  return sanitizeFilename(normalized);
}

async function fileExists(p) {
  try {
    await fsp.access(p, fs.constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function findAvailableDestPath(targetDir, desiredName) {
  const ext = path.extname(desiredName);
  const base = desiredName.slice(0, desiredName.length - ext.length);
  let candidate = path.join(targetDir, desiredName);
  if (!(await fileExists(candidate))) return candidate;
  for (let i = 1; i < 1000000; i++) {
    const next = path.join(targetDir, `${base}_${i}${ext}`);
    if (!(await fileExists(next))) return next;
  }
  const err = new Error("Too many name conflicts");
  err.code = "ENAMECONFLICT";
  throw err;
}

async function copyOrMoveFile(from, to, mode) {
  await ensureDirExists(path.dirname(to));
  if (mode === "move") {
    try {
      await fsp.rename(from, to);
      return;
    } catch (e) {
      if (e && e.code !== "EXDEV") throw e;
    }
    await fsp.copyFile(from, to);
    await fsp.unlink(from);
    return;
  }
  await fsp.copyFile(from, to);
}

function sendJson(res, status, payload) {
  res.status(status).json(payload);
}

function psSingleQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function normalizeDirPath(input) {
  if (typeof input !== "string") return "";
  let s = input.trim();
  if (
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
  ) {
    s = s.slice(1, -1);
  }
  if (process.platform === "win32") s = s.replace(/\//g, "\\");
  return path.normalize(s);
}

async function pickDirectoryWindows({ title, initialDir }) {
  const description = typeof title === "string" && title.trim() ? title.trim() : "请选择文件夹";
  const selectedPath = typeof initialDir === "string" && initialDir.trim() ? initialDir.trim() : "";

  const scriptParts = [
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "$OutputEncoding = [System.Text.Encoding]::UTF8",
    "Add-Type -AssemblyName System.Windows.Forms",
    "$dialog = New-Object System.Windows.Forms.OpenFileDialog",
    `$dialog.Title = ${psSingleQuote(description)}`,
    "$dialog.CheckFileExists = $false",
    "$dialog.CheckPathExists = $true",
    "$dialog.ValidateNames = $false",
    "$dialog.Multiselect = $false",
    "$dialog.RestoreDirectory = $true",
    "$dialog.FileName = '选择此文件夹'"
  ];

  if (selectedPath) {
    scriptParts.push(`$dialog.InitialDirectory = ${psSingleQuote(selectedPath)}`);
  }

  scriptParts.push(
    "$result = $dialog.ShowDialog()",
    "if ($result -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Write((Split-Path -Path $dialog.FileName -Parent)) }"
  );

  const script = scriptParts.join("; ");

  return await new Promise((resolve, reject) => {
    execFile(
      "powershell",
      ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-Command", script],
      { windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(String(stderr || err.message || err)));
        const out = String(stdout || "").trim();
        resolve(out || "");
      }
    );
  });
}

app.post("/api/pickDir", async (req, res) => {
  if (process.platform !== "win32") {
    return sendJson(res, 400, { ok: false, error: { code: "UNSUPPORTED", message: "仅支持 Windows 弹窗选择文件夹" } });
  }
  const title = req.body?.title;
  const initialDir = normalizeDirPath(req.body?.initialDir || "");
  try {
    const picked = await pickDirectoryWindows({ title, initialDir });
    if (!picked) return sendJson(res, 200, { ok: false, error: { code: "CANCELLED", message: "已取消选择" } });
    return sendJson(res, 200, { ok: true, data: { path: normalizeDirPath(picked) } });
  } catch (e) {
    return sendJson(res, 500, { ok: false, error: { code: "PICK_FAILED", message: String(e && e.message ? e.message : e) } });
  }
});

app.post("/api/scan", async (req, res) => {
  const sourceDir = normalizeDirPath(req.body?.sourceDir || "");
  const exts = normalizeExts(req.body?.exts);

  if (!sourceDir) return sendJson(res, 400, { ok: false, error: { code: "BAD_REQUEST", message: "sourceDir 不能为空" } });

  try {
    await statDir(sourceDir);
  } catch (e) {
    return sendJson(res, 400, {
      ok: false,
      error: { code: e.code || "INVALID_SOURCE_DIR", message: `sourceDir 无效: ${String(e && e.message ? e.message : e)}` }
    });
  }

  const scan = await walkImages(sourceDir, exts);
  return sendJson(res, 200, {
    ok: true,
    data: {
      sourceDir,
      exts,
      stats: scan.stats,
      images: scan.images,
      errors: scan.errors
    }
  });
});

app.post("/api/collect", async (req, res) => {
  const sourceDir = normalizeDirPath(req.body?.sourceDir || "");
  const targetDir = normalizeDirPath(req.body?.targetDir || "");
  const exts = normalizeExts(req.body?.exts);
  const mode = req.body?.mode === "move" ? "move" : "copy";
  const renameStrategy = req.body?.renameStrategy === "prefix_path" ? "prefix_path" : "prefix_path";
  const stream = String(req.query?.stream || "") === "1";

  if (!sourceDir || !targetDir) {
    return sendJson(res, 400, { ok: false, error: { code: "BAD_REQUEST", message: "sourceDir、targetDir 不能为空" } });
  }

  try {
    await statDir(sourceDir);
  } catch (e) {
    return sendJson(res, 400, {
      ok: false,
      error: { code: e.code || "INVALID_SOURCE_DIR", message: `sourceDir 无效: ${String(e && e.message ? e.message : e)}` }
    });
  }

  try {
    await ensureDirExists(targetDir);
    await statDir(targetDir);
  } catch (e) {
    return sendJson(res, 400, {
      ok: false,
      error: { code: e.code || "INVALID_TARGET_DIR", message: `targetDir 无效: ${String(e && e.message ? e.message : e)}` }
    });
  }

  const writeEvent = (evt) => {
    if (!stream) return;
    res.write(`${JSON.stringify(evt)}\n`);
  };

  if (stream) {
    res.status(200);
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
  }

  const scan = await walkImages(sourceDir, exts);
  const total = scan.images.length;

  const summary = {
    sourceDir,
    targetDir,
    mode,
    renameStrategy,
    exts,
    scanned: {
      matched: scan.images.length,
      errors: scan.errors
    },
    result: {
      total,
      successCount: 0,
      failCount: 0,
      failures: []
    }
  };

  writeEvent({ type: "start", data: summary });

  for (let i = 0; i < scan.images.length; i++) {
    const img = scan.images[i];
    const desiredName = buildPrefixPathName(img.relPath);
    let destPath;
    try {
      destPath = await findAvailableDestPath(targetDir, desiredName);
    } catch (e) {
      summary.result.failCount++;
      const fail = { from: img.absPath, relPath: img.relPath, error: String(e && e.message ? e.message : e) };
      summary.result.failures.push(fail);
      writeEvent({ type: "error", data: { index: i + 1, total, ...fail } });
      continue;
    }

    try {
      await copyOrMoveFile(img.absPath, destPath, mode);
      summary.result.successCount++;
      writeEvent({
        type: "progress",
        data: {
          index: i + 1,
          total,
          from: img.absPath,
          to: destPath,
          action: mode
        }
      });
    } catch (e) {
      summary.result.failCount++;
      const fail = { from: img.absPath, relPath: img.relPath, error: String(e && e.message ? e.message : e) };
      summary.result.failures.push(fail);
      writeEvent({ type: "error", data: { index: i + 1, total, ...fail } });
    }
  }

  writeEvent({ type: "done", data: summary });

  if (stream) return res.end();
  return sendJson(res, 200, { ok: true, data: summary });
});

const port = Number(process.env.PORT || 3000);
app.listen(port, () => {
  process.stdout.write(`Server listening on http://localhost:${port}\n`);
});
