import { SessionMode, World, VisibilityState } from "@iwsdk/core";
import projectOptions from "virtual:iwsdk-project";
import { encodeWav, exportWav } from "./audio";
import { importMidi } from "./midi";
import { restoreProject, saveProject } from "./persistence";
import { demoProject, projectEnd } from "./project";
import {
  MEDIA_ACCEPT,
  NOTE_EXPORT_FORMATS,
  importMediaFile,
  exportNotes,
  type NoteExportId,
} from "./media-formats";
import {
  ALL_TRACKS,
  GRID_DIVISIONS,
  Session,
  type EditTool,
  type GridDivision,
  type TimelineMode,
} from "./session";
import { BOARD, sequencerSystem } from "./sequencer-system";
import { waveformSystem } from "./waveform-system";
import { outputSystem } from "./output-system";
import { OUTPUT_MODES, type OutputMode } from "./output-history";
import type { VinylCondition } from "./vinyl-playback";
import {
  CAMERA_MODES,
  SceneNavigation,
  type CameraMode,
} from "./scene-navigation";
import { InteractionFeedback } from "./interaction-feedback";
import type { Project } from "./project";
import type { AudioOptions } from "./audio-environment";
import { TrackPanel } from "./track-panel";
import { type FeedbackCue } from "./interaction-feedback";
import { installInteractionSounds } from "./interaction-sounds";
import { assetUrl } from "./asset-url";
import { barAt, barPosition, beatTick, nextBeatTick, tickAtBar } from "./meter";

function download(blob: Blob, name: string, feedback: InteractionFeedback) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  feedback.play("success");
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface AppOptions extends AudioOptions {
  project?: Project;
  storageKey?: string;
  signal: AbortSignal;
  onError?: (error: unknown) => void;
  onSession?: (session: Session) => void;
  onDispose?: () => void;
}

