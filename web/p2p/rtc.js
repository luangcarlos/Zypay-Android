import { iceServers } from './config.js';

function gather(pc) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      clearTimeout(settled);
      pc.removeEventListener('icecandidate',candidate);
      pc.removeEventListener('icegatheringstatechange', changed);
      resolve();
    };
    const changed = () => { if (pc.iceGatheringState === 'complete') finish(); };
    let settled;
    const candidate=event=>{
      if (event.candidate?.type==='srflx' && !settled) settled=setTimeout(finish,250);
    };
    pc.addEventListener('icecandidate',candidate);
    // Não esperar o último STUN para iniciar a negociação. Rotas tardias
    // seguem em lotes cifrados associados ao mesmo ticket (trickle ICE).
    const timer = setTimeout(finish, 1800);
    pc.addEventListener('icegatheringstatechange', changed);
  });
}

export class Link {
  constructor(node, id, ticket = crypto.randomUUID()) {
    this.node = node;
    this.id = id;
    this.ticket = ticket;
    const servers=iceServers(node.card?.via,node.cards.get(id)?.via);
    this.pc = new RTCPeerConnection({ iceServers:servers, bundlePolicy: 'max-bundle' });
    this.localCandidates = [];
    this.localSeen = new Set();
    this.replays = new Set();
    this.remoteCandidates = [];
    this.remoteSeen = new Set();
    this.pc.onicecandidate = ({candidate}) => {
      if (!candidate || this.opened || !this.current() || this.localSeen.size>=32 ||
          this.localSeen.has(candidate.candidate)) return;
      this.localSeen.add(candidate.candidate);
      this.localCandidates.push({candidate:candidate.candidate,sdpMid:candidate.sdpMid,
        sdpMLineIndex:candidate.sdpMLineIndex});
      this.scheduleCandidates();
    };
    this.deadline = Date.now() + (node.bootstrap.roster.size >= 512 ? 47000 : 36000);
    this.pc.onconnectionstatechange = this.pc.oniceconnectionstatechange = () => {
      if (!this.current()) return;
      const states=[this.pc.connectionState,this.pc.iceConnectionState];
      if (states.includes('closed') || (states.includes('failed') && !this.opened)) return this.drop();
      // Um canal já aberto tenta reiniciar a rota ICE antes de ser descartado. O
      // canal de dados DTLS/SCTP continua o mesmo, sem refazer a negociação inteira.
      if (states.includes('failed')) {
        this.failedAt ||= Date.now();
        this.restart();
      } else if (states.includes('disconnected')) {
        this.failedAt ||= Date.now();
        clearTimeout(this.restartTimer);
        if (this.opened) this.restartTimer=setTimeout(()=>this.restart(),2500);
      } else if (states.includes('connected') || states.includes('completed')) {
        if (this.restarting && this.failedAt) this.node.log('Rota WebRTC recuperada com ' + id.slice(0, 12) + '.');
        this.failedAt = 0;
        this.restarting = 0;
        clearTimeout(this.restartTimer);
        clearTimeout(this.restartRetry);
      }
      this.node.changed();
    };
    this.pc.ondatachannel=event=>event.channel.close();
    // Identificador de canal negociado por ambos os lados. Nenhum canal adicional é aceito.
    const dc = this.dc = this.pc.createDataChannel('zy2', { negotiated: true, id: 0 });
    dc.onopen = () => {
      if (!this.current()) return;
      clearTimeout(this.retryOffer);
      clearTimeout(this.sendTimer);
      this.stopReplays();
      this.opened = true;
      this.openedAt = Date.now();
      this.node.sessions.upgrade(id);
      this.node.retry.delete(id);
      this.measure(Date.now());
      this.node.log('Canal WebRTC aberto com ' + id.slice(0, 12) + '.');
      this.snapshot();
    };
    dc.onclose = dc.onerror = () => this.drop();
    this.queue = Promise.resolve();
    this.pending = 0;
    this.credits = 128;
    this.creditTime = Date.now();
    dc.onmessage = e => {
      const now = Date.now();
      this.credits = Math.min(128, this.credits + Math.max(0,now-this.creditTime) / 25);
      this.creditTime = now;
      if (typeof e.data !== 'string' || e.data.length > 48000 || --this.credits < 0 || this.pending >= 128) {
        this.violation();
        return this.drop();
      }
      this.pending++;
      this.queue = this.queue.then(() => {
        if (!this.current()) return;
        const msg = JSON.parse(e.data);
        if (msg.type === 'ping' && typeof msg.token === 'string' && msg.token.length === 36) {
          this.send({ type: 'pong', token: msg.token });
        } else if (msg.type === 'pong') {
          if (this.ping && this.ping === msg.token) {
            node.quality.sample(id, performance.now() - this.sentAt);
            this.ping = null;
            this.missed = 0;
            node.changed();
          }
        } else return node.receive(this, msg);
      }).catch(() => this.violation()).finally(() => this.pending--);
    };
  }

