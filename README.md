# Virtual Weather Sensors

[![npm version](https://img.shields.io/npm/v/signalk-virtual-weather-sensors.svg)](https://www.npmjs.com/package/signalk-virtual-weather-sensors)
[![npm downloads](https://img.shields.io/npm/dm/signalk-virtual-weather-sensors.svg)](https://www.npmjs.com/package/signalk-virtual-weather-sensors)
[![CI](https://github.com/NearlCrews/signalk-virtual-weather-sensors/actions/workflows/ci.yml/badge.svg)](https://github.com/NearlCrews/signalk-virtual-weather-sensors/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D20.18-brightgreen.svg)](https://nodejs.org)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-FFDD00?logo=buymeacoffee&logoColor=black)](https://www.buymeacoffee.com/nearlcrews)

A virtual weather station for [Signal K](https://signalk.org): it fetches current conditions at the vessel's position from keyless [Open-Meteo](https://open-meteo.com), keyless [Met.no](https://api.met.no/), or optional key-gated [AccuWeather](https://developer.accuweather.com/) (or blends them together), and publishes 30+ environment deltas, severe-weather notifications, and a Signal K v2 Weather API forecast provider.

> The weather data and notifications are advisory. They are not certified for safety-of-life decisions: always cross-check official forecasts and warnings against your primary instruments.

## What's new in 1.16.0

- See each provider's observation age, latency, failures and contribution to the last merge.
- Compare model values with fresh onboard NMEA readings and see three-hour pressure changes from Open-Meteo or Met.no in single-source mode.
- Enable visual warnings for falling pressure, sea conditions and instrument differences. Every new limit defaults to zero (off).
- Estimate AccuWeather use from the current polling interval and recent changes in location. Forecasts, key tests and retries use extra calls.

[Read the 1.16.0 release notes](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/CHANGELOG.md#v1160).

## Features

- **30+ weather data points.** Temperatures, wind, pressure, humidity, UV, visibility, cloud cover, pressure tendency, precipitation type, visibility obstruction, and plain-language condition summaries.
- **Spec-compliant Signal K paths.** Canonical Signal K 1.8.2 leaves under `environment.outside.*` and `environment.wind.*`, plus provider extensions and derived values under `environment.weather.*` and optional sea-state data under `environment.water.*` and `environment.current`.
- **Multi-provider and merge mode.** Run Open-Meteo (default, keyless), Met.no (keyless), or AccuWeather (optional key), or blend available providers into a synthetic `vws-merged` source.
- **Signal K v2 Weather API provider.** Serves hourly and daily forecasts, current observations, and region-aware severe-weather warnings (NWS for US waters and territories, Met.no MetAlerts for Norwegian waters) so dashboards such as [Binnacle](https://github.com/NearlCrews/signalk-binnacle) can display forecasts.
- **Synthetic apparent wind.** Calculated from ground-referenced true wind and vessel motion on a producer-namespaced branch, so it never displaces a masthead anemometer.
- **Opt-in severe-weather notifications.** Off by default, covering wind, visibility, heat, cold, and severe-condition transitions with actionable context capped for chartplotter alerts.
- **Per-provider `$source` provenance.** Every delta identifies its source (`open-meteo`, `met-no`, `accuweather`, `vws-merged`, or `open-meteo-marine`), letting physical sensors win via Signal K source priorities.
- **Accessible configuration panel.** Live status dashboard, inline AccuWeather key test, concealed key field with Show and Hide controls, unsaved-change tracking, and `Match Admin`, `Match device`, Light, Dark, and Night themes.

## Screenshots

![Virtual Weather Sensors inside the current Signal K Admin plugin configuration screen](assets/screenshots/00-admin-hero.png)

| Status dashboard | Notification toggles | Night-red theme |
| --- | --- | --- |
| ![The config panel status card, with the weather source, cadence, and notification sections below it](assets/screenshots/config-panel-status.png) | ![The severe-weather notification toggles, opt-in and off by default](assets/screenshots/config-panel-notifications.png) | ![The night-red helm theme, designed to preserve night vision](assets/screenshots/config-panel-night.png) |

## Requirements

- [Signal K server](https://github.com/SignalK/signalk-server) 2.x. The Weather API forecast provider requires `@signalk/server-api` 2.24 or newer; on older 2.x servers the plugin runs and skips provider registration.
- Node.js 20.18 or newer.
- A GPS position published on `navigation.position` (timestamp younger than 30 minutes).
- No API key for Open-Meteo or Met.no. An [AccuWeather](https://developer.accuweather.com/) key is optional and only required if AccuWeather is selected or included in merge mode.
- The custom configuration panel requires Signal K admin UI 2.27.0 or newer (Signal K 2.24 shows "Error loading component" with no fallback form) and a browser with native CSS `@scope`: Chromium or Edge 118+, Firefox 146+, or Safari 17.4+.

## Installation

Install from the Signal K admin UI under **Apps and Plugins, then Store**, or from npm:

```bash
cd ~/.signalk
npm install signalk-virtual-weather-sensors
```

For source builds and local linking, see the [development guide](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/docs/DEVELOPMENT.md).

## Quick start

1. Open **Server, then Plugin Config** in the Signal K admin UI and select **Virtual Weather Sensors**.
2. Leave **Provider** set to **Open-Meteo** for keyless operation, or switch to **Met.no** or **AccuWeather** (adding an API key).
3. Optionally enable **Emit sea state** for coastal and offshore wave, swell, sea temperature, and current data.
4. Enable **Severe-weather notifications** if you want hazard band alerts under `notifications.environment.*`.
5. Save and enable the plugin; weather deltas appear as soon as a fresh `navigation.position` is available.

See the [Signal K paths guide](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/docs/signal-k-paths.md) for the complete path, PGN, notification, and Weather API field reference.

## Configuration

| Setting | Description | Default | Range |
| --- | --- | --- | --- |
| Provider | Open-Meteo (keyless), Met.no (keyless), or AccuWeather (requires key, adds RealFeel, pressure tendency, precipitation type, and cloud ceiling). Sets primary priority and forecast source in merge mode. | Open-Meteo | Open-Meteo, Met.no, or AccuWeather |
| Provider mode | Single source, or blend available providers into `vws-merged`. | Single source | Single or Merge |
| API key | Required when single mode selects AccuWeather; enables AccuWeather in merge mode. Concealed by default with Show and Hide controls. | none | n/a |
| Open-Meteo base URL | Optional custom endpoint for self-hosted or paid Open-Meteo plans. | none | n/a |
| Emit sea state | Adds keyless Open-Meteo Marine data on `environment.water.*` and `environment.current` (coastal and offshore only). | off | boolean |
| Weather update frequency | Minutes between fetches. Under AccuWeather, each fetch uses one call plus one location lookup per day stationary (up to 49/day at 30 min) or per new 1 km cell underway (up to 96/day). | 30 | 1 to 60 |
| Broadcast Interval | Seconds between cached delta re-emissions for NMEA 2000 listeners (retains the original observation timestamp). | 5 | 1 to 60 |
| Daily API call quota | Rolling 24-hour cap on AccuWeather calls whenever it participates. Set to 0 to disable. Open-Meteo and Met.no are uncapped. | 50 | 0 to 1000 |
| Severe-weather notifications | Master toggle plus per-category sub-toggles (wind, visibility, heat, cold, and severe conditions). | master off, sub-toggles on | boolean |
| Optional visual warnings | Set thresholds in **Severe-weather notifications** for pressure fall, waves, swell, short periods and instrument comparisons. | off | 0 disables each limit |

Theme selection uses `Match Admin` (follows an explicit host theme, otherwise Light) or `Match device` (follows OS preference), plus direct Light, Dark, and Night choices.

## Outputs and integrations

- **Emitted paths:** canonical `environment.outside.*` and `environment.wind.*` leaves, producer-namespaced `environment.weather.*` extensions (plus a one-shot `meta` delta on start), and optional `environment.water.*` and `environment.current` marine layers.
- **NMEA 2000 bridging:** this plugin emits Signal K deltas only. Pair it with [`signalk-nmea2000-emitter-cannon`](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon) to bridge PGNs 130306 (wind), 130312 and 130316 (temperatures), 130313 (humidity), 130314 (pressure), and alert PGNs 126983 and 126985.
- **Weather API provider:** serves `GET /signalk/v2/api/weather/forecasts/point`, `/forecasts/daily`, `/observations`, and `/warnings`, advertising `weather` under `/signalk/v2/features`. AccuWeather calls share the rolling 24-hour quota; warnings are keyless.
- **Notifications:** opt-in transitions under `notifications.environment.*` emit `normal` on exit, with actionable messages capped at 80 characters.
- **Troubleshooting:** status banners flag invalid keys (HTTP 401), AccuWeather quota limits, stale observations, and missing GPS fixes. See the [troubleshooting guide](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/docs/troubleshooting.md) for banner-by-banner fixes.

## Documentation

- [Signal K paths, PGNs, and notifications](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/docs/signal-k-paths.md)
- [Troubleshooting](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/docs/troubleshooting.md)
- [Development guide](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/docs/DEVELOPMENT.md)
- [Changelog](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/CHANGELOG.md)
- [Contributing](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/.github/CONTRIBUTING.md)
- [Security policy](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/.github/SECURITY.md)

## License

Apache-2.0: see the [license](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/LICENSE) for the full text. Bundled panel dependency attributions are listed in [third-party notices](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/THIRD_PARTY_NOTICES.md). The software is provided "AS IS", without warranty of any kind. Treat weather data and notifications as advisory, and always carry independent means of forecasting and navigation.

## Support

Written and maintained by [Nearl Crews](https://github.com/NearlCrews). Thanks to the [Signal K Project](https://signalk.org/), [Open-Meteo](https://open-meteo.com/), [Met.no](https://api.met.no/), and [AccuWeather](https://developer.accuweather.com/). Pairs well with [`signalk-nmea2000-emitter-cannon`](https://github.com/NearlCrews/signalk-nmea2000-emitter-cannon) and [`signalk-binnacle`](https://github.com/NearlCrews/signalk-binnacle).

Find this plugin useful? You can support its continued development by [buying me a coffee](https://www.buymeacoffee.com/nearlcrews).

- [Report a bug](https://github.com/NearlCrews/signalk-virtual-weather-sensors/issues/new?template=bug_report.yml)
- [Request a feature](https://github.com/NearlCrews/signalk-virtual-weather-sensors/issues/new?template=feature_request.yml)
- [Security issues](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/.github/SECURITY.md)
