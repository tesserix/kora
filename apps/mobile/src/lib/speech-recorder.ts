import {requireOptionalNativeModule} from 'expo';
import type {RecordingOptions} from 'expo-audio';

export type SpeechTurn = { heard: boolean; silenceMs: number };
type Status = {endSilenceMs?: number; turn?: SpeechTurn; isRecording: boolean; durationMillis: number; metering?: number; speech?: boolean; mediaServicesDidReset: boolean};
type Recorder = {uri: string | null; prepareToRecordAsync(options: RecordingOptions): Promise<void>; record(): void; stop(): Promise<void>; getStatus(): Status};
type Frame = {data?:string; id: string; speech?: boolean; metering: number; error?: string};
type NativeCapture = {startStreamingCapture?(id:string):Promise<void>; speechDetection: boolean; startCapture(id: string): Promise<void>; stopCapture(): Promise<{uri: string}>; addListener(event: 'pcm', listener: (frame: Frame) => void): {remove(): void}};
let sequence = 0;

export class SpeechRecorder implements Recorder {
  live?: import('./live-speech').LiveSpeech;
  private native: NativeCapture | null = null;
  private subscription: {remove(): void} | null = null;
  private starting: Promise<void> = Promise.resolve();
  private id = '';
  private recording = false;
  private failed = false;
  private started = 0;
  private level = -160;
  private speech = false;
  private turn: SpeechTurn = { heard: false, silenceMs: 0 };
  private voicedMs = 0;
  private hesitant = false;
  leadingSilenceMs = 0;
  private file: string | null = null;

  constructor(private legacy: Recorder) {}
  get uri() { return this.native ? this.file : this.legacy.uri; }
  get mimeType() { return this.native ? 'audio/wav' : 'audio/mp4'; }

  async prepareToRecordAsync(options: RecordingOptions) {
    this.subscription?.remove(); this.subscription = null;
    const native = requireOptionalNativeModule<NativeCapture>('KoraCapture');
    this.native = native?.speechDetection ? native : null;
    if (!this.native) { await this.legacy.prepareToRecordAsync(options); return; }
    this.id = String(++sequence); this.file = null; this.failed = false; this.level = -160; this.speech = false;
    this.turn = { heard: false, silenceMs: 0 };
    this.voicedMs = 0; this.hesitant = false; this.leadingSilenceMs = 0;
    let voicedFrames = 0;
    const id = this.id;
    this.subscription = this.native.addListener('pcm', frame => {
      if (frame.id !== id || !this.recording) return;
      if (frame.error) { this.failed = true; return; }
      this.level = frame.metering;
      this.speech = frame.speech === true;
      // Both capture modules deliver 100 ms of audio per event, sometimes in batches.
      if (this.speech) {
        if (!this.voicedMs) this.leadingSilenceMs = Math.max(0, this.turn.silenceMs - 400);
        else if (this.turn.silenceMs >= 300) this.hesitant = true;
        this.voicedMs += 100;
        this.turn.silenceMs = 0;
        if (++voicedFrames >= 2) this.turn.heard = true;
      } else {
        this.turn.silenceMs += 100;
        if (this.turn.silenceMs >= 200) voicedFrames = 0;
      }
      if (frame.data) this.live?.frame(frame.data, this.turn.heard);
    });
  }

  record() {
    if (!this.native) { this.legacy.record(); return; }
    this.recording = true; this.started = Date.now();
    this.live?.begin();
    this.starting = (this.live && this.native.startStreamingCapture ? this.native.startStreamingCapture(this.id) : this.native.startCapture(this.id)).catch(() => { this.failed = true; });
    return this.starting.then(() => {
      if (this.failed) throw new Error('Microphone could not start. Please try again.');
    });
  }

  async stop() {
    if (!this.native) { await this.legacy.stop(); return; }
    this.recording = false;
    try {
      await this.starting;
      this.file = (await this.native.stopCapture()).uri;
    } finally { this.subscription?.remove(); this.subscription = null; }
  }

  getStatus(): Status {
    return this.native ? {endSilenceMs: this.hesitant ? 800 : this.voicedMs <= 500 ? 500 : 600, isRecording: this.recording && !this.failed, durationMillis: Date.now() - this.started, metering: this.level, speech: this.speech, turn: { ...this.turn }, mediaServicesDidReset: this.failed} : this.legacy.getStatus();
  }
}
