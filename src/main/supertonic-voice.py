"""Render requests from stdin with one offline model per process."""

import base64
import io
import json
import sys

import onnxruntime
import soundfile
from supertonic import TTS


def main():
    (model_dir,) = sys.argv[1:]
    onnxruntime.disable_telemetry_events()
    engine = TTS(model_dir=model_dir, auto_download=False, intra_op_num_threads=2)
    styles = {"F1": engine.get_voice_style("F1")}
    # Initialize the inference graphs in advance with synthetic text only.
    try:
        engine.synthesize("Merhaba.", styles["F1"], lang="tr", total_steps=2)
    except Exception:
        print("warmup_error", flush=True)
    print("ready", flush=True)
    for line in sys.stdin.buffer:
        try:
            request = json.loads(line)
            name = request["style"]
            if name not in styles:
                styles[name] = engine.get_voice_style(name)
            lang = request["lang"]
            speed = 0.93 if lang == "de" else 1.0
            audio, _ = engine.synthesize(request["text"], styles[name], lang=lang, speed=speed)
            wave = io.BytesIO()
            soundfile.write(wave, audio.reshape(-1), engine.sample_rate, format="WAV", subtype="PCM_16")
            pcm = wave.getbuffer()
            if len(pcm) > 8_000_000:
                raise ValueError("Speech exceeds the in-memory playback limit")
            encoded = base64.b64encode(pcm).decode("ascii")
        except Exception as error:
            # Return status only. The caller should not log the utterance.
            print("error " + type(error).__name__, flush=True)
        else:
            print("wav " + encoded, flush=True)


if __name__ == "__main__":
    main()
