# Virtual Weather Sensors

[![npm version](https://img.shields.io/npm/v/signalk-virtual-weather-sensors.svg)](https://www.npmjs.com/package/signalk-virtual-weather-sensors)
[![npm downloads](https://img.shields.io/npm/dm/signalk-virtual-weather-sensors.svg)](https://www.npmjs.com/package/signalk-virtual-weather-sensors)
[![CI](https://github.com/NearlCrews/signalk-virtual-weather-sensors/actions/workflows/ci.yml/badge.svg)](https://github.com/NearlCrews/signalk-virtual-weather-sensors/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D20.18-brightgreen.svg)](https://nodejs.org)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-FFDD00?logo=buymeacoffee&logoColor=black)](https://www.buymeacoffee.com/nearlcrews)

Bring current conditions and forecasts for your boat's position into
[Signal K](https://signalk.org/). Use Open-Meteo or Met.no without a key,
or add AccuWeather with your own API key.

> Treat weather data and notifications as advisory. Check official forecasts
> and warnings, compare readings with your instruments, and keep independent
> means of navigation.

## What's new in 1.16.0

- **Check provider health.** See observation age, response time, failures,
  and how each source contributed to a merged reading.
- **Compare with onboard instruments.** View differences between weather
  models and fresh NMEA readings.
- **Choose visual warnings.** Set limits for falling pressure, waves,
  swell, or instrument differences. The new warnings start disabled.
- **Estimate AccuWeather usage.** Check how the update interval and vessel
  movement affect API calls.

[Release notes for 1.16.0](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/CHANGELOG.md#v1160) · [Full changelog](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/CHANGELOG.md)

## Features

- Publish wind, temperature, humidity, pressure, and other conditions
  from one provider or blend several sources.
- Add coastal and offshore waves, swell, sea temperature, and currents.
- Display hourly and daily forecasts through the Signal K Weather API.
- Identify the source of each reading so you can prioritize onboard sensors.

## Screenshots

| Status | Notifications | Night |
| :---: | :---: | :---: |
| ![Provider and observation status](assets/screenshots/config-panel-status.png) | ![Controls for severe weather alerts](assets/screenshots/config-panel-notifications.png) | ![Weather settings in the night theme](assets/screenshots/config-panel-night.png) |

## Requirements

- Signal K server 2.x, Node.js 20.18+, internet access, and a
  `navigation.position` update less than 30 minutes old.
- Signal K admin UI 2.27.0+ for the panel. Use Chromium or Edge 124+,
  Firefox 146+, or Safari 17.5+.
- The forecast provider requires `@signalk/server-api` 2.24 or newer.

## Installation

In the Signal K admin UI, open the **App Store**, search for **Virtual Weather Sensors**,
and install the plugin. Restart Signal K if prompted.

To install with npm, run these commands and restart Signal K.

```bash
cd ~/.signalk
npm install signalk-virtual-weather-sensors
```

## Quick start

1. In the Signal K plugin settings, enable **Virtual Weather Sensors**.
2. Keep **Open-Meteo** selected for a first run without a key.
   Enable **Emit sea state** if you need marine conditions.
3. Save and check the dashboard for a recent observation. Look for
   `environment.outside` and `environment.wind` in the Data Browser.
4. To receive alerts, enable **Severe-weather notifications** and review
   the individual thresholds.

## Documentation

- [Settings, output paths, and notifications](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/docs/signal-k-paths.md)
- [Example configurations](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/examples/README.md)
- [Troubleshooting](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/docs/troubleshooting.md)
- [Development](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/docs/DEVELOPMENT.md)

## License

[Apache-2.0](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/LICENSE) · [Third-party notices](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/THIRD_PARTY_NOTICES.md)

## Support

[Report a bug](https://github.com/NearlCrews/signalk-virtual-weather-sensors/issues/new?template=bug_report.yml) · [Request a feature](https://github.com/NearlCrews/signalk-virtual-weather-sensors/issues/new?template=feature_request.yml) · [Security policy](https://github.com/NearlCrews/signalk-virtual-weather-sensors/blob/main/.github/SECURITY.md)

Weather data from [Open-Meteo](https://open-meteo.com/), [Met.no](https://api.met.no/), and [AccuWeather](https://developer.accuweather.com/).
