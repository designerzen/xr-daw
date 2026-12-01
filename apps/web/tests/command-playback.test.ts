import assert from "node:assert/strict";
import test from "node:test";
import { CommandPlayback, projectCommands } from "../src/app/command-playback";
import { AudioEnvironment } from "../src/app/audio-environment";
import {
  NOTE_ON,
  NOTE_OFF,
  CONTROL_CHANGE,
  PITCH_BEND,
  PROGRAM_CHANGE,
  PLAYBACK_STOP,
} from "audiobus/commands/commands.ts";
import type { IAudioCommand } from "audiobus/commands/audio-command-interface.ts";
import type { Project } from "../src/app/project";

function fixture(): Project {
  return {
    version: 1,
    name: "Command test",
    ppq: 480,
    tempos: [{ tick: 0, bpm: 120 }],
    tracks: [
      {
        id: "piano",
        name: "Piano",
        gain: 1,
        muted: false,
        program: 4,
        channel: 2,
      },
    ],
    notes: [
      {
        id: "n",
        trackId: "piano",
        pitch: 60,
        start: 0,
        duration: 240,
        velocity: 0.5,
      },
    ],
    sustain: [
      { trackId: "piano", tick: 0, value: 127 },
      { trackId: "piano", tick: 720, value: 0 },
    ],
    pitchBends: [{ trackId: "piano", tick: 120, value: 4096 }],
    programChanges: [{ trackId: "piano", tick: 480, program: 19 }],
  };
}

test("HarmonEasy commands preserve channels, raw key lengths, pedals, programs and bend precision", () => {
  const events = projectCommands(fixture());
  assert.ok(events.every((e) => e.command.channel === 3));
  assert.equal(events.find((e) => e.command.type === NOTE_OFF)?.tick, 240);
  assert.equal(
    events.find((e) => e.command.type === PITCH_BEND)?.command.value,
    12288,
  );
  assert.equal(
    events.find((e) => e.tick === 480 && e.command.type === PROGRAM_CHANGE)
      ?.command.value,
    19,
  );
  assert.equal(
    events.find((e) => e.command.type === CONTROL_CHANGE)?.command.value,
    127,
  );
  assert.equal(
    events.find((e) => e.command.type === NOTE_ON)?.command.velocity,
    64,
  );
  const muted = fixture();
  muted.tracks[0].muted = true;
  assert.equal(projectCommands(muted).length, 0);
});

test("command scheduling keeps releases within lookahead and chases pedal-held notes on seek", () => {
  const emitted: IAudioCommand[] = [];
  const playback = new CommandPlayback(fixture(), 0, 1920, 0, 10, false, (c) =>
    emitted.push(c),
  );
  playback.schedule(10, 10.15);
  assert.equal(
    emitted.some((c) => c.type === NOTE_OFF),
    false,
  );
  assert.equal(emitted.find((c) => c.type === NOTE_ON)?.audioTime, 10);
  playback.schedule(10.15, 10.3);
  assert.equal(emitted.find((c) => c.type === NOTE_OFF)?.audioTime, 10.25);
  const chased: IAudioCommand[] = [];
  const seek = new CommandPlayback(fixture(), 0, 1920, 600, 10, false, (c) =>
    chased.push(c),
  );
  seek.schedule(10.625, 10.775);
  assert.equal(chased.find((c) => c.type === PROGRAM_CHANGE)?.number, 19);
  assert.equal(
    [...chased].reverse().find((c) => c.type === PITCH_BEND)?.value,
    12288,
  );
  assert.equal(chased.filter((c) => c.type === NOTE_ON).length, 1);
  assert.equal(chased.filter((c) => c.type === NOTE_OFF).length, 1);
  assert.equal(chased.find((c) => c.type === NOTE_OFF)?.audioTime, 10.625);
});

test("loop boundaries release channels, restore controls and do not replay stalled cycles", () => {
  const emitted: IAudioCommand[] = [];
  const playback = new CommandPlayback(fixture(), 0, 960, 0, 0, true, (c) =>
    emitted.push(c),
  );
  playback.schedule(0, 0.15);
  playback.schedule(0.9, 1.1);
  const boundary = emitted.filter((c) => c.audioTime === 1);
  assert.ok(
    boundary.some(
      (c) => c.type === CONTROL_CHANGE && c.number === 64 && c.value === 0,
    ),
  );
  assert.ok(boundary.some((c) => c.type === PITCH_BEND && c.value === 8192));
  assert.ok(boundary.some((c) => c.type === PROGRAM_CHANGE && c.number === 4));
  assert.equal(boundary.filter((c) => c.type === NOTE_ON).length, 1);
  emitted.length = 0;
  playback.schedule(3600, 3600.15);
  assert.ok(emitted.length < 15);
  assert.equal(emitted.filter((c) => c.type === NOTE_ON).length, 1);
  playback.stop(3600.1);
  assert.equal(emitted.at(-1)?.type, PLAYBACK_STOP);
  const muted = fixture();
  muted.tracks[0].muted = true;
  const silent: IAudioCommand[] = [];
  new CommandPlayback(muted, 0, 960, 0, 0, true, (c) =>
    silent.push(c),
  ).schedule(0, 0.15);
  assert.deepEqual(silent, []);
});

test("shared AudioContext ownership and destinations are isolated on disposal", () => {
  let closes = 0,
    disconnects = 0;
  const destination = {} as AudioNode;
  const context = {
    destination,
    createGain: () => ({
      connect: (target: AudioNode) => assert.equal(target, destination),
      disconnect: () => disconnects++,
    }),
    close: () => closes++,
  } as unknown as AudioContext;
  const environment = new AudioEnvironment({ audioContext: context });
  assert.equal(environment.audioContext, context);
  assert.ok(environment.output);
  environment.dispose();
  environment.dispose();
  assert.equal(closes, 0);
  assert.equal(disconnects, 1);
  assert.throws(() => environment.audioContext, /disposed/);
  assert.throws(
    () =>
      new AudioEnvironment({
        audioContext: context,
        destination: { context: {} } as AudioNode,
      }),
    /supplied AudioContext/,
  );
});
