import type { IAudioInput } from "audiobus/io/inputs/input-interface.ts";
import type { IAudioOutput } from "audiobus/io/outputs/output-interface.ts";
import type { IAudioCommand } from "audiobus/commands/audio-command-interface.ts";
import InputAudioEvent from "audiobus/io/events/input-audio-event.ts";
import OutputFM from "audiobus/io/outputs/output-fm.ts";
import { musicalCommand } from "audiobus/io/event-clip.ts";
import {
  NOTE_ON,
  NOTE_OFF,
  CONTROL_CHANGE,
  PITCH_BEND,
  PROGRAM_CHANGE,
  PLAYBACK_STOP,
  MIDI_STOP,
  INPUT_EVENT,
  OUTPUT_EVENT,
} from "audiobus/commands/commands.ts";
import { DrumInstrument } from "./drum-instrument";
import type { Session } from "./session";

export type { IAudioInput, IAudioOutput, IAudioCommand };
export { INPUT_EVENT, OUTPUT_EVENT };

const supported = new Set([
  NOTE_ON,
  NOTE_OFF,
  CONTROL_CHANGE,
  PITCH_BEND,
  PROGRAM_CHANGE,
  PLAYBACK_STOP,
  MIDI_STOP,
]);

/** Stable adapters survive detach/reconnect; the mounted session and owned voices do not. */
export class HarmonEasyBridge {
  readonly uuid = `xr-daw-${crypto.randomUUID()}`;
  private session?: Session;
  private fm?: OutputFM;
  private drums?: DrumInstrument;
  private pending = Promise.resolve();
  private generation = 0;
  private inputEnabled = true;
  private outputEnabled = true;
  private links = new Set<() => void>();
  private active = false;
  readonly input: IAudioInput & { dispatch(command: IAudioCommand): void };
  readonly output: IAudioOutput;

