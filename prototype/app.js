const panel = document.getElementById("panel");
const status = document.getElementById("status");
const syncButton = document.getElementById("sync-state");
const storageKey = "talkwell-practice-v1";
const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[ch]);
const svg = name => '<svg class="ico" aria-hidden="true"><use href="#'+name+'"/></svg>';
const btn = (label, action, style="", value="", disabled=false) => '<button type="button" class="tw-button '+style+'" data-action="'+action+'" data-value="'+esc(value)+'"'+(disabled?' disabled':'')+'>'+esc(label)+'</button>';
const primary = (label,action,value="") => btn(label,action,"tw-primary tw-full",value);
const back = label => '<button type="button" class="tw-back" data-action="back">'+svg("back")+esc(label)+'</button>';
const head = (title,sub="") => '<div class="tw-page-head"><h1>'+esc(title)+'</h1>'+(sub?'<p>'+esc(sub)+'</p>':'')+'</div>';
const fold = (label,body) => '<details class="tw-details"><summary>'+esc(label)+'<span aria-hidden="true">⌄</span></summary><div>'+body+'</div></details>';
const quote = value => '<blockquote class="tw-quote">'+esc(value)+'</blockquote>';
const row = (name,sub,action,value="",mark="chat") => '<button type="button" class="tw-row" data-action="'+action+'" data-value="'+esc(value)+'"><span class="tw-row-icon">'+svg(mark)+'</span><span><span class="tw-row-title">'+esc(name)+'</span><span class="tw-row-description">'+esc(sub)+'</span></span>'+svg("next")+'</button>';
const field = (name,label,value="",required=false) => '<label class="tw-field">'+esc(label)+'<textarea name="'+name+'" rows="2" maxlength="2500"'+(required?' required':'')+'>'+esc(value)+'</textarea></label>';
const option = (value,label,selected) => '<option value="'+esc(value)+'"'+(String(selected)===String(value)?' selected':'')+'>'+esc(label)+'</option>';
const submitBtn = label => '<button class="tw-button tw-primary tw-full" type="submit">'+esc(label)+'</button>';
const otter = '<span class="tw-otter" aria-hidden="true"></span>';
const relations = ["伴侣","家人","朋友","工作","其他"];
const uid = () => crypto.randomUUID();
const date = t => new Intl.DateTimeFormat("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",timeZone:"Asia/Shanghai"}).format(t);
const empty = {chats:[], records:[], choices:{}, scores:{}, order:[0,1], nav:{page:"today",tab:"today"}};
let state;
try {state = {...empty,...JSON.parse(sessionStorage.getItem(storageKey))};} catch {state={...empty};}
let data, presets, methods, workspace;
let syncState="";
const personalScenes=new Map(), savedSayings=new Map();
function readLegacyLibrary() {
  return new Promise((resolve,reject)=>{
    if(!window.indexedDB) {resolve({});return;}
    const open=indexedDB.open("talkwell-library");
    open.onupgradeneeded=()=>{open.transaction.abort();resolve({});};
    open.onerror=()=>reject(open.error);
    open.onblocked=()=>reject(Error("本机资料库正在升级。"));
    open.onsuccess=()=>{
      const db=open.result, result={};
      const stores=[["scenes","scene"],["examples","example"]].filter(([name])=>db.objectStoreNames.contains(name));
      if(!stores.length) {db.close();resolve(result);return;}
      const tx=db.transaction(stores.map(([name])=>name));
      for(const [name,kind] of stores) {
        const request=tx.objectStore(name).getAll();
        request.onsuccess=()=>{
          for(const item of request.result) result[kind+"/"+item.id]={...item,version:String(item.version)};
        };
      }
      tx.oncomplete=()=>{db.close();resolve(result);};
      tx.onabort=()=>{db.close();reject(tx.error);};
    };
  });
}
const conversationUi=({draft="",returnTo})=>({draft,returnTo});
function durableState() {
  const items={};
  for(const {draft,returnTo,error,...chat} of state.chats) items["chat/"+chat.id]=chat;
  for(const record of state.records) items["record/"+record.id]=record;
  items.order=state.order;
  for(const [key,score] of Object.entries(state.scores)) items["score/"+key]=score;
  return items;
}
function applyWorkspace(rows, replace) {
  if(replace) {
    state.chats.forEach(c=>{state.chatUi[c.id]=conversationUi(c);});
    state.chats=[];state.records=[];state.order=[0,1];state.scores={};
    personalScenes.clear();savedSayings.clear();
  }
  for(const [key,{value}] of Object.entries(rows)) {
    const [kind,id]=key.split("/");
    if(kind==="order") state.order=value??[0,1];
    if(kind==="score" && value) state.scores[id]=value;
    if(kind==="scene" || kind==="example") {
      const collection=kind==="scene"?personalScenes:savedSayings;
      if(value) collection.set(id,value);else collection.delete(id);
    }
    if(kind==="record" || kind==="chat") {
      const list=kind==="chat"?state.chats:state.records;
      const index=list.findIndex(item=>item.id===id);
      const item=value && (kind==="chat"?{...value,...(state.chatUi[id]??{draft:""})}:value);
      if(index>=0) list.splice(index,1,...(item?[item]:[]));
      else if(item) list.push(item);
    }
  }
  state.chats.sort((a,b)=>a.at-b.at);state.records.sort((a,b)=>a.at-b.at);
}
function showSync(value,recoverable=true) {
  syncState=value;
  syncButton.hidden=!value;syncButton.disabled=value==="saving";
  syncButton.textContent={saving:"保存中…",failed:"保存失败",conflict:"有保存冲突"}[value]??"";
  syncButton.dataset.recoverable=String(recoverable);
}
function libraryEdit(kind,id,version,value) {
  const collection=kind==="scene"?personalScenes:savedSayings;
  if((collection.get(id)?.version??0)!==version) throw new DOMException("另一页刚修改了这项内容。","VersionError");
  const key=kind+"/"+id;
  return {[key]:{revision:workspace.revision(key),value:value?{...value,id,version:uid(),updatedAt:Date.now()}:null}};
}
const busy = new Map();
let pause = {when:"",breathing:false}, timer, noticeTimer;
let storageFull = false;
const nav = () => state.nav;
const findChat = id => state.chats.find(c=>c.id===id);
const findRecord = id => state.records.find(r=>r.id===id);
const chat = () => findChat(nav().id);
const record = () => findRecord(nav().id);
const users = c => c.messages.filter(m=>m.role==="user");
const othersName = c => c.key.startsWith("couple-") || (c.key==="own" && c.relationship==="伴侣" && c.useProfile)
  ? data.people[1-c.speaker] : c.relationship==="工作" ? "同事" : c.relationship==="其他" ? "对方" : c.relationship;
