const noteInfo = {
  C4:{label:"ド",freq:261.63}, D4:{label:"レ",freq:293.66}, E4:{label:"ミ",freq:329.63},
  F4:{label:"ファ",freq:349.23}, G4:{label:"ソ",freq:392.00}, A4:{label:"ラ",freq:440.00},
  B4:{label:"シ",freq:493.88}, C5:{label:"高いド",freq:523.25}
};
let audioCtx = null, activeOscillators = [], sequence = [], phrases = [], isPlaying = false;
let micStream = null, micContext = null, analyser = null, micFrame = null;

const $ = id => document.getElementById(id);
const tempo = $("tempo"), rhythm = $("rhythm");
const beatSeconds = () => 60 / Number(tempo.value);

function getAudioContext() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === "suspended") audioCtx.resume();
  return audioCtx;
}
function playTone(note, durationBeats = 0.8) {
  const ctx = getAudioContext();
  const info = noteInfo[note];
  if (!info) return;
  const now = ctx.currentTime;
  const duration = Math.max(0.12, beatSeconds() * durationBeats);
  const master = ctx.createGain();
  master.gain.setValueAtTime(0.0001, now);
  master.gain.exponentialRampToValueAtTime(0.22, now + 0.012);
  master.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  master.connect(ctx.destination);

  // 複数の倍音を重ねた、ピアノ風の短い音色
  [1, 2, 3, 4].forEach((multiple, index) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = index === 0 ? "triangle" : "sine";
    osc.frequency.value = info.freq * multiple;
    gain.gain.value = [1, 0.24, 0.09, 0.035][index];
    osc.connect(gain); gain.connect(master);
    osc.start(now); osc.stop(now + duration + 0.03);
    activeOscillators.push(osc);
  });
}
function stopPlayback() {
  activeOscillators.forEach(o => { try { o.stop(); } catch (_) {} });
  activeOscillators = [];
  isPlaying = false;
}
function renderSequence() {
  const area = $("sequence");
  $("noteCount").textContent = `${sequence.length} 音`;
  if (!sequence.length) {
    area.innerHTML = '<p class="empty">まだ音符がありません。上のボタンから入力してください。</p>';
    return;
  }
  area.innerHTML = "";
  sequence.forEach((item, index) => {
    const chip = document.createElement("button");
    chip.className = "note-chip";
    chip.title = "タップして削除";
    chip.innerHTML = `<strong>${noteInfo[item.note].label}</strong><small>${item.rhythmLabel}</small>`;
    chip.addEventListener("click", () => { sequence.splice(index,1); renderSequence(); });
    area.appendChild(chip);
  });
}
function currentRhythm() {
  const value = Number(rhythm.value);
  return {beats:value, label:value === 0.5 ? "8分" : value === 2 ? "2分" : "4分"};
}
async function playItems(items) {
  if (!items.length || isPlaying) return;
  getAudioContext(); isPlaying = true;
  for (const item of items) {
    if (!isPlaying) break;
    playTone(item.note, item.beats * 0.92);
    await new Promise(resolve => setTimeout(resolve, beatSeconds() * item.beats * 1000));
  }
  isPlaying = false;
}
$("noteButtons").addEventListener("click", event => {
  const button = event.target.closest("button[data-note]");
  if (!button) return;
  const note = button.dataset.note, r = currentRhythm();
  playTone(note, r.beats * 0.9);
  sequence.push({note, beats:r.beats, rhythmLabel:r.label});
  renderSequence();
});
$("tempo").addEventListener("input", () => $("tempoValue").textContent = tempo.value);
$("playBtn").addEventListener("click", () => playItems(sequence));
$("stopBtn").addEventListener("click", stopPlayback);
$("clearBtn").addEventListener("click", () => { stopPlayback(); sequence=[]; renderSequence(); });
$("undoBtn").addEventListener("click", () => { sequence.pop(); renderSequence(); });
$("savePhraseBtn").addEventListener("click", () => {
  if (!sequence.length) { alert("先に音符を入力してください。"); return; }
  phrases.push(sequence.map(item => ({...item})));
  sequence=[]; renderSequence(); renderPhrases();
});
function renderPhrases() {
  const area=$("phrases");
  if (!phrases.length) { area.innerHTML='<p class="empty">保存したフレーズはここに表示されます。</p>'; return; }
  area.innerHTML="";
  phrases.forEach((phrase,index) => {
    const row=document.createElement("div"); row.className="phrase-row";
    const info=document.createElement("div"); info.className="phrase-info";
    const labels=phrase.map(n=>noteInfo[n.note].label).join("・");
    info.innerHTML=`<strong>フレーズ ${index+1}</strong><small>${phrase.length}音：${labels}</small>`;
    const actions=document.createElement("div"); actions.className="phrase-actions";
    const play=document.createElement("button"); play.textContent="▶ 再生"; play.addEventListener("click",()=>playItems(phrase));
    const add=document.createElement("button"); add.textContent="入力に追加"; add.addEventListener("click",()=>{sequence.push(...phrase.map(n=>({...n})));renderSequence();});
    const del=document.createElement("button"); del.textContent="削除"; del.className="danger"; del.addEventListener("click",()=>{phrases.splice(index,1);renderPhrases();});
    actions.append(play,add,del); row.append(info,actions); area.append(row);
  });
}
$("playSongBtn").addEventListener("click",()=>playItems(phrases.flat()));
$("clearPhrasesBtn").addEventListener("click",()=>{phrases=[];renderPhrases();});

