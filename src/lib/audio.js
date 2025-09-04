export async function getMicrophoneStream(onData) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });

  const audioCtx = new (window.AudioContext || window.webkitAudioContext)({
    sampleRate: 16000,
  });

  const source = audioCtx.createMediaStreamSource(stream);
  const processor = audioCtx.createScriptProcessor(4096, 1, 1);

  source.connect(processor);
  processor.connect(audioCtx.destination);

  processor.onaudioprocess = (e) => {
    const input = e.inputBuffer.getChannelData(0);
    const pcm16 = float32ToInt16(input);

    const chunkSize = 320;
    for (let i = 0; i < pcm16.byteLength; i += chunkSize) {
      const slice = pcm16.slice(i, i + chunkSize);
      if (onData) onData(slice);
    }
  };

  return { audioCtx, processor, stream };
}

function float32ToInt16(buffer) {
  const buf = new Int16Array(buffer.length);
  for (let i = 0; i < buffer.length; i++) {
    buf[i] = Math.max(-1, Math.min(1, buffer[i])) * 0x7fff;
  }
  return buf.buffer;
}

// Utility to stop everything cleanly
export function stopMicrophone({ audioCtx, processor, stream }) {
  processor?.disconnect();
  audioCtx?.close();
  stream?.getTracks().forEach((t) => t.stop());
}