function announce(message) {
  clearTimeout(noticeTimer); status.textContent=message;status.hidden=!message;
  if (message) noticeTimer=setTimeout(()=>{status.hidden=true;},2800);
}
function save(sync=true) {
  if(!workspace) return;
  if(sync) workspace.capture();
  const {chats,records,order,scores,...local}=state;
  const chatUi=Object.fromEntries(chats.filter(c=>c.draft || c.id===state.lastChat).map(c=>[c.id,conversationUi(c)]));
  try {sessionStorage.setItem(storageKey,JSON.stringify({...local,chatUi}));}
  catch {if(!storageFull) announce("本页可以继续练习。浏览器空间已满，刷新前请留好重要内容。");storageFull=true;}
}
function go(page,tab,id="",extra={}) {
  if (nav().page==="pause" && page!=="pause") {clearTimeout(timer);pause.breathing=false;}
  if(nav().page==="library") {
    nav().openShelves=[...panel.querySelectorAll("[data-shelf][open]")].map(el=>el.dataset.shelf);
    nav().scrollTop=panel.scrollTop;
  }
  state.nav={page,tab,id,...extra};save();draw(true);
}
function methodOptions(selected,label) {
  return option("",label,selected)+data.methods.map(m=>option(m.id,m.name,selected)).join("");
}
function dailyKey() {
  const list=[...presets.keys()];
  return list[(Math.floor((Date.now()+8*3600000)/86400000)+state.chats.filter(c=>c.ended).length)%list.length];
}
function newChat(key,settings={}) {
  const p=presets.get(key);
  const speaker=settings.speaker ?? 0;
  const c={id:uid(),key,speaker,method:p?.methods?.[speaker] ?? p?.method ?? settings.method ?? "",
    title:p?.title ?? settings.title ?? settings.facts?.slice(0,28),facts:p?.facts ?? settings.facts,
    relationship:p?.relationship ?? settings.relationship, goal:settings.goal ?? "",cue:settings.cue ?? "",
    messages:[],draft:"",useProfile:Boolean(settings.useProfile),order:[...state.order],recordId:settings.recordId ?? "",
    parentId:"",prefixTurns:0,ended:false,review:null,hint:"",clues:[],at:Date.now()};
  if (p) c.messages.push({role:"assistant",content:p.cues?.[speaker] ?? p.cue});
  state.chats.push(c);return c;
}
function enter(c,from) {
  state.lastChat=c.id;c.returnTo=from;go("chat",from.tab,c.id);
}
function startScene(key,from,speaker=0) {
  const c=state.chats.findLast(c=>!c.ended && !c.recordId && c.key===key && c.speaker===speaker) ?? newChat(key,{speaker});
  enter(c,from);
}
function startPersonal(id) {
  const from=nav(), s=personalScenes.get(id);
  if(!s || s.archived) {announce("这个情景已归档，可以从情景库恢复。");draw();return;}
  const method=(from.page==="personal"?from.method:undefined)??s.method;
  state.choices.today=id;
  let c=state.chats.findLast(c=>!c.ended && !c.recordId && c.templateId===id &&
    c.templateVersion===s.version && c.requestedMethod===method);
  if(c) {enter(c,from);return;}
  c=newChat("own",{title:s.title,facts:s.facts,relationship:s.relationship,cue:s.cue,method});
  Object.assign(c,{templateId:id,templateVersion:s.version,requestedMethod:method});
  if(s.cue && method) c.messages.push({role:"assistant",content:s.cue});
  enter(c,from);
  if(!c.messages.length) ask(c,"opening");
}
function lastAttempt(r) {return findChat(r.chats.at(-1));}
function newRecord(title,relationship,id=uid()) {
  const r={id,title,relationship,chats:[],at:Date.now()};
  state.records.push(r);return r;
}
function onScreen(c) {
  return (nav().page==="chat" && nav().id===c.id) || (nav().page==="record" && nav().id===c.recordId);
}
function bodyFor(c,mode) {
  const prior=state.records.findLast(r=>r.actual?.helpful && r.relationship===c.relationship &&
    r.chats.some(id=>{const a=findChat(id);return a && a.facts===c.facts && a.speaker===c.speaker && a.key===c.key;}));
  const scoreRow=data.scores.findIndex(row=>row[0]==="仪式感");
  const checkedScores=c.useProfile && c.key==="couple-2" ? Object.fromEntries(data.people.map((p,i)=>[p,state.scores[scoreRow+"-"+i]])) : undefined;
  return {mode,key:c.key,facts:c.facts,relationship:c.relationship,speaker:c.speaker,method:c.method,checkedScores,
    goal:c.goal,cue:c.cue,useProfile:c.useProfile,reportOrder:c.order,messages:c.messages,
    firstTurn:c.prefixTurns+1,helpful:prior?.actual?.spoken ?? ""};
}
async function ask(c,mode) {
  if (busy.has(c.id)) return;
  busy.set(c.id,mode);c.error=null;save();
  if (onScreen(c)) draw();
  try {
    const res=await fetch("/api/practice",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(bodyFor(c,mode))});
    const result=await res.json();
    if (!res.ok) throw Error(result.error || "暂时连接不上模型。");
    if (mode==="review") c.review=result.review;
    if (mode==="hint") c.hint=result.text;
    if (mode==="opening") {c.method=result.method;c.messages.push({role:"assistant",content:result.text});}
    if (mode==="reply") c.messages.push({role:"assistant",content:result.text});
    if (result.clues) c.clues=result.clues;
  } catch (e) {
    c.error={mode,text:e instanceof TypeError ? "连接中断，已保留你的发言。" : e.message};
  } finally {
    busy.delete(c.id);c.at=Date.now();save();
    if (onScreen(c)) draw();
  }
}
function finish(c) {
  if (busy.has(c.id) || users(c).length<=c.prefixTurns) return;
  const r=findRecord(c.recordId) ?? newRecord(c.title,c.relationship);
  c.recordId=r.id;c.ended=true;r.at=Date.now();
  if (!r.chats.includes(c.id)) r.chats.push(c.id);
  go("record","records",r.id);
  if (!c.review) ask(c,"review");
}
function pivot(c) {
  let count=0;
  return c.messages.findIndex(m=>m.role==="user" && ++count===c.review?.turn);
}
function retryPivot(c) {
  const index=pivot(c);
  if (index<0) return;
  let branch=state.chats.findLast(d=>!d.ended && d.parentId===c.id && d.prefixTurns===c.review.turn-1);
  if (!branch) {
    branch={...c,id:uid(),messages:c.messages.slice(0,index),parentId:c.id,prefixLength:index,prefixTurns:c.review.turn-1,
      previousWords:c.messages[index].content,draft:"",review:null,hint:"",error:null,clues:[],ended:false,at:Date.now()};
    state.chats.push(branch);
  }
  enter(branch,{page:"record",tab:"records",id:c.recordId});
}
function todayView() {
  const selected=personalScenes.get(state.choices.today);
  const p=selected && !selected.archived ? selected : presets.get(state.choices.today) ?? presets.get(dailyKey());
  const current=findChat(state.lastChat)??state.chats.findLast(c=>!c.ended && (users(c).length || c.key==="own"));
  const paused=state.records.findLast(r=>r.pause && !r.chats.length && !r.actual);
  return head("今天想聊什么？")+
    '<section class="tw-hero tw-home-hero"><div class="tw-hero-copy"><p class="tw-small">今日情景</p><h2>'+esc(p.title)+'</h2><p>'+
    esc(p.roleGoals?.[0] ?? data.course[p.method ?? p.methods?.[0]]?.goal ?? p.facts)+'</p>'+primary("进入场景对话",p.id?"start-personal":"start",p.id??p.key)+'</div><div class="tw-scene">'+otter+'</div></section>'+
    '<div class="tw-rows">'+row("情景库","按关系、方法找情景，也可以添加自己的","library","","book")+'</div>'+
    (current && !current.ended && (users(current).length || current.draft || current.key==="own") ?
      '<div class="tw-rows">'+row("继续上次的对话",current.title,"resume",current.id)+'</div>' : "")+
    '<div class="tw-rows">'+row("聊我自己的事","带上一次分歧、一个请求，或一句说重了的话","own")+
    row("我现在有点上头","先缓一口气，再决定什么时候谈","pause","","leaf")+'</div>'+
    (paused?'<div class="tw-rows">'+row("上次约好再聊",paused.title,"record",paused.id)+'</div>':"");
}
const libraryScopes=[["all","全部"],["builtin","内置"],["mine","我的"],["archived","已归档"]];
function libraryResults() {
  const {scope="all",query="",relation="",method=""}=nav();
  const term=query.trim().toLocaleLowerCase();
  const groups=[];
  function addGroup(key,label,scenes,isPersonal=false) {
    const matches=scenes.filter(s=>{
      const ids=s.methods ?? (s.method?[s.method]:[]);
      const names=ids.map(id=>methods.get(id)?.name).join(" ");
      return (!relation || s.relationship===relation) && (!method || ids.includes(method)) &&
        (!term || [s.title,s.relationship,names,label].join(" ").toLocaleLowerCase().includes(term));
    });
    if (matches.length) groups.push({key,label,matches,isPersonal});
  }
  if(scope!=="builtin") {
    const mine=[...personalScenes.values()].filter(s=>Boolean(s.archived)===(scope==="archived"));
    addGroup("mine",scope==="archived"?"已归档情景":"我的情景",mine.sort((a,b)=>b.updatedAt-a.updatedAt),true);
  }
  if(scope==="all" || scope==="builtin") {
    addGroup("couples","双人换位",data.couples.map(s=>presets.get(s.key)));
    for(const m of data.methods) addGroup(m.id,m.name,m.scenes.map(s=>presets.get(s.key)));
  }
  const total=groups.reduce((sum,g)=>sum+g.matches.length,0);
  if(!total) {
    if(term || relation || method) return '<div class="tw-note"><p>没有找到符合条件的情景。</p>'+btn("清除筛选","clear-filters","tw-quiet")+'</div>';
    if(scope==="mine" && personalScenes.size) return '<p class="tw-note">你的个人情景都已归档，可以在「已归档」里恢复。</p>';
    return '<p class="tw-note">'+(scope==="archived"?"归档的个人情景会留在这里，可以随时恢复。":"你还没有保存自己的情景。点「新增情景」就能留下一件想反复练的事。")+'</p>';
  }
  const shelves=groups.map(({key,label,matches,isPersonal})=>{
    const rows=matches.map(s=>{
      const ids=s.methods??[s.method];
      const names=[...new Set(ids)].map(id=>methods.get(id)?.name).filter(Boolean).join(" / ");
      const detail=[s.relationship,isPersonal || s.methods?names:""].filter(Boolean).join(" · ");
      return row(s.title,detail,isPersonal?"personal":"library-start",s.id??s.key,isPersonal?"book":"chat");
    }).join("");
    const expanded=nav().openShelves?.includes(key)??(isPersonal || groups.length===1 || term || method || relation);
    return '<details class="scene-shelf" data-shelf="'+esc(key)+'"'+(expanded?' open':'')+'><summary><span>'+esc(label)+'</span><span class="shelf-count">'+matches.length+' 个</span></summary><div class="tw-rows">'+rows+'</div></details>';
  }).join("");
  return '<p class="tw-small">共 '+total+' 个情景</p>'+shelves;
}
function libraryView() {
  const {scope="all",query="",relation="",method=""}=nav();
  const sources=libraryScopes.map(([value,label])=>'<button type="button" class="scope-button" data-action="scope" data-value="'+value+'" aria-pressed="'+(scope===value)+'">'+label+'</button>').join("");
  return back("返回今日")+'<div class="tw-between">'+head("情景库")+btn("新增情景","new-scene","tw-primary")+'</div>'+
    '<div class="library-controls"><div class="library-scopes" role="group" aria-label="情景来源">'+sources+'</div>'+
    '<label><span class="visually-hidden">搜索情景</span><input type="search" name="sceneQuery" maxlength="100" placeholder="搜情景名、关系或方法" value="'+esc(query)+'"></label>'+
    '<div class="library-filters"><label><span class="visually-hidden">按关系筛选</span><select data-filter="relation">'+
    option("","全部关系",relation)+relations.map(r=>option(r,r,relation)).join("")+'</select></label>'+
    '<label><span class="visually-hidden">按方法筛选</span><select data-filter="method">'+methodOptions(method,"全部方法")+'</select></label></div></div>'+
    '<div id="scene-results" class="library-results">'+libraryResults()+'</div>';
}
function filterLibrary(filters,redrawControls=false) {
  Object.assign(nav(),filters);
  delete nav().openShelves;delete nav().scrollTop;save(false);
  if(redrawControls) draw();
  else document.getElementById("scene-results").innerHTML=libraryResults();
}
function personalView() {
  const s=personalScenes.get(nav().id);
  if(!s) return back("返回")+head("当前浏览器找不到这个情景")+btn("去情景库","library","tw-full");
  const method=nav().method??s.method;
  return back("返回")+head(s.title,s.relationship+" · "+(s.archived?"已归档":"我的情景"))+
    '<section class="tw-card"><h2>开场前发生了什么</h2><p>'+esc(s.facts)+'</p>'+
    (s.cue?'<h3>对方的开场白</h3>'+quote(s.cue):"")+'</section>'+
    (s.archived?primary("恢复到我的情景","toggle-archive",s.id):
      '<label class="tw-field">这次想练哪个方法？<select data-pick="personal-method">'+methodOptions(method,"让陪练按情景选")+'</select></label>'+
      primary("进入场景对话","start-personal",s.id)+
      '<div class="tw-actions tw-dual">'+btn("编辑情景","edit-scene","",s.id)+btn("归档情景","toggle-archive","tw-quiet",s.id)+'</div>')+
    (s.sourceRecordId && findRecord(s.sourceRecordId)?btn("回看来源实聊","record","tw-full",s.sourceRecordId):"");
}
function sceneEditorView() {
  const d=state.sceneDrafts[nav().draftKey];
  const source=findRecord(d.sourceRecordId);
  return back("返回")+head(d.version?"编辑情景":"新增我的情景","写到你准备开口的那一刻，接下来留给你和陪练。")+
    (source?.actual?fold("参考这次实聊记录",'<p>'+esc(source.actual.fact)+'</p>'+(source.actual.spoken?quote(source.actual.spoken):"")):"")+
    '<form class="tw-form" data-form="scene"><label class="tw-field">情景名称<input name="title" maxlength="64" required placeholder="例如，周五前要不要订票" value="'+esc(d.title)+'"></label>'+
    '<label class="tw-field">你想和谁聊？<select name="relationship">'+relations.map(r=>option(r,r,d.relationship)).join("")+'</select></label>'+
    field("facts","开口前发生了什么？",d.facts,true)+
    fold("补充开场白和练习方法",field("cue","对方的开场白（选填）",d.cue)+
      '<label class="tw-field">默认练习方法<select name="method">'+methodOptions(d.method,"让陪练按情景选")+'</select></label>')+
    '<p class="tw-small">保存后可以从情景库反复练习。</p>'+submitBtn("保存情景")+'</form>';
}
function growthView() {
  const good=state.records.filter(r=>r.actual?.helpful);
  const saved=[...savedSayings.values()].filter(e=>!good.some(r=>r.id===e.id)).sort((a,b)=>b.updatedAt-a.updatedAt);
  return head("成长")+'<section class="tw-section"><h2>现实中帮到我的说法</h2>'+
    (good.length || saved.length?'<div class="tw-rows">'+good.map(r=>row(r.actual.spoken,r.title,"record",r.id)).join("")+
      saved.map(e=>row(e.spoken,e.relationship+" · "+(methods.get(e.methodId)?.name??"实聊摘录"),"record",e.id)).join("")+'</div>':
    '<p class="tw-note tw-small">现实里聊过以后，在记录里勾选有帮助的说法，这里会留着它和当时的回应。</p>')+
    '</section><section class="tw-section"><div class="tw-between"><h2>方法卡</h2><span class="tw-small">'+methods.size+' 张</span></div>'+
    '<p class="tw-small">每张卡教一个能在不同情景里用的动作，也能收下你亲自试过的例子。</p><div class="tw-rows tw-method-list">'+
    data.methods.map(m=>{
      const count=[...savedSayings.values()].filter(e=>e.methodId===m.id).length;
      return row(m.name,count?m.when+" · 我的实聊 "+count+" 例":m.when,"method",m.id,"leaf");
    }).join("")+'</div></section><div class="tw-rows">'+row("我的沟通画像","两个人的盖洛普报告和关系情景","profile","","book")+'</div>';
}
function methodView() {
  const m=methods.get(nav().id), course=data.course[m.id];
  const s=m.scenes.find(t=>t.key===state.choices[m.id])??m.scenes[0];
  const examples=[...savedSayings.values()].filter(e=>e.methodId===m.id).sort((a,b)=>b.updatedAt-a.updatedAt);
  const mine=[...personalScenes.values()].filter(t=>!t.archived && t.method===m.id);
  const practice=s?'<section class="tw-card"><label class="tw-field">选择练习情景<select data-pick="method">'+
    m.scenes.map(t=>option(t.key,t.relationship+" · "+t.title,s.key)).join("")+'</select></label><p>'+esc(s.facts)+'</p>'+quote(s.cue)+
    primary("进入场景对话","start",s.key)+'</section>'+fold("看一种说法",'<p>容易脱口而出</p>'+quote(s.before)+'<p>也可以这样开口</p>'+quote(s.after)+'<p>'+esc(course.observe)+'</p>'):"";
  const personalExamples='<section class="tw-section"><h2>我的实聊例子'+(examples.length?'（'+examples.length+'）':'')+'</h2>'+
    (examples.length?examples.map(e=>fold(e.spoken,'<p class="tw-small">'+esc(e.relationship+' · 整理于 '+date(e.updatedAt))+'</p><h3>当时的结果</h3><p>'+esc(e.fact)+'</p>'+
      btn(findRecord(e.id)?"回看实聊记录":"查看实聊摘录","record","tw-quiet",e.id)+btn("移出这张卡","detach-example","tw-quiet",e.id))).join(""):
      '<p class="tw-small">补记实聊时，勾选「有帮助」并选这张卡，就能在这里看到当时说的话和结果。</p>')+'</section>';
  return back(nav().from?.page==="record"?"返回这件事":"返回成长")+head(m.name,m.when)+
    '<section class="tw-note"><h2>这次练什么</h2><p>'+esc(m.step)+'</p><p class="tw-small">'+esc(course.source)+'</p></section>'+
    (examples.length?personalExamples:"")+practice+btn("用这个方法聊自己的事","own","tw-full",m.id)+
    (mine.length?fold("我的相关情景（"+mine.length+"）",mine.map(t=>row(t.title,t.relationship,"personal",t.id)).join("")):"")+
    (!examples.length?personalExamples:"");
}
function ownView() {
  const d=state.ownDraft;
  return back("返回")+head("聊我自己的事","把情景告诉陪练，就可以开始聊。")+'<form class="tw-form" data-form="own">'+
    '<label class="tw-field">你想和谁聊？<select name="relationship">'+relations.map(r=>option(r,r,d.relationship)).join("")+'</select></label>'+
    field("facts","当时发生了什么？",d.facts,true)+field("cue","记得对方的原话吗？（选填）",d.cue)+
    fold("补充想练的事情",field("goal","我在意什么，或有哪些边界",d.goal))+
    (d.relationship==="伴侣"?'<label class="tw-choice"><input type="checkbox" name="useProfile" '+(d.useProfile?'checked':'')+'>双方同意，本次参考相关的盖洛普线索</label>'+
    (d.useProfile?'<label class="tw-field">我练谁的角色<select name="speaker">'+data.people.map((p,i)=>option(i,p,d.speaker)).join("")+'</select></label>':""):"")+
    submitBtn("进入场景对话")+'</form>';
}
function message(c,m) {
  const mine=m.role==="user";
  return '<div class="message '+(mine?"mine":"")+'"><span class="who">'+esc(mine?"我":"AI · "+othersName(c))+'</span><p class="bubble">'+esc(m.content)+'</p></div>';
}
function clueDetails(c) {
  return c.useProfile && c.clues?.length ? fold("本次可参考的画像线索",c.clues.map(v=>'<p>'+esc(v["人物"]+" · "+v["才干"]+"（第 "+v["排名"]+" 位），本次线索为「"+v["当次线索"]+"」。")+'</p>').join("")):"";
}
function chatView() {
  const c=chat(),mode=busy.get(c.id),last=c.messages.at(-1);
  const awaiting=!last || last.role==="user";
  const retry=c.error?.mode ?? (awaiting ? (last?"reply":"opening") : "");
  const lesson=data.course[c.method];
  const dual=c.key.startsWith("couple-");
  const options=dual?'<label class="tw-field">我练谁的角色<select data-pick="speaker" '+(mode?'disabled':'')+'>'+data.people.map((p,i)=>option(i,p,c.speaker)).join("")+'</select></label>':"";
  const profile=(dual || (c.key==="own" && c.relationship==="伴侣"))?'<label class="tw-choice"><input type="checkbox" data-profile '+(c.useProfile?'checked ':'')+(mode?'disabled':'')+'>双方同意，本次参考相关盖洛普线索</label>':"";
  const bubbles=c.messages.map(m=>message(c,m));
  if(c.parentId) bubbles.splice(c.prefixLength ?? c.prefixTurns*2+1,0,'<div class="coach-card"><strong>从这句话重来</strong><p class="tw-small">上次你说「'+esc(c.previousWords)+'」。这次可以换个说法。</p></div>');
  return '<header class="chat-bar"><button class="icon-btn" aria-label="返回" data-action="back">'+svg("back")+'</button><div><h1>'+esc(c.title)+'</h1><p class="chat-sub">AI 扮演'+esc(othersName(c))+'</p></div>'+
    btn("结束并复盘","finish","","",Boolean(mode) || users(c).length<=c.prefixTurns)+'</header>'+
    '<div class="chat-log" id="chat-log"><section class="chat-context"><p class="tw-small">这次练什么'+(lesson?' · '+esc(methods.get(c.method).name):'')+'</p><strong>'+esc(presets.get(c.key)?.roleGoals?.[c.speaker] ?? lesson?.goal ?? "正在选择这次的练习目标")+'</strong>'+
    '<p>'+esc(c.facts)+'</p><details class="scene-config"><summary>'+((dual || (c.key==="own" && c.relationship==="伴侣"))?"方法依据与盖洛普设置":"方法依据")+'</summary>'+
    (lesson?'<p class="tw-small">'+esc(lesson.source)+'<br>'+esc(lesson.observe)+'</p>':"")+options+profile+clueDetails(c)+'</details></section>'+
    '<div class="chat-record" role="log" aria-label="双方发言" aria-live="polite">'+bubbles.join("")+'</div>'+
    (mode?'<p role="status" class="tw-small">'+({opening:"正在准备开场…",hint:"教练在看刚才的对话…",reply:"对方正在回复…"}[mode]??"正在回顾…")+'</p>':"")+
    (!mode && retry?'<div class="notice" role="alert">'+esc(c.error?.text ?? "上一次回复尚未完成。")+btn("重试","retry","tw-quiet",retry)+'</div>':"")+
    (c.hint?'<aside class="coach-card"><strong>教练提示</strong><p>'+esc(c.hint)+'</p></aside>':"")+'</div>'+
    '<form class="composer" data-form="send">'+btn("给我一点提示","hint","tw-quiet","",Boolean(mode)||awaiting)+
    '<div class="compose-row"><label class="visually-hidden" for="draft">给对方发消息</label><textarea id="draft" rows="1" maxlength="2500" placeholder="像平时一样，直接和对方聊…">'+esc(c.draft)+'</textarea>'+
    '<button type="submit" class="tw-button tw-primary" '+(mode||awaiting?'disabled':'')+'>'+svg("send")+'发送</button></div></form>';
}
function recordStatus(r) {
  if (r.reflection) return "已做实聊复盘";
  if (r.actual) return "已有实聊结果";
  if (r.chats.length) return "AI 情景演练";
  return "暂停的谈话";
}
function recordsView() {
  const rows=[...state.records].sort((a,b)=>b.at-a.at);
  return head("记录","一次演练、它的复盘和后来的实聊结果，可以放在同一件事里。")+
    (rows.length?'<div class="tw-rows">'+rows.map(r=>row(r.title,recordStatus(r)+" · "+date(r.at),"record",r.id,"book")).join("")+'</div>':
    '<section class="tw-empty">'+otter+'<h2>还没有对话记录</h2><p>结束演练后，可以在这里看回顾。</p></section>')+
    btn("补记一次实聊","actual","tw-full")+btn("数据备份","backup","tw-quiet");
}
function reviewView(c) {
  const v=c.review;
  if (!v) return '<section class="tw-note"><h2>这次练到了什么</h2>'+
    (busy.has(c.id)?'<p role="status">教练在回看整段对话…</p>':'<p>'+esc(c.error?.text ?? "完整对话已保留。")+'</p>'+btn("生成这次复盘","review","",c.id))+'</section>';
  const i=pivot(c), m=c.messages[i], next=c.messages[i+1];
  if (!m) return "";
  return '<section class="tw-note"><p class="tw-small">'+esc(data.course[c.method]?.source)+'</p><h2>这次练到了什么</h2><p>'+esc(v.learning)+'</p>'+
    '<h3>第 '+v.turn+' 次开口，你说</h3>'+quote(m.content)+
    (next?.role==="assistant"?'<h3>模拟对方接着说</h3>'+quote(next.content):'<p class="tw-small">这一句后面还没有收到模拟回应。</p>')+
    '<p>'+esc(v.effect)+'</p></section>'+
    '<section class="tw-card"><h2>这个地方，还可以怎么说？</h2>'+quote(v.alternative)+
    primary("回到这句话，换个说法","replay",c.id)+'</section>'+
    '<section class="tw-card"><h2>下次实聊可以试什么</h2><p>'+esc(v.transfer)+'</p></section>'+
    (v.profile?'<section class="tw-card"><h2>可以向本人核实的画像线索</h2><p class="tw-small">'+esc(v.profile["人物"]+" · "+v.profile["才干"]+" · 当次线索「"+v.profile["当次线索"]+"」")+'</p>'+quote(v.profile.question)+'</section>':"");
}
function chatSummary(c) {
  const changed=users(c)[c.prefixTurns];
  return reviewView(c)+(c.parentId && changed?fold("对照我换过的说法",'<h3>上次</h3>'+quote(c.previousWords)+'<h3>这次</h3>'+quote(changed.content)):"")+
    fold("看完整演练（"+users(c).length+" 次开口）",'<div class="chat-record">'+c.messages.map(m=>message(c,m)).join("")+'</div>')+clueDetails(c);
}
function recordView() {
  const r=record(), excerpt=savedSayings.get(nav().id), linked=methods.get(excerpt?.methodId);
  if(!r) {
    if(!excerpt) return back("返回")+head("这份摘录已从成长中移除");
    return back("返回")+head("我的实聊摘录",excerpt.relationship+" · 整理于 "+date(excerpt.updatedAt))+
      '<section class="tw-card"><h2>我当时说过的话</h2>'+quote(excerpt.spoken)+'<h3>当时的结果</h3><p>'+esc(excerpt.fact)+'</p></section>'+
      (linked?row(linked.name,"这份实聊摘录所在的方法卡","method",linked.id,"leaf"):"")+btn("编辑实聊摘录","actual","tw-full",excerpt.id);
  }
  const c=lastAttempt(r);
  const scene=personalScenes.get("mine-"+r.id);
  const actual=r.actual?'<section class="tw-card"><h2>实际聊得怎样</h2><p>'+esc(r.actual.fact)+'</p>'+
    (r.actual.spoken?quote(r.actual.spoken):"")+(r.actual.reading?'<p>我的理解 · '+esc(r.actual.reading)+'</p>':"")+
    (r.actual.helpful?'<p class="tw-confirmed">我确认这句在实聊中有帮助</p>':"")+
    (linked?row(linked.name,"这次实聊已加入这张方法卡","method",linked.id,"leaf"):"")+'</section>':"";
  return back("返回")+head(r.title,recordStatus(r)+" · "+date(r.at))+
    (r.pause?'<section class="tw-card"><h2>我当时说的暂停句</h2>'+quote(r.pause)+'</section>':"")+
    (c?chatSummary(c):"")+actual+
    (r.reflection?'<section class="tw-note"><h2>我的实聊复盘</h2><p>'+esc(r.reflection.keep)+'</p><p>'+esc(r.reflection.change)+'</p></section>':"")+
    (r.chats.length>1?fold("更早的演练",r.chats.slice(0,-1).reverse().map(id=>{const old=findChat(id);return fold(date(old.at)+" · "+users(old).length+" 次开口",chatSummary(old));}).join("")):"")+
    (c?btn("接着和对方聊","continue","tw-full",c.id,busy.has(c.id)):"")+
    btn(r.actual?"修改实聊结果":"现实中聊过了，补结果","actual","tw-full",r.id)+
    (r.actual?btn("复盘现实中的对话","reflect","tw-full",r.id):"")+
    (r.actual?row(scene?"查看已整理的情景":"整理成我的练习情景",scene?scene.title:"留下开场前的经过，下次还能换种说法练","scene-from-record",r.id,"book"):"")+
    (r.actual || !c?btn("带着这件事重新演练","own","tw-full"):"");
}
function actualView() {
  const d=state.actualDrafts[nav().id||"new"], r=record(),c=r?lastAttempt(r):null;
  const excerptOnly=nav().id && !r;
  return back("返回")+head(excerptOnly?"编辑实聊摘录":"补上实聊结果")+'<form class="tw-form" data-form="actual">'+
    field("fact","这次聊了什么，结果怎样？",d.fact,true)+field("spoken","我当时说过的话（收进成长时必填）",d.spoken,Boolean(d.helpful))+
    (c?fold("从演练里选一句",'<label class="tw-field">我确实说过这一句<select data-pick="spoken">'+option("","选择原话","")+users(c).map((m,i)=>option(i,m.content,"")).join("")+'</select></label>'):"")+
    '<label class="tw-choice"><input type="checkbox" name="helpful" '+(d.helpful?'checked':'')+'>我确认这句在现实中有帮助，收进成长</label>'+
    '<div class="tw-note" id="save-example"'+(d.helpful?'':' hidden')+'><label class="tw-field">也存到哪张方法卡？<select name="methodId">'+
    methodOptions(d.methodId,"只收进成长")+'</select></label><p class="tw-small">成长会保存原话和结果。选了方法，也能在那张卡的「我的实聊例子」里看到。</p></div>'+
    fold(excerptOnly?"修改关系":"补充感受或关系",(excerptOnly?"":field("reading","当时我怎么想",d.reading))+'<label class="tw-field">和谁聊<select name="relationship">'+relations.map(x=>option(x,x,d.relationship)).join("")+'</select></label>')+
    submitBtn(excerptOnly?"保存摘录":"保存实聊结果")+'</form>';
}
function reflectView() {
  const r=record(),d=state.reflectDrafts[r.id];
  return back("返回这件事")+head("复盘现实中的对话")+quote(r.actual.fact)+'<form class="tw-form" data-form="reflect">'+
    field("keep","哪个动作值得保留？",d.keep)+field("change","下次想调整什么？",d.change)+submitBtn("保存实聊复盘")+'</form>';
}
function pauseWords() {
  return pause.when.trim() ? "我现在有点急，怕话说重。"+pause.when.trim()+"我来找你接着聊，可以吗？" :
    "我现在有点急，想先缓一会儿。等能好好说了，我来问你方不方便接着聊。";
}
function pauseView() {
  if(nav().page==="pause-next") return back("返回呼气引导")+head("接下来想怎么做？")+'<div class="tw-rows">'+
    row("我想晚点再聊","约个时间，给对方一句交代","pause-time","","leaf")+row("我可以继续聊","带着自己的事和 AI 练一段对话","own")+'</div>';
  if(nav().page==="pause-time") return back("返回选择")+head("给对方留一句交代")+
    '<label class="tw-field">想什么时候再聊？<input name="pauseTime" value="'+esc(pause.when)+'" maxlength="40"></label>'+
    '<div class="tw-actions">'+["晚饭后","明天上午"].map(t=>btn(t,"set-time","",t)).join("")+'</div><section class="tw-note" id="pause-words">'+quote(pauseWords())+'</section>'+primary("说过了，记下这次","save-pause");
  return back("返回今日")+head("先缓一口气","双脚放稳，跟着圆圈慢慢吐气。")+
    '<div class="tw-breath-scene '+(pause.breathing?'tw-breathing':'')+'"><span class="tw-breath-ring"></span>'+otter+'</div>'+
    (pause.breathing?'<p role="status">松松肩膀，按自己的节奏来。</p>':primary("跟着吐一口气","breathe"))+btn("直接选下一步","pause-next","tw-full");
}
function profileView() {
  if (nav().page==="score") {
    const {i,p}=nav(), s=data.scores[i], values=state.scores[i+"-"+p]??s.slice(1+p*2,3+p*2);
    return back("返回画像")+head(data.people[p]+" · "+s[0])+'<form class="tw-form" data-form="score">'+
      ["重要程度","满意度"].map((label,n)=>'<label class="tw-field">'+label+'<select name="v'+n+'">'+[1,2,3,4,5].map(v=>option(v,v,values[n])).join("")+'</select></label>').join("")+
      submitBtn("确认这组评分")+'</form>';
  }
  return back("返回成长")+head("我的沟通画像","报告给陪练提供可核实的线索，真实说过的话优先。")+
    data.people.map((p,i)=>{const report=data.reports[state.order[i]];return fold(p+" · 34 项才干",'<p class="tw-small">'+esc(report.file)+" · "+esc(report.date)+'</p><ol class="tw-ranks">'+report.ranks.map(t=>'<li>'+esc(t)+'</li>').join("")+'</ol>');}).join("")+
    fold("核对报告归属",'<p>'+data.people.map((p,i)=>esc(p+" · "+data.reports[state.order[i]].file)).join("<br>")+'</p>'+btn("交换两份报告的归属","swap"))+
    fold("关系场景评分 · 15 项",'<p class="tw-small">双方自评，依次为重要程度 / 满意度。仪式感一项在两份材料中有不同记载，以本人核对为准。</p>'+
      '<div class="tw-score"><strong>场景</strong><strong>小媛</strong><strong>小元</strong></div>'+data.scores.map((s,i)=>'<div class="tw-score"><span>'+esc(s[0])+'</span>'+
        data.people.map((p,j)=>btn((state.scores[i+"-"+j]??s.slice(1+j*2,3+j*2)).join(" / "),"score","tw-quiet",i+"-"+j)).join("")+'</div>').join(""))+
    fold("双人练习情景",data.couples.map(s=>row(s.title,s.scene,"start",s.key)).join(""));
}
function syncView() {
  const conflict=syncState==="conflict";
  return back("返回")+head(conflict?"这次修改还没有保存":"练习资料保存状态")+
    '<section class="tw-note"><p>'+esc(conflict?"另一台设备或标签页也改了这项资料。你可以先下载本页的待保存内容，再载入服务器上的版本。":
      syncState?(syncButton.dataset.recoverable==="false"?"待保存的修改还在本页。请保持页面打开，连接恢复后重试。":
        "连接恢复后可以重试保存。待保存的修改还在这个页面。"):"练习资料已保存到服务端。")+'</p></section>'+
    (syncState?primary(conflict?"下载待保存内容":"重试保存",conflict?"download-pending":"retry-sync"):"")+
    (conflict?btn("放弃本页未保存修改，载入服务器版本","load-server","tw-full"):"");
}
function backupView() {
  return back("返回记录")+head("数据备份","备份包含演练、实聊、个人情景和画像设置。导入会补回缺少的条目。")+
    primary("下载备份","export-workspace")+
    '<form class="tw-form" data-form="import"><label class="tw-field">选择好好说话备份<input type="file" name="backup" accept="application/json,.json" required></label>'+
    submitBtn("导入备份")+'<p class="tw-small" role="status" id="import-result"></p></form>';
}
function download(name,items) {
  const url=URL.createObjectURL(new Blob([JSON.stringify({format:"talkwell-workspace-v1",items},null,2)],{type:"application/json"}));
  const link=document.createElement("a");
  link.href=url;link.download=name+".json";link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
async function legacyBackup() {
  try {download("talkwell-原型数据",{...durableState(),...await readLegacyLibrary()});}
  catch {announce("读取旧原型数据失败，请重试。");}
}
function draw(reset=false) {
  const oldLog=document.getElementById("chat-log");
  const nearEnd=!oldLog || oldLog.scrollHeight-oldLog.scrollTop-oldLog.clientHeight<85;
  const oldTop=oldLog?.scrollTop ?? 0, open=!reset && oldLog?.querySelector(".scene-config")?.open;
  const input=document.activeElement?.id==="draft"?document.activeElement:null;
  const selection=input?[input.selectionStart,input.selectionEnd]:null;
  const page=nav().page;
  const views={today:todayView,library:libraryView,personal:personalView,scene:sceneEditorView,sync:syncView,backup:backupView,
    chat:chatView,growth:growthView,method:methodView,own:ownView,records:recordsView,record:recordView,
    actual:actualView,reflect:reflectView,pause:pauseView,"pause-next":pauseView,"pause-time":pauseView,profile:profileView,score:profileView};
  panel.classList.toggle("is-chat",page==="chat");
  panel.innerHTML=views[page]();
  for(const el of document.querySelectorAll("[data-nav]")) {
    if(el.dataset.nav===nav().tab) el.setAttribute("aria-current","page");else el.removeAttribute("aria-current");
  }
  if(reset) panel.scrollTop=page==="library"?nav().scrollTop??0:0;
  if(page==="chat") {
    const log=document.getElementById("chat-log");log.querySelector(".scene-config").open=!!open;
    if (selection && !reset) {const draft=document.getElementById("draft");draft.focus({preventScroll:true});draft.setSelectionRange(...selection);}
    log.scrollTop=(reset || nearEnd) ? log.scrollHeight : oldTop;
  }
}
function available(route) {
  if(!route) return false;
  if(route.page==="chat") return Boolean(findChat(route.id));
  if(route.page==="record") return Boolean(findRecord(route.id)||savedSayings.has(route.id));
  if(route.page==="reflect") return Boolean(findRecord(route.id)?.actual);
  if(route.page==="actual") return !route.id || Boolean(findRecord(route.id)||savedSayings.has(route.id));
  return true;
}
function restore(route) {
  state.nav=available(route)?route:{page:"today",tab:"today"};save();draw(true);
}
function goBack() {
  if (nav().page==="chat") return restore(chat().returnTo);
  if (nav().from) return restore(nav().from);
  const parent={method:"growth",profile:"growth",score:"profile",record:"records","pause-next":"pause","pause-time":"pause-next"};
  go(parent[nav().page]??"today",nav().tab);
}
function openOwn(method="") {
  const from=nav(), r=from.page==="record" || from.page==="reflect"?record():null;
  state.ownDrafts ??={};
  const key=(r?.id??"new")+":"+method;
  state.ownDraft=state.ownDrafts[key] ?? {relationship:r?.relationship||"伴侣",facts:r?.actual?.fact??"",cue:"",
    goal:"",method:method||"",recordId:r?.id??"",speaker:0,useProfile:false};
  go("own",from.tab,"",{from,draftKey:key});
}
function prepareActualDraft(id) {
  const r=findRecord(id), example=savedSayings.get(id);
  state.actualDrafts??={};
  const d=state.actualDrafts[id||"new"]??={...r?.actual,relationship:r?.relationship||"伴侣",
    ...(example?{spoken:example.spoken,fact:example.fact,relationship:example.relationship,helpful:true}:{})};
  d.exampleVersion??=example?.version??0;
  d.methodId??=example?.methodId??"";
  d.recordId??=id||uid();
  d.actualSnapshot??=JSON.stringify(r?.actual??null);
}
function openActual(id) {
  prepareActualDraft(id);
  go("actual",nav().tab,id,{from:nav()});
}
function prepareSceneDraft(id,sourceRecordId) {
  const s=personalScenes.get(id), r=findRecord(sourceRecordId);
  const draftKey=id||"new";
  state.sceneDrafts??={};
  const filter=nav().page==="library"?nav():{};
  state.sceneDrafts[draftKey]??={id:id||"mine-"+uid(),sourceRecordId,version:0,
    title:"",facts:"",cue:"",method:filter.method||"",relationship:r?.relationship||filter.relation||"伴侣",...s};
  return draftKey;
}
function openSceneEditor(id="",sourceRecordId="") {
  const draftKey=prepareSceneDraft(id,sourceRecordId);
  go("scene",nav().tab,id,{draftKey,from:nav()});
}
async function saveScene(form) {
  const route=nav(), d=state.sceneDrafts[route.draftKey];
  for(const name of ["title","facts"]) {
    if(!d[name].trim()) {form.elements[name].setCustomValidity("请填一点具体内容。");form.reportValidity();return;}
  }
  const scene={title:d.title.trim(),facts:d.facts.trim(),cue:d.cue.trim(),relationship:d.relationship,
    method:d.method,sourceRecordId:d.sourceRecordId,archived:false};
  await workspace.commit(libraryEdit("scene",d.id,d.version,scene));
  delete state.sceneDrafts[route.draftKey];
  if(route!==nav()) {save();return;}
  if(route.from?.page==="personal") restore({...route.from,method:scene.method});
  else go("personal",route.tab,d.id,{from:route.from});
}
async function saveActual(form) {
  const route=nav(), draftKey=route.id||"new", d=state.actualDrafts[draftKey];
  const fact=d.fact?.trim()??"", spoken=d.spoken?.trim()??"";
  if(!fact || (d.helpful && !spoken)) {
    const field=form.elements[fact?"spoken":"fact"];
    field.setCustomValidity("请填入现实里实际发生或说过的内容。");form.reportValidity();return;
  }
  await workspace.flush();
  const id=d.recordId, existing=findRecord(id), methodId=d.helpful?d.methodId:"";
  const actual={fact,spoken,helpful:Boolean(d.helpful),reading:d.reading?.trim()??"",relationship:d.relationship};
  const changes={};
  if(actual.helpful || d.exampleVersion || savedSayings.has(id) || existing?.actual?.excerptVersion) {
    const value=actual.helpful?{methodId,spoken,fact,relationship:d.relationship}:null;
    Object.assign(changes,libraryEdit("example",id,d.exampleVersion,value));
  }
  const r=existing??(!route.id?{id,title:fact.slice(0,28),chats:[]}:null);
  if(r) {
    if(d.actualSnapshot!==JSON.stringify(existing?.actual??null)) throw new DOMException("这条实聊结果有新修改。","VersionError");
    changes["record/"+id]={revision:workspace.revision("record/"+id),value:{...r,actual,relationship:actual.relationship,at:Date.now()}};
  }
  await workspace.commit(changes);
  delete state.actualDrafts[draftKey];
  if(route!==nav()) {save();return;}
  if(!r && !actual.helpful) {restore(route.from?.from??{page:"growth",tab:"growth"});return;}
  if(route.from?.page==="record") restore(route.from);
  else go("record",route.tab,id,{from:route.from});
}
async function toggleArchive(id) {
  const s=personalScenes.get(id), route=nav();
  if(!s) return;
  await workspace.commit(libraryEdit("scene",id,s.version,{...s,archived:!s.archived}));
  if(route===nav()) {draw();announce(s.archived?"已恢复到我的情景。":"已移到情景库的「已归档」。");}
}
async function detachExample(id) {
  const e=savedSayings.get(id), route=nav();
  if(!e || e.methodId!==route.id) return;
  await workspace.commit(libraryEdit("example",id,e.version,{...e,methodId:""}));
  if(route===nav()) {draw();announce("已移出这张卡，原话仍在成长里。");}
}
function reloadLibraryDraft() {
  const route=nav();
  if(route.page==="actual") {
    delete state.actualDrafts[route.id||"new"];
    if(route.id && !findRecord(route.id) && !savedSayings.has(route.id)) {restore(route.from);return;}
    prepareActualDraft(route.id);
  } else if(route.page==="scene") {
    const d=state.sceneDrafts[route.draftKey];
    delete state.sceneDrafts[route.draftKey];
    if(personalScenes.get(d.id)?.archived) {go("personal",route.tab,d.id,{from:route.from});return;}
    prepareSceneDraft(route.id,d.sourceRecordId);
  }
  save();draw();
}
async function reportLibraryError(error,form) {
  if(error.name==="VersionError") {
    try {await workspace.refresh(()=>!busy.size);} catch {}
    if(!form && ["method","personal","library","record"].includes(nav().page)) draw();
  }
  if(form?.isConnected) {
    let message=form.querySelector('[role="alert"]');
    if(!message) {message=document.createElement("div");message.className="notice";message.setAttribute("role","alert");form.append(message);}
    message.textContent=error.message;
    if(error.name==="VersionError") message.insertAdjacentHTML("beforeend",btn("载入最新保存的内容","reload-library-draft","tw-quiet"));
  } else announce(error.message);
}
const actions={
  today:()=>go("today","today"),records:()=>go("records","records"),growth:()=>go("growth","growth"),
  back:goBack, start:key=>startScene(key,nav()), method:id=>go("method",nav().tab,id,{from:nav()}),
  library:()=>go("library","today","",{from:{page:"today",tab:"today"}}),
  scope:value=>filterLibrary({scope:value},true),
  "clear-filters":()=>filterLibrary({query:"",relation:"",method:""},true),
  "library-start":key=>{
    const speaker=Math.max(0,presets.get(key).methods?.indexOf(nav().method)??0);
    state.choices.today=key;startScene(key,nav(),speaker);
  },
  personal:id=>go("personal",nav().tab,id,{from:nav()}),"start-personal":startPersonal,
  "new-scene":()=>openSceneEditor(),"edit-scene":id=>openSceneEditor(id),
  "scene-from-record":recordId=>{
    const id="mine-"+recordId;
    if(personalScenes.has(id)) actions.personal(id);
    else openSceneEditor(id,recordId);
  },
  "toggle-archive":toggleArchive,"detach-example":detachExample,"reload-library-draft":reloadLibraryDraft,
  sync:()=>go("sync",nav().tab,"",{from:nav()}),
  "retry-sync":async ()=>{try {await workspace.flush();} catch {} if(nav().page==="sync") draw();},
  "download-pending":()=>download("talkwell-待保存修改",Object.fromEntries(Object.entries(workspace.pending)
    .filter(([,row])=>row.value!==null).map(([key,row])=>[key,row.value]))),
  "load-server":async ()=>{
    if(busy.size) {announce("请等这次 AI 回复完成。");return;}
    try {
      if(await workspace.refresh(()=>!busy.size && nav().page==="sync",{useServer:true})) goBack();
    } catch {announce("暂时读取不到服务端的资料。");}
  },
  backup:()=>go("backup","records","",{from:nav()}),
  "export-workspace":async ()=>{
    try {download("talkwell-备份",await workspace.exportItems());}
    catch {announce("备份暂未生成，请处理保存状态后重试。");}
  },
  "export-legacy":legacyBackup,
  reload:()=>location.reload(),
  profile:()=>go("profile","growth"),own:openOwn,actual:openActual,
  record:id=>go("record",nav().tab,id,{from:nav()}),
  resume:id=>enter(findChat(id),nav()),hint:()=>ask(chat(),"hint"),retry:mode=>ask(chat(),mode),
  finish:()=>finish(chat()),review:id=>ask(findChat(id),"review"),replay:id=>retryPivot(findChat(id)),
  continue:id=>{const c=findChat(id);c.ended=false;c.error=null;enter(c,nav());},
  reflect:id=>{state.reflectDrafts ??={};state.reflectDrafts[id]??={...findRecord(id).reflection};go("reflect","records",id,{from:nav()});},
  pause:()=>{pause={when:"",breathing:false};go("pause","today");},
  breathe:()=>{pause.breathing=true;draw();clearTimeout(timer);timer=setTimeout(()=>{if(nav().page==="pause")go("pause-next","today");},3500);},
  "pause-next":()=>go("pause-next","today"),"pause-time":()=>go("pause-time","today"),
  "set-time":value=>{pause.when=value;draw();},
  "save-pause":()=>{const r=newRecord(pause.when?pause.when+"接着聊":"暂停后再开口","");r.pause=pauseWords();go("record","records",r.id);},
  swap:()=>{state.order.reverse();save();draw();announce("已交换报告归属。");},
  score:value=>{const [i,p]=value.split("-").map(Number);go("score","growth","",{i,p});}
};
document.addEventListener("click",async e=>{
  const el=e.target.closest("button[data-action]");
  if (!el || el.disabled) return;
  const action=actions[el.dataset.action];
  if(!action || (!workspace && !["reload","export-legacy"].includes(el.dataset.action))) return;
  if(el.dataset.action==="toggle-archive" || el.dataset.action==="detach-example") {
    el.disabled=true;
    try {await action(el.dataset.value);} catch(error) {await reportLibraryError(error);}
    finally {el.disabled=false;}
    return;
  }
  action(el.dataset.value??"");
});
panel.addEventListener("input",e=>{
  const el=e.target;
  if (el.setCustomValidity) el.setCustomValidity("");
  if(el.name==="sceneQuery") {
    filterLibrary({query:el.value});return;
  }
  if (el.id==="draft") {chat().draft=el.value;save(false);return;}
  if (el.name==="pauseTime") {pause.when=el.value;document.getElementById("pause-words").innerHTML=quote(pauseWords());return;}
  const form=el.closest("form")?.dataset.form;
  if (!el.name || !["own","actual","reflect","scene"].includes(form)) return;
  const d={own:state.ownDraft,actual:state.actualDrafts?.[nav().id||"new"],
    reflect:state.reflectDrafts?.[nav().id],scene:state.sceneDrafts?.[nav().draftKey]}[form];
  d[el.name]=el.type==="checkbox"?el.checked:el.value;
  if(form==="actual" && el.name==="helpful") {
    document.getElementById("save-example").hidden=!el.checked;el.form.elements.spoken.required=el.checked;
    el.form.elements.spoken.setCustomValidity("");
  }
  if (form==="own") {
    if(el.name==="relationship" && el.value!=="伴侣") d.useProfile=false;
    state.ownDrafts[nav().draftKey]=d;
    if(el.name==="relationship" || el.name==="useProfile") draw();
  }
  save(false);
});
panel.addEventListener("change",e=>{
  const el=e.target;
  if(el.dataset.filter) {
    filterLibrary({[el.dataset.filter]:el.value});return;
  }
  if (el.hasAttribute("data-profile")) {
    const c=chat();c.useProfile=el.checked;c.order=[...state.order];c.clues=[];c.hint="";save();draw();return;
  }
  switch(el.dataset.pick) {
    case "personal-method": nav().method=el.value;save(false);break;
    case "method": state.choices[nav().id]=el.value;save(false);draw();break;
    case "speaker": {
      const c=chat(), speaker=Number(el.value);
      if(!c.recordId && !c.parentId) startScene(c.key,c.returnTo,speaker);
      else enter(newChat(c.key,{speaker,recordId:c.recordId}),c.returnTo);
      break;
    }
    case "spoken": {
      if (el.value==="") return;
      const d=state.actualDrafts[nav().id];d.spoken=users(lastAttempt(record()))[Number(el.value)].content;
      panel.querySelector('[name="spoken"]').value=d.spoken;save(false);break;
    }
  }
});
panel.addEventListener("keydown",e=>{
  if(e.target.id==="draft" && e.key==="Enter" && !e.shiftKey && !e.isComposing && e.keyCode!==229) {
    e.preventDefault();e.target.form.requestSubmit();
  }
});
panel.addEventListener("submit",async e=>{
  e.preventDefault();
  const form=e.target, values=Object.fromEntries(new FormData(form));
  if(form.dataset.form==="import") {
    const submit=form.querySelector('[type="submit"]'), result=document.getElementById("import-result");
    if(submit.disabled) return;
    submit.disabled=true;
    try {
      if(values.backup.size>16_000_000) throw Error("备份文件超过本次导入的大小上限。");
      const backup=JSON.parse(await values.backup.text());
      if(backup?.format!=="talkwell-workspace-v1" || !backup.items || typeof backup.items!=="object" || Array.isArray(backup.items)) {
        throw Error("请选择从好好说话下载的备份文件。");
      }
      const count=await workspace.importItems(backup.items);
      result.textContent=count?"已导入 "+count+" 项。":"资料库里已有这些条目。";
    } catch(error) {
      result.textContent=error instanceof SyntaxError?"备份文件无法读取。":error.message;
    } finally {submit.disabled=false;}
    return;
  }
  if(form.dataset.form==="send") {
    const c=chat(),draft=c.draft.trim();
    if (!draft || busy.has(c.id) || c.messages.at(-1)?.role!=="assistant") return;
    if (/^(给我一点提示|给我提示|练习提示)[。！!？?]?$/.test(draft)) {c.draft="";ask(c,"hint");return;}
    if (/^(结束练习|结束并复盘|帮我复盘|复盘一下)[。！!？?]?$/.test(draft) && users(c).length>c.prefixTurns) {c.draft="";finish(c);return;}
    c.messages.push({role:"user",content:draft});c.draft="";c.hint="";c.review=null;c.clues=[];
    ask(c,"reply");return;
  }
  if(form.dataset.form==="own") {
    const d=state.ownDraft;d.facts=d.facts.trim();
    if (!d.facts) {form.elements.facts.setCustomValidity("写一点实际经过再开始。");form.reportValidity();return;}
    const c=newChat("own",{...d,speaker:Number(d.speaker)});
    const from=nav().from;delete state.ownDrafts[nav().draftKey];enter(c,from);ask(c,"opening");return;
  }
  if(form.dataset.form==="actual" || form.dataset.form==="scene") {
    const submit=form.querySelector('[type="submit"]');
    if(submit.disabled) return;
    submit.disabled=true;
    try {if(form.dataset.form==="actual") await saveActual(form);else await saveScene(form);}
    catch(error) {await reportLibraryError(error,form);}
    finally {submit.disabled=false;}
    return;
  }
  if(form.dataset.form==="reflect") {
    const d=state.reflectDrafts[nav().id];
    if(!d.keep?.trim() && !d.change?.trim()) {form.elements.keep.setCustomValidity("写下一件想保留或调整的事。");form.reportValidity();return;}
    record().reflection={...d};record().at=Date.now();delete state.reflectDrafts[nav().id];go("record","records",nav().id);return;
  }
  if(form.dataset.form==="score") {state.scores[nav().i+"-"+nav().p]=[Number(values.v0),Number(values.v1)];go("profile","growth");}
});
try {
  const response=await fetch("/api/catalog");
  if(!response.ok) throw Error();
  data=await response.json();methods=new Map(data.methods.map(m=>[m.id,m]));
  presets=new Map(data.methods.flatMap(m=>m.scenes.map(s=>[s.key,{...s,method:m.id}])));
  for(const c of data.couples) presets.set(c.key,{...c,relationship:"伴侣"});
  if(location.hostname==="127.0.0.1" && location.port==="8731") {
    const probe=await fetch("/api/workspace");
    if(probe.status===404) {
      panel.innerHTML=head("旧版原型","可以从这个标签页导出旧记录，再到开发版的「记录 → 数据备份」导入。")+
        primary("下载旧版数据","export-legacy")+'<a class="tw-button tw-full" href="http://127.0.0.1:8732/">打开文字开发版</a>';
      throw new Error("legacy");
    }
  }
  const {Workspace}=await import("./workspace.js");
  state.chatUi??={};
  const store=new Workspace({
    snapshot:()=>Object.fromEntries(Object.entries(durableState()).map(([key,value])=>[key,JSON.stringify(value)])),
    apply:applyWorkspace,show:showSync
  });
  const legacy=state.migrated?{}:durableState();
  if(!state.migrated) {
    if(state.order[0]===0) delete legacy.order;
    Object.assign(legacy,await readLegacyLibrary().catch(()=>({})));
  }
  await store.open(legacy);
  workspace=store;state.migrated=true;
  async function refreshWorkspace() {
    try {
      if(!await workspace.refresh(()=>!busy.size && ["today","records","growth","library","method","personal","profile","record"].includes(nav().page))) return;
    } catch {return;}
    if(nav().page==="library") document.getElementById("scene-results").innerHTML=libraryResults();
    else if(!available(nav())) restore(nav().from);
    else draw();
  }
  window.addEventListener("focus",refreshWorkspace);
  if(store.channel) store.channel.onmessage=refreshWorkspace;
  window.addEventListener("online",()=>{void workspace.flush().then(refreshWorkspace).catch(()=>{});});
  document.addEventListener("visibilitychange",()=>{
    if(document.hidden && workspace.unsaved) void workspace.flush().catch(()=>{});
    else if(!document.hidden) void refreshWorkspace();
  });
  window.addEventListener("beforeunload",event=>{
    if(!workspace.unsaved) return;
    event.preventDefault();event.returnValue=true;
  });
  const params=new URLSearchParams(location.search), key=params.get("scene");
  if(nav().page==="actual") prepareActualDraft(nav().id);
  if (presets.has(key)) {
    history.replaceState(null,"",location.pathname);
    startScene(key,{page:"today",tab:"today"});
  } else if(params.get("view")==="library") {
    history.replaceState(null,"",location.pathname);actions.library();
  } else restore(nav());
} catch(error) {
  if(error.message!=="legacy") panel.innerHTML=head("暂时打不开练习","请检查好好说话服务，然后重新打开。")+primary("重新打开","reload");
}