// マイク入力：波形表示＋自己相関による簡易ピッチ推定
const canvas=$("waveCanvas"), canvasCtx=canvas.getContext("2d");
function drawWave() {
  if (!analyser) return;
  const data=new Uint8Array(analyser.fftSize); analyser.getByteTimeDomainData(data);
  canvasCtx.fillStyle="#171b31"; canvasCtx.fillRect(0,0,canvas.width,canvas.height);
  canvasCtx.lineWidth=2; canvasCtx.strokeStyle="#9b91ff"; canvasCtx.beginPath();
  const slice=canvas.width/data.length;
  data.forEach((v,i)=>{const y=(v/255)*canvas.height; if(i===0)canvasCtx.moveTo(0,y);else canvasCtx.lineTo(i*slice,y);});
  canvasCtx.stroke();
  const frequency=detectPitch(data, micContext.sampleRate);
  if (frequency) {
    const midi=Math.round(69+12*Math.log2(frequency/440));
    const names=["ド","ド♯","レ","レ♯","ミ","ファ","ファ♯","ソ","ソ♯","ラ","ラ♯","シ"];
    const note=names[(midi%12+12)%12], octave=Math.floor(midi/12)-1;
    $("pitchName").textContent=`${note}${octave}`;
    $("pitchHz").textContent=`周波数：約 ${frequency.toFixed(1)} Hz`;
  } else {
    $("pitchName").textContent="---"; $("pitchHz").textContent="周波数：音程を検出できません";
  }
  micFrame=requestAnimationFrame(drawWave);
}
function detectPitch(buffer, sampleRate) {
  let rms=0; for(let i=0;i<buffer.length;i++){const v=(buffer[i]-128)/128;rms+=v*v;}
  rms=Math.sqrt(rms/buffer.length); if(rms<0.015)return null;
  const minLag=Math.floor(sampleRate/1000), maxLag=Math.min(Math.floor(sampleRate/65),buffer.length/2);
  let bestLag=-1,best=-Infinity;
  for(let lag=minLag;lag<=maxLag;lag++){
    let correlation=0;
    for(let i=0;i<buffer.length-lag;i++) correlation+=((buffer[i]-128)/128)*((buffer[i+lag]-128)/128);
    if(correlation>best){best=correlation;bestLag=lag;}
  }
  if(bestLag<0)return null;
  const frequency=sampleRate/bestLag;
  return frequency>=65&&frequency<=1000?frequency:null;
}
$("micBtn").addEventListener("click", async()=>{
  try {
    micStream=await navigator.mediaDevices.getUserMedia({audio:true});
    micContext=new (window.AudioContext||window.webkitAudioContext)();
    const source=micContext.createMediaStreamSource(micStream);
    analyser=micContext.createAnalyser(); analyser.fftSize=2048; source.connect(analyser);
    $("micStatus").textContent="マイク使用中"; $("micBtn").disabled=true; $("micStopBtn").disabled=false;
    drawWave();
  } catch(error) {
    alert("マイクを開始できませんでした。ブラウザのマイク許可とHTTPS/localhostでの実行を確認してください。");
  }
});
function stopMic() {
  if(micFrame)cancelAnimationFrame(micFrame);
  if(micStream)micStream.getTracks().forEach(track=>track.stop());
  if(micContext)micContext.close();
  micStream=null;micContext=null;analyser=null;micFrame=null;
  $("micStatus").textContent="マイク停止中"; $("micBtn").disabled=false; $("micStopBtn").disabled=true;
  $("pitchName").textContent="---"; $("pitchHz").textContent="周波数：---";
  canvasCtx.fillStyle="#171b31";canvasCtx.fillRect(0,0,canvas.width,canvas.height);
}
$("micStopBtn").addEventListener("click",stopMic);
window.addEventListener("beforeunload",()=>{stopPlayback();stopMic();});
renderSequence();renderPhrases();
canvasCtx.fillStyle="#171b31";canvasCtx.fillRect(0,0,canvas.width,canvas.height);
