import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {existsSync, readFileSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const win = process.platform === "win32";
const venv = join(root, ".venv-ocr");
const py = join(venv, win ? "Scripts/python.exe" : "bin/python");
const wheel = "vendor/rapidocr_onnxruntime-1.4.4-py3-none-any.whl";
const digest = "971d7d5f223a7a808662229df1ef69893809d8457d834e6373d3854bc1782cbf";
process.chdir(root);

function run(cmd, args, hint, options = {}) {
  const r = spawnSync(cmd, args, {stdio:"inherit", windowsHide:true, ...options});
  if (r.status !== 0) throw new Error(hint);
  return r.stdout;
}

function findPython() {
  const choices = win ? [["py","-3.12"],["python3.12"],["python"]] :
    [["python3.12"],["python3"],["python"]];
  if (process.env.XHS_PYTHON) choices.unshift([process.env.XHS_PYTHON]);
  for (const [cmd,...args] of choices) {
    const check = spawnSync(cmd,[...args,"-c","import sys; sys.exit(0 if sys.version_info[:2]==(3,12) and sys.maxsize>2**32 else 1)"],
      {stdio:"ignore", timeout:8000, windowsHide:true});
    if (check.status === 0) return [cmd,...args];
  }
  throw new Error("请安装 64 位 Python 3.12 并加入 PATH，或用 XHS_PYTHON 指定解释器。");
}

try {
  if (Number(process.versions.node.split(".")[0]) < 22) throw new Error("需要 Node.js 22 以上。");
  if (!existsSync(wheel) || createHash("sha256").update(readFileSync(wheel)).digest("hex") !== digest)
    throw new Error("OCR 模型包缺失或校验失败，请重新下载完整压缩包。");
  console.log("1/3  内置 OCR 包校验通过");
  if (!process.argv.includes("--check")) {
    if (!existsSync(py)) {
      const [cmd,...args] = findPython();
      run(cmd,[...args,"-m","venv",venv],"创建环境失败，请检查目录权限和 Python venv 组件。");
    }
    run(py,["-c","import sys; assert sys.version_info[:2]==(3,12) and sys.maxsize>2**32"],"请用 Python 3.12 x64 在新目录重新安装。");
    const pip = ["-m","pip","install","--disable-pip-version-check","--only-binary=:all:","--no-input"];
    run(py,[...pip,"-r","requirements.txt"],"运行库安装失败，请检查网络、PyPI 访问与系统架构，恢复后重试。");
    run(py,[...pip,"--no-index","--no-deps","--force-reinstall",wheel],"随包 OCR 安装失败，请检查磁盘空间。");
  }
  console.log("2/3  正在用内置模型离线识别测试文字");
  run(py,["-I","-B","image_ocr.py","--check"],"OCR 自检失败。请核对运行库，Windows 还需要 VC++ 运行库 x64。");
  const script = join(root, "view-mcp.mjs");
  const input = [{method:"initialize",params:{protocolVersion:"2025-06-18"}},{method:"tools/list"}]
    .map((q,i)=>JSON.stringify({jsonrpc:"2.0",id:i,...q})+"\n").join("");
  const stdout = run(process.execPath,[script],"MCP 进程启动失败。",{stdio:"pipe",input,encoding:"utf8",timeout:10000});
  const replies = stdout.trim().split(/\r?\n/).map(line=>JSON.parse(line));
  if (!replies[0]?.result?.capabilities?.tools || replies[1]?.result?.tools?.[0]?.name !== "xhs_read")
    throw new Error("MCP 工具列表异常。");
  console.log("3/3  MCP 自检通过，工具名 xhs_read");
  if (!process.argv.includes("--check") && !process.argv.includes("--container")) {
    const config = {mcpServers:{"xiaohongshu-reader":{command:process.execPath,args:[script]}}};
    const body = JSON.stringify(config,null,2);
    writeFileSync("mcp.local.json",body+"\n");
    console.log("把 mcp.local.json 中的配置合并到客户端。保留已有工具，移动目录后需重新生成。");
    console.log(body);
  }
} catch (e) {
  console.error("安装或检查失败 | " + e.message);
  process.exitCode = 1;
}
