# Aria voice service (`:3001`)

The real-time voice loop behind the Live stage. The browser keeps the
microphone open, runs Silero VAD, and streams a finished utterance here as
WAV. This service transcribes it (her ears), streams the persona model
(her mind) and synthesises each sentence as soon as it completes (her
mouth), emitting ordered `aria:audio` chunks over socket.io.

Every event carries `turnId`; a barge-in aborts the model request, clears
the sentence queue and closes the turn exactly once, so nothing from an
older turn can be spoken after a newer one.

## Her voice

Voice ids are provider-neutral (`neerja`, `neerja-soft`, `swara`, `aarav`);
each provider maps them to its own voice name. The service reports the real
catalog, provider and script capability in `session:ready` and `/health`.

Resolution order:

| Provider | Needs | Voices |
| --- | --- | --- |
| `azure-speech` | `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION` | `en-IN-NeerjaNeural`, `hi-IN-SwaraNeural`, `en-IN-PrabhatNeural` |
| `windows-local` | Windows + the device agent on `:8844` (default here) | installed WinRT voices, e.g. `Microsoft Heera` (en-IN female), `Microsoft Ravi` |

`windows-local` synthesises a sentence in ~70–150 ms with no key and no
network.

## Environment

```bash
# best quality + native Devanagari Hindi (optional)
AZURE_SPEECH_KEY=...
AZURE_SPEECH_REGION=centralindia

# a fast model for voice turns only, instead of the reasoning router
AZURE_OPENAI_VOICE_DEPLOYMENT=gpt-4o-mini

# where the local device bridge lives (default http://127.0.0.1:8844)
ARIA_DEVICE_BRIDGE=http://127.0.0.1:8844
```

The token for the device bridge is read from `device-agent/aria_token.txt`
(falling back to `ARIA_TOKEN`). The mind uses the Azure OpenAI values
already in the project `.env`; nothing is read from the browser.

## Hindi

If the active mouth can read Devanagari (Azure `hi-IN-Swara`, or an installed
Windows Hindi voice) the persona is told to write Hindi normally. Otherwise it
writes romanised Hindi and any Devanagari text is transliterated before it is
spoken - never silently dropped.

## Checks

```bash
bun tts-check.ts   # real synthesis: English, Hinglish, Hindi (writes the WAVs)
bun smoke.ts       # live round trip against a running service: greeting, typed
                   # turn, speech->ASR->answer, barge-in, partials, Hindi, music
```

## Known limits

- Speech recognition runs through the device bridge (`speech_recognition`,
  Google en-IN with a hi-IN retry). The z-ai ASR endpoint does not exist on
  this deployment (HTTP 404), so it is only a logged last resort.
- The free Edge read-aloud endpoint now rejects the old handshake (HTTP 403)
  and needs a reverse-engineered token, so it is not used.
- Time to first audio is dominated by the model: ~4 s on `model-router` for a
  short reply, of which TTS is ~90–150 ms. Set
  `AZURE_OPENAI_VOICE_DEPLOYMENT` to a fast deployment to cut this.
