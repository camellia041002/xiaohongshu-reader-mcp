import {addPictures} from "./images.mjs";
const MAX_HTML_BYTES = 5 * 1024 * 1024;
const USER_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) " +
  "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const ALLOWED_HOSTS = new Set([
  "xhslink.com",
  "www.xhslink.com",
  "xhslink.cn",
  "www.xhslink.cn",
  "xiaohongshu.com",
  "www.xiaohongshu.com",
  "rednote.com",
  "www.rednote.com",
]);

function isAllowedHost(hostname) {
  return ALLOWED_HOSTS.has(hostname.toLowerCase());
}

function normalizeInputUrl(value) {
  if (typeof value !== "string") throw new Error("参数 url 必须是字符串");
  const match = value.replace(/https\\:/gi, "https:").match(/https:\/\/[^\s)\]}>]+/i);
  if (!match) throw new Error("没有找到有效的 HTTPS 小红书链接");
  const parsed = new URL(match[0]);
  if (parsed.port || parsed.username || parsed.password || !isAllowedHost(parsed.hostname)) {
    throw new Error("只允许读取小红书链接");
  }
  return parsed;
}

function extractInitialState(html) {
  const marker = "window.__INITIAL_STATE__";
  const markerIndex = html.indexOf(marker);
  if (markerIndex < 0) return null;
  const equalsIndex = html.indexOf("=", markerIndex + marker.length);
  const start = html.indexOf("{", equalsIndex + 1);
  if (equalsIndex < 0 || start < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < html.length; i += 1) {
    const char = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return html.slice(start, i + 1);
    }
  }
  return null;
}

function replaceUndefinedOutsideStrings(input) {
  let output = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];
    if (inString) {
      output += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      output += char;
    } else if (input.startsWith("undefined", i)) {
      output += "null";
      i += "undefined".length - 1;
    } else {
      output += char;
    }
  }
  return output;
}

async function fetchPageWithRetry(current, fetchImpl, signal) {
  const request = () => {
    return fetchImpl(current, {
      method: "GET",
      redirect: "manual",
      signal: signal,
      headers: {
        "user-agent": USER_AGENT,
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "accept-language": "zh-CN,zh;q=0.9,en;q=0.7",
        "cache-control": "no-cache",
      },
    });
  };
  try {
    const response = await request();
    if (![500, 502, 503, 504].includes(response.status)) return response;
    await response.body?.cancel?.();
  } catch (error) {
    if (signal.aborted || error.message !== "fetch failed") throw error;
  }
  await new Promise((resolve) => setTimeout(resolve, 350));
  signal.throwIfAborted();
  return request();
}

async function fetchAllowedPage(initialUrl, fetchImpl = fetch) {
  const signal = AbortSignal.timeout(25_000);
  let current = initialUrl;
  for (let redirects = 0; redirects <= 6; redirects += 1) {
    if (current.protocol !== "https:" || current.port || current.username || current.password || !isAllowedHost(current.hostname)) {
      throw new Error("小红书链接跳转到了不允许的站点");
    }
    const response = await fetchPageWithRetry(current, fetchImpl, signal);

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel?.();
      const location = response.headers.get("location");
      if (!location) throw new Error(`跳转响应缺少 Location（HTTP ${response.status}）`);
      current = new URL(location, current);
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel?.();
      throw new Error('请求小红书失败：HTTP ' + response.status);
    }
    const declaredLength = Number(response.headers.get("content-length") || "0");
    if (declaredLength > MAX_HTML_BYTES) {
      await response.body?.cancel?.();
      throw new Error("小红书页面超过大小限制");
    }
    let bytes = 0;
    const chunks = [];
    for await (const buf of response.body) {
      bytes += buf.byteLength;
      if (bytes > MAX_HTML_BYTES) throw new Error("小红书页面超过大小限制");
      chunks.push(buf);
    }
    return { html: Buffer.concat(chunks).toString("utf8"), finalUrl: current };
  }
  throw new Error("小红书链接跳转次数过多");
}

// Only data delivered with the public note is available without a signed-in page.
// Keep complete rows within a single output budget, including deeply replied threads.
const COMMENT_BUDGET = 32_000;

function countOf(value) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (!/^\d+$/.test(String(value))) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

function firstArray(...values) {
  return values.find((v) => Array.isArray(v) && v.length) || [];
}

function displayName(item) {
  const user = item?.user || item?.userInfo;
  return user?.nickName || user?.nickname || "匿名";
}

