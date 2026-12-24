# Kick-off prompts

One prompt per follow-up team. Each is meant for a fresh session on this repository with no other context: paste the file as the first message.

| Prompt | Builds | Folder it owns | Needs |
| --- | --- | --- | --- |
| [`browser.md`](browser.md) | JavaScript SDK, `<contrail-button>`, Chrome and Firefox extensions | `sdk/js/`, `apps/extension/` | Linux |
| [`android.md`](android.md) | Phone, tablet, Google TV and Fire TV | `apps/android/` | Linux with the Android SDK |
| [`apple.md`](apple.md) | iPhone, iPad, Mac and Apple TV | `apps/apple/` | A Mac with Xcode |
| [`desktop.md`](desktop.md) | Windows and Linux desktop | `apps/desktop/` | Linux and Windows |
| [`relay-cloudflare.md`](relay-cloudflare.md) | The hosted relay and the contrail.sh site | `relay/cloudflare/`, `site/` | A Cloudflare account |
| [`interop.md`](interop.md) | AirPlay and Google Cast backends | `interop/` | Linux, real devices to test |
| [`roku.md`](roku.md) | The Roku receiver | `apps/roku/` | A Roku in developer mode |

All of them can run at the same time. `browser.md` is the best one to start with: it turns the web sender's client into the public SDK, and it needs nothing but Linux.

## Rules for every team

They are repeated in short in each prompt.

- `spec/` and `core/` belong to everyone and change only through a pull request of their own, with the conformance suite passing. Never change them in the same branch as an app. If the protocol is wrong or missing something, say so in that pull request and keep working around it until it is merged.
- An app that passes the conformance suite may ship. One that does not may not.
- Log decisions in `docs/DECISIONS.md`, one line of reasoning each.
- Say only what you ran. List the rest as untested, with how to check it.
