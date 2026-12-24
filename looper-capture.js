/* Capture microphone PCM only. No synthesis and no microphone monitoring. */
class ArchiveLoopCapture extends AudioWorkletProcessor {
    constructor() {
        super();
        this.active = false;
        this.batch = new Float32Array(2048);
        this.used = 0;
        this.total = 0;
        this.first = 0;
        this.limit = 0;
        this.port.onmessage = ({data}) => {
            if (data.type === "start") {
                this.active = true;
                this.used = this.total = 0;
                this.limit = data.limit;
            } else if (data.type === "stop" && this.active) {
                this.finish();
            }
        };
    }
    flush() {
        if (!this.used) return;
        const samples = this.batch.slice(0, this.used);
        this.port.postMessage({type:"block", frame:this.first, samples}, [samples.buffer]);
        this.used = 0;
    }
    finish() {
        this.flush();
        this.active = false;
        this.port.postMessage({type:"done"});
    }
    process(inputs, outputs) {
        if (!this.active) return true;
        const input = inputs[0]?.[0];
        const size = input?.length || outputs[0]?.[0]?.length || 128;
        const n = Math.min(size, this.limit - this.total);
        for (let i = 0; i < n; i++) {
            if (!this.used) this.first = currentFrame + i;
            this.batch[this.used++] = input ? input[i] : 0;
            this.total++;
            if (this.used === this.batch.length) this.flush();
        }
        if (this.total >= this.limit) this.finish();
        return true; // output stays zero
    }
}
registerProcessor("archive-loop-capture", ArchiveLoopCapture);
