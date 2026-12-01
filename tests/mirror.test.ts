import assert from "node:assert/strict";
import test from "node:test";

import type { MirrorState } from "../src/renderer/mirror.ts";

// --- Mocks do ambiente de navegador (Rodar em Node, não há window real) ---

type FakeTrack = {
  kind: string;
  enabled: boolean;
  stopped: boolean;
  contentHint: string;
  applyConstraints?: (c: unknown) => Promise<void>;
  getSettings?: () => { displaySurface?: string };
  stop: () => void;
};

function fakeTrack(kind: string): FakeTrack {
  return {
    kind,
    enabled: true,
    stopped: false,
    contentHint: "",
    getSettings: () => ({}),
    applyConstraints: async () => undefined,
    stop() {
      this.stopped = true;
    },
  };
}

type FakeSender = {
  track: FakeTrack | null;
  getParameters: () => { encodings: Array<Record<string, unknown>> };
  setParameters: (p: unknown) => Promise<void>;
  replaceTrack: (track: FakeTrack | null) => Promise<void>;
  getStats: () => Promise<Map<string, Record<string, unknown>>>;
  setStats: (report: Map<string, Record<string, unknown>>) => void;
};

function fakeSender(track: FakeTrack | null): FakeSender {
  let encodings: Array<Record<string, unknown>> = [];
  let stats = new Map<string, Record<string, unknown>>();
  const sender: FakeSender = {
    track,
    // getParameters() devolve um snapshot no WebRTC real: mutations em params só viram estado
    // quando setParameters() confirma. Devolver a referência viva esconderia falhas de apply.
    getParameters: () => ({ encodings: encodings.map((entry) => ({ ...entry })) }),
    setParameters: async (p: unknown) => {
      encodings = (p as { encodings: Array<Record<string, unknown>> }).encodings.map((entry) => ({
        ...entry,
      }));
    },
    // O sender real passa a apontar para a nova track; sem isso setAudio(false) pareceria
    // ter trocado enquanto sender.track ainda aponta para a trilha antiga.
    replaceTrack: async (next) => {
      sender.track = next;
    },
    getStats: async () => stats,
    setStats: (report) => {
      stats = report;
    },
  };
  return sender;
}

type FakePC = {
  connectionState: string;
  signalingState: string;
  localDescription: { sdp: string } | null;
  restartCount: number;
  closed: boolean;
  getConfiguration: () => { iceServers: [] };
  addTrack: (t: FakeTrack) => FakeSender;
  getSenders: () => FakeSender[];
  getTransceivers: () => Array<{ sender: { track: FakeTrack | null }; setCodecPreferences: (c: unknown) => void }>;
  setCodecPreferences: () => void;
  createOffer: () => Promise<{ sdp: string }>;
  setLocalDescription: (d: { sdp: string }) => Promise<void>;
  restartIce: () => void;
  close: () => void;
  onicecandidate: ((e: { candidate: { candidate: string; sdpMid: string; sdpMLineIndex: number; usernameFragment: string } | null }) => void) | null;
  onconnectionstatechange: (() => void) | null;
  oniceconnectionstatechange: (() => void) | null;
  onsignalingstatechange: (() => void) | null;
};

function fakePC(): FakePC {
  let connectionState = "connecting";
  let closed = false;
  const senders: FakeSender[] = [];
  const transceivers: Array<{ sender: { track: FakeTrack | null }; setCodecPreferences: (c: unknown) => void }> = [];
  const pc: FakePC = {
    get connectionState() {
      return connectionState;
    },
    set connectionState(v) {
      connectionState = v;
    },
    signalingState: "stable",
    localDescription: null,
    restartCount: 0,
    get closed() {
      return closed;
    },
    getConfiguration: () => ({ iceServers: [] }),
    addTrack: (t: FakeTrack) => {
      const s = fakeSender(t);
      const transceiver = {
        sender: { track: t },
        setCodecPreferences: () => undefined,
      };
      senders.push(s);
      transceivers.push(transceiver);
      return s;
    },
    getSenders: () => senders,
    getTransceivers: () => transceivers,
    setCodecPreferences: () => undefined,
    createOffer: async () => ({ sdp: "v=0" }),
    setLocalDescription: async (d) => {
      pc.localDescription = d;
    },
    restartIce: () => {
      pc.restartCount += 1;
    },
    close: () => {
      closed = true;
      connectionState = "closed";
    },
    onicecandidate: null,
    onconnectionstatechange: null,
    oniceconnectionstatechange: null,
    onsignalingstatechange: null,
  };
  return pc;
}

type FakeStream = {
  tracks: FakeTrack[];
  getVideoTracks: () => FakeTrack[];
  getAudioTracks: () => FakeTrack[];
  getTracks: () => FakeTrack[];
};

function fakeStream(video: FakeTrack, audio: FakeTrack | null): FakeStream {
  const tracks = audio ? [video, audio] : [video];
  return {
    tracks,
    getVideoTracks: () => [video],
    getAudioTracks: () => (audio ? [audio] : []),
    getTracks: () => tracks,
  };
}

// --- Mocks globais ---

const createdPCs: FakePC[] = [];
const intervalCallbacks: Array<() => unknown> = [];
let getDisplayMediaImpl: ((constraints?: unknown) => Promise<FakeStream>) | null = null;
let mirrorStartImpl: ((req: unknown) => Promise<{ audio: boolean }>) | null = null;

let originalNavigator: unknown;
let originalWindow: unknown;
let originalRTCPeerConnection: unknown;

