/**
 * Parâmetros de codificação do áudio de sistema capturado via loopback (Windows).
 *
 * O Opus negocia narrowband por padrão, o que soa oco, sem graves e sem definição
 * de agudos. Forçamos fullband estéreo com bitrate suficiente para preservar a
 * fidelidade do áudio do sistema no Windows dentro da mesma DTLS-SRTP do vídeo,
 * sem nova dependência e sem alterar o viewer (receive-only).
 *
 * Esta função é pura (sem DOM/Electron) para ser unit-testável isoladamente.
 */
export type AudioEncodingParams = {
  maxBitrate: number;
  maxAverageBitrate: number;
};

/** Parâmetros de codificação do áudio de sistema (Opus fullband estéreo). */
export function audioEncodingParams(): AudioEncodingParams {
  return {
    // 128 kbps estéreo fullband é transparente para a maioria dos ouvintes e
    // evita o downmix narrowband padrão do Opus que deixa o som "oco".
    maxBitrate: 128_000,
    maxAverageBitrate: 128_000,
  };
}
