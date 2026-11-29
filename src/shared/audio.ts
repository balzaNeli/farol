/**
 * System audio capability, as a pure function so both the host app and the tests can ask the
 * question without touching Electron.
 *
 * Electron's `setDisplayMediaRequestHandler` takes `audio: 'loopback' | 'loopbackWithMute'`, and
 * captures the system output mix. Per Electron docs that is Windows-only today; macOS needs a
 * feature flag and a newer Chromium, Linux is unsupported.
 *
 * shortcut: Windows-only audio. Upgrade path is to widen this function once Electron ships
 * loopback elsewhere — nothing else in the codebase needs to change.
 *
 * Audio fidelity note (Windows): `audio: 'loopback'` captures the system output mix exactly as the
 * Windows output device plays it, including any "audio enhancements" applied by the device driver
 * (equalizer, bass boost, Dolby, Nahimic, Sonic Studio, etc.). Electron's grant only accepts the
 * 'loopback' string — it cannot turn those driver enhancements off — so that part still has to be
 * fixed on the host's output device: Control Panel > Sound > [output device] Properties >
 * Enhancements > "Disable all enhancements" (or disable the vendor enhancement suite).
 *
 * The capture request is a separate layer: `mirror.ts` passes `MediaTrackConstraints` to
 * `getDisplayMedia` to disable echo cancellation, noise suppression and automatic gain control,
 * and marks the audio track with `contentHint = "music"`. Without that, Chromium treats the
 * output mix as speech and it reaches the viewer sounding hollow. The viewer itself is
 * receive-only and applies no gain or filtering to the incoming audio track.
 */
export function audioModeFor(platform: NodeJS.Platform): "loopback" | null {
  return platform === "win32" ? "loopback" : null;
}
