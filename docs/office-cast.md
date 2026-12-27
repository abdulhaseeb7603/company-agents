# Human characters in Smoothway HQ

The five local characters represent Growth, Research, Product, Sales and Operations. The same rigs can fill other roles by desk index. The live server and the single-file export include the character data, textures and browser code. No account, asset server, network request to a model provider or paid animation runtime is needed for playback.

## Art sources

- [MakeHuman data](https://github.com/makehumancommunity/makehuman/tree/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data) supplies the CC0 base mesh, targets, joints and skinning weights. The foreground hand uses the same hm08 source with baked finger poses. The base mesh and weight credits include Data Collection AB, Joel Palmius and Jonas Hauquier.
- The [MakeHuman system asset pack](https://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) supplies clothing, shoes, hair, eyebrows, eyelashes, eyes and textures. The [CC0 archive](https://files.makehumancommunity.org/asset_packs/makehuman_system_assets/makehuman_system_assets_cc0.zip) was used. Meshes were fitted, trimmed under clothing, triangulated and repacked for this renderer.
- [Sunset JHB Central from Poly Haven](https://polyhaven.com/a/sunset_jhbcentral) supplies the CC0 city view outside the windows. The office interior, furnishings, watch and sleeves are constructed in code.
- Three.js is distributed under the MIT license. Its license travels with the offline export.

## Character format

Each of the five role scripts under `office/cast/` registers one object in `window.OfficeCast`. The ordered entries of `p` are joint pivots in the rest pose, with Y up and the face toward positive Z. The order defines bone indices. Keep that order aligned with `make` in `office/people.js`. The lowest shoe point is `sole` and the desired standing height is `height`.

Each entry in `parts` is a seven-element array. The texture is a data URL. Other fields are Base64-encoded binary buffers, little-endian for multi-byte values.

| Index | Meaning | Encoding |
| --- | --- | --- |
| 0 | Color map | WebP data URL |
| 1 | Positions | Three signed 16-bit values per vertex, divided by 2048 |
| 2 | UV coordinates | Two unsigned 16-bit values per vertex, divided by 32767 |
| 3 | Bone indices | Four unsigned bytes per vertex |
| 4 | Bone weights | Four normalized unsigned bytes per vertex |
| 5 | Triangle indices | Three unsigned 16-bit values per triangle |
| 6 | Normals | Three normalized signed bytes per vertex |

The hand geometry in `office/hands.js` uses its own packing and morph targets. A separate camera draws the hands after the office. A step advances the arm swing, and interacting triggers a pointing gesture. The tour camera and animation use elapsed simulation time. The actor paths run in short steps to keep door crossings consistent at lower frame rates.

## Distant characters

`office/cast/distance.js` stores alternate triangle indices derived from the same character meshes. The actor keeps its skeleton, skin weights, textures, vertex buffers and interaction target at both detail levels. Auto and Eco use fewer triangles below a projected height of 148 CSS pixels and return to full detail above 184 pixels. The gap prevents flicker. Native keeps the full meshes.

After changing the source characters, regenerate the indices with meshoptimizer 1.1 and run the [rendering checks](office-performance.md). The browser does not need meshoptimizer.

```sh
node scripts/prepare-office-lod.mjs /path/to/meshopt_simplifier.module.js
```

## Checking a change

Run `npm run check` from the repository root. The movement tests cover room routing, timing, grouped meetings and report exchanges. The handoff tests exercise assignment and report matching. Export tests verify that the private HTML includes every script in order and preserves potentially hostile text as data. To check the appearance and controls, see [Follow a handoff](office.md#follow-a-handoff).
