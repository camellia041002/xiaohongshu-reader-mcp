// Stateless Streamable HTTP (JSON responses). No session store, browser CORS or SSE.
import {createServer} from "node:http";
import {timingSafeEqual} from "node:crypto";
import {pathToFileURL} from "node:url";
import {dispatch, viewImages} from "./view-mcp.mjs";

const LIMIT = 64 * 1024;
function send(res, code, value, headers = {}) {
  res.writeHead(code, {"content-type":"application/json; charset=utf-8",
    "cache-control":"no-store", "x-content-type-options":"nosniff", ...headers});
  res.end(value === undefined ? undefined : JSON.stringify(value));
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > LIMIT) throw new RangeError();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function readerServer(key, read = viewImages, chatgptId = "") {
  if (!/^[a-zA-Z0-9._~-]{32,128}$/.test(key ?? "")) {
    throw new Error("请先设置随机 XHS_API_KEY（32 至 128 位）。推荐运行 sh deploy.sh 自动生成。");
  }
  const expected = Buffer.from("Bearer " + key);
  // An opt-in, independently revocable capability for personal MCP clients
  // without custom headers. Never accept the API key in a URL.
  if (chatgptId !== "" && (typeof chatgptId !== "string" ||
      !/^[a-f0-9]{64}$/.test(chatgptId) || chatgptId === key)) {
    throw new Error("ChatGPT 私人链接需要单独生成的 64 位十六进制随机值。");
  }
  const privatePath = chatgptId ? Buffer.from("/chatgpt/" + chatgptId + "/mcp") : null;
  let running = false;
  const server = createServer({maxHeaderSize:8192,requestTimeout:20000,headersTimeout:10000},async(req,res)=>{
    try {
      const {method, url, headers} = req;
      if (headers.origin != null) return send(res,403,{error:"此端点仅供后端或本地客户端访问。"});
      if (method === "GET" && url === "/health") return send(res,200,{ok:true});
      const personal = !!privatePath && Buffer.byteLength(url) === privatePath.length &&
        timingSafeEqual(Buffer.from(url),privatePath);
      if (!personal && url !== "/mcp" && url !== "/read") return send(res,404,{error:"Use /mcp or /read"});
      const token = Buffer.from(headers.authorization ?? "");
      if (!personal && (token.length !== expected.length || !timingSafeEqual(token,expected))) {
        return send(res,401,{error:"缺少或错误的访问密钥。"},{"www-authenticate":'Bearer realm="reader"'});
      }
      if (method !== "POST") return send(res,405,undefined,{allow:"POST"});
      if (url !== "/read" && headers["mcp-protocol-version"] &&
          !["2025-11-25","2025-06-18","2025-03-26","2024-11-05"].includes(headers["mcp-protocol-version"])) {
        return send(res,400,{error:"Unsupported MCP protocol version"});
      }
      if (headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
        return send(res,415,{error:"Use application/json"});
      if (Number(headers["content-length"]) > LIMIT) return send(res,413,{error:"Body too large"});
      let body;
      try {
        body = await readBody(req);
      } catch (e) {
        return send(res,e instanceof RangeError ? 413 : 400,
          {jsonrpc:"2.0",id:null,error:{code:-32700,message:"Invalid or oversized JSON"}});
      }
      const isRead = url === "/read" || body?.method === "tools/call";
      if (isRead && running) return send(res,429,{error:"识别器忙，请稍后重试。"},{"retry-after":"5"});
      if (isRead) running = true;
      try {
        if (url === "/read") {
          if (!body || typeof body !== "object" || Array.isArray(body) ||
              Object.keys(body).some(k=>!["url","start","count"].includes(k)))
            return send(res,400,{ok:false,error:"请只传 url、start 和 count。"});
          const result = await read(body);
          const text = result.content[0].text;
          const retry = result._meta?.["xhs-reader/retryAfter"];
          if (retry) return send(res,429,{ok:false,error:text},{"retry-after":String(retry)});
          return result.isError ? send(res,400,{ok:false,error:text}) :
            send(res,200,{ok:true,text,...result.structuredContent});
        }
        const reply = await dispatch(body,read,{urlHint:personal});
        return reply ? send(res,200,reply) : send(res,202);
      } finally {
        if (isRead) running = false;
      }
    } catch {
      if (!res.headersSent) send(res,500,{error:"服务处理失败，请运行 node setup.mjs --check。"});
      else res.destroy();
    }
  });
  server.setTimeout(65000);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const host = process.env.XHS_HOST || "127.0.0.1";
    const port = Number(process.env.XHS_PORT || 8787);
    const server = readerServer(process.env.XHS_API_KEY,viewImages,process.env.XHS_CHATGPT_LINK_ID);
    server.on("error",e=>{console.error("启动失败，请检查监听地址和端口。",e.code);process.exitCode=1;});
    server.listen(port,host,()=>console.log("Reader ready on port " + server.address().port));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
