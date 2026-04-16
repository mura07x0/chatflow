# Privacy Policy — ChatFlow

**Last updated:** April 16, 2026

ChatFlow ("the Extension") is a browser extension that optimizes your AI chat experience on ChatGPT, Claude, Gemini, and Grok. This privacy policy explains how we handle your data.

## Data Collection

**ChatFlow does not collect, transmit, or store any personal data on external servers.** The extension operates entirely on your local device.

## What Data Is Stored Locally

The following data is stored exclusively in your browser's local storage (`chrome.storage.local` and `localStorage`):

- **License key and activation status** — to manage Pro/Free tier access
- **Daily usage counter** — to enforce free-tier rate limits
- **Saved prompts** — user-created prompt templates
- **Pinned facts** — user-pinned message snippets
- **Extension preferences** — user settings and configuration

This data never leaves your browser and is not accessible to ChatFlow developers or any third party.

## Data Transmission

ChatFlow does **not**:

- Send any data to external servers
- Use analytics or tracking services
- Collect browsing history or user activity
- Access or store chat message content beyond the current browser session
- Share any information with third parties

## Chat Content Access

ChatFlow reads chat messages on supported platforms (ChatGPT, Claude, Gemini, Grok) solely to provide its features:

- **Token counting** — counts tokens in the current conversation
- **Chat export** — builds export files (DOCX, TXT, MD, CSV, XLSX) locally
- **Chat search** — searches messages within the current page
- **Pinned facts** — allows pinning specific messages for reference

All processing happens entirely in your browser. Chat content is never copied, stored persistently, or transmitted anywhere.

## Permissions

| Permission | Purpose |
|-----------|---------|
| `storage` | Store license, prompts, and preferences locally |
| `contextMenus` | Right-click "Save to Prompt Library" menu |
| `scripting` | Inject content scripts on supported AI chat sites |
| `downloads` | Save exported chat files to your device |
| `tabs` | Communicate between popup and content scripts |
| `alarms` | Schedule periodic license and usage counter resets |
| Host permissions | Run content scripts on supported AI chat platforms |

## Third-Party Services

ChatFlow connects to `api.lemonsqueezy.com` solely for license key validation. No personal data, chat content, or browsing activity is sent — only the license key string for verification.

## Children's Privacy

ChatFlow does not knowingly collect any data from children under 13 years of age.

## Changes to This Policy

We may update this privacy policy from time to time. Changes will be posted on this page with an updated revision date.

## Contact

If you have questions about this privacy policy, please open an issue at:
https://github.com/mura07x0/chatflow/issues
