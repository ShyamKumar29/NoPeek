# NoPeek

**A ₹400 sensor and an AI agent that find the hidden camera filming you, prove it with evidence that can't be edited, and get you to the police. Not the warden who may have planted it.**

Built for **K! Hacks 4.0** · CEG Tech Forum, Anna University, Chennai
Track: **Women Empowerment × Agentic AI** (with a real hardware component)

> [!IMPORTANT]
> **This is a prototype, not the finished product.**
> It was built for the idea-submission round to show how NoPeek works and how it feels to use. The detection math, lens scan and evidence signing are real code, but **the WiFi traffic is simulated**: no ESP32 sensor is connected yet, and no messages are actually sent. The full system (real ESP32 sniffer, laptop detection engine, live agent) will be built during the 24-hour hackathon. See [What's real and what's simulated](#whats-real-and-whats-simulated).

![NoPeek landing page: "find the camera that's watching you", with a radar showing one device reacting to you](docs/screenshots/hero.png)

---

## Contents

- [The problem](#the-problem)
- [What NoPeek does](#what-nopeek-does)
- [Screenshots](#screenshots)
- [How detection works](#how-detection-works)
- [Try the prototype](#try-the-prototype)
- [What's real and what's simulated](#whats-real-and-whats-simulated)
- [Honest coverage](#honest-coverage)
- [Architecture](#architecture)
- [Project structure](#project-structure)
- [Run it locally](#run-it-locally)
- [Deploy](#deploy)
- [Tests](#tests)
- [Hackathon-day plan](#hackathon-day-plan)
- [Ethics, privacy and legal](#ethics-privacy-and-legal)
- [Roadmap](#roadmap)
- [Sources](#sources)

---

## The problem

Hidden cameras keep turning up in women's hostels and PGs in India:

- **Hosur / Krishnagiri, Tamil Nadu (Nov 2025):** a camera was found in a bathroom of a hostel housing over 6,000 women workers. Over 2,000 protested.
- **TISS Guwahati (Feb 2026):** a camera was found in a girls' hostel bathroom.
- **Hyderabad and Chennai:** in both cases the people running the hostel were among those detained or arrested.

That last point matters: **an app that "alerts the warden" can alert the culprit.**

Women also have no reliable way to check a room. A UCL study (SOUPS) of 19 commercial detectors found the typical detector **failed 59% of the time**, and a USENIX Security 2023 survey called commercial detectors and apps "all but defective."

Research systems (SnoopDog, Lumos, DeWiCam, SCamF) *can* find hidden WiFi cameras accurately by analysing traffic, but they need the WiFi radio in monitor mode, which ordinary phones don't allow without root. So the method never reached ordinary users.

**NoPeek's answer:** a cheap ESP32 radio that *does* support promiscuous mode, paired with the user's own phone.

---

## What NoPeek does

| Layer | Catches | How |
|---|---|---|
| **1. WiFi reaction test** | Cameras and phones streaming over WiFi | Finds the one device whose traffic rises and falls with *your* random movement or flashlight pattern |
| **2. Lens scan** | Any camera with a line of sight, including offline (SD-card) and 4G ones | Phone flash + camera detect the glint of a lens reflecting light straight back |
| **3. AI agent** | What happens next | Keeps you safe, builds a signed evidence pack, drafts the police complaint, alerts only the people you choose |

Two products are planned:

- **NoPeek Scan:** a pocket ESP32 sensor plus a phone web app. Check a room in about a minute.
- **NoPeek Guard:** fixed corridor sensors plus bathroom-door sensors for 24/7 hostel monitoring.

---

## Screenshots

> All screenshots are from this prototype running on **simulated sensor data**.

### A scan in progress

The phone (left) tells you when to wave. The panel (right) shows what's happening underneath: the current step, per-device upload from the sensor, and the raw serial log. The camera's line (coral) jumps during your "wave" windows (shaded); nothing else does.

![Scan in progress: phone says "wave!", side panel shows per-device traffic and the ESP32 serial log](docs/screenshots/demo-scan.png)

### The phone app, step by step

<table>
  <tr>
    <td align="center" width="33%"><img src="docs/screenshots/phone-home.png" width="250" alt="Home screen with a big 'check this room' button"><br><sub><b>1 · Start</b><br>one tap, about a minute</sub></td>
    <td align="center" width="33%"><img src="docs/screenshots/phone-test.png" width="250" alt="Wave round with countdown ring and live match chart"><br><sub><b>2 · Random challenge</b><br>wave on a beat only you know</sub></td>
    <td align="center" width="33%"><img src="docs/screenshots/phone-results.png" width="250" alt="Results: one device marked camera likely with match scores"><br><sub><b>3 · Results</b><br>scores, delay and odds for every device</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/phone-find.png" width="250" alt="Hotter/colder room map showing HOT near the shelf"><br><sub><b>4 · Hotter / colder</b><br>walk until the signal peaks</sub></td>
    <td align="center"><img src="docs/screenshots/phone-lens.png" width="250" alt="Lens scan ringing the glint inside a phone charger"><br><sub><b>5 · Lens scan</b><br>the flash finds the lens glint</sub></td>
    <td align="center"><img src="docs/screenshots/phone-agent.png" width="250" alt="Agent chat: safety first, then evidence"><br><sub><b>6 · The agent</b><br>safety first, then paperwork</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/phone-evidence.png" width="250" alt="Evidence pack hash chain broken after tampering"><br><sub><b>7 · Signed evidence</b><br>tamper with one record and the chain breaks</sub></td>
    <td align="center"><img src="docs/screenshots/phone-complaint.png" width="250" alt="Police complaint draft filled in"><br><sub><b>8 · Complaint draft</b><br>ready to copy, check and file</sub></td>
    <td align="center"><img src="docs/screenshots/mobile-hero.png" width="250" alt="Landing page on a phone"><br><sub><b>On a phone</b><br>the whole site is responsive</sub></td>
  </tr>
</table>

### The rest of the site

**How it knows:** three detection layers and the six filters that leave only the camera.

![How it works section](docs/screenshots/how.png)

**Honest coverage:** what we catch and what we don't.

![Honest coverage table](docs/screenshots/coverage.png)

**NoPeek Guard (hostel mode):** the bathroom door is the trigger. Close it three times and the device that spikes every time raises an alert.

![Hostel mode demo with door-matched alert](docs/screenshots/guard.png)

---

## How detection works

### We don't look for traffic. We look for traffic that reacts to you.

1. **The sensor listens.** In promiscuous mode the ESP32 hears every WiFi frame on the channel. Content stays encrypted; we only read headers: sender MAC, frame size, direction, signal strength.
2. **Self-check.** Your phone uploads a known on/off burst. The device whose traffic matches is tagged "you" and ignored.
3. **Random challenge.** The app generates a random still/move pattern. You wave on that beat (or the phone flashes it). Video compression sends what *changed* in the image, so a camera that can see you spikes on that beat, about 1–3 seconds late. No other device follows a pattern only you know.
4. **Scoring.** For every device: best Pearson correlation over 0–3 s of lag, then a 300-shuffle significance test. A device is "camera likely" when r ≥ 0.6 and p < 0.01 in 2 rounds with the same delay (a third round breaks ties).
5. **Video-shape check.** Live video has a keyframe rhythm and streams continuously; file uploads are flat. This separates "uploading" from "watching".
6. **Hotter / colder.** The sensor locks onto the suspect and reads its signal strength 10 times a second, smoothed, so you can walk towards it.
7. **Lens scan.** Flash-on frame minus flash-off frame: a tiny, round, bright spot that only exists with the flash is a lens.
8. **Evidence.** Every record is SHA-256 hashed into the next (a hash chain) and the final hash is signed on the device with Ed25519. Changing one byte anywhere breaks the chain.

### Confidence levels

| Level | Meaning |
|---|---|
| 🔴 Camera confirmed | Reacted to you, loudest in your room, and the lens was found |
| 🟠 Camera likely | Reacted to you in 2 rounds with a consistent delay |
| 🟡 Check this | Looks like video but didn't react. It may be pointed away, so do a lens scan |
| ⚪ Normal | Router, uploads, idle phones: not watching you |

---

## Try the prototype

Open the site and scroll to **"go on, scan the room."** The phone on the left is the app; the panel on the right shows what the sensor and engine are doing at each step.

1. Tap **check this room**. Keep **autopilot** on, or turn it off and shake your phone / wiggle your cursor during "wave!".
2. Watch one device's line follow your pattern in the live chart.
3. Open the result, answer the video-call question, then drag **you** around the room map until it says **HOT**.
4. In the lens scan, sweep the light over the shelf until the glint is ringed, then confirm.
5. The agent builds the evidence pack. Press **try tampering**, then **verify**, to see the chain break.

Also on the page: the hostel-mode demo (close the bathroom door three times), the honest coverage table, and the comparison with existing detectors.

---

## What's real and what's simulated

| Part | In this prototype |
|---|---|
| Detection engine (random challenge, lag search, correlation, significance test, video-shape, 2-of-3 rounds, decision flow) | ✅ **Real code** in `js/engine.js`, the same logic planned for the laptop engine |
| WiFi traffic from the ESP32 | ⚠️ **Simulated** by `RoomSim`: one hidden camera, your phone, a laptop uploading, a video device that doesn't react, a router and a roommate's phone |
| Your movement | ✅ Real: phone accelerometer or cursor speed (when autopilot is off) |
| Lens-scan detector | ✅ Real. Runs on a drawn demo scene by default; **use my camera** runs it on your live camera |
| Evidence pack | ✅ Real SHA-256 hash chain + Ed25519 signature (ECDSA P-256 fallback) via WebCrypto; downloadable `evidence.json` |
| Hotter / colder signal strength | ⚠️ Simulated from your position on the room map |
| AI agent | ⚠️ Scripted offline templates (complaint draft, contacts, emergency numbers). No LLM call yet |
| Alerts | ⚠️ **Not sent.** The send step only shows a confirmation |
| Hostel mode (NoPeek Guard) | ⚠️ Visual demo only |

Detection thresholds are starting values tuned on the simulator. They will be re-measured on real cameras (20+ trials) before any accuracy number is quoted. **We do not claim the research papers' accuracy figures as our own.**

---

## Honest coverage

No detector is 100%, and we never claim it.

| Camera type | WiFi test | Lens scan | Caught? |
|---|---|---|---|
| WiFi spy cam streaming live | ✅ | ✅ | Yes, high confidence |
| Phone streaming over WiFi | ✅ | ✅ | Yes |
| Motion-triggered camera | ✅ (easier) | ✅ | Yes |
| SD-card camera (offline) | ❌ | ✅ | Usually |
| Phone on 4G / 5G | ❌ | ✅ | Usually |
| 5 GHz WiFi camera | ESP32-C5 needed | ✅ | With the right chip |
| Saves video and uploads every few minutes | Weak hint only | ✅ | Partly |
| Expert padding the stream to a fixed rate | ❌ | ✅ | Lens scan only |
| Wired camera | ❌ | ✅ | Lens scan only |

The lens scan is the safety net: any camera that can film you has a lens pointed at you.

---

## Architecture

Target system for the hackathon:

```
┌──────────────────────┐   USB serial (921600 baud)   ┌─────────────────────────────┐
│  ESP32 sniffer(s)    │ ───────────────────────────▶ │  Laptop: detection engine   │
│  - promiscuous mode  │   per-device totals / 100 ms │  (Python, FastAPI)          │
│  - channel hop/lock  │ ◀─────────────────────────── │  - time series + scoring    │
│  - per-MAC table     │   commands (SCAN, LOCK, ...) │  - evidence signer          │
└──────────────────────┘                              │  - AI agent + tools         │
                                                      └─────────────────────────────┘
┌──────────────────────┐   WebSocket over HTTPS                    │
│  Phone web app       │ ◀─────────────────────────────────────────┘
│  guided tests, live  │
│  graphs, hot/cold,   │
│  lens scan, agent    │
└──────────────────────┘
```

**This prototype** runs everything in the browser: `RoomSim` stands in for the ESP32 and the engine runs in JavaScript.

### Tech stack

| Part | Prototype | Hackathon build |
|---|---|---|
| Sensor | Simulated | ESP32 (ESP-IDF / Arduino), promiscuous mode, listen-only |
| Engine | JavaScript (`js/engine.js`) | Python, NumPy/SciPy, pyserial, FastAPI, WebSockets |
| App | HTML, CSS, vanilla JS, Canvas | Same app, fed by the engine |
| Lens scan | Canvas frame analysis | Same, plus optional IR LED ring |
| Evidence | WebCrypto (SHA-256, Ed25519) | Python `hashlib` + `cryptography`, PDF via ReportLab |
| Agent | Offline templates | LLM with tool calling, templates as offline fallback |

---

## Project structure

```
.
├── index.html            # landing page + embedded phone app
├── docs/screenshots/     # README images
├── css/style.css         # design system, layout, animations
├── js/
│   ├── engine.js         # detection math + RoomSim (simulated ESP32 feed)
│   ├── app.js            # phone app flow: scan → results → find → lens → agent
│   ├── lens.js           # glint detector, demo scene, live camera
│   ├── evidence.js       # hash chain, signing, verification
│   └── site.js           # landing-page interactions + hostel-mode demo
└── tests/engine.test.js  # end-to-end scan on the simulator
```

No build step, no dependencies. Fonts load from Google Fonts.

---

## Run it locally

Any static file server works. With Python:

```
python -m http.server 5173
```

Then open http://localhost:5173.

The camera, motion sensors and signing need a secure context. `localhost` counts as secure on a laptop. On a phone you need HTTPS, so use a deployed link.

---

## Deploy

It's a static site, so any static host works:

- **GitHub Pages:** repo → Settings → Pages → deploy from branch `main`, folder `/ (root)`.
- **Netlify:** drag the folder onto https://app.netlify.com/drop.
- **Vercel:** import the repo; no build settings needed.

---

## Tests

```
node tests/engine.test.js
```

Runs full scans on the simulator with several seeds and checks that only the camera is flagged "camera likely", the unreactive video device is "check this", and everything else is normal. Over 300 simulated scans during tuning, the camera was missed once and no other device was flagged. These are **simulator** numbers, not real-world accuracy.

---

## Hackathon-day plan

1. Flash the ESP32 sniffer: per-MAC byte counts every 100 ms over serial, channel scan and lock.
2. Port the engine to Python and stream bins to the app over WebSocket. In the app, the only change is replacing `sim.step()` in `tick()` (`js/app.js`) with the live feed.
3. Replace simulated RSSI with the sensor's real signal strength for hotter/colder.
4. Connect the agent to an LLM with tool calling, keeping the templates as an offline fallback.
5. Add PDF export to the evidence pack.
6. Run 20+ trials with real cameras and record detection rate, false alarms and time to detect.

---

## Ethics, privacy and legal

- **Listen-only.** NoPeek never transmits, jams or disconnects anyone. It reads frame headers, never content.
- **Nothing is sent without the user's confirmation.** The agent never alerts the warden automatically.
- **Evidence handling.** The agent tells users not to touch or unplug the device; police handle seizure.
- **Hostel mode privacy.** Process on the node, keep only aggregate counts, store device IDs only when flagged (DPDP Act 2023).
- **Legal references are drafts.** BNS Section 77 (voyeurism), IT Act Section 66E (privacy), and Bharatiya Sakshya Adhiniyam Section 63 (electronic evidence) are to be confirmed with police or a lawyer. The complaint the agent writes is a draft, not legal advice.
- **Prior work.** The traffic-correlation method is published research. We cite it as validation, not as our invention. Our contribution is the no-root hardware, the lens-scan safety net, signed evidence, and an agent built for India's hostels.

---

## Roadmap

1. Move the engine onto the phone; ESP32 ↔ phone over Bluetooth LE.
2. ESP32-C5 for 2.4 + 5 GHz in one sensor.
3. Pocket PCB with battery and IR LED ring.
4. On-device trained model for lens detection.
5. Tamil, Hindi and other languages in the agent.
6. Partnerships with police women's safety cells, colleges and employer hostels.
7. Independent accuracy study with a university lab.

---

## Sources

- UCL News: spy device detectors fail users most reliant on them (SOUPS, 19 detectors): https://www.ucl.ac.uk/news/2026/aug/spy-device-detectors-fail-users-most-reliant-them
- Ceccio et al., USENIX Security 2023: https://www.usenix.org/system/files/usenixsecurity23-ceccio.pdf
- Hosur / Krishnagiri hostel incident (Nov 2025): https://newsable.asianetnews.com/india/tamil-nadu-shocker-spy-camera-found-in-tata-electronics-women-hostel-bathroom-articleshow-e6y5goh
- TISS Guwahati (Feb 2026): https://www.devdiscourse.com/article/law-order/3820082-privacy-breach-hidden-camera-scandal-at-tiss-guwahati
- SnoopDog (USENIX Security 2021), Lumos (USENIX Security 2022), DeWiCam (AsiaCCS 2018), SCamF (ACSAC 2022)
- Espressif ESP-IDF documentation: Wi-Fi promiscuous (sniffer) mode

---

**Team NoPeek** · K! Hacks 4.0

If you ever find a hidden camera: **112** (emergency) · **181** (women helpline).
