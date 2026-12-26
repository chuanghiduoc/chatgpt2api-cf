# Android ADB no-email account bench — notes

Reverse-engineering notes from the ChatGPT Android app (`com.openai.chatgpt`, `1.2026.349`,
build `2634921`) on a rooted LDPlayer `emulator-5554` (1600x900). Everything here was observed
against the live app/API; these are bench notes for future gateway work, not yet wired into the
anonymous gateway.

## 1. Auto-create a no-email account

Tool: `scripts/adb-signup.mjs` (Node 24 + ADB; target rooted 1600x900 emulator, default LDPlayer path).

```bash
node scripts/adb-signup.mjs --out account.json
node scripts/adb-signup.mjs --name "Auto User India" --age 30 --json
```

Flow implemented:
1. `pm clear com.openai.chatgpt` to generate a fresh device UUID + account.
2. Launch app and wait for the welcome screen (`uiautomator dump`; detects and dismisses stray
   Google account chooser dialogs).
3. Tap `Đăng ký không cần email` (or `Tiếp tục với tư cách khách` on older welcome variants).
   The no-email button is A/B-gated per fresh install/device UUID; the script clears and retries
   up to 4 times when the variant only offers Google/login.
4. Onboarding `Hãy cho chúng tôi biết về bạn` / `Bước cuối cùng: Xác nhận độ tuổi của bạn`:
   fill name + age, tap primary button. `uiautomator dump` cannot reach idle while the
   EditText cursor blinks, so the script waits for the dark primary button via raw
   `screencap` pixels and fills by layout coordinates.
5. Polls `shared_prefs/com.auth0.authentication.storage.xml` for the Auth0 session.
6. Reads device UUID (`files/datastore/global_device_uuid.json`) and calls:
   `GET /backend-api/me`, `POST /backend-api/conversation/init`,
   `GET /backend-api/models?iim=false&supports_model_picker_upgrade_presets=true`,
   `GET /backend-api/accounts/check/v4-2023-04-27` — printing account, plan, limits,
   models and saving tokens to `--out`.

Observed signup call:
- `POST https://auth.openai.com/api/first_party_authorize/next`
  body `{"origin_page_type":"about_you","data":{"name":"...","birthday":"YYYY-MM-DD"}}`
  (age `25` became birthday `2000-12-27`).
- Response `token_response.access_token`; then
  `POST /backend-api/accounts/switch-workspace-token`.
- `auth_provider: "device_key"`, `email: null`, plan `free`, country `VN`.
- `oai-android-play-integrity-token-failed: service -8` was present and signup still succeeded.
- Name validation: ASCII letters + spaces, at least two words; digits (e.g. `Auto Script 01`)
  trigger `Hmm, có vẻ không đúng. Thử lại nhé?`.

Caveats: `pm clear` wipes the current app login/session; auth files contain bearer/refresh tokens
(keep `--out` private); A/B retry makes the script take 30–120s; `--keep-data` only works if the app
is already at the welcome screen.

## 2. Logged-in auth / API

Tokens live in `shared_prefs/com.auth0.authentication.storage.xml`:
`*.workspace_tokens` (JSON per workspace), `*.com.auth0.access_token`,
`*.com.auth0.refresh_token`, `*.com.auth0.id_token`. Access token lifetime ~10 days, `DPoP` type.

Direct calls from a PC with `Authorization: DPoP <access_token>` + `oai-device-id`,
`oai-client-type: android`, `oai-package-name: com.openai.chatgpt`, `oai-client-session`,
`x-openai-target-path` worked for read/file endpoints **without a fresh `dpop` proof**:
`/backend-api/me`, `/models`, `/conversation/init`, `/files`, `/files/process_upload_stream`.
`POST /backend-api/f/conversation` requires the app-signed `dpop` proof; replaying a captured
proof returned HTTP 500 `Hmm...something seems to have gone wrong.` The app sends fresh DPoP
proofs (`htm/htu/iat/jti/ath`) per request.

Account examples created by the flow:
- `Dev Test` — `user-OwysmtZ5nnuZXXRGgPLutpU1`, email null, free.
- `Auto Probe` — `user-uKQe7GleWorCePuNOtksipgM`, email null, free.
- `Auto User India` — `user-80xryqoQ5wvNVdHCz2lfDLUU`, email null, free.

## 3. Free-plan logged-in limits (`/backend-api/conversation/init`)

| feature | remaining | reset |
|---|---:|---|
| `image_gen` | 25 | next day |
| `file_upload` | 15 | next day (decrements per image-bearing message, not only upload; max 512 MB/file) |
| `paste_text_to_file` | 3 | next day |
| `deep_research` | 5 | ~4 weeks |
| `reason` | 50 | ~5 hours from first use |

`blocked_features: []` for logged-in free (guest had `image_gen` and `deep_research` blocked).

## 4. Logged-in feature matrix

- **Models** (`/backend-api/models`, 13 slugs): picker exposes `gpt-6` (Instant, `max_tokens 34834`,
  `reasoning_type: auto`) and `gpt-6-t-mini` (Thinking mini, `max_tokens 262144`, `reasoning_type:
  reasoning`); also `gpt-5.6-terra-wm`, `gpt-5.6-luna-wm`, `gpt-5-6-mini`, `gpt-5-6-t-mini`,
  `research`, `gpt-6-mini`, `gpt-6-t-mini-mini`, two alpha-gate slugs. Tools add
  `image_gen_tool_enabled` (+ `sites` on some).
