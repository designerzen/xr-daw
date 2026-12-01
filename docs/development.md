# Development and testing

The application workspace is `apps/web` (`@xr-daw/web`). Root pnpm commands use Turborepo to run its tasks, filtered to the app. `turbo.json` declares dependencies, environment variables, and cached outputs. The production build is `apps/web/dist`.

`component.ts` registers `<xr-daw>` and exposes stable HarmonEasy input/output adapters. `app.ts` mounts one studio inside its shadow root and owns a cleanup stack and AbortSignal for listeners and startup cancellation. `main.ts` only starts the standalone integration. `AudioEnvironment` shares a studio's context and output bus between sequencer, clip playback and live input monitoring, while preserving host ownership of supplied contexts. `harmoneasy.ts` bridges native command events without echoing incoming commands. `command-playback.ts` uses the native MIDI channel allocation, schedules a bounded lookahead queue, and chases controllers and pedal-held notes when seeking or looping.

The build emits a stable `xr-daw.js` ES module with named public exports alongside the standalone entry. `asset-url.ts` is deliberately emitted as its own chunk under `assets/`; its URLs resolve against the distribution root, independently of the embedding page's URL. Public audio workers, demo MIDI and spatial UI assets retain their relative directory structure. Keep the entire distribution together when deploying it under a nested path.

Interaction audio uses the pinned Button Synth source under `src/vendor/button-synth`; preserve its upstream files and notices when updating it. `interaction-feedback.ts` owns cue choices, rate limits and device preferences, and `interaction-sounds.ts` delegates desktop control events. Spatial editing, navigation and waveform systems trigger the same service. Its lazy AudioContext is separate from musical playback and analysis. `test:feedback` exercises real pointer/keyboard and spatial menu activation, renders every cue and compares music exports with feedback active. Notices are also copied into `public/vendor/button-synth` for distribution.

## Library packages