function commentDate(value) {
  const stamp = countOf(value);
  if (!stamp) return "";
  const date = new Date(stamp < 1e11 ? stamp * 1000 : stamp);
  if (Number.isNaN(date.valueOf())) return "";
  return date.toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai", month: "numeric", day: "numeric",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
}

function accountId(user) {
  const id = user?.userId ?? user?.user_id ?? user?.id;
  return typeof id === "string" || Number.isSafeInteger(id) ? String(id).trim() : "";
}

function commentLine(item, number, names, authorId) {
  const isReply = number.includes("-");
  const likes = countOf(item.likeViewCount ?? item.likeCount);
  const date = commentDate(item.time ?? item.createTime);
  const target = item.targetComment;
  const parentName = names.get(target?.id) || target?.user?.nickName || target?.user?.nickname;
  const to = isReply && parentName ? " → " + parentName : "";
  const author = authorId && accountId(item.user ?? item.userInfo) === authorId ? "〔博主〕" : "";
  const hasImage = Array.isArray(item.pictures) && item.pictures.length;
  const message = String(item.content || (hasImage ? "[图片评论]" : "[无文字]"))
    .replace(/\r?\n/g, isReply ? "\n      " : "\n   ");
  const suffix = [likes ? likes + "赞" : "", date].filter(Boolean).join(" · ");
  const prefix = isReply ? "   ↳ " + number + " " : number + ". ";
  return prefix + displayName(item) + author + to + ": " + message + (suffix ? " (" + suffix + ")" : "") + "\n";
}

function formatComments(data, noteTotal, budget = COMMENT_BUDGET, pictures = [], authorId = "") {
  const roots = firstArray(data, data?.comments, data?.list);
  const total = countOf(data?.commentCount) ?? countOf(noteTotal);
  const rootTotal = countOf(data?.commentCountL1);
  const seen = new Set();
  let threads = 0, replies = 0, partialThreads = 0;
  let used = 0, clipped = false;
  // Bind images to the accepted row, never to substrings of untrusted text.
  const rows = [];
  function append(line, item, label, indent) {
    const first = pictures.length;
    addPictures(pictures, item.pictures, label);
    rows.push({line, first, end:pictures.length, indent});
    used += line.length;
    if (item.id) seen.add(item.id);
  }
  const isNew = (item) => item && typeof item === "object" && (!item.id || !seen.has(item.id));
  for (const root of roots) {
    if (!isNew(root)) continue;
    const children = firstArray(root.subComments, root.sub_comments, root.replies);
    const expected = countOf(root.subCommentCount ?? root.sub_comment_count);
    const names = new Map();
    if (root.id) names.set(root.id, displayName(root));
    const rootLabel = "评论 " + (threads + 1) + " ";
    const header = commentLine(root, String(threads + 1), names, authorId);
    // Reserve room for a per-thread count before deciding how many whole replies fit.
    if (used + header.length + 64 > budget) { clipped = true; break; }
    threads++;
    append(header, root, rootLabel, "   ");
    let shown = 0;
    for (const child of children) {
      if (!isNew(child)) continue;
      const childLabel = rootLabel + "回复 " + (shown + 1) + " ";
      const line = commentLine(child, threads + "-" + (shown + 1), names, authorId);
      if (used + line.length + 64 > budget) { clipped = true; break; }
      if (child.id) names.set(child.id, displayName(child));
      shown++;
      replies++;
      append(line, child, childLabel, "      ");
    }
    if (clipped || (expected !== null && shown < expected) || root.subCommentHasMore === true) {
      partialThreads++;
      const line = "   … 本楼回复已读 " + shown + "/" + (expected ?? "未知") + " 条，仍有未显示回复。\n";
      rows.push({line, first:0, end:0});
      used += line.length;
    }
    if (clipped) break;
  }
  const read = threads + replies;
  const more = data?.hasMore === true || data?.has_more === true ||
    (rootTotal !== null && threads < rootTotal) || (total !== null && read < total);
  const partial = more || partialThreads > 0 || clipped;
  const coverage = { read, total, threads, rootTotal, replies, partialThreads, clipped, partial };
  const rootCount = rootTotal === null ? threads : threads + "/" + rootTotal;
  let summary = "评论已读 " + read + "/" + (total ?? "未知") + " 条（主评论 " + rootCount + "，回复 " + replies + "）";
  if (partial) {
    summary += "，仅部分可见。";
    if (clipped) summary += "已达到输出长度限制。";
    if (partialThreads) summary += "有 " + partialThreads + " 个楼层的回复未读全。";
  } else if (total === null || read !== total) {
    summary += "，无法确定是否已读全。";
  }
  function render(ocr) {
    let text = "## 评论区\n" + summary + "\n";
    if (threads) text += "评论编号按本次读取顺序排列，可能和对方看到的不同。聊到具体评论时，可以用昵称或原话核对。\n";
    for (const {line, first, end, indent} of rows) {
      text += line;
      if (!ocr) continue;
      for (let i = first; i < end; i++) {
        const part = ocr.get(pictures[i]);
        if (!part) {
          const range = (i + 1) + (end > i + 1 ? "–" + end : "");
          text += indent + "[评论配图 " + range + " 本批未读]\n";
          break;
        }
        text += indent + part.replaceAll("\n", "\n" + indent) + "\n";
      }
    }
    return text;
  }
  return {text:render(), coverage, render};
}