function installBrowserMocks(): void {
  originalNavigator = globalThis.navigator;
  originalWindow = globalThis.window;
  originalRTCPeerConnection = globalThis.RTCPeerConnection;

  Object.defineProperty(globalThis, "window", {
    value: {
      mirror: {
        start: async (req: unknown) =>
          mirrorStartImpl ? mirrorStartImpl(req) : { audio: false },
        stop: () => undefined,
        setAudio: async () => true,
        onSignal: () => undefined,
        sendSignal: () => undefined,
        onState: () => undefined,
        listSources: async () => [],
        capabilities: async () => ({ audio: true }),
      },
      setInterval: (fn: () => unknown) => {
        intervalCallbacks.push(fn);
        return intervalCallbacks.length;
      },
      clearInterval: () => undefined,
    },
    writable: true,
    configurable: true,
  });

  Object.defineProperty(globalThis, "navigator", {
    value: {
      mediaDevices: {
        getDisplayMedia: async (constraints?: unknown) => {
          if (!getDisplayMediaImpl)
            throw new DOMException("no impl", "NotSupportedError");
          return getDisplayMediaImpl(constraints);
        },
      },
    },
    writable: true,
    configurable: true,
  });

  Object.defineProperty(globalThis, "RTCPeerConnection", {
    value: class {
      constructor() {
        const pc = fakePC();
        createdPCs.push(pc);
        return pc;
      }
    } as unknown,
    writable: true,
    configurable: true,
  });

  Object.defineProperty(globalThis, "RTCRtpSender", {
    value: {
      getCapabilities: () => ({ codecs: [] }),
    },
    writable: true,
    configurable: true,
  });
}

function resetMocks(): void {
  createdPCs.length = 0;
  intervalCallbacks.length = 0;
  getDisplayMediaImpl = null;
  mirrorStartImpl = null;

  if (originalNavigator !== undefined) {
    Object.defineProperty(globalThis, "navigator", {
      value: originalNavigator,
      writable: true,
      configurable: true,
    });
  }
  if (originalWindow !== undefined) {
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      writable: true,
      configurable: true,
    });
  }
  if (originalRTCPeerConnection !== undefined) {
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      value: originalRTCPeerConnection,
      writable: true,
      configurable: true,
    });
  }
}

async function importMirror() {
  return import("../src/renderer/mirror.ts");
}

async function fireStatsTicks(count: number): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    for (const callback of [...intervalCallbacks]) await callback();
  }
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function videoReport(
  reason: string | null,
  fractionLost: number | null,
  sample: number,
  bytesSent?: number,
): Map<string, Record<string, unknown>> {
  const report = new Map<string, Record<string, unknown>>();
  report.set("out", {
    type: "outbound-rtp",
    kind: "video",
    ssrc: 1,
    qualityLimitationReason: reason ?? undefined,
    framesEncoded: sample * 30,
    timestamp: sample * 3000,
    ...(bytesSent === undefined ? {} : { bytesSent }),
  });
  if (fractionLost !== null) {
    report.set("in", {
      type: "remote-inbound-rtp",
      kind: "video",
      ssrc: 1,
      fractionLost,
      timestamp: sample * 3000,
    });
  }
  return report;
}

test("start(): falha após getDisplayMedia encerra todas as tracks", async (t) => {
  installBrowserMocks();

  const video = fakeTrack("video");
  const audio = fakeTrack("audio");
  const stream = fakeStream(video, audio);

  getDisplayMediaImpl = async () => stream;
  mirrorStartImpl = async () => ({ audio: true });

  // applyConstraints lança após a captura ter sido adquirida
  Object.defineProperty(video, "applyConstraints", {
    value: async () => {
      throw new Error("constraints rejected");
    },
    writable: true,
    configurable: true,
  });

  const RealRTCPC = globalThis.RTCPeerConnection;

  const { createMirror } = await importMirror();
  const mirror = createMirror();

  const result = await mirror.start({ sourceId: "screen", quality: "1080p", audio: true });
  assert.equal(result.ok, false);

  // Todas as tracks da captura devem estar paradas (release() chamado pelo fail())
  assert.equal(video.stopped, true, "video track must be stopped");
  assert.equal(audio.stopped, true, "audio track must be stopped");

  // Nenhum pc deve ficar aberto (release() fecha o pc)
  const openPCs = createdPCs.filter((pc) => !pc.closed);
  assert.equal(openPCs.length, 0, "no open peer connection should survive");

  t.after(() => {
    resetMocks();
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      value: RealRTCPC,
      writable: true,
      configurable: true,
    });
  });
});

test("start(): getDisplayMedia rejeitado não vaza tracks (nenhuma adquirida)", async (t) => {
  installBrowserMocks();

  getDisplayMediaImpl = async () => {
    throw new DOMException("denied", "NotAllowedError");
  };
  mirrorStartImpl = async () => ({ audio: false });

  const { createMirror } = await importMirror();
  const mirror = createMirror();

  const result = await mirror.start({ sourceId: "screen", quality: "1080p", audio: false });
  assert.equal(result.ok, false);
  assert.equal(createdPCs.length, 0, "no peer connection created when capture fails");

  t.after(() => resetMocks());
});

test("setQuality(): 1080p → native limpa maxBitrate e maxFramerate do sender", async (t) => {
  installBrowserMocks();

  const video = fakeTrack("video");
  const stream = fakeStream(video, null);

  let lastSender: { getParameters: () => { encodings: Array<Record<string, unknown>> }; setParameters: (p: unknown) => Promise<void> } | null = null;
  getDisplayMediaImpl = async () => stream;
  mirrorStartImpl = async () => ({ audio: false });
  const RealRTCPC = globalThis.RTCPeerConnection;
  Object.defineProperty(globalThis, "RTCPeerConnection", {
    value: class {
      constructor() {
        const pc = fakePC();
        lastSender = pc.addTrack(video);
        return pc;
      }
    } as unknown,
    writable: true,
    configurable: true,
  });

  const { createMirror } = await importMirror();
  const mirror = createMirror();

  const started = await mirror.start({ sourceId: "screen", quality: "1080p", audio: false });
  assert.equal(started.ok, true, `start failed: ${(started as { error?: string }).error ?? "unknown"}`);

  // Sender deve ter maxBitrate e maxFramerate definidos em 1080p
  const s1080 = lastSender!;
  const p1080 = s1080.getParameters();
  assert.equal(p1080.encodings[0]!.maxBitrate, 5_000_000);
  assert.equal(p1080.encodings[0]!.maxFramerate, 30);

  // Mudar para native deve limpar os limites (sem retorno antecipado vazio)
  const ok = await mirror.setQuality("native");
  assert.equal(ok, true);

  const pNative = s1080.getParameters();
  assert.equal(
    pNative.encodings[0]!.maxBitrate,
    undefined,
    "native must clear maxBitrate",
  );
  assert.equal(
    pNative.encodings[0]!.maxFramerate,
    undefined,
    "native must clear maxFramerate",
  );

  t.after(() => {
    resetMocks();
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      value: RealRTCPC,
      writable: true,
      configurable: true,
    });
  });
});

