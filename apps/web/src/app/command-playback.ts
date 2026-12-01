import { musicalCommand } from "audiobus/io/event-clip.ts";
import {
  NOTE_ON,
  NOTE_OFF,
  CONTROL_CHANGE,
  PROGRAM_CHANGE,
  PITCH_BEND,
  PLAYBACK_STOP,
} from "audiobus/commands/commands.ts";
import type { IAudioCommand } from "audiobus/commands/audio-command-interface.ts";
import { projectMidi } from "./midi";
import { tickToSeconds, trackAudible, type Project } from "./project";

type TimedCommand = { tick: number; command: IAudioCommand };

/** MIDI channels and key durations match export; controllers remain commands, not baked notes. */
export function projectCommands(project: Project): TimedCommand[] {
  const ids = new Set(
    project.tracks.filter((t) => trackAudible(project, t)).map((t) => t.id),
  );
  const data = projectMidi({
    ...project,
    tracks: project.tracks.filter((t) => ids.has(t.id)),
    notes: project.notes.filter((n) => ids.has(n.trackId)),
    sustain: project.sustain?.filter((e) => ids.has(e.trackId)),
    pitchBends: project.pitchBends?.filter((e) => ids.has(e.trackId)),
    programChanges: project.programChanges?.filter((e) => ids.has(e.trackId)),
  });
  const commands: TimedCommand[] = [];
  for (const track of data.tracks) {
    let tick = 0;
    for (const event of track) {
      tick += event.deltaTime;
      if (!("channel" in event)) continue;
      const fields: Partial<IAudioCommand> = { channel: event.channel + 1 };
      switch (event.type) {
        case "noteOn":
        case "noteOff":
          Object.assign(fields, {
            type: event.type === "noteOn" ? NOTE_ON : NOTE_OFF,
            number: event.noteNumber,
            velocity: event.velocity,
          });
          break;
        case "controller":
          Object.assign(fields, {
            type: CONTROL_CHANGE,
            number: event.controllerType,
            value: event.value,
          });
          break;
        case "programChange":
          Object.assign(fields, {
            type: PROGRAM_CHANGE,
            number: event.programNumber,
            value: event.programNumber,
          });
          break;
        case "pitchBend":
          Object.assign(fields, {
            type: PITCH_BEND,
            number: 0,
            value: event.value + 8192,
          });
          break;
        default:
          continue;
      }
      commands.push({ tick, command: musicalCommand(fields) });
    }
  }
  const priority = (c: IAudioCommand) =>
    c.type === NOTE_ON ? 2 : c.type === NOTE_OFF ? 1 : 0;
  return commands.sort(
    (a, b) => a.tick - b.tick || priority(a.command) - priority(b.command),
  );
}

/** Chase controls and pedal-held notes at seeks and loop starts. */
function chase(events: TimedCommand[], tick: number): IAudioCommand[] {
  const state = new Map<string, IAudioCommand>();
  const notes = new Map<
    string,
    { command: IAudioCommand; released: boolean }
  >();
  const pedals = new Set<number>();
  for (const { tick: at, command: c } of events) {
    if (at >= tick) break;
    const key = `${c.channel}:${c.number}`;
    if (c.type === NOTE_ON) notes.set(key, { command: c, released: false });
    else if (c.type === NOTE_OFF) {
      if (pedals.has(c.channel)) {
        const held = notes.get(key);
        if (held) held.released = true;
      } else notes.delete(key);
    } else {
      state.set(
        `${c.channel}:${c.type}:${c.type === CONTROL_CHANGE ? c.number : 0}`,
        c,
      );
      if (c.type === CONTROL_CHANGE && c.number === 64) {
        if (c.value >= 64) pedals.add(c.channel);
        else {
          pedals.delete(c.channel);
          for (const [key, n] of notes)
            if (n.command.channel === c.channel && n.released)
              notes.delete(key);
        }
      }
    }
  }
  return [
    ...state.values(),
    ...[...notes.values()].flatMap((n) =>
      n.released
        ? [
            n.command,
            musicalCommand({ ...n.command, type: NOTE_OFF, velocity: 0 }),
          ]
        : [n.command],
    ),
  ];
}

/** Emits a bounded lookahead queue. audioTime is always in the studio's AudioContext. */
export class CommandPlayback {
  private first: { time: number; command: IAudioCommand }[];
  private repeat: { time: number; command: IAudioCommand }[];
  private cursor = 0;
  private cycle = 0;
  private span: number;
  constructor(
    private project: Project,
    private from: number,
    private to: number,
    offset: number,
    private origin: number,
    private loop: boolean,
    private emit: (command: IAudioCommand) => void,
  ) {
    const events = projectCommands(project);
    this.span = tickToSeconds(project, to) - tickToSeconds(project, from);
    const channels = [...new Set(events.map((e) => e.command.channel))];
    const slice = (start: number) =>
      [
        // Reset expression before chasing it, including a pedal left down in a previous cycle.
        ...channels
          .flatMap((channel) => [
            musicalCommand({
              type: CONTROL_CHANGE,
              channel,
              number: 64,
              value: 0,
            }),
            musicalCommand({ type: PITCH_BEND, channel, value: 8192 }),
          ])
          .map((command) => ({ tick: start, command })),
        ...chase(events, start).map((command) => ({ tick: start, command })),
        ...events.filter((e) => e.tick >= start && e.tick < to),
        ...channels.map((channel) => ({
          tick: to,
          command: musicalCommand({
            type: CONTROL_CHANGE,
            channel,
            number: 64,
            value: 0,
          }),
        })),
        ...chase(events, to)
          .filter((command) => command.type === NOTE_ON)
          .map((command) => ({
            tick: to,
            command: musicalCommand({
              ...command,
              type: NOTE_OFF,
              velocity: 0,
            }),
          })),
      ].map((e) => ({
        time: tickToSeconds(project, e.tick),
        command: e.command,
      }));
    this.first = slice(offset);
    this.repeat = slice(from);
  }
  schedule(now: number, horizon: number) {
    if (!this.first.length && !this.repeat.length) return;
    // A suspended tab must not replay hours of missed loops.
    if (this.loop && this.span > 0) {
      const current = Math.max(
        0,
        Math.floor(
          (now - this.origin - tickToSeconds(this.project, this.from)) /
            this.span,
        ),
      );
      if (current > this.cycle) {
        this.cycle = current;
        this.cursor = 0;
      }
    }
    while (true) {
      const events = this.cycle === 0 ? this.first : this.repeat;
      if (this.cursor === events.length) {
        if (!this.loop || this.span <= 0) return;
        this.cursor = 0;
        this.cycle++;
        continue;
      }
      const event = events[this.cursor];
      const at = this.origin + event.time + this.cycle * this.span;
      if (at >= horizon) return;
      this.cursor++;
      if (at < now - 0.15) continue;
      this.emit(
        musicalCommand({
          ...event.command,
          audioTime: Math.max(now, at),
          startAt: performance.now() + Math.max(0, at - now) * 1000,
        }),
      );
    }
  }
  stop(now: number) {
    this.emit(
      musicalCommand({
        type: PLAYBACK_STOP,
        audioTime: now,
        startAt: performance.now(),
      }),
    );
  }
}
