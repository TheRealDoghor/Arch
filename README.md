# Arch Launcher

An Electron Minecraft: Java Edition launcher for Windows, macOS and Linux.

- Microsoft sign-in (via msmc) and offline accounts
- Version picker: releases, snapshots, "latest" shortcuts
- Fabric (any version Fabric supports) and Forge (1.13+)
- Multiple profiles, each with its own game folder, RAM and JVM args
- Automatic Java download (Adoptium Temurin, matched to each Minecraft version)

## Run
Requires Node.js 20+.

    npm install
    npm start

## Build an installer
    npm run dist

Output goes to `dist/` (NSIS on Windows, DMG on macOS, AppImage on Linux). Build on the OS you are targeting.

## Where files go
Electron's userData folder, under `BlockForge/` (kept from the old name so your data stays): `shared/` (versions, libraries, assets), `instances/<profile>/` (saves, mods, options), `java/`, `config.json`.
Mods go in `instances/<profile>/mods`. Use "Open game folder" on the Play tab.

## Notes
- Microsoft login uses msmc's default Azure app. For a public release, register your own Azure app.
- Offline accounts only work in singleplayer and offline-mode servers.
- Forge below 1.13 is not supported.

## Host World

The **Host World** tab runs a real Minecraft server on your computer (Vanilla or Fabric profiles).
Pick game mode, difficulty, port and more, accept the Minecraft EULA, press **Start world**, and share the address shown.
Friends on the same Wi-Fi use the network address. Over the internet you must forward the port on your router (or use a tunnel service).
Server files live in `BlockForge/servers/<profile>/` inside the launcher's data folder.