test("setQuality(): falha de setParameters reverte constraints da track e retorna false", async (t) => {
  installBrowserMocks();

  const appliedConstraints: unknown[] = [];
  const video = {
    ...fakeTrack("video"),
    applyConstraints: async (c: unknown) => {
      appliedConstraints.push(c);
    },
  };
  const stream = fakeStream(video, null);

  let lastSender: { getParameters: () => { encodings: Array<Record<string, unknown>> }; setParameters: (p: unknown) => Promise<void> } | null = null;
  let setParametersShouldFail = false;
  getDisplayMediaImpl = async () => stream;
  mirrorStartImpl = async () => ({ audio: false });
  const RealRTCPC = globalThis.RTCPeerConnection;
  Object.defineProperty(globalThis, "RTCPeerConnection", {
    value: class {
      constructor() {
        const pc = fakePC();
        lastSender = pc.addTrack(video);
        const origSet = lastSender!.setParameters.bind(lastSender!);
        lastSender!.setParameters = async (_p: unknown) => {
          if (setParametersShouldFail) throw new Error("setParameters rejected");
          return origSet(_p);
        };
        return pc;
      }
    } as unknown,
    writable: true,
    configurable: true,
  });

  const { createMirror } = await importMirror();
  const mirror = createMirror();
  let lastQuality: MirrorState["quality"] | null = null;
  mirror.onChange((state) => {
    lastQuality = state.quality;
  });

  const started = await mirror.start({ sourceId: "screen", quality: "1080p", audio: false });
  assert.equal(started.ok, true, `start failed: ${(started as { error?: string }).error ?? "unknown"}`);
  assert.equal(appliedConstraints.length, 1, "1080p constraints applied at start");

  // Tentar mudar para 720p com setParameters falhando
  setParametersShouldFail = true;
  const ok = await mirror.setQuality("720p");
  assert.equal(ok, false, "setQuality should return false when setParameters fails");

  // As constraints da track devem ter revertido para 1080p (qualidade anterior)
  const lastApplied = appliedConstraints[appliedConstraints.length - 1];
  assert.match(
    JSON.stringify(lastApplied),
    /1920/,
    "track constraints reverted to 1080p (width 1920)",
  );
  assert.equal(lastQuality, "1080p", "a qualidade publicada volta à anterior no revert");

  t.after(() => {
    resetMocks();
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      value: RealRTCPC,
      writable: true,
      configurable: true,
    });
  });
});

test("start(): aviso de bitrate cap não é sobrescrito por error: null ao entrar em waiting", async (t) => {
  installBrowserMocks();

  const video = fakeTrack("video");
  const stream = fakeStream(video, null);

  let bitrateErrorEmitted = false;
  let lastState: { status: string; error: string | null } | null = { status: "", error: null };
  let lastSender: { setParameters: (p: unknown) => Promise<void> } | null = null;
  getDisplayMediaImpl = async () => stream;
  mirrorStartImpl = async () => ({ audio: false });
  const RealRTCPC = globalThis.RTCPeerConnection;
  Object.defineProperty(globalThis, "RTCPeerConnection", {
    value: class {
      constructor() {
        const pc = fakePC();
        lastSender = pc.addTrack(video);
        lastSender!.setParameters = async () => {
          throw new Error("cap failed");
        };
        return pc;
      }
    } as unknown,
    writable: true,
    configurable: true,
  });

  const { createMirror } = await importMirror();
  const mirror = createMirror();

  mirror.onChange((state) => {
    lastState = { status: state.status, error: state.error };
    if (state.error?.includes("Bitrate cap")) bitrateErrorEmitted = true;
  });

  const result = await mirror.start({ sourceId: "screen", quality: "1080p", audio: false });
  assert.equal(result.ok, true, "start should succeed despite non-critical bitrate warning");
  assert.equal(bitrateErrorEmitted, true, "bitrate cap warning must be emitted");

  // O estado final deve ser "waiting" mas deve PRESERVAR o error (não sobrescrever com null)
  assert.equal(lastState?.status, "waiting", "status should be waiting");
  assert.ok(
    lastState?.error?.includes("Bitrate cap"),
    "bitrate cap warning must persist in waiting state",
  );

  t.after(() => {
    resetMocks();
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      value: RealRTCPC,
      writable: true,
      configurable: true,
    });
  });
});

type CapturedParams = {
  encodings: Array<Record<string, unknown>>;
  degradationPreference?: string;
  scaleResolutionDownBy?: number;
};

