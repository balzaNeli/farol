# Manual tests

Automated tests cover the server, the protocol guards and the pairing store. Everything that
depends on a real screen, a real Wi-Fi link and a real TV is logged here, because that is where
this project actually fails.

## Checkpoint 1 — Fire TV probe results (2026-10-18, DONE)

Device: `AFTCA002` (Silk 144.12.355919, Chromium 144.0.7559.246, reported as Android 7.1.2).
TV rendering mode at the time of the run: _fill in if you remember it_.

| Check | Result |
|---|---|
| 1 · `RTCPeerConnection` | **yes** |
| 1 · `navigator.mediaDevices` | **no** — no camera/mic on a TV, so Silk hides the whole object |
| 1 · `MediaSource` / `MediaRecorder` | yes / yes |
| 1 · `setCodecPreferences` / `requestVideoFrameCallback` | yes / yes |
| 1 · screen | 1920x1080 @1x |
| 2 · codecs | VP8, rtx, **H264**, AV1, VP9, red, ulpfec, H265, flexfec-03 |
| 3 · recordable + playable container | only `video/webm;codecs="vp8,opus"` and `vp9,opus` |
| 3 · H.264 recording | **impossible**: `MediaSource=yes` but `MediaRecorder=no` for every `avc1`/`mp4` type |
| 4 · MSE loopback (old check) | **hung the Fire TV hard** — needed a power cycle |
| 4 · WebRTC loopback, 640x360@15, 30 s | **connected, paints, H.264 negotiated.** first frame 942 ms; 420 painted frames (13.9 fps of 15); playback quality total=429 dropped=64 |
| 4b · same at 720p30 | **hung the device hard** — needed a power cycle, exactly like the old MSE loopback. The log reached `connecting → connected` and stopped there: no frame numbers. Not re-run |

### Decision: Branch A (WebRTC)

The decision rule fired on check 1: `RTCPeerConnection` is present **in Silk itself**, so no
browser install is needed. Branch B is dead on evidence, not on preference:

- no H.264 container can be recorded, so Branch B could only ever send CPU-decoded VP8/VP9 —
  exactly the workload that froze the device during the MSE loopback test;
- the MSE path has no flow control; a slow decoder turns into an unbounded buffer.

**Consequences that are now requirements:**

1. **The viewer is receive-only.** It must never call `getUserMedia`/`getDisplayMedia`, never
   request a permission, and never feature-detect on `navigator.mediaDevices`. Sites that do
   report "Silk has no WebRTC" — the capability is there, the media *device* object is not.
2. H.264 stays first in the codec preference: H264 is offered, and hardware decode is the
   difference between 1080p30 and a slideshow on this stick.
3. `preferH264` must not filter VP8/VP9 out — Silk's H.264 hardware path is per-codec, and a
   failed H.264 negotiation must still fall back.

### What check 4 proved, and what it did not (2026-10-18, 17:33)

Measured on the same `AFTCA002`: `connecting → connected`, **negotiated codec `video/H264`** (the
preference took effect), first painted frame at 942 ms, 420 painted frames over 30 s (13.9 of the
15 requested), `getVideoPlaybackQuality` total=429 dropped=64.

Reading it honestly:

- **It works.** ICE and DTLS complete in Silk, H.264 negotiates and hardware-paints. The single
  biggest remaining unknown — "connects on paper but not in practice" — is answered.
- **942 ms is a same-device loopback** with no network RTT, and it includes keyframe wait. The
  ≤3 s first-frame criterion has plenty of room, but the real number comes from Checkpoint 3.
- **64 dropped frames (15%) is a worst case, not a forecast.** In that test the stick was
  simultaneously capturing a canvas, encoding H.264 *and* decoding it, while compositing a 1080p
  screen. In the real product the Fire TV only decodes, and the encoding happens on the PC.
- **720p30 and 1080p30 are still unmeasured for the receive-only path** — check 4b answered a
  different question, and answered it loudly (below).

### What check 4b proved (2026-10-18, later): never make this device encode

`4b` is the same loopback at 1280x720@30. Result: the Fire TV **hung hard and needed a power
cycle**, exactly like the MSE loopback. The log only reached `connecting → connected`; nothing was
printed before it stopped responding.

Read it with the right workload in mind:

