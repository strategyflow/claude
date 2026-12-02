import { JOBS, WATCH, type Wired } from "./wiring.ts";

/** What the dashboard shows: every agent, what waits on the user, and the latest messages. */
export function state(w: Wired) {
  const schedules = (name: string) =>
    JOBS.filter((j) => j.agent === name).map((j) => `${j.days} ${String(j.h).padStart(2, "0")}:${String(j.m).padStart(2, "0")}`);
  const agents = Object.entries(w.agents).map(([name, a]) => {
    const runs = a.read.runs({ limit: 200 });
    const last = runs.at(-1) ?? null;
    const watch = (WATCH as Record<string, number>)[name];
    return {
      name,
      description: w.descriptions[name] ?? "",
      mode: watch ? `Always on · checks every ${watch >= 60_000 ? `${watch / 60_000} min` : `${watch / 1000}s`}` : `Timed · ${schedules(name).join(", ")} UK`,
      running: last !== null && last.endedAt === null,
      lastRun: last ? { at: last.endedAt ?? last.startedAt, ok: last.error === null, end: last.end, error: last.error } : null,
      pending: a.read.pending().map((p) => ({ callId: p.callId, kind: p.kind, tool: p.tool, args: p.args, requestedAt: p.requestedAt })),
    };
  });
  const messages = w.host
    .messages()
    .slice(-60)
    .reverse()
    .map((m) => ({ id: m.id, agent: m.agent, kind: m.kind, body: m.body, at: m.createdAt, callId: m.callId }));
  return { serving: w.host.serving(), skipped: w.skipped, agents, messages };
}

const json = (v: unknown, status = 200) => Response.json(v, { status, headers: { "cache-control": "no-store" } });

/** The dashboard on 127.0.0.1 only. Changes need a custom header and a local Host, so other sites can't drive it. */
export function serveDashboard(w: Wired, port: number) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    async fetch(req) {
      const url = new URL(req.url);
      const host = (req.headers.get("host") ?? "").replace(/:\d+$/, "");
      if (host !== "127.0.0.1" && host !== "localhost") return new Response("Forbidden", { status: 403 });
      if (req.method === "GET" && url.pathname === "/") return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });
      if (req.method === "GET" && url.pathname === "/api/state") return json(state(w));
      if (req.method !== "POST" || req.headers.get("x-agents") !== "1") return new Response("Not found", { status: 404 });
      let body: Record<string, unknown>;
      try {
        body = (await req.json()) as Record<string, unknown>;
      } catch {
        return json({ error: "Bad request" }, 400);
      }
      const agent = typeof body.agent === "string" ? w.agents[body.agent] : undefined;
      try {
        if (url.pathname === "/api/run") {
          if (!agent) return json({ error: "No such agent" }, 404);
          agent.append({ source: "user_message", dedupeKey: crypto.randomUUID(), payload: { job: `${agent.name}:manual`, note: "Run now, requested by the user from the dashboard." }, trusted: true });
          return json({ ok: true });
        }
        if (url.pathname === "/api/send") {
          const text = typeof body.text === "string" ? body.text.trim() : "";
          if (!agent || !text) return json({ error: "Pick an agent and write an instruction" }, 400);
          agent.append({ source: "user_message", dedupeKey: crypto.randomUUID(), payload: { text }, trusted: true });
          return json({ ok: true });
        }
        if (url.pathname === "/api/answer") {
          const callId = String(body.callId ?? "");
          const verdict = body.verdict === "approve" ? "approve" : body.verdict === "deny" ? "deny" : null;
          const owner = Object.values(w.agents).find((a) => a.read.pending().some((p) => p.callId === callId));
          if (!owner || !verdict) return json({ error: "Nothing is waiting on that any more" }, 404);
          const text = typeof body.text === "string" && body.text.trim() ? body.text.trim() : undefined;
          owner.answer(callId as never, { verdict, ...(text ? { text } : {}), via: "dashboard" });
          return json({ ok: true });
        }
      } catch (e) {
        return json({ error: e instanceof Error ? e.message : String(e) }, 500);
      }
      return new Response("Not found", { status: 404 });
    },
  });
}

