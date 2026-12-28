import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {readerServer} from "./http.mjs";
import {viewImages} from "./view-mcp.mjs";
import {formatComments,fetchAllowedPage} from "./server.mjs";

test("page order is preserved without a 10 or 20 comment cap",()=>{
  const comments = Array.from({length:25},(_,i)=>({id:String(i),content:"entry-" + i}));
  const {text,coverage} = formatComments({comments:[...comments,comments[0]],commentCount:25});
  assert.equal(coverage.read,25);
  assert.equal(coverage.partial,false);
  assert.ok(text.indexOf("entry-23") < text.indexOf("entry-24"));
  assert.equal(formatComments({comments}).coverage.total,null);
  const clipped = formatComments({comments,commentCount:25},null,180);
  assert.equal(clipped.coverage.clipped,true);
  assert.match(clipped.text,/输出长度限制/);
});

test("page totals, root counts and partial replies are different",()=>{
  const comments = Array.from({length:5},(_,i)=>({
    id:"main"+i,subCommentCount:i<4?6:0,
    subComments:i<4?Array.from({length:3},(_,j)=>({id:i+"-"+j})):[]
  }));
  const info = formatComments({commentCountL1:"14",commentCount:"48",comments});
  assert.match(info.text,/17\/48 条（主评论 5\/14，回复 12）/);
  assert.equal(info.coverage.partialThreads,4);
  assert.equal(info.coverage.partial,true);
  assert.match(formatComments({comments:[]}).text,/未知/);
  assert.match(formatComments({comments:[]},0).text,/0\/0/);
});

test("no redirects outside the allowed sites",async()=>{
  let hits=0;
  await assert.rejects(fetchAllowedPage(new URL("https://xhslink.com/o/example"),async()=>{
    hits++;
    return new Response(null,{status:302,headers:{location:"https://example.org/"}})
  }),/不允许/);
  assert.equal(hits,1);
});

test("HTTP and MCP share a reader with authentication, limits and no browsing from other origins", async(t)=>{
  assert.throws(()=>readerServer("short"));
  const key = randomBytes(32).toString("hex");
  const server=readerServer(key,async args=>({
    content:[{type:"text",text:args.url}],structuredContent:{coverage:{read:1,total:2}}
  }));
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>server.close());
  const post = (path,body,more={},method="POST")=>fetch("http://127.0.0.1:" + server.address().port + path,{
    method, headers:{authorization:"Bearer "+key,"content-type":"application/json",...more},
    body:method==="POST" ? JSON.stringify(body) : undefined
  });
  const rpc = (method,params)=>post("/mcp",{jsonrpc:"2.0",id:1,method,params});
  assert.equal((await post("/health",null,{},"GET")).status,200);
  for(const path of ["/read","/mcp"]){
    assert.equal((await post(path,{}, {authorization:""})).status,401);
    assert.equal((await post(path,{}, {origin:"https://example.org"})).status,403);
    assert.equal((await post(path,{}, {},"GET")).status,405);
    assert.equal((await post(path,{}, {"content-type":"text/plain"})).status,415);
    assert.equal((await post(path,{long:"x".repeat(70000)})).status,413);
  }
  assert.equal((await post("/mcp",{jsonrpc:"2.0",method:"notifications/initialized"})).status,202);
  assert.equal((await post("/mcp",{},{"mcp-protocol-version":"bad"})).status,400);
  const [tool] = (await (await rpc("tools/list")).json()).result.tools;
  assert.equal(tool.name,"xhs_read");
  assert.equal(tool.inputSchema.properties.source.default,"note");
  assert.match(tool.description,/影响判断.*可以主动挑相关的图/);
  assert.equal((await (await rpc("tools/call",{name:"xhs_read",arguments:{url:"example"}})).json()).result.content[0].text,"example");
  assert.equal((await post("/read",{source:"post"})).status,400);
  assert.deepEqual(await (await post("/read",{url:"example"})).json(),{ok:true,text:"example",coverage:{read:1,total:2}});
});