test("stats: CPU usa 1.5, rede nunca reduz resolução e bitrate segue a histerese", async (t) => {
  installBrowserMocks();

  const video = fakeTrack("video");
  const stream = fakeStream(video, null);

  const captured: { params: CapturedParams | null } = { params: null };
  let capturedSender: FakeSender | null = null;
  getDisplayMediaImpl = async () => stream;
  mirrorStartImpl = async () => ({ audio: false });
  const RealRTCPC = globalThis.RTCPeerConnection;
  Object.defineProperty(globalThis, "RTCPeerConnection", {
    value: class {
      constructor() {
        const pc = fakePC();
        const sender = pc.addTrack(video);
        const original = sender.setParameters.bind(sender);
        sender.setParameters = async (p: unknown) => {
          captured.params = p as CapturedParams;
          await original(p);
        };
        capturedSender = sender;
        return pc;
      }
    } as unknown,
    writable: true,
    configurable: true,
  });

  const { createMirror } = await importMirror();
  const mirror = createMirror();
  const started = await mirror.start({ sourceId: "screen", quality: "1080p", audio: false });
  assert.equal(started.ok, true);

  assert.equal(captured.params?.degradationPreference, "maintain-resolution");
  assert.equal(captured.params?.scaleResolutionDownBy, 1.0);
  assert.equal(captured.params?.encodings[0]?.scaleResolutionDownBy, 1.0);
  assert.equal(captured.params?.encodings[0]?.maxBitrate, 5_000_000);

  // A válvula EX-001 agora exige duas amostras cpu consecutivas: uma isolada não pode
  // reconfigurar o encoder. Os samples crescem para manter os timestamps monotônicos.
  capturedSender!.setStats(videoReport("cpu", null, 1));
  await fireStatsTicks(1);
  capturedSender!.setStats(videoReport("cpu", null, 2));
  await fireStatsTicks(1);
  assert.equal(captured.params?.scaleResolutionDownBy, 1.5, "CPU valve must reach params top level");
  assert.equal(
    captured.params?.encodings[0]?.scaleResolutionDownBy,
    1.5,
    "CPU valve must reach encodings[0]",
  );

  capturedSender!.setStats(videoReport("bandwidth", 0.05, 3));
  await fireStatsTicks(2);
  assert.equal(captured.params?.scaleResolutionDownBy, 1.0, "LAN loss must never scale down");
  assert.equal(captured.params?.encodings[0]?.scaleResolutionDownBy, 1.0);
  assert.equal(captured.params?.encodings[0]?.maxBitrate, 4_000_000);
  assert.equal(captured.params?.degradationPreference, "maintain-resolution");

  capturedSender!.setStats(videoReport("none", 0.001, 4));
  await fireStatsTicks(5);
  assert.equal(captured.params?.encodings[0]?.maxBitrate, 4_400_000);
  assert.equal(captured.params?.scaleResolutionDownBy, 1.0);

  t.after(() => {
    resetMocks();
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      value: RealRTCPC,
      writable: true,
      configurable: true,
    });
  });
});

test("stats: cpu → none → cpu → cpu não faz flap de escala no setParameters", async (t) => {
  installBrowserMocks();

  const video = fakeTrack("video");
  const stream = fakeStream(video, null);
  const written: CapturedParams[] = [];
  let sender: FakeSender | null = null;
  getDisplayMediaImpl = async () => stream;
  mirrorStartImpl = async () => ({ audio: false });
  const RealRTCPC = globalThis.RTCPeerConnection;
  Object.defineProperty(globalThis, "RTCPeerConnection", {
    value: class {
      constructor() {
        const pc = fakePC();
        const next = pc.addTrack(video);
        const original = next.setParameters.bind(next);
        next.setParameters = async (p: unknown) => {
          written.push(p as CapturedParams);
          await original(p);
        };
        sender = next;
        return pc;
      }
    } as unknown,
    writable: true,
    configurable: true,
  });

  const { createMirror } = await importMirror();
  const mirror = createMirror();
  assert.equal((await mirror.start({ sourceId: "screen", quality: "1080p", audio: false })).ok, true);

  // Só conta trocas de escala efetivas: o start escreve 1.0 e não é um flap.
  const scaleChanges = (): number[] => {
    const changes: number[] = [];
    let previous: number | undefined = 1.0;
    for (const params of written) {
      const scale = params.scaleResolutionDownBy;
      if (scale !== undefined && scale !== previous) {
        changes.push(scale);
        previous = scale;
      }
    }
    return changes;
  };

  // Abre a válvula com duas amostras cpu (primeira escrita de escala).
  sender!.setStats(videoReport("cpu", null, 1));
  await fireStatsTicks(1);
  sender!.setStats(videoReport("cpu", null, 2));
  await fireStatsTicks(1);
  assert.deepEqual(scaleChanges(), [1.5]);

  // none recupera 1.0 (segunda escrita) e inicia o cooldown: as duas cpu seguintes
  // não podem re-engajar o encoder, mesmo com streak suficiente.
  sender!.setStats(videoReport("cpu", null, 3));
  await fireStatsTicks(1);
  sender!.setStats(videoReport("none", null, 4));
  await fireStatsTicks(1);
  sender!.setStats(videoReport("cpu", null, 5));
  await fireStatsTicks(1);
  sender!.setStats(videoReport("cpu", null, 6));
  await fireStatsTicks(1);

  const changes = scaleChanges();
  assert.ok(changes.length <= 2, `no máximo duas escritas de escala, vieram ${changes.length}`);
  assert.deepEqual(changes, [1.5, 1.0], "sem re-engajamento durante o cooldown");
  assert.equal(written.at(-1)?.scaleResolutionDownBy, 1.0);
  assert.equal(written.at(-1)?.encodings[0]?.scaleResolutionDownBy, 1.0);
  assert.equal(written.at(-1)?.degradationPreference, "maintain-resolution");

  t.after(() => {
    resetMocks();
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      value: RealRTCPC,
      writable: true,
      configurable: true,
    });
  });
});

test("getSurfaceType(): displaySurface window detecta captura de janela", async (t) => {
  installBrowserMocks();

  const video = {
    ...fakeTrack("video"),
    getSettings: () => ({ displaySurface: "window" }),
  };
  const stream = fakeStream(video, null);
  getDisplayMediaImpl = async () => stream;
  mirrorStartImpl = async () => ({ audio: false });

  const { createMirror } = await importMirror();
  const mirror = createMirror();
  assert.equal(mirror.getSurfaceType(), null, "sem captura não há superfície");

  const started = await mirror.start({ sourceId: "window", quality: "1080p", audio: false });
  assert.equal(started.ok, true);
  assert.equal(mirror.getSurfaceType(), "window");

  t.after(() => resetMocks());
});

