# Macro

A first-person survival game at insect scale: you are a ladybird in a meadow where grass blades tower
like trees, a pebble is a boulder and a wolf spider is a monster. Everything is generated in code:
terrain, grass, trees, water, creatures, materials and sound. There are no image, model or audio files.

Built with Three.js (`WebGPURenderer` + TSL), TypeScript and Vite. 1 unit = 1 cm.

## Run

```
npm install
npm run dev
```

Open the printed URL in a WebGPU-capable browser (recent Chrome, Edge or Safari); WebGL2 is used as a fallback.

## Play online

Every push to `main` builds the game and publishes it to GitHub Pages at
https://bomjacques.github.io/macro/ (see `.github/workflows/pages.yml`).

## Controls

| Keyboard / mouse | Touch (iPad) | Action |
|---|---|---|
| Click | — | capture the mouse |
| WASD, Shift | left-thumb joystick (push to the rim to hurry) | walk / hurry |
| Mouse | drag on the right half | look |
| E | Grab / Let go | climb a grass blade or stalk, let go |
| Space | Fly / Up | take off, flap, climb while flying |
| C | Down | descend while flying |
| Click / R | Eat | eat aphids, pollen, seeds |
| V | View | first / third person |
| M | Sound | mute |
| T, [ ] | — | pause time, step one hour |

Add `?quality=low` or `?quality=high` to the URL to override the automatic quality preset.
Trees are currently off for performance; add `?trees=1` to bring them back.

## Survival

Energy drains as you move and fly; eat to keep it up or you start losing health. Wolf spiders hunt on the
ground, so climb or fly to escape. Birds take bugs flying high in the open, so drop into the grass. Ants
defend the anthill.

## Layout

- `src/world`: terrain, heightfield, grass, flora, rocks, water, ground features, litter, fauna
- `src/render`: renderer, sky and atmosphere, post-processing pipeline, quality presets
- `src/player`: beetle controller, input, survival, dev camera
- `src/audio`: procedural soundscape (Web Audio)
- `src/ui`: HUD and touch controls