test("optional private MCP link is off by default and cannot replace API authentication",async t=>{
  const key=randomBytes(32).toString("hex");
  const id=randomBytes(32).toString("hex");
  for (const bad of ["weak",key," ".repeat(64)]) assert.throws(()=>readerServer(key,undefined,bad));
  const path="/chatgpt/"+id+"/mcp";
  for (const mode of [undefined,id]) {
    const srv=readerServer(key,undefined,mode);
    await new Promise(resolve=>srv.listen(0,"127.0.0.1",resolve));
    t.after(()=>srv.close());
    const request=(route,headers={},method="POST")=>fetch("http://127.0.0.1:"+srv.address().port+route,{
      method,headers:{"content-type":"application/json",...headers},
      body:method==="POST"?JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list"}):undefined
    });
    const reply=await request(path);
    assert.equal(reply.status,mode?200:404);
    const data=await reply.text();
    assert(!data.includes(key) && !data.includes(id));
    if(mode) {
      assert.equal(JSON.parse(data).result.tools[0].name,"xhs_read");
      assert.equal((await request(path,{},"GET")).status,405);
      assert.equal((await request(path,{"mcp-protocol-version":"invalid"})).status,400);
      assert.equal((await request(path,{origin:"https://example.com"})).status,403);
    }
    for (const invalid of [path+"?test",path+"/",path.replace(id,key),path.replace("/mcp","/read")])
      assert.equal((await request(invalid)).status,404);
    for (const route of ["/mcp","/read"]) {
      assert.equal((await request(route)).status,401);
      assert.equal((await request(route,{authorization:"Bearer "+id})).status,401);
    }
  }
});

test("personal HTTP MCP returns OCR first and one selected image for post and reply",async t=>{
  const id=randomBytes(32).toString("hex");
  const url="https://xhslink.com/o/sample";
  const pic={url:"https://sns-webpic-qc.xhscdn.com/example"};
  const calls=[];
  const load=async value=>{
    assert.equal(value,url);
    return {state:{noteData:{data:{noteData:{imageList:[pic,pic]},
      commentData:{comments:[{id:"a",replies:[{id:"b",pictures:[pic]}]}]}}}}};
  };
  const render=async (jobs,{preview})=>{
    calls.push([jobs.length,preview]);
    return jobs.map(()=>preview?{jpeg:"/9j/2Q=="}:{text:"明天吃火锅",status:"ok",jpeg:"not-for-text"});
  };
  const server=readerServer(randomBytes(32).toString("hex"),args=>viewImages(args,load,render),id);
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>server.close());
  const rpc=async args=>{
    const response=await fetch("http://127.0.0.1:"+server.address().port+"/chatgpt/"+id+"/mcp",{
      method:"POST",headers:{"content-type":"application/json",accept:"application/json, text/event-stream"},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"xhs_read",arguments:args}})
    });
    assert.equal(response.status,200);
    return (await response.json()).result;
  };
  const normal=await rpc({url});
  if (process.env.XHS_MCP_STRUCTURED === "1") {
    assert.equal(normal.structuredContent.text,normal.content[0].text);
  } else {
    assert.equal(normal.structuredContent,undefined);
    assert.equal(normal._meta["xhs-reader/reading"].coverage.read,2);
    assert.equal(normal._meta["xhs-reader/reading"].imageCount,3);
  }
  assert.match(normal.content[0].text,/## 正文配图[\s\S]*## 评论区[\s\S]*↳ 1-1[\s\S]*评论配图 1/);
  assert.deepEqual(normal.content.map(v=>v.type),["text"]);
  assert.match(normal.content[0].text,/可以主动挑相关的图[\s\S]*明天吃火锅/);
  assert.doesNotMatch(JSON.stringify(normal),/not-for-text/);
  for (const [source,start,label] of [["post",2,/正文图 2/],["comments",1,/评论 1 回复 1 图 1/]]) {
    const image=await rpc({url,source,start});
    const compat=await rpc({url:url+"#xhs-"+source+"-"+start});
    assert.deepEqual(compat,image);
    assert.equal(image.content.filter(c=>c.type==="image"&&c.mimeType==="image/jpeg").length,1);
    assert.match(image.content[1].text,label);
  }
  for (const bad of [{url:url+"#xhs-post-2",source:"comments"},{url:url+"#xhs-comments-0"},
    {url:url+"#xhs-post-90000"},{url:"https://example.com/#xhs-post-1"}])
    assert.equal((await rpc(bad)).isError,true);
  assert.deepEqual(calls,[[3,false],[1,true],[1,true],[1,true],[1,true]]);
});
