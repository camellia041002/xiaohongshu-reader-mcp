import assert from "node:assert/strict";
import test from "node:test";
import { dispatch, viewImages } from "./view-mcp.mjs";

const url = "https://xhslink.com/o/example";
const pic = {url:"https://sns-webpic-qc.xhscdn.com/private"};
const reply = {id:"r",pictures:[pic]};
const root = {id:"m",pictures:[pic],replies:[reply,reply]};
const load = async () => ({state:{noteData:{data:{
  noteData:{imageList:[pic,pic,pic]}, commentData:{comments:[root,root],commentCount:9},
}}}});
const render = async (jobs, options) => {
  assert.equal(options.preview,true);
  return jobs.map(() => ({jpeg:"/9j/2Q=="}));
};

test("advertises exactly one read-only image tool and handles standard requests",async () => {
  const rpc = (method,params) => dispatch({id:8,jsonrpc:"2.0",method,params});
  const init = await rpc("initialize",{protocolVersion:"2025-03-26"});
  assert.equal(init.result.protocolVersion,"2025-03-26");
  const {tools} = (await rpc("tools/list")).result;
  assert.deepEqual(tools.map(t=>t.name),["xhs_read"]);
  assert.equal(tools[0].inputSchema.properties.source.default,"note");
  assert.match(tools[0].description,/影响判断.*可以主动挑相关的图/);
  assert.equal(tools[0].annotations.readOnlyHint,true);
  assert.equal((await rpc("tools/call",{name:"bad"})).error.code,-32602);
  assert.equal(await dispatch({jsonrpc:"2.0",method:"notifications/initialized"}),null);
});

test("images work without any text or OCR and no CDN URLs leak",async () => {
  const result = await viewImages({url,source:"post",count:2},load,render);
  assert.equal(result.isError,false);
  assert.deepEqual(result.content.map(b=>b.type),["text","text","image","text","image","text"]);
  assert.equal(result.content[2].mimeType,"image/jpeg");
  assert.match(result.content.at(-1).text,/另有 1 张/);
  assert.doesNotMatch(JSON.stringify(result),/xhscdn|private/);
});

test("comments and replies keep their own numbering, without invisible duplicates",async () => {
  const {content} = await viewImages({url,source:"comments",count:2},load,render);
  assert.match(content[0].text,/评论可能未显示完全/);
  assert.match(content[1].text,/评论 1 图 1/);
  assert.match(content[3].text,/评论 1 回复 1 图 1/);
  assert.equal(content.length,5);
  const out = await viewImages({url,source:"comments",start:3},load,render);
  assert.match(out.content[0].text,/超出/);
});

test("bad URLs, sources, optional properties and counts fail without fetching",async () => {
  let seen=0;
  for (const args of [{url:"https://example.org/"},{url,source:"private"},{url,start:0},
      {url,count:5},{url,count:1.5},{url,path:"/tmp"},{url:"https://user@xhslink.com/a"}]) {
    assert.equal((await viewImages(args,async()=>{seen++;})).isError,true);
  }
  assert.equal(seen,0);
});

test("mixed failures preserve good images and errors do not expose input",async () => {
  const mixed = await viewImages({url,source:"all",start:3,count:2},load,async()=>[{status:"timeout"},{jpeg:"ok"}]);
  assert.equal(mixed.isError,false);
  assert.match(mixed.content[1].text,/超时/);
  assert.match(mixed.content[2].text,/评论 1 图 1/);
  const failure = await viewImages({url},async()=>{throw new Error("private");});
  assert.equal(failure.isError,true);
  assert.doesNotMatch(JSON.stringify(failure),/private/);
});

test("bare link is text only, even for blank images or unexpected JPEG fields",async () => {
  let calls = 0;
  const combined = async (jobs, options) => {
    calls++;
    assert.equal(options.preview, false);
    assert.deepEqual(jobs.map(j=>j.label),["正文图 1","正文图 2","正文图 3"]);
    return [{jpeg:"a",status:"ok",text:"左边一句\n右边一句"}, {status:"unavailable"}, {jpeg:"b",status:"blank"}];
  };
  const reply = await viewImages({url, count:3},load,combined);
  assert.equal(calls,1);
  assert.deepEqual(reply.content.map(b=>b.type),["text"]);
  const lines=reply.content.map(b=>b.text||"").join("\n");
  assert.match(lines,/不代表真实身份/);
  assert.match(lines,/左边一句\n│ 右边一句/);
  assert.match(lines,/【正文图 2】\n│ 图片不可用/);
  assert.match(lines,/【正文图 3】\n│ 未识别到清晰文字/);
  assert.match(lines,/可见评论及回复配图 2 张/);
  assert.doesNotMatch(lines,/https:/);
});