const PAGE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Your agents</title>
<link href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@100..112,400..800&display=swap" rel="stylesheet">
<style>
:root{color-scheme:light dark;--bg:light-dark(#fff,#0e0e0e);--ink:light-dark(#111,#f2f2f2);--mute:light-dark(#646464,#9d9d9d);--rule:light-dark(#d9d9d9,#2c2c2c);--panel:light-dark(#f4f4f4,#181818);--red:#e4002b;--ok:light-dark(#137a3f,#4cc27f)}
*{box-sizing:border-box;min-width:0}html,body{margin:0}
body{background:var(--bg);color:var(--ink);font:16px/1.55 Archivo,system-ui,sans-serif;overflow-x:clip}
.band{padding:clamp(20px,3vw,40px) max(5vw,16px)}.wrap{max-width:1240px;margin:0 auto}
header{border-top:10px solid var(--ink)}
h1{font-stretch:112%;font-weight:800;font-size:clamp(32px,5vw,46px);line-height:1.05;letter-spacing:-.02em;margin:0}
h2{font-stretch:112%;font-weight:800;font-size:22px;margin:0 0 10px}
#st{color:var(--mute);font-size:14px;margin-top:8px;display:flex;gap:8px;align-items:center}#st i{width:9px;height:9px;border-radius:50%;background:var(--mute)}#st.on i{background:var(--ok)}#st.off i{background:var(--red)}
.cols{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:40px}
.sec{border-top:3px solid var(--ink);padding-top:12px;margin-bottom:28px}
.ag{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 16px;padding:14px 0;border-bottom:1px solid var(--rule)}
.ag b{font-size:18px}.ag .d{color:var(--mute);font-size:14px}.ag .acts{display:flex;gap:8px;align-items:start;flex-wrap:wrap}
.pill{font-size:13px;font-weight:600;border:1px solid var(--ink);padding:1px 7px;border-radius:2px;margin-left:6px}.pill.r{border-color:var(--red);color:var(--red)}.pill.g{border-color:var(--ok);color:var(--ok)}
button{font:600 15px Archivo,sans-serif;min-height:44px;padding:0 14px;border:2px solid var(--ink);background:var(--bg);color:var(--ink);border-radius:2px;cursor:pointer}
button.pri{background:var(--ink);color:var(--bg)}button.red{border-color:var(--red);color:var(--red)}button:hover{background:var(--panel)}button.pri:hover{opacity:.85}
button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:3px solid var(--red);outline-offset:2px}
input,select,textarea{font:16px Archivo,sans-serif;color:var(--ink);background:var(--bg);border:1.5px solid var(--mute);border-radius:2px;padding:10px 12px;width:100%}
.ask{background:var(--panel);border-left:6px solid var(--red);padding:14px;margin:10px 0;display:grid;gap:8px}
.ask code{font-size:14px;overflow-wrap:anywhere;white-space:pre-wrap}
.msg{padding:14px 0;border-bottom:1px solid var(--rule)}.msg .h{font-size:14px;color:var(--mute)}.msg .b{white-space:pre-wrap;margin-top:4px;overflow-wrap:anywhere}
.send{display:grid;grid-template-columns:10rem minmax(0,1fr) auto;gap:8px}
.note{font-size:14px;color:var(--mute)}.err{color:var(--red)}
@media(max-width:860px){.cols{grid-template-columns:minmax(0,1fr)}.send{grid-template-columns:minmax(0,1fr)}}
</style></head><body>
<header class="band"><div class="wrap"><h1>Your agents</h1><div id="st"><i></i><span>Loading…</span></div></div></header>
<main class="band" style="padding-top:0"><div class="wrap cols">
<div>
<div class="sec"><h2>Waiting for you</h2><div id="asks"><p class="note">Nothing needs your OK.</p></div></div>
<div class="sec"><h2>Agents</h2><div id="agents"></div><p class="note" id="skipped"></p></div>
<div class="sec"><h2>Tell an agent something</h2><form id="sendf" class="send"><select id="sa" aria-label="Agent"></select><input id="st2" placeholder="Look at issue 7 next" aria-label="Instruction"><button class="pri">Send</button></form><p class="note" id="sendmsg"></p></div>
</div>
<div class="sec"><h2>Messages</h2><div id="msgs"><p class="note">No messages yet.</p></div></div>
</div></main>
<script>
{
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const when=t=>new Date(t).toLocaleString('en-GB',{timeZone:'Europe/London',weekday:'short',hour:'2-digit',minute:'2-digit'});
const post=(p,b)=>fetch(p,{method:'POST',headers:{'content-type':'application/json','x-agents':'1'},body:JSON.stringify(b)}).then(async r=>{const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||r.status);return j});
let names=[];
async function load(){
  let s;try{s=await (await fetch('/api/state')).json()}catch(e){$('st').className='off';$('st').lastChild.textContent='The app has stopped. Start it again with bun start.';return}
  $('st').className=s.serving?'on':'off';$('st').lastChild.textContent=s.serving?'Running since '+when(s.serving.since)+' · refreshes every 5 seconds':'Not running';
  const asks=s.agents.flatMap(a=>a.pending.map(p=>({...p,agent:a.name})));
  $('asks').innerHTML=asks.length?asks.map(p=>'<div class="ask"><div><b>'+esc(p.agent)+'</b> wants to use <b>'+esc(p.tool)+'</b> · '+esc(when(p.requestedAt))+'</div><code>'+esc(JSON.stringify(p.args,null,1))+'</code><input placeholder="Reason (optional, sent with Deny)" data-why="'+esc(p.callId)+'"><div style="display:flex;gap:8px;flex-wrap:wrap"><button class="pri" data-ans="approve" data-id="'+esc(p.callId)+'">Approve</button><button class="red" data-ans="deny" data-id="'+esc(p.callId)+'">Deny</button></div></div>').join(''):'<p class="note">Nothing needs your OK.</p>';
  $('agents').innerHTML=s.agents.map(a=>'<div class="ag"><div><b>'+esc(a.name)+'</b>'+(a.running?'<span class="pill g">Working</span>':'')+(a.pending.length?'<span class="pill r">Needs you</span>':'')+(a.lastRun&&!a.lastRun.ok?'<span class="pill r">Last run failed</span>':'')+'<div>'+esc(a.description)+'</div><div class="d">'+esc(a.mode)+' · last run '+(a.lastRun?esc(when(a.lastRun.at)):'not yet')+'</div>'+(a.lastRun&&a.lastRun.error?'<div class="d err">'+esc(String(a.lastRun.error).slice(0,200))+'</div>':'')+'</div><div class="acts"><button data-run="'+esc(a.name)+'">Run now</button></div></div>').join('');
  $('skipped').textContent=s.skipped.length?'Not set up: '+s.skipped.join(' · '):'';
  const n=s.agents.map(a=>a.name);if(n.join()!==names.join()){names=n;$('sa').innerHTML=n.map(x=>'<option>'+esc(x)+'</option>').join('')}
  $('msgs').innerHTML=s.messages.length?s.messages.map(m=>'<div class="msg"><div class="h">'+esc(when(m.at))+' · '+esc(m.agent)+(m.kind==='approval_request'?' · asks for approval':'')+'</div><div class="b">'+esc(m.body)+'</div></div>').join(''):'<p class="note">No messages yet.</p>';
}
document.addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;
  try{
    if(b.dataset.run){b.disabled=true;await post('/api/run',{agent:b.dataset.run});b.textContent='Started'}
    else if(b.dataset.ans){b.disabled=true;const why=document.querySelector('[data-why="'+CSS.escape(b.dataset.id)+'"]');await post('/api/answer',{callId:b.dataset.id,verdict:b.dataset.ans,text:why?why.value:''})}
    else return;
    setTimeout(load,600);
  }catch(err){b.disabled=false;b.textContent='Didn\\u2019t work: '+err.message}});
$('sendf').addEventListener('submit',async e=>{e.preventDefault();const t=$('st2').value.trim();if(!t){$('sendmsg').textContent='Write an instruction first.';$('sendmsg').className='note err';return}
  try{await post('/api/send',{agent:$('sa').value,text:t});$('st2').value='';$('sendmsg').className='note';$('sendmsg').textContent='Sent to '+$('sa').value+'.';setTimeout(load,600)}catch(err){$('sendmsg').className='note err';$('sendmsg').textContent='Didn\\u2019t send: '+err.message}});
load();setInterval(load,5000);
}
</script></body></html>`;
