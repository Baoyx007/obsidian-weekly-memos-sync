# Weekly Memos Sync

Automatically create ISO weekly notes (`YYYY-Www.md`) and sync self-hosted [Memos](https://github.com/usememos/memos) into a single weekly hub—complete with local attachment downloads, configurable image sizing, voice note transcription, and X/Twitter & webpage link previews.

## Why Weekly Notes?

Syncing Memos into daily notes often creates dozens of sparse, auto-generated files. **Weekly Memos Sync** aggregates an entire week's quick thoughts, screenshots, voice notes, and shared links into one weekly note (`<PeriodicRoot>/YYYY/Weekly/YYYY-Www.md`) so reviewing and searching your week stays clean and high-signal.

## Features

- **Weekly-first workflow**: Automatically creates and optionally opens the current ISO weekly note on startup without blocking on network requests.
- **Modern & legacy Memos API support**: Works with Memos v0.24+ (`/api/memos`) as well as legacy `/api/v1/memos` and `/api/v1/memo`, with idempotent `^memos-<id>` block-ID deduplication.
- **Local attachment & media sync**: Downloads images, audio (`.oga`, `.ogg`, `.opus`, `.m4a`, `.mp3`, `.wav`), video, and files to your vault's attachment folder (respects `./attachments` relative paths), with configurable image display width (`![[image|300]]`).
- **Voice note transcription (optional)**: Sends synced audio memos to any OpenAI-compatible `/audio/transcriptions` endpoint (such as Groq `whisper-large-v3-turbo`, OpenAI `whisper-1`, SiliconFlow `SenseVoiceSmall`, or a self-hosted Faster-Whisper server) and places the transcript directly on the memo line above the audio player.
- **X / Twitter & webpage link previews (optional)**: Expands `x.com` / `twitter.com` status links into clean indented quotes (author, excerpt, media count, quoted tweet) via FxTwitter / Twitter oEmbed, and upgrades bare webpage URLs into `[Page Title](url)` with a brief summary.
- **Sync last week command**: Includes a command to catch late Sunday memos after a week rollover.

## Commands

- **Weekly Memos Sync: Sync this week's Memos**
- **Weekly Memos Sync: Sync last week's Memos**
- **Weekly Memos Sync: Open current weekly note**

## Installation

### From Community Plugins (once approved)
1. Open **Settings → Community plugins → Browse**.
2. Search for **Weekly Memos Sync** and click **Install** and **Enable**.

### Manual / BRAT
1. Install via [BRAT](https://github.com/TfTHacker/obsidian42-brat) using `Baoyx007/obsidian-weekly-memos-sync`, or download `main.js` and `manifest.json` from the latest GitHub Release into `<vault>/.obsidian/plugins/weekly-memos-sync/`.
2. Enable **Weekly Memos Sync** in **Settings → Community plugins**.

## Network & Privacy Disclosure

All network features are optional and user-configured:
- **Memos server**: Connects only to the Memos API URL you configure in settings to fetch memos and download attachments.
- **X / Twitter link previews** (toggleable): When enabled and a memo contains an X/Twitter status URL, fetches public tweet metadata from `https://api.fxtwitter.com` (fallback `https://publish.twitter.com/oembed`).
- **Webpage previews** (toggleable): When enabled and a memo contains a public HTTP/HTTPS URL, fetches HTML `<title>` and meta description (private/LAN IPs are skipped).
- **Audio transcription** (disabled by default): Only sends audio files to the transcription API endpoint you explicitly configure and enable.

## Development

```bash
npm install
npm run build
```

## License

MIT
