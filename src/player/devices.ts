// Standalone playback client. No endpoint is contacted until the account opts in.
// The server owns output selection. Only the current output advances the shared queue.
export type LocalQueue = {
  queue: string; index: number; position: number; duration: number; playing: boolean;
  title: string; artist: string; repeat: string; rate: number;
  ready?: boolean; counted?: boolean;
};
export type Device = { id: string; name: string; app: string; volume: number; levelSeq: number };
type Fields = Record<string, string | number>;
export type Live = LocalQueue & {
  me: string; owner: string; devices: Device[]; outputs: string[]; epoch: number; seq: number;
  rev: number; at: number; playId: string; move: string; target: string; joining: boolean;
  start: number; deadline: number; problem: string; action: string; error?: string;
};
export type Endpoint = { base: string; username: string; token: string; salt: string; name: string; app: string };
export type DeviceView = { live: Live | null; pending: boolean; notice: string; enabled: boolean; remote: boolean };
export type Engine = {
  snapshot(): LocalQueue | null;
  // Resolve media in this account and load silently. Check current() after every await.
  load(queue: LocalQueue, current: () => boolean): Promise<void>;
  run(playing: boolean): Promise<void> | void;
  seek(ms: number): Promise<void> | void;
  // Optional silent pre-roll for engines with a measurable audio startup delay.
  cue?(position: number, rate: number, remaining: () => number, current: () => boolean): Promise<void>;
  rate?(rate: number): void;
  // App gain only, as a percentage. Never change hardware/system volume.
  volume?(): number;
  setVolume?(level: number): void;
  present(view: DeviceView): void;
  available?(): boolean;
};
export const offlineView: DeviceView = { live: null, pending: false, enabled: false, notice: '', remote: false };
export function outputName(live: Live, id: string): string {
  const item = live.devices.find(d => d.id === id);
  if (!item) return 'Offline';
  return item.name + (live.devices.some(d => d.id !== id && d.name === item.name) ? ' · ' + id.slice(-4) : '');
}
export function outputLabel(s: Live): string {
  return (s.playing ? 'Playing on ' : 'Paused on ') + s.outputs.map(id => outputName(s,id)).join(' + ');
}
export function queueFields(q: LocalQueue): Fields {
  return {queue:q.queue,index:q.index,position:Math.max(0,Math.round(q.position)),duration:Math.max(0,Math.round(q.duration||0)),
    title:q.title,artist:q.artist,playing:q.playing?1:0,repeat:q.repeat,rate:q.rate||1,counted:q.counted?1:0};
}
function encode(f: Fields) {
  return Object.keys(f).map(k => k + '=' + encodeURIComponent(String(f[k]))).join('&');
}
const now = () => Date.now();
const wait = (ms:number) => new Promise<void>(r => setTimeout(r,ms));
function valid(a: unknown): a is Live {
  const s=a as Live;
  return !!s && typeof s.me==='string' && typeof s.queue==='string' && typeof s.rev==='number' &&
    typeof s.at==='number' && Array.isArray(s.devices) && Array.isArray(s.outputs) && typeof s.owner==='string';
}
export class Devices {
  private key='';
  private addr='';
  private state: Live|null=null;
  private enabled=false;
  private notice='';
  private offset=0;
  private sample=Infinity;
  private verified=0;
  private heard=0;
  private publishing=false;
  private blocked=false;
  private loading=false;
  private activeMove='';
  private serial=0;
  private marker='';
  private lastPublish=0;
  private lastQueue='';
  private lastDrift=0;
  private lastRate=0;
  private levelSeq=0;
  private nextLevel=0;
  private loop?: ReturnType<typeof setTimeout>;
  private generation=0;
  private actions: Promise<unknown>=Promise.resolve();
  constructor(private account: Endpoint,private engine: Engine,private send: typeof fetch=fetch) {}
  get live() {return this.state;}
  get connected(){return this.enabled && this.state!==null;}
  get remote(){const s=this.state;return !!s && !!s.owner && s.owner!==s.me;}
  get receiving(){return this.blocked||this.loading;}
  get controller(){return this.remote;}
  get canWrite(){return !this.loading && !this.blocked && !this.remote;}
  position(s=this.state,plus=0) {
    if(!s)return 0;
    const p=s.position+(s.playing?Math.max(0,now()+this.offset+plus-s.at)*(s.rate||1):0);
    return Math.max(0,Math.round(s.duration?Math.min(p,s.duration):p));
  }
  private show(message=this.notice) {
    this.notice=message;
    this.engine.present({live:this.state,notice:message,enabled:this.enabled,pending:this.enabled&&!this.state,remote:this.remote});
  }
  private async request(path:string, fields:Fields, auth:Fields={}, ms=5500) {
    const controller=new AbortController();
    const abort=setTimeout(()=>controller.abort(),ms);
    const then=now();
    try{
      const url=this.addr+path;
      const headers:Record<string,string>={'Content-Type':'application/x-www-form-urlencoded'};
      if(Object.keys(auth).length)headers.Authorization='Playback '+encode(auth);
      const options={method:path==='capabilities'?'GET' as const:'POST' as const,headers,signal:controller.signal,
        credentials:'omit' as const,redirect:'error' as const,body:path==='capabilities'?undefined:encode(fields)};
      const send=this.send;
      const response=await send(url,options);
      if(response.redirected || (response.url && response.url!==url))throw new Error('Unexpected redirect');
      if(response.status===401)throw new Error('Sign in again');
      if(response.status===429)throw new Error('Device busy. Try again.');
      if(!response.ok && response.status!==409)throw new Error('Shared playback unavailable');
      const raw=await response.text();
      if(raw.length>1100000)throw new Error('Queue is too large');
      const data=JSON.parse(raw);
      const elapsed=now()-then;
      // A long poll includes server wait time. Only use immediate responses for clock offset.
      if(valid(data) && fields.op!=='watch' && elapsed>=0 && (elapsed<this.sample||this.sample>500&&elapsed<1000)) {
        this.offset=data.at-(then+elapsed/2);this.sample=elapsed;
      }
      return data;
    }finally{clearTimeout(abort)}
  }
  private async login(gen:number){
    const a=this.account;
    const credentials:Fields=a.salt?{u:a.username,t:a.token,s:a.salt}:{apiKey:a.token};
    if(this.key)credentials.key=this.key;
    const data=await this.request('session',{name:a.name,app:a.app,volume:this.engine.volume?.()??-1},credentials);
    const secret=data.key;
    if(!valid(data)||typeof secret!=='string')throw new Error('Unexpected service');
    delete (data as {key?:string}).key;
    if(this.generation!==gen){void this.request('action',{op:'close'},{key:secret}).catch(()=>{});return;}
    this.verified=now();
    this.notice='';
    if(data.me!==this.state?.me){
      this.clearReceiver();
      this.state=null;this.levelSeq=0;this.lastPublish=0;this.lastQueue='';this.marker='';
    }
    this.key=secret;
    this.apply(data);
  }
  async start() {
    if(this.enabled)return;
    const base=this.account.base.replace(/\/+$/,'');
    const origin=/^(https:\/\/[^/?#@]+)(?:\/[^?#]*)?$/.exec(base)?.[1];
    if(!origin){this.show('Shared playback needs a secure HTTPS server.');return;}
    this.addr=base+'/__connect/v1/';
    this.enabled=true;
    const gen=++this.generation;
    this.show('Looking for devices…');
    try {
      const info=await this.request('capabilities',{}, {},3500);
      if(this.generation!==gen)return;
      if(info.protocol!=='navidrome-devices'||info.version!==1||info.origin!==origin||!info.features?.includes('move'))throw new Error('Unsupported');
      this.notice='';
      await this.login(gen);
      if(this.generation!==gen)return;
      const pulse=()=>{
        if(this.generation!==gen)return;
        try {this.tick();} catch {this.show('Waiting for the player.');}
        const s=this.state;
        const fast=s && (s.target===s.me || s.outputs.includes(s.me));
        this.loop=setTimeout(pulse,fast?320:s?.owner?2200:850);
      };
      pulse();
      void this.watch(gen);
    } catch {
      if(this.generation===gen){this.enabled=false;this.show('Shared playback is unavailable. Local playback still works.');}
    }
  }
  close() {
    ++this.generation;
    this.enabled=false;
    if(this.loop!=null)clearTimeout(this.loop);
    const key=this.key;this.key='';
    this.clearReceiver();
    this.state=null;
    this.show('');
    if(key)void this.request('action',{op:'close'},{key},2400).catch(()=>{});
  }
  private async watch(gen:number){
    let delay=700;
    while(gen===this.generation){
      try{
        if(now()-this.verified>220000 || !this.key)await this.login(gen);
        if(gen!==this.generation)return;
        const data=await this.request('action',{op:'watch',since:this.state?.rev??-1},{key:this.key},14500);
        if(gen!==this.generation)return;
        if(!valid(data))throw new Error('Invalid response');
        delay=700;
        this.apply(data);
      }catch (err) {
        if(gen!==this.generation)return;
        if((err as Error).message==='Sign in again')this.verified=0;
        if(now()-this.heard>15500)this.lost();
        await wait(delay);delay=Math.min(12000,delay*2);
      }
    }
  }
  private lost(){
    if(!this.state)return;
    this.clearReceiver(); this.state=null; this.verified=0;
    this.show('Connection lost. Check the previous device before resuming.');
  }
  private clearReceiver(){
    this.serial++;
    this.activeMove='';this.loading=false;
    if(this.blocked){void Promise.resolve(this.engine.run(false)).catch(()=>{});this.engine.rate?.(this.state?.rate||1);}
    this.blocked=false;this.lastRate=0;
  }
  private async post(op:string,extra:Fields={},ref=this.state) {
    if(!ref||!this.key)return false;
    const gen=this.generation;
    try{
      const data=await this.request('action',{op,epoch:ref.epoch,seq:ref.seq,...extra},{key:this.key});
      if(!valid(data)||gen!==this.generation||this.state?.me!==ref.me)return false;
      this.apply(data);
      if(data.error){
        if(!['progress','publish','claim','fail','level'].includes(op))this.show(data.error);
        return false;
      }
      return true;
    }catch{
      if(gen===this.generation&&!['progress','publish','claim','fail','level'].includes(op))this.show('No reply. Check the current output.');
      return false;
    }
  }
  command(op:string,extra:Fields={}):Promise<boolean>{
    const selected=this.state;
    if(!selected)return Promise.resolve(false);
    const run=async()=>{
      const s=this.state;
      if(!s||s.me!==selected.me||s.epoch!==selected.epoch)return false;
      const args:Fields={...extra};
      if(['move','join','cancel'].includes(op))args.move=selected.move;
      this.show('');
      return this.post(op,args,s);
    };
    const next=this.actions.then(run,run);
    this.actions=next;
    return next;
  }
  share(){
    const q=this.engine.snapshot();
    if(!q?.queue){this.show('Choose a song to share first.');return Promise.resolve(false);}
    return this.command('share',queueFields(q));
  }
  async claim(songId:string){
    const s=this.state;
    if(!this.canWrite)return false;
    if(!s?.owner)return true;
    if(s.queue.split(',')[s.index]!==songId||s.counted)return false;
    return this.post('claim',{playId:s.playId},s);
  }
  private apply(next:Live){
    this.heard=now();
    const old=this.state;
    if(old && (next.me!==old.me||next.rev<old.rev||next.rev===old.rev&&next.at<old.at))return;
    const first=!old;
    this.state=next;
    const playingHere=next.outputs.includes(next.me);
    if(next.owner===next.me && next.move && old?.move!==next.move)this.lastPublish=0;
    const self=next.devices.find(d=>d.id===next.me);
    if(self && self.levelSeq>this.levelSeq && self.volume>=0 && self.volume<=100) {
      this.levelSeq=self.levelSeq;
      if(playingHere)this.engine.setVolume?.(self.volume);
      this.nextLevel=now()+1200;
    }
    const active=next.me===next.target&&!!next.move;
    if(old?.outputs.includes(next.me)&&!playingHere) {
      if(old.owner===old.me&&next.action!=='end')void Promise.resolve(this.engine.run(false)).catch(()=>{});
      this.clearReceiver();
    }
    if(this.activeMove && !active) {
      if(!playingHere)this.clearReceiver();
      else {this.serial++;this.loading=false;this.activeMove='';}
    }
    if(active){
      if(this.activeMove!==next.move){
        this.activeMove=next.move;
        void this.receive(next,++this.serial);
      }
    }else if(playingHere){
      // A former follower may have a small, temporary drift correction applied.
      if(next.owner===next.me && this.blocked){this.engine.rate?.(next.rate);this.lastRate=next.rate;}
      this.blocked=next.owner!==next.me;
      const marker=next.epoch+':'+next.seq;
      if(this.marker!==marker){
        this.marker=marker;
        if(this.blocked || ['skip','seek','pause','play','replace'].includes(next.action)){
          void this.follow(next,++this.serial);
        }
      }
    }
    if(first||!old||old.rev!==next.rev||next.error) {
      const text=next.problem|| (next.target?'Connecting to '+outputName(next,next.target)+'…':'');
      this.show(text);
    }
  }
  private async receive(s:Live,token:number){
    const current=()=>this.serial===token && this.state?.move===s.move && this.state?.target===s.me;
    const q=this.engine.snapshot();
    if((q?.playing&&!this.blocked)||this.engine.available?.()===false){
      this.show('Pause local playback or open the app to receive.');
      await this.post('fail',{move:s.move},s);return;
    }
    this.loading=this.blocked=true;
    try {
      await this.engine.load({...s,position:this.position(s),playing:false},current);
      if(!current())return;
      const until=now()+12000;
      while(!this.engine.snapshot()?.ready&&current()&&now()<until)await wait(80);
      if(!current())return;
      if(!this.engine.snapshot()?.ready)throw new Error('Buffering');
      if(!await this.post('ready',{move:s.move},s))throw new Error('Move canceled');
      if(!current())return;
      const plan=this.state!;
      if(!plan.start||plan.move!==s.move)throw new Error('Move changed');
      const remaining=()=>Math.max(0,plan.start-now()-this.offset);
      const target=this.position(plan,remaining());
      if(plan.playing&&this.engine.cue)await this.engine.cue(target,plan.rate,remaining,current);
      else await this.engine.seek(target);
      if(!current())return;
      this.engine.rate?.(s.rate);
      await wait(remaining());
      if(!current())return;
      if(s.playing)await this.engine.run(true);
      const from=now();
      let before=this.engine.snapshot()?.position??-1;
      while(current()&&now()-from<4200){
        await wait(90);
        if(!current())return;
        const head=this.engine.snapshot();
        if(!head?.ready||head.index!==s.index||head.playing!==s.playing)continue;
        if(s.playing&&head.position<=before+10)continue;
        const delta=Math.abs(head.position-this.position());
        if(delta>650){
          before=this.position();await this.engine.seek(before);continue;
        }
        if(await this.post('confirm',{move:s.move,position:Math.round(head.position),playing:s.playing?1:0},s))return;
        if(this.state?.outputs.includes(s.me))return;
        break;
      }
      throw new Error('No output');
    }catch{
      if(!current())return;
      await Promise.resolve(this.engine.run(false)).catch(()=>{});
      if(current())await this.post('fail',{move:s.move},s);
      if(current())this.clearReceiver();
    }
  }
  private async follow(s:Live,token:number){
    const current=()=>this.serial===token&&!!this.state?.outputs.includes(s.me);
    this.loading=true;
    try{
      let q=this.engine.snapshot();
      if(!q||q.index!==s.index||q.queue!==s.queue||s.action==='replace'&&q.title!==s.title){
        await this.engine.load({...s,position:this.position(s),playing:false},current);
        if(!current())return;
        q=this.engine.snapshot();
      }
      if(!s.playing&&q?.playing)await this.engine.run(false);
      if(!current())return;
      const pos=this.position();
      if(s.action==='seek'||s.action==='skip'||Math.abs((q?.position??0)-pos)>160)await this.engine.seek(pos);
      if(!current())return;
      this.engine.rate?.(s.rate);this.lastRate=s.rate;
      if(s.playing&&!this.engine.snapshot()?.playing)await this.engine.run(true);
      this.lastPublish=0;
    }catch{
      if(!current())return;
      this.show('This device could not play the shared queue.');
      if(this.blocked)void this.command('leave',{target:s.me});
    }finally{if(current())this.loading=false;}
  }
  private tick(){
    const s=this.state;
    if(!s||!this.enabled)return;
    const time=now();
    if(time-this.heard>23500){this.lost();return;}
    if(this.loading||this.publishing||s.target===s.me)return;
    if(time>=this.nextLevel && this.engine.volume){
      this.nextLevel=time+1250;
      const mine=s.devices.find(d=>d.id===s.me);
      const volume=this.engine.volume();
      if(mine && volume>=0 && volume!==mine.volume)void this.post('level',{volume,levelSeq:mine.levelSeq},s);
    }
    if(s.owner && s.owner!==s.me && !s.outputs.includes(s.me))return;
    const q=this.engine.snapshot();
    if(!s.owner){
      if(q?.playing&&q.queue&&!s.problem&&s.action!=='end'&&time-this.lastPublish>2500){
        this.lastPublish=time;
        this.publishing=true;void this.share().finally(()=>{this.publishing=false;});
      }
      return;
    }
    if(!q)return;
    if(s.owner===s.me){
      const track=q.index!==s.index||q.queue!==s.queue;
      const delta=Math.abs(this.position(s)-q.position);
      const changed=track||s.playing!==q.playing||delta>1000||q.rate!==s.rate||q.repeat!==s.repeat||s.title!==q.title;
      if(!changed && (!q.playing||time-this.lastPublish<2200))return;
      if(time-this.lastPublish<380 || !q.ready && !track && s.playing && !q.playing)return;
      this.lastPublish=time;
      const full=changed||this.lastQueue!==q.queue;
      this.publishing=true;
      const fields=full?queueFields(q):{playing:q.playing?1:0,position:Math.round(q.position)};
      if(track&&s.queue.split(',')[s.index]===q.queue.split(',')[q.index]&&q.queue!==s.queue)(fields as Fields).edit=1;
      void this.post(full?'publish':'progress',fields,s).then(ok=>{if(ok)this.lastQueue=q.queue;}).finally(()=>{this.publishing=false;});
    }else if(s.outputs.includes(s.me)&&time-this.lastDrift>1150){
      this.lastDrift=time;
      const delta=this.position(s)-q.position;
      if(!q.ready)return;
      if(q.playing!==s.playing||q.index!==s.index||q.queue!==s.queue||Math.abs(delta)>210){
        void this.follow(s,++this.serial);
      }else if(s.playing&&this.engine.rate){
        const rate=s.rate*(Math.abs(delta)<28?1:1+Math.max(-0.025,Math.min(0.025,delta/4000)));
        if(Math.abs(rate-this.lastRate)>.002){this.engine.rate(rate);this.lastRate=rate;}
      }
    }
  }
}
