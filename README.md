# Signal Foundry Studio

Signal Foundry Studio is a free, open-source OBS-style platform for screen recording, live streaming, multi-guest shows, and clip editing. The browser and Electron desktop app share the same studio engine. Run it locally or self-host it on infrastructure you control. The project is licensed under [AGPL-3.0-only](LICENSE).

[Download the desktop preview](https://github.com/ExJtac/signal-foundry/releases) · [Run the browser studio](#start-the-studio)

Keep intended source committed and pushed to the public GitHub repository.
Credentials, recordings, customer data and build output stay out of Git.
Bidlark remains a separate private product; do not copy its proprietary code or data here.

## Start the studio

Use Node.js 22.12 or newer. Install FFmpeg with H.264 encoding if you want live RTMP output, automated caption extraction, or MP4 exports.

```sh
npm ci
npm run build
npm start
```

Open [the browser studio](http://127.0.0.1:4173). Recording, scene switching, and local clip suggestions work without signing into a provider. To launch the desktop app from source, run `npm run desktop`. Run `npm run package` on macOS, Windows, or Linux to build the platform’s desktop distribution. The Linux AppImage needs FUSE 2 and the unversioned zlib library. On Ubuntu 24.04 these are provided by `libfuse2t64` and `zlib1g-dev`. Release signing, Apple notarization, and update distribution require the project owner’s identities and infrastructure.

## Record and edit

- Add screen, camera, microphone, video, image, slate, and text sources. Adjust their stacking, visibility, position, fit, color, and audio gain. The voice audio preset applies a low cut and compression.
- Stage a scene in **Preview**, then take it to **Program**. Recording and streaming use the program feed. Select cut or crossfade in **Settings**.
- Start, pause, resume, and stop recording. Add markers during the recording to find highlights later. The app saves each chunk and its timeline progress together. After an interruption, open the take in **Clips** to scrub, trim, or download the saved portion. An interrupted WebM may need remuxing for a player that expects a complete file.
- Open a take or import a video. Set in and out points, preview a vertical or square crop, adjust horizontal crop focus, queue several cuts, and export MP4s with FFmpeg.
- Import SRT or WebVTT, generate captions with a configured provider, or use show markers. **Local suggestions** use timestamps and transcript hooks. AI providers propose clips and editorial scores for review.
- To play a prerecorded show, use **Play in studio** in Clips. Play it immediately or schedule a local cue. Keep the studio open and active. To broadcast it, start the live stream before the cue. A scheduled cue does not start a destination or create a YouTube Premiere.

Use **Settings → Export project** to move scenes, source settings, and attached images and videos between browser and desktop profiles. **Import project** accepts the resulting `.signal-project` bundle and older project JSON. **Export settings JSON** saves a settings-only copy. Reconnect cameras, microphones, screen captures, and OBS sources on the destination device. Download takes separately from **Clips** to back up your recording library.

Project bundles are created locally. A bundle begins with `SFOUND01` followed by a four-byte big-endian manifest length, the UTF-8 JSON manifest, and the original media bytes in manifest order.

Browser capture depends on permissions and encoder support. Keep the studio in the foreground while recording or streaming. The live relay accepts WebM or fragmented MP4 from the browser encoder. On desktop, screen audio depends on the OS and selected capture path. The Electron desktop picker currently requests loopback audio on Windows. Select a browser tab with audio where browser screen sharing supports it.

## Game capture, plugins, and virtual camera

Open **Extensions** from a local browser or the desktop app. In OBS, enable its password-protected WebSocket server under **Tools → WebSocket Server Settings**. Enter its local port and password in Signal Foundry. The studio uses OBS WebSocket 5 to discover the input kinds installed in that OBS instance.

- Use **Capture game window** to select a game window directly. To use the Windows OBS Game Capture source, create it in Extensions or select an existing one. Set its game window in OBS, open its windowed projector from Extensions, and share that projector. Capture game audio separately if the OS does not supply it with the shared window.
- Bring an OBS source plugin into a scene by opening its windowed projector and sharing it. Install, configure, and update native plugins in OBS. The projector carries the plugin’s rendered video, including OBS filters that affect its picture.
- For OBS Virtual Camera, select **Program** in OBS Virtual Camera Settings, then start the camera in Extensions. Choose **OBS Virtual Camera** in your receiving app. Signal Foundry creates a temporary OBS Browser Source and scene. Stopping restores the original program scene when the relay is still selected and removes the inputs Signal Foundry created. Other OBS streams and recordings must be stopped before the relay can take ownership.
- On Linux, a configured v4l2loopback device can receive the program directly through FFmpeg. Set `STUDIO_V4L2_CAMERA=/dev/videoN` to the loopback device your studio user can write. Start **Linux virtual camera** in Extensions and select the device in a receiving app. Use the OBS bridge when OBS has Browser Source and Virtual Camera support.

macOS requires approval of the OBS virtual camera system extension before applications can select it. Virtual cameras carry video. Choose an audio input separately in the receiving app.

## Produce a live show

Choose **Go live**, select a streaming platform, and enter its server URL and stream key. YouTube and Twitch have editable default servers. The studio uses separate destinations for each channel, so you can send one show to up to four at once and record it locally in parallel.

| Destination | Where to get the connection details |
| --- | --- |
| YouTube | Open Live Control Room and copy the stream key. If changing the default server, use the lock icon to copy the RTMPS URL. [YouTube setup guide](https://support.google.com/youtube/answer/10364924?hl=en) |
| Kick | Open **Channel → Stream URL and Key** in your dashboard and copy both values. The Kick output caps resolution and bitrate at 1080p and 8 Mbps. [Kick setup guide](https://help.kick.com/en/articles/7066931-how-to-stream-on-kick-com) |
| Rumble | Create the livestream, then copy both values from **Get the Streamer Configuration**. [Rumble setup guide](https://rumble.support/help/how-to-setup-a-livestream) |
| Twitch | Copy your primary stream key from the Creator Dashboard. You can also choose a regional ingest server. [Twitch setup guide](https://help.twitch.tv/s/article/twitch-stream-key-faq?language=en_US) |
| Facebook Live | Choose **Streaming software** in Live Producer and copy the server URL and key. [Facebook setup guide](https://www.facebook.com/help/1534561009906955) |
| Custom RTMP | Use an RTMP or RTMPS server and key, or enter the complete publish URL and leave the key field empty. |

Add each destination before choosing **Start stream**. Watch **Show controls** for the connection status and confirm the stream preview in each platform dashboard. Use that dashboard to set the title, visibility, schedule, and any final go-live step. If one destination fails, the other outputs keep running. **End live stream** finishes all active outputs. Your studio host needs bandwidth for the sum of the outgoing streams and enough CPU for their encoders. Stream keys stay in the running session and are excluded from project files. To test locally, use an FFmpeg RTMP receiver instead of a production destination.

Open a **Green room** and send its invite. Guests join using a camera and microphone in their browser. Admit each guest, then add them to the stage. Guests receive the program feed with a mix that excludes their own audio. A room supports up to eight guests and closes when the host leaves.

Local invitations work between browsers on the same computer. For remote guests, run the browser studio behind an HTTPS reverse proxy with WebSocket forwarding for `/room-socket` and `/live-socket`. Configure STUN or TURN for the networks your guests use. TURN credentials are available to invited guests so they can connect. Use temporary TURN credentials for deployments accessible beyond your organization.

The remote server supports one owner/operator and transient guest rooms. Set these environment variables on the studio service.

| Variable | Purpose |
| --- | --- |
| `STUDIO_HOST` | Listen address. Defaults to `127.0.0.1`. |
| `STUDIO_PORT` | Listen port. Defaults to `4173`. |
| `STUDIO_PUBLIC_ORIGIN` | Public HTTPS origin, such as `https://studio.example.com`. |
| `STUDIO_ADMIN_TOKEN` | Required for a remotely reachable studio. Use a random value of at least 24 characters and enter it in Settings. |
| `STUDIO_DATA` | Directory for the audience journal and local ChatGPT connection. Defaults to `~/.signal-foundry`. |
| `STUDIO_FFMPEG` | Optional path to the FFmpeg executable. |
| `STUDIO_ICE_SERVERS` | Browser WebRTC configuration as a JSON array of ICE servers. |
| `STUDIO_WHISPER` | Optional path to the local whisper.cpp CLI. Defaults to `whisper-cli`. |
| `STUDIO_WHISPER_MODEL` | Local whisper.cpp model path. Enable this to offer local caption generation. |
| `STUDIO_ESPEAK` | Optional eSpeak NG executable path for program voice. On macOS the default is the system voice. |
| `STUDIO_DONATION_LINK` | Stripe Payment Link the host can copy from Audience. |
| `STUDIO_STRIPE_WEBHOOK_SECRET` | Signing secret for the Stripe webhook at `/api/stripe`. |
| `STUDIO_STRIPE_PAYMENT_LINK_ID` | Optional `plink_…` ID to track payments from a single donation link. |
| `STUDIO_TWITCH_WEBHOOK_SECRET` | Signing secret used by Twitch EventSub at `/api/twitch`. |

## Highlight audience support

To connect YouTube, enter a YouTube Data API OAuth access token from your project. Paste the live video link and use **Find live chat ID**, or supply the broadcast’s `liveChatId` directly. The studio follows YouTube’s paging and polling interval and retains Super Chats, Super Stickers, and regular text messages. A host can pin a message to the program feed or read it aloud. The voice goes into program audio when the host has a supported system voice. A browser voice can read locally if the studio voice is unavailable.

For donations, configure a Stripe Payment Link and send `checkout.session.completed` and `checkout.session.async_payment_succeeded` webhooks to `https://YOUR-STUDIO/api/stripe`. Use optional Payment Link text fields with keys `display_name` and `message`. The app uses a generic supporter name when the fields are omitted. The studio verifies Stripe’s signature and counts each paid Checkout session once. Manual entries are labeled Manual. The journal lives in `audience.jsonl` in the studio data directory. Export it from the Audience queue.

For Twitch Bits, register a `channel.cheer` EventSub webhook with your Twitch application, broadcaster authorization, and the `/api/twitch` HTTPS callback. Use the same secret in the subscription and in `STUDIO_TWITCH_WEBHOOK_SECRET`. The studio validates callback signatures and deduplicates delivered cheers.

The local **Stripe sandbox checkout** creates a simulated $1 donation with a sandbox API key, then confirms payment directly with Stripe on return to the studio. Sandbox entries are labeled **Test**. Use a Stripe test card with the sandbox Checkout form.

[YouTube live chat API](https://developers.google.com/youtube/data/live/reference/rest/v3/liveChatMessages) · [Stripe webhook signatures](https://docs.stripe.com/webhooks/signature) · [Twitch EventSub](https://dev.twitch.tv/docs/eventsub/handling-webhook-events/)

## Connect AI

- **Continue with ChatGPT** uses the official open-source app authorization flow for eligible ChatGPT plan requests. Desktop and local browser studio sessions use a loopback callback. Credentials are scoped to the local studio and stored in its private data directory. Sign out in Settings to clear the local connection.
- **OpenAI, Claude, and Gemini** accept a user-supplied API key and model ID. API keys stay in the running service and are cleared when it stops. Claude consumer login inside a third-party app is outside Anthropic’s permitted integration. The Claude adapter uses the Console API.
- **Ollama** can analyze transcripts using a model served on the local machine. **Local suggestions** work without a model. With FFmpeg and a local whisper.cpp model, audio stays on the studio host during caption generation. The OpenAI speech-to-text option sends extracted audio to the OpenAI API. A cloud analysis action sends the timestamped transcript to the selected provider.

[Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source) · [Anthropic authentication rules](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use) · [OpenAI speech-to-text](https://developers.openai.com/api/docs/guides/speech-to-text)

## Verification

```sh
npm run build
npm test
npx playwright install chromium
npm run test:browser
npm run test:desktop
# With Safari Develop → Allow Remote Automation enabled
safaridriver -p 47651
# Run in a second terminal with a local studio running
STUDIO_SAFARI_URL=http://127.0.0.1:4173 npm run test:safari
```

For a native Linux integration test, use a disposable OBS instance with its own WebSocket port, a writable v4l2loopback device, and a graphical session shared by OBS and Electron. Set `STUDIO_OBS_TEST_PORT`, `STUDIO_OBS_TEST_PASSWORD`, and `STUDIO_V4L2_CAMERA`, then run `node tests/native-extensions-smoke.mjs`. The test reads a program frame from the loopback device with FFmpeg and captures a rendered OBS Color Source projector.

FFmpeg enables the real media export and RTMP checks. Set `PLAYWRIGHT_CHANNEL=chrome` to use installed Chrome. Set `STUDIO_DESKTOP_BINARY` to test a packaged executable. The CI workflow builds desktop distributions on each platform. Provider API keys are supplied at runtime. The automated suite uses simulated media devices and an isolated local studio service.

## OBS reference

REA inspected the installed OBS Studio 33.0.1 macOS bundle and its arm64 `libobs` before implementation. Plist evidence `ev_538e818d0f391a23c00e2cbf5177843c30d977a0ba415e67117bfd1e1acbc724` identified the build and its camera and microphone permission declarations. Mach-O evidence `ev_c67227b716ae177462db900d5b34eed19f636ac3fc8b80c416514a78ab8d284f` and export page `ev_e5a69bcde2bcc8e8163f6648360c0ea4daf114a1ac6602de5fa0fddb5f4f841d` showed library interfaces for source loading and module encoder/output registration. The OBS WebSocket and macOS virtual camera bundle manifests were also inspected with REA. The evidence IDs are `ev_8f861ef023c4934e70ecffa3f9d6f7b78bde8b868b19001d3ce1467327db3f29` and `ev_f1671a22ee10eb473d1d2324dfea332a645d0e7bf0901e368d368a9d8de65a42`. Use the official OBS guides for published behavior. Signal Foundry uses its own UI, composition engine, and assets.

[OBS Studio source](https://github.com/obsproject/obs-studio) · [OBS recording output guide](https://obsproject.com/kb/standard-recording-output-guide)
