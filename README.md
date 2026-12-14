<div align="center">

<img src="docs/assets/banner.svg" alt="Last One Standing: voxel battle royale" width="100%">

<p>
  <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/Three.js-WebGL2-000000?style=for-the-badge&logo=threedotjs&logoColor=white" alt="Three.js">
  <img src="https://img.shields.io/badge/Rapier3D-physics-FF6B6B?style=for-the-badge" alt="Rapier3D">
  <img src="https://img.shields.io/badge/Vite-8-646CFF?style=for-the-badge&logo=vite&logoColor=white" alt="Vite">
  <img src="https://img.shields.io/badge/Node.js-ws-5FA04E?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js">
  <img src="https://img.shields.io/badge/Vitest-14_passing-6BCB77?style=for-the-badge&logo=vitest&logoColor=white" alt="Vitest">
</p>

<h3>Drop from the sky. Loot a blocky island. Outlast the storm. Be the last one standing.</h3>

<p>
  <a href="#-see-it-in-action"><b>Gameplay</b></a> ·
  <a href="#-quick-start"><b>Quick start</b></a> ·
  <a href="#%EF%B8%8F-screenshots"><b>Screenshots</b></a> ·
  <a href="#%EF%B8%8F-controls"><b>Controls</b></a> ·
  <a href="#-features"><b>Features</b></a> ·
  <a href="#%EF%B8%8F-architecture"><b>Architecture</b></a> ·
  <a href="#-testing"><b>Testing</b></a>
</p>

<img src="docs/assets/stats.svg" alt="24 players, 2 km island, 30 Hz server, 11 weapons, 6 vehicles, 7 storm stages" width="100%">

</div>

**Last One Standing** is a browser battle royale RPG with a voxel look. Up to 24 players, humans and bots, glide
onto a procedurally generated 2 km island, loot weapons, armour and vehicles, level up match-only traits and fight
while a purple storm wall closes in. Play solo against bots right in the browser, or host an online match for friends.

Everything you see is procedural: the pixel texture atlas, the characters, weapons, vehicles and every sound are
generated in code. There are no image or audio assets in the game itself.

<img src="docs/assets/divider.svg" width="100%" alt="">

## 🎬 See it in action

All clips below are real matches recorded in a browser, not mock-ups.

<table>
  <tr>
    <td width="50%" align="center"><img src="docs/media/glide.gif" alt="Glider drop" width="100%"><br><b>🪂 Glider drop</b><br><sub>Every match starts in the sky. Steer the glider with W A S D and pick your landing.</sub></td>
    <td width="50%" align="center"><img src="docs/media/combat.gif" alt="Combat" width="100%"><br><b>🔫 Gunfights</b><br><sub>Projectile ballistics with drop, drag and wind, hit markers and headshots.</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/media/vehicle.gif" alt="Driving a sedan" width="100%"><br><b>🚗 Vehicles</b><br><sub>Rapier-powered cars, bikes, a boat and a helicopter, with fuel and hull damage.</sub></td>
    <td align="center"><img src="docs/media/storm.gif" alt="Storm wall" width="100%"><br><b>🌪️ The storm</b><br><sub>Seven shrinking stages. Outside the zone the world turns purple and hurts.</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/media/daynight.gif" alt="Day to night time-lapse" width="100%"><br><b>🌅 Day and night</b><br><sub>A full sun cycle with sunset, stars and darkness (time-lapse).</sub></td>
    <td align="center"><img src="docs/media/spectate.gif" alt="Spectator camera" width="100%"><br><b>👀 Spectating</b><br><sub>After you are eliminated, follow the survivors or fly a free camera.</sub></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><img src="docs/media/explore.gif" alt="Exploring in third person" width="70%"><br><b>🌲 Explore in first or third person</b><br><sub>Press V at any time to switch the camera.</sub></td>
  </tr>
</table>

<img src="docs/assets/divider.svg" width="100%" alt="">

## 🚀 Quick start