`packages/netronome` and `packages/audiobus` are git submodules of [designerzen/netronome](https://github.com/designerzen/netronome) and [designerzen/audiobus](https://github.com/designerzen/audiobus), pinned to a commit. `pnpm-workspace.yaml` makes them workspace packages; the app depends on both with `workspace:*`. Run `pnpm run upgrade:packages` to move both to their latest upstream commits, then commit the new submodule pointers. On Windows, run `git config --global core.longpaths true` before cloning, because some audiobus file paths exceed the default limit.

netronome ships its built `dist` in Git, so the app uses it as committed and Turbo does not rebuild it. Make changes in the netronome repository and rebuild there.

audiobus resolves its companion packages from GitHub and installs without dependency-removal overrides. The workspace permits the TypeScript build script for the pinned audiobus-protocol dependency. The app imports focused FM and command subpaths; bundling the entire root entry additionally requires `worker: { format: "es" }` for its AI worker. Run `pnpm --filter audiobus exec vitest run` to check the library separately from the app. Its Magenta and Basic Pitch dependencies currently produce a `seedrandom` peer-range warning through their different TensorFlow versions.

`pnpm-workspace.yaml` also hoists the packages that IWSDK's dev workspace (the Runtime / Editor bar) imports by bare name, which npm used to hoist on its own.

## Automated checks

Run `pnpm run check` from the repository root. Tests cover musical timing, MIDI import, edit history, transport scheduling, and WAV encoding.

Run a workspace command directly with `pnpm --filter @xr-daw/web run <script>`. Use `pnpm run build --force` to rebuild without reading the Turbo cache. Turborepo stores cached task results in `.turbo`; Vite output is cached as `dist/**` relative to the app workspace.

## Browser smoke test

Start the development server with local automation enabled. In PowerShell:

```powershell
$env:IWSDK_DEV_HEADLESS = 'true'
$env:IWSDK_DEV_ALLOW_BROWSER_AUTOMATION = 'true'
pnpm run dev
```

In another terminal, from the repository root:

```sh
pnpm run test:browser
pnpm run test:navigation
pnpm run test:camera
pnpm run test:scroll
pnpm run test:editing
pnpm run test:composition
pnpm run test:feedback
pnpm run test:component
pnpm run test:component-build
pnpm run test:musical-info
pnpm run test:media
pnpm run test:formats
pnpm run test:output
pnpm run test:vinyl
pnpm run test:xr
pnpm run test:ar
ppnpm run dev:status
ppnpm run dev:down
```

The desktop smoke test checks note dragging, editing, playback, project downloads, autosave, MIDI import, and WAV export. Artifacts are written to `apps/web/artifacts` and are ignored by Git.

The component test mounts two studios, checks isolated state and sizing, native input/output command exchange, feedback prevention and detach/reconnect with a shared context. Run `pnpm run build` before `test:component-build`; that test serves the distribution through browser request interception at a nested path on a separate host page and checks public exports, shadow styles, worklet playback and demo asset loading. Browser DOM evaluation enters the component's shadow root explicitly; Playwright locators already pierce it.

The navigation test reaches the final section of a 24-bar fixture, follows playback across a page boundary, and exercises mouse orbit/pan/zoom and native touchscreen orbit/pan/pinch through Chromium's touch input.

The camera test loads a two-track song and checks that every camera mode fits the board between the overlaid controls, that clicking a note selects it in each parallel view, and that zoom and reset work.

The scroll test plays a 24-bar song in scroll mode and checks that the playhead stays centred while the notes move, that the scrubber follows and seeks, that off-screen notes cannot be picked, and that switching back lands on the playhead's page.

The editing test uses real mouse input to draw a note with the Draw tool (checking the hover preview and grid cell), build a selection with Ctrl-click, repeat it with Ctrl+D, clear it with a tap on empty space, erase a note, and undo.

The AR test enters an emulated passthrough session and checks that the studio backdrop and floor give way to the room and return on exit.

The media test generates stereo WAV audio with known frequencies, drops MIDI and WAV files, checks circle instances and FFT colors, seeks through real pointer events, and verifies that backward mouse and touch scratching plays reversed PCM while multiple scopes remain selected. It also checks file chooser loading and failed-import recovery.

The formats test exports every note format, reimports the readable formats, drops them through the website's shared loading path, and checks pitch and timing. It also imports a generated ProTracker module through the real libopenmpt WASM and checks the export menu's download. Node tests cover the native MIDI tempo-map round trip and browser-independent converters.

The output test exercises every registered mode with live MIDI, checks finite geometry, flat column baselines and continued playback, then checks audio-file output and restores the editing view. A real stereo oscillator fixture verifies channel separation, RMS, spectral centroid, frequency balance in depth, three-axis delay geometry and post-gain silence. Mono input is allowed to collapse phase and balance views to a line or plane. Screenshots of the pitch-class tower, envelope terrain and FFT waterfall are saved under `apps/web/artifacts`. Repeated fresh offline contexts check that WAV rendering receives its note queue. The XR entry test cycles every registered mode through the spatial transport.

The vinyl browser test enables the real AudioWorklet, checks program seeking and negative platter speed while dragging, changes pressing condition, and downloads the rendered vinyl WAV.

The output test also selects three audio scopes together, checks their shared history, source and separate stage positions, removes one without affecting the others, and clears the set while keeping the waveform visible. The XR test exercises additive scope selection and removal from the spatial transport.

Artistic modes use `OutputFrame.clockTime` to animate between the 30 Hz analysis snapshots; `time` remains the snapshot timestamp, so animation never invents extra measurements. Aurora, galaxy, knot, kaleidoscope and nebula use additive particle materials. Wave flight occupies the full stage and advects captured stereo traces through depth, using a reused line-segment buffer as well as particles. Its bounds exclude the flying geometry from camera fitting, and it never moves the camera. The output test checks connected traces, moving geometry and a stationary camera, and saves artistic-mode screenshots under `apps/web/artifacts`.

The XR entry check enters VR through the app button. For other SDK commands, run the CLI from the app workspace:

```sh
cd apps/web
npx @iwsdk/cli xr status
npx @iwsdk/cli ecs find --input-json '{"withComponents":["NoteView"]}'
```

An active emulated session is required to inspect controller poses and grabbing. Physical headset input, Bluetooth hardware, and audio latency require device testing.

## Audio and MIDI modules

`output-analysis.ts` lazily creates a stereo GainNode/ChannelSplitter/AnalyserNode tap after the MIDI limiter or audio player's master gain. The audible route stays connected directly to its destination. Each channel uses a 4096-sample FFT with smoothing disabled, read at up to 30 Hz using AudioContext time. Reused buffers supply 64 logarithmic bands per channel, 128 linear-frequency buckets, power-based stereo balance and chroma, positive log-level differences, full-window peak envelopes, RMS/peak/correlation, spectral centroid/spread, and 128 consecutive waveform samples plus a 32-sample mid delay. Initial frames and clock gaps reset attack detection. Chroma folds bins from C3 to 5 kHz into twelve classes and is not a pitch detector.

`output-history.ts` retains up to 48 snapshots using AudioContext timestamps. All selected visualisers share one analyser read and history capture per frame. `output-system.ts` creates a pool of 6,144 instances per selected display, switching between points and bottom-anchored columns while reusing matrices, colours and buffers. Removed displays release their geometry, materials, instance buffers and label textures immediately. Audio scopes occupy a grid above and behind the interactive waveform; the desktop camera refits when the selection changes. Analysis is requested only while an output mode is active. The registry supplies desktop checkbox options, VR cycling, axis descriptions and browser-test coverage. The output selection is separate from the source view, so switching displays does not change the playback transport. Disposal disconnects the analyser taps and releases scene resources.

`media-formats.ts` adapts audiobus's format detector, musical importers and note exporters to the app's `Project` model. Heavy notation and tracker engines load on demand. New formats return commands in seconds, converted to a fixed 120 BPM project axis; MIDI and RIFF MIDI use `midi.ts` to retain tick-based tempo and time-signature maps, channel parts, sustain, signed pitch bends and timed programs. Export recordings pair notes with unique input identities so overlapping unisons keep their durations. The native MIDI writer preserves these maps, tracks, velocities and leading silence; audiobus interchange exporters normalize their origin to the first note and use one export tempo. XR DAW JSON bypasses generic music-JSON detection. Archive imports never load instrument code.

`meter.ts` maps ticks to bars and denominator beats across signature changes, including changes inside a bar. It caches sections by immutable project revision. `performance.ts` indexes each part's pedal, pitch and program events with binary searches; CC64 values of 64 or above hold melodic notes, programs latch at note-on, and bends use the standard two-semitone range. The optional project fields keep older version-1 saves compatible. `test:musical-info` checks meter editing and navigation, saves and MIDI exports, and real AudioWorklet WAV renders of sustain, pitch and program changes.

The active audio graph is in `apps/web/src/app/audio.ts`. A netronome `Timer` running on an AudioWorklet wakes its lookahead scheduler 24 times per beat; if that clock fails, a worker timer takes over. Loop regions clip events and repeat using the region's integrated tempo-map duration. Metronome beats use the same lookahead scheduler; meter-sized one-bar count-ins hold the playhead until playback starts. Monitoring clicks are excluded from export. `instrument.ts` routes scheduled note-on/off and pitch commands with AudioContext timestamps to audiobus's FM output, with independent parts for overlapping unisons, saved programs, solo and per-track levels. `drum-instrument.ts` provides deterministic noise and oscillator percussion in live and offline contexts. Playback requires AudioWorklet support for melodic tracks. `offline-instrument.ts` uses the same audiobus processor and selected patch for WAV export without the live output's context-resume step; the host starts its OfflineAudioContext after scheduling the project. Acoustic assets are under `apps/web/src/assets/audio/acoustics`.

Audio-file playback is in `clip-player.ts`; `spectrum.worker.ts` analyzes channel peaks and windowed FFT frequencies without blocking the scene. `waveform-system.ts` renders instanced rings and handles seeking/scratching through shared desktop/XR pointer events. Audio clips remain in memory, separate from the MIDI project save format.

`vinyl-playback.ts` adapts the pinned `rauchg/vinyl` modules in `apps/web/public/vendor/vinyl` (commit and license recorded there). The custom worklet and mastering worker under `public/audio` connect linear waveform coordinates to groove angle, seeking, physical platter controls, quality presets, and offline WAV rendering. Keep upstream modules unmodified and preserve their MIT attribution when updating them.

The audiobus submodule provides Bluetooth and MIDI device connections and reverb effects. The app currently uses its FM synthesizer for imported notes; hardware input routing and effect controls are not exposed in the app.
