# Epic Games Playtime

A userscript that displays Epic-reported PC game playtime on the Epic Games account page, without installing the Epic Games Launcher.

## Installation

1. Install [Tampermonkey](https://www.tampermonkey.net/).
2. [Install Epic Games Playtime](https://raw.githubusercontent.com/jonathan-geva/epic-games-playtime/main/epic-playtime.user.js).
3. Sign into your [Epic Games account](https://www.epicgames.com/account/personal).
4. Click **Epic playtime** → **Show playtime**.

## Features

- Dedicated Fortnite playtime display and sortable game table.
- Automatic authorization with a manual fallback.
- No external dependencies, telemetry or persistent token storage.
- Requests are sent to Epic's own services.

## Limitations and privacy

This unofficial project uses Epic's undocumented launcher API. It reports launcher playtime rather than time spent in matches. The API may change, some game names may not resolve, and console or mobile playtime may not be included. Live authenticated browser testing has not yet been completed. Never share your authorization code or access token.

## API references

- [egs-api-rs](https://github.com/AchetaGames/egs-api-rs)
- [Trophy-Locker provider documentation](https://github.com/Adam-Dickinson/Trophy-Locker/blob/main/docs/PROVIDERS.md)

Not affiliated with Epic Games.
