import css from "./style.css?inline";
import { mountApp } from "./app";
import {
  HarmonEasyBridge,
  type IAudioInput,
  type IAudioOutput,
} from "./harmoneasy";
import { validateProject, type Project } from "./project";

export { INPUT_EVENT, OUTPUT_EVENT } from "./harmoneasy";
export { musicalCommand } from "audiobus/io/event-clip.ts";
export type { IAudioInput, IAudioOutput, IAudioCommand } from "./harmoneasy";
export type { Project } from "./project";

type App = Awaited<ReturnType<typeof mountApp>>;

/** Embeddable spatial sequencer. Set audioContext/destination before insertion. */
export class XrDawElement extends HTMLElement {
  private scope = this.attachShadow({ mode: "open" });
  private app?: App;
  private controller?: AbortController;
  private task = Promise.resolve();
  private initial?: Project;
  private context?: AudioContext;
  private target?: AudioNode;
  private monitoring = true;
  private resolveReady!: (value: this) => void;
  private rejectReady!: (error: unknown) => void;
  private readiness!: Promise<this>;
  private bridge = new HarmonEasyBridge(
    this,
    () => this.ready,
    (error) => this.report(error),
  );

  constructor() {
    super();
    this.resetReady();
  }
  private resetReady() {
    this.readiness = new Promise<this>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    // Removing an element during startup must not produce an unhandled rejection.
    void this.readiness.catch(() => {});
  }
  get ready() {
    return this.readiness;
  }
  get input() {
    return this.bridge.input;
  }
  get output() {
    return this.bridge.output;
  }
  get project(): Project | undefined {
    return structuredClone(this.app?.session.store.project ?? this.initial);
  }
  set project(value: Project) {
    const project = validateProject(structuredClone(value));
    this.initial = project;
    this.app?.session.load(project);
  }
  get audioContext() {
    return this.context;
  }
  set audioContext(value: AudioContext | undefined) {
    if (this.isConnected)
      throw new Error("Set audioContext before attaching <xr-daw>.");
    this.context = value;
  }
  get destination() {
    return this.target;
  }
  set destination(value: AudioNode | undefined) {
    if (this.isConnected)
      throw new Error("Set destination before attaching <xr-daw>.");
    this.target = value;
  }
  get storageKey() {
    return this.getAttribute("storage-key");
  }
  set storageKey(value: string | null) {
    if (this.isConnected)
      throw new Error("Set storageKey before attaching <xr-daw>.");
    if (value) this.setAttribute("storage-key", value);
    else this.removeAttribute("storage-key");
  }
  get monitor() {
    return this.monitoring;
  }
  set monitor(value: boolean) {
    this.monitoring = !!value;
    if (this.app)
      this.app.session.environment.output.gain.value = this.monitoring ? 1 : 0;
  }
  connectInput(input: IAudioInput) {
    return this.bridge.connectInput(input);
  }
  connectOutput(output: IAudioOutput) {
    return this.bridge.connectOutput(output);
  }
  async play() {
    await this.ready;
    if (!this.app!.session.playing) await this.app!.session.togglePlay();
  }
  pause() {
    this.app?.session.pause();
    this.app?.session.emit();
  }
  stop() {
    this.app?.session.audio.stop();
    this.app?.session.clipPlayer.stop();
    this.app?.session.emit();
  }
  async seek(tick: number) {
    if (!Number.isFinite(tick) || tick < 0)
      throw new Error("Seek requires a non-negative tick position.");
    await this.ready;
    await this.app!.session.audio.seek(this.app!.session.store.project, tick);
    this.app!.session.emit();
  }
  async open(file: File) {
    await this.ready;
    await this.app!.loadMedia(file);
  }

  connectedCallback() {
    const controller = (this.controller = new AbortController());
    const resolve = this.resolveReady,
      reject = this.rejectReady;
    // Serialize startup, including a detach/reconnect while World.create is still loading.
    this.task = this.task.then(async () => {
      if (controller.signal.aborted) return;
      this.scope.innerHTML = `<style>${css}</style><div id="scene-container"></div><main id="controls" aria-label="Sequencer controls"></main>`;
      try {
        const app = await mountApp(this, this.scope, {
          signal: controller.signal,
          project: this.initial,
          storageKey: this.storageKey ?? undefined,
          audioContext: this.context,
          destination: this.target,
          onError: (error) => this.report(error),
          onSession: (session) => this.bridge.attach(session),
          onDispose: () => this.bridge.detach(),
        });
        if (controller.signal.aborted) {
          this.bridge.detach();
          app.dispose();
          return;
        }
        this.app = app;
        // A project assigned while assets were loading takes precedence over restoration.
        if (this.initial && app.session.store.project !== this.initial)
          app.session.load(this.initial);
        if (!this.monitoring) app.session.environment.output.gain.value = 0;
        resolve(this);
        this.dispatchEvent(
          new CustomEvent("ready", { bubbles: true, composed: true }),
        );
      } catch (error) {
        this.bridge.detach();
        reject(error);
        if (!controller.signal.aborted) {
          this.scope.getElementById("controls")!.textContent =
            error instanceof Error ? error.message : String(error);
          this.report(error);
        }
      }
    });
  }
  disconnectedCallback() {
    this.initial = this.project;
    this.bridge.detach();
    this.controller?.abort();
    this.app?.dispose();
    this.app = undefined;
    this.rejectReady(new DOMException("Studio disconnected.", "AbortError"));
    this.resetReady();
  }
  private report(error: unknown) {
    this.dispatchEvent(
      new CustomEvent("xr-daw-error", {
        detail: error,
        bubbles: true,
        composed: true,
      }),
    );
  }
}

if (!customElements.get("xr-daw"))
  customElements.define("xr-daw", XrDawElement);

declare global {
  interface HTMLElementTagNameMap {
    "xr-daw": XrDawElement;
  }
}