- **System hints** (`/backend-api/system_hints?exclude_logo=true&plugins=true`, 7 entries):
  `picture_v2` (Tạo ảnh, `allow_in_temporary_chat:false`), `sketch` (false), `reason`
  (Suy nghĩ, true), `plugin:connector_openai_deep_research` (false), `search` (true),
  `tatertot` (true), `plugin:connector_...` Sites (true).
- **Image generation**: works in regular chat only; temp chat refuses (`I can't generate images in
  this temporary chat...`). Request is authenticated `/backend-api/f/conversation`; model auto
  invokes tool `ImageGenToolTemporal` (`tool_invoked:true`, `turn_use_case:image gen`). Result is a
  `role: tool`, `content_type: multimodal_text` message with `image_asset_pointer`
  (`sediment://file_...`, e.g. `file_000000009f3c9211add73cf1fb259f59`), downloaded via
  `GET /backend-api/files/download/<file_id>?conversation_id=...&message_id=...` then estuary
  content endpoint. One generation decremented `image_gen` 25→24.
- **Image/file upload + vision**: `POST /backend-api/files` (`file_name`, `file_size`,
  `use_case: multimodal`, `store_in_library:false`, `entry_surface:chat_composer`,
  `supports_direct_azure_multipart:false`) → `PUT <upload_url>` with
  `x-ms-blob-type: BlockBlob`, `x-ms-version: 2020-04-08` → `POST
  /backend-api/files/process_upload_stream`. Conversation message becomes `content_type:
  multimodal_text` with `image_asset_pointer` part + `attachment_mime_types`. Worked in
  unpersonalized temp chat (`gpt-6`, `turn_use_case: multimodal`, `did_prompt_contain_image:true`,
  answer `Red` for a red PNG). Android Photo Picker did not index LDPlayer `/sdcard/Pictures`;
  Files picker from `/data/media/0/Download` worked; app converts to webp.
- **Reasoning**: plus menu `Suy nghĩ kỹ hơn`; model `gpt-6-t-mini` works authenticated; `reason`
  quota decrements per turn.
- **Voice mode**: login required; voice picker calls `GET /backend-api/settings/voices?voice_mode=
  wingman`, saves voice with `PATCH /backend-api/settings/account_user_setting?feature=voice_name
  &value=ember`, asks `RECORD_AUDIO`, then opens call UI and `POST /realtime/wm?dcid=0`
  (WebRTC/SDP). Full audio conversation was not verified (capture environment blocked UDP).
- **Read aloud (TTS)**: speaker icon exists logged-in but fails locally with ExoPlayer
  `IllegalArgumentException: Must be authenticated`, no network request captured; unresolved.
- **Deep research**: hint exists (`allow_in_temporary_chat:false`), quota 5/month; not executed
  in a regular chat during this pass.

## 5. Temporary chat (unpersonalized)

Toggle in temp-chat header; after login the default can be `Cá nhân hóa` — choose
`Không cá nhân hóa` to disable personalization. Request flags observed:
`history_and_training_disabled: true`, `temporary_chat_requests_personalization: false`,
`force_disable_features: ["personalization"]`. No history is saved; image generation and deep
research are unavailable in this mode; text/vision/reasoning/search work.

## 6. Context / output limits (logged-in, unpersonalized temp chat)

Authenticated requests were driven through the app's signed `/backend-api/f/conversation` path
(mitmproxy rewrote the message body for `PROBE_TRIGGER` triggers) so the app supplied valid DPoP
proofs. Prompts used a needle at the start + repeated filler + question at the end.

| Path | Accepted | Rejected | Error shape |
|---|---:|---:|---|
| `auto`/`gpt-6`, no image | 122,900 chars (needle recalled) | 122,950 chars | HTTP 413 JSON `message_length_exceeds_limit` |
| `gpt-6-t-mini`, no image | 524,000 chars | 524,500 chars | HTTP 413 JSON `message_length_exceeds_limit` |
| `auto` + image | 139,000 chars (also 122.95k, 130k, 132k) | 143,360 chars (also 145k, 150k, 200k, 300k) | HTTP 200 + SSE error event `{"error_code":"input_too_large","error_reason":"last_user_message"}` |

Notes:
- With an image, a long message can return HTTP 200 and then an SSE error event instead of HTTP 413;
  the gateway must handle both and map to a clean `400 context_length_exceeded` (`messages`).
- The image path threshold is higher than text-only (~139k vs ~122.9k chars) and each successful
  image-bearing message consumes `file_upload` quota (reusing the same asset pointer still counts).
- `gpt-6-t-mini` advertises `max_tokens: 262144`, but single-message input was capped around 512 KiB
  chars empirically.
- No `max_tokens` field is sent by the Android client; output is model/server-bounded. A `1..5000`
  number-generation prompt produced all 5000 numbers (23,909 chars wrapped in
  `<escape>...</escape>`) over ~86s without truncation (`gpt-6`, `finish` stop metadata absent from
  the simplified capture).

## 7. Follow-ups for chatgpt2api-cf

1. Account/session layer for no-email device_key accounts (token/refresh/account/device/plan/limits).
2. DPoP signing for authenticated conversation requests (or keep the app as a signed bridge).
3. Map logged-in features/limits: image generation (`ImageGenToolTemporal`, 25/day, regular chat
   only), file upload/vision (15/day, 512 MB), `gpt-6-t-mini` + reason quota (50/5h), deep research
   (5/month), voice realtime endpoint.
4. Enforce/normalize limits and error shapes (`message_length_exceeds_limit`, `input_too_large`).
5. Investigate TTS `Must be authenticated` failure and full voice audio path separately.
