export interface AudioOptions {
  audioContext?: AudioContext;
  destination?: AudioNode;
}

/** A studio owns its graph, but never closes an AudioContext supplied by its host. */
export class AudioEnvironment {
  private context?: AudioContext;
  private bus?: GainNode;
  private disposed = false;
  private owned: boolean;
  constructor(private options: AudioOptions = {}) {
    this.context =
      options.audioContext ??
      (options.destination?.context as AudioContext | undefined);
    this.owned = !this.context;
    if (
      options.destination &&
      options.audioContext &&
      options.destination.context !== options.audioContext
    )
      throw new Error(
        "The audio destination must belong to the supplied AudioContext.",
      );
  }
  get audioContext() {
    if (this.disposed) throw new Error("This studio has been disposed.");
    return (this.context ??= new AudioContext({ latencyHint: "interactive" }));
  }
  get output() {
    if (!this.bus) {
      this.bus = this.audioContext.createGain();
      this.bus.connect(
        this.options.destination ?? this.audioContext.destination,
      );
    }
    return this.bus;
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.bus?.disconnect();
    if (this.owned) void this.context?.close();
  }
}