  current() { return this.node.links.get(this.id) === this; }
  get ready() { return this.dc.readyState === 'open' && !this.failedAt; }

  violation() {
    this.node.quality.violation(this.id);
    if (this.node.quality.blocked(this.id)) this.drop();
  }

  measure(now) {
    if (this.nextPing > now && this.nextPing-now<=15000) return;
    // Após suspensão, verificar novamente antes de descartar um canal saudável.
    if (this.ping && now-this.nextPing<10000 && now>=this.nextPing) {
      this.node.quality.failure(this.id);
      this.missed=(this.missed||0)+1;
      if (this.missed>=3) return this.drop();
    } else this.missed=0;
    this.nextPing = now + 15000;
    this.ping = crypto.randomUUID();
    this.sentAt = performance.now();
    this.send({ type: 'ping', token: this.ping });
  }

  // Somente o menor ID oferece o reinício, evitando colisão de ofertas.
  async restart() {
    const pc=this.pc;
    if (!this.current() || !this.opened || !this.failedAt || this.restarting || this.node.id > this.id ||
        pc.signalingState !== 'stable') return;
    this.restarting = Date.now();
    try {
      await pc.setLocalDescription(await pc.createOffer({ iceRestart: true }));
      await gather(pc);
      if (!this.current() || !this.failedAt) return;
      const packet = { ticket: this.ticket, type: 'restart', sdp: pc.localDescription.sdp };
      this.node.log('Reiniciando rota WebRTC com ' + this.id.slice(0, 12) + '.');
      await this.node.signal(this.id, packet);
      this.restartRetry = setTimeout(() => {
        if (this.current() && this.failedAt && pc.signalingState === 'have-local-offer')
          this.node.signal(this.id, packet).catch(() => {});
      }, 6000);
    } catch { this.drop(); }
  }

