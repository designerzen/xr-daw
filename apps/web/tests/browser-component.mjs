import assert from "node:assert/strict";

export default async function run({ frame, page }) {
  const errors = [];
  const onError = (error) => errors.push(error.message);
  page.on("pageerror", onError);
  await page.setViewportSize({ width: 1440, height: 1050 });
  await frame.goto(frame.url(), {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
  await frame.waitForFunction(
    () =>
      document
        .querySelector("xr-daw")
        ?.shadowRoot?.querySelector("#status")
        ?.textContent.includes("Ready"),
    null,
    { timeout: 60000 },
  );
  const setup = await frame.evaluate(async () => {
    const { musicalCommand } = await import("/src/app/component.ts");
    const original = document.querySelector("xr-daw");
    const fixture = {
      version: 1,
      name: "Embedded source",
      ppq: 480,
      tempos: [{ tick: 0, bpm: 120 }],
      tracks: [
        {
          id: "keys",
          name: "Keys",
          channel: 0,
          program: 4,
          muted: false,
          gain: 0.7,
        },
      ],
      notes: [
        {
          id: "first",
          trackId: "keys",
          pitch: 60,
          start: 0,
          duration: 480,
          velocity: 0.8,
        },
      ],
      sustain: [
        { trackId: "keys", tick: 0, value: 127 },
        { trackId: "keys", tick: 720, value: 0 },
      ],
      pitchBends: [{ trackId: "keys", tick: 120, value: 4096 }],
      programChanges: [{ trackId: "keys", tick: 480, program: 19 }],
    };
    original.project = fixture;
    const context = new AudioContext();
    const mixer = context.createGain();
    mixer.connect(context.destination);
    const second = document.createElement("xr-daw");
    second.id = "embedded";
    second.style.cssText =
      "position:fixed;left:35px;top:40px;width:1000px;height:800px;z-index:10";
    second.audioContext = context;
    second.destination = mixer;
    second.project = { ...fixture, name: "Independent studio" };
    const events = [],
      received = [];
    const external = new EventTarget();
    let stops = 0;
    const removeOutput = second.connectOutput({
      sendCommand(command) {
        events.push({ ...command });
      },
      allNotesOff() {
        stops++;
      },
    });
    second.addEventListener("outputEvent", (e) => received.push(e.detail));
    second.addEventListener("inputEvent", (e) => {
      // A host feeding the same command back cannot produce a routing loop.
      void second.output.sendCommand(e.detail);
    });
    document.body.append(second);
    await second.ready;
    const removeInput = second.connectInput(external);
    window.componentTest = {
      original,
      second,
      context,
      mixer,
      events,
      received,
      external,
      musicalCommand,
      removeInput,
      removeOutput,
      get stops() {
        return stops;
      },
    };
    const rect = second.shadowRoot
      .querySelector("canvas")
      .getBoundingClientRect();
    return {
      width: rect.width,
      height: rect.height,
      name: original.project.name,
      second: second.project.name,
      globalControl: !!document.querySelector("#play"),
      input: second.input.isConnected,
      output: second.output.isConnected,
    };
  });
  assert.deepEqual(setup, {
    width: 1000,
    height: 800,
    name: "Embedded source",
    second: "Independent studio",
    globalControl: false,
    input: true,
    output: true,
  });

  // A real gesture unlocks audio in both the shared-context and local-context paths.
  await frame.locator("#embedded #play").click();
  await frame.waitForFunction(() =>
    window.componentTest.events.some(
      (c) => c.type === "programChange" && c.number === 19,
    ),
  );
  const playback = await frame.evaluate(() => {
    const t = window.componentTest;
    t.second.pause();
    return {
      types: [...new Set(t.events.map((c) => c.type))],
      timed: t.events
        .filter((c) => c.type === "noteOn")
        .every((c) => Number.isFinite(c.audioTime)),
      echoed: t.received.length,
    };
  });
  for (const type of [
    "noteOn",
    "noteOff",
    "pitchBend",
    "programChange",
    "controlChange",
    "playbackStop",
  ])
    assert.ok(playback.types.includes(type), type);
  assert.equal(playback.timed, true);
  assert.equal(playback.echoed, 0);

  const incoming = await frame.evaluate(async () => {
    const t = window.componentTest;
    const commands = [
      t.musicalCommand({ type: "programChange", channel: 2, number: 19 }),
      t.musicalCommand({
        type: "controlChange",
        channel: 2,
        number: 64,
        value: 127,
      }),
      t.musicalCommand({ type: "pitchBend", channel: 2, value: 12288 }),
      t.musicalCommand({
        type: "noteOn",
        channel: 2,
        number: 67,
        velocity: 100,
      }),
      t.musicalCommand({ type: "noteOff", channel: 2, number: 67 }),
      t.musicalCommand({
        type: "controlChange",
        channel: 2,
        number: 64,
        value: 0,
      }),
    ];
    const before = t.events.length;
    for (const command of commands) await t.second.output.sendCommand(command);
    t.external.dispatchEvent(
      new CustomEvent("inputEvent", {
        detail: t.musicalCommand({
          type: "noteOn",
          channel: 10,
          number: 36,
          velocity: 90,
        }),
      }),
    );
    return {
      count: t.received.length,
      ordered: t.received.map((c) => c.type),
      echo: t.events.length - before,
      context: t.second.output.output.context === t.context,
    };
  });
  assert.equal(incoming.count, 6);
  assert.deepEqual(incoming.ordered, [
    "programChange",
    "controlChange",
    "pitchBend",
    "noteOn",
    "noteOff",
    "controlChange",
  ]);
  assert.equal(incoming.echo, 0);
  assert.equal(incoming.context, true);
  await frame.waitForFunction(() => window.componentTest.received.length === 7);

  const lifecycle = await frame.evaluate(async () => {
    const t = window.componentTest;
    t.second.style.width = "850px";
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    const width = t.second.shadowRoot
      .querySelector("canvas")
      .getBoundingClientRect().width;
    t.second.remove();
    const disconnected =
      !t.second.input.isConnected && !t.second.output.isConnected;
    const alive = t.context.state !== "closed";
    document.body.append(t.second);
    await t.second.ready;
    const name = t.second.project.name;
    const canvases = t.second.shadowRoot.querySelectorAll("canvas").length;
    t.second.remove();
    await t.context.close();
    return { width, disconnected, alive, name, canvases, stops: t.stops };
  });
  assert.deepEqual(lifecycle, {
    width: 850,
    disconnected: true,
    alive: true,
    name: "Independent studio",
    canvases: 1,
    stops: 1,
  });
  assert.deepEqual(errors, []);
  page.off("pageerror", onError);
  return {
    encapsulated: true,
    instances: 2,
    playbackCommands: true,
    incomingCommands: true,
    noEcho: true,
    resize: true,
    reconnect: true,
    sharedContextSurvives: true,
  };
}
