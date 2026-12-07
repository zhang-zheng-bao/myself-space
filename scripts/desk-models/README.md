# Desk model export

After regenerating either GLB with Blender, compress it from the repository root with the same high-level Meshopt transform used by the other desk models:

```sh
gltf-transform meshopt public/desk/models/power-strip-gb.glb public/desk/models/power-strip-gb.meshopt.glb --level high
mv public/desk/models/power-strip-gb.meshopt.glb public/desk/models/power-strip-gb.glb

gltf-transform meshopt public/desk/models/round-speaker.glb public/desk/models/round-speaker.meshopt.glb --level high
mv public/desk/models/round-speaker.meshopt.glb public/desk/models/round-speaker.glb
```

This compresses and quantizes mesh attributes. It preserves all node names and anchor world positions; mesh-node local scales may change to compensate for quantized vertex coordinates. Runtime animation should multiply the imported base scale rather than replace it.