function getNote(state) {
  let note = state?.noteData?.data?.noteData;
  if (!note && state?.note?.noteDetailMap) {
    const firstKey = Object.keys(state.note.noteDetailMap)[0];
    note = firstKey ? state.note.noteDetailMap[firstKey]?.note : null;
  }
  if (!note) throw new Error("页面中没有找到笔记数据");

  return note;
}

function formatNote(state, pictures = {body: [], comments: []}, supplement = false) {
  const note = getNote(state);
  const title = note.title || "(无标题)";
  const desc = note.desc || "";
  const noteType = note.type || "unknown";
  const user = note.user?.nickName || note.user?.nickname || "作者昵称未显示";
  const time = note.time
    ? new Date(note.time).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })
    : "";
  const likes = note.interactInfo?.likedCount ?? note.interactInfo?.niceCount ?? "0";
  const collects = note.interactInfo?.collectedCount ?? "0";
  const imageList = Array.isArray(note.imageList) ? note.imageList : [];

  let commentData = state?.noteData?.data?.commentData;
  if (!commentData && state?.note?.noteDetailMap) {
    const firstKey = Object.keys(state.note.noteDetailMap)[0];
    commentData = firstKey ? state.note.noteDetailMap[firstKey]?.comments : null;
  }

  addPictures(pictures.body, imageList, noteType === "video" ? "视频封面" : "正文");
  const comments = formatComments(commentData, note.interactInfo?.commentCount, COMMENT_BUDGET,
    pictures.comments, accountId(note.user ?? note.userInfo));
  let heading = "# " + title + "\n" + user;
  if (time) heading += " · " + time;
  heading += "\n点赞 " + likes + " · 收藏 " + collects;
  if (noteType === "video") heading += " · 视频帖（仅返回文字与封面信息）";
  heading += "\n\n## 正文\n" + (desc || "（无正文文字）");

  function render(ocr, info = "") {
    const sections = supplement ? [] : [heading];
    if (info) sections.push(info);
    if (!supplement && imageList.length) {
      const label = noteType === "video" ? "视频封面" : "正文配图";
      const lines = ["## " + label + "（" + imageList.length + " 张）"];
      if (ocr) {
        for (let i = 0; i < pictures.body.length; i++) {
          const part = ocr.get(pictures.body[i]);
          if (!part) {
            lines.push("[另有 " + (pictures.body.length - i) + " 张本批未读]");
            break;
          }
          lines.push(part);
        }
      }
      sections.push(lines.join("\n\n"));
    }
    sections.push(comments.render(ocr));
    return sections.join("\n\n").trimEnd();
  }
  return {text:render(), noteId:note.noteId || "", title, coverage:comments.coverage, render};
}


async function loadPage(value) {
  const initialUrl = normalizeInputUrl(value);
  initialUrl.hash = "";
  const { html } = await fetchAllowedPage(initialUrl);
  const rawState = extractInitialState(html);
  if (!rawState) {
    const looksLikeLogin = /\/login\?|登录后|login-container/i.test(html);
    throw new Error(
      looksLikeLogin
        ? "小红书返回了登录或验证页面，请在原帖查看"
        : "小红书页面中没有找到 INITIAL_STATE",
    );
  }
  const state = JSON.parse(replaceUndefinedOutsideStrings(rawState));
  return {state};
}


export {formatNote, formatComments, fetchAllowedPage, loadPage, normalizeInputUrl};
