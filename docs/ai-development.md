# Kora as a platform gateway client

The single shared gateway belongs to [aws-foundation](https://github.com/tesserix/aws-foundation)
in platform account `916521377677`, Mumbai `ap-south-1`. Neither development
nor production product stacks should deploy a gateway, own provider credentials
or change its capacity. The gateway runs one task at idle and scales to six. A single idle task does not provide redundancy.

## Cloud routing

Production uses `https://agentgateway.tesserix.app` for all cloud model requests.
The API exchanges its own machine identity for gateway access. The app never
receives machine credentials. In development, leave `AI_ENABLED=false` unless an
approved gateway is configured. Startup fails if AI is enabled without one.
There is no direct provider fallback. Offline recognition and playback run locally.

The Mumbai gateway routes structured calls to Vertex in `asia-south1`. The
`vertex-chat` alias uses Gemini 3.5 Flash-Lite and can retry once on selected
server errors with `vertex-flash` (Flash). Policy and quota denials do not
trigger that retry. Speech synthesis uses the existing **global** Vertex
endpoint for Gemini 3.8 Flash TTS and Flash-Lite TTS. This route does not
guarantee Mumbai residency. The gateway can prefer Lite via
`ROAMIE_SPEECH_TIER=economy`. Bedrock speech is not enabled.

## Live hands-free transcription

Select two supported languages and enable live hands-free transcription with
both speakers’ permission. The native app opens a WebSocket to
`wss://agentgateway.tesserix.app/v1/roamie/live` after detecting speech.
The gateway checks the customer bearer token and quota with the production
API before streaming to Amazon Transcribe in Mumbai. It rechecks on each
subsequent turn. Audio is 16 kHz mono PCM in 100 ms frames. Drafts are for
display only. A missing final, timeout or low confidence falls back to the
recording through the usual API. Voice preparation can overlap verification.
Playback waits for approval and uses complete segments.

## Audit and cost

Open **Kora-Mumbai** in CloudWatch in the platform account. To inspect one
turn, select `/ecs/agentgateway-mumbai` in Logs Insights and replace the
placeholder with its opaque trace ID. A trace ID is correlation metadata,
never proof of identity. Each request has its own request ID.

```
fields @timestamp, traceId, requestId, operation, model, attempt, status, durationMs, inputTokens, outputTokens, billableSeconds, estimatedUsd
| filter actor = "roamie-api-production" and traceId = "REPLACE_WITH_UUID"
| sort @timestamp asc
```

Count speech synthesis costs from `gateway_usage` attempts only. The parent
speech request is a summary. Missing token usage or unknown rates mean
unpriced activity. Recognition estimates use a 15 second minimum per stream.
Compare estimates against provider billing before changing defaults. They
exclude infrastructure, discounts and credits. Keep tokens, prompts, audio,
transcripts and customer identifiers out of diagnostic output.

## Device check

Use a consenting test account and synthetic phrases. Check partial text,
speaker changes, verified playback, background cancellation, and fallback
with a slow connection. Compare end-of-speech to first audible playback for
short and long turns with streaming enabled and disabled. A successful
gateway request alone does not measure this latency.

## Shutdown

The 23:00 Melbourne shutdown and 23:30 retry are intended for the public foundation
workflow. Keep the existing local schedule until foundation trust and status checks
pass. Stop only Kora's development API, Media and ReminderWorker. The platform
gateway, shared network and databases remain available to other clients.
