# SigCapSW — Web Bench Instrument for SigCap

Browser-native workbench for configuring, diagnosing, and capturing high-speed isolated voltage and current waveforms from **[SigCapHW](https://github.com/MAWoodMain/SigCapHW)** running **[SigCapFW](https://github.com/MAWoodMain/SigCapFW)** (`v0.2.0+`).

Designed to run statically on **GitHub Pages** with zero local backend required — connect over **WebSerial (USB)** for provisioning and bench use, or directly over **Wi-Fi (HTTP + Local Network Access)** for full-rate raw binary streaming up to 428 kSPS/ch.

Visual aesthetic inspired by **[T76-org/drpd](https://github.com/T76-org/drpd)**.

## Recorder timing

The overview, waveform, statistics and viewport CSV use the same stored samples. The first chunk sets the time origin. Each retained sample advances time by one sample period. Gap markers indicate reported losses, and pauses and missing samples add no time to the plot. After an interruption, treat ABS T and CSV timestamps as estimates on this sample timeline. Use the event log for wall-clock times of connection errors.

### Reading gap markers

With [SigCapFW 0.7.2](https://github.com/MAWoodMain/SigCapFW/pull/3) the viewer requests stream format 3. Red overview ticks and waveform markers identify the first retained pair after a gap. Zoom in to separate dense markers. The number on a label is the number of missing pairs immediately before that sample. Waveform CSVs containing confirmed boundaries include a final `dropped_before` column with the same count, zero elsewhere.

Older firmware can report a loss while older samples are still queued. The recorder shows **LOCATION UNKNOWN** and retains the loss total without guessing a position. A disconnect with no following payload cannot supply a final boundary.

## Features

- **Dual Transports + Built-in Demo Mode**
  - **USB WebSerial**: Native ESP32-S3 USB Serial/JTAG (`303A:1001`) without any external UART adapter; supports Wi-Fi provisioning (`api wifi b64`) and one-click handoff to Wi-Fi HTTP once an IP is assigned.
  - **Network (Wi-Fi / HTTP)**: Connects via mDNS (`sigcap-xxxx.local`) or IP using SigCapFW's CORS + Chrome Local Network Access (`Access-Control-Allow-Private-Network: true`) REST & raw binary API with end-to-end IEEE 802.3 CRC-32 verification.
  - **Direct-Connect QR / Bookmark Links**: Open `https://mawoodmain.github.io/SigCapSW/?host=sigcap-xxxx.local` (also accepts `?connect=`, `?device=`, `?unit=xxxx`, and optional `&live=1`) to auto-connect directly to a specific unit from a printed enclosure QR label.
  - **Demo Simulation**: Synthesizes 230 Vrms 50 Hz mains + non-linear SMPS current harmonics + AMC chopper spurs at 200 kSPS so the full UI can be explored with no hardware connected.
- **Instrument UI**
  - **Top Menu Bar**: `Device`, `Capture`, `Settings`, `Display`, and `Help` menus, connection status pill, and DRPD-style textured instrument headers.
  - **Hero Telemetry Strip**: Large tabular-nums summary readouts for **Voltage**, **Current**, and **Real Power** (with DC, peak, VA, PF, frequency, and ADC mV/µVrms noise sublines) alongside live status clusters (capture rate/mode/skew, USB/IRM power source, die temperature, ADS8681W AVDD alarm health, Wi-Fi IP, CRC-32, and NVS calibration status).
  - **Real-Time Dual-Axis Waveform & FFT Graph**: High-DPI canvas with peak-preserving min/max envelope rendering, Time / FFT / Split views, LIVE continuous sweep and SINGLE shot, AC/DC coupling, Engineering units vs ADC mV view, mouse-wheel zoom, drag pan, crosshair readout, and CSV export.
  - **Device Configuration Dialogs**: Wi-Fi scan/provision/TX-power/SoftAP, ADS8681W range selection & register/alarm viewer + test patterns, NVS zero/span/manual calibration, full hardware self-test (`T1–T11`), reboot, and raw USB console.
  - **Themes**: Dark (default), Light, High-Contrast, and Colorblind-safe palettes.

## UDP telemetry

Connect over USB or Wi-Fi and open **Settings → UDP Telemetry**. Check or clear **Broadcast power and energy over Wi-Fi**, then choose **Save to device**. Opening the dialog pauses live acquisition. Closing it resumes the previous live session.

SigCapFW 0.7.0 enables broadcasting by default unless the device already has a saved preference. The device sends one-second summaries over UDP port 49321. Anyone on the local network can receive the unencrypted readings. To opt out before joining a network, configure the device over USB. Demo mode simulates the setting without sending packets.

## Local Development

```bash
npm install
npm test
npm run dev
```

Build production bundle:

```bash
npm run build
npm run preview
```

## GitHub Pages Deployment

The included workflow (`.github/workflows/deploy.yml`) runs unit tests, builds with `base: './'`, and deploys `dist/` to GitHub Pages on every push to `main`. In repository **Settings → Pages**, set **Source** to **GitHub Actions**.