> [!TIP]
> You need **Node.js 22** (or 20.19 and newer). On a Mac: `brew install node`, or use the installer from [nodejs.org](https://nodejs.org).

```bash
git clone https://github.com/pxn-ai/last-one-standing.git
cd last-one-standing
npm install
npm run dev
```

Open **http://localhost:5173** in Chrome, Edge, Firefox or Safari and click the page to capture the mouse.

`npm run dev` starts both the game server (port `8787`) and the Vite dev client. From the main menu:

| Mode | How it works |
|------|--------------|
| 🤖 **Play solo** | A full match against bots, simulated inside your browser. No server needed. Choose the bot count and *Quick match* (faster storm) or *Full match*. |
| 🌐 **Play online** | Connects to `ws://localhost:8787` (change it in the menu). Friends on your network join with your computer's IP address, for example `ws://192.168.1.20:8787`. The first player in the lobby is the host and presses **Start match**; empty places are filled with bots. |

### Other commands

```bash
npm run build                    # typecheck all packages and build the client into client/dist
npm test                         # unit tests + a headless bot match played to a winner
npm run dev:server -- --fast     # server with a faster storm and day cycle
npm run preview                  # preview the production client build
PORT=9000 npm start -w server    # production server; also serves client/dist if you built it
```

<img src="docs/assets/divider.svg" width="100%" alt="">

## 🖼️ Screenshots

### Menus and interface

<table>
  <tr>
    <td width="50%"><img src="docs/media/ui-main-menu.jpg" alt="Main menu" width="100%"><p align="center"><b>Main menu</b> · name, solo setup, online server and the full controls list</p></td>
    <td width="50%"><img src="docs/media/ui-lobby.jpg" alt="Online lobby" width="100%"><p align="center"><b>Online lobby</b> · host controls, add or remove bots, start the match</p></td>
  </tr>
  <tr>
    <td><img src="docs/media/ui-hud.jpg" alt="In-game HUD" width="100%"><p align="center"><b>HUD</b> · compass, minimap, storm timer, traits, health, armour, ammo and hotbar</p></td>
    <td><img src="docs/media/ui-inventory.jpg" alt="Inventory" width="100%"><p align="center"><b>Inventory</b> · drag and drop, weight limit, attachments and nearby loot</p></td>
  </tr>
  <tr>
    <td><img src="docs/media/ui-map.jpg" alt="Map" width="100%"><p align="center"><b>Map</b> · biomes, named places, current and next safe zone, markers</p></td>
    <td><img src="docs/media/ui-spectator.jpg" alt="Spectator view" width="100%"><p align="center"><b>Spectator</b> · kill feed and follow-cam after elimination</p></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><img src="docs/media/ui-results.jpg" alt="Results screen" width="70%"><p align="center"><b>Results</b> · placement, kills, damage, headshots, survival time and distance for everyone, with instant rematch</p></td>
  </tr>
</table>

### The world

<table>
  <tr>
    <td width="50%"><img src="docs/media/play-vista.jpg" alt="Mountain vista" width="100%"><p align="center"><b>Alpine Ridge</b> · view over the pine forest at midday</p></td>
    <td width="50%"><img src="docs/media/play-night.jpg" alt="Night" width="100%"><p align="center"><b>Night</b> · stars come out and the storm glows on the horizon</p></td>
  </tr>
  <tr>
    <td><img src="docs/media/play-rain.jpg" alt="Rain" width="100%"><p align="center"><b>Rain</b> · lowers visibility and makes roads slippery</p></td>
    <td><img src="docs/media/play-fog.jpg" alt="Fog" width="100%"><p align="center"><b>Fog</b> · heavy fog changes how fights play out</p></td>
  </tr>
  <tr>
    <td><img src="docs/media/play-city-drive.jpg" alt="Driving in the city" width="100%"><p align="center"><b>Voxel Metropolis</b> · high-rises, streets and parked cars</p></td>
    <td><img src="docs/media/play-storm.jpg" alt="Inside the storm" width="100%"><p align="center"><b>Storm</b> · caught outside the safe zone in the city</p></td>
  </tr>
  <tr>
    <td><img src="docs/media/play-glide.jpg" alt="Glider" width="100%"><p align="center"><b>Drop-in</b> · gliding over the canyon towards the forest</p></td>
    <td><img src="docs/media/play-forest.jpg" alt="Pine forest" width="100%"><p align="center"><b>Pine Forest</b> · third-person view with an airdrop on the way</p></td>
  </tr>
</table>

<img src="docs/assets/divider.svg" width="100%" alt="">

## ⌨️ Controls

<table>
<tr><td valign="top" width="50%">

| Key | Action |
|-----|--------|
| `Mouse` | Look |
| `Left click` | Fire, melee or throw |
| `Right click` | Aim (scopes zoom) |
| `W` `A` `S` `D` | Move (momentum based) |
| `Space` | Jump; open the glider while falling |
| `Shift` | Sprint (uses stamina) |
| `C` | Crouch (toggle; or hold `Ctrl`) |
| `E` | Interact: loot, open crates, enter vehicles |
| `F` / `X` | Leave vehicle / switch seat |
| `R` | Reload |

</td><td valign="top" width="50%">

| Key | Action |
|-----|--------|
| `1` to `5` | Pick a hotbar slot |
| `Tab` or `I` | Inventory |
| `M` | Map (click to place a marker) |
| `V` | First / third person |
| `H` / `Q` | Bandage or medkit / adrenaline |
| `G` / `B` | Repair or refuel / barricade |
| `L` | Flashlight |
| `F3` | Network stats |
| `F8` | Autopilot (a bot plays for you) |
| `Esc` | Pause and settings |

</td></tr>
</table>

- **Hotbar slots:** primary, secondary, sidearm, melee, throwable.
- **In vehicles:** `W` `S` throttle and brake, `A` `D` steer, `Space` handbrake. In the helicopter `Space` climbs and `C` descends.
- **While spectating:** left and right click cycle through players, `Space` switches to a free camera (`W` `A` `S` `D`, `Space`, `Shift`).

<img src="docs/assets/divider.svg" width="100%" alt="">

## ✨ Features

### 🔁 Match flow

```mermaid
flowchart LR
    A[🏠 Lobby<br/>humans + bots] --> B[⏱️ Countdown]
    B --> C[🪂 Glider drop]
    C --> D[🎒 Loot and fight]
    D --> E{🌪️ Storm<br/>7 stages}
    E -->|still alive| D
    E -->|eliminated| F[👀 Spectate]
    D -->|last one alive| G[🏆 Results]
    F --> G
    G -->|instant rematch| A
```

- **Lobby** with matchmaking, bot fill and a host who starts the match.
- **Glider drop** from the sky onto any part of the island.
- **Storm wall**: a purple voxel curtain that shrinks in seven stages, each one hitting harder (1 to 22 damage per second).
- **Eliminations** burst into blocks and leave a lootable crate with everything the player carried.
- **Spectator** follow-cam and free-cam, then a **post-match stats screen** with instant rematch.

### 🗺️ The island

A deterministic 2048 × 2048 m island generated from a seed, in 16 × 128 × 16 chunks that are generated and
greedy-meshed in Web Workers, streamed around the camera and frustum culled. Foliage is instanced.

| Biome or place | What you find there |
|----------------|---------------------|
| 🏙️ Voxel Metropolis | High-rises you can enter, streets, a metro line and lots of parked cars |
| ⚓ Industrial Port | Container yard, a dock with a crane, and speedboats |
| ✈️ Airfield | Runway, hangar and a helicopter |
| 🪖 Military Base | AI faction guards, a helipad and high-tier loot |
| 🔐 Underground Vault | A stash under the base, reached by a stair shaft |
| 🌲 Pine Forest and 🌾 Meadows | Villages, cabins and farmland |
| 🏔️ Alpine Ridge and Snow Peaks | Long sight lines for snipers |
| 🏜️ Arid Canyon | Red rock with ramps up the cliffs |
| 🌊 Rivers, coastline and the Coastal Archipelago | Swimming, buoyancy and the speedboat |

Watchtowers and roads connect it all.

### 🎒 Loot

<details open>
<summary><b>Weapons</b> (9 guns and 2 melee weapons)</summary>

| Weapon | Class | Calibre | Damage | Fire rate | Magazine | Rarity |
|--------|-------|---------|-------:|----------:|---------:|--------|
| M9 Pistol | Pistol | 9mm | 26 | 420 rpm | 15 | ⚪ Common |
| UMP-9 | SMG | 9mm | 22 | 720 rpm | 30 | 🟢 Uncommon |
| Ranger AR | Assault rifle | 5.56 | 31 | 700 rpm | 30 | 🔵 Rare |
| Bulldog AK | Assault rifle | 7.62 | 38 | 600 rpm | 30 | 🔵 Rare |
| Breacher 12 | Shotgun | 12 gauge | 9 × 12 | 75 rpm | 6 | 🟢 Uncommon |
| Marksman SKS | DMR | 7.62 | 50 | 300 rpm | 10 | 🟣 Epic |
| Longbow .308 | Sniper | .308 | 88 | 45 rpm | 5 | 🟣 Epic |
| Thunder .50 | Sniper | .50 BMG | 125 | 40 rpm | 5 | 🟠 Legendary |
| RPV Launcher | Rocket launcher | Rocket | Explosive | 30 rpm | 1 | 🟠 Legendary |
| Machete | Melee | | 42 | | | ⚪ Common |
| Fire Axe | Melee | | 58 | | | 🟢 Uncommon |

</details>

<details>
<summary><b>Attachments, armour and gear</b></summary>

- **11 attachments**: red dot, 2x, 4x ACOG and 8x sniper scopes, suppressor, compensator, shotgun choke,
  vertical and angled grips, extended and quickdraw magazines.
- **Armour in 3 tiers**: vests (Police, Plate Carrier, Military), helmets (Moto, Combat, Spetsnaz) and
  backpacks (Daypack, Assault Pack, Expedition Pack) that raise how much you can carry.
- **Healing**: bandages, medkits and adrenaline.
- **Throwables**: frag grenade, smoke grenade, flashbang and molotov cocktail.
- **Tools**: repair wrench, jerry can and a barricade kit.
- **Weight based inventory**: carrying more than your limit slows you down.

</details>

### 🚗 Vehicles

| Vehicle | Where | Seats | Top speed | Hull | Fuel |
|---------|-------|:-----:|----------:|-----:|-----:|
| 🏍️ Dirt Bike | Land | 2 | 115 km/h | 300 | 12 L |
| 🚙 City Sedan | Land | 4 | 151 km/h | 900 | 50 L |
| 🛻 4x4 Off-Roader | Land | 4 | 130 km/h | 1400 | 80 L |
| 🚓 Armored Utility Vehicle | Land | 4 | 94 km/h | 4000 | 120 L |
| 🚤 Speedboat | Water | 4 | 108 km/h | 700 | 60 L |
| 🚁 Scout Helicopter | Air | 4 | 198 km/h | 900 | 90 L |

Vehicles burn fuel, take hull damage, can be repaired with the wrench and refuelled with a jerry can.
Passengers in some seats can shoot.

### 🧬 RPG traits

Traits start at level 1 every match and level up by doing the thing.

| Trait | Levels up by | What it improves |
|-------|--------------|------------------|
| 🏃 Stamina | Running | Sprint for longer |
| 🎯 Weapon Handling | Shooting | Tighter spread and faster reloads |
| 🔧 Engineering / Repair | Driving and repairing | Faster, stronger repairs and refuelling |
| 💉 Field Medicine | Healing | Faster, stronger healing |
| 🤫 Stealth | Sneaking | Quieter footsteps |

### 🌦️ World events

- **Airdrops** with red smoke beacons and high-tier loot.
- **AI faction guards** at strongholds such as the Military Base and the Vault.
- **Armoured convoy** patrolling the roads.
- **Weather** that shifts between clear, cloudy, rain, fog and storm, with wind that pushes bullets.
- **Day and night cycle** with a flashlight for the dark.

### ⚙️ Simulation

- Projectile **ballistics** with gravity, drag and wind, wall penetration and headshots.
- **Destructible voxels** with flying debris.
- **Rapier3D** vehicle physics; parked vehicles sleep when nobody is near to keep the physics world small.
- Fall damage, swimming and buoyancy, encumbrance.
- **Audio** generated with Web Audio and positioned in 3D with HRTF panners.

<img src="docs/assets/divider.svg" width="100%" alt="">

## 🏗️ Architecture

The repo is one npm workspace with three packages. The same match simulation runs on the server for online play
and inside the browser for solo play.

```mermaid
flowchart TB
    subgraph shared["📦 shared"]
        direction LR
        data[Data registry<br/>blocks · biomes · items · vehicles]
        world[World generator<br/>+ greedy mesher]
        sim[Match simulation<br/>players · ballistics · storm · bots · vehicles]
        net[Binary protocol<br/>+ codec]
    end
    subgraph client["🖥️ client (browser)"]
        render[Three.js renderer<br/>chunk workers · HUD · audio]
        predict[Prediction +<br/>reconciliation]
        local[Local transport<br/>solo mode]
    end
    subgraph server["🛰️ server (Node.js)"]
        ws[WebSocket server<br/>30 Hz tick]
    end
    sim --> local
    sim --> ws
    ws <-->|binary snapshots<br/>and inputs| predict
    local <--> predict
    predict --> render
    world --> render
    data --> sim
    net --> ws
    net --> predict
```

| Folder | What's in it |
|--------|--------------|
| `shared/` | Everything both sides run: data registry (`src/data/`), world generator, greedy mesher, player movement, ballistics, inventory, storm, bots with A* pathfinding, the full match simulation and the binary network protocol. |
| `client/` | Rendering, chunk streaming with Web Workers, HUD and menus, audio, input, client prediction, reconciliation and interpolation. |
| `server/` | Authoritative 30 Hz WebSocket server running the shared match simulation. It also serves the built client. |
| `tests/` | Vitest unit tests and a headless full-match test. |

### 📡 Netcode

- **Authoritative server** running a fixed 30 Hz simulation. Clients only send inputs.
- **Compact binary snapshots** with interest management by distance, so far-away players cost nothing.
- **Client-side prediction** with server reconciliation for your own movement, and **interpolation** for everyone else.
- `F3` shows live network stats in game.

### 🛰️ Server options

```bash
npm run dev:server -- --port 8787 --bots 8 --max 24
```

| Option | Default | Meaning |
|--------|---------|---------|
| `--port` (or `PORT`) | `8787` | Port for HTTP and WebSocket |
| `--bots` | `8` | Bots added to fill the lobby |
| `--max` | `24` | Maximum players |
| `--storm` | `1` | Storm speed multiplier (smaller is faster) |
| `--seed` | random | Island seed |
| `--day` | `1200` | Seconds per in-game day |
| `--fast` | off | Faster storm and day cycle for testing |

`GET /health` returns the match phase and player count.

<img src="docs/assets/divider.svg" width="100%" alt="">

## 🧪 Testing

```bash
npm test
```

Vitest covers noise and terrain determinism, the greedy mesher, the network codec, inventory, player movement
and step-up, voxel ray traversal, pathfinding, and a **full headless bot match that must end with exactly one winner**.

The game was also checked in headless Chrome: a solo match from the glider drop to the results screen, and two
browser clients playing one online match to a winner, with no console errors.

<details>
<summary><b>URL shortcuts for testing</b></summary>

| URL | What it does |
|-----|--------------|
| `?play=solo&quick=1&bots=7&seed=4242&name=You` | Start a quick solo match straight away |
| `&autopilot=1` | A bot plays for you (toggle with `F8`) |
| `?play=online&server=ws://localhost:8787&start=1&name=You` | Join a server and start the match as host |

</details>

## 📐 Design notes

- **All graphics are procedural.** The texture atlas, characters, weapons and vehicles are generated in code.
- **Solo mode runs the real simulation** in the browser, so you can play without a server.
- **Bots** use the same movement and weapon code as players, with A* pathfinding through the voxel world.
  They are decent but not expert players.
- **Match length**: a full match with the normal storm takes about 13 minutes. *Quick match* in solo uses a
  faster storm (about 5 minutes).
- **Online play** is meant for a home network or a small server. There are no accounts or anti-cheat beyond
  server authority.

## 📁 Project structure

```text
last-one-standing/
├── client/              # Vite + Three.js browser client
│   └── src/
│       ├── audio/       # Web Audio sound generation
│       ├── game/        # Game loop, input, prediction
│       ├── gfx/         # Atlas, materials, models, sky, effects
│       ├── net/         # WebSocket and in-browser transports
│       ├── ui/          # HUD, inventory, map, menus
│       └── world/       # Chunk streaming and the mesher worker
├── server/              # Node.js WebSocket server
├── shared/              # Code both sides run
│   └── src/
│       ├── data/        # Blocks, biomes, items, vehicles
│       ├── net/         # Protocol and binary codec
│       ├── sim/         # Match, bots, ballistics, storm, vehicles…
│       └── world/       # Generator, regions, layout, mesher
├── tests/               # Vitest unit and match tests
└── docs/                # README graphics, screenshots and GIFs
```

<img src="docs/assets/divider.svg" width="100%" alt="">

<div align="center">
<sub>Built with TypeScript, Three.js, Rapier3D, Vite and Node.js · Good luck out there, and watch the storm 🌪️</sub>
</div>