/** Mount one studio. All controls and listeners belong to this instance. */
export async function mountApp(
  host: HTMLElement,
  scope: ShadowRoot,
  options: AppOptions,
) {
  const feedback = new InteractionFeedback();
  const downloadFile = (blob: Blob, name: string) =>
    download(blob, name, feedback);
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  const cleanup: (() => void)[] = [];
  let destroyed = false;
  const dispose = () => {
    if (destroyed) return;
    destroyed = true;
    options.onDispose?.();
    lifetime.abort();
    options.signal.removeEventListener("abort", dispose);
    for (const release of cleanup.reverse()) {
      try {
        release();
      } catch (error) {
        console.error(error);
      }
    }
  };
  options.signal.addEventListener("abort", dispose, { once: true });
  if (options.signal.aborted) dispose();
  const root = scope.querySelector<HTMLElement>("#controls")!;
  const icons: Record<string, string> = {
    play: "M8 5l11 7-11 7z",
    pause: "M8 5v14M16 5v14",
    stop: "M6 6h12v12H6z",
    file: "M3 7h7l2 2h9v11H3zM3 7V4h7l2 3",
    settings: "M4 7h16M4 17h16M9 4v6M15 14v6",
    shorter: "M5 12h14",
    longer: "M5 12h14M12 5v14",
    audition: "M4 10h4l5-4v12l-5-4H4zM17 9q4 3 0 6",
    delete: "M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13",
    previous: "M15 5l-7 7 7 7",
    next: "M9 5l7 7-7 7",
    reset: "M4 11a8 8 0 1 1 2 7M4 4v7h7",
    select: "M6 3l12 9-5.5 1 3 6-2 1-3-6L6 18z",
    draw: "M4 20l1-4L16 5l3 3L8 19zM14 7l3 3",
    erase: "M9 20h11M4 15l9-9 6 6-8 8H8z",
    duplicate: "M8 8h11v11H8zM5 16V5h11",
  };
  const TOOLS: Record<EditTool, string> = {
    select: "Select and move notes (V)",
    draw: "Draw notes (B)",
    erase: "Erase notes (E)",
  };
  const icon = (name: string) =>
    `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[name]}"/></svg>`;
  const iconButton = (
    id: string,
    label: string,
    name: string,
    className = "",
  ) =>
    `<button type="button" id="${id}" class="icon-button ${className}" aria-label="${label}" title="${label}">${icon(name)}</button>`;
  root.innerHTML = `
  <header class="app-header">
    <div class="identity"><h1>XR DAW</h1><span id="project-name"></span></div>
    <nav aria-label="Project">
      <details id="project-menu" class="menu file-menu">
        <summary aria-label="Project menu" title="Project menu">${icon("file")}</summary>
        <div class="menu-panel">
          <label class="file-button">Open media or project<input id="open" type="file" accept="${MEDIA_ACCEPT}" /></label>
          <button id="preset">Open demo</button><hr />
          <button id="save">Save project</button><button id="export">Export WAV</button>
          <label id="note-export-options">Export notes <select id="note-export-format" aria-label="Note export format">${NOTE_EXPORT_FORMATS.map(([id, label]) => `<option value="${id}">${label}</option>`).join("")}</select></label>
          <button id="export-notes">Export notes</button>
        </div>
      </details>
      <button id="enter-ar" class="enter-xr" disabled hidden>Enter AR</button>
      <button id="enter-vr" class="enter-xr" disabled>Enter VR</button>
    </nav>
  </header>
  <nav class="view-navigation" aria-label="View">
    <button id="view-notes" type="button" aria-pressed="true">Notes</button>
    <button id="view-velocity" type="button" aria-pressed="false">Velocity</button>
    <button id="view-waveform" type="button" aria-pressed="false" hidden>Waveform</button>
    <select id="output-mode" aria-label="3D output visualisation" title="Visualise the live output in 3D">${Object.entries(
      OUTPUT_MODES,
    )
      .map(([id, mode]) => `<option value="${id}">${mode.label}</option>`)
      .join("")}</select>
    <details id="visualisers-menu" class="menu visualisers-menu">
      <summary id="visualisers-summary">Visualisers</summary>
      <div class="menu-panel" aria-label="Audio visualisers">
        ${Object.entries(OUTPUT_MODES)
          .filter(([id]) => id !== "off")
          .map(
            ([id, mode]) =>
              `<label><input type="checkbox" data-output-mode="${id}" />${mode.label}</label>`,
          )
          .join("")}
        <button id="output-clear" type="button">Clear visualisers</button>
      </div>
    </details>
  </nav>
  <nav class="scene-tools" aria-label="Scene navigation">
    <select id="camera-mode" aria-label="Camera" title="Camera: 3D perspective, or flat and oblique views that keep every bar and pitch the same size">${Object.entries(
      CAMERA_MODES,
    )
      .map(([value, mode]) => `<option value="${value}">${mode.label}</option>`)
      .join("")}</select>
    <button id="camera-look" aria-pressed="false" title="Look mode: drag anywhere to rotate the scene">Look</button>
    ${iconButton("camera-reset", "Reset view", "reset")}
    ${iconButton("camera-in", "Zoom in", "longer")}${iconButton("camera-out", "Zoom out", "shorter")}
    <span class="pitch-tools">${iconButton("higher", "Higher pitches", "next")}${iconButton("lower", "Lower pitches", "previous")}</span>
    <details class="menu navigation-help"><summary aria-label="Navigation help">?</summary><div class="menu-panel">Drag background to orbit.<br />Right-drag or Shift-drag to pan.<br />Scroll to zoom.<br />Touch: two fingers to pan and pinch.<br />Look mode lets you rotate over notes.</div></details>
  </nav>
  <nav id="edit-tools" class="edit-tools" aria-label="Editing tools">
    ${Object.entries(TOOLS)
      .map(
        ([tool, label]) =>
          `<button type="button" id="tool-${tool}" class="icon-button" aria-pressed="${tool === "select"}" aria-label="${label}" title="${label}">${icon(tool)}</button>`,
      )
      .join("")}
    <select id="grid" aria-label="Snap grid" title="Snap grid">${GRID_DIVISIONS.map(
      (division) =>
        `<option value="${division}">${division ? `1/${division * 4}` : "Off"}</option>`,
    ).join("")}</select>
  </nav>
  <details id="track-panel" class="track-panel" open>
    <summary>Tracks</summary>
    <div class="track-panel-actions"><button id="show-all-tracks" type="button">Show all</button><button id="add-track" type="button">+ Track</button></div>
    <div id="track-rows"></div>
  </details>
  <nav id="timeline-navigation" class="timeline-navigation" aria-label="Timeline">
    <select id="timeline-span" aria-label="Visible timeline" title="Visible timeline"><option value="4">4 bars</option><option value="16">16 bars</option><option value="song">Song</option></select>
    ${iconButton("previous", "Previous four bars", "previous")}
    <input id="timeline-page" type="range" min="0" max="0" step="1" value="0" aria-label="Timeline page" />
    ${iconButton("next", "Next four bars", "next")}
    <output id="timeline-range" aria-live="polite"></output>
    <button id="follow" aria-pressed="true" title="Follow playback through the song">Follow</button>
    <button id="timeline-scroll" aria-pressed="false" title="Scroll: keep the playhead centred and move the music past it">Scroll</button>
    <details id="loop-menu" class="menu loop-menu">
      <summary>Loop</summary>
      <div class="menu-panel">
        <label><input id="region-loop" type="checkbox" /> Enable loop</label>
        <p class="shortcut-hint">Drag across the ruler to loop a phrase. Bar ends are exclusive.</p>
        <div id="loop-ruler" aria-label="Drag to set loop region"><span id="loop-band"></span></div>
        <div class="loop-bars"><label>Start bar <input id="loop-start" type="number" min="1" step="any" value="1" /></label><label>End bar <input id="loop-end" type="number" min="1" step="any" value="5" /></label></div>
        <output id="loop-description"></output>
        <div class="menu-row"><button id="loop-view">Loop view</button><button id="loop-selection">Loop selection</button></div>
        <button id="loop-clear">Use whole song</button>
        <label><input id="metronome" type="checkbox" /> Metronome</label>
        <label><input id="count-in" type="checkbox" /> One-bar count-in</label>
      </div>
    </details>
  </nav>
  <section class="transport" aria-label="Transport">
    ${iconButton("play", "Play", "play", "primary")}${iconButton("stop", "Stop", "stop")}
    <span class="divider"></span>
    <select id="track" aria-label="Track" title="Track"></select>
    <label class="tempo"><input id="tempo" type="number" min="20" max="300" step="1" aria-label="Tempo" /><span>BPM</span></label>
    <output id="meter-label" aria-label="Current time signature">4/4</output>
    <label id="vinyl-control" class="vinyl-control" hidden><input id="vinyl-enabled" type="checkbox" /> Vinyl</label>
    <details id="edit-menu" class="menu edit-menu">
      <summary aria-label="Editing options" title="Editing options">${icon("settings")}</summary>
      <div class="menu-panel">
        <div class="menu-row"><label><input id="loop" type="checkbox" /> Loop</label><label><input id="mute" type="checkbox" /> Mute</label></div>
        <label>Gain <input id="gain" type="range" min="0" max="1" step="0.01" /></label><hr />
        <label class="meter-editor">Meter <input id="meter-numerator" type="number" min="1" max="255" step="1" aria-label="Beats per bar" /><span>/</span><select id="meter-denominator" aria-label="Beat unit">${[1, 2, 4, 8, 16, 32, 64, 128].map((value) => `<option value="${value}">${value}</option>`).join("")}</select></label>
        <button id="set-meter" title="Set the time signature at the start of the playhead's bar">Set meter at current bar</button><hr />
        <label><input id="feedback-enabled" type="checkbox" checked /> Interaction sounds</label>
        <label>Feedback level <input id="feedback-volume" type="range" min="0" max="1" step="0.01" aria-label="Interaction sound volume" /></label><hr />
        <label id="vinyl-condition-control" hidden>Condition <select id="vinyl-condition" aria-label="Vinyl condition"><option value="clean">Clean</option><option value="worn">Worn</option><option value="damaged">Damaged</option></select></label>
        <button id="seek">Play from this page</button><hr />
        <div class="menu-row"><button id="undo">Undo</button><button id="redo">Redo</button></div>
        <button id="add">Add note</button>
        <div class="menu-row"><button id="select-all">Select all</button><button id="quantize">Quantize</button></div>
        <div class="menu-row"><button id="cut">Cut</button><button id="copy">Copy</button><button id="paste">Paste</button></div>
        <p class="shortcut-hint">Space to play · Arrows to edit<br />Shift + arrows to resize or transpose<br />Ctrl / Cmd + click to add to the selection<br />Ctrl / Cmd + A, X, C, V, D · Q to quantize<br />V select · B draw · E erase<br />Ctrl / Cmd + Z to undo</p>
      </div>
    </details>
  </section>
  <section id="note-inspector" class="note-inspector" aria-label="Note inspector" hidden>
    <span id="note-label"></span>
    ${iconButton("shorter", "Shorter note", "shorter")}${iconButton("longer", "Longer note", "longer")}
    <input id="velocity" type="range" min="0.01" max="1" step="0.01" aria-label="Velocity" title="Velocity" disabled />
    ${iconButton("duplicate", "Repeat after itself (Ctrl+D)", "duplicate")}${iconButton("audition", "Audition note", "audition")}${iconButton("delete", "Delete note", "delete")}
  </section>
  <span id="status" class="status" role="status" aria-live="polite">Starting studio…</span>
  <div id="drop-target" aria-hidden="true">Drop music, audio or project</div>
  <output id="project-summary" class="sr-only"></output>
  <output id="position" class="sr-only">Bar 1 · Beat 1</output>
  <output id="selection" class="sr-only">Select a note to edit</output>
`;
  const element = <T extends HTMLElement>(id: string) =>
    scope.getElementById(id) as T;
  const input = (id: string) => element<HTMLInputElement>(id);
  const button = (id: string) => element<HTMLButtonElement>(id);
  const status = (message: string) => {
    element("status").textContent = message;
    element("status").classList.remove("visible");
  };
  const report = (error: unknown) => {
    options.onError?.(error);
    console.error(error);
    feedback.play("error");
    status(error instanceof Error ? error.message : String(error));
    element("status").classList.add("visible");
  };
  feedback.mount();
  const removeInteractionSounds = installInteractionSounds(root, feedback);
  cleanup.push(removeInteractionSounds, () => {
    void feedback.dispose();
  });

  const menus = [...root.querySelectorAll<HTMLDetailsElement>("details.menu")];
  const closeMenus = () =>
    menus.forEach((menu) => {
      menu.open = false;
    });
  host.addEventListener(
    "pointerdown",
    (event) => {
      if (!(event.composedPath()[0] as HTMLElement).closest("details.menu"))
        closeMenus();
    },
    { capture: true, signal },
  );
  host.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape") {
        if (menus.some((menu) => menu.open)) feedback.play("close");
        closeMenus();
      }
    },
    { signal },
  );
  menus.forEach((menu) =>
    menu.addEventListener("toggle", () => {
      if (menu.open)
        menus
          .filter((other) => other !== menu)
          .forEach((other) => {
            other.open = false;
          });
    }),
  );

  try {
    let initial = options.project ?? demoProject();
    try {
      if (!options.project && options.storageKey)
        initial = (await restoreProject(options.storageKey)) ?? initial;
    } catch (error) {
      report(error);
    }
    signal.throwIfAborted();
    const session = new Session(initial, options);
    cleanup.push(() => session.dispose());
    // IWSDK's relative scene URL would resolve against the host page.
    const world = await World.create(element<HTMLDivElement>("scene-container"), {
      ...projectOptions,
      level: assetUrl("scenes/main.iwsdk.scene.json"),
    });
    if (signal.aborted) {
      world.destroy();
      signal.throwIfAborted();
    }
    cleanup.push(() => world.destroy());
    options.onSession?.(session);
    session.onError = report;
    session.clipPlayer.onError = report;
    // Keep the music clear of the controls floating over the canvas.
    const clearArea = () => {
      const bounds = world.renderer.domElement.getBoundingClientRect();
      const visible = (selector: string) => {
        const found = root.querySelector<HTMLElement>(selector);
        return found && found.offsetParent !== null
          ? found.getBoundingClientRect()
          : null;
      };
      const tools = visible(".scene-tools");
      const editing = visible(".edit-tools");
      const tracks = visible(".track-panel[open]");
      return {
        top:
          Math.max(
            ...[".app-header", ".view-navigation"].map(
              (selector) => visible(selector)?.bottom ?? bounds.top,
            ),
          ) -
          bounds.top +
          8,
        bottom:
          bounds.bottom -
          Math.min(
            ...[".transport", "#timeline-navigation"].map(
              (selector) => visible(selector)?.top ?? bounds.bottom,
            ),
          ) +
          8,
        right: tools ? bounds.right - tools.left + 8 : 16,
        left:
          Math.max(
            editing?.right ?? bounds.left + 8,
            tracks?.right ?? bounds.left + 8,
          ) -
          bounds.left +
          8,
      };
    };
    const navigation = new SceneNavigation(
      world.camera,
      world.renderer.domElement,
      world.scene,
      clearArea,
      BOARD.z,
      feedback,
    );
    cleanup.push(() => navigation.dispose());
    const resizeViewport = () => {
      if (world.session) return;
      const container = element("scene-container");
      const width = container.clientWidth;
      const height = container.clientHeight;
      world.camera.aspect = width / Math.max(1, height);
      world.camera.fov = Math.max(
        50,
        (2 * Math.atan(3.7 / (2 * 2.8 * world.camera.aspect)) * 180) / Math.PI,
      );
      world.camera.updateProjectionMatrix();
      world.renderer.setSize(width, height);
      navigation.fit();
    };
    window.addEventListener("resize", resizeViewport, { signal });
    const observer = new ResizeObserver(resizeViewport);
    observer.observe(host);
    cleanup.push(() => observer.disconnect());
    resizeViewport();
    const setCameraMode = (mode: CameraMode) => {
      navigation.setMode(mode);
      element<HTMLSelectElement>("camera-mode").value = mode;
      // Parallel views look straight at the music, so there is nothing to rotate.
      button("camera-look").disabled = navigation.parallel;
      if (navigation.parallel && navigation.look) button("camera-look").click();
    };
    // ?camera=front|cabinet|cavalier|perspective overrides the remembered choice.
    let initialCamera: string | null = null;
    try {
      initialCamera =
        new URLSearchParams(location.search).get("camera") ??
        localStorage.getItem("xr-daw.camera");
    } catch {}
    let lastView = session.view;
    let lastOutput = session.outputModes.join(",");
    let editorCamera: CameraMode = navigation.mode;
    world.registerSystem(sequencerSystem(session, feedback));
    world.registerSystem(waveformSystem(session, feedback));
    world.registerSystem(outputSystem(session));
    let lastRevision = session.store.revision;
    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    cleanup.push(() => {
      clearTimeout(saveTimer);
      if (options.storageKey)
        void saveProject(session.store.project, options.storageKey).catch(
          console.error,
        );
    });
    let trackKey = "";

    const trackPanel = new TrackPanel(element("track-rows"), session);
    element<HTMLDetailsElement>("track-panel").open = host.clientWidth > 760;
    element("track-panel").addEventListener("toggle", () => navigation.fit());

    function sync() {
      const waveform = session.view === "waveform";
      element<HTMLSelectElement>("output-mode").value = session.outputMode;
      element("visualisers-menu").hidden = !waveform;
      element<HTMLSelectElement>("output-mode").hidden = waveform;
      element("visualisers-summary").textContent =
        `Visualisers${session.outputModes.length ? ` (${session.outputModes.length})` : ""}`;
      root
        .querySelectorAll<HTMLInputElement>("[data-output-mode]")
        .forEach((checkbox) => {
          checkbox.checked = session.outputModes.includes(
            checkbox.dataset.outputMode as Exclude<OutputMode, "off">,
          );
        });
      const outputKey = session.outputModes.join(",");
      if (outputKey !== lastOutput) {
        if (!lastOutput && outputKey) {
          editorCamera = navigation.mode;
          setCameraMode("perspective");
        } else if (!outputKey) setCameraMode(editorCamera);
        lastOutput = outputKey;
        navigation.fit();
      }
      if (session.view !== lastView) {
        lastView = session.view;
        navigation.fit();
      }
      root.classList.toggle("audio-mode", waveform);
      element("vinyl-control").hidden = !waveform;
      element("vinyl-condition-control").hidden = !waveform;
      input("vinyl-enabled").checked = session.clipPlayer.vinylEnabled;
      input("vinyl-enabled").disabled = session.clipPlayer.vinylBusy;
      element<HTMLSelectElement>("vinyl-condition").value =
        session.clipPlayer.vinylCondition;
      element<HTMLSelectElement>("vinyl-condition").disabled =
        !session.clipPlayer.vinylEnabled || session.clipPlayer.vinylBusy;
      button("view-waveform").hidden = !session.clipPlayer.clip;
      for (const view of ["notes", "velocity", "waveform"] as const)
        button(`view-${view}`).setAttribute(
          "aria-pressed",
          String(session.view === view),
        );
      const project = session.store.project;
      element("track-panel").hidden = waveform;
      if (!waveform) trackPanel.sync();
      const meter = barAt(project, session.audio.positionTick);
      element("meter-label").textContent =
        `${meter.numerator}/${meter.denominator}`;
      element("meter-label").hidden = waveform;
      element("set-meter").hidden = waveform;
      element("meter-numerator").closest<HTMLElement>("label")!.hidden =
        waveform;
      if (scope.activeElement !== input("meter-numerator"))
        input("meter-numerator").value = String(meter.numerator);
      if (scope.activeElement !== element("meter-denominator"))
        element<HTMLSelectElement>("meter-denominator").value = String(
          meter.denominator,
        );
      const region = project.loopRegion ?? {
        start: 0,
        end: projectEnd(project),
      };
      input("loop").checked = waveform
        ? session.clipPlayer.loop
        : session.audio.loop;
      input("region-loop").checked = session.audio.loop;
      input("metronome").checked = session.audio.metronome;
      input("count-in").checked = session.audio.countIn;
      input("feedback-enabled").checked = !feedback.muted;
      input("feedback-volume").value = String(feedback.volume);
      if (scope.activeElement !== input("loop-start"))
        input("loop-start").value = String(
          1 + barPosition(project, region.start),
        );
      if (scope.activeElement !== input("loop-end"))
        input("loop-end").value = String(1 + barPosition(project, region.end));
      element("loop-description").textContent = project.loopRegion
        ? `Bars ${(1 + barPosition(project, region.start)).toFixed(2)}–${(1 + barPosition(project, region.end)).toFixed(2)}`
        : "Whole song";
      const rulerStart = session.viewStart;
      const left = Math.max(
        0,
        Math.min(1, (region.start - rulerStart) / session.pageSize),
      );
      const right = Math.max(
        0,
        Math.min(1, (region.end - rulerStart) / session.pageSize),
      );
      element("loop-band").style.left = `${left * 100}%`;
      element("loop-band").style.width = `${Math.max(0, right - left) * 100}%`;
      button("loop-selection").disabled = !session.store.selectedNotes.length;
      element("timeline-navigation").hidden = waveform;
      element<HTMLSelectElement>("timeline-span").value = String(
        session.viewSpan,
      );
      const scrolling = session.timeline === "scroll";
      element("timeline-navigation").classList.toggle("scrolling", scrolling);
      // A scrolling timeline always offers the scrubber, even for a short song.
      element("timeline-navigation").classList.toggle(
        "single-page",
        !scrolling && projectEnd(project) <= session.pageSize,
      );
      button("timeline-scroll").setAttribute("aria-pressed", String(scrolling));
      button("seek").textContent = scrolling
        ? "Play from playhead"
        : "Play from this page";
      updateTimeline();
      button("follow").setAttribute(
        "aria-pressed",
        String(session.followPlayback),
      );
      const nextTrackKey = JSON.stringify(
        project.tracks.map((t) => [t.id, t.name]),
      );
      const select = element<HTMLSelectElement>("track");
      select.disabled = waveform;
      input("tempo").disabled = waveform;
      element("note-export-options").hidden = waveform;
      button("export-notes").hidden = waveform;
      if (trackKey !== nextTrackKey) {
        select.replaceChildren(
          ...[{ id: ALL_TRACKS, name: "All tracks" }, ...project.tracks].map(
            (t) => {
              const option = document.createElement("option");
              option.value = t.id;
              option.textContent = t.name;
              return option;
            },
          ),
        );
        trackKey = nextTrackKey;
      }
      select.value = session.allTracks ? ALL_TRACKS : session.trackId;
      input("tempo").value = String(
        Math.round(project.tempos[0].bpm * 100) / 100,
      );
      input("gain").value = String(
        waveform ? session.clipPlayer.gain : (session.track?.gain ?? 0.7),
      );
      input("mute").checked = waveform
        ? session.clipPlayer.muted
        : (session.track?.muted ?? false);
      for (const tool of Object.keys(TOOLS) as EditTool[])
        button(`tool-${tool}`).setAttribute(
          "aria-pressed",
          String(session.tool === tool),
        );
      button("tool-draw").disabled = session.view !== "notes";
      element<HTMLSelectElement>("grid").value = String(session.grid);
      if (!navigation.look)
        world.renderer.domElement.style.cursor =
          session.view !== "notes" || session.tool === "select"
            ? "default"
            : session.tool === "draw"
              ? "cell"
              : "crosshair";
      const note = waveform ? undefined : session.store.selected;
      const count = waveform ? 0 : session.store.selectedNotes.length;
      element("note-inspector").hidden = !note;
      if (count > 1) element("note-label").textContent = `${count} notes`;
      else if (note) {
        const pitchNames = [
          "C",
          "C♯",
          "D",
          "D♯",
          "E",
          "F",
          "F♯",
          "G",
          "G♯",
          "A",
          "A♯",
          "B",
        ];
        element("note-label").textContent =
          `${pitchNames[note.pitch % 12]}${Math.floor(note.pitch / 12) - 1}`;
      }
      element("selection").textContent = note
        ? `MIDI ${note.pitch} · ${(note.start / project.ppq).toFixed(2)} beats · ${(note.duration / project.ppq).toFixed(2)} long`
        : "Select a note to edit";
      input("velocity").disabled = !note;
      input("velocity").value = String(note?.velocity ?? 0.7);
      for (const id of ["shorter", "longer", "duplicate", "audition", "delete"])
        button(id).disabled = !note;
      for (const id of ["quantize", "cut", "copy"])
        button(id).disabled = waveform || !count;
      button("paste").disabled = waveform || !session.clipboard.length;
      button("select-all").disabled = waveform;
      button("undo").disabled = waveform || !session.store.canUndo;
      button("redo").disabled = waveform || !session.store.canRedo;
      for (const id of ["add", "lower", "higher"])
        button(id).disabled = waveform;
      button("previous").disabled = waveform || session.pageTick === 0;
      button("next").disabled =
        waveform || session.pageTick + session.pageSize >= projectEnd(project);
      element("project-name").textContent = waveform
        ? session.clipPlayer.clip!.name
        : project.name;
      button("save").textContent = waveform ? "Download audio" : "Save project";
      element("project-summary").textContent = waveform
        ? `${session.clipPlayer.clip!.name} · ${session.clipPlayer.clip!.analysis.channels.reduce((count, channel) => count + channel.amplitudes.length, 0)} circles`
        : `${project.name} · ${project.notes.length} notes · ${session.visibleNotes.length} in view`;
      if (lastRevision !== session.store.revision) {
        lastRevision = session.store.revision;
        clearTimeout(saveTimer);
        if (options.storageKey)
          saveTimer = setTimeout(() => {
            void saveProject(session.store.project, options.storageKey!)
              .then(() => status("Saved on this device"))
              .catch(report);
          }, 400);
      }
    }
    let scrubbing = false;
    /** Pages: the slider picks a page. Scroll: it is the song position, in beats. */
    function updateTimeline() {
      const project = session.store.project;
      const end = projectEnd(project);
      const totalBars = session.totalBars;
      const slider = input("timeline-page");
      if (session.timeline === "scroll") {
        const tick = Math.min(end - 1, session.audio.positionTick);
        slider.step = String(project.ppq);
        slider.max = String(end - 1);
        if (!scrubbing) slider.value = String(tick);
        const current = barAt(project, tick).index + 1;
        element("timeline-range").textContent = `${current} / ${totalBars}`;
        slider.setAttribute("aria-label", "Song position");
        slider.setAttribute("aria-valuetext", `Bar ${current} of ${totalBars}`);
        return;
      }
      slider.step = "1";
      slider.max = String(session.lastPageIndex);
      slider.value = String(session.pageIndex);
      const firstBar = barAt(project, session.pageTick).index + 1;
      const lastBar = Math.min(
        barAt(project, session.pageTick + session.pageSize - 1e-6).index + 1,
        totalBars,
      );
      element("timeline-range").textContent =
        `${firstBar}–${lastBar} / ${totalBars}`;
      slider.setAttribute("aria-label", "Timeline page");
      slider.setAttribute(
        "aria-valuetext",
        `Bars ${firstBar} to ${lastBar} of ${totalBars}`,
      );
    }
    const unsubscribe = session.subscribe(sync);
    const unsubscribeFeedback = feedback.subscribe(() => session.emit());
    cleanup.push(unsubscribe, unsubscribeFeedback);
    sync();
    const handle = (id: string, action: () => void | Promise<void>) => {
      button(id).onclick = () => {
        Promise.resolve()
          .then(action)
          .then(() => {
            element<HTMLDetailsElement>("project-menu").open = false;
          })
          .catch(report);
      };
    };
    // Session requests must be made directly during the user's click, without awaiting file/audio loading.
    let requestingXR = false;
    let xrMode: "vr" | "ar" = "vr";
    const enterXR = (mode: "vr" | "ar") => () => {
      if (world.session) world.exitXR();
      else {
        world.renderer.setSize(window.innerWidth, window.innerHeight);
        requestingXR = true;
        xrMode = mode;
        navigation.setImmersive(true);
        void session.audio.unlock().catch(report);
        world.launchXR({
          sessionMode:
            mode === "ar" ? SessionMode.ImmersiveAR : SessionMode.ImmersiveVR,
        });
      }
    };
    button("enter-vr").disabled = false;
    button("enter-vr").onclick = enterXR("vr");
    button("enter-ar").onclick = enterXR("ar");
    // AR is offered only where the browser can show the real world behind the scene.
    let arSupported = false;
    void navigator.xr
      ?.isSessionSupported("immersive-ar")
      .then((supported) => {
        if (destroyed) return;
        arSupported = supported;
        button("enter-ar").disabled = !supported;
        button("enter-ar").hidden = !supported || !!world.session;
      })
      .catch(() => {});
    const visibilityCleanup = world.visibilityState.subscribe((value) => {
      const immersive = value !== VisibilityState.NonImmersive;
      if (immersive && requestingXR) {
        requestingXR = false;
        feedback.play("success");
      }
      navigation.setImmersive(immersive);
      root.classList.toggle("immersive", immersive);
      button("enter-vr").textContent = immersive ? "Exit VR" : "Enter VR";
      button("enter-ar").textContent = immersive ? "Exit AR" : "Enter AR";
      button("enter-vr").hidden = immersive && xrMode === "ar";
      button("enter-ar").hidden =
        !arSupported || (immersive && xrMode === "vr");
      if (!immersive) {
        resizeViewport();
      }
      if (
        value === VisibilityState.Hidden ||
        value === VisibilityState.VisibleBlurred
      )
        session.pause();
    });
    cleanup.push(visibilityCleanup);
    handle("play", () => session.togglePlay());
    handle("stop", () => session.stop());
    handle("view-notes", () => session.setView("notes"));
    handle("view-velocity", () => session.setView("velocity"));
    handle("view-waveform", () => session.setView("waveform"));
    element<HTMLSelectElement>("output-mode").onchange = () =>
      session.setOutputMode(
        element<HTMLSelectElement>("output-mode").value as OutputMode,
      );
    root
      .querySelectorAll<HTMLInputElement>("[data-output-mode]")
      .forEach((checkbox) => {
        checkbox.onchange = () =>
          session.toggleOutputMode(
            checkbox.dataset.outputMode as Exclude<OutputMode, "off">,
          );
      });
    handle("output-clear", () => session.setOutputMode("off"));
    handle("previous", () => session.page(-1));
    handle("next", () => session.page(1));
    handle("follow", () => session.toggleFollow());
    input("timeline-page").oninput = () => {
      const value = Number(input("timeline-page").value);
      if (session.timeline === "scroll")
        void session.seekTo(value).catch(report);
      else session.goToPage(value);
    };
    // Keep playback from pulling the thumb away while it is held.
    input("timeline-page").onpointerdown = () => {
      scrubbing = true;
    };
    input("timeline-page").onpointerup = input(
      "timeline-page",
    ).onpointercancel = () => {
      scrubbing = false;
    };
    const setTimeline = (mode: TimelineMode) => {
      session.setTimeline(mode);
      try {
        localStorage.setItem("xr-daw.timeline", mode);
      } catch {}
    };
    handle("timeline-scroll", () =>
      setTimeline(session.timeline === "scroll" ? "pages" : "scroll"),
    );
    try {
      // ?timeline=scroll|pages overrides the remembered choice.
      const saved =
        new URLSearchParams(location.search).get("timeline") ??
        localStorage.getItem("xr-daw.timeline");
      if (saved === "scroll" || saved === "pages") session.setTimeline(saved);
    } catch {}
    element<HTMLSelectElement>("timeline-span").onchange = () => {
      const value = element<HTMLSelectElement>("timeline-span").value;
      session.setViewSpan(value === "song" ? "song" : value === "16" ? 16 : 4);
    };
    handle("camera-look", () => {
      navigation.look = !navigation.look;
      button("camera-look").setAttribute(
        "aria-pressed",
        String(navigation.look),
      );
      world.renderer.domElement.style.cursor = navigation.look
        ? "grab"
        : "default";
    });
    handle("camera-reset", () => navigation.reset());
    setCameraMode(
      initialCamera && initialCamera in CAMERA_MODES
        ? (initialCamera as CameraMode)
        : "cabinet",
    );
    element<HTMLSelectElement>("camera-mode").onchange = (event) => {
      const mode = (event.target as HTMLSelectElement).value as CameraMode;
      setCameraMode(mode);
      try {
        localStorage.setItem("xr-daw.camera", mode);
      } catch {}
    };
    handle("camera-in", () => navigation.zoom(0.85));
    handle("camera-out", () => navigation.zoom(1 / 0.85));
    handle("lower", () => session.scrollPitch(-1));
    handle("higher", () => session.scrollPitch(1));
    handle("seek", () => session.playFromView());
    handle("shorter", () => session.resize(-1));
    handle("longer", () => session.resize(1));
    handle("undo", () => session.store.undo());
    handle("redo", () => session.store.redo());
    handle("add", () => {
      session.addNote();
      closeMenus();
    });
    handle("delete", () => session.deleteNote());
    handle("duplicate", () => session.duplicate());
    handle("select-all", () => session.selectAll());
    handle("quantize", () => session.quantize());
    handle("cut", () => session.cut());
    handle("copy", () => session.copy());
    handle("paste", () => {
      session.paste();
      closeMenus();
    });
    for (const tool of Object.keys(TOOLS) as EditTool[])
      handle(`tool-${tool}`, () => session.setTool(tool));
    element<HTMLSelectElement>("grid").onchange = () =>
      session.setGrid(
        Number(element<HTMLSelectElement>("grid").value) as GridDivision,
      );
    // A tap on empty space clears the selection, as in most editors.
    navigation.onTap = () => {
      if (session.view !== "waveform" && session.store.selectedIds.length)
        session.store.select(null);
    };
    handle("audition", async () => {
      if (session.store.selected)
        await session.audio.audition(
          session.store.selected,
          session.track?.gain,
          session.track,
          session.store.project,
        );
    });
    input("loop").onchange = () => {
      session.setLoop(input("loop").checked);
    };
    input("feedback-enabled").onchange = () =>
      feedback.configure({ muted: !input("feedback-enabled").checked });
    input("feedback-volume").oninput = () =>
      feedback.configure({ volume: Number(input("feedback-volume").value) });
    input("region-loop").onchange = () =>
      session.setLoop(input("region-loop").checked);
    input("metronome").onchange = () => {
      session.audio.metronome = input("metronome").checked;
      session.emit();
    };
    input("count-in").onchange = () => {
      session.audio.countIn = input("count-in").checked;
      session.emit();
    };
    handle("loop-view", () => session.loopView());
    handle("set-meter", () => {
      try {
        session.setTimeSignature(
          Number(input("meter-numerator").value),
          Number(element<HTMLSelectElement>("meter-denominator").value),
        );
      } catch (error) {
        sync();
        throw error;
      }
    });
    handle("loop-selection", () => session.loopSelection());
    handle("loop-clear", () =>
      session.store.edit((p) => {
        delete p.loopRegion;
      }),
    );
    handle("show-all-tracks", () => session.selectTrack(ALL_TRACKS));
    handle("add-track", () => session.addTrack());
    const setLoopBars = () => {
      const project = session.store.project;
      const invalid =
        Number(input("loop-start").value) < 1 ||
        Number(input("loop-end").value) <= Number(input("loop-start").value);
      if (invalid) feedback.play("error");
      else
        session.setLoopRegion(
          tickAtBar(project, Number(input("loop-start").value) - 1),
          tickAtBar(project, Number(input("loop-end").value) - 1),
        );
      const region = session.store.project.loopRegion ?? {
        start: 0,
        end: projectEnd(session.store.project),
      };
      input("loop-start").value = String(
        1 + barPosition(project, region.start),
      );
      input("loop-end").value = String(1 + barPosition(project, region.end));
      sync();
    };
    input("loop-start").onchange = setLoopBars;
    input("loop-end").onchange = setLoopBars;
    const ruler = element("loop-ruler");
    let loopDrag:
      | { pointer: number; start: number; viewStart: number; span: number }
      | undefined;
    const rulerTick = (event: PointerEvent) => {
      const rect = ruler.getBoundingClientRect();
      const start = loopDrag?.viewStart ?? session.viewStart;
      const span = loopDrag?.span ?? session.pageSize;
      return (
        start +
        Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) *
          span
      );
    };
    ruler.onpointerdown = (event) => {
      if (event.button !== 0) return;
      loopDrag = {
        pointer: event.pointerId,
        start: rulerTick(event),
        viewStart: session.viewStart,
        span: session.pageSize,
      };
      feedback.play("grab");
      ruler.setPointerCapture(event.pointerId);
    };
    ruler.onpointermove = (event) => {
      if (!loopDrag || loopDrag.pointer !== event.pointerId) return;
      const end = rulerTick(event);
      feedback.play(
        "adjust",
        "down",
        (end - loopDrag.viewStart) / loopDrag.span,
      );
      element("loop-band").style.left =
        `${((Math.min(loopDrag.start, end) - loopDrag.viewStart) / loopDrag.span) * 100}%`;
      element("loop-band").style.width =
        `${(Math.abs(end - loopDrag.start) / loopDrag.span) * 100}%`;
    };
    ruler.onpointerup = (event) => {
      if (!loopDrag || loopDrag.pointer !== event.pointerId) return;
      const project = session.store.project;
      const end = rulerTick(event);
      const start = beatTick(project, Math.min(loopDrag.start, end));
      session.setLoopRegion(
        start,
        Math.max(
          nextBeatTick(project, start),
          beatTick(project, Math.max(loopDrag.start, end)),
        ),
      );
      loopDrag = undefined;
      feedback.play("drop");
      ruler.releasePointerCapture(event.pointerId);
    };
    ruler.onpointercancel = () => {
      loopDrag = undefined;
      feedback.play("back");
      sync();
    };
    const configureVinyl = async () => {
      const condition = element<HTMLSelectElement>("vinyl-condition")
        .value as VinylCondition;
      const operation = session.clipPlayer.configureVinyl(
        input("vinyl-enabled").checked,
        condition,
      );
      session.emit();
      status("Preparing vinyl…");
      element("status").classList.add("visible");
      try {
        await operation;
        status("Audio ready");
        feedback.play("success");
      } catch (error) {
        report(error);
      } finally {
        session.emit();
      }
    };
    input("vinyl-enabled").onchange = () => {
      void configureVinyl();
    };
    element<HTMLSelectElement>("vinyl-condition").onchange = () => {
      void configureVinyl();
    };
    input("tempo").onchange = () => {
      const bpm = Number(input("tempo").value);
      if (!Number.isFinite(bpm) || bpm < 20 || bpm > 300) {
        feedback.play("error");
        sync();
        return;
      }
      // Scale all tempo changes together, preserving the imported tempo map's relative changes.
      const ratio = bpm / session.store.project.tempos[0].bpm;
      try {
        session.store.edit((p) => {
          p.tempos.forEach((t) => {
            t.bpm *= ratio;
          });
        });
      } catch (error) {
        report(error);
        sync();
      }
    };
    element<HTMLSelectElement>("track").onchange = (event) =>
      session.selectTrack((event.target as HTMLSelectElement).value);
    input("gain").onchange = () =>
      session.view === "waveform"
        ? (session.clipPlayer.gain = Number(input("gain").value))
        : session.store.edit((p) => {
            const t = p.tracks.find((t) => t.id === session.trackId);
            if (t) t.gain = Number(input("gain").value);
          });
    input("mute").onchange = () =>
      session.view === "waveform"
        ? (session.clipPlayer.muted = input("mute").checked)
        : session.store.edit((p) => {
            const t = p.tracks.find((t) => t.id === session.trackId);
            if (t) t.muted = input("mute").checked;
          });
    input("velocity").onchange = () =>
      session.setVelocity(Number(input("velocity").value));
    const fileName = () =>
      session.store.project.name.replace(/[^\w -]/g, "").trim() || "xr-daw";
    handle("save", () =>
      session.view === "waveform"
        ? downloadFile(
            session.clipPlayer.clip!.file,
            session.clipPlayer.clip!.name,
          )
        : downloadFile(
            new Blob([JSON.stringify(session.store.project, null, 2)], {
              type: "application/json",
            }),
            `${fileName()}.xrdaw.json`,
          ),
    );
    handle("export", async () => {
      button("export").disabled = true;
      status("Rendering WAV…");
      try {
        const clip =
          session.view === "waveform" ? session.clipPlayer.clip : undefined;
        downloadFile(
          clip
            ? encodeWav(await session.clipPlayer.exportBuffer())
            : await exportWav(session.store.project),
          `${clip ? clip.name.replace(/\.[^.]+$/, "") + (session.clipPlayer.vinylEnabled ? `-vinyl-${session.clipPlayer.vinylCondition}` : "") : fileName()}.wav`,
        );
        status("WAV exported");
      } finally {
        button("export").disabled = false;
      }
    });
    handle("export-notes", async () => {
      button("export-notes").disabled = true;
      try {
        const format = element<HTMLSelectElement>("note-export-format")
          .value as NoteExportId;
        const info = NOTE_EXPORT_FORMATS.find(([id]) => id === format)!;
        const blob = await exportNotes(session.store.project, format);
        downloadFile(blob, `${fileName()}.${info[2]}`);
        status(`${info[1]} exported`);
      } finally {
        button("export-notes").disabled = false;
      }
    });
    handle("preset", async () => {
      const request = ++mediaRequest;
      session.clipPlayer.cancelDecode();
      const response = await fetch(
        assetUrl("assets/midi/Stories_100BPM_Gmin.mid"),
      );
      if (!response.ok)
        throw new Error(`Could not load preset (${response.status}).`);
      if (request !== mediaRequest || destroyed) return;
      session.load(
        importMidi(new Uint8Array(await response.arrayBuffer()), "Stories"),
      );
      status("Preset imported");
      feedback.play("success");
    });
    let mediaRequest = 0;
    const loadMedia = async (file: File) => {
      const request = ++mediaRequest;
      session.clipPlayer.cancelDecode();
      try {
        status("Opening file…");
        const imported = await importMediaFile(file);
        if (request !== mediaRequest || destroyed) return;
        if (imported.kind === "audio") {
          status("Decoding audio and analyzing spectrum…");
          element("status").classList.add("visible");
          const clip = await session.clipPlayer.decode(file);
          if (request !== mediaRequest || destroyed) return;
          session.loadClip(clip);
          if (session.clipPlayer.vinylEnabled) {
            const operation = session.clipPlayer.configureVinyl(true);
            session.emit();
            await operation;
            if (request !== mediaRequest || destroyed) return;
            session.emit();
          }
          status("Audio ready · click to play, drag to scratch");
          feedback.play("success");
          return;
        }
        session.load(imported.project);
        status("Project loaded");
        feedback.play("success");
      } catch (error) {
        if (request === mediaRequest && !destroyed) report(error);
      }
    };
    input("open").onchange = () => {
      const file = input("open").files?.[0];
      input("open").value = "";
      if (file) void loadMedia(file);
    };
    let dragDepth = 0;
    const dragEnter = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      dragDepth++;
      if (dragDepth === 1) feedback.play("hover", "up");
      element("drop-target").classList.add("visible");
    };
    const dragOver = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    };
    const dragLeave = () => {
      if (--dragDepth <= 0) {
        dragDepth = 0;
        element("drop-target").classList.remove("visible");
      }
    };
    const drop = (event: DragEvent) => {
      event.preventDefault();
      dragDepth = 0;
      element("drop-target").classList.remove("visible");
      const file = event.dataTransfer?.files[0];
      if (file) {
        feedback.play("open");
        void loadMedia(file);
      }
    };
    host.addEventListener("dragenter", dragEnter, { signal });
    host.addEventListener("dragover", dragOver, { signal });
    host.addEventListener("dragleave", dragLeave, { signal });
    host.addEventListener("drop", drop, { signal });
    const keyboard = (event: KeyboardEvent) => {
      const target = event.composedPath()[0] as HTMLElement;
      if (
        target.closest(
          "input, select, textarea, button, summary, [contenteditable]",
        )
      )
        return;
      if (event.code === "Space") {
        event.preventDefault();
        if (event.repeat) return;
        feedback.play(session.playing ? "pause" : "play");
        void session.togglePlay().catch(report);
      }
      if (session.view === "waveform") {
        if (event.code === "ArrowLeft" || event.code === "ArrowRight") {
          event.preventDefault();
          feedback.play("navigate");
          void session.clipPlayer
            .play(
              session.clipPlayer.positionSeconds +
                (event.code === "ArrowLeft" ? -1 : 1),
            )
            .catch(report);
        }
        return;
      }
      if (event.code === "Delete" || event.code === "Backspace") {
        event.preventDefault();
        if (session.store.selectedNotes.length) feedback.play("erase");
        session.deleteNote();
      }
      const command = event.ctrlKey || event.metaKey;
      if (command && event.code === "KeyZ") {
        event.preventDefault();
        feedback.play(event.shiftKey ? "navigate" : "back");
        event.shiftKey ? session.store.redo() : session.store.undo();
      }
      const commands: Record<string, () => void> = {
        KeyA: () => session.selectAll(),
        KeyC: () => session.copy(),
        KeyX: () => session.cut(),
        KeyV: () => session.paste(),
        KeyD: () => session.duplicate(),
      };
      const keys: Record<string, () => void> = {
        KeyV: () => session.setTool("select"),
        KeyB: () => session.setTool("draw"),
        KeyE: () => session.setTool("erase"),
        KeyQ: () => session.quantize(),
        Escape: () => session.store.select(null),
      };
      const shortcut = command
        ? commands[event.code]
        : event.altKey || event.shiftKey
          ? undefined
          : keys[event.code];
      if (shortcut) {
        event.preventDefault();
        const cues: Record<string, FeedbackCue> = command
          ? {
              KeyA: "select",
              KeyC: "select",
              KeyX: "erase",
              KeyV: "create",
              KeyD: "create",
            }
          : {
              KeyV: "select",
              KeyB: "select",
              KeyE: "select",
              KeyQ: "adjust",
              Escape: "back",
            };
        feedback.play(cues[event.code]);
        shortcut();
      }
      if (
        event.code.startsWith("Arrow") &&
        session.store.selectedNotes.length
      ) {
        event.preventDefault();
        feedback.play("adjust");
        if (event.shiftKey && ["ArrowLeft", "ArrowRight"].includes(event.code))
          session.resize(event.code === "ArrowLeft" ? -1 : 1);
        else
          session.nudge(
            event.code === "ArrowLeft"
              ? -1
              : event.code === "ArrowRight"
                ? 1
                : 0,
            (event.code === "ArrowUp"
              ? 1
              : event.code === "ArrowDown"
                ? -1
                : 0) * (event.shiftKey ? 12 : 1),
          );
      }
    };
    host.addEventListener("keydown", keyboard, { signal });
    const interval = setInterval(() => {
      if (requestingXR && !world.sessionRequestPending) {
        requestingXR = false;
        if (!world.session) {
          navigation.setImmersive(false);
          resizeViewport();
          report(
            new Error(
              "VR did not start. Check headset support and browser permissions.",
            ),
          );
        }
      }
      if (session.timeline === "scroll" && session.view !== "waveform")
        updateTimeline();
      const meter = barAt(session.store.project, session.audio.positionTick);
      element("meter-label").textContent =
        `${meter.numerator}/${meter.denominator}`;
      element("position").textContent =
        session.view === "waveform"
          ? `${session.clipPlayer.positionSeconds.toFixed(2)}s / ${session.clipPlayer.clip!.buffer.duration.toFixed(2)}s`
          : `Bar ${meter.index + 1} · Beat ${meter.beat.toFixed(1)}`;
      const playLabel = session.playing ? "Pause" : "Play";
      if (button("play").getAttribute("aria-label") !== playLabel) {
        button("play").setAttribute("aria-label", playLabel);
        button("play").title = playLabel;
        button("play").innerHTML = icon(
          session.audio.playing ? "pause" : "play",
        );
      }
    }, 100);
    cleanup.push(() => clearInterval(interval));
    window.addEventListener("pagehide", dispose, { once: true, signal });
    status(options.storageKey ? "Ready · autosaves on this device" : "Ready");
    return { session, world, dispose, loadMedia };
  } catch (error) {
    dispose();
    throw error;
  }
}
