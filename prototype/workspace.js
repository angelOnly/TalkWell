const journal = "talkwell-pending-v2";

async function request(changes) {
  const options = changes ? {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(changes)} : {};
  const reply = await fetch("/api/workspace",{...options,signal:AbortSignal.timeout(20000)});
  const data = await reply.json();
  if (!reply.ok) throw new DOMException(data.error,reply.status === 409?"VersionError":"OperationError");
  return data;
}

// The server owns confirmed contents. The journal lets a tab retry an unconfirmed save after reload.
export class Workspace {
  constructor({snapshot,apply,show}) {
    this.snapshot=snapshot;this.apply=apply;this.show=show;
    this.rows={};this.pending={};this.previous={};
    this.queue=Promise.resolve();
    this.channel=typeof BroadcastChannel==="function"?new BroadcastChannel("talkwell-workspace"):null;
  }

  async open(legacy) {
    this.rows=await request();
    const additions=()=>Object.fromEntries(Object.entries(legacy)
      .filter(([key])=>!Object.hasOwn(this.rows,key)).map(([key,value])=>[key,{revision:null,value}]));
    const changes=additions();
    if(Object.keys(changes).length) {
      try {Object.assign(this.rows,await request(changes));}
      catch(error) {
        if(error.name!=="VersionError") throw error;
        this.rows=await request();
        const remaining=additions();
        if(Object.keys(remaining).length) Object.assign(this.rows,await request(remaining));
      }
    }
    try {this.pending=JSON.parse(sessionStorage.getItem(journal))??{};} catch {}
    this.apply({...this.rows,...this.pending},true);
    this.previous=this.snapshot();
    if(this.unsaved) {
      this.show("saving");
      void this.flush().catch(()=>{});
    }
  }

  get unsaved() {return Object.keys(this.pending).length>0;}
  revision(key) {return this.rows[key]?.revision??null;}

  journal() {
    try {
      if(this.unsaved) sessionStorage.setItem(journal,JSON.stringify(this.pending));
      else sessionStorage.removeItem(journal);
      return true;
    } catch {return false;}
  }

  capture() {
    const next=this.snapshot();
    let changed=false;
    for(const [key,value] of Object.entries(next)) {
      if(this.previous[key]===value) continue;
      const expected=this.pending[key] ? this.pending[key].revision : this.revision(key);
      this.pending[key]={revision:expected,value:JSON.parse(value)};
      changed=true;
    }
    this.previous=next;
    if(changed) {
      this.journal();
      this.show("saving");
      clearTimeout(this.timer);
      this.timer=setTimeout(()=>{void this.flush().catch(()=>{});},120);
    }
  }

  run(task) {
    const result=this.queue.then(task);
    this.queue=result.catch(()=>{});
    return result;
  }

  flush() {
    return this.run(async ()=>{
      if(!this.unsaved) return;
      const sent={...this.pending};
      this.show("saving");
      try {
        const updated=await request(sent);
        for(const [key,row] of Object.entries(updated)) {
          this.rows[key]=row;
          if(this.pending[key]===sent[key]) delete this.pending[key];
          else this.pending[key].revision=row.revision;
        }
        this.journal();
        this.show(this.unsaved?"saving":"");
        this.channel?.postMessage("saved");
      } catch(error) {
        const saved=this.journal();
        this.show(error.name==="VersionError"?"conflict":"failed",saved);
        throw error;
      }
    });
  }

  async commit(changes) {
    await this.flush();
    return this.run(async ()=>{
      // A later automatic save must wait until the explicit transaction settles.
      this.show("saving");
      try {
        const updated=await request(changes);
        Object.assign(this.rows,updated);
        this.apply(updated,false);
        this.previous={...this.previous,...Object.fromEntries(
          Object.entries(updated).filter(([,row])=>row.value!==null).map(([key,row])=>[key,JSON.stringify(row.value)]))};
        this.channel?.postMessage("saved");
      } finally {
        this.show(this.unsaved?"saving":"");
      }
    });
  }

  refresh(canApply,{useServer=false}={}) {
    return this.run(async ()=>{
      if(!useServer && (this.unsaved || !canApply())) return false;
      const rows=await request();
      if(!canApply() || (!useServer && this.unsaved)) return false;
      const changed=useServer || Object.keys(rows).some(key=>rows[key].revision!==this.revision(key));
      if(!changed) return false;
      this.pending={};this.rows=rows;this.journal();
      this.apply(rows,true);
      this.previous=this.snapshot();
      this.show("");
      return true;
    });
  }

  async exportItems() {
    await this.flush();
    return Object.fromEntries(Object.entries(await request()).filter(([,row])=>row.value!==null).map(([key,row])=>[key,row.value]));
  }

  async importItems(items) {
    await this.flush();
    await this.refresh(()=>true);
    const changes=Object.fromEntries(Object.entries(items)
      .filter(([key])=>!Object.hasOwn(this.rows,key)).map(([key,value])=>[key,{revision:null,value}]));
    if(Object.keys(changes).length) await this.commit(changes);
    return Object.keys(changes).length;
  }
}