test("start(): no máximo dois ICE restarts por episódio; connected zera o orçamento", async (t) => {
  installBrowserMocks();

  const video = fakeTrack("video");
  const stream = fakeStream(video, null);
  getDisplayMediaImpl = async () => stream;
  mirrorStartImpl = async () => ({ audio: false });

  const { createMirror } = await importMirror();
  const mirror = createMirror();
  let lastStatus = "";
  mirror.onChange((state) => {
    lastStatus = state.status;
  });

  const started = await mirror.start({ sourceId: "screen", quality: "1080p", audio: false });
  assert.equal(started.ok, true);

  const pc = createdPCs[0]!;
  pc.connectionState = "failed";
  pc.onconnectionstatechange?.();
  await flush();
  assert.equal(pc.restartCount, 1);
  assert.equal(lastStatus, "reconnecting");

  pc.connectionState = "failed";
  pc.onconnectionstatechange?.();
  await flush();
  assert.equal(pc.restartCount, 2, "segundo restart consecutivo é permitido");

  pc.connectionState = "connected";
  pc.onconnectionstatechange?.();
  await flush();
  assert.equal(lastStatus, "live");

  pc.connectionState = "failed";
  pc.onconnectionstatechange?.();
  await flush();
  assert.equal(pc.restartCount, 3, "connected zera o orçamento");

  pc.connectionState = "failed";
  pc.onconnectionstatechange?.();
  await flush();
  assert.equal(pc.restartCount, 4, "o episódio após connected tem seu próprio orçamento");

  pc.connectionState = "failed";
  pc.onconnectionstatechange?.();
  await flush();
  assert.equal(pc.restartCount, 4, "terceiro restart no mesmo episódio não pode acontecer");
  assert.equal(lastStatus, "error");
  assert.equal(pc.closed, true);
  assert.equal(video.stopped, true);

  t.after(() => resetMocks());
});

test("applyVideoBitrateCap: degradationPreference no nível de cima de params, não só em encodings[0]", async (t) => {
  installBrowserMocks();

  const video = fakeTrack("video");
  const stream = fakeStream(video, null);

  let capturedParams: unknown = null;
  getDisplayMediaImpl = async () => stream;
  mirrorStartImpl = async () => ({ audio: false });
  const RealRTCPC = globalThis.RTCPeerConnection;
  Object.defineProperty(globalThis, "RTCPeerConnection", {
    value: class {
      constructor() {
        const pc = fakePC();
        const sender = pc.addTrack(video);
        sender.setParameters = async (_p: unknown) => {
          capturedParams = _p;
        };
        return pc;
      }
    } as unknown,
    writable: true,
    configurable: true,
  });

  const { createMirror } = await importMirror();
  const mirror = createMirror();

  const started = await mirror.start({ sourceId: "screen", quality: "1080p", audio: false });
  assert.equal(started.ok, true);

  const params = capturedParams as { encodings: Array<Record<string, unknown>>; degradationPreference?: string; scaleResolutionDownBy?: number } | null;
  assert.equal(params?.degradationPreference, "maintain-resolution", "degradationPreference deve estar no nível de cima de params");
  assert.equal(params?.scaleResolutionDownBy, 1.0, "scaleResolutionDownBy deve estar no nível de cima de params");
  assert.equal(params?.encodings[0]?.degradationPreference, undefined, "degradationPreference não deve ficar só dentro de encodings[0]");

  t.after(() => {
    resetMocks();
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      value: RealRTCPC,
      writable: true,
      configurable: true,
    });
  });
});

test("timer: falha de setParameters não avança a histerese", async (t) => {
  installBrowserMocks();

  const video = fakeTrack("video");
  const stream = fakeStream(video, null);
  const captured: { params: CapturedParams | null } = { params: null };
  let failParams = false;
  let sender: FakeSender | null = null;

  getDisplayMediaImpl = async () => stream;
  mirrorStartImpl = async () => ({ audio: false });
  const RealRTCPC = globalThis.RTCPeerConnection;
  Object.defineProperty(globalThis, "RTCPeerConnection", {
    value: class {
      constructor() {
        const pc = fakePC();
        const next = pc.addTrack(video);
        const original = next.setParameters.bind(next);
        next.setParameters = async (p: unknown) => {
          if (failParams) throw new Error("sender closed");
          await original(p);
          captured.params = p as CapturedParams;
        };
        sender = next;
        return pc;
      }
    } as unknown,
    writable: true,
    configurable: true,
  });

  const { createMirror } = await importMirror();
  const mirror = createMirror();
  assert.equal((await mirror.start({ sourceId: "screen", quality: "1080p", audio: false })).ok, true);

  failParams = true;
  sender!.setStats(videoReport("bandwidth", 0.05, 1));
  await fireStatsTicks(1);
  sender!.setStats(videoReport("bandwidth", 0.05, 2));
  await fireStatsTicks(1);
  assert.equal(captured.params?.encodings[0]?.maxBitrate, 5_000_000, "o encoder não mudou");

  failParams = false;
  sender!.setStats(videoReport("none", 0.001, 3));
  await fireStatsTicks(5);
  assert.equal(
    captured.params?.encodings[0]?.maxBitrate,
    5_000_000,
    "a decisão falha não pode virar estado interno: cinco boas amostras não devem aplicar 4,4 Mbps",
  );

  t.after(() => {
    resetMocks();
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      value: RealRTCPC,
      writable: true,
      configurable: true,
    });
  });
});

test("fila de params: degrau anterior não sobrevive a uma troca de qualidade", async (t) => {
  installBrowserMocks();

  const video = fakeTrack("video");
  const stream = fakeStream(video, null);
  const captured: { params: CapturedParams | null } = { params: null };
  const gate = deferred();
  let blockNextParams = false;
  let sender: FakeSender | null = null;

  getDisplayMediaImpl = async () => stream;
  mirrorStartImpl = async () => ({ audio: false });
  const RealRTCPC = globalThis.RTCPeerConnection;
  Object.defineProperty(globalThis, "RTCPeerConnection", {
    value: class {
      constructor() {
        const pc = fakePC();
        const next = pc.addTrack(video);
        const original = next.setParameters.bind(next);
        next.setParameters = async (p: unknown) => {
          if (blockNextParams) {
            blockNextParams = false;
            await gate.promise;
          }
          await original(p);
          captured.params = p as CapturedParams;
        };
        sender = next;
        return pc;
      }
    } as unknown,
    writable: true,
    configurable: true,
  });

  const { createMirror } = await importMirror();
  const mirror = createMirror();
  let lastQuality: MirrorState["quality"] | null = null;
  mirror.onChange((state) => {
    lastQuality = state.quality;
  });
  assert.equal((await mirror.start({ sourceId: "screen", quality: "1080p", audio: false })).ok, true);

  // Primeira amostra ruim: ainda não aplica, mas deixa o streak do meio do caminho.
  sender!.setStats(videoReport("bandwidth", 0.05, 1));
  await fireStatsTicks(1);

  // setQuality bloqueia dentro de setParameters; o timer enfileira o degrau atrás dele.
  blockNextParams = true;
  const changed = mirror.setQuality("720p");
  await flush();

  sender!.setStats(videoReport("bandwidth", 0.05, 2));
  const tick = intervalCallbacks.at(-1)!();
  await flush();
  gate.resolve();
  await tick;
  assert.equal(await changed, true);
  await flush();
  assert.equal(lastQuality, "720p", "a qualidade publicada acompanha o setQuality aplicado");

  assert.equal(
    captured.params?.encodings[0]?.maxBitrate,
    5_000_000,
    "o degrau enfileirado antes do reset não pode ser aplicado à nova qualidade",
  );

  t.after(() => {
    resetMocks();
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      value: RealRTCPC,
      writable: true,
      configurable: true,
    });
  });
});