test("explicit count lets six pictures be read as four plus two without repeating comments", async () => {
  const page=async()=>({state:{noteData:{data:{noteData:{title:"测试",imageList:Array(6).fill(pic)},commentData:{comments:[]}}}}});
  const render = async jobs => jobs.map(j=>({jpeg:j.label,status:"failed"}));
  const first=await viewImages({url,count:4},page,render);
  assert.deepEqual(first.content.map(b=>b.type),["text"]);
  assert.match(first.content[0].text,/正文图 4/);
  assert.match(first.content.at(-1).text,/start=5/);
  const last=await viewImages({url,start:5},page,render);
  assert.deepEqual(last.content.map(b=>b.type),["text"]);
  assert.match(last.content[0].text,/正文图 5[\s\S]+正文图 6/);
  assert.doesNotMatch(JSON.stringify(last),/评论已读|start=7/);
});

test("a note without body pictures reads comment OCR but never sends a comment screenshot", async () => {
  const page=async()=>({state:{noteData:{data:{noteData:{title:"无配图"},commentData:{comments:[root]}}}}});
  let calls=0;
  const reply=await viewImages({url},page,async(jobs,opts)=>{calls++;assert.equal(opts.preview,false);return jobs.map(()=>({text:"模拟评论",status:"ok"}));});
  assert.equal(calls,1);
  assert.match(reply.content[0].text,/评论 1 回复 1 图 1 · 评论配图 2/);
  assert.deepEqual(reply.content.map(v=>v.type),["text"]);
  assert.match(reply.content[0].text,/无配图/);
  assert.match(reply.content[0].text,/模拟评论/);
  assert.match(reply.content[0].text,/可见评论及回复配图 2 张/);
});

test("structured-first clients see the same text, replies, OCR and next page as content clients",async()=>{
  const page=async()=>({state:{noteData:{data:{
    noteData:{title:"看展计划",desc:"周六出发",imageList:Array(4).fill(pic)},
    commentData:{commentCount:2,comments:[{id:"a",content:"几点集合",replies:[
      {id:"b",content:"早上十点",pictures:[pic]}
    ]}]}
  }}}});
  const read=args=>viewImages(args,page,async(jobs,opts)=>{
    assert.equal(opts.preview,false);
    return jobs.map(()=>({status:"ok",text:"展馆正门",jpeg:"never-emit"}));
  });
  const call=async args=>(await dispatch({id:1,jsonrpc:"2.0",method:"tools/call",
    params:{name:"xhs_read",arguments:args}},read,{structured:true})).result;
  const first=await call({url,count:4});
  const next=await call({url,start:5});
  for(const r of [first,next]){
    assert.equal(r.isError,false);
    assert.equal(r.structuredContent.text,r.content[0].text);
    assert.deepEqual(r.content.map(c=>c.type),["text"]);
    assert.equal(r.structuredContent.imageCount,5);
    assert.equal(r.structuredContent.coverage.read,2);
    assert.doesNotMatch(JSON.stringify(r),/never-emit/);
  }
  assert.match(first.structuredContent.text,/看展计划[\s\S]*周六出发[\s\S]*展馆正门[\s\S]*几点集合[\s\S]*早上十点[\s\S]*start=5/);
  assert.equal(first.structuredContent.nextStart,5);
  assert.match(next.structuredContent.text,/评论配图 1[\s\S]*展馆正门/);
  assert.doesNotMatch(next.structuredContent.text,/周六出发|几点集合/);
  assert.equal(next.structuredContent.nextStart,undefined);
});

test("selecting a picture defaults to one JPEG with no OCR or repeated note",async () => {
  for (const source of ["post","comments"]) {
    const result=await viewImages({url,source,start:2},load,render);
    assert.equal(result.structuredContent,undefined);
    assert.equal(result.content.filter(b=>b.type==="image").length,1);
    assert.match(result.content[1].text,source==="post"?/正文图 2/:/评论 1 回复 1 图 1/);
    assert.doesNotMatch(JSON.stringify(result),/OCR|评论已读/);
  }
});

