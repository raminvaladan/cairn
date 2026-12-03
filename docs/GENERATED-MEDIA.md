# Generated media

| Transport | Inline output |
| --- | --- |
| OpenRouter-compatible Chat Completions | When explicitly selected for the conversation, models advertising both text and image output use the chat image modality. Model discovery, tool probes, and automatic model selection do not request image generation. Cairn reads structured base64 PNG, JPEG, or WebP results from the assistant's images array. Models served exclusively by the separate Images API require a different integration. |
| OpenAI Chat Completions | Text output and vision input. |
| Anthropic Messages | Text output in the current adapter. |
| Compatible chat video extension | A structured videos array containing a video_url data URI with MP4 or WebM bytes can be rendered. The extension is fixture-backed, with no integrated video-generation provider. |
| OpenRouter Videos | Separate asynchronous generation API. Cairn's chat transport does not submit or poll these jobs. |

Cairn validates incoming media headers and base64, accepts up to four items per completed attempt, and caps each base64 payload at eight million characters. It stores accepted bytes in the local content-addressed backup store. Session replay refers to those bytes by hash and MIME type, and retrieval requires the session's event log to name the hash. Missing local bytes show an unavailable state. This store currently has no garbage collector. Deleting a session removes its accessible references, and generated blobs follow the same disk retention as tool screenshots. Playback uses the codecs included in the running Electron build.

Assistant text and its links keep the standard rendering path. Media URI fields containing network locations are ignored. Media bytes are not sent back in the conversation or stored inline in the event log.

Provider references: [OpenRouter Chat Completions](https://openrouter.ai/docs/api/api-reference/chat/create-a-chat-completion), [OpenRouter Images](https://openrouter.ai/docs/guides/overview/multimodal/image-generation), [OpenRouter Videos](https://openrouter.ai/docs/api/api-reference/video-generation/create-videos), and [OpenAI Images and vision](https://developers.openai.com/api/docs/guides/images-vision?api-mode=chat).