test("restart ignorado com sinalização ocupada não consome o orçamento", async (t) => {
  installBrowserMocks();

  const video = fakeTrack("video");
  const stream = fakeStream(video, null);
  getDisplayMediaImpl = async () => stream;
  mirrorStartImpl = async () => ({ audio: false });

  const { createMirror } = await importMirror();
  const mirror = createMirror();
  assert.equal((await mirror.start({ sourceId: "screen", quality: "1080p", audio: false })).ok, true);

  const pc = createdPCs[0]!;
  pc.signalingState = "have-local-offer";
  pc.connectionState = "failed";
  pc.onconnectionstatechange?.();
  await flush();
  assert.equal(pc.restartCount, 0, "oferta em voo não pode ser interrompida");

  pc.signalingState = "stable";
  pc.onsignalingstatechange?.();
  await flush();
  assert.equal(pc.restartCount, 1, "o restart pendente deve sair quando a sinalização estabiliza");

  pc.connectionState = "failed";
  pc.onconnectionstatechange?.();
  await flush();
  assert.equal(pc.restartCount, 2, "o segundo restart continua disponível");

  t.after(() => resetMocks());
});

test("stats: expõe métricas ao onChange e zera no stop", async (t) => {
  installBrowserMocks();
  const video = fakeTrack("video");
  const stream = fakeStream(video, null);
  let sender: FakeSender | null = null;
  getDisplayMediaImpl = async () => stream;
  mirrorStartImpl = async () => ({ audio: false });
  const RealRTCPC = globalThis.RTCPeerConnection;
  Object.defineProperty(globalThis, "RTCPeerConnection", {
    value: class {
      constructor() {
        const pc = fakePC();
        sender = pc.addTrack(video);
        return pc;
      }
    } as unknown,
    writable: true,
    configurable: true,
  });
  const { createMirror } = await importMirror();
  const mirror = createMirror();
  const seen: Array<{ fps: number | null; bitrateBps: number | null }> = [];
  let lastState: MirrorState = {
    status: "idle",
    error: null,
    audio: false,
    lowFpsWarning: null,
    metrics: null,
    quality: "1080p",
  };
  mirror.onChange((s) => {
    lastState = s;
    if (s.metrics !== null) seen.push(s.metrics);
  });

  const started = await mirror.start({ sourceId: "screen", quality: "1080p", audio: false });
  assert.equal(started.ok, true);
  assert.equal(seen.length, 0, "sem amostra não deve haver métrica");

  sender!.setStats(videoReport("none", null, 1, 1_000));
  await fireStatsTicks(1);
  assert.equal(seen.at(-1)?.fps, null, "primeira amostra não tem delta");

  sender!.setStats(videoReport("none", null, 2, 4_000));
  await fireStatsTicks(1);
  assert.ok((seen.at(-1)?.fps ?? 0) > 0);
  assert.ok((seen.at(-1)?.bitrateBps ?? 0) > 0);

  mirror.stop();
  assert.equal(lastState.metrics, null, "stop deve limpar o snapshot");
  assert.equal(lastState.quality, "1080p");

  t.after(() => {
    resetMocks();
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      value: RealRTCPC,
      writable: true,
      configurable: true,
    });
  });
});

test("start(): pede o loopback sem cancelamento de eco, supressão de ruído ou ganho automático", async (t) => {
  installBrowserMocks();

  const video = fakeTrack("video");
  const audio = fakeTrack("audio");
  const stream = fakeStream(video, audio);

  let capturedConstraints: unknown = null;
  getDisplayMediaImpl = async (constraints?: unknown) => {
    capturedConstraints = constraints;
    return stream;
  };
  mirrorStartImpl = async () => ({ audio: true });

  const { createMirror } = await importMirror();
  const mirror = createMirror();
  const started = await mirror.start({ sourceId: "screen", quality: "1080p", audio: true });
  assert.equal(started.ok, true, `start falhou: ${(started as { error?: string }).error ?? "desconhecido"}`);

  const constraints = capturedConstraints as { video?: unknown; audio?: unknown } | null;
  assert.equal(constraints?.video, true, "a captura de vídeo continua habilitada");
  assert.deepEqual(
    constraints?.audio,
    { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    "o loopback do sistema não pode ser tratado como microfone",
  );
  assert.equal(audio.contentHint, "music", "o loopback é música, não voz: sem processamento de fala");

  t.after(() => resetMocks());
});

test("start(): áudio recebe parâmetros de fidelidade (Opus fullband estéreo)", async (t) => {
  installBrowserMocks();

  const video = fakeTrack("video");
  const audio = fakeTrack("audio");
  const stream = fakeStream(video, audio);

  let capturedAudioParams: unknown = null;
  getDisplayMediaImpl = async () => stream;
  mirrorStartImpl = async () => ({ audio: true });
  const RealRTCPC = globalThis.RTCPeerConnection;
  Object.defineProperty(globalThis, "RTCPeerConnection", {
    value: class {
      constructor() {
        const pc = fakePC();
        const origAddTrack = pc.addTrack.bind(pc);
        // Intercepta qualquer sender de áudio criado (incluído o que o mirror usa via peer.addTrack).
        pc.addTrack = ((t: FakeTrack) => {
          const sender = origAddTrack(t);
          if (t.kind === "audio") {
            const original = sender.setParameters.bind(sender);
            sender.setParameters = async (p: unknown) => {
              capturedAudioParams = p;
              await original(p);
            };
          }
          return sender;
        }) as FakePC["addTrack"];
        return pc;
      }
    } as unknown,
    writable: true,
    configurable: true,
  });

  const { createMirror } = await importMirror();
  const mirror = createMirror();

  const started = await mirror.start({ sourceId: "screen", quality: "1080p", audio: true });
  assert.equal(started.ok, true, `start falhou: ${(started as { error?: string }).error ?? "desconhecido"}`);

  const params = capturedAudioParams as { encodings: Array<Record<string, unknown>> } | null;
  assert.equal(params?.encodings[0]?.maxBitrate, 128_000, "sender de áudio deve aplicar maxBitrate 128 kbps");
  assert.equal(
    params?.encodings[0]?.maxAverageBitrate,
    128_000,
    "sender de áudio deve aplicar maxAverageBitrate 128 kbps",
  );

  t.after(() => {
    resetMocks();
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      value: RealRTCPC,
      writable: true,
      configurable: true,
    });
  });
});