- in the probe loopback **the stick is the sender**: it captures a canvas, *encodes* 720p30 H.264,
  then decodes its own stream, while Silk is still compositing a 1080p UI. The likely culprit is
  the encode path — software H.264 on a stick CPU — not decode;
- **the product never does that.** The viewer is receive-only: the PC captures and encodes, the TV
  decodes one stream, which is the workload the stick is built for;
- so 4b does **not** prove that 720p30 cannot be *received* here. It does prove this device has no
  headroom for anything extra: asking it to produce media is how you brick it.

Consequences, now requirements:

1. Nothing that captures or encodes media ever runs on the viewer. That was already a
   non-negotiable; 4b is the second measurement that says why.
2. The receive-only budget is unproven, so Checkpoint 3 measures **720p30 first**, and 1080p30 only
   if 720p30 holds flat over two minutes. A slowdown there is a product finding, not a test
   finding — it lowers the default quality.
3. Check 4b is not re-run on this device; it now asks for a second confirming tap, like check 6.

## Task 8 — Electron shell (2026-10-19, Windows 11 build 26200, Electron 44.9.0)

Driven over the Chrome DevTools Protocol against the real `npm start` window and main process
(remote debugging on 9222; no mocks, no browser automation framework).

| Check | Result |
|---|---|
| Host page from `file://` | yes, `dist/renderer/index.html`; the meta CSP applies and Electron shows no security warning |
| `window.mirror` | exactly the 8 functions in the SPEC code block (listSources, capabilities, start, setAudio, stop, onSignal, sendSignal, onState). SPEC prose says "9"; the block lists 8 |
| Node backdoors | `require`, `process`, `module`, `fs` are all `undefined` in the renderer |
| Permissions before capture | `getUserMedia` -> `NotAllowedError`; geolocation -> `User denied Geolocation`; no camera/mic grant |
| Display capture | screen `1920x1080@30` plus a `"System audio"` loopback track; `start()` returned `{ audio: true }` |
| Navigation | `window.open(...)` returns `null` (denied); assigning `location.href` leaves the `file://` URL unchanged |
| Host socket + IPC relay | a viewer paired over HTTP; its offer arrived through `onSignal`; an answer from `sendSignal` reached the viewer |
| State push | LAN URL + 6-digit PIN once a second; viewer join/leave reflected in `viewer`, audio state follows the selection |
| `/api/info` from the LAN IP | `200` while the Electron app runs |
| Window close | `window.close()` exits the app; the port is released |

**Electron 44 permission detail:** `getDisplayMedia` reaches `setPermissionRequestHandler` as a
`media` request, not `display-capture`. The handler allows `media` only for the host
`webContents` while a source is armed, and `setDisplayMediaRequestHandler` remains the gate that
chooses the source. Camera/microphone requests without an armed source are denied (verified);
other permissions (`geolocation`, `hid`, `usb`, ...) are denied unconditionally.

## Task 9 — host capture engine (2026-10-19, Windows 11 build 26200, Electron 44.9.0)

Driven over CDP against the real host window, with a Node viewer socket paired through the real
server and a fake `RTCPeerConnection` in the host renderer. The fake peer had its own `<video>`
sink, so `getStats()` reflects a real decode. No Task 10 viewer and no TV were involved.

| Check | Result |
|---|---|
| Offer order | first video payload `H264/90000`; VP8 and VP9 still offered as fallback; no codec filtered |
| Peer configuration | wrapper observed exactly `[{"iceServers":[]}]` at construction; the engine also refuses a non-empty list at runtime |
| Negotiated codec | fake peer `codecId` -> `video/H264`; host outbound `codecId` -> `video/H264` |
| Resolution / frames | 1920x1080; fake peer decoded 10 frames; host `framesSent=10`, `framesEncoded=10`, `bytesSent=367787` |
| Frame rate | 1 fps in both `getStats()` reports because the captured desktop was static; the live track reports 1920x1080@30 and the capture was capped at 30. This is not a throughput result — Checkpoint 3 measures that on the TV |
| `contentHint` | `"detail"` on the captured video track |
| Quality cap, live | 1080p -> 720p: track settings 1280x720@30, constraints `width.max=1280`, `height.max=720`, `frameRate.max=30`; back to 1080p: 1920x1080@30, same track, no new capture |
| Audio off/on, live | inbound audio bytes over 1.5 s: 2625 on -> 35 off -> 2660 on again; `pc.connectionState` stayed `connected`; `HostState.audio` followed false/true |
| Stop | video track `readyState` -> `ended`, preview cleared, viewer socket closed by the server, `HostState.audio` false |
| Second start | new capture at 1920x1080@30 and a new offer, no app reload |
| Start before the viewer | capture waits at "Capturing. Waiting for a viewer."; after a viewer paired and connected, the offer arrived. This is the SPEC user story order |
| Audio-unsupported OS | **not run** — this host has Windows loopback. The branch is covered by `audioModeFor` unit tests and the main-process grant; it still needs a macOS/Linux run |
| Unit tests | `npm test` 39 passing (2 new `videoConstraints` tests; existing `preferH264` coverage) |

