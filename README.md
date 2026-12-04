# Forest

Walk between redwoods at dawn, noon, sunset or midnight. Stand in one spot and change the hour to see how the light moves across the ferns. The whole forest fits in **one 317 KB HTML file**. Your browser grows the trees, shapes the terrain and draws every texture, down to the craters on the moon.

![A patch of ferns catches the light between redwoods at midnight.](./docs/images/midnight.webp)

## About

Codex generated the first version of Forest. We then walked through the scene and refined it over two to three rounds of feedback, adjusting the shape of the tree crowns, the light reaching the forest floor and the way a loose leaf settles in grass. [Prompt reconstructed from the finished scene](./docs/prompt.txt)

## Try it

1. Download [forest.html](./forest.html).
2. Open the file in a browser with WebGL 2 and hardware acceleration enabled. It runs offline.
3. Drag to look up through the canopy. Walk sideways with **A** or **D** and watch the trunks pass in front of the distant moon.

## Out in the woods

- **Watch the light.** From the same spot, open the settings and switch from midnight to sunset. Low sunlight slips between the trunks and throws long shadows across the forest floor. The light stays at the hour you choose while the wind keeps moving.
- **Follow the shade.** Grass seed heads rise in the clearings. Under the canopy, crouch beside a fern and look for its upright young fronds and the older ones drooping over the leaf litter. Moss gathers in damp pockets between them.
- **Follow a leaf.** Turn up the wind where bare soil meets a clump of grass. A gust can lift a loose leaf off the ground. Among the stems it loses speed, and a blade can hold it for a moment before it slips through.

| Light and canopy | Forest floor |
| --- | --- |
| ![Long shadows reach across grass as the sun rises behind the trees.](./docs/images/first-light.webp) First light, 06:45 | ![Sunlit meadow grasses give way to shade at the base of a redwood.](./docs/images/meadow.webp) Meadow at noon |
| ![Low evening sun picks out the bark on a stand of redwoods.](./docs/images/evening.webp) Sunset, 18:00 | ![Fern fronds overlap moss and leaf litter at the foot of a tree.](./docs/images/fern-bank.webp) A fern-covered bank |
| ![A pale birch spreads its leafy branches between taller redwood crowns.](./docs/images/canopy.webp) Looking up through the canopy | ![Fern stems rise above heart-shaped leaves seen from a crouch.](./docs/images/forest-floor.webp) Under the fronds |

## Controls

| Action | Control |
| --- | --- |
| Look around | Drag with the mouse or a finger |
| Walk | **W A S D**, or the lower-left joystick on a touchscreen |
| Walk faster | Hold **Shift** while walking |
| Crouch or stand | **C**, or the bottom button in the settings panel |
| Open or close settings | **H**, or the button in the lower-right corner |

The four time presets are midnight, dawn, noon and sunset, in that order. Use the sliders to fine-tune the hour, wind, mist and amount of falling foliage.

## How it works

The forest grows in tiles as you walk. Each tile uses its world coordinates to place trees, so retracing your steps brings you back to the same stand. Grass and understory plants respond to the moisture in the soil and the amount of sky visible through the canopy.

At startup, the browser generates textures for bark, leaf veins, moss and the moon. WebGL 2 shaders use the direction of the sun or moon to light the foliage, cast shadows and scatter light through the mist. Loose leaves move as individual bodies. Their contact points on the grass follow the same bending blades you see on screen.

## Make it your own

To work on the scene, open the development page in a browser, edit a script and refresh. The page and all seven scripts live in `source/`. [Development page](./source/template.html)

| What you want to change | Where to look |
| --- | --- |
| Tree shapes, plant distribution and terrain | [woodland.js](./source/woodland.js) |
| Bark, moss, leaf veins and other surface textures | [materials.js](./source/materials.js) |
| Sun and moon positions and the color of daylight | [climate.js](./source/climate.js) |
| Shadows, light through leaves and fog | [shaders.js](./source/shaders.js) |
| How loose leaves lift, tumble and settle | [litter.js](./source/litter.js) |
| How grass shelters and supports fallen leaves | [grasses.js](./source/grasses.js) |
| Camera, controls, tile loading and rendering | [forest.js](./source/forest.js) |

From the project directory, rebuild the standalone file with Node.js.

```sh
node source/build.mjs
```

The build embeds the scripts in the order used by the development page. It writes the same HTML to `forest.html` for offline use and `docs/index.html` for GitHub Pages. Of the **316,816 bytes** in the standalone file, **310,229 bytes** are readable JavaScript and shader source, including comments and indentation.

## License

[MIT](./LICENSE)