test("start(): negocia Opus fullband estéreo no transceiver de áudio", async (t) => {
  installBrowserMocks();

  const video = fakeTrack("video");
  const audio = fakeTrack("audio");
  const stream = fakeStream(video, audio);

  // O mock de navegador devolve codecs vazios; força Opus no áudio para que
  // applyAudioCodecPreferences encontre o codec e chame setCodecPreferences.
  Object.defineProperty(globalThis, "RTCRtpSender", {
    value: {
      getCapabilities: (kind: string) =>
        kind === "audio"
          ? { codecs: [{ mimeType: "audio/opus", clockRate: 48000, channels: 2 }] }
          : { codecs: [] },
    },
    writable: true,
    configurable: true,
  });

  let capturedCodecPrefs: unknown = null;
  getDisplayMediaImpl = async () => stream;
  mirrorStartImpl = async () => ({ audio: true });
  const RealRTCPC = globalThis.RTCPeerConnection;
  Object.defineProperty(globalThis, "RTCPeerConnection", {
    value: class {
      constructor() {
        const pc = fakePC();
        const origAddTrack = pc.addTrack.bind(pc);
        pc.addTrack = ((t: FakeTrack) => {
          const sender = origAddTrack(t);
          if (t.kind === "audio") {
            const transceiver = pc.getTransceivers().find((entry) => entry.sender.track === t)!;
            const original = transceiver.setCodecPreferences.bind(transceiver);
            transceiver.setCodecPreferences = (c: unknown) => {
              capturedCodecPrefs = c;
              original(c);
            };
          }
          return sender;
        }) as FakePC["addTrack"];
        return pc;
      }
    } as unknown,
    writable: true,
    configurable: true,
  });

  const { createMirror } = await importMirror();
  const mirror = createMirror();

  const started = await mirror.start({ sourceId: "screen", quality: "1080p", audio: true });
  assert.equal(started.ok, true, `start falhou: ${(started as { error?: string }).error ?? "desconhecido"}`);

  const prefs = capturedCodecPrefs as
    | Array<{ mimeType: string; parameters?: Record<string, string> }>
    | null;
  assert.ok(Array.isArray(prefs) && prefs.length === 1, "setCodecPreferences chamado com um codec");
  assert.equal(prefs![0]!.mimeType.toLowerCase(), "audio/opus", "codec preferido é Opus");
  const p = prefs![0]!.parameters ?? {};
  assert.equal(p.stereo, "1", "Opus estéreo negociado");
  assert.equal(p.maxaveragebitrate, "128000", "Opus com bitrate médio de 128 kbps");
  assert.equal(p.maxplaybackrate, "48000", "Opus fullband a 48 kHz");

  t.after(() => {
    resetMocks();
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      value: RealRTCPC,
      writable: true,
      configurable: true,
    });
  });
});

test("onChange: unsubscribe interrompe as emissões", async (t) => {
  installBrowserMocks();
  const { createMirror } = await importMirror();
  const mirror = createMirror();
  let emissions = 0;
  const off = mirror.onChange(() => {
    emissions += 1;
  });
  const before = emissions;
  off();
  mirror.stop();
  assert.equal(emissions, before, "nenhuma emissão depois do unsubscribe");
  t.after(() => resetMocks());
});

// --- Ciclo de vida do setAudio e do Stop (auditoria C1) ---

test("setAudio: release() durante o replaceTrack devolve false em vez de lançar", async (t) => {
  installBrowserMocks();

  const video = fakeTrack("video");
  const audio = fakeTrack("audio");
  const stream = fakeStream(video, audio);
  getDisplayMediaImpl = async () => stream;
  mirrorStartImpl = async () => ({ audio: true });

  const { createMirror } = await importMirror();
  const mirror = createMirror();
  const started = await mirror.start({ sourceId: "screen", quality: "1080p", audio: true });
  assert.equal(started.ok, true, `start falhou: ${(started as { error?: string }).error ?? "?"}`);

  const sender = createdPCs[0]!.getSenders().find((entry) => entry.track?.kind === "audio");
  assert.ok(sender, "o start deve criar um sender de áudio");

  // A corrida de C1: enquanto o replaceTrack está em voo, o Stop libera a sessão
  // (release() zera audioSender e fecha o pc) e o sender rejeita como num pc fechado.
  sender.replaceTrack = async () => {
    mirror.stop();
    throw new DOMException("The RTCPeerConnection is closed", "InvalidStateError");
  };

  const result = await mirror.setAudio(false);
  assert.equal(result, false, "uma falha durante a corrida deve virar false, não uma exceção");

  t.after(() => resetMocks());
});

