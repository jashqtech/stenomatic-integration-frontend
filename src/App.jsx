import { useEffect, useState, useRef, useCallback } from 'react';
import { 
  Mic, 
  MicOff, 
  Video, 
  VideoOff, 
  Phone, 
  PhoneOff, 
  Volume2, 
  VolumeX, 
  Settings,
  Languages,
  Waves,
  Circle
} from 'lucide-react';

// AudioWorklet processor code 
const workletCode = `
class AudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = [];
    this.chunkSize = 1600; // 50ms at 16kHz for lower latency
    this.isProcessing = false;
  }

  process(inputs) {
    if (this.isProcessing) return true;
    this.isProcessing = true;
    
    const input = inputs[0][0];
    if (input && input.length > 0) {
      const samples = new Float32Array(input);
      const pcm = new Int16Array(samples.length);
      
      // Optimized conversion
      for (let i = 0; i < samples.length; i++) {
        const s = Math.max(-1, Math.min(1, samples[i]));
        pcm[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
      }
      
      this.buffer.push(...pcm);
      
      // Send smaller, more frequent chunks for lower latency
      while (this.buffer.length >= this.chunkSize / 2) {
        const chunk = this.buffer.splice(0, this.chunkSize / 2);
        this.port.postMessage(new Int16Array(chunk).buffer);
      }
    }
    
    this.isProcessing = false;
    return true;
  }
}

registerProcessor('audio-processor', AudioProcessor);
`;

