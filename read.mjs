import {viewImages} from "./view-mcp.mjs";
const url = process.argv[2];
const start = Number(process.argv[3] || "1");
if (!url) {
  console.error("请在命令后面加上带引号的小红书笔记链接。");
  process.exitCode = 1;
} else {
  const result = await viewImages({url,start});
  console.log(result.content.filter(c=>c.type==="text").map(c=>c.text).join("\n"));
  if (result.isError) process.exitCode = 1;
}