test("stop(): para as tracks e fecha a conexão", async (t) => {
  installBrowserMocks();

  const video = fakeTrack("video");
  const audio = fakeTrack("audio");
  const stream = fakeStream(video, audio);
  getDisplayMediaImpl = async () => stream;
  mirrorStartImpl = async () => ({ audio: true });

  const { createMirror } = await importMirror();
  const mirror = createMirror();
  let status = "";
  mirror.onChange((s) => {
    status = s.status;
  });

  const started = await mirror.start({ sourceId: "screen", quality: "1080p", audio: true });
  assert.equal(started.ok, true, `start falhou: ${(started as { error?: string }).error ?? "?"}`);
  const pc = createdPCs[0]!;

  mirror.stop();

  assert.equal(video.stopped, true, "o Stop deve parar a trilha de vídeo");
  assert.equal(audio.stopped, true, "o Stop deve parar a trilha de áudio");
  assert.equal(pc.connectionState, "closed", "o Stop deve fechar a peer connection");
  assert.equal(status, "idle", "o Stop deve devolver o estado a idle");

  t.after(() => resetMocks());
});

// --- Diagnóstico do timer de stats (auditoria A3) ---

test("stats: falha de getStats registra um aviso em vez de engolir o erro", async (t) => {
  installBrowserMocks();

  const video = fakeTrack("video");
  const stream = fakeStream(video, null);
  let sender: FakeSender | null = null;
  getDisplayMediaImpl = async () => stream;
  mirrorStartImpl = async () => ({ audio: false });
  const RealRTCPC = globalThis.RTCPeerConnection;
  Object.defineProperty(globalThis, "RTCPeerConnection", {
    value: class {
      constructor() {
        const pc = fakePC();
        sender = pc.addTrack(video);
        return pc;
      }
    } as unknown,
    writable: true,
    configurable: true,
  });

  const { createMirror } = await importMirror();
  const mirror = createMirror();
  assert.equal((await mirror.start({ sourceId: "screen", quality: "1080p", audio: false })).ok, true);

  sender!.getStats = async () => {
    throw new Error("the connection closed mid-sample");
  };

  const warn = t.mock.method(console, "warn");
  await fireStatsTicks(1);

  assert.equal(warn.mock.callCount(), 1, "uma amostra que falha deve ser registrada, não engolida");
  assert.match(
    String(warn.mock.calls[0]?.arguments[0]),
    /the connection closed mid-sample/,
    "o aviso deve carregar a causa da falha",
  );

  t.after(() => {
    resetMocks();
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      value: RealRTCPC,
      writable: true,
      configurable: true,
    });
  });
});

test("stats: uma amostra em voo durante o stop não gera aviso", async (t) => {
  installBrowserMocks();

  const video = fakeTrack("video");
  const stream = fakeStream(video, null);
  let sender: FakeSender | null = null;
  getDisplayMediaImpl = async () => stream;
  mirrorStartImpl = async () => ({ audio: false });
  const RealRTCPC = globalThis.RTCPeerConnection;
  Object.defineProperty(globalThis, "RTCPeerConnection", {
    value: class {
      constructor() {
        const pc = fakePC();
        sender = pc.addTrack(video);
        return pc;
      }
    } as unknown,
    writable: true,
    configurable: true,
  });

  const { createMirror } = await importMirror();
  const mirror = createMirror();
  assert.equal((await mirror.start({ sourceId: "screen", quality: "1080p", audio: false })).ok, true);

  let rejectStats: ((err: Error) => void) | null = null;
  sender!.getStats = () =>
    new Promise((_resolve, reject) => {
      rejectStats = reject;
    });

  const warn = t.mock.method(console, "warn");
  // O tick trava no await do getStats; o Stop acontece com a amostra ainda em voo.
  const tick = fireStatsTicks(1);
  mirror.stop();
  rejectStats?.(new Error("the connection closed mid-sample"));
  await tick;

  assert.equal(
    warn.mock.callCount(),
    0,
    "uma amostra abortada pelo próprio stop não é uma falha a registrar",
  );

  t.after(() => {
    resetMocks();
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      value: RealRTCPC,
      writable: true,
      configurable: true,
    });
  });
});

// --- EX-001: a válvula engatada não sobrevive a uma troca para native ---

test("setQuality('native') limpa uma válvula EX-001 engatada (sem escala stale)", async (t) => {
  installBrowserMocks();

  const video = fakeTrack("video");
  const stream = fakeStream(video, null);
  const captured: { params: CapturedParams | null } = { params: null };
  let sender: FakeSender | null = null;
  getDisplayMediaImpl = async () => stream;
  mirrorStartImpl = async () => ({ audio: false });
  const RealRTCPC = globalThis.RTCPeerConnection;
  Object.defineProperty(globalThis, "RTCPeerConnection", {
    value: class {
      constructor() {
        const pc = fakePC();
        const next = pc.addTrack(video);
        const original = next.setParameters.bind(next);
        next.setParameters = async (p: unknown) => {
          captured.params = p as CapturedParams;
          await original(p);
        };
        sender = next;
        return pc;
      }
    } as unknown,
    writable: true,
    configurable: true,
  });

  const { createMirror } = await importMirror();
  const mirror = createMirror();
  assert.equal((await mirror.start({ sourceId: "screen", quality: "1080p", audio: false })).ok, true);

  // Duas amostras cpu consecutivas engatam a válvula (EX-001).
  sender!.setStats(videoReport("cpu", null, 1));
  await fireStatsTicks(1);
  sender!.setStats(videoReport("cpu", null, 2));
  await fireStatsTicks(1);
  assert.equal(captured.params?.scaleResolutionDownBy, 1.5, "pré-condição: válvula engatada");

  assert.equal(await mirror.setQuality("native"), true);
  assert.equal(captured.params?.scaleResolutionDownBy, 1.0, "native não pode herdar a escala 1.5");
  assert.equal(
    captured.params?.encodings[0]?.scaleResolutionDownBy,
    undefined,
    "native limpa a escala de encodings[0]",
  );

  t.after(() => {
    resetMocks();
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      value: RealRTCPC,
      writable: true,
      configurable: true,
    });
  });
});