function App() {
  const [transcript, setTranscript] = useState("");
  const [isRecording, setIsRecording] = useState(false);
  const [isVideoOn, setIsVideoOn] = useState(true);
  const [isAudioOn, setIsAudioOn] = useState(true);
  const [isConnected, setIsConnected] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState('Disconnected');
  const [audioLevel, setAudioLevel] = useState(0);
  const [currentTranslation, setCurrentTranslation] = useState('');
  const [translationHistory, setTranslationHistory] = useState([]);
  
  const wsRef = useRef(null);
  const localVideoRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const audioContextRef = useRef(null);
  const processorRef = useRef(null);
  const streamRef = useRef(null);
  const reconnectTimeoutRef = useRef(null);

  const connectWebSocket = useCallback(() => {
    try {
      // const socket = new WebSocket("ws://localhost:3001");
      const socket = new WebSocket("wss://stenomatic-integration-backend.onrender.com");
      wsRef.current = socket;

      socket.onopen = () => {
        console.log("WebSocket connected");
        setIsConnected(true);
        setConnectionStatus('Connected');
        if (reconnectTimeoutRef.current) {
          clearTimeout(reconnectTimeoutRef.current);
          reconnectTimeoutRef.current = null;
        }
      };

      socket.onmessage = (event) => {
        if (event.data instanceof Blob) {
          const audioUrl = URL.createObjectURL(event.data);
          const audio = new Audio(audioUrl);
          audio.preload = 'none'; // Don't preload to save bandwidth
          audio.play().catch((err) => console.error("Audio playback error:", err));
          
          audio.onended = () => URL.revokeObjectURL(audioUrl);
        } else {
          try {
            const data = JSON.parse(event.data);
            if (data.translated_text) {
              setCurrentTranslation(data.translated_text);
              setTranslationHistory(prev => [...prev.slice(-4), {
                text: data.translated_text,
                timestamp: new Date().toLocaleTimeString(),
                id: Date.now()
              }]);
            }
            if (data.recognition) {
              console.log("Recognition:", data.recognition);
            }
            if (data.error) {
              console.error("Server error:", data.error);
              setConnectionStatus('Error: ' + data.error);
            }
          } catch (err) {
            console.error("Error parsing WebSocket message:", err);
          }
        }
      };

      socket.onerror = (err) => {
        console.error("WebSocket error:", err);
        setConnectionStatus('Connection Error');
      };

      socket.onclose = () => {
        console.log("WebSocket closed");
        setIsConnected(false);
        setIsRecording(false);
        setConnectionStatus('Disconnected');
        
        reconnectTimeoutRef.current = setTimeout(() => {
          setConnectionStatus('Reconnecting...');
          connectWebSocket();
        }, 3000);
      };
    } catch (error) {
      console.error("Failed to create WebSocket:", error);
      setConnectionStatus('Connection Failed');
    }
  }, []);

  const initializeVideo = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 1280, height: 720, frameRate: 30 },
        audio: false
      });
      
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
      }
      
      return stream;
    } catch (error) {
      console.error("Error accessing camera:", error);
      setIsVideoOn(false);
    }
  }, []);

  const startRecording = useCallback(async () => {
    if (isRecording || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    
    setIsRecording(true);
    setCurrentTranslation('');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { 
          sampleRate: 16000, 
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        },
      });
      
      streamRef.current = stream;
      
      const audioCtx = new (window.AudioContext || window.webkitAudioContext)({ 
        sampleRate: 16000,
        latencyHint: 'interactive'
      });
      audioContextRef.current = audioCtx;
      
      const source = audioCtx.createMediaStreamSource(stream);
      
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      
      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      const updateAudioLevel = () => {
        if (isRecording) {
          analyser.getByteFrequencyData(dataArray);
          const average = dataArray.reduce((a, b) => a + b) / dataArray.length;
          setAudioLevel(Math.min(100, (average / 255) * 100));
          requestAnimationFrame(updateAudioLevel);
        }
      };
      updateAudioLevel();

      const blob = new Blob([workletCode], { type: "application/javascript" });
      const url = URL.createObjectURL(blob);
      await audioCtx.audioWorklet.addModule(url);

      const processor = new AudioWorkletNode(audioCtx, "audio-processor");
      processorRef.current = processor;
      
      processor.port.onmessage = (event) => {
        if (event.data && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(event.data);
        }
      };

      source.connect(processor);
      
    } catch (err) {
      console.error("Error starting recording:", err);
      setIsRecording(false);
      setConnectionStatus('Microphone Error');
    }
  }, [isRecording]);

  const stopRecording = useCallback(() => {
    setIsRecording(false);
    setAudioLevel(0);
    
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    
    if (audioContextRef.current) {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }
    
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current = null;
    }
  }, []);

  const toggleVideo = useCallback(() => {
    setIsVideoOn(prev => {
      if (localVideoRef.current && localVideoRef.current.srcObject) {
        const tracks = localVideoRef.current.srcObject.getVideoTracks();
        tracks.forEach(track => track.enabled = !prev);
      }
      return !prev;
    });
  }, []);

  const toggleAudio = useCallback(() => {
    setIsAudioOn(prev => !prev);
    if (!isAudioOn && !isRecording) {
      startRecording();
    } else if (isAudioOn && isRecording) {
      stopRecording();
    }
  }, [isAudioOn, isRecording, startRecording, stopRecording]);

  useEffect(() => {
    connectWebSocket();
    initializeVideo();
    
    return () => {
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
      }
      stopRecording();
    };
  }, [connectWebSocket, initializeVideo, stopRecording]);

  return (
    <div style={{ fontFamily: "sans-serif", padding: 20 }}>
      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 10, borderBottom: "1px solid #ccc", paddingBottom: 5 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 5 }}>

          <h2> Translation Call</h2>
        </div>
        <div>
          <span>Status: {connectionStatus}</span>
        </div>
      </div>

      <div style={{ display: "flex", gap: 10, marginBottom: 20 }}>
        <div style={{ flex: 1, border: "1px solid #ccc", textAlign: "center" }}>
          {isVideoOn ? (
            <video ref={localVideoRef} autoPlay muted playsInline style={{ width: "100%", height: "300px", background: "#000" }} />
          ) : (
            <div style={{ height: "300px", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <VideoOff size={40} />
            </div>
          )}
          <div>You (Hindi)</div>
        </div>

        <div style={{ flex: 1, border: "1px solid #ccc", textAlign: "center" }}>
          <div style={{ height: "300px", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <Video size={40} />
          </div>
          <div>Remote (English)</div>
        </div>
      </div>

      <div style={{ border: "1px solid #ccc", padding: 10, marginBottom: 20 }}>
        <h3>Live Translation</h3>
        {currentTranslation && (
          <div style={{ border: "1px solid #ddd", padding: 5, marginBottom: 10 }}>
            <strong>Current:</strong> {currentTranslation}
          </div>
        )}
        {translationHistory.length > 0 && (
          <div>
            <strong>History:</strong>
            {translationHistory.map((item) => (
              <div key={item.id} style={{ borderTop: "1px solid #eee", padding: 5 }}>
                {item.text}
              </div>
            ))}
          </div>
        )}
        {!currentTranslation && translationHistory.length === 0 && (
          <div>No translations yet</div>
        )}
      </div>

      <div style={{ display: "flex", justifyContent: "center", gap: 10 }}>
        <button onClick={toggleAudio}>{isAudioOn ? <Mic /> : <MicOff />}</button>
        <button onClick={toggleVideo}>{isVideoOn ? <Video /> : <VideoOff />}</button>
        <button onClick={() => wsRef.current && wsRef.current.close()}>
          <PhoneOff />
        </button>
        <button>
          <Settings />
        </button>
      </div>
    </div>
  );
}

export default App;