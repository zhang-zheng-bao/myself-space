# Voice input sources

- `src/voice/mic-capture.ts`: copied from beiyege-01's
  [dsh-voice-ai-girlfriend](https://github.com/beiyege-01/dsh-voice-ai-girlfriend),
  `dsh-plugin/src/client/worklets/mic-capture.ts`, Git blob
  `6e170e1f53406d6e014a695413957ebf01db02e3`. Apache-2.0;
  see `Apache-2.0.txt` and the upstream `dsh-voice-ai-girlfriend-NOTICE.txt`.
  Upstream comments are retained. No upstream media assets are included.
- `src/voice/recorder.ts` and `segmenter.ts`: new integration following the
  author's 16 kHz PCM / HTTP speech-recognition architecture, adapted for
  continuous utterances, cancellation and Vidu text input.
- Recognition runtime: [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx),
  Apache-2.0, npm `sherpa-onnx-node@2.0.3`.
- Model: Alibaba Group / [FunAudioLLM SenseVoiceSmall](https://huggingface.co/FunAudioLLM/SenseVoiceSmall),
  converted by sherpa-onnx as
  `sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17`.
  Weights use the separate FunASR model license, retained in
  `FunASR-MODEL-LICENSE.txt`; they are downloaded separately, not committed.
  Source: https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE

The provider still handles conversation, avatar generation and playback.
Microphone PCM is recognized locally on the application server; only text is
sent through the provider's documented type-99 input. Logs retain stage timings
and character counts, not microphone recordings or transcript text.
