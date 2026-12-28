import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./image_ocr.py", import.meta.url));
const python = fileURLToPath(new URL(
  process.platform === "win32" ? "./.venv-ocr/Scripts/python.exe" : "./.venv-ocr/bin/python",
  import.meta.url,
));
let busy = false;

function getUrl(pic) {
  const infos = Array.isArray(pic?.infoList) ? pic.infoList : [];
  const detail = infos.find((p) => p?.imageScene === "H5_DTL");
  return [pic?.originUrl, detail?.url, pic?.url, pic?.urlDefault, infos[0]?.url]
    .find((v) => typeof v === "string" && v.length > 0 && v.length <= 4096) || "";
}

export function addPictures(target, pictures, label) {
  if (!Array.isArray(pictures)) return;
  pictures.forEach((pic, i) => target.push({label: label + "图 " + (i + 1), url: getUrl(pic)}));
}

export async function runImages(jobs, {preview = false, timeout = process.platform === "win32" ? 34000 : 24000} = {}) {
  if (busy) return jobs.map(() => ({status: "busy"}));
  busy = true;
  try {
    return await new Promise((resolve) => {
      const env = {OMP_NUM_THREADS: "1", OPENBLAS_NUM_THREADS: "1", MKL_NUM_THREADS: "1"};
      for (const k of ["SYSTEMROOT", "PATH", "TEMP", "TMP", "TMPDIR"]) {
        if (process.env[k]) env[k] = process.env[k];
      }
      const child = spawn(python, ["-I", "-B", script], {
        env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
      });
      const output = new Map();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, timeout);
      const lines = createInterface({input: child.stdout, crlfDelay: Infinity});
      lines.on("line", (line) => {
        try {
          const row = JSON.parse(line);
          if (Number.isInteger(row.index) && jobs[row.index]) output.set(row.index, row);
        } catch { /* ignore library diagnostics, never echo them to the client */ }
      });
      child.stdin.on("error", () => {});
      child.on("error", () => {}); // close also runs when spawning failed
      child.once("close", () => {
        clearTimeout(timer);
        lines.close();
        resolve(jobs.map((_, i) => ({status: timedOut ? "timeout" : "failed", ...output.get(i)})));
      });
      child.stdin.end(JSON.stringify({preview, urls: jobs.map((p) => p.url)}) + "\n");
    });
  } finally {
    busy = false;
  }
}

const flags = {
  changed: "图片文字或顺序已变化，或续读位置超出范围，请重新核对原帖",
  busy: "识别器忙，请稍后重试",
  timeout: "识别超时",
  blank: "未识别到清晰文字",
  unavailable: "图片不可用或超出限制",
  failed: "图片识别失败",
};

export function formatOcrRows(jobs, results) {
  let count = 0;
  const parts = jobs.map((job, i) => {
    const row = results[i] || {};
    const value = row.status === "ok" && typeof row.text === "string" && row.text.trim();
    if (value) count++;
    const quoted = String(value || (row.status === "ok" ? flags.blank : flags[row.status]) || flags.failed)
      .split(/\r?\n/).map((line) => "│ " + line).join("\n");
    return "【" + job.label + "】\n" + quoted;
  });
  return {count, parts};
}
