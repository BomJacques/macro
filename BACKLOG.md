# Backlog

Known issues and polish deferred to later milestones. Newest first within each section.

## Gameplay / collision
- **Clipping through rocks** (reported in playtest): the beetle can pass into boulders and pebbles. Rocks and the 900 pebbles register height colliders (`supportHeight`, so the bug rides up over them), but side blocking (`resolveBlockers`) is missing or too small, so steep faces can be walked into. Fix: add blocking colliders sized to each rock's footprint with a step-up height, so the bug climbs low rocks and is stopped by tall faces (or climbs them as a wall, later).

## Visual polish (milestone e)
- ~~Distant canopy grain~~ fixed in (e): leaves blend to average coverage when sub-pixel and grow with distance; backdrop uses a third of the cards.
- Full colour grade (tone mapping is now Khronos PBR Neutral, exposure 0.85; sunlit grass still slightly lime).
- Fallen leaves look flat.
- Backdrop tree line (40-70 m) is low-detail: up close (a player flying 30 m out) branch ends read as floating blobs. Needs either real tree detail or an invisible boundary.
- Grass blades a few cm from the eye still glow lime-yellow when backlit by a low sun.
- Pond ripples are subtle on a calm day; wind gusts could make cat's-paws more visible. Cloud-shadow edges are only visible over time (a timelapse check), not in a still.
- Reflection pass re-renders the scene at 45% resolution; measure its cost in the performance pass.
- **Performance** (measured in (e), 1363x900, CPU and GPU serialised): ~38 ms/frame worst view; CPU submit 12 ms (~1,500 draw calls), shadows 7 ms (224 small SSS plant casters x 4 cascades), pixel shading ~16 ms, post chain ~4 ms. Real overlapped frame ~26 ms (~38 fps). Cutting 6M triangles changed nothing, so it isn't geometry-bound. Next wins: merge plant shadow casters / limit them to the near cascades, cut draw calls (terrain chunk batching), dynamic resolution, then GPU timestamp queries for a proper per-pass profile.
