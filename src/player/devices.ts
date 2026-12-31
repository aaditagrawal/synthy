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
  resumeAt?: number;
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
  // Some streams can only restart on a whole second. Advance the fractional
  // part with a muted decoder instead of repeatedly opening the same stream.
  coarseSeek?(): boolean;
  muteForSync?(muted: boolean): void;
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
export function canSkipNext(s: Live): boolean {
  return !!s.queue && (s.repeat==='all' || s.index+1<s.queue.split(',').length);
}
export function queueFields(q: LocalQueue): Fields {
  return {queue:q.queue,index:q.index,position:Math.max(0,Math.round(q.position)),duration:Math.max(0,Math.round(q.duration||0)),
    title:q.title,artist:q.artist,playing:q.playing?1:0,repeat:q.repeat,rate:q.rate||1,counted:q.counted?1:0};
}
function encode(f: Fields) {
  return Object.keys(f).map(k => k + '=' + encodeURIComponent(String(f[k]))).join('&');
}
// An automatic wall-clock correction must not move an active playhead.
const origin = Date.now() - performance.now();
const now = () => Math.round(origin + performance.now());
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
  private samples: {at:number; offset:number; elapsed:number}[]=[];
  private nextProbe=0;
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
  private correctingUntil=0;
  private measureUntil=0;
  private seekLead=0;
  private startDelay=0;
  private lostOwner=false;
  private muted=false;
  private stopping='';
  private detached=false;
  private failedOutput=false;
  private retryDetach=0;
  private settling=-1;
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
  get grouped(){return (this.state?.outputs.length??0)>1;}
  get managed(){return this.remote||this.grouped||!!this.state?.move||this.receiving;}
  get canWrite(){return (!this.loading||this.serial===this.settling) && !this.muted && !this.blocked && !this.remote;}
  position(s=this.state,plus=0) {
    if(!s)return 0;
    const p=s.position+(s.playing?Math.max(0,now()+this.offset+plus-Math.max(s.at,s.resumeAt||0))*(s.rate||1):0);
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
    const gen=this.generation;
    try{
      const url=this.addr+path;
      const headers:Record<string,string>={'Content-Type':'application/x-www-form-urlencoded'};
      if(Object.keys(auth).length)headers.Authorization='Playback '+encode(auth);
      const options={method:path==='capabilities'?'GET' as const:'POST' as const,headers,signal:controller.signal,
        credentials:'omit' as const,redirect:'error' as const,body:path==='capabilities'?undefined:encode(fields),
        ...(fields.op==='close'?{keepalive:true}:{})};
      const send=this.send;
      const response=await send(url,options);
      if(response.redirected || (response.url && response.url!==url))throw new Error('Unexpected redirect');
      if(response.status===401)throw new Error('Sign in again');
      if(response.status===429)throw new Error('Device busy. Try again.');
      if(!response.ok && response.status!==409)throw new Error('Shared playback unavailable');
      const raw=await response.text();
      if(raw.length>1100000)throw new Error('Queue is too large');
      const data=JSON.parse(raw);
      const received=now(),elapsed=received-then;
      // Authentication and watch requests include server wait time. Use
      // login only as a bootstrap estimate, then age out old RTT samples.
      if(gen===this.generation && valid(data) && data.me===this.state?.me && data.at>received+this.offset+25) {
        // Some monotonic clocks stop in suspend. Even a long poll sent
        // before sleep gives a lower bound for server time on wake.
        this.samples=[];this.offset=data.at-received;this.nextProbe=0;
      }
      if(gen===this.generation && valid(data) && fields.op!=='watch' && elapsed>=0) {
        const offset=data.at-(then+elapsed/2);
        if(path==='session'){
          if(data.me!==this.state?.me){this.samples=[];this.offset=offset;this.nextProbe=0;}
        }else if(data.me===this.state?.me && elapsed<1500){
          this.samples=this.samples.filter(x=>received-x.at<45000).slice(-11);
          this.samples.push({at:received,offset,elapsed});
          this.offset=this.samples.reduce((best,x)=>x.elapsed<=best.elapsed?x:best).offset;
          this.nextProbe=received+30000;
        }
      }
      return data;
    }finally{clearTimeout(abort)}
  }
  private async login(gen:number){
    const a=this.account;
    const credentials:Fields=a.salt?{u:a.username,t:a.token,s:a.salt}:{apiKey:a.token};
    if(this.key)credentials.key=this.key;
    const data=await this.request('session',{name:a.name,app:a.app,volume:this.engine.volume?.()??-1,timed:1},credentials);
    const secret=data.key;
    if(!valid(data)||typeof secret!=='string')throw new Error('Unexpected service');
    delete (data as {key?:string}).key;
    if(this.generation!==gen){void this.request('action',{op:'close'},{key:secret}).catch(()=>{});return;}
    this.verified=now();
    this.notice='';
    if(data.me!==this.state?.me){
      // A former leader can keep playing locally while disconnected. If
      // another device took over, retire that old output before rejoining.
      if((this.lostOwner||this.state?.owner===this.state?.me&&this.state?.owner) && data.owner && !data.outputs.includes(data.me))
        void Promise.resolve(this.engine.run(false)).catch(()=>{});
      this.clearReceiver();
      this.state=null;this.levelSeq=0;this.lastPublish=0;this.lastQueue='';this.marker='';
    }
    this.lostOwner=false;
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
        const active=s?.outputs.includes(s.me);
        const fast=s && (s.target===s.me || active&&(s.playing||s.move||this.loading));
        this.loop=setTimeout(pulse,fast?320:active?1250:s?.owner?2200:850);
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
    this.lostOwner=false;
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
    this.lostOwner=this.state.owner===this.state.me;
    this.clearReceiver(); this.state=null; this.verified=0;
    this.show('Connection lost. Check the previous device before resuming.');
  }
  private clearReceiver(){
    this.serial++;
    this.activeMove='';this.loading=false;
    if(this.blocked||this.muted)void Promise.resolve(this.engine.run(false)).catch(()=>{});
    if(this.blocked||this.muted||this.lastRate&&this.lastRate!==this.state?.rate)this.engine.rate?.(this.state?.rate||1);
    this.setMuted(false);
    this.blocked=false;this.lastRate=0;this.lastDrift=0;this.marker='';this.correctingUntil=0;
    this.seekLead=0;this.measureUntil=0;this.stopping='';this.detached=this.failedOutput=false;
  }
  private setMuted(muted:boolean){
    if(this.muted===muted)return;
    this.muted=muted;
    this.engine.muteForSync?.(muted);
  }
  private async post(op:string,extra:Fields={},ref=this.state) {
    if(!ref||!this.key)return false;
    const gen=this.generation;
    try{
      const data=await this.request('action',{op,epoch:ref.epoch,seq:ref.seq,...extra},{key:this.key});
      if(!valid(data)||gen!==this.generation||this.state?.me!==ref.me)return false;
      this.apply(data);
      if(data.error){
        if(!['progress','publish','claim','fail','level','read'].includes(op))this.show(data.error);
        return false;
      }
      return true;
    }catch{
      if(gen===this.generation&&!['progress','publish','claim','fail','level','read'].includes(op))this.show('No reply. Check the current output.');
      return false;
    }
  }
  // Pause must silence this output even while a request is in flight.
  // Invalidating the token also cancels any scheduled start or pre-roll.
  private stopHere(){
    ++this.serial;
    this.loading=false;
    void Promise.resolve(this.engine.run(false)).catch(()=>{});
    this.setMuted(false);
    this.engine.rate?.(this.state?.rate||1);
    this.lastRate=this.state?.rate||1;
  }
  /** A lost audio route is a safety stop, never a clock error to correct. */
  interrupted(){
    const s=this.state;
    if(!s||!this.managed||this.detached)return;
    if(s.owner===s.me){void this.command('pause');return;}
    if(s.target!==s.me&&!s.outputs.includes(s.me))return;
    this.detached=true;
    this.stopHere();
    this.withdraw(s);
  }
  private withdraw(s:Live){
    this.retryDetach=now()+4500;
    if(s.target===s.me)void this.post('fail',{move:s.move},s);
    else if(s.owner===s.me&&(!this.failedOutput||s.outputs.length===1))void this.command('pause');
    else void this.post('leave',{target:s.me},s);
  }
  command(op:string,extra:Fields={},current?:()=>boolean):Promise<boolean>{
    const selected=this.state;
    if(!selected)return Promise.resolve(false);
    const pause=op==='pause';
    const pendingHere=selected.playing && selected.target===selected.me && this.blocked;
    if(pause&&(selected.outputs.includes(selected.me)||pendingHere)){
      this.stopping=selected.playId;
      this.stopHere();
    }
    const run=async()=>{
      if(current&&!current())return false;
      const s=this.state;
      if(!s||s.me!==selected.me)return false;
      if(pause ? !s.owner||s.playId!==selected.playId : s.epoch!==selected.epoch)return false;
      // A drag or a row tap belongs to the occurrence the listener saw.
      if((op==='seek'||op==='skip'||op==='play')&&(selected.playId!==s.playId||selected.queue!==s.queue||selected.index!==s.index))return false;
      if(['move','join','cancel'].includes(op)&&s.move!==selected.move)return false;
      const args:Fields={...extra};
      if(['move','join','cancel'].includes(op))args.move=selected.move;
      this.show('');
      const accepted=await this.post(op,args,s);
      if(!pause||accepted)return accepted;
      const fresh=this.state;
      // Removing the leader promotes an output. A pause that crossed that
      // promotion still belongs to this exact song occurrence.
      if(!fresh||fresh.me!==s.me||!fresh.owner||fresh.playId!==s.playId)return false;
      if(!fresh.playing)return true;
      if(fresh.epoch!==s.epoch||fresh.seq!==s.seq)return this.post(op,args,fresh);
      return false;
    };
    const next=this.actions.then(run,run).finally(()=>{
      if(pause&&this.stopping===selected.playId)this.stopping='';
    });
    this.actions=next;
    return next;
  }
  share(){
    const q=this.engine.snapshot();
    if(!q?.queue){this.show('Choose a song to share first.');return Promise.resolve(false);}
    return this.command('share',{...queueFields(q),sampleAt:Math.round(now()+this.offset)});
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
    if(this.detached&&(!playingHere&&next.target!==next.me||next.owner===next.me&&!next.playing))this.detached=this.failedOutput=false;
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
    const arrived=!!this.activeMove && !active && playingHere && old?.seq===next.seq;
    if(this.activeMove && !active) {
      if(!playingHere)this.clearReceiver();
      else {this.serial++;this.loading=false;this.activeMove='';this.setMuted(false);}
    }
    if(this.detached){
      // Do not open a speaker while waiting for the leave acknowledgement.
      this.blocked=true;
    }else if(active && !(next.playing && this.stopping===next.playId)){
      if(this.activeMove!==next.move){
        if(this.activeMove)this.clearReceiver();
        this.activeMove=next.move;
        void this.receive(next,++this.serial);
      }
    }else if(playingHere){
      // A watch can combine a final change from the old owner with promotion.
      // Apply that change before allowing this output to publish its own cursor.
      const wasFollower=!!old && old.owner!==old.me && old.outputs.includes(old.me);
      // A former follower may have a small, temporary drift correction applied.
      if(next.owner===next.me && this.blocked){this.engine.rate?.(next.rate);this.lastRate=next.rate;}
      this.blocked=next.owner!==next.me;
      const marker=next.epoch+':'+next.seq;
      if(this.marker!==marker){
        this.marker=marker;
        // A confirmed target already applied this sequence. Membership
        // changes must never replay an old seek/skip on the new owner.
        if(arrived){
          this.lastRate=next.rate;this.lastDrift=0;this.lastPublish=0;
        }else if(old?.seq!==next.seq && !(next.playing&&this.stopping===next.playId) &&
          (this.blocked || wasFollower || ['skip','seek','pause','play','replace'].includes(next.action))){
          const advancing=(this.blocked||wasFollower) && next.action==='publish' && next.playing && next.position<1500 &&
            old?.playing && old.queue===next.queue && (next.index===old.index+1 ||
              old.repeat==='all' && next.index===0 && old.index===old.queue.split(',').length-1);
          void this.follow(next,++this.serial,false,advancing);
        }
      }
    }
    if(first||!old||old.rev!==next.rev||next.error) {
      const text=next.problem|| (next.target?'Connecting to '+outputName(next,next.target)+'…':'');
      this.show(text);
    }
  }
  private async waitReady(current:()=>boolean,limit:number){
    const until=now()+limit;
    while(current()&&!this.engine.snapshot()?.ready && now()<until)await wait(40);
    if(current()&&!this.engine.snapshot()?.ready)throw Error('Buffering');
  }
  // A scheduled start synchronizes play requests. The first advancing decoder
  // sample tells us when sound actually began. Settle the leader as well as
  // followers before its first progress update can move the group's clock.
  private async settleStart(s:Live,current:()=>boolean,started:number|undefined,from:number){
    // A cold network stream can spend several seconds preparing. Give an
    // advancing decoder time to catch up without publishing its old cursor.
    const until=now()+8500;
    let before=from, seeks=0, measured=false;
    let aligned=false;
    try{
      while(current()&&this.grouped&&now()<until){
        await wait(this.muted?16:70);
        if(!current()||!this.grouped)return;
        const q=this.engine.snapshot();
        if(!q)throw Error('No player');
        if(q.index!==s.index||q.queue!==s.queue){aligned=true;return;}
        if(!q.playing && s.duration>0 && this.position()>=s.duration){aligned=true;return;}
        if(!q.ready||!q.playing||q.position<=before+5)continue;
        if(started!==undefined&&!measured){
          // A per-player estimate only. An already warm decoder may start
          // faster next time, so cap the lead and keep pre-roll inaudible.
          const lag=now()-started-(q.position-from)/s.rate;
          this.startDelay=Math.max(0,Math.min(145,Math.round(lag)));
          measured=true;
        }
        const delta=this.position()-q.position;
        if(Math.abs(delta)<10){aligned=true;return;}
        if(this.muted&&Math.abs(delta)<=20)this.setMuted(false);
        const gapless=started===undefined;
        // Crossing a natural boundary has already filled the next decoder.
        // A short silent rate adjustment avoids two expensive cold seeks.
        if(gapless&&Math.abs(delta)>145&&this.engine.muteForSync)this.setMuted(true);
        if(Math.abs(delta)>(gapless?480:135)&&seeks<2){
          if(this.engine.muteForSync)this.setMuted(true);
          if(this.engine.coarseSeek?.()){
            await this.advanceMuted(()=>this.position(),true,s.rate,current);
            aligned=true;
            return;
          }
          const lead=seeks===0?0:Math.min(650,Math.max(0,delta/s.rate));
          before=this.position(undefined,lead);
          await this.engine.seek(Math.min(before,s.duration?Math.max(0,s.duration-1):Infinity));
          ++seeks;
          continue;
        }
        if(!this.engine.rate){
          if(Math.abs(delta)>95)throw Error('No accurate start');
          aligned=true;
          return;
        }
        if(Math.abs(delta)<=20)aligned=true;
        const limit=gapless?(Math.abs(delta)>140?.12:.06):.04;
        const amount=this.muted?Math.max(-.65,Math.min(.8,delta/90)):Math.max(-limit,Math.min(limit,delta/580));
        const speed=s.rate*(1+amount);
        if(Math.abs(speed-this.lastRate)>.002){this.engine.rate(speed);this.lastRate=speed;}
        before=q.position;
      }
      if(current()&&this.grouped&&!aligned)throw Error('Slow decoder');
    }finally{
      if(current()){
        if(this.lastRate!==s.rate){this.engine.rate?.(s.rate);this.lastRate=s.rate;}
        if(aligned||!this.grouped)this.setMuted(false);
      }
    }
  }
  // A fractional second cannot be expressed by OpenSubsonic timeOffset.
  // Decode the missing frames at a temporary rate with the app gain gated.
  // No second stream restart, system volume change or listen submission.
  private async advanceMuted(target:()=>number,playing:boolean,rate:number,current:()=>boolean,remaining=()=>0){
    if(!this.engine.muteForSync||!this.engine.rate||!current())throw Error('No accurate seek');
    this.setMuted(true);
    try{
      await this.waitReady(current,3000);
      if(!current())return;
      let started=!!this.engine.snapshot()?.playing;
      let retried=false;
      const until=now()+3800;
      while(current() && now()<until){
        const q=this.engine.snapshot();
        if(!q?.ready){await wait(35);continue;}
        const gap=target()-q.position;
        if(gap < -32 && !playing){
          // A delayed timer can take us past a fractional stop. Reopen the
          // whole second once and approach it more slowly, still at zero gain.
          if(retried)throw Error('Cannot reach paused position');
          retried=true;
          await this.engine.run(false);
          if(!current())return;
          started=false;
          await this.engine.seek(target());
          if(current())await this.waitReady(current,2500);
          continue;
        }
        if(Math.abs(gap)<16 || (!playing && gap<=0)){
          if(!playing && (started||q.playing))await this.engine.run(false);
          // A moving join can reach alignment during the countdown. Keep
          // it muted and tracking the leader until the agreed start.
          if(playing&&remaining()>0){
            this.engine.rate(rate);
            if(!started){started=true;await this.engine.run(true);}
            await wait(Math.min(remaining(),25));
            continue;
          }
          return;
        }
        const speed=playing?Math.min(2,Math.max(.25,rate+gap/225)):
          retried?Math.min(1,Math.max(.25,gap/155)):Math.min(1.8,Math.max(.35,gap/75));
        this.engine.rate(speed);
        if(!started){started=true;await this.engine.run(true);}
        await wait(Math.abs(gap)>120?35:12);
      }
      if(current())throw Error('Could not align stream');
    }catch(error){
      if(current())await Promise.resolve(this.engine.run(false)).catch(()=>{});
      throw error;
    }finally{
      if(current()){this.engine.rate(rate);this.lastRate=rate;this.setMuted(false);}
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
      await this.waitReady(current,12000);
      if(!current())return;
      if(!s.playing && this.engine.coarseSeek?.() && Math.abs(this.position(s)-(this.engine.snapshot()?.position??0))>16){
        await this.advanceMuted(()=>this.position(s),false,s.rate,current);
        if(!current())return;
      }
      if(!await this.post('ready',{move:s.move},s))throw new Error('Move canceled');
      if(!current())return;
      const plan=this.state!;
      if(!plan.start||plan.move!==s.move)throw new Error('Move changed');
      const remaining=()=>Math.max(0,plan.start-now()-this.offset);
      const target=this.position(plan,remaining());
      const coarse=this.engine.coarseSeek?.();
      if(plan.playing&&this.engine.cue)await this.engine.cue(target,plan.rate,remaining,current);
      else if(coarse && plan.playing){
        await this.advanceMuted(()=>this.position(),true,s.rate,current,remaining);
      }else if(!coarse && Math.abs(target-(this.engine.snapshot()?.position??0))>8)await this.engine.seek(target);
      if(!current())return;
      this.engine.rate?.(s.rate);
      await wait(remaining());
      if(!current())return;
      // Keep the new decoder silent until we see it advancing near the room
      // position. Ready and play intent alone do not imply movement.
      const gate=!!(s.playing&&!coarse&&!this.engine.cue&&this.engine.muteForSync);
      if(gate)this.setMuted(true);
      if(s.playing)await this.engine.run(true);
      if(!current())return;
      const from=now();
      let corrections=0;
      let before=this.engine.snapshot()?.position??-1;
      while(current()&&now()-from<5200){
        await wait(gate?18:90);
        if(!current())return;
        const head=this.engine.snapshot();
        if(!head?.ready||head.index!==s.index||head.queue!==s.queue||head.playing!==s.playing)continue;
        if(s.playing&&head.position<=before+10)continue;
        const delta=this.position()-head.position;
        if(gate && this.engine.rate && Math.abs(delta)>20 && (Math.abs(delta)<=150||corrections>=2)){
          const speed=s.rate*(1+Math.max(-.65,Math.min(.8,delta/90)));
          if(Math.abs(speed-this.lastRate)>.002){this.engine.rate(speed);this.lastRate=speed;}
          before=head.position;
          continue;
        }
        if(Math.abs(delta)>(s.playing?95:32)){
          if(coarse||corrections++>=2)break;
          // Account for a cold decoder on the retry. A seek to "now" can
          // otherwise finish one full startup delay late on every attempt.
          // A cold start does not imply the same cost for a buffered seek.
          // Apply only a lag seen on an actual seek to a subsequent one.
          const lead=s.playing && corrections>1?Math.max(0,Math.min(650,delta/s.rate)):0;
          before=this.position(undefined,lead);
          await this.engine.seek(Math.min(before,s.duration?Math.max(0,s.duration-1):Infinity));continue;
        }
        if(gate){this.engine.rate?.(s.rate);this.lastRate=s.rate;this.setMuted(false);}
        if(await this.post('confirm',{move:s.move,position:Math.round(head.position),playing:s.playing?1:0,
          sampleAt:Math.round(now()+this.offset)},s))return;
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
  private async follow(s:Live,token:number,correction=false,advancing=false){
    const current=()=>this.serial===token&&!!this.state?.outputs.includes(s.me);
    this.loading=true;
    try{
      if(this.muted){
        await this.engine.run(false);
        if(!current())return;
        this.setMuted(false);
      }
      let q=this.engine.snapshot();
      const scheduled=!!s.resumeAt && s.playing;
      // The old entry can still have a final block in the audio device.
      // Let the queued decoder cross the boundary before rebuilding it.
      if(advancing){
        const until=now()+420;
        while(q?.playing && q.queue===s.queue && q.index!==s.index && q.duration>0 &&
            q.duration-q.position<=600 && now()<until){
          await wait(18);
          if(!current())return;
          q=this.engine.snapshot();
        }
        // A seek at a natural boundary can lose the buffered next track and
        // cost more than the offset. Trim small differences without a cut.
        if(q?.playing && q.queue===s.queue && q.index===s.index && this.engine.rate &&
            Math.abs(this.position()-q.position)<=460){
          this.seekLead=0;this.measureUntil=0;this.correctingUntil=0;this.lastDrift=0;
          await this.settleStart(s,current,undefined,q.position);
          return;
        }
      }
      const reload=!q||q.index!==s.index||q.queue!==s.queue||s.action==='replace'&&q.title!==s.title;
      if(reload){
        await this.engine.load({...s,position:this.position(s),playing:false},current);
        if(!current())return;
        if(scheduled)await this.waitReady(current,11000);
        if(!current())return;
        q=this.engine.snapshot();
      }
      // Read the stopped playhead, not the sample taken before pause.
      if(!s.playing || scheduled && q?.playing)await this.engine.run(false);
      if(!current())return;
      q=this.engine.snapshot();
      const remaining=()=>Math.max(0,(s.resumeAt||0)-now()-this.offset);
      const pos=this.position();
      const gap=pos-(q?.position??0);
      const coarse=this.engine.coarseSeek?.();
      const needsSeek=Math.abs(gap)>(!s.playing||scheduled?8:correction?60:100);
      if(needsSeek||(!correction&&['seek','skip'].includes(s.action)&&!reload)){
        if(coarse){
          if(Math.abs(gap)>16){
            if(q?.playing)await this.engine.run(false);
            if(!current())return;
            if(gap<0||gap>1000)await this.engine.seek(pos);
            if(!current())return;
            // A scheduled seek initially has a fixed target. If preparation
            // outlasts the lead time, catch the moving playhead before unmuting.
            if(scheduled&&remaining()>0){
              await this.advanceMuted(()=>pos,false,s.rate,current);
              if(current()&&!remaining()&&this.position()-pos>16)await this.advanceMuted(()=>this.position(),true,s.rate,current);
            }else await this.advanceMuted(()=>this.position(),s.playing,s.rate,current);
          }
        }else{
          // A slow seek that repeatedly lands the same distance behind
          // needs a lead, not another identical seek on each drift check.
          const lead=correction && s.playing && gap>0?this.seekLead:0;
          this.seekLead=0;
          await this.engine.seek(Math.min(pos+lead,s.duration?Math.max(0,s.duration-1):Infinity));
          if(current())this.measureUntil=correction&&s.playing?now()+1800:0;
        }
      }
      if(!current())return;
      this.engine.rate?.(s.rate);this.lastRate=s.rate;
      // A delayed watch can miss the entire countdown. The server omits
      // resumeAt after the deadline, but a cold player still needs to catch up.
      const settle=s.playing&&!correction&&this.grouped&&(scheduled||!q?.playing||reload||s.action==='play');
      const prime=scheduled&&settle&&this.engine.muteForSync&&this.startDelay>18?
        Math.min(remaining(),this.startDelay):0;
      if(remaining()>prime)await wait(remaining()-prime);
      if(!current())return;
      const initial=this.engine.snapshot();
      const started=now();
      if(s.playing&&!initial?.playing){
        if(settle&&this.engine.muteForSync)this.setMuted(true);
        await this.engine.run(true);
        if(!current())return;
        if(remaining()>0)await wait(remaining());
      }
      if(!current())return;
      if(settle){
        this.settling=token;
        await this.settleStart(s,current,started,initial?.position??s.position);
      }
      if(!current())return;
      this.lastPublish=0;this.lastDrift=0;
      if(!correction){this.correctingUntil=0;this.seekLead=0;this.measureUntil=0;}
    }catch{
      if(!current())return;
      if(this.grouped){
        // Losing a decoder must not drag a healthy group back to its stale
        // position. Leave this output and let a peer carry on if necessary.
        this.detached=this.failedOutput=true;
        this.stopHere();
        this.withdraw(this.state!);
      }else if(this.muted)this.stopHere();
      this.show('This device could not play the shared queue.');
    }finally{if(current())this.loading=false;}
  }
  private tick(){
    const s=this.state;
    if(!s||!this.enabled)return;
    const time=now();
    if(time-this.heard>23500){this.lost();return;}
    if(this.detached){if(time>=this.retryDetach)this.withdraw(s);return;}
    if(this.stopping&&this.stopping===s.playId)return;
    if(this.loading||this.publishing||s.target===s.me)return;
    if(time>=this.nextProbe && (s.outputs.length>1||s.move||!this.samples.length)){
      this.nextProbe=time+30000;
      void this.post('read',{},s);
    }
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
      const changed=track||s.playing!==q.playing||delta>(q.playing?1000:35)||Math.abs(q.rate-s.rate)>.002||q.repeat!==s.repeat||s.title!==q.title;
      if(!changed && (!q.playing||time-this.lastPublish<2200))return;
      if(time-this.lastPublish<380 || !q.ready && s.playing && (this.grouped||!track&&!q.playing))return;
      this.lastPublish=time;
      const full=changed||this.lastQueue!==q.queue;
      this.publishing=true;
      const fields:Fields=full?queueFields(q):{playing:q.playing?1:0,position:Math.round(q.position)};
      fields.sampleAt=Math.round(time+this.offset);
      if(track&&s.queue.split(',')[s.index]===q.queue.split(',')[q.index]&&q.queue!==s.queue)(fields as Fields).edit=1;
      void this.post(full?'publish':'progress',fields,s).then(ok=>{if(ok)this.lastQueue=q.queue;}).finally(()=>{this.publishing=false;});
    }else if(s.outputs.includes(s.me)&&time-this.lastDrift>500){
      this.lastDrift=time;
      const delta=this.position(s)-q.position;
      if(!q.ready)return;
      // Two decoders can cross a natural track boundary in either order.
      // Never drag the new song back to the end of the one it replaced.
      if(s.playing&&s.duration>0&&this.position(s)>=s.duration-900&&q.queue===s.queue&&
         (q.index!==s.index||s.repeat==='one'&&q.position<1500||!q.playing))return;
      if(s.playing&&!q.playing){
        this.interrupted();
        return;
      }
      const hard=Math.abs(delta)>(s.playing?(this.engine.rate?185:65):35);
      const coarse=this.engine.coarseSeek?.();
      if(this.measureUntil && time<this.measureUntil && q.playing && s.playing){
        this.seekLead=hard?Math.max(0,Math.min(650,delta)):0;
        this.measureUntil=0;
      }
      if(q.playing!==s.playing||q.index!==s.index||q.queue!==s.queue||
          (hard && time>=this.correctingUntil && (!coarse||!s.playing||Math.abs(delta)>1200))){
        this.correctingUntil=time+4500;
        void this.follow(s,++this.serial,true);
      }else if(s.playing&&this.engine.rate){
        const limit=coarse&&hard?.10:.04;
        const rate=s.rate*(Math.abs(delta)<18?1:1+Math.max(-limit,Math.min(limit,delta/1350)));
        if(Math.abs(rate-this.lastRate)>.002){this.engine.rate(rate);this.lastRate=rate;}
      }
    }
  }
}
