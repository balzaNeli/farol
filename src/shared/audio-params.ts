/**
 * Parâmetros de codificação do áudio de sistema capturado via loopback (Windows).
 *
 * O Opus negocia narrowband por padrão, o que soa oco, sem graves e sem definição
 * de agudos. Forçamos fullband estéreo com bitrate suficiente para preservar a
 * fidelidade do áudio do sistema no Windows dentro da mesma DTLS-SRTP do vídeo,
 * sem nova dependência e sem alterar o viewer (receive-only).
 *
 * `audioEncodingParams()` limita o bitrate do encoder pelo `RTCRtpSender.setParameters`,
 * mas **não mexe no `fmtp` negociado do Opus** (`stereo`, `maxaveragebitrate`,
 * `maxplaybackrate`). Opus narrowband e/ou mono deixa vozes inteligíveis mas corta
 * o corpo dos instrumentos (agudos, harmônicos, imagem estéreo) — exatamente o
 * sintoma reportado. O `fmtp` é forçado em `mirror.ts` via
 * `RTCRtpTransceiver.setCodecPreferences`, sem cirurgia no SDP.
 *
 * Estas funções são puras (sem DOM/Electron) para serem unit-testáveis isoladamente.
 */
export type AudioEncodingParams = {
  maxBitrate: number;
  maxAverageBitrate: number;
};

/** Constraints de captura do loopback de sistema (não é microfone). */
export type AudioCaptureConstraints = {
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
};

/**
 * `getDisplayMedia({ audio })` aceita booleano ou `MediaTrackConstraints`. Passar `true`
 * entrega o mix de saída ao pipeline de voz do Chromium (AEC/NS/AGC), que remove graves e
 * achata a imagem estéreo — o som "oco" reportado na Fire TV. Pedir o loopback com esses
 * três processadores desligados preserva o que o Windows envia ao dispositivo de saída.
 * Sem áudio concedido, devolve `false` para não criar uma trilha vazia.
 */
export function audioCaptureConstraints(wanted: boolean): AudioCaptureConstraints | false {
  return wanted
    ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    : false;
}

/** Parâmetros de encoding do áudio de sistema (Opus fullband estéreo). */
export function audioEncodingParams(): AudioEncodingParams {
  return {
    // 128 kbps estéreo fullband é transparente para a maioria dos ouvintes e
    // evita o downmix narrowband padrão do Opus que deixa o som "oco".
    maxBitrate: 128_000,
    maxAverageBitrate: 128_000,
  };
}

/**
 * Parâmetros do `fmtp` do Opus que devem ser negociados na oferta do host
 * (via `RTCRtpTransceiver.setCodecPreferences`, antes de `createOffer`).
 *
 * `stereo=1` evita o downmix estéreo→mono que cancela instrumentos paneados;
 * `maxaveragebitrate=128000` e `maxplaybackrate=48000` forçam Opus fullband com
 * bitrate suficiente para preservar a definição do áudio do sistema.
 */
export type OpusCodecParams = {
  stereo: string;
  maxaveragebitrate: string;
  maxplaybackrate: string;
  minptime: string;
  useinbandfec: string;
};

/** Opus fullband estéreo a 128 kbps no fmtp negociado. */
export function opusCodecParams(): OpusCodecParams {
  return {
    stereo: "1",
    maxaveragebitrate: "128000",
    maxplaybackrate: "48000",
    minptime: "10",
    useinbandfec: "1",
  };
}