**Design note:** audio removal uses `replaceTrack(null)` on the sender held from the offer (the
SPEC's fallback), not `removeTrack` + renegotiation. That is what keeps the video connection from
glitching; the track is kept alive so `setAudio(true)` can restore it without a new SDP exchange.
The first offer is also withheld until a viewer seat exists: main pushes `HostState.viewer`, and the
engine offers on the join instead of sending an offer into an empty relay.

## Task 10 — viewer app (2026-10-19, Windows 11 build 26200, Electron 44.9.0, Edge 155)

The viewer at `http://127.0.0.1:4680/` was driven over CDP against the real Electron host and the
real signalling server; the host captured the full 1920x1080 desktop. No TV or phone was involved.
Edge was launched with `--disable-features=CalculateNativeWinOcclusion
--disable-background-timer-throttling --disable-backgrounding-occluded-windows
--disable-renderer-backgrounding` because a covered/background tab throttles timers and does not
paint `:focus`; both are artifacts of testing a viewer in a desktop tab, not of the foreground TV.

| Check | Result |
|---|---|
| QR link / URL scrub | `?p=<pin>&debug=1` → six slots prefilled; address bar `/?debug=1`; `history.state === null`. `replaceState` replaces the entry, so the `?p=` URL is never a Back target |
| No virtual keyboard | `document.querySelectorAll("input").length === 0` on the pad, before and after failed attempts |
| Keyboard-only pairing | prefilled PIN: focus is on Connect, Enter pairs. Empty pad: focus is on "1", Tab + Enter enters digits (desktop Chrome has no D-pad spatial navigation; Silk's arrow model is Checkpoint 3 item 4) |
| Pair → stream | Enter → real offer/answer through the server; `<video>` playing at 1920x1080, unmuted because the Enter was a user gesture; host `HostState.viewer` set |
| `?debug=1` | `codec video/H264`, `video 1920x1080`, fps 0–34 on a static desktop, moving bitrate and audio level; not the TV throughput result |
| Mute / Sound | button toggles `video.muted` true/false; `srcObject` and playback survive |
| Fullscreen | enters and exits with a real click; `document.fullscreenElement` follows |
| Controls | hide after 5 s, any key brings them back; focused button shows a 4 px white outline (measured with CDP focus emulation, because a background page does not paint `:focus`) |
| Viewer Stop | sends `stop`, closes peer/socket, returns to the pad with "You stopped watching."; the consumed QR PIN is not prefilled again (empty pad, focus "1"); host Ready and seat free, no reload |
| Host Stop | viewer shows "The host stopped sharing." and returns to the pad; host Ready |
| Wrong PIN / lockout | 000000 typed with Tab + Enter only: "Wrong PIN. 2 attempts left." → "1 attempt left" → "Too many attempts. Try again in 60 s."; keys disabled; the 6th digit auto-submits |
| Focus after failure | found a race: `focus()` ran while React still had the keys disabled, so focus could leave the pad. The restore now runs in an effect keyed on a reset tick; retest lands on "1" every time |
| Receive-only grep | no `getUserMedia`, `getDisplayMedia`, `navigator.mediaDevices`, permission call, inline style or `innerHTML` in `src/viewer` |
| CSP / styling | the only stylesheet is the built `/assets/viewer-*.css`; no inline `<script>`/`<style>`; the page renders under the server's `default-src 'self'` |
| Tests | `npm test`: 4 new `pin.ts` tests (pad reducer, completion, scrub, invalid/missing `p`), 43 total; `npm run verify` green; `npx tsc -p tsconfig.json` clean |

**Not verified here:** first-frame latency, real D-pad arrow navigation, 1080p30 throughput,
hardware decode and audible audio on the Fire TV — all Checkpoint 3. The viewer attempts unmuted
playback because Enter was a trusted gesture; when autoplay refuses it falls back to muted with the
Sound control, which is the path a TV may take.

## Checkpoint 3 — end-to-end acceptance (Fire TV)

**Result 2026-10-19 (AFTCA002, Silk 144): functional pass with two measurement caveats.**

The host (Electron 44.9.0, Windows 11, `192.168.15.6`) captured the full screen at 1080p with system
audio on. The viewer at `/?debug=1` paired with the PIN typed on the remote and streamed.

- Pairing / remote-only: pass; the pad has no `<input>`, so no on-screen keyboard appeared.
- Stream: 1080p30 worked, but it does not hold a locked 30 fps yet; no 2-minute fps/`lost` numbers
  were recorded. Tuning follow-up.
- Audio: audible; mute and the overlay buttons worked.
- First frame: not stopwatch-timed; the user reports the start was immediate. The ≤ 3 s threshold is
  still unmeasured.
- Codec: not read from `?debug=1` in this pass; the host prefers H.264 and probe check 4 negotiated
  `video/H264` on this device.
- `npm run verify`: green (43 tests).

**Not exercised on the TV in this pass:** host window URL/PIN/QR (Task 11), glass-to-glass latency,
the 2-minute 640x360 → 720p30 → 1080p30 ladder, host audio toggle mid-session, wrong PIN/lockout,
re-pair after Stop, Wi-Fi drop, Back. The Task 10 desktop run covers PIN/lockout and Stop; the
TV-specific rows stay open for the final acceptance.

**Follow-up:** tune 1080p30 to a steady 30 fps under motion and re-measure `fps`/`lost` with
`?debug=1`; performance polish, not a transport failure.

| # | Check | Result |
|---|---|---|
| 1 | Host window shows every LAN URL and a 6-digit PIN | |
| 2 | Viewer starts within 3 s of submitting a valid PIN | |
| 3 | Glass-to-glass latency ≤ 250 ms | |
| 4 | Pairing completable with the remote alone, no on-screen keyboard | |
| 5 | Codec in `?debug=1` is H.264 | |
| 6 | Walk up: **640x360@15** (known-good from the probe) → **720p30** → **1080p30** only if each holds flat over 2 min. Any slowdown: stop, power-cycle, and that step is the product's ceiling | |
| 7 | Fullscreen fills the panel, host screen edges not cropped | |
| 8 | Audio audible and in sync (click a window, hear the click) | |
| 9 | Viewer mute button silences and restores | |
| 10 | Host audio toggle mid-session stops viewer audio within 1 s | |
| 11 | Host Stop ends playback within 1 s; viewer shows "host stopped" | |
| 12 | Wrong PIN → error text; the third failure shows the 60 s lockout time | |
| 13 | Re-pair after Stop works without reloading the viewer | |
| 14 | Wi-Fi drop → reconnect prompt appears, re-pair succeeds | Physical run 2026-11-13 on `AFTCA002`: 15 s Wi-Fi drop → ICE restart failed as expected → reconnect screen → PIN pad → re-pair OK without page reload | Verified on `AFTCA002` |
| 15 | Fire TV Back exits the viewer without leaving a stalled stream | |

### 1080p30 capture-path comparison (Fire TV AFTCA002, 2026-11-13)

A execução física isolou a causa dos 17 fps: não é o encoder do PC nem o decoder da TV (zero quadros descartados/congelados em ambos). O limite ocorre exclusivamente na **captura de janela específica** no Windows (caminho HWND/WGC do Chromium aguardando atualização da janela, diferente da captura de tela inteira via DXGI Desktop Duplication).

| Caminho de captura | Resolução | FPS estável | Bitrate | lost | dropped | freeze | interFrameDelay |
|---|---|---|---|---|---|---|---|
| Tela inteira (DXGI Desktop Duplication) | 1920x1080 @ 30 | **~26–30 fps** | 5061 kbps | 0 | 0 | 0 | ~39.4 ms |
| Janela específica (HWND/WGC) | 1920x1080 @ 30 | **~17 fps** | 4664 kbps | 0 | 0 | 0 | 9.4 → ~86.3 ms |

**Conclusão:** 1080p30 funciona de forma estável na **captura de tela inteira**. Na **captura de janela específica** no Windows, o compositor limita a ~17 fps independentemente do teto de bitrate de 5 Mbps ou do `contentHint = "motion"`. Não é um problema de transporte WebRTC nem de decodificação na Fire TV.

**Impacto no produto:** o limite da captura de janela é um comportamento do Windows/Chromium, não do Farol. A captura de tela inteira atende ao requisito de 1080p30.

## Task 11 — host UI (2026-10-19 CDP; phone scan 2026-10-22)

Driven over CDP against the real Electron host (Windows 11, Electron 44.9.0) with an Edge 155
viewer; no mocks. The physical check was a phone scan of the QR shown at its 240 px display size.

| Check | Result |
|---|---|
| Host state | six-digit PIN, LAN URLs, 320 px QR PNG (`data:image/png`) displayed at 240 px, no host error |
| PIN rotation | `935322` → `413115` at expiry; countdown changed; the QR payload and image source changed with it |
| QR prefill / scrub | the exact `?p=<pin>` payload filled six slots, `location.search` was empty and the path `/`; `takePin` unit test pins that payload |
| Physical scan | 2026-10-22: a phone scanned the 240 px QR, opened the viewer and played audio; the user reports the size is good at arm's length |
| Start / waiting | Start captured 1920x1080 and previewed; status read "Capturing. Waiting for a viewer." until the viewer paired |
| Viewer status | host pill showed `Viewer: Edge`; cleared on Stop |
| Audio | host switch off/on reached the engine (viewer audio track muted/enabled); the user confirmed audible audio on the phone |
| Quality | 720p capped at 1280x720; 1080p restored 1920x1080 without recapture |
| Stop | host Stop ended the session and freed the seat; status returned to Ready |
| Port fallback | :4680 busy → host advertised and served :56954 and showed the fallback notice |
| Failure text | capture denial `NotAllowedError` → "Screen capture was denied..." (unit test); no-source, no-LAN, audio-unavailable and QR-render paths each have their own message (code review) |
| Host UI on LAN | the host is `file://`; `/` serves the viewer and `/probe` the probe; no host bundle or PIN on an HTTP route |
| Tests | 47 passing; `npx tsc -p tsconfig.json` clean; `npm run verify` green |

**Not exercised here:** the phone's address bar was not inspected (prefill/scrub comes from the CDP
run and the payload unit test); the no-LAN and audio-unsupported messages were not triggered on
hardware; the source picker was loaded but not switched mid-run. The 1080p30 caveat from Checkpoint
3 is unchanged.

## Task 12 — viewer polish (2026-10-22 CDP, Edge 155)

Driven over CDP against the real Electron host and an Edge viewer; no mocks. A deterministic hook
rejected unmuted `play()` until the test allowed it, and the reconnect checks pushed synthetic
`failed`/`connected` states through the real peer and signaling path.

| Check | Result |
|---|---|
| Blocked autoplay | video stayed playing at 1920x1080, muted; one "Press OK for sound" control; no error toast |
| Sound recovery | one Enter on the focused control unmuted; the control became "Mute"; `m` toggled both ways |
| Controls | hidden after 5 s; a key restored them; Enter only revealed them (did not activate a hidden button) |
| Fullscreen | `f` entered and exited fullscreen |
| Overscan | video 829x844 inside a 921x936 viewport, `object-fit: contain` |
| Host ICE restart | a synthetic host failure sent exactly one restarted offer; the viewer answered; the stream stayed live |
| Viewer ICE restart | one `restartIce()` on the first failure; a connected state recovered it; a genuine second failure showed the reconnect screen without another restart |
| Reconnect button | returned to the PIN pad with "Connection lost. Pair again."; no page reload |
| Re-pair | paired again and resumed capture without a reload |
| Host Stop | stopped screen 45 ms after the button's click handler; a synthetic CDP mouse-event run was dominated by input dispatch, not app time |
| Tests | 51 passing; `npx tsc -p tsconfig.json` clean; `npm run verify` green |

**Not exercised here:** a physical Wi-Fi drop and a fresh-profile autoplay block on a phone or Fire
TV; the real-remote Stop and overscan rows. The simulated drop covers the reducer and signaling
path, not a real network-interface change.

## Task 13 — security pass and README (2026-10-22)

| Check | Result |
|---|---|
| Headers / CSP | `tests/security.test.ts` checks `/`, assets, `/api/info`, `/api/pair` 200/400/401/405/409, `/probe*`, 404s and traversal; every response carries the CSP, `nosniff`, `no-referrer` and `no-store` |
| Secrets | the live PIN, the issued token and the host boot token are absent from every response except the single 200 that issues the token; path traversal never exposes the secret file |
| README | quick start, Fire TV first-time walkthrough, accepted risks and the troubleshooting table (Silk accelerated rendering, firewall, mDNS/AP isolation, autoplay, audio-unsupported) reviewed against the code |
| Tests | 53 passing; `npx tsc -p tsconfig.json` clean; `npm run verify` green |

**Clean checkout 2026-10-22:** a detached `git worktree` at this commit, `npm ci` (151 packages,
0 vulnerabilities), `npm run verify` green (53 tests), and `node scripts/serve.mjs` on port 4761
served `/`, `/probe` and `/api/info` with the CSP header. The Electron `npm start` path was already
verified in the working checkout (Tasks 11–12); it was not relaunched from the clean tree to avoid a
second host window. A Fire TV walkthrough from the README remains in the final acceptance.

## Task 14 — success criteria evidence (2026-10-22)

"Verified" means a named test or logged run covers the whole criterion. "Not verified" means at
least one part is still open; the reason is in the evidence column. The Fire TV final acceptance is
the run that closes the open rows.

| # | Criterion | Evidence | Status |
|---|---|---|---|
| 1 | Host UI shows every LAN URL, a QR code and a 6-digit PIN | Task 11 "Host state" and "PIN rotation"; `tests/qr.test.ts`; phone scan | Verified |
| 2 | First rendered frame within 3 s of a valid PIN | Physical run 2026-11-13 on `AFTCA002`: 1 s from PIN submit to first frame on full-screen capture | Verified on `AFTCA002` |
| 3 | Glass-to-glass latency <= 250 ms at 1080p30 | Requires filming a millisecond stopwatch; not measured | Not verified |
| 4 | Fire TV pairing with the remote alone, Enter on the 6th digit | Checkpoint 3 "Pairing / remote-only: pass"; Task 10 keyboard-only pairing; Task 12 Enter reveal/guard | Verified on `AFTCA002` |
| 5 | H.264 negotiated and playback holds 1080p30 with no dropped-frame growth | Physical run 2026-11-13 on `AFTCA002`: H.264 negotiated. Full-screen capture (DXGI Desktop Duplication): ~26–30 fps stable, 5061 kbps, 0 lost, 0 dropped, freeze 0, interFrameDelay ~39.4 ms. Window-specific capture (HWND/WGC on Windows): ~17 fps, 4664 kbps, interFrameDelay 9.4→86.3 ms — Windows/Chromium compositor limit, not encoder or decoder (zero frames dropped/frozen on both). | Verified: full-screen capture holds 1080p30; window-specific capture is Windows-limited to ~17 fps |
| 6 | Fullscreen, no crop of host edges, all controls remote-reachable | Task 12 overscan (829x844 in 921x936) and `f` fullscreen in Edge; Checkpoint 3 remote controls | Not verified on Fire TV: real overscan/crop not measured; Edge pass |
| 7 | Host sound heard on the viewer within 1 s, in sync | Checkpoint 3 audible; no stopwatch or click-track measurement | Not verified: timing/sync not measured |
| 8 | Viewer mute restores; host audio off stops viewer audio within 1 s | Task 10 mute; Task 9 host audio off/on; Task 11 host switch; no 1 s stopwatch | Not verified: 1 s bound not measured; functional path works |
| 9 | Audio-unsupported OS runs video-only and says so in both UIs | `tests/shared.test.ts` `audioModeFor`; Task 9 branch; no macOS/Linux hardware run | Not verified on hardware; unit branch covered |
| 10 | Wrong PIN -> 401; 3 failures -> 429, lockout and rotation | `tests/http.test.ts` wrong PIN/lockout; `tests/pairing.test.ts` rotation; Task 10 CDP lockout | Verified |
| 11 | Pairing token single-use; replay closes 1008 | `tests/pairing.test.ts` token once; `tests/ws.test.ts` replayed token -> 1008 | Verified |
| 12 | Expired PIN (60 s TTL) cannot be used even if correct | `tests/pairing.test.ts` "an expired PIN fails even when it is the correct one" | Verified |
| 13 | QR opens the viewer with the PIN prefilled; PIN leaves the address bar/history | `tests/pin.test.ts`, `tests/qr.test.ts`, Task 10 URL scrub, Task 11 phone scan | Verified (CDP + unit; phone address bar not inspected) |
| 14 | `iceServers` empty in built output; no STUN/TURN | `tests/shared.test.ts` frozen config; `tests/gates.test.ts`; `npm run check:gates` | Verified |
| 15 | Host Stop ends `<video>` within 1 s and closes both peer connections | Task 12 host Stop screen in 45 ms; Task 9/10 stop paths; both `pc.connectionState === "closed"` not explicitly asserted | Not verified: closed-state assertion missing |
| 16 | Second viewer with the same consumed token refused while session 1 lives | `tests/ws.test.ts` replay -> 1008; `tests/http.test.ts` busy -> 409 | Verified |
| 17 | `npm test`/`npm run lint` clean; four pure modules >= 90% lines | `npm run verify`; coverage report 99.15% aggregate, 96.72-100% per file | Verified |

**Clean install 2026-10-22:** a detached `git worktree` at this commit, `npm ci` (151 packages,
0 vulnerabilities) and `npm run verify` green: 57 tests, coverage 99.15% aggregate, gates ok.

## Phone / tablet pass (final acceptance)

| # | Check | Result |
|---|---|---|
| 1 | QR code scans from arm's length and opens the viewer | |
| 2 | PIN is prefilled and absent from the address bar afterwards | |
| 3 | Sound plays after one button press at most (iOS autoplay policy) | |
| 4 | Mute and fullscreen work on a touch device | |

2026-10-22: the Task 11 phone scan opened the viewer and audio played; the touch controls and the
iOS autoplay path in this table remain open for the final acceptance.

## Probe safety rules (added after the freeze)

- Check 6 (MSE) requires a second confirming click, runs at 640x360@15, caps its append queue at
  24 buffers and stops itself after 20 s. It is a diagnostic, and a diagnostic that bricks the
  device is worse than no diagnostic.
- The WebRTC check defaults to 640x360@15 and stops itself after 30 s. "Retry at 720p30" is an
  explicit, deliberate escalation — **and it hung this device hard on 2026-10-18** (power cycle,
  `connecting → connected`, no numbers). It now asks for a second confirming tap, like check 6, and
  it is not re-run on this TV.
- Two hard hangs, both times when the stick had to *produce* media: MSE loopback, and the 720p30
  WebRTC loopback. The rule that follows: media never leaves the viewer.

## Fase 2 — resiliência e adaptatividade (2026-11-25)

Automated evidence: `tests/adaptive.test.ts` (histerese, piso/teto, CPU-only scale, duas amostras
`cpu` consecutivas para entrar em 1.5 e cooldown de 3 ticks), `tests/reconnect.test.ts` (two
restarts, `checking`, timeout) and `tests/mirror.test.ts` (the EX-001 valve reaches both `params`
and `encodings[0]` without flapping between ticks, bad/good samples move `maxBitrate`, and the host
stops after two restarts per episode). No new Signal type and no viewer telemetry.

**Pending on `AFTCA002`:**

| # | Check | Result |
|---|---|---|
| 1 | Oscilação de LAN (perda > 2% por duas amostras de 3 s) reduz o bitrate de 5 para 4 Mbps e mantém 1920x1080 no viewer `?debug=1`; fps pode cair | |
| 2 | `qualityLimitationReason === "cpu"` por duas amostras consecutivas de 3 s eleva `scaleResolutionDownBy` a 1.5 no sender; voltar a `"none"` restaura 1.0 na mesma amostra sem renegociar SDP; `cpu` isolado durante o cooldown de 3 ticks não reativa a válvula | |
| 3 | Queda de Wi-Fi simulada: host e viewer fazem no máximo 2 ICE restarts cada um, com timeout de 8 s por tentativa e status `(n/2)` | |
| 4 | Terceira queda no mesmo episódio mostra "The connection was lost."; "Pair again" volta ao PIN pad sem reload e sem reusar o token | |

Do not rerun checks 4b/6 of `/probe` on this device: the two loopbacks are known to freeze the
`AFTCA002` hard.

## Áudio — captura do loopback sem processamento de voz (2026-11-29)

Após duas iterações no encoder Opus (`f40d126`: 128 kbps via `setParameters`; `a9ad6b4`: `fmtp`
fullband estéreo via `setCodecPreferences`), o som continuava **oco/abafado** na `AFTCA002`. A
causa estava na camada de captura: `getDisplayMedia({ audio: true })` entregava o mix de saída ao
pipeline de voz do Chromium (AEC/NS/AGC), que remove graves e achata a imagem estéreo.

Correção `1dfc370` (Task 9): `audioCaptureConstraints()` desliga `echoCancellation`,
`noiseSuppression` e `autoGainControl` no pedido de captura, e a trilha recebe
`contentHint = "music"` antes do `addTrack`. Viewer segue receive-only; SDP, `iceServers` e
dependências inalterados.

**Resultado reportado pelo usuário em 2026-11-29: áudio bom na Fire TV.** É confirmação
subjetiva de qualidade, não medição instrumentada — sem captura de `audioLevel`/dBFS e sem teste
A/B cego. O `audioLevel` de `?debug=1` é RMS linear (0–1): ~0,2 ≈ −14 dBFS, e não é "20% de
volume". Se o som voltar a ficar oco, a próxima hipótese são os *enhancements* do dispositivo de
saída no Windows (documentados em `src/shared/audio.ts`), não o Opus.

## Lote 1 da auditoria técnica — transporte e diagnóstico (2026-11-30)

Avaliação automática da auditoria (`docs/AUDITORIA_TECNICA.md`, Lote 1). Tudo abaixo é coberto
por teste; nenhum item exige medição na Fire TV — o que exige hardware está marcado.

Automated evidence: `tests/mirror.test.ts` (`setAudio` resolving `false` when `release()` races
the `replaceTrack`, Stop stopping both tracks and closing the peer connection, a failed stats
sample logging instead of being swallowed, an in-flight sample during Stop staying silent, and
the EX-001 valve clearing its `scaleResolutionDownBy` on a switch to `native`),
`tests/ws.test.ts` (an oversized frame logs the transport error) and
`tests/design.test.ts` (no `on("error", () => undefined)` handler in `src/main` or
`src/server`).

**Resolved:**

| # | Check | Result |
|---|---|---|
| C1 | `setAudio()` race: `replaceTrack` rejects while `release()` closes the peer connection | Fixed — sender/track captured in `const`, failure returns `false` (SPEC: errors cross boundaries as values), never throws. Test: `setAudio: release() durante o replaceTrack devolve false em vez de lançar` |
| A3 | `catch {}` on the stats timer swallowed `getStats()`/`setParameters()` failures | Fixed — logs `[farol] stats sample discarded: …`, guarded by `run !== generation` so teardown stays quiet. Tests: failed sample logs; in-flight sample during Stop logs nothing |
| A4 | `socket.on("error", () => undefined)` in `ws.ts` and `main.ts` | Fixed — both log (`[farol ws] …`, `[farol] host socket: …`); `main.ts` skips the noise during quit. Tests: oversized frame logs; static assertion forbids the silent handler |
| A1 | EX-001 valve reported inert | Already fixed in `4125574` (2026-11-25): `params.scaleResolutionDownBy` written at the top level. Confirmed by test: two `cpu` samples engage 1.5, then `native` clears it |
| — | Security headers and per-IP lockout | Already implemented in `020c060`; covered by `tests/security.test.ts` — no change |
| — | `Watch.tsx:478` empty `catch` (fullscreen) | Intentional, out of Lote 1 scope: fullscreen is optional on browsers that refuse it, the audit marks it justified, and ESLint's `no-empty` ignores comment-only blocks. Ruling recorded in `tasks/todo.md` |

**Pending on `AFTCA002`:** none — no behavior change reaches the device. The Stop teardown
(tracks stopped, connection `closed`) and the `console.warn` lines are asserted in unit tests;
reading them off the Fire TV console adds nothing the tests do not already prove.