  async restartAnswer(sdp) {
    const pc=this.pc;
    if (!this.current() || !this.opened || typeof sdp!=='string') return;
    // Oferta repetida: reenviar a mesma resposta.
    if (this.restartReply && pc.remoteDescription?.sdp === sdp) {
      return this.node.signal(this.id, this.restartReply).catch(() => {});
    }
    if (pc.signalingState !== 'stable' || this.answering) return;
    this.answering = true;
    try {
      this.restarting = Date.now();
      await pc.setRemoteDescription({ type: 'offer', sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      await gather(pc);
      if (!this.current()) return;
      this.restartReply = { ticket: this.ticket, type: 'restart-answer', sdp: pc.localDescription.sdp };
      await this.node.signal(this.id, this.restartReply);
    } catch { this.drop(); }
    finally { this.answering = false; }
  }

  async restartDone(sdp) {
    if (!this.current() || this.pc.signalingState !== 'have-local-offer' || typeof sdp!=='string') return;
    try { await this.pc.setRemoteDescription({ type: 'answer', sdp }); }
    catch { this.drop(); }
  }

  scheduleCandidates() {
    if (!this.descriptionSent || this.sendTimer || this.opened || !this.current()) return;
    this.sendTimer=setTimeout(()=>{
      this.sendTimer=null;
      if (!this.current() || this.opened) return;
      const batch=this.localCandidates.splice(0,12)
        .filter(c=>!this.description.sdp.includes('a='+c.candidate+'\r\n'));
      if (batch.length) {
        const packet={ticket:this.ticket,type:'ice',sdp:JSON.stringify(batch)};
        const send=()=>this.node.signal(this.id,packet).catch(()=>{});
        send();
        const retry=setTimeout(()=>{
          this.replays.delete(retry);
          if (this.current() && !this.opened) send();
        },4500+Math.random()*800);
        this.replays.add(retry);
      }
      if (this.localCandidates.length) this.scheduleCandidates();
    },180);
  }

  stopReplays() {
    for (const timer of this.replays) clearTimeout(timer);
    this.replays.clear();
    this.localCandidates.length=0;
    this.remoteCandidates.length=0;
  }

  addCandidates(raw) {
    if (this.opened || raw.length>16000) return;
    const batch=JSON.parse(raw);
    if (!Array.isArray(batch) || batch.length>12) return;
    for (const c of batch) {
      if (this.remoteSeen.size>=32) break;
      if (typeof c?.candidate!=='string' || !/^candidate:[\x20-\x7e]{1,1024}$/.test(c.candidate) ||
          this.remoteSeen.has(c.candidate) || !(c.sdpMLineIndex===0 || c.sdpMLineIndex==null && c.sdpMid!=null) ||
          !(c.sdpMid===null || typeof c.sdpMid==='string' && c.sdpMid.length<=64)) continue;
      this.remoteSeen.add(c.candidate);
      this.remoteCandidates.push({candidate:c.candidate,sdpMid:c.sdpMid,sdpMLineIndex:0});
    }
    this.flushCandidates();
  }

  flushCandidates() {
    if (!this.pc.remoteDescription || !this.current()) return;
    for (const c of this.remoteCandidates.splice(0)) {
      if (!this.pc.remoteDescription.sdp.includes('a='+c.candidate+'\r\n'))
        this.pc.addIceCandidate(c).catch(()=>{});
    }
  }

  async answer(sdp) {
    if (this.pc.signalingState!=='have-local-offer' || this.applyingAnswer) return;
    this.applyingAnswer=true;
    try {
      await this.pc.setRemoteDescription({type:'answer',sdp});
      clearTimeout(this.retryOffer);
      this.flushCandidates();
    } catch { this.drop(); }
  }

  repeat() {
    if (!this.current() || this.opened || !this.descriptionSent || this.repeated) return;
    this.repeated=true;
    // O SDP local agora inclui as rotas que chegaram depois da primeira coleta.
    const {type,sdp}=this.pc.localDescription;
    this.node.signal(this.id,{ticket:this.ticket,type,sdp}).catch(()=>{});
  }

  async negotiate(offer) {
    try {
      const pc = this.pc;
      if (offer) {
        await pc.setRemoteDescription({ type: 'offer', sdp: offer });
        this.flushCandidates();
      }
      await pc.setLocalDescription(offer ? await pc.createAnswer() : await pc.createOffer());
      await gather(pc);
      if (!this.current()) return;
      const { type, sdp } = pc.localDescription;
      this.description={ticket:this.ticket,type,sdp};
      await this.node.signal(this.id,this.description);
      if (!this.current() || this.opened) return;
      this.descriptionSent=true;
      this.scheduleCandidates();
      if (!offer && !pc.remoteDescription) this.retryOffer=setTimeout(()=>{
        if (!pc.remoteDescription) this.repeat();
      },9000);
    } catch {
      this.drop();
    }
  }

  send(message) {
    if (!this.ready || this.dc.bufferedAmount > 512 * 1024) return false;
    try { this.dc.send(JSON.stringify(message)); return true; }
    catch { return false; }
  }

  // Transmissão incremental. Pares no mesmo diretório já recebem as presenças
  // atuais do PHP. Não duplicar a lista inteira a cada canal novo.
  async snapshot() {
    const n=this.node, b=n.bootstrap, boots=[...n.verified], cards=[];
    if (n.card && n.verified.has(n.card.via)) cards.push(n.card);
    const cursor=n.cards.values();
    let batches=0,left=n.cards.size;
    while (this.current() && (left || cards.length || boots.length)) {
      for (let scanned=0;left && cards.length<16 && scanned<256;scanned++) {
        const {value:card,done}=cursor.next();
        if (done) {left=0;break;}
        left--;
        if (card.id===this.id || !Number.isInteger(card.work) || !n.verified.has(card.via)) continue;
        if (b.complete && card.via===b.url && (b.grouped || b.roster.has(card.id)) && n.cards.get(this.id)?.via===b.url) continue;
        cards.push(card);
      }
      if (!cards.length && !boots.length) {
        await new Promise(resolve=>setTimeout(resolve,10));
        continue;
      }
      if (!this.send({ type: 'directory', cards, boots: boots.slice(-16) })) {
        await new Promise(resolve => setTimeout(resolve, 500));
        continue;
      }
      cards.length=0;
      boots.splice(-16);
      if (++batches>=4) await new Promise(resolve => setTimeout(resolve, 500));
    }
  }

  drop(retry = true) {
    if (!this.current()) return;
    const n = this.node;
    if (retry && !this.opened) {
      const local=this.pc.localDescription, remote=this.pc.remoteDescription;
      const reason=!local?'Falha ao preparar WebRTC':!remote?'Sem resposta à oferta WebRTC':
        !local.sdp.includes(' typ srflx')?'Sem rota direta. STUN não encontrou endereço externo local':
        !remote.sdp.includes(' typ srflx')?'Sem rota direta. O outro nó não anunciou endereço STUN':
        'Não foi possível estabelecer rota direta entre as redes';
      n.log(reason+' ('+this.id.slice(0,12)+').');
    }
    n.links.delete(this.id);
    clearTimeout(this.sendTimer);
    clearTimeout(this.retryOffer);
    clearTimeout(this.restartTimer);
    clearTimeout(this.restartRetry);
    this.pc.onicecandidate=null;
    this.stopReplays();
    this.pc.oniceconnectionstatechange=this.pc.ondatachannel=null;
    this.dc.onmessage=this.dc.onopen=this.dc.onclose = this.dc.onerror = this.pc.onconnectionstatechange = null;
    this.dc.close();
    this.pc.close();
    if (retry) {
      if (!this.opened || this.failedAt) n.quality.failure(this.id);
      n.retry.set(this.id, Date.now() + (this.opened ? 6500 : 14000) + Math.random() * 1500);
    }
    n.log((this.opened ? 'Canal encerrado com ' : 'Negociação encerrada com ') + this.id.slice(0, 12) + '.');
    n.schedule();
  }
}
