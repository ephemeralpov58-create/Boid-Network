"use strict";
/* Local, sample-based microphone looper. The first take sets the cycle;
   every overdub is aligned to that cycle using the audio clock. */
(() => {
    const $ = id => document.getElementById(id);
    const overlay = $("looperOverlay"), app = $("app");
    const canvas = $("looperCanvas"), paint = canvas.getContext("2d");
    const recBtn = $("looperRecord"), undoBtn = $("looperUndo"), clearBtn = $("looperClear");
    const bands = ["Low","Mid","High"];
    const MAX_SECONDS = 60, MAX_LAYERS = 16;
    const EQ = [
        {type:"lowshelf", frequency:250},
        {type:"peaking", frequency:1200, Q:.8},
        {type:"highshelf", frequency:4000}
    ];
    let active = false, state = "idle", generation = 0, raf = 0;
    let ctx = null, mix = null, analyser = null, compressor = null, filters = [], capture = null, micAnalyser = null, workletReady = null;
    let layers = [], loopSamples = 0, epochFrame = 0;
    const mod = (n,m) => ((n%m)+m)%m;
    const clamp = (n,a,b) => Math.max(a,Math.min(b,n));
    const say = text => { if ($("looperStatus").textContent !== text) $("looperStatus").textContent = text; };

    // Samples are actual microphone PCM, with only short edge fades to avoid clicks.
    function collectSamples(blocks, length, rate, cycle, originFrame) {
        const output = new Float32Array(cycle || length);
        const fade = Math.min(Math.round(rate*.003), Math.floor(length/2));
        let i = 0;
        for (const block of blocks) {
            for (let j=0;j<block.samples.length && i<length;j++,i++) {
                const edge = fade ? Math.min(1,i/fade,(length-1-i)/fade) : 1;
                const index = cycle ? mod(block.frame+j-originFrame,cycle) : i;
                output[index] = clamp(output[index]+block.samples[j]*edge,-1,1);
            }
        }
        return output;
    }
    function controls() {
        overlay.classList.toggle("recording", state==="recording");
        recBtn.disabled = state==="requesting" || state==="finishing" || (state==="idle" && layers.length>=MAX_LAYERS);
        recBtn.textContent = state==="requesting" ? "MICROPHONE…" :
            state==="finishing" ? "SAVING…" :
            state==="recording" ? (layers.length ? "■ STOP OVERDUB" : "■ STOP RECORDING") :
            layers.length ? "● OVERDUB" : "● RECORD LOOP";
        recBtn.setAttribute("aria-pressed", String(state==="recording"));
        undoBtn.disabled = state!=="idle" || !layers.length;
        clearBtn.disabled = state==="idle" && !layers.length;
        $("looperCount").textContent = layers.length+" "+(layers.length===1?"DUB":"DUBS");
    }
    function describe() {
        if (!layers.length) say("PRESS RECORD TO BEGIN");
        else if (layers.length>=MAX_LAYERS) say("16 DUBS · UNDO ONE TO ADD ANOTHER");
        else say("LOOPING · "+(loopSamples/ctx.sampleRate).toFixed(2)+"s · PRESS OVERDUB TO ADD A LAYER");
    }
    function applyKnobs() {
        bands.forEach((band,i) => {
            const input = $("looper"+band);
            const v = Number(input.value);
            input.parentElement.style.setProperty("--dial-angle",(-135+(v+18)*9)+"deg");
            const label = (v>0?"+":"")+v+" dB";
            $("looper"+band+"Value").textContent = label;
            input.setAttribute("aria-valuetext",label);
            if (ctx && filters[i]) filters[i].gain.setTargetAtTime(v,ctx.currentTime,.025);
        });
    }
    function createGraph() {
        const Audio = window.AudioContext || window.webkitAudioContext;
        if (!Audio) throw new Error("Web Audio is unavailable");
        const audio = new Audio();
        ctx = audio;
        mix = audio.createGain();
        filters = EQ.map(setting => {
            const filter = audio.createBiquadFilter();
            filter.type = setting.type;
            filter.frequency.value = setting.frequency;
            if (setting.Q) filter.Q.value = setting.Q;
            return filter;
        });
        compressor = audio.createDynamicsCompressor();
        compressor.threshold.value = -16;
        compressor.knee.value = 18;
        compressor.ratio.value = 8;
        compressor.attack.value = .003;
        compressor.release.value = .16;
        analyser = audio.createAnalyser();
        analyser.fftSize = 2048;
        analyser.smoothingTimeConstant = .75;
        mix.connect(filters[0]);
        filters[0].connect(filters[1]);
        filters[1].connect(filters[2]);
        filters[2].connect(compressor);
        compressor.connect(analyser);
        analyser.connect(audio.destination);
        applyKnobs();
        return audio;
    }
    function updateLayerGains() {
        const gain = .8/Math.sqrt(Math.max(1,layers.length));
        layers.forEach(layer => layer.gain.gain.setTargetAtTime(gain,ctx.currentTime,.02));
    }
    function addLayer(blocks, length) {
        const audio = ctx, rate = audio.sampleRate;
        if (!loopSamples && length < rate*.12) {
            say("RECORD A LITTLE LONGER · TRY AGAIN");
            return false;
        }
        if (!length) { say("NO MICROPHONE SAMPLES · TRY AGAIN"); return false; }
        const pcm = collectSamples(blocks,length,rate,loopSamples,epochFrame);
        const cycle = loopSamples || pcm.length;
        // Use an integer audio frame as the shared phase origin.
        const origin = loopSamples ? epochFrame : Math.ceil((audio.currentTime+.04)*rate);
        const buffer = audio.createBuffer(1,cycle,rate);
        buffer.getChannelData(0).set(pcm);
        const source = audio.createBufferSource(), gain = audio.createGain();
        source.buffer = buffer;
        source.loop = true;
        gain.gain.value = .8/Math.sqrt(layers.length+1);
        source.connect(gain);
        gain.connect(mix);
        const startFrame = Math.max(origin,Math.ceil((audio.currentTime+.025)*rate));
        try {source.start(startFrame/rate,mod(startFrame-origin,cycle)/rate);}
        catch(error){disposeLayer({source,gain});throw error;}
        loopSamples=cycle;epochFrame=origin;
        layers.push({source,gain});
        updateLayerGains();
        return true;
    }
    function disposeLayer(layer) {
        try {layer.source.stop();}catch{}
        try {layer.source.disconnect();layer.gain.disconnect();}catch{}
    }
    function stopTracks(stream) {
        stream?.getTracks().forEach(track=>track.stop());
    }
    function disposeCapture() {
        const c = capture;
        capture = null;
        micAnalyser = null;
        if (!c) return;
        if (c.stopTimer) clearTimeout(c.stopTimer);
        if (c.node?.port) c.node.port.onmessage = null;
        if (c.node && "onaudioprocess" in c.node) c.node.onaudioprocess = null;
        for (const node of [c.input,c.node,c.silent,c.analyser]) {
            try {node?.disconnect();}catch{}
        }
        stopTracks(c.stream);
    }
    function finishRecording(c) {
        if (!active || c !== capture || c.token!==generation) return;
        const blocks = c.blocks, length = c.length;
        disposeCapture();
        state = "idle";
        try { if (addLayer(blocks,length)) describe(); }
        catch { say("COULD NOT SAVE DUB · TRY AGAIN"); }
        controls();
    }
    function receiveBlock(c, block) {
        if (c!==capture || c.token!==generation) return;
        const n = Math.min(block.samples.length,c.limit-c.length);
        if (!n) return;
        c.blocks.push({frame:block.frame,samples:n===block.samples.length?block.samples:block.samples.slice(0,n)});
        c.length+=n;
    }
    function stopRecording() {
        if (state!=="recording" || !capture) return;
        state = "finishing";
        controls();say("SAVING DUB…");
        const c=capture;
        try {
            c.stop();
            // If an interrupted/suspended audio thread fails to acknowledge
            // STOP, release the device and keep only samples already received.
            if(capture===c)c.stopTimer=setTimeout(()=>{if(capture===c&&state==="finishing")finishRecording(c);},1800);
        }catch {disposeCapture();state="idle";controls();say("RECORDING INTERRUPTED · TRY AGAIN");}
    }
    async function setupCapture(audio, stream, token) {
        const current = () => active && generation===token && ctx===audio;
        // Register the stream immediately so CLEAR/CLOSE can release it even
        // while the worklet module is still loading.
        const c = {token,stream,blocks:[],length:0,limit:Math.floor(MAX_SECONDS*audio.sampleRate),input:null,node:null,silent:null,analyser:null,stop:null};
        capture = c;
        // AudioWorklet is preferred; ScriptProcessor covers older browsers.
        let useWorklet = false;
        if (audio.audioWorklet && typeof window.AudioWorkletNode === "function") {
            if (!workletReady) workletReady = audio.audioWorklet.addModule("looper-capture.js?v=looper6").then(()=>true,()=>false);
            useWorklet = await workletReady;
        }
        if (!current() || capture!==c) { stopTracks(stream); return; }
        c.input = audio.createMediaStreamSource(stream);
        c.analyser = audio.createAnalyser();c.analyser.fftSize=2048;c.analyser.smoothingTimeConstant=.75;micAnalyser=c.analyser;
        c.silent = audio.createGain();c.silent.gain.value=0;
        if (useWorklet) {
            try { c.node = new window.AudioWorkletNode(audio,"archive-loop-capture",{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1],channelCount:1,channelCountMode:"explicit"}); } catch {useWorklet=false;}
        }
        if (useWorklet) {
            c.node.port.onmessage = ({data}) => {
                if (data.type==="block") receiveBlock(c,data);
                else if (data.type==="done") finishRecording(c);
            };
            c.stop = () => c.node.port.postMessage({type:"stop"});
            c.node.onprocessorerror = () => {
                if (capture!==c) return;
                disposeCapture();state="idle";controls();say("RECORDING INTERRUPTED · TRY AGAIN");
            };
        } else {
            if (!audio.createScriptProcessor) throw new Error("Microphone recording is not supported");
            c.node=audio.createScriptProcessor(1024,1,1);
            c.node.onaudioprocess = event => {
                if (c!==capture || state!=="recording") return;
                const samples=Float32Array.from(event.inputBuffer.getChannelData(0));
                const frame=Math.round((Number.isFinite(event.playbackTime)?event.playbackTime:audio.currentTime)*audio.sampleRate);
                receiveBlock(c,{frame,samples});
                if (c.length>=c.limit) finishRecording(c);
            };
            c.stop = () => finishRecording(c);
        }
        c.input.connect(c.analyser);
        c.analyser.connect(c.silent);
        c.input.connect(c.node);
        c.node.connect(c.silent);c.silent.connect(audio.destination);
        state = "recording";
        controls();
        say(layers.length?"RECORDING OVERDUB · TAP TO FINISH":"RECORDING FIRST LOOP · TAP TO FINISH");
        if (useWorklet) c.node.port.postMessage({type:"start",limit:c.limit});
        stream.getTracks().forEach(track=>track.addEventListener("ended",()=>{
            if (capture===c && state==="recording") stopRecording();
        },{once:true}));
    }
    async function beginRecording() {
        if (!active || state!=="idle" || layers.length>=MAX_LAYERS) return;
        if (!navigator.mediaDevices?.getUserMedia) {
            say("MICROPHONE NEEDS HTTPS OR LOCALHOST AND A SUPPORTED BROWSER");
            return;
        }
        const token=++generation;
        state="requesting";controls();say("ALLOW MICROPHONE ACCESS");
        let stream = null;
        try {
            const audio=ctx||createGraph();
            // Resume from the click before waiting for microphone permission (mobile autoplay).
            const resumed=audio.resume();
            const request=navigator.mediaDevices.getUserMedia({audio:{channelCount:{ideal:1},echoCancellation:false,noiseSuppression:false,autoGainControl:false},video:false});
            const [a,b]=await Promise.allSettled([resumed,request]);
            if (b.status==="fulfilled") stream=b.value;
            if (!active || generation!==token || audio!==ctx) {stopTracks(stream);return;}
            if (a.status==="rejected") throw a.reason;
            if (b.status==="rejected") throw b.reason;
            await setupCapture(audio,stream,token);
        } catch (error) {
            stopTracks(stream);
            if (!active || generation!==token) return;
            disposeCapture();state="idle";controls();
            const denied=error?.name==="NotAllowedError" || error?.name==="PermissionDeniedError";
            say(denied?"MICROPHONE BLOCKED · ALLOW ACCESS IN BROWSER SETTINGS":"MICROPHONE UNAVAILABLE · CHECK DEVICE AND BROWSER");
        }
    }
    function clearAll() {
        generation++;
        disposeCapture();
        layers.forEach(disposeLayer);layers=[];
        loopSamples=epochFrame=0;
        state="idle";controls();describe();
    }
    function undo() {
        if(state!=="idle"||!layers.length)return;
        disposeLayer(layers.pop());
        if(!layers.length)loopSamples=epochFrame=0;
        else updateLayerGains();
        controls();describe();
    }
    function open() {
        if(active)return;
        active=true;state="idle";
        overlay.inert=false;overlay.classList.add("open");overlay.setAttribute("aria-hidden","false");
        app.classList.add("looper-open","workspace-visible");
        window.setStatus?.("* LOOPER *");
        applyKnobs();controls();describe();
        resizeCanvas();refreshPalette();raf=requestAnimationFrame(draw);
        $("looperClose").focus({preventScroll:true});
    }
    function close() {
        if (!active) return;
        active=false;clearAll();
        cancelAnimationFrame(raf);raf=0;
        overlay.classList.remove("open","recording");overlay.inert=true;overlay.setAttribute("aria-hidden","true");
        app.classList.remove("looper-open","workspace-visible");
        const old=ctx;ctx=null;mix=null;analyser=null;compressor=null;filters=[];workletReady=null;
        if(old)old.close().catch(()=>{});
        if(typeof window.returnToGamesMenu==="function")window.returnToGamesMenu();
        else {window.setStatus?.("* ONLINE *");$("socialButton").focus({preventScroll:true});}
    }
    recBtn.addEventListener("click",()=>state==="recording"?stopRecording():beginRecording());
    undoBtn.addEventListener("click",undo);
    clearBtn.addEventListener("click",clearAll);
    $("looperClose").addEventListener("click",close);
    // Native range inputs remain keyboard-accessible. A real dial gesture
    // supports angular clicks and mouse/touch turns, including mobile Safari.
    bands.forEach(band=>{
        const input=$("looper"+band), dial=input.parentElement;
        let drag=null;
        function turn(e){
            const r=dial.getBoundingClientRect(), x=e.clientX-r.left-r.width/2, y=e.clientY-r.top-r.height/2;
            if(Math.hypot(x,y)>r.width*.20){
                const theta=clamp(Math.atan2(x,-y)*180/Math.PI,-135,135);
                input.value=String(Math.round((theta+135)/9-18));
            }else if(drag){
                input.value=String(clamp(Math.round(drag.value+(drag.y-e.clientY+e.clientX-drag.x)*.35),-18,12));
            }
            applyKnobs();
        }
        dial.addEventListener("pointerdown",e=>{
            if(e.pointerType==="mouse"&&e.button!==0)return;
            e.preventDefault();input.focus({preventScroll:true});
            drag={id:e.pointerId,x:e.clientX,y:e.clientY,value:Number(input.value)};
            try{dial.setPointerCapture(e.pointerId)}catch{}
            turn(e);
        });
        dial.addEventListener("pointermove",e=>{if(drag?.id===e.pointerId){e.preventDefault();turn(e);}});
        const end=e=>{if(drag?.id===e.pointerId){drag=null;try{dial.releasePointerCapture(e.pointerId)}catch{}}};
        dial.addEventListener("pointerup",end);dial.addEventListener("pointercancel",end);
        dial.addEventListener("lostpointercapture",()=>{drag=null;});
        input.addEventListener("input",applyKnobs);
    });
    window.addEventListener("keydown",e=>{if(active&&e.key==="Escape"){e.preventDefault();close();}});
    // Release the microphone and playback if the visitor leaves the page.
    window.addEventListener("pagehide",close);

    /* The same letter-and-symbol visual language as the site's music ribbon,
       rotated into three independently reacting vertical strands. */
    const symbols="01∴·×+∿<>:#%$@*abcdefghijklmnopqrstuvwxyzαβγ∆";
    const particles=Array.from({length:3},(_,band)=>Array.from({length:70},(_,i)=>({
        u:(i+.5)/70,v:Math.sin((i+band*31)*2.39996),phase:(i*2.39996+band*1.8),
        glyph:symbols[(i*17+band*13)%symbols.length]
    })));
    const energy=[0,0,0];
    let width=0,height=0,palette=[],plain="#aaa",cycleMs=7000,freq=new Uint8Array(1024),liveFreq=new Uint8Array(1024);
    const reduced=window.matchMedia?.("(prefers-reduced-motion: reduce)");
    function refreshPalette(){
        const css=getComputedStyle(app);
        plain=css.getPropertyValue("--text").trim()||"#aaa";
        const fallback=["#297fba","#238c9b","#2f9d65","#82ad39","#c7b43f","#c47b32","#7760aa"];
        palette=fallback.map((c,i)=>{
            const color=css.getPropertyValue("--rainbow-c"+(i+1)).trim();
            const hex=/^#[0-9a-f]{6}$/i.test(color)?color:c;
            return [1,3,5].map(j=>parseInt(hex.slice(j,j+2),16));
        });
        const speed=css.getPropertyValue("--rainbow-speed").trim();
        cycleMs=Math.max(250,parseFloat(speed)*(speed.endsWith("ms")?1:1000)||7000);
    }
    function paletteColor(phase){
        const index=mod(phase,1)*palette.length, i=Math.floor(index), f=index-i;
        const a=palette[i], b=palette[(i+1)%palette.length];
        return "rgb("+a.map((v,k)=>Math.round(v+(b[k]-v)*f)).join(",")+")";
    }
    function resizeCanvas(){
        if(!active||!paint)return;
        const r=canvas.getBoundingClientRect(),dpr=Math.min(window.devicePixelRatio||1,2);
        width=r.width;height=r.height;
        canvas.width=Math.max(1,Math.round(width*dpr));canvas.height=Math.max(1,Math.round(height*dpr));
        paint.setTransform(dpr,0,0,dpr,0,0);
    }
    function bandEnergy(data,lo,hi,rate){
        const hz=rate/(data.length*2);
        const a=Math.max(1,Math.ceil(lo/hz)),b=Math.min(data.length-1,Math.floor(hi/hz));
        if(b<a)return 0;
        let sum=0;for(let i=a;i<=b;i++)sum+=data[i]*data[i];
        return Math.sqrt(sum/(b-a+1))/255;
    }
    function draw(time){
        if(!active)return;
        if(paint&&width&&height){
            let rate=ctx?.sampleRate||48000;
            freq.fill(0);liveFreq.fill(0);
            if(analyser&&layers.length)analyser.getByteFrequencyData(freq);
            if(micAnalyser&&state==="recording")micAnalyser.getByteFrequencyData(liveFreq);
            const limits=[[25,250],[250,3000],[3000,16000]];
            for(let k=0;k<3;k++){
                const [lo,hi]=limits[k];
                const target=Math.max(bandEnergy(freq,lo,hi,rate),bandEnergy(liveFreq,lo,hi,rate));
                energy[k]+=(target-energy[k])*(target>energy[k] ? .28 : .1);
            }
            paint.clearRect(0,0,width,height);
            paint.textAlign="center";paint.textBaseline="middle";
            const motion=reduced?.matches?0:time*.001;
            const mono=app.classList.contains("rainbow-disabled");
            for(let k=0;k<3;k++){
                const center=width*(k+.5)/3,level=energy[k],spread=Math.min(width/12,42),wave=spread*(.12+level*1.38);
                for(const p of particles[k]){
                    const u=p.u,twist=u*13+motion*1.15+k;
                    const depth=(Math.sin(twist)*p.v+1)/2;
                    const x=center+Math.sin(u*17-motion*2.3+k)*wave+Math.cos(twist)*p.v*(spread*.35+spread*.6*level);
                    const y=u*height;
                    paint.fillStyle=mono?plain:paletteColor((reduced?.matches?0:time/cycleMs)+u*.8+k*.17);
                    paint.globalAlpha=.35+depth*.36+level*.19;
                    paint.font=(8+Math.min(5,depth*4+level*2))+"px 'Fira Code', monospace";
                    paint.fillText(p.glyph,x,y);
                }
            }
            paint.globalAlpha=1;
        }
        raf=requestAnimationFrame(draw);
    }
    window.addEventListener("resize",()=>{if(active)resizeCanvas();});
    if(typeof ResizeObserver==="function")new ResizeObserver(()=>{if(active)resizeCanvas();}).observe(canvas);
    window.looperIsOpen=()=>active;
    window.openLooper=open;
})();
