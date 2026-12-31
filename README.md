# Strike Force 3D

Browser first-person shooter (Three.js r160). Wave survival in a small city map.

## Run
The game loads local modules and asset files, so it must be served over HTTP
(double-clicking `index.html` will not work):

```
cd strike-force
python3 -m http.server 8000
# open http://localhost:8000
```
Or host the folder on GitHub Pages.

Graphics quality (LOW / HIGH / ULTRA) is picked on the start screen.
ULTRA adds ambient occlusion and 4K shadows and needs a decent GPU.

## Asset credits
- PBR textures: [Poly Haven](https://polyhaven.com) (concrete_wall_008, brown_planks_05, rusty_metal_02) and
  [ambientCG](https://ambientcg.com) (Facade001/005/006, Asphalt010, Ground005). All CC0.
  Taken from the [zuujis-cc0](https://github.com/zuujis-cc0) mirrors.
- HDR environment `pedestrian_overpass_1k.hdr` (Poly Haven, CC0) and `Soldier.glb`
  (Mixamo character) from the [three.js examples](https://github.com/mrdoob/three.js/tree/r160/examples).
- three.js library (MIT) in `vendor/`.

---

# Velocity Rush 3D (racing game) — `racing/`

3D car racing for PC and phones (Three.js r160, no build step, every file is in this repo, no CDN).

- **10 career levels**: Green Valley, Sunrise Coast, City Circuit, Canyon Time Trial (medals), Storm Highway (rain,
  wet road, lightning), Autumn Forest (elimination: the last car to finish each lap is out), Desert Sunset,
  Snow Peaks (less grip), Neon Nights and Midnight Grand Prix (night, headlights, floodlights).
  Finish in the top 3 to unlock the next level and earn coins.
- **Track lights**: LED strips on both barriers (they turn orange before a corner), road studs on the edge lines,
  chevron boards in tight corners and street lamps on every track. At night the lamps light up the road.
- **Story missions** in Port Velocity, an open city with traffic, traffic lights, police, a harbor and a park.
  8 missions with dialogues: deliveries, a taxi ride, street races against the Night Kings, a police escape,
  ramming a thief, a VIP ride with a speed limit and precise parking, and the final race around the city.
  A purple GPS line on the minimap and a yellow arrow above the car show the way.
- **Free roam city (simulation)**: taxi and delivery jobs for coins, a parking challenge, fuel (fill up at the
  gas station), car damage (repair at Max's garage), traffic that stops at red lights, and a wanted level:
  crashes and red lights seen by the police start a chase. Lose them or get BUSTED. Day, sunset or night.
- **Online 2 player with an invite code**: CREATE ROOM gives a 6-letter code (COPY / SHARE to WhatsApp),
  the friend types it and taps JOIN, the host picks track, AI rivals and laps and starts the race.
  Both phones load the track first, then the race starts together. The connection goes through free public
  MQTT brokers (no account or server needed) and switches to a direct WebRTC link when the networks allow it.
  If a phone drops the connection for a moment (for example while sharing the code), it reconnects by itself.
- **Voice chat** in online rooms: tap VOICE in the room (or MIC / key V during the race) to talk to your friend.
  Voice is sent as small compressed audio frames over the same connection. Everything sent through the public
  brokers after joining (race data and voice) is encrypted with a key that only the two phones know
  (ECDH key exchange + AES-GCM), so other people on the brokers cannot read or listen to it.
- **Garage**: paint and rim colours, engine / tyre / nitro upgrades bought with coins from races, missions and jobs.
- **Driving**: rigid-body car model with tyre slip, weight transfer, downforce, 7-speed gearbox, nitro,
  drifting, kerbs, grass / sand / snow surfaces. Driving assists (on by default) limit steering at speed and
  cut power when the car slides. Phone controls: buttons or tilt steering, auto-accelerate, landscape mode.
- **Graphics on weak phones**: AUTO picks LOW / MEDIUM / HIGH from the GPU. LOW uses a lighter car model,
  512 px textures, half-size sky lighting, simple shadows and dynamic resolution to keep the frame rate up.
  Off-screen trees and lamps are skipped, and car shadows come from one low-poly copy of the car.
- All text in the game is in English.

Open `racing/index.html` through a web server or GitHub Pages (same as the shooter above).
Keyboard: arrows / WASD, SHIFT nitro, SPACE drift, C camera, R reset, ESC pause, V microphone (online),
ENTER next dialogue line (story). Gamepads work too.

Asset credits (racing):
- Car: Ferrari 458 Italia by vicent091036 (CC BY 4.0, via Sketchfab), from the three.js examples
  (`ferrari.glb`, `ferrari_ao.png`); re-packed into three levels of detail with gltfpack (meshoptimizer, MIT).
- Street lamp: Poly Haven street_lamp_01 (CC0), simplified.
- Textures: ambientCG (CC0) Grass004, Asphalt010, Ground005, Road007, Rock020, Bark001, Snow006,
  LeafSet022, LeafSet030, PineNeedles001, Foliage001 and the facade sets listed above.
- HDR skies: Poly Haven (CC0) quarry_01, blouberg_sunrise_2, venice_sunset, moonless_golf, pedestrian_overpass.
- Passengers in the city: `Soldier.glb` (Mixamo character) from the three.js examples.
- three.js (MIT): Sky shader, Lensflare and `lensflare0/3.png`, `waternormals.jpg`, meshopt decoder, SkeletonUtils.