test("a single URL returns the original caption and code-switching without a translation pass",async()=>{
  const page=async()=>({state:{noteData:{data:{noteData:{desc:"我好开心",imageList:[pic]}}}}});
  const mixed="〔左侧〕周末去看展吗？\n〔右侧〕这个安排很 nice！\n〔左侧〕Nice to meet you.";
  const res=await viewImages({url},page,async(jobs,opts)=>{
    assert.equal(opts.preview,false);
    return [{status:"ok",text:mixed}];
  });
  assert.equal(res.content.length,1);
  assert.equal(res.content[0].type,"text");
  assert.match(res.content[0].text,/我好开心/);
  for(const line of mixed.split("\n")) assert.ok(res.content[0].text.includes(line));
  const meta=await dispatch({jsonrpc:"2.0",id:2,method:"tools/list"});
  assert.match(meta.result.tools[0].description,/保留原文.*对方提出要求时再翻译/);
});

test("default MCP gives models one Markdown block, statistics stay in metadata",async()=>{
  const read = args=>viewImages(args,load,async jobs=>jobs.map(()=>({status:"ok",text:"唯一的图文"})));
  const request = {id:1,jsonrpc:"2.0",method:"tools/call",params:{name:"xhs_read",arguments:{url,count:4}}};
  const first = (await dispatch(request,read,{structured:false})).result;
  assert.equal(first.structuredContent,undefined);
  assert.deepEqual(first.content.map(c=>c.type),["text"]);
  const stats = first._meta["xhs-reader/reading"];
  assert.equal(stats.coverage.read,2);
  assert.equal(stats.nextStart,5);
  assert.equal(stats.imageCount,5);
  assert.equal(stats.text,undefined);
  assert.match(first.content[0].text,/^# .*\n[\s\S]*## 正文\n[\s\S]*唯一的图文[\s\S]*## 评论区\n[\s\S]*start=5/);
  assert.doesNotMatch(first.content[0].text,/\\n|structuredContent/);
  request.params.arguments={url,start:5};
  const next=(await dispatch(request,read,{structured:false})).result;
  assert.equal(next._meta["xhs-reader/reading"].nextStart,undefined);
  assert.match(next.content[0].text,/评论 1 回复 1 图 1 · 评论配图 2/);
  assert.doesNotMatch(next.content[0].text,/## 正文|评论已读/);
});

test("Markdown ties body, comment and reply OCR to their own rows and marks authors by ID",async()=>{
  const author={userId:"owner-id",nickname:"同名"};
  const other={userId:"different-id",nickname:"同名"};
  const child={id:"reply",user:author,targetComment:{id:"root"},content:"回复原话",pictures:[pic]};
  const root={id:"root",user:other,content:"第一句\n第二句 nice！",pictures:[pic],subCommentCount:3,
    replies:[child,child,{id:"sibling",user:{nickname:"同名"},content:"补充"}]};
  const page=async()=>({state:{noteData:{data:{
    noteData:{title:"标题",desc:"正文原话\n## 评论区（引文）",user:author,imageList:[pic]},
    commentData:{commentCount:7,comments:[root,root,{id:"two",user:author,content:"第二楼"}]}
  }}}});
  const render=async()=>["封面字","主评配图字","回复图字"].map(text=>({status:"ok",text}));
  const text=(await viewImages({url},page,render)).content[0].text;
  const expected=["正文原话\n## 评论区（引文）","## 正文配图","封面字","## 评论区\n评论已读 4/7",
    "1. 同名: 第一句\n   第二句 nice！","评论配图 1","主评配图字","↳ 1-1 同名〔博主〕 → 同名: 回复原话",
    "评论配图 2","回复图字","↳ 1-2 同名: 补充","本楼回复已读 2/3","2. 同名〔博主〕: 第二楼"];
  let pos=-1;
  for (const value of expected) {
    const index=text.indexOf(value);
    assert.ok(index>pos, value);
    pos=index;
  }
  assert.equal(text.match(/〔博主〕/g).length,2);
  assert.equal(text.match(/评论已读/g).length,1);
  assert.doesNotMatch(text,/owner-id|different-id/);
  const partial=(await viewImages({url,count:2},page,render)).content[0].text;
  assert.match(partial,/回复原话\n +\[评论配图 2 本批未读\][\s\S]*start=3/);
  assert.doesNotMatch(partial,/回复图字/);
});

test("empty text, failed recognition and unread images remain distinct",async()=>{
  const res=await viewImages({url,count:2},load,async()=>[{status:"ok",text:" "},{status:"failed"}]);
  assert.match(res.content[0].text,/未识别到清晰文字[\s\S]+图片识别失败[\s\S]+另有 1 张本批未读/);
  assert.deepEqual(res.content.map(c=>c.type),["text"]);
});

test("numbering follows each page and the matching hint appears once with visible comments",async()=>{
  const tools=(await dispatch({id:2,jsonrpc:"2.0",method:"tools/list"})).result.tools;
  assert.match(tools[0].description,/评论顺序.*对方.*App.*昵称或原话.*对方提出要求时再翻译/);
  const a={id:"a",user:{nickname:"南风"},content:"去哪家？"};
  const b={id:"b",user:{nickname:"小禾"},content:"好消息！"};
  const read=async comments=>{
    const state={noteData:{data:{noteData:{desc:"周末"},commentData:{comments,commentCount:4}}}};
    return (await viewImages({url},async()=>({state}))).content[0].text;
  };
  const first=await read([a,b]);
  const other=await read([b,a]);
  assert.match(first,/1\. 南风: 去哪家？\n2\. 小禾: 好消息！/);
  assert.match(other,/1\. 小禾: 好消息！\n2\. 南风: 去哪家？/);
  for (const text of [first,other]) {
    assert.match(text,/评论已读 2\/4[^\n]*\n评论编号按本次读取顺序排列，可能和对方看到的不同。.*昵称或原话核对。\n1\./);
    assert.equal(text.match(/评论编号按本次读取顺序排列/g).length,1);
  }
  assert.doesNotMatch(await read([]),/评论编号按本次读取顺序排列/);
});

import {createSession} from "./illustrated.mjs";

function album(n, comments = 0) {
  const images = (kind, size) => Array.from({length:size}, (_,i) => ({url:pic.url + "/" + kind + i}));
  return {state:{noteData:{data:{
    noteData:{title:"图册",desc:"先读正文",imageList:images("p",n)},
    commentData:{comments:comments ? [{id:"a",content:"楼主",replies:[
      {id:"b",content:"接上",pictures:images("r",comments)}
    ]}] : []}
  }}}};
}
function sessionReader(load, render, clock) {
  const reader = createSession(load,render,clock);
  return args => viewImages(args,load,render,{reader});
}

test("ten pictures in one call, then long text only without fetching or running OCR again",async()=>{
  let pages=0, batches=0;
  const read=sessionReader(async address=>{
    pages++;
    assert.equal(address,url);
    return album(10,1);
  },async(jobs,{preview})=>{
    batches++;
    assert.equal(preview,false);
    assert.equal(jobs.length,11);
    return jobs.map((_,i)=>i===10 ? {status:"blank"} : {
      status:"ok",text:"🍎".repeat(500)+"第"+(i+1)+"张"+"茶".repeat(4997)+"最后一段",jpeg:"must-not-appear"
    });
  });
  const first=await read({url});
  const t=first.content[0].text;
  assert.equal(t.match(/🍎/gu).length,5000);
  assert.equal(t.match(/本图还有文字未展示/g).length,10);
  assert.match(t,/正文图 10[\s\S]*接上[\s\S]*评论配图 1[\s\S]*未识别到清晰文字/);
  assert.doesNotMatch(JSON.stringify(first),/must-not-appear|最后一段|第9张|�/);
  assert.equal(first.structuredContent.nextStart,undefined);
  const ninth=first.structuredContent.moreText[8];
  assert.equal(ninth.from,501);
  const next=await read({url:url+ninth.fragment});
  assert.match(next.content[0].text,/正文图 9】\n│ 第9张/);
  assert.doesNotMatch(next.content[0].text,/## 评论区|先读正文|🍎|最后一段/);
  const end=await read({url:url+next.structuredContent.moreText[0].fragment});
  assert.match(end.content[0].text,/最后一段$/);
  assert.equal(end.structuredContent.moreText,undefined);
  assert.deepEqual([pages,batches],[1,1]);
});

test("space shared fairly, comment photos keep labels and late body images are visible",async()=>{
  const read=sessionReader(async()=>album(18,4),async jobs=>jobs.map(()=>({status:"ok",text:"字".repeat(900)})));
  const first=await read({url});
  const t=first.content[0].text;
  assert.equal(t.match(/字{250}/g).length,20);
  assert.equal(first.structuredContent.nextStart,21);
  assert.match(t,/正文图 18[\s\S]*## 评论区[\s\S]*评论配图 2】[\s\S]*#ocr-start-21/);
  const more=await read({url:url+"#ocr-start-21"});
  assert.match(more.content[0].text,/评论配图 3】[\s\S]*评论配图 4】/);
  const last=await read({url:url+more.structuredContent.moreText.at(-1).fragment});
  assert.match(last.content[0].text,/评论 1 回复 1 图 4 · 评论配图 4】\n│ 字{400}$/);
  assert.doesNotMatch(last.content[0].text,/## 正文|## 评论区/);
});

test("small batches, interruption and blank results do not cause automatic previews",async()=>{
  const calls=[];
  const read=sessionReader(async()=>album(6),async(jobs,{preview})=>{
    calls.push([jobs.map(j=>j.label),preview]);
    return jobs.map((_,i)=>({status:calls.length===1 && i>=2 ? "timeout" : "blank"}));
  });
  const first=await read({url});
  assert.equal(first.structuredContent.nextStart,3);
  assert.match(first.content[0].text,/识别超时[\s\S]*#ocr-start-3/);
  await read({url:url+"#ocr-start-3"});
  const small=await read({url,count:1});
  assert.match(small.content[0].text,/start=2、count=1.*#ocr-start-2-1/);
  const second=await read({url:url+"#ocr-start-2-1"});
  assert.equal(second.structuredContent.nextStart,3);
  assert.deepEqual(calls.map(([jobs,p])=>[jobs[0],jobs.length,p]),[["正文图 1",6,false],["正文图 3",4,false]]);
});

test("repeat delays, refreshed comments, cache expiry and mismatched continuation",async()=>{
  let now=0, pages=0, batches=0;
  const read=sessionReader(async()=>{pages++;return album(1);},async()=>{
    batches++;
    return [{status:"ok",text:String(batches).repeat(700)}];
  },()=>now);
  const first=await read({url});
  const more=url+first.structuredContent.moreText[0].fragment;
  now=31000;
  await read({url:more});
  assert.deepEqual([pages,batches],[1,1]);
  await read({url});
  assert.deepEqual([pages,batches],[2,1]);
  now=400000;
  const stale=await read({url:more});
  assert.deepEqual([pages,batches],[3,2]);
  assert.match(stale.content[0].text,/顺序已变化/);
  assert.doesNotMatch(stale.content[0].text,/22222/);
});

test("fresh page and image quotas roll over independently and cached OCR remains free",async()=>{
  let now=0, pages=0, images=0;
  const read=sessionReader(async()=>{pages++;return album(1);},async(jobs,{preview})=>{
    images+=jobs.length;
    return [preview ? {jpeg:"ok"} : {status:"ok",text:"一"}];
  },()=>now);
  for(let i=0;i<12;i++) await read({url:url+i});
  const blocked=await read({url});
  assert.equal(blocked._meta["xhs-reader/retryAfter"],60);
  assert.equal(pages,12);
  for(let i=0;i<59;i++) await read({url:url+11,source:"post"});
  assert.equal((await read({url:url+11,source:"post"})).isError,true);
  assert.equal(images,60);
  assert.equal((await read({url:url+11})).isError,false);
  now=60000;
  assert.equal((await read({url,source:"post"})).isError,false);
  assert.deepEqual([pages,images],[13,61]);
});

test("invalid continuation fragments fail before network access",async()=>{
  let pages=0;
  for(const hash of ["#text-0-501","#text-1-0","#text-1-99-x","#ocr-start-90000","#ocr-start-3-0"]) {
    const r=await viewImages({url:url+hash},async()=>{pages++;return album(2);});
    assert.equal(r.isError,true);
  }
  assert.equal(pages,0);
});