  constructor(
    private host: HTMLElement,
    private ready: () => Promise<unknown>,
    private report: (error: unknown) => void,
  ) {
    const bridge = this;
    this.input = new (class extends EventTarget implements IAudioInput {
      readonly uuid = `${bridge.uuid}:input`;
      readonly name = "XR DAW sequencer";
      readonly description = "Sequencer playback and auditions";
      readonly isHidden = false;
      get isConnected() {
        return !!bridge.session && bridge.inputEnabled;
      }
      hasMidiInput() {
        return true;
      }
      async connect() {
        bridge.inputEnabled = true;
      }
      async disconnect() {
        bridge.silenceInput();
        bridge.inputEnabled = false;
      }
      dispatch(command: IAudioCommand) {
        bridge.emit(command);
      }
      async createGui() {
        return host;
      }
    })();
    this.output = new (class implements IAudioOutput {
      readonly uuid = `${bridge.uuid}:output`;
      readonly name = "XR DAW instrument";
      readonly description = "Channel-aware live MIDI monitoring";
      readonly isHidden = false;
      readonly configurationAffectsNoteRouting = false;
      get isConnected() {
        return !!bridge.session && bridge.outputEnabled;
      }
      get output() {
        return bridge.session?.environment.output;
      }
      hasMidiOutput() {
        return true;
      }
      hasAudioOutput() {
        return true;
      }
      async connect() {
        await ready();
        bridge.outputEnabled = true;
      }
      async disconnect() {
        bridge.outputEnabled = false;
        bridge.silenceOutput();
      }
      sendCommand(command: IAudioCommand) {
        return bridge.receive(command);
      }
      noteOn(number: number, velocity: number) {
        return this.sendCommand(
          musicalCommand({ type: NOTE_ON, channel: 1, number, velocity }),
        );
      }
      noteOff(number: number) {
        void this.sendCommand(
          musicalCommand({ type: NOTE_OFF, channel: 1, number }),
        ).catch(report);
      }
      allNotesOff() {
        bridge.silenceOutput();
      }
      getNoteKey(command: IAudioCommand) {
        return `${command.channel}:${command.number}`;
      }
      async createGui() {
        return host;
      }
    })();
  }
  attach(session: Session) {
    this.session = session;
    this.inputEnabled = this.outputEnabled = true;
    session.audio.onCommand = (command) => this.emit(command);
    session.audio.onCommandError = this.report;
  }
  emit(command: IAudioCommand) {
    if (!this.session || !this.inputEnabled) return;
    const copy = musicalCommand({
      ...command,
      inputId: this.input.uuid,
      from: this.input.uuid,
    });
    this.active = command.type !== PLAYBACK_STOP;
    this.input.dispatchEvent(new InputAudioEvent(copy, this.input));
    // The host event deliberately crosses its shadow boundary. The adapter retains the native event class.
    this.host.dispatchEvent(
      new CustomEvent(INPUT_EVENT, {
        detail: copy,
        bubbles: true,
        composed: true,
      }),
    );
  }
  private receive(command: IAudioCommand): Promise<void> {
    // Incoming commands never echo onto input. Returning this studio's commands is also ignored.
    if (command.inputId === this.input.uuid || command.from === this.input.uuid)
      return Promise.resolve();
    if (!supported.has(command.type))
      return Promise.reject(
        new Error(`Unsupported XR DAW command: ${command.type}`),
      );
    if (
      ![PLAYBACK_STOP, MIDI_STOP].includes(command.type) &&
      (!Number.isInteger(command.channel) ||
        command.channel < 1 ||
        command.channel > 16 ||
        !Number.isInteger(command.number) ||
        command.number < 0 ||
        command.number > 127 ||
        !Number.isFinite(command.velocity) ||
        command.velocity < 0 ||
        command.velocity > 127 ||
        !Number.isInteger(command.value) ||
        command.value < 0 ||
        command.value > (command.type === CONTROL_CHANGE ? 127 : 16383) ||
        (command.audioTime !== undefined &&
          (!Number.isFinite(command.audioTime) || command.audioTime < 0)))
    )
      return Promise.reject(new Error("Invalid HarmonEasy musical command."));
    const copy = musicalCommand({
      ...command,
      raw: command.raw?.slice(),
      ump: command.ump?.slice(),
    });
    if (copy.type === PROGRAM_CHANGE) {
      copy.value = copy.value || copy.number;
      copy.number = copy.value;
      if (copy.value > 127)
        return Promise.reject(new Error("Program must be between 0 and 127."));
    }
    const generation = this.generation;
    const run = async () => {
      await this.ready();
      if (
        generation !== this.generation ||
        !this.session ||
        !this.outputEnabled
      )
        return;
      if (copy.type === PLAYBACK_STOP || copy.type === MIDI_STOP) {
        this.silenceOutput(false);
        return;
      }
      const session = this.session;
      await session.audio.unlock();
      if (
        generation !== this.generation ||
        !this.session ||
        !this.outputEnabled
      )
        return;
      const context = session.environment.audioContext;
      if (copy.audioTime === undefined)
        copy.audioTime =
          context.currentTime +
          Math.max(0, copy.startAt - performance.now()) / 1000;
      this.fm ??= new OutputFM({
        audioContext: context,
        mixer: session.environment.output,
        volume: 0.3,
        polyphony: 64,
      });
      if (copy.channel === 10) {
        this.drums ??= new DrumInstrument(
          context,
          session.environment.output,
          0.3,
        );
        await this.drums.sendCommand(copy);
      } else await this.fm.sendCommand(copy);
      this.host.dispatchEvent(
        new CustomEvent(OUTPUT_EVENT, {
          detail: copy,
          bubbles: true,
          composed: true,
        }),
      );
    };
    // Preserve note-on/off ordering while the worklet initializes; errors don't poison later commands.
    const result = this.pending.then(run);
    this.pending = result.catch(() => {});
    return result;
  }
  connectInput(input: IAudioInput) {
    const listener = (event: Event) => {
      const command =
        (event as InputAudioEvent).command ??
        (event as CustomEvent<IAudioCommand>).detail;
      if (command)
        void Promise.resolve(this.output.sendCommand!(command)).catch(
          this.report,
        );
    };
    input.addEventListener(INPUT_EVENT, listener);
    const remove = () => {
      input.removeEventListener(INPUT_EVENT, listener);
      this.links.delete(remove);
      this.silenceOutput();
    };
    this.links.add(remove);
    return remove;
  }
  connectOutput(output: IAudioOutput) {
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const silence = () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      output.allNotesOff();
    };
    const listener = (event: Event) => {
      const command = (event as InputAudioEvent).command;
      try {
        if (output.sendCommand)
          void Promise.resolve(output.sendCommand(command)).catch(this.report);
        else if (command.type === PLAYBACK_STOP) silence();
        else if (command.type === NOTE_ON || command.type === NOTE_OFF) {
          const invoke = () => {
            try {
              if (command.type === NOTE_ON && command.velocity > 0)
                output.noteOn(command.number, command.velocity);
              else output.noteOff(command.number);
            } catch (error) {
              this.report(error);
            }
          };
          const delay =
            Math.max(
              0,
              (command.audioTime ?? 0) -
                (this.session?.environment.audioContext.currentTime ?? 0),
            ) * 1000;
          if (delay > 1) {
            const timer = setTimeout(() => {
              timers.delete(timer);
              invoke();
            }, delay);
            timers.add(timer);
          } else invoke();
        }
      } catch (error) {
        this.report(error);
      }
    };
    this.input.addEventListener(INPUT_EVENT, listener);
    const remove = () => {
      this.input.removeEventListener(INPUT_EVENT, listener);
      this.links.delete(remove);
      silence();
    };
    this.links.add(remove);
    return remove;
  }
  private silenceInput() {
    if (this.active)
      this.emit(
        musicalCommand({
          type: PLAYBACK_STOP,
          audioTime: this.session?.environment.audioContext.currentTime ?? 0,
        }),
      );
    this.active = false;
  }
  private silenceOutput(cancelPending = true) {
    if (cancelPending) this.generation++;
    this.fm?.allNotesOff();
    this.drums?.allNotesOff();
  }
  detach() {
    this.silenceInput();
    this.silenceOutput();
    for (const remove of [...this.links]) {
      try {
        remove();
      } catch (error) {
        this.report(error);
      }
    }
    if (this.session) {
      this.session.audio.onCommand = undefined;
      this.session.audio.onCommandError = undefined;
    }
    this.fm?.destroy();
    this.fm = undefined;
    this.drums?.destroy();
    this.drums = undefined;
    this.session = undefined;
  }
}
