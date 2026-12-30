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
