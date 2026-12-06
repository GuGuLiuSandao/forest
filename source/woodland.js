// Geometry grows in metres. Each tree is built once, then reused at deterministic
// positions and rotations. A cell always regenerates the same stand on a return visit.
const Woodland = (() => {
  const TAU = 2 * Math.PI;
  function hash(x, z, s = 0) {
    let v = Math.imul(x, 1597334677) ^ Math.imul(z, 3812015801) ^ Math.imul(s + 101, 2798796415);
    v = Math.imul(v ^ (v >>> 16), 2246822519);
    return ((v ^ (v >>> 13)) >>> 0) / 4294967296;
  }
  function random(seed) {
    return () => {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // A coarse drainage field sets the size of each hollow. A second, oblique
  // lattice breaks up its banks. Both lattices continue across streaming tiles.
  function smooth(t) {
    t = Math.min(1, Math.max(0, t));
    return t * t * (3 - 2 * t);
  }
  function field(x, z, seed) {
    const i = Math.floor(x),
      j = Math.floor(z),
      u = smooth(x - i),
      v = smooth(z - j);
    const a = hash(i, j, seed),
      b = hash(i + 1, j, seed),
      c = hash(i, j + 1, seed),
      d = hash(i + 1, j + 1, seed);
    return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
  }
  function wetness(x, z) {
    const u = 0.013 * x + 0.007 * z + 0.17 * Math.sin(0.032 * z),
      v = 0.013 * z - 0.007 * x + 0.21 * Math.sin(0.038 * x);
    return 0.72 * field(u, v, 93) + 0.28 * field(0.028 * x - 0.013 * z, 0.013 * x + 0.028 * z, 42);
  }
  function meadow(x, z) {
    return smooth((wetness(x, z) - 0.49) / 0.24);
  }
  function ground(x, z) {
    const wet = wetness(x, z),
      open = smooth((wet - 0.49) / 0.24);
    const ridge =
      1.55 * Math.sin(0.054 * x - 0.061 * z) +
      1.28 * Math.cos(0.066 * x + 0.037 * z) +
      0.65 * Math.sin(0.084 * x + 0.049 * z) +
      0.51 * Math.sin(0.106 * z - 0.036 * x);
    const hummock = 0.19 * Math.sin(0.21 * x - 0.225 * z) + 0.09 * Math.cos(0.42 * x + 0.23 * z);
    const banks = field(.39*x-.24*z, .39*z+.24*x, 711);
    return 4.4 * (0.48 - wet) + ridge * (1 - 0.76 * open) + hummock +
      (.17 - .075 * open) * (banks - .5);
  }
  function windPulse(x, z, t) {
    const front =
      0.5 + 0.5 * Math.sin(x * 0.143 + z * 0.078 - t * 0.94 + 0.79 * Math.sin(z * 0.19 - t * 0.32));
    return (
      0.13 + 0.96 * front * front + 0.16 * (0.5 + 0.5 * Math.sin(x * 0.34 - z * 0.26 - t * 1.47))
    );
  }
  // Keep the release position and velocity on the wind-deformed twig.
  // The same displacement is used by crownBend in the vertex shaders.
  function stemLever(h) {
    return (h * h) / (1 + h / 19);
  }
  const gust = (px, pz, time) =>
    0.54 * Math.sin(px * 0.135 + pz * 0.071 - time * 0.91) +
    0.29 * Math.sin(-px * 0.068 + pz * 0.217 - time * 1.31 + 0.9) +
    0.17 * Math.sin(px * 0.31 + pz * 0.13 - time * 0.64);
  function crownBend(x, y, z, o, t, wind) {
    const h = Math.max(0, y - o.y),
      load =
        0.52 +
        0.36 * gust(o.x, o.z, t - 0.24) +
        0.12 * Math.sin(t * 1.29 + o.seed * 6.28 + h * 0.17);
    const f = Math.min(1, Math.max(0, (h - 0.4) / 3.6));
    const lateral =
      gust(x, z, t * 0.87 + h * 0.034) *
      Math.min(10, Math.hypot(x - o.x, z - o.z)) *
      f *
      f *
      (3 - 2 * f) *
      0.021;
    const lean = stemLever(h) * 0.00138 * load;
    return [wind * (lean + 0.77 * lateral), wind * (0.33 * lean - 0.26 * lateral)];
  }
  const add = (a, b) => a.map((v, i) => v + b[i]),
    sub = (a, b) => a.map((v, i) => v - b[i]);
  const mul = (a, t) => a.map((v) => v * t),
    mix = (a, b, t) => add(mul(a, 1 - t), mul(b, t));
  const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const norm = (a) => mul(a, 1 / (Math.hypot(...a) || 1));
  const rad = (a, r, h) => [Math.cos(a) * r, h, Math.sin(a) * r];
  class Mesh {
    constructor() {
      this.vertices = [];
      this.indices = [];
    }
    put(p, n, u, v, flex = 0, tone = 1) {
      const id = this.vertices.length / 10;
      this.vertices.push(...p, ...n, u, v, flex, tone);
      if (this.collars) this.collars.push(0, 0, 0);
      return id;
    }
    quad(a, b, c, d) {
      this.indices.push(a, b, c, a, c, d);
    }
  }
  function point(points, t) {
    const s = Math.min(points.length - 1.00001, Math.max(0, t) * (points.length - 1));
    const i = Math.floor(s),
      f = s - i;
    const a = points[Math.max(0, i - 1)],
      b = points[i],
      c = points[i + 1],
      d = points[Math.min(i + 2, points.length - 1)];
    return b.map(
      (x, j) =>
        0.5 *
        (2 * x +
          (-a[j] + c[j]) * f +
          (2 * a[j] - 5 * x + 4 * c[j] - d[j]) * f * f +
          (-a[j] + 3 * x - 3 * c[j] + d[j]) * f * f * f),
    );
  }
  const structures = [];
  function coverSpan(mesh, a, b, radius) {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const count = Math.max(1, Math.ceil(length / 0.62));
    for (let n = 0; n < count; n++) {
      const f = (n + 0.5) / count;
      mesh.structure.push({
        x: a[0] + (b[0] - a[0]) * f,
        y: a[1] + (b[1] - a[1]) * f,
        z: a[2] + (b[2] - a[2]) * f,
        r: radius + (0.5 * length) / count,
      });
    }
  }
  // The light pass needs the outline and bend of a twig, but not all the
  // intermediate rings used to shade bark. Both index sets share vertices.
  function gridIndices(indices, base, cols, rows, columnStep, rowStep) {
    if (!indices) return;
    for (let j = 0; j < rows; j += rowStep) {
      const top = base + j * (cols + 1),
        bottom = base + Math.min(rows, j + rowStep) * (cols + 1);
      for (let i = 0; i < cols; i += columnStep) {
        const end = Math.min(cols, i + columnStep);
        indices.push(
          top + i,
          top + end,
          bottom + end,
          top + i,
          bottom + end,
          bottom + i,
        );
      }
    }
  }
  function tube(mesh, path, radius, taper, sides, rings, seed) {
    let prev = path[0],
      dist = 0,
      base = mesh.vertices.length / 10;
    const offset = seed * 2.31,
      ref = Math.abs(norm(sub(path.at(-1), path[0]))[1]) > 0.82 ? [0, 0, 1] : [0, 1, 0];
    let oldU = null;
    for (let j = 0; j <= rings; j++) {
      const t = j / rings,
        p = point(path, t),
        tangent = norm(
          sub(point(path, Math.min(1, t + 0.002)), point(path, Math.max(0, t - 0.002))),
        );
      const u = oldU
        ? norm(
            sub(
              oldU,
              mul(tangent, oldU[0] * tangent[0] + oldU[1] * tangent[1] + oldU[2] * tangent[2]),
            ),
          )
        : norm(cross(tangent, ref));
      const v = norm(cross(tangent, u));
      oldU = u;
      if (mesh.structure && radius >= 0.045 && j) {
        const thick = radius * Math.max(taper(t), taper((j - 1) / rings)) * 1.1;
        if (thick >= 0.018) coverSpan(mesh, prev, p, thick);
      }
      dist += Math.hypot(...sub(p, prev));
      prev = p;
      for (let i = 0; i <= sides; i++) {
        const a = (TAU * i) / sides;
        const ribs =
          0.055 * Math.sin(3 * a + seed + 1.4 * t) + 0.043 * Math.cos(5 * a - 2.5 * t + seed);
        const r = radius * taper(t) * (1 + ribs);
        const n = norm(add(mul(u, Math.cos(a)), mul(v, Math.sin(a))));
        mesh.put(
          add(p, mul(n, r)),
          n,
          offset + (i / sides) * Math.max(0.23, (TAU * radius) / 1.9),
          dist / 3.5 + seed,
          mesh.structure || mesh.branchSurface ? r : 0,
          0.83 + 0.17 * Math.cos(a * 3 + seed),
        );
        if (i && j) {
          const k = base + j * (sides + 1) + i;
          mesh.quad(k - sides - 2, k - sides - 1, k, k - 1);
        }
      }
    }
    gridIndices(mesh.shadowIndices, base, sides, rings, sides >= 8 ? 2 : 1, rings > 2 ? 2 : 1);
    // At this distance a few centimetres of wood cover less than one pixel.
    // Keep the stem of each substantial branch, including its terminal bend.
    if (radius >= 0.042)
      gridIndices(mesh.middleIndices, base, sides, rings, Math.max(1, Math.floor(sides / 4)), 3);
    return {
      base: { index: base, sides, centre: path[0] },
      tip: { index: base + rings * (sides + 1), sides, centre: path.at(-1) },
    };
  }
  // Sew the three open section rings into a single saddle. Each semicircle
  // belongs to one bridge; two small triangles close the poles of the fork.
  function joinFork(mesh, parent, lead, side, direction) {
    const v = mesh.vertices;
    const across = norm(sub(side.centre, lead.centre)),
      pole = norm(cross(direction, across));
    function arcs(ring) {
      function projection(i, axis) {
        const k = 10 * (ring.index + i);
        return (
          (v[k] - ring.centre[0]) * axis[0] +
          (v[k + 1] - ring.centre[1]) * axis[1] +
          (v[k + 2] - ring.centre[2]) * axis[2]
        );
      }
      let top = 0;
      for (let i = 1; i < ring.sides; i++) if (projection(i, pole) > projection(top, pole)) top = i;
      const half = ring.sides / 2;
      const step = projection((top + Math.round(half / 2)) % ring.sides, across) > 0 ? 1 : -1;
      const arc = (sign) =>
        Array.from(
          { length: half + 1 },
          (_, j) => ring.index + ((top + ring.sides + j * sign * step) % ring.sides),
        );
      return { plus: arc(1), minus: arc(-1) };
    }
    function face(a, b, c) {
      const va = a * 10,
        vb = b * 10,
        vc = c * 10;
      const ax = v[vb] - v[va],
        ay = v[vb + 1] - v[va + 1],
        az = v[vb + 2] - v[va + 2];
      const bx = v[vc] - v[va],
        by = v[vc + 1] - v[va + 1],
        bz = v[vc + 2] - v[va + 2];
      const n =
        (ay * bz - az * by) * (v[va + 3] + v[vb + 3] + v[vc + 3]) +
        (az * bx - ax * bz) * (v[va + 4] + v[vb + 4] + v[vc + 4]) +
        (ax * by - ay * bx) * (v[va + 5] + v[vb + 5] + v[vc + 5]);
      if (n < 0) mesh.indices.push(a, c, b);
      else mesh.indices.push(a, b, c);
    }
    function bridge(a, b) {
      let i = 0,
        j = 0;
      while (i < a.length - 1 || j < b.length - 1) {
        if (
          i < a.length - 1 &&
          (j === b.length - 1 || (i + 1) * (b.length - 1) <= (j + 1) * (a.length - 1))
        ) {
          face(a[i], a[i + 1], b[j]);
          i++;
        } else {
          face(a[i], b[j + 1], b[j]);
          j++;
        }
      }
    }
    // A shared spatial chart spans the saddle, fading back into the bark
    // running along each arm. Never interpolate unrelated circumference UVs.
    const uvOffset = v[parent.index * 10 + 7];
    for (const ring of [parent, lead, side]) {
      const step = (ring === parent ? -1 : 1) * (ring.sides + 1);
      for (let row = 0; row < 3; row++)
        for (let k = 0; k <= ring.sides; k++) {
          const index = ring.index + row * step + k,
            at = 10 * index;
          const delta = [
            v[at] - parent.centre[0],
            v[at + 1] - parent.centre[1],
            v[at + 2] - parent.centre[2],
          ];
          const dot = (axis) => delta[0] * axis[0] + delta[1] * axis[1] + delta[2] * axis[2];
          const w = row === 0 ? 1 : row === 1 ? 0.62 : 0.17;
          if (mesh.collars[3 * index + 2] >= w) continue;
          mesh.collars[3 * index] = 0.62 * dot(across) + 0.26 * dot(pole) + 0.37;
          mesh.collars[3 * index + 1] = 0.57 * dot(direction) + 0.19 * dot(pole) + uvOffset;
          mesh.collars[3 * index + 2] = w;
        }
    }
    const trunk = arcs(parent),
      left = arcs(lead),
      right = arcs(side);
    bridge(trunk.minus, left.minus);
    bridge(trunk.plus, right.plus);
    bridge(left.plus, right.minus);
    face(trunk.plus[0], left.plus[0], right.plus[0]);
    face(trunk.plus.at(-1), left.plus.at(-1), right.plus.at(-1));
  }
  // The trunk, collar and exposed roots are a single surface. Lobes narrow,
  // turn and divide as they descend; the entire bottom ring is below the soil.
  function stem(mesh, path, R, H, birch, seed, redwood = false) {
    const rng = random(Math.floor(seed * 4294967295)),
      roots = [];
    const count = redwood ? 8 : birch ? 5 : 7,
      sides = 96;
    for (let i = 0; i < count; i++) {
      const a = ((i + 0.62 * rng()) * TAU) / count,
        length =
          R * (redwood ? 0.34 + 0.7 * rng() : birch ? 1.35 + 1.35 * rng() : 2.0 + 2.1 * rng());
      roots.push({
        a,
        length,
        height: R * (redwood ? 0.63 + 0.92 * rng() : 0.39 + 0.72 * rng()),
        width: (redwood ? 0.14 : 0.11) + 0.14 * rng(),
        turn: (rng() - 0.5) * 0.71,
      });
    }
    const scars = Array.from({ length: birch ? 5 : 4 }, (_, i) => ({
      y: redwood ? H * (0.09 + i * 0.087 + 0.043 * rng()) : 1.15 + i * 1.24 + 0.79 * rng(),
      a: rng() * TAU,
      w: 0.15 + 0.17 * rng(),
      h: R * (0.21 + 0.28 * rng()),
    }));
    function callus(y, a) {
      let ridge = 0,
        pigment = 0;
      for (const scar of scars) {
        const v = (y - scar.y) / scar.h;
        if (Math.abs(v) > 1.8) continue;
        const u = (2 * Math.sin((a - scar.a) * 0.5)) / scar.w;
        const r = Math.hypot(u, v + 0.25 * u * u);
        if (r > 1.8) continue;
        ridge += Math.exp(-((r - 0.84) ** 2) * 17) * 0.06 - 0.032 * Math.exp(-r * r * 3);
        pigment += Math.exp(-r * r * 2.8) * (birch ? 0.64 : 0.36);
      }
      return [ridge, pigment];
    }
    function surface(y, a) {
      const t = Math.max(0, Math.min(1, (y + 0.19) / H)),
        axis = point(path, t);
      const ribs =
        0.035 * Math.cos(3 * a + 4 * t + seed * 8) + 0.024 * Math.sin(7 * a - 3 * t + seed);
      let radius =
        R * (0.013 + 0.99 * (1 - t) ** 0.63) * (1 + ribs + 0.015 * Math.sin(13 * a + y * 0.84));
      if (redwood) {
        // Slow, branching flutes continue above the basal swell. The woody
        // silhouette and its normals carry these ridges even at grazing angles.
        const az =
          a + 0.052 * Math.sin(3 * a + 0.085 * y + seed) + 0.026 * Math.sin(0.31 * y - 2 * a);
        const flutes =
          0.049 * Math.cos(9 * az + seed * 3) +
          0.027 * Math.sin(14 * az + 0.17 * y) +
          0.014 * Math.cos(21 * az - 0.1 * y);
        radius += R * (1 - t) ** 0.8 * (flutes + 0.16 * Math.exp(-Math.max(0, y) / (1.8 * R)));
      }
      for (const root of roots) {
        const f = Math.exp(-Math.max(0, y + 0.075) / root.height);
        const az = root.a + root.turn * f + 0.055 * Math.sin(y * 2 + root.a);
        const width = root.width * (1.25 - 0.39 * f);
        const lobe = Math.exp((Math.cos(a - az) - 1) / (width * width));
        const split = Math.exp((Math.cos(a - az - 0.31 * f) - 1) / (0.095 * 0.095));
        radius += root.length * (f * f * lobe + 0.22 * f ** 4 * split);
      }
      radius += R * callus(y, a)[0];
      return [axis[0] + Math.cos(a) * radius, y, axis[2] + Math.sin(a) * radius];
    }
    const ys = [
      -0.34, -0.16, -0.07, 0, 0.036, 0.09, 0.16, 0.25, 0.37, 0.52, 0.71, 0.95, 1.25, 1.6, 2.0,
    ];
    for (let j = 1; j <= 45; j++) ys.push(2 + ((H - 0.19 - 2) * j) / 45);
    for (const s of scars)
      for (const f of [-1.2, -0.8, -0.4, 0, 0.4, 0.8, 1.2]) ys.push(s.y + s.h * f);
    ys.sort((a, b) => a - b);
    const repeat = Math.max(1, Math.round((TAU * R) / (redwood ? 3.4 : 1.5)));
    function barkPoint(y, a, offset) {
      const p = surface(y, a),
        around = sub(surface(y, a + 0.004), surface(y, a - 0.004));
      const along = sub(surface(y + 0.004, a), surface(y - 0.004, a));
      const normal = norm(cross(along, around));
      return { p: add(p, mul(normal, offset)), normal };
    }
    for (let j = 0; j < ys.length; j++)
      for (let i = 0; i <= sides; i++) {
        const y = ys[j],
          a = (i * TAU) / sides,
          { p, normal } = barkPoint(y, a, 0);
        const binding = Math.max(0, Math.min(1, 1 - y / 1.4));
        mesh.put(
          p,
          normal,
          seed + (i / sides) * repeat + (redwood ? 0.042 * Math.sin(0.096 * y + 3 * a + seed) : 0),
          redwood ? y / 6.2 + seed + 0.21 * Math.sin(2 * a + seed) : y / 1.65 + seed,
          -0.65 - binding,
          (0.93 + 0.07 * Math.sin(3 * a + seed)) * (1 - callus(y, a)[1]),
        );
        if (i && j) {
          const k = j * (sides + 1) + i;
          mesh.quad(k - sides - 2, k - 1, k, k - sides - 1);
        }
      }
    gridIndices(mesh.shadowIndices, 0, sides, ys.length - 1, 3, 2);
    gridIndices(mesh.middleIndices, 0, sides, ys.length - 1, 4, 3);
    // Below knee height buttresses spread into the soil. Sample the actual
    // flared contour above it, including trunk lean, for neighbouring trees.
    if (mesh.structure) {
      let last = null,
        priorRadius = 0;
      for (let j = 0; j < ys.length; j++) {
        const y = ys[j];
        if (y < 0.25) continue;
        const axis = point(path, Math.min(1, (y + 0.19) / H));
        const centre = [axis[0], y, axis[2]];
        let radius = 0;
        for (let i = 0; i < sides; i++) {
          const k = 10 * (j * (sides + 1) + i);
          radius = Math.max(
            radius,
            Math.hypot(mesh.vertices[k] - centre[0], mesh.vertices[k + 2] - centre[2]),
          );
        }
        if (last) coverSpan(mesh, last, centre, Math.max(priorRadius, radius));
        priorRadius = radius;
        last = centre;
      }
    }
    // Sample the actual low rings for leaf contact. Entries are metres above local ground.
    const extent = R * (redwood ? 3.3 : 6),
      bins = 56,
      heights = new Float32Array((bins + 1) * sides);
    for (let k = 0; k < sides; k++) {
      const rings = ys
        .filter((y) => y >= 0 && y <= 2)
        .map((y) => {
          const q = surface(y, (TAU * k) / sides);
          return [Math.hypot(q[0], q[2]), y];
        });
      for (let j = 0; j <= bins; j++) {
        const r = (extent * j) / bins;
        let height = 0;
        for (let i = 0; i < rings.length - 1; i++) {
          const [r0, y0] = rings[i],
            [r1, y1] = rings[i + 1];
          if (r >= r1 && r <= r0)
            height = Math.max(height, y0 + ((y1 - y0) * (r0 - r)) / Math.max(0.00001, r0 - r1));
        }
        if (r < rings.at(-1)[0]) height = 2;
        heights[k * (bins + 1) + j] = height;
      }
    }
    const core = Float32Array.from({ length: sides }, (_, k) => {
      const p = surface(1.35, (TAU * k) / sides);
      return Math.hypot(p[0], p[2]);
    });
    const foot = { extent, bins, sides, heights, core };
    if (!birch) return foot;
    // Short lifted paper edges expose their underside, with both ends bonded to the bole.
    for (let k = 0; k < 73; k++) {
      const y = 0.85 + 9 * rng() ** 1.5,
        a = TAU * rng(),
        w = (0.028 + 0.14 * rng() ** 2) / R;
      const h = 0.006 + 0.028 * rng(),
        lift = 0.002 + 0.009 * rng(),
        tilt = (rng() - 0.5) * 0.026;
      const start = mesh.vertices.length / 10;
      for (let j = 0; j <= 3; j++)
        for (let i = 0; i <= 10; i++) {
          const u = i / 10,
            v = j / 3,
            edge = Math.sin(Math.PI * u) ** 0.6,
            az = a + (u - 0.5) * w;
          const yy = y + tilt * (u - 0.5) + edge * h * (v + 0.12 * Math.sin(11 * u + k) * v * v);
          const { p, normal } = barkPoint(yy, az, 0.001 + edge * lift * v * v);
          const n = norm(add(normal, [0, -0.68 * v * edge, 0]));
          mesh.put(
            p,
            n,
            seed + (az / TAU) * repeat,
            yy / 1.65 + seed,
            -0.65 - Math.max(0, 1 - yy / 1.4),
            1 + 0.18 * v,
          );
          if (i && j) {
            const m = start + 11 * j + i;
            mesh.quad(m - 12, m - 1, m, m - 11);
          }
        }
    }
    return foot;
  }
  function ribbon(mesh, start, dir, width, length, bank, tile, rng, segments = 3, fern = false) {
    const side = norm(cross(dir, Math.abs(dir[1]) > 0.92 ? [0, 0, 1] : [0, 1, 0]));
    const normal = norm(cross(side, dir));
    const axis = add(mul(side, Math.cos(bank)), mul(normal, Math.sin(bank)));
    const n = norm(cross(axis, dir));
    const base = mesh.vertices.length / 10,
      shade = 0.8 + 0.32 * rng();
    const needle = !!mesh.middleIndices;
    const sweep = needle ? 0.39 * Math.sin(shade * 64 + tile) : 0;
    const upper = needle ? smooth((start[1] - 24) / 11) : 1;
    const droop = needle ? .11 + .08 * upper + (.17 + .04 * upper) * Math.cos(tile * 2.4 + shade * 29) : .055;
    const twist = .31 * upper * Math.sin(49 * shade + tile * 1.2);
    for (let j = 0; j <= segments; j++) {
      const f = j / segments;
      const p = add(add(start, mul(dir, length * f)), mul(axis, sweep * 0.38 * length * f * f));
      p[1] += length * ((fern ? 0.49 : 0.13) * Math.sin(Math.PI * f) - droop * f * f);
      const roll = sweep * f + twist * f * f;
      const wing = add(mul(axis, Math.cos(roll)), mul(n, Math.sin(roll)));
      const tangent = add(add(dir, mul(axis, 0.76 * sweep * f)), [0,
        (needle ? 0.13 * Math.PI * Math.cos(Math.PI * f) : 0) - 2 * droop * f, 0]);
      const face = norm(cross(wing, tangent));
      for (let i = 0; i < 3; i++) {
        const x = i - 1,
          pos = add(p, mul(wing, x * width * 0.5));
        pos[1] -= x * x * width * 0.13;
        const nn = norm(add(face, mul(wing, x * 0.24)));
        mesh.put(
          pos,
          nn,
          ((tile % 2) + i * 0.49 + 0.01) / 2,
          (Math.floor(tile / 2) + (1 - f) * 0.98 + 0.01) / 2,
          f,
          shade,
        );
        if (j && i) {
          const k = base + j * 3 + i;
          mesh.quad(k - 4, k - 3, k, k - 1);
        }
      }
    }
    gridIndices(mesh.shadowIndices, base, 2, segments, 1, 2);
    // Sample both edges at the shoulder of the spray. All needles keep
    // their original position along the twig, UVs and baked sky visibility.
    gridIndices(mesh.middleIndices, base, 2, segments, 2, 2);
  }
  // Forest-grown conifers lose their shaded lower limbs. A younger fir keeps
  // lower foliage while an emergent redwood carries its weight high above it.
  const coniferForm = (id) => (id < 6 ? -1 : (id - 6) % 3);
  // A reiterated redwood crown turns upward from a load-bearing bough. Its
  // shorter laterals carry horizontal sprays below and ascending buds at the tip.
  function crownLeader(wood, leaves, axis, baseRadius, from, az, spread, tipHeight, rng) {
    const foot = point(axis, from);
    const lift = tipHeight - foot[1];
    const path = [
      foot,
      add(foot, rad(az, spread * 0.51, lift * 0.09)),
      add(foot, rad(az + 0.08, spread * 0.88, lift * 0.33)),
      add(foot, rad(az + 0.12, spread, lift * 0.69)),
      add(foot, rad(az + 0.18, spread * 1.07, lift)),
    ];
    tube(wood, path, baseRadius, (t) => (1 - 0.97 * t) ** 1.25, 8, 12, rng());
    for (let k = 0; k < 36; k++) {
      const f = (k + rng() * 0.55) / 36,
        p = point(path, 0.37 + 0.62 * f),
        a = az + k * 2.4 + 0.44 * rng();
      const run = (0.24 + (1 - f) ** 0.68 * spread * 0.49) * (0.75 + 0.42 * rng());
      const shoot = [
        p,
        add(p, rad(a, run * 0.53, 0.04)),
        add(p, rad(a + 0.12, run, 0.17 + 0.34 * f)),
      ];
      tube(wood, shoot, 0.015 + 0.026 * (1 - f), (u) => 1 - 0.92 * u, 4, 3, rng());
      for (let j = 0; j < 5; j++) {
        const len = (0.48 + 0.52 * rng()) * (1 - 0.40 * f);
        ribbon(
          leaves,
          point(shoot, 0.17 + 0.18 * j),
          norm(rad(a + (j % 2 ? 0.79 : -0.72), 1, 0.08 + 0.54 * f)),
          len * 0.67,
          len,
          (rng() - 0.5) * 1.5,
          Math.floor(4 * rng()),
          rng,
        );
      }
    }
  }
  function conifer(id) {
    const form = coniferForm(id),
      redwood = form > 0;
    const rng = random(45769 + (id - 6) * 8293),
      wood = new Mesh(),
      leaves = new Mesh(),
      h = [55, 63.5, 71.5, 58.5, 67, 69][id - 6],
      r = [1.23, 1.77, 2.44, 1.08, 2.12, 2.36][id - 6],
      liveBase = [0.37, 0.435, 0.51, 0.295, 0.367, 0.42][id - 6],
      levels = redwood ? 13 : 11;
    // Different amounts of retained needle-bearing growth among mature trees.
    // Azimuthal shelter also varies within a whorl, leaving irregular windows.
    const retention = [0.9, 1.25, 1.13, 1.19, 0.94, 1.31][id - 6];
    const shoots = random(15013 + id * 1267);
    const terminals = random(24019 + id * 967);
    const lightSide = rng() * TAU;
    const upperLean = [0, 0, 1.9, 0.78, -1.55, 0.92][id - 6];
    const axis = Array.from({ length: 10 }, (_, k) => {
      const f = k / 9;
      const drift = upperLean * smooth((f - 0.77) / 0.23);
      return [
        0.41 * Math.sin(f * 5.3) * f +
          0.32 * f * f +
          Math.cos(lightSide) * f ** 2 * (redwood ? 2.25 : 0.82) +
          Math.cos(lightSide + 1.9) * drift,
        h * f - 0.19,
        0.52 * f * f -
          0.19 * Math.sin(5 * f) +
          Math.sin(lightSide) * f ** 2 * (redwood ? 2.25 : 0.82) +
          Math.sin(lightSide + 1.9) * drift,
      ];
    });
    wood.shadowIndices = [];
    leaves.shadowIndices = [];
    wood.middleIndices = [];
    leaves.middleIndices = [];
    wood.structure = [];
    const foot = stem(wood, axis, r, h, false, rng(), redwood);
    const anchors = [];
    const stubs = redwood ? 6 : 5;
    for (let k = 0; k < stubs; k++) {
      const f = liveBase * (0.36 + ((k + rng() * 0.7) / stubs) * 0.61),
        a = k * 2.3999 + 0.64 * rng(),
        p = point(axis, f);
      const l = r * (1.02 + 0.63 * rng()) + 0.94 * rng() ** 2,
        q = add(p, rad(a, l * 0.59, 0.21 * l)),
        tip = add(p, rad(a + 0.21, l, 0.26 * l));
      tube(wood, [p, q, tip], 0.09 * r + 0.033 * l, (t) => 1 - 0.86 * t, 8, 6, rng());
      if (k % 3 === 0)
        tube(
          wood,
          [q, add(q, rad(a - 0.91, l * 0.41, 0.3 * l))],
          0.024,
          (t) => 1 - 0.91 * t,
          4,
          3,
          rng(),
        );
    }
    const cohortOffset = rng();
    for (let j = 0; j < levels; j++) {
      const tier = j / (levels - 1);
      // The shoulder spreads towards the light; the last whorl still narrows
      // below the leader. Trunks and load-bearing scaffolds keep their spacing.
      const shoulder = smooth((tier - 0.19) / 0.45) * (1 - 0.52 * smooth((tier - 0.82) / 0.18));
      const whorl =
        0.019 * Math.sin(8 * tier + cohortOffset * 5) + 0.009 * Math.sin(21 * tier + id);
      const count = 5 + Math.floor(4 * rng());
      for (let k = 0; k < count; k++) {
        const f = liveBase + (0.95 - liveBase) * tier + whorl + 0.051 * (rng() - 0.5),
          p = point(axis, f),
          a = (TAU * k) / count + j * 2.18 + 0.46 * rng();
        const exposure = 0.5 + 0.5 * Math.cos(a - lightSide - 0.6 * Math.sin(7 * tier));
        if (tier < 0.79 && rng() < 0.04 + 0.25 * (1 - exposure)) continue;
        const reach = redwood ? (form === 1 ? 8.2 : 9.7) : 4.8;
        const skirt = redwood
          ? 0.78 + 0.22 * Math.sin(Math.min(1, tier / 0.32) * Math.PI * 0.5)
          : 1;
        // Older tops retain a broad shoulder on the open side and shorter
        // growth behind it. The firs and the single-leader redwood stay spired.
        const upper = smooth((f - 0.76) / 0.18);
        const crownAspect =
          id === 8 || id === 11
            ? 1 + upper * (0.07 + 0.19 * Math.cos(a - lightSide))
            : id === 10 ? 1 + 0.20 * upper * Math.sin(a - lightSide) : 1;
        const l =
          reach *
          (0.19 + 0.81 * (1 - tier) ** (form === 2 ? 0.49 : 0.83)) *
          skirt *
          (0.66 + 0.49 * rng()) *
          (0.8 + 0.34 * exposure) * crownAspect;
        const rise = (redwood ? 2.5 : 1.55) * (0.54 + 0.86 * rng()) * (1 - 0.48 * tier);
        const path = [
          p,
          add(p, rad(a, l * 0.35, redwood ? -0.16 * l + 0.76 * rng() : -0.27 + 0.44 * rng())),
          add(p, rad(a + 0.09, l * 0.76, 0.52 * rise)),
          add(p, rad(a - 0.1, l, rise)),
        ];
        const branchRadius = r * (redwood ? 0.18 : 0.19) * (1 - 0.77 * tier);
        tube(wood, path, branchRadius, (t) => 1 - 0.964 * t, 10, 9, rng());
        if (shoulder > 0.15) {
          const base = path[3],
            dir = a - 0.095 + 0.12 * (terminals() - 0.5);
          const end = add(base, rad(dir, shoulder * (0.29 * l + 0.35), 0.17 + 0.19 * shoulder));
          const extension = [base, mix(base, end, 0.42), end];
          extension[1][1] -= 0.1 * shoulder;
          tube(
            wood,
            extension,
            Math.max(0.006, 0.036 * branchRadius),
            (u) => 1 - 0.85 * u,
            5,
            3,
            terminals(),
          );
          for (let k = 0; k < 3; k++) {
            const size = (0.75 + 0.31 * terminals()) * (redwood ? 1 : 0.81);
            ribbon(
              leaves,
              point(extension, 0.16 + 0.34 * k),
              norm(rad(dir + 0.62 * (k - 1), 1, 0.29 + 0.19 * terminals())),
              0.64 * size,
              size,
              (terminals() - 0.5) * 1.2,
              Math.floor(4 * terminals()),
              terminals,
            );
          }
        }
        for (let t = 0; t < 7; t++) {
          const start = point(path, 0.27 + t * 0.103),
            yaw = a + (t % 2 ? 1 : -1) * (0.68 + 0.33 * rng()),
            reach = l * (0.24 + 0.19 * rng()) * (1 - 0.069 * t);
          const dip = redwood ? 0.15 + 0.34 * rng() : 0.12 + 0.52 * rng();
          const end = add(start, rad(yaw, reach, 0.17 + (0.34 * tier - dip) * reach)),
            mid = mix(start, end, 0.52);
          mid[1] -= 0.082;
          if (t === 5 && k % 2 === 0) anchors.push(end);
          tube(
            wood,
            [start, mid, end],
            0.018 + 0.2 * branchRadius,
            (t) => 1 - 0.91 * t,
            5,
            4,
            rng(),
          );
          const shelter = 0.5 + 0.5 * Math.sin(1.7 * a + 5 * tier + cohortOffset * 6);
          const vigour = retention * (0.87 + 0.21 * exposure + 0.17 * shelter);
          const sprays = Math.max(3, Math.round(5 * vigour + shoots() - 0.5));
          for (let b = 0; b < sprays; b++) {
            const f = (b + 0.58 + 0.29 * shoots()) / sprays;
            const bearing = yaw + (b % 2 ? 1 : -1) * (0.39 + 0.65 * shoots());
            const len = ((redwood ? 0.94 : 0.59) + 0.72 * shoots()) * (0.9 + 0.16 * vigour);
            ribbon(
              leaves,
              point([start, mid, end], 0.1 + 0.88 * f),
              norm(rad(bearing, 1, -0.37 + 0.84 * shoots() + tier * 0.24)),
              len * (0.54 + 0.2 * shoots() + 0.065 * vigour) * (1 + 0.051 * shoulder),
              len,
              (shoots() - 0.5) * 1.55,
              Math.floor(shoots() * 4),
              shoots,
            );
          }
          // Flexible outer branchlets extend beyond the older wood. Stagger
          // the fans so that sky is still visible between adjacent branches.
          if (t >= 2 && shoulder > 0.025) {
            const outward = 0.61 * a + 0.39 * yaw;
            const reach = l * shoulder * (0.37 + 0.12 * exposure) * (0.72 + 0.35 * terminals());
            const tip = add(end, rad(outward, reach, reach * (0.11 + 0.2 * tier)));
            const elbow = mix(end, tip, 0.53);
            elbow[1] -= reach * 0.09;
            tube(
              wood,
              [end, elbow, tip],
              0.01 + 0.003 * shoulder,
              (t) => 1 - 0.89 * t,
              4,
              3,
              terminals(),
            );
            const fans = 1 + Math.round(shoulder * 1.25);
            for (let b = 0; b < fans; b++) {
              const heading = outward + (b % 2 ? 1 : -1) * (0.25 + 0.4 * terminals());
              const size =
                (redwood ? 0.9 : 0.7) * (0.76 + 0.44 * terminals()) * (0.76 + 0.24 * vigour);
              ribbon(
                leaves,
                point([end, elbow, tip], (b + 0.64) / fans),
                norm(rad(heading, 1, 0.14 + 0.26 * terminals())),
                size * (0.55 + 0.11 * terminals()),
                size,
                (terminals() - 0.5) * 1.25,
                Math.floor(4 * terminals()),
                terminals,
              );
            }
          }
        }
      }
    }
    // Old redwoods sometimes reiterate: a heavy lateral turns upward and
    // carries its own smaller crown. Its load path starts at the main bole.
    if (redwood && id >= 9) {
      for (let leader = 0; leader < (id === 11 ? 2 : 1); leader++) {
        const angle = lightSide + leader * 2.7,
          base = point(axis, 0.48 + 0.15 * leader);
        const elbow = add(base, rad(angle, 3.2 + 0.8 * rng(), 0.47));
        const top = add(elbow, rad(angle + 0.24, 1.32, 10.9 + 2.6 * rng()));
        const leaderPath = [base, elbow, add(elbow, rad(angle, 0.82, 3.7)), top];
        tube(wood, leaderPath, r * 0.23, (t) => (1 - 0.96 * t) ** 1.12, 9, 11, rng());
        for (let n = 0; n < 29; n++) {
          const u = (n + 0.5) / 29,
            from = point(leaderPath, 0.41 + 0.57 * u);
          const az = angle + n * 2.4 + 0.38 * rng(),
            run = (2.08 + 0.9 * rng()) * (1 - 0.71 * u);
          const end = add(from, rad(az, run, 0.32 + 0.59 * rng()));
          tube(
            wood,
            [from, mix(from, end, 0.55), end],
            0.064 * (1 - 0.69 * u),
            (t) => 1 - 0.92 * t,
            5,
            4,
            rng(),
          );
          for (let k = 0; k < 5; k++) {
            const len = 0.76 + 0.5 * rng(),
              heading = az + (k % 2 ? 1 : -1) * (0.56 + 0.28 * rng());
            ribbon(
              leaves,
              mix(from, end, 0.3 + 0.16 * k),
              norm(rad(heading, 1, -0.3 + 0.49 * rng())),
              0.54 * len,
              len,
              (rng() - 0.5) * 1.4,
              Math.floor(4 * rng()),
              rng,
            );
          }
        }
      }
    }
    const leaders = random(75229 + 1637 * id);
    if (id === 8)
      crownLeader(wood, leaves, axis, r * 0.10, 0.84, lightSide - 0.74, 4.1, h * 0.986, leaders);
    if (id === 10)
      crownLeader(wood, leaves, axis, r * 0.082, 0.87, lightSide + 1.75, 2.9, h - 0.2, leaders);
    if (id === 11) {
      crownLeader(wood, leaves, axis, r * 0.12, 0.81, lightSide + 0.82, 4.8, h - 0.06, leaders);
      crownLeader(wood, leaves, axis, r * 0.088, 0.86, lightSide - 1.71, 3.6, h * 0.969, leaders);
    }
    for (let k = 0; k < 13; k++) {
      const t = k / 13,
        az = k * 2.4,
        p = point(axis, 0.934 + 0.064 * t);
      const end = add(p, rad(az, 0.74 * (1 - t) + 0.07, 0.4 + 0.28 * t));
      tube(wood, [p, end], 0.024 * (1 - 0.64 * t), (u) => 1 - 0.9 * u, 4, 3, rng());
      ribbon(
        leaves,
        end,
        norm(rad(az, 0.38, 1)),
        0.48 * (1 - 0.67 * t),
        0.78 * (1 - 0.55 * t),
        0.38,
        Math.floor(rng() * 4),
        rng,
      );
    }
    return {
      wood,
      leaves,
      foot,
      anchors,
      lowCards: new Mesh(),
      closeLeaves: new Mesh(),
      twigWood: new Mesh(),
      r: 0,
      h: h + 2,
      radius: r,
      pine: true,
      redwood,
    };
  }
  // Bake diffuse sky visibility into the needle geometry. Each slice receives
  // light from the slice above along four oblique paths and one vertical path.
  // This survives atlas baking and does not depend on where the visitor stands.
  function needleSkylight(model) {
    const step = 1.25,
      span = 2 * Math.ceil(model.r / step) + 5,
      plane = span * span;
    const height = Math.ceil(model.h / step) + 3,
      offset = (span - 1) / 2;
    const density = new Float32Array(plane * height),
      sky = new Float32Array(density.length);
    const { vertices: v, indices } = model.leaves;
    for (let i = 0; i < indices.length; i += 3) {
      const a = 10 * indices[i],
        b = 10 * indices[i + 1],
        c = 10 * indices[i + 2];
      const x = (v[a] + v[b] + v[c]) / (3 * step) + offset;
      const z = (v[a + 2] + v[b + 2] + v[c + 2]) / (3 * step) + offset;
      const y = Math.round((v[a + 1] + v[b + 1] + v[c + 1]) / (3 * step));
      const area = Math.abs(
        (v[b] - v[a]) * (v[c + 2] - v[a + 2]) - (v[b + 2] - v[a + 2]) * (v[c] - v[a]),
      );
      const ix = Math.floor(x),
        iz = Math.floor(z),
        fx = x - ix,
        fz = z - iz;
      const cell = y * plane + iz * span + ix,
        depth = (0.21 * area) / (step * step);
      density[cell] += depth * (1 - fx) * (1 - fz);
      density[cell + 1] += depth * fx * (1 - fz);
      density[cell + span] += depth * (1 - fx) * fz;
      density[cell + span + 1] += depth * fx * fz;
    }
    const tr = Float32Array.from(density, (d) => Math.exp(-d));
    for (const shift of [0, -1, 1, -span, span]) {
      let above = new Float32Array(plane).fill(1),
        here = above.slice();
      for (let y = height - 1; y >= 0; y--) {
        for (let z = 1; z < span - 1; z++)
          for (let x = 1; x < span - 1; x++) {
            const j = z * span + x,
              k = y * plane + j;
            const incoming = 0.37 * above[j] + 0.63 * above[j + shift];
            here[j] = incoming * tr[k];
            sky[k] += 0.1 * (incoming + here[j]);
          }
        [above, here] = [here, above];
      }
    }
    for (let i = 0; i < v.length; i += 10) {
      const x = offset + v[i] / step,
        z = offset + v[i + 2] / step,
        y = v[i + 1] / step;
      const ix = Math.floor(x),
        iz = Math.floor(z),
        iy = Math.floor(y);
      const fx = x - ix,
        fz = z - iz,
        fy = y - iy,
        k = iy * plane + iz * span + ix;
      const bilinear = (j) =>
        (1 - fz) * ((1 - fx) * sky[j] + fx * sky[j + 1]) +
        fz * ((1 - fx) * sky[j + span] + fx * sky[j + span + 1]);
      v[i + 8] = 2 + (1 - fy) * bilinear(k) + fy * bilinear(k + plane);
    }
  }
  function tree(id) {
    if (id >= 6) {
      const model = conifer(id);
      // Needles extend past the woody skeleton and flares can outspan the
      // lowermost bough. Measure the actual footprint for baking and culling.
      for (const mesh of [model.wood, model.leaves]) {
        const v = mesh.vertices;
        for (let i = 0; i < v.length; i += 10)
          model.r = Math.max(model.r, Math.hypot(v[i], v[i + 2]) + 0.25);
      }
      needleSkylight(model);
      finishStructure(id, model.wood, [model.leaves]);
      return model;
    }
    const rng = random(72431 + id * 827),
      between = (a, b) => a + (b - a) * rng();
    const wood = new Mesh(),
      leaves = new Mesh(),
      anchors = [];
    const slender = id % 3 === 1,
      H = slender ? between(23, 30) : between(28, 38);
    const R = slender ? between(0.47, 0.68) : between(1.05, 1.53),
      phase = TAU * rng();
    const lean = rad(phase, between(0.65, 2.4), 0),
      trunk = [];
    for (let i = 0; i <= 8; i++) {
      const f = i / 8;
      trunk.push([
        lean[0] * f * f + Math.sin(phase + f * 8) * 0.47 * f,
        H * f - 0.19,
        lean[2] * f * f + Math.sin(f * 7 - 1.3) * 0.56 * f,
      ]);
    }
    if (id === 2) {
      const az = phase + 0.91;
      for (let k = 1; k < trunk.length; k++) {
        const drift = 0.56 * Math.sin(k * 0.88) + 0.2 * k;
        trunk[k][0] += Math.cos(az) * drift;
        trunk[k][2] += Math.sin(az) * drift;
      }
    }
    wood.structure = [];
    wood.collars = [];
    const stemSeed = rng();
    const foot = stem(wood, trunk, R, H, slender, stemSeed);
    // A competing leader forks out of the trunk. Its attachment, taper and crown differ by age.
    const forkRng = random(id * 733 + 918),
      forkStart = point(trunk, slender ? 0.24 : 0.35),
      forkA = phase + 1.72;
    const forkBaseRadius = R * (slender ? 0.48 : 0.51);
    const fork = [
      forkStart,
      add(forkStart, rad(forkA, 0.85, H * 0.14)),
      add(forkStart, rad(forkA + 0.13, 2.25, H * 0.33)),
      add(forkStart, rad(forkA - 0.19, 4.35, H * 0.53)),
    ];
    tube(wood, fork, forkBaseRadius, (t) => Math.pow(1 - t, 0.73) + 0.017, 14, 16, forkRng());
    const lowCards = new Mesh(),
      closeLeaves = new Mesh(),
      twigWood = new Mesh();
    closeLeaves.hinges = [];
    twigWood.branchSurface = true;
    let low = false,
      span = 0;

    function spray(p, a, h, k) {
      const dir = norm(rad(a, 1, h)),
        len = k * between(0.96, 1.66);
      const bank = between(-1.2, 1.2),
        width = len * between(0.63, 0.94);
      ribbon(low ? lowCards : leaves, p, dir, width, len, bank, Math.floor(rng() * 4), rng);
      let attachment = add(p, mul(dir, len * 0.82));
      if (low) {
        const end = add(p, mul(dir, len * 0.86));
        if (slender) end[1] -= 0.23 * len;
        tube(twigWood, [p, mix(p, end, 0.52), end], 0.0075, (t) => 1 - 0.89 * t, 3, 2, forkRng());
        for (let j = 0; j < 6; j++) {
          const f = 0.12 + j * 0.133,
            sg = j % 2 ? 1 : -1,
            base = mix(p, end, f);
          const yaw = a + sg * (0.53 + 0.41 * forkRng()),
            run = width * (0.22 + 0.15 * forkRng()) * (1 - f * 0.48);
          const tip = add(base, rad(yaw, run, 0.08 * len + sg * Math.sin(bank) * run * 0.4));
          tube(twigWood, [base, tip], 0.0038, (t) => 1 - 0.84 * t, 3, 1, forkRng());
          for (let k = 0; k < 4; k++) {
            const angle = yaw + (k % 2 ? 1 : -1) * (0.47 + 0.6 * forkRng()),
              l = len * (0.095 + 0.08 * forkRng());
            const hinge = mix(base, tip, 0.17 + 0.26 * k);
            if (j === 4 && k === 2) attachment = tip;
            const petiole = add(hinge, rad(angle, l * .113, l * .034));
            tube(twigWood,[hinge,petiole], Math.max(.00065,l*.007), t => 1-.38*t,3,1,.5);
            blade(
              closeLeaves,
              petiole,
              rad(angle, 1, -0.47 + 0.65 * forkRng()),
              rad(angle + Math.PI / 2, 1, 0.46 * Math.sin(bank)),
              l,
              l * (0.39 + 0.19 * forkRng()),
              {
                curl: -0.10 - 0.14 * (0.5 + 0.5 * Math.sin(angle * 11)),
                twist: (forkRng() - 0.5) * 0.9,
                fold: 0.14 + 0.12 * Math.cos(hinge[1] + k),
                lobes: slender ? 0 : 8,
                rows: slender ? 8 : 14,
                columns: 5,
                shade: 0.7 + 0.43 * forkRng(),
              },
            );
          }
        }
      }
      if (anchors.length < 180 && rng() < 0.33) anchors.push(attachment);
    }
    // Each axis ends at a fork or a live shoot. A fork divides its available
    // cross-section between a continuation and a lateral; the local tangent
    // carries through the joint before the new wood turns out and up.
    function bough(base, tangent, az, pitch, length, radius, depth) {
      const side = between(-0.32, 0.32);
      const dir = norm(rad(az, 1, pitch));
      const outward = norm(rad(az + side, 1, pitch + between(-0.2, 0.32) - (slender ? 0.13 : 0)));
      const neck = add(base, mul(norm(mix(tangent, dir, 0.56)), length * 0.23));
      const elbow = add(neck, mul(dir, length * 0.4));
      const tip = add(elbow, mul(outward, length * 0.37));
      const path = [base, neck, elbow, tip];
      const endRadius = depth ? radius * between(0.64, 0.79) : Math.min(0.005, radius * 0.27);
      const endRatio = endRadius / radius;
      const rings = tube(
        wood,
        path,
        radius,
        (t) => (1 + (endRatio - 1) * t) * (1 + 0.09 * (1 - t) ** 7),
        radius > 0.15 ? 14 : radius > 0.055 ? 10 : 6,
        radius > 0.12 ? 11 : 6,
        rng(),
      );
      span = Math.max(span, Math.hypot(tip[0], tip[2]) + 2.2);
      if (!depth) {
        const count = 2 + Math.floor(2 * rng());
        for (let i = 0; i < count; i++) {
          const f = i === count - 1 ? 1 : (i + 0.45 + rng() * 0.24) / count;
          spray(
            point(path, f),
            az + side + (i === count - 1 ? 0 : (i % 2 ? 1 : -1) * between(0.55, 1.04)),
            between(slender ? -0.85 : -0.45, 0.32),
            between(0.75, 1.24),
          );
        }
        return rings.base;
      }
      const share = between(0.23, 0.44),
        sign = rng() < 0.5 ? -1 : 1;
      const bearing = az + side;
      // The limb sweeps towards one daughter. The smaller daughter leaves the
      // outside of the bend, with shorter internodes and an independent tilt.
      const leadAz = bearing - sign * between(0.17, 0.6),
        leafAz = bearing + sign * between(0.6, 1.28);
      const leadPitch = 0.58 * pitch + between(-0.12, 0.46);
      const lateralPitch = 0.34 * pitch + between(-0.25, 0.82);
      const across = rad(bearing + sign * Math.PI * 0.5, 1, 0);
      const leadRadius = endRadius * Math.sqrt(1 - share),
        sideRadius = endRadius * Math.sqrt(share);
      const crown = add(tip, mul(outward, 1.85 * endRadius));
      const leadBase = add(crown, mul(across, -1.09 * sideRadius));
      const sideBase = add(crown, mul(across, 1.09 * leadRadius));
      const lead = bough(
        leadBase,
        outward,
        leadAz,
        leadPitch,
        length * between(0.65, 0.93),
        leadRadius,
        depth - 1,
      );
      const lateral = bough(
        sideBase,
        outward,
        leafAz,
        lateralPitch,
        length * between(0.46, 0.78),
        sideRadius,
        depth - 1,
      );
      joinFork(wood, rings.tip, lead, lateral, outward);
      if (radius >= 0.045) {
        coverSpan(wood, tip, leadBase, endRadius * 1.25);
        coverSpan(wood, tip, sideBase, endRadius * 1.25);
      }
      return rings.base;
    }
    function fromLeader(path, f, az, pitch, length, radius, depth) {
      const tangent = norm(sub(point(path, f + 0.003), point(path, f - 0.003)));
      const root = point(path, f);
      const base = bough(root, tangent, az, pitch, length, radius, depth);
      if (path !== trunk) return;
      // Blend the branch collar into the actual bole in its cylindrical bark
      // coordinates. The outer portion gradually takes on the limb's own grain.
      const v = wood.vertices,
        rings = radius > 0.12 ? 11 : 6,
        repeat = Math.max(1, Math.round((TAU * R) / 1.5));
      for (let j = 0; j <= rings; j++)
        for (let k = 0; k <= base.sides; k++) {
          const id = base.index + j * (base.sides + 1) + k,
            at = 10 * id,
            y = v[at + 1];
          const t = Math.min(1, Math.max(0, (y + 0.19) / H)),
            axis = point(trunk, t);
          const dx = v[at] - axis[0],
            dz = v[at + 2] - axis[2],
            r = Math.hypot(dx, dz);
          if (r < 0.0001) continue;
          const bole = R * (0.013 + 0.99 * (1 - t) ** 0.63);
          const w = 1 - smooth((r - bole + 0.07 * radius) / (1.65 * radius));
          if (w <= 0) continue;
          const normal = norm(
            mix(
              v.slice(at + 3, at + 6),
              norm([dx / r, (-tangent[0] * dx) / r - (tangent[2] * dz) / r, dz / r]),
              w * 0.95,
            ),
          );
          v[at + 3] = normal[0];
          v[at + 4] = normal[1];
          v[at + 5] = normal[2];
          const angle = Math.atan2(dz, dx) - az;
          wood.collars[id * 3] =
            stemSeed + (repeat * (az + Math.atan2(Math.sin(angle), Math.cos(angle)))) / TAU;
          wood.collars[id * 3 + 1] = y / 1.65 + stemSeed;
          wood.collars[id * 3 + 2] = w;
        }
    }
    const count = slender ? 11 : 12;
    // Stagger the levels and allow gaps left by shaded-out lower branches.
    const start = slender ? 0.32 : 0.38;
    for (let b = 0; b < count; b++) {
      const band = (b + between(0.06, 0.88)) / count,
        f = start + (0.955 - start) * band;
      const az = phase + b * 2.39996 + between(-0.57, 0.57);
      const localRadius = R * (1 - f) ** 0.63;
      const depth = b < 8 ? 3 : 2;
      const reach = (slender ? 2.5 : 3.55) * between(0.77, 1.18) * (1 - 0.33 * band);
      low = b < 4;
      fromLeader(
        trunk,
        f,
        az,
        between(0.13, 0.91) + band * 0.28,
        reach,
        localRadius * between(0.34, 0.56),
        depth,
      );
    }
    for (let b = 0; b < 5; b++) {
      const f = 0.31 + (b + between(0.05, 0.75)) * 0.128;
      // The secondary leader grows primarily into the open side of the crown.
      const az = forkA + (b % 2 ? 1 : -1) * between(0.33, 1.44);
      low = b === 0;
      fromLeader(
        fork,
        f,
        az,
        between(0.16, 0.82),
        between(1.3, 2.24),
        forkBaseRadius * (1 - f) ** 0.73 * between(0.32, 0.51),
        b < 2 ? 3 : 2,
      );
    }
    low = false;
    spray(fork.at(-1), forkA, 0.37, 1.1);
    spray(trunk.at(-1), phase, 0.56, 0.94);
    if (id === 0 || id === 2) {
      low = true;
      // An old oak's low scaffold first bears weight, then forks into a few
      // sweeping arms. Its leafy extremities hang lower than the inner elbows.
      fromLeader(
        trunk,
        between(0.27, 0.34),
        phase + between(2.1, 3.5),
        between(0.08, 0.36),
        between(2.95, 3.84),
        R * between(0.45, 0.62),
        4,
      );
    }
    // Sunlit replacement shoots fill the top after the leading axis narrows.
    // Their size is limited by the actual section of wood at their attachment.
    low = false;
    for (const path of [trunk, fork]) {
      const baseRadius = path === trunk ? R : forkBaseRadius;
      for (let j = 0; j < 3; j++) {
        const f = 0.887 + 0.038 * j + between(-0.009, 0.009),
          az = phase + 2.4 * j + between(-0.61, 0.61);
        fromLeader(
          path,
          f,
          az,
          between(0.78, 1.6),
          between(0.57, 1.1),
          baseRadius * (1 - f) ** 0.72 * 0.43,
          1,
        );
      }
    }
    finishStructure(id, wood, [leaves, lowCards]);
    if (slender)
      for (const mesh of [wood, twigWood]) {
        for (let i = 9; i < mesh.vertices.length; i += 10) mesh.vertices[i] *= -1;
      }
    return {
      wood,
      leaves,
      lowCards,
      closeLeaves,
      twigWood,
      anchors,
      h: H + 3,
      r: Math.max(span, 7),
      radius: R,
      foot,
    };
  }
  // A blade is a folded surface with a real margin. UVs follow its midrib even on curled tips.
  function blade(mesh, base, direction, side, length, width, options) {
    const {
      curl,
      twist,
      fold,
      lobes = 0,
      rows = 6,
      columns = 3,
      shade = 1,
      flex = 1,
      damage,
      coarseRows,
      pointed = false,
    } = options;
    const d = norm(direction),
      w = norm(
        sub(
          side,
          mul(
            d,
            d.reduce((s, v, i) => s + v * side[i], 0),
          ),
        ),
      );
    const up = norm(cross(w, d)),
      first = mesh.vertices.length / 10,
      points = [];
    for (let j = 0; j <= rows; j++) {
      const t = j / rows,
        sine = Math.sin(Math.PI * t),
        s2 = t * t;
      const bladeWidth =
        width *
        0.5 *
        (0.013 + 0.987 * Math.pow(Math.max(0, sine), lobes ? 0.64 : 0.74)) *
        (1.12 - 0.3 * t) *
        (lobes ? 1 - 0.31 * Math.pow(0.5 + 0.5 * Math.cos(t * Math.PI * lobes), 3) : 1);
      const turn = twist * (t - 0.15),
        ct = Math.cos(turn),
        st = Math.sin(turn);
      const centre = add(
        add(base, mul(d, length * t)),
        add(
          mul(up, length * curl * (sine * 0.48 + s2 * 0.47)),
          mul(w, length * 0.065 * twist * s2),
        ),
      );
      for (let i = 0; i < columns; i++) {
        const q = (2 * i) / (columns - 1) - 1;
        let across = q * bladeWidth * (1 + 0.08 * q * Math.sin(t * 7 + shade));
        if (damage) {
          const nick = damage[i < columns / 2 ? 0 : 1];
          const notch = Math.max(0, 1 - Math.abs(t - nick.at) / nick.width);
          across *= 1 - nick.depth * notch * Math.abs(q) ** 2;
        }
        const ridge = bladeWidth * (fold * Math.abs(q) ** 1.3 + 0.11 * (1 - Math.abs(q)));
        points.push(
          add(centre, add(mul(w, across * ct - ridge * st), mul(up, across * st + ridge * ct))),
        );
      }
    }
    for (let j = 0; j <= rows; j++)
      for (let i = 0; i < columns; i++) {
        const k = j * columns + i;
        const a = sub(
          points[j * columns + Math.min(columns - 1, i + 1)],
          points[j * columns + Math.max(0, i - 1)],
        );
        const b = sub(
          points[Math.min(rows, j + 1) * columns + i],
          points[Math.max(0, j - 1) * columns + i],
        );
        mesh.put(
          points[k],
          norm(cross(a, b)),
          i / (columns - 1),
          j / rows,
          (flex * j) / rows,
          shade,
        );
        if (mesh.hinges) mesh.hinges.push(...base, ...d, ...w);
        if (i && j) {
          const n = first + k;
          if (pointed && j === 1) mesh.indices.push(first + Math.floor(columns / 2), n, n - 1);
          else if (pointed && j === rows)
            mesh.indices.push(n - columns - 1, n - columns, first + rows * columns + Math.floor(columns / 2));
          else mesh.quad(n - columns - 1, n - columns, n, n - 1);
        }
      }
    if (coarseRows) {
      // Preserve the outline through both margins and the fold through one midrib vertex.
      const centre = Math.floor(columns / 2);
      const root = first + centre, tip = root + rows * columns;
      const mid = coarseRows[Math.floor((coarseRows.length - 1) / 2)];
      const spine = root + mid * columns;
      let left = root, right = root;
      for (const row of coarseRows) {
        const a = first + row * columns, b = a + columns - 1;
        mesh.middleIndices.push(spine, a, left, spine, right, b);
        left = a;
        right = b;
      }
      mesh.middleIndices.push(spine, tip, left, spine, right, tip);
    }
  }

  function dryLeaf(id) {
    const m = new Mesh(),
      rng = random(9731 + id);
    if (id >= 6) {
      // A shed redwood shoot retains its paired needles. An individual fir
      // needle is shorter, stiffer and has much less sail area than a lamina.
      const shoot = id === 7;
      const base = [0.027, 0.029, -0.56],
        tip = [-0.036, 0.046, shoot ? 0.46 : 0.19];
      tube(
        m,
        [base, [0.012, 0.052, -0.16], tip],
        shoot ? 0.019 : 0.024,
        (t) => 1 - 0.85 * t,
        4,
        4,
        rng(),
      );
      if (shoot)
        for (let j = 0; j < 10; j++)
          for (const side of [-1, 1]) {
            const t = (j + 0.38) / 10,
              h = mix(base, tip, t),
              l = (0.12 + 0.09 * Math.sin(Math.PI * t)) * (0.84 + 0.26 * rng());
            blade(m, h, [side, 0.04, 0.39], [-0.39 * side, 0.07, 1], l, 0.032, {
              curl: -0.08,
              fold: 0.16,
              twist: 0.11,
              rows: 2,
              shade: 0.76 + 0.23 * rng(),
            });
          }
      return m;
    }
    const w = [0.41, 0.29, 0.49, 0.46, 0.31, 0.39][id];
    // Resting leaves have a bowed midrib, a cupped margin and a separate petiole.
    blade(m, [0, 0.008, -0.42], [0, 0, 1], [-1, 0, 0], 0.91, w, {
      curl: 0.013 + 0.12 * rng(),
      twist: (rng() - 0.5) * 1.46,
      fold: 0.09 + 0.45 * rng(),
      lobes: id === 2 || id === 3 ? 9 : 0,
      rows: 18,
      columns: 5,
      shade: 0.79 + 0.28 * rng(),
      damage: Array.from({ length: 2 }, () => ({
        at: 0.21 + 0.63 * rng(),
        width: 0.06 + 0.1 * rng(),
        depth: 0.19 + 0.44 * rng(),
      })),
    });
    tube(
      m,
      [
        [0, 0.008, -0.42],
        [0.014, 0.02, -0.48],
        [0.027, 0.029, -0.56],
      ],
      0.009,
      (t) => 1 - 0.67 * t,
      4,
      3,
      rng(),
    );
    return m;
  }

  // The collision samples are points on the same midribs that produce the mesh.
  // Several discrete shoulders per tuft leave openings between individual blades.
  function tuft(x, z) {
    return { x, z, height: 0, radius: 0, shoulders: [] };
  }
  function recordBlade(t, p, shoulder) {
    t.height = Math.max(t.height, p[1]);
    t.radius = Math.max(t.radius, Math.hypot(p[0] - t.x, p[2] - t.z));
    if (shoulder) t.shoulders.push(p);
  }
  function sedge(id) {
    const rng = random(7393 + id * 721),
      m = new Mesh();
    const clump = tuft(0, 0);
    m.middleIndices = [];
    const rows = 10;
    const stems = 27 + id * 6;
    for (let j = 0; j < stems; j++) {
      const yaw = j * 2.39996 + rng() * 0.7,
        local = rng(),
        spread = 0.018 + local * 0.11;
      const start = rad(yaw, spread, -0.013),
        h = (0.16 + 0.33 * rng()) * (1.2 - 0.34 * local);
      const reach = (0.08 + 0.37 * local) * (0.66 + 0.64 * rng()),
        breadth = 0.006 + rng() * 0.014;
      const curl = 0.38 + 1.03 * rng() * (id === 2 ? 1.15 : 1),
        bend = 0.36 + 0.94 * rng();
      const first = m.vertices.length / 10;
      for (let k = 0; k <= rows; k++) {
        const t = k / rows,
          a = yaw + 0.29 * Math.sin(t * 2 + local * 6),
          twist = (local - 0.5) * 1.7 * t;
        const c = add(
          start,
          rad(a, reach * t ** (1.2 + bend * 0.41), h * (t - 0.66 * curl * t * t * t)),
        );
        recordBlade(clump, c, j % 3 === 0 && k === 6);
        const side = rad(a + Math.PI / 2, Math.cos(twist), Math.sin(twist));
        const width =
          breadth * (0.93 + 0.13 * Math.sin(Math.PI * t)) * (1 - t ** 2) * 0.5 + 0.00012;
        const n = norm(rad(a, -0.65 + 0.9 * t, 0.38 + 0.62 * t));
        for (let col = -1; col <= 1; col++) {
          const p = add(c, mul(side, col * width));
          p[1] += Math.abs(col) * width * 0.48;
          m.put(
            p,
            norm(add(n, mul(side, col * 0.43))),
            col * 0.5 + 0.5,
            t,
            t * t,
            0.66 + 0.45 * local,
          );
          if (k && col > -1) {
            let v = first + k * 3 + col + 1;
            m.quad(v - 4, v - 3, v, v - 1);
          }
        }
      }
      gridIndices(m.middleIndices, first, 2, rows, 2, 2);
    }
    return { leaves: m, wood: null, tufts: [clump] };
  }

  // Meadow fescues share a root within a tuft but open into separate, folded blades.
  // A few wiry flowering culms rise above the tips.
  function meadowGrass(id) {
    const rng = random(183952 + id * 387),
      m = new Mesh();
    const clumps = [];
    const envelope = new Mesh();
    envelope.grassRoots = [];
    m.grassRoots = [];
    m.middleIndices = [];
    m.shadowIndices = [];
    const rows = 10, basal = random(598131 + 377 * id);
    // Tillers share rhizomes. Sheltered shoots stay short, while arching
    // mature blades and old, partly prostrate blades bridge adjacent tufts.
    const tufts = 48 + id * 5,
      prevailing = 0.7 + 0.45 * id;
    for (let k = 0; k < tufts; k++) {
      const x = (rng() - 0.5) * 2.63,
        z = (rng() - 0.5) * 2.63,
        growth = rng(),
        height = 0.14 + 0.44 * growth ** 1.3,
        az = rng() * TAU;
      const clump = tuft(x, z);
      clumps.push(clump);
      const first = m.vertices.length / 10;
      const stems = 7 + Math.floor(7 * rng());
      const fanHeading = az + .9 * Math.sin(2.8 * x - 1.6 * z + id);
      for (let b = 0; b < stems; b++) {
        const old = rng() < 0.13,
          phase = rng(),
          fan = fanHeading + (b % 2 ? 1 : -1) * (0.28 + 0.88 * rng()),
          a = fan + (rng() - 0.5) * 1.68,
          juvenile = !old && b % 4 === 2,
          h = height * (0.46 + 0.87 * rng()) * (old ? 0.61 : juvenile ? 0.51 : 1);
        const lean = (0.15 + 0.49 * rng()) * (0.64 + growth) * (old ? 1.28 : juvenile ? 0.39 : 1);
        const curl = old ? 1.08 : 0.24 + 0.70 * rng(),
          twist = (rng() - 0.5) * 1.75;
        const stemX = x + 0.036 * Math.cos(fan) * phase,
          stemZ = z + 0.036 * Math.sin(fan) * phase;
        const width = ((id === 2 ? .0052 : .0024) + (id === 1 ? .005 : .0086) * rng()) *
          (0.77 + 0.42 * growth) * (juvenile ? .65 : 1);
        const shade = old ? 1.16 + 0.16 * phase : 0.54 + 0.49 * phase;
        const base = m.vertices.length / 10, farBase = envelope.vertices.length / 10;
        for (let j = 0; j <= rows; j++) {
          const t = j / rows, ease = t * (0.23 + 0.77 * t),
            heading = a + twist * t * 0.58,
            cs = Math.cos(heading), sn = Math.sin(heading);
          const p = [
            stemX + lean * ease * cs + 0.22 * h * t * t * Math.cos(prevailing),
            h * (1.63 * t - curl * 1.43 * t ** 2.65) - 0.025,
            stemZ + lean * ease * sn + 0.22 * h * t * t * Math.sin(prevailing),
          ];
          recordBlade(clump, p, b % 2 === 0 && j === rows / 2);
          const half = width * (0.64 + 0.36 * Math.sin(Math.PI * t)) * (1 - 0.98 * t ** 2);
          const slope = h * (1.63 - 3.79 * curl * t ** 1.65);
          const tangent = [lean * (0.23 + 1.54 * t) * cs - lean * ease * sn * twist * .58,
            slope, lean * (0.23 + 1.54 * t) * sn + lean * ease * cs * twist * .58];
          tangent[0] += 0.44 * h * t * Math.cos(prevailing);
          tangent[2] += 0.44 * h * t * Math.sin(prevailing);
          const side = [-sn, 0.42 * Math.sin(phase * 6.28 + twist * t), cs];
          const face = norm(cross(side, tangent));
          const across = norm(cross(tangent, face));
          for (let i = -1; i <= 1; i++) {
            const fold = 0.40 * (1 - 0.64 * t) * half * Math.abs(i);
            const pt = add(add(p, mul(across, half * i)), mul(face, fold));
            const n = norm(add(face, mul(across, -i * 0.37 * (1 - t * 0.68))));
            m.put(pt, n, (i + 1) * 0.5, t, t, shade);
            // At distance, retain the silhouettes of actual stems and their bends.
            if (b % 3 === 0 && (j === rows ? i === 0 : i && j % (rows / 2) === 0)) {
              const farPoint = add(pt, mul(across, 0.74 * half * i));
              envelope.put(farPoint, n, (i + 1) * 0.5, t, t, shade);
              envelope.grassRoots.push(x, z);
            }
          }
          if (j) {
            const e = base + j * 3;
            m.quad(e - 3, e - 2, e + 1, e);
            m.quad(e - 2, e - 1, e + 2, e + 1);
            if (b % 3 === 0 && j % (rows / 2) === 0) {
              const v = farBase + 4 * j / rows;
              if (j === rows) envelope.indices.push(v - 2, v - 1, v);
              else envelope.quad(v - 2, v - 1, v + 1, v);
            }
          }
        }
        // Beyond ten metres the fold is subpixel; retain both margins and the arc.
        gridIndices(m.middleIndices, base, 2, rows, 2, 4);
        gridIndices(m.shadowIndices, base, 2, rows, 2, 5);
      }
      // Basal tillers form the low sward between the larger fans. A runner
      // branches below the surface; each exposed shoot has its own leaf arch.
      for (let v = first; v < m.vertices.length / 10; v++) m.grassRoots.push(x, z);
      const shoots = 2 + Math.floor(4 * basal());
      for (let sprout = 0; sprout < shoots; sprout++) {
        const azimuth = fanHeading + (basal() - .5) * 4.3;
        const offset = .07 + .26 * Math.sqrt(basal());
        const ax = x + Math.cos(azimuth) * offset, az = z + Math.sin(azimuth) * offset;
        const root = [ax, az];
        const fresh = basal(), count = 3 + Math.floor(3 * basal());
        for (let b = 0; b < count; b++) {
          const a = azimuth + (b % 2 ? -1 : 1) * (basal() * 1.8);
          const length = .08 + .19 * basal(), lift = .056 + .15 * fresh * basal();
          const half = .0036 + .0035 * basal(), dry = basal() < .21;
          const tone = dry ? 1.18 + .08 * basal() : .56 + .32 * fresh;
          const base = m.vertices.length / 10, cs = Math.cos(a), sn = Math.sin(a);
          for (let j = 0; j <= 4; j++) {
            const t = j * .25, reach = length * (.19 * t + .81 * t * t);
            const c = [ax + reach * cs, -.018 + lift * t + (dry ? .43 : .78) * lift * Math.sin(Math.PI * t), az + reach * sn];
            if (b === 0 && j === 2) c.root = root;
            recordBlade(clump, c, !!c.root);
            const normal = norm([-cs * lift * (1 + Math.cos(Math.PI * t) * 2),
              length * (.19 + 1.62 * t), -sn * lift * (1 + Math.cos(Math.PI * t) * 2)]);
            for (const sign of [-1, 1]) {
              const w = sign * half * (1 - .985 * t * t);
              m.put([c[0] - sn * w, c[1], c[2] + cs * w], normal, (sign + 1) / 2, t, t, tone);
              m.grassRoots.push(ax, az);
            }
          }
          gridIndices(m.indices, base, 1, 4, 1, 1);
          if (b === 0) gridIndices(m.middleIndices, base, 1, 4, 1, 2);
        }
      }
      if (k % 5 === id) {
        const spikeBase = m.vertices.length / 10;
        const a = az + 0.6,
          tip = [x + 0.18 * Math.cos(a), height * (id === 2 ? 1.72 : 1.51), z + 0.18 * Math.sin(a)];
        const base = [x, -0.013, z],
          mid = mix(base, tip, 0.69);
        mid[1] += id === 2 ? .081 : .043;
        tube(m, [base, mid, tip], 0.0024, (t) => 1 - 0.59 * t, 3, 4, rng());
        gridIndices(m.middleIndices, spikeBase, 3, 4, 1, 2);
        for (let h = 0; h < 6; h++) {
          const bud = mix(mid, tip, 0.15 + 0.153 * h),
            angle = a + 2.4 * h,
            len = 0.037 * (1 - 0.087 * h);
          const seed = rng();
          const branchBase = m.vertices.length / 10;
          if (id === 1) {
            const end = add(bud, rad(angle, len * .51, len));
            tube(m, [bud, end], .0034, (t) => .24 + .74 * Math.sin(Math.PI * t), 4, 3, seed);
            gridIndices(m.middleIndices, branchBase, 4, 3, 2, 2);
            continue;
          }
          // Loose panicles bend under the weight of alternating spikelets.
          // The ripe glumes catch side light above the blades.
          const run = (id === 2 ? .16 : .092) * (1 - .11 * h) * (.77 + .40 * seed);
          const elbow = add(bud, rad(angle, .51 * run, .42 * run));
          const end = add(bud, rad(angle + .16, run, .16 * run));
          tube(m, [bud, elbow, end], .0012, t => 1 - .58 * t, 3, 2, seed);
          gridIndices(m.middleIndices, branchBase, 3, 2, 1, 2);
          for (let j = 0; j < 3; j++) {
            const start = point([bud, elbow, end], .48 + .25 * j);
            const glume = .018 + .014 * seed + (id === 2 ? .008 : 0);
            const yaw = angle + (j % 2 ? -.61 : .48);
            const axis = norm(rad(yaw, .55, id === 2 ? -.93 : -.27));
            const glumeBase = m.vertices.length / 10;
            blade(m, start, axis, rad(yaw + Math.PI / 2, 1, .16), glume, .0058 + .0031 * seed,
              {rows: 3, fold: .63, twist: .39, curl: -.14, shade: 1.12 + .14 * seed});
            if (j !== 1) gridIndices(m.middleIndices, glumeBase, 2, 3, 2, 2);
          }
        }
        for (let v = spikeBase; v < m.vertices.length / 10; v++) m.grassRoots.push(x, z);
      }
    }
    return { leaves: m, wood: null, tufts: clumps, envelope };
  }
  function fern(id, detailed = false) {
    const sword = id === 1;
    // Mix peaks and notches along each toothed edge to preserve its apparent width.
    const coarseRows = sword ? [3, 5] : [1, 4, 9];
    const rng = random(741 + id * 553),
      leaves = new Mesh(),
      wood = new Mesh();
    if (!detailed) leaves.middleIndices = [];
    for (let j = 0; j < 7 + id; j++) {
      const a = j * 2.39996 + rng() * 0.58,
        run = (sword ? 0.62 : 0.34) + (sword ? 0.59 : 0.52) * rng(),
        rise = (sword ? 0.46 : 0.29) + (sword ? 0.48 : 0.36) * rng(),
        curl = 0.62 + 0.53 * rng(),
        veer = (rng() - 0.5) * 0.42;
      const old = j === (id + 3) % (7 + id) || (id === 2 && j === 7);
      const juvenile = !old && (j + id) % 4 === 1;
      const sweep = old ? 1.24 : juvenile ? .66 : 1;
      const height = rise * (old ? .51 : juvenile ? 1.17 : 1);
      const age = old ? .63 + .30 * hash(id, j, 829) : .08 + .17 * hash(id, j, 829);
      const centre = (t) =>
        rad(
          a + veer * t + 0.08 * Math.sin(t * 4 + j),
          0.028 + run * sweep * t ** 1.43,
          height * (Math.sin(t * (1.64 + curl * 0.6)) - (old ? .62 : .17) * t ** 3) - 0.016,
        );
      const path = Array.from({ length: 7 }, (_, i) => centre(i / 6));
      tube(wood, path, 0.0045, (t) => 1 - 0.89 * t, 4, 8, rng());
      const pairs = (sword ? 19 : 10) + Math.floor(rng() * 5);
      for (let k = 0; k < pairs; k++)
        for (const side of [-1, 1]) {
          const t = 0.15 + (0.8 * (k + (side + 1) * 0.13)) / pairs;
          const yaw = a + veer * t + side * (1.2 - 0.45 * t + 0.09 * Math.sin(j + k * 2.4)),
            len = (0.083 + 0.134 * Math.sin(Math.PI * t)) * (1 - 0.67 * t) * (0.85 + 0.31 * rng());
          const origin = centre(t),
            dir = norm(rad(yaw, 1, 0.42 - 0.83 * t + 0.18 * side * Math.sin(3 * t + j))),
            wing = rad(yaw + Math.PI / 2, 1, 0.12 * side);
          const width = len * (0.26 + 0.072 * rng()) * (juvenile ? .77 : 1);
          const tone = .63 + .33 * t + .10 * Math.sin(a) + (juvenile ? .13 : 0);
          // The first surface channel is otherwise unused by herb blades.
          // Track senescence independently from their vein relief and pigment.
          const aging = age * (.56 + .44 * t);
          if (sword) {
            // A sword fern has a single rank of glossy pinnae, each with a
            // basal auricle, a toothed lamina and a tapered, slightly rolled tip.
            const count = detailed ? 14 : 7;
            blade(leaves, origin, dir, wing, len * 1.14, width * 0.82, {
              curl: -0.2,
              twist: side * 0.28,
              fold: 0.32,
              lobes: detailed ? 18 : 7,
              rows: count,
              coarseRows: detailed ? null : coarseRows,
              shade: tone, flex: aging,
            });
            if (detailed)
              blade(
                leaves,
                add(origin, mul(dir, len * 0.16)),
                rad(yaw + side * 0.94, 1, 0.37),
                wing,
                len * 0.26,
                width * 0.51,
                { curl: 0.12, twist: side * 0.14, fold: 0.28, rows: 4, shade: tone, flex: aging },
              );
            continue;
          }
          if (!detailed) {
            blade(leaves, origin, dir, wing, len, width, {
              curl: -0.13,
              twist: 0.21 * side,
              fold: 0.19,
              lobes: 15,
              rows: 12,
              coarseRows,
              shade: tone, flex: aging,
            });
            continue;
          }
          const tip = add(origin, mul(dir, len)),
            pinShade = tone;
          blade(leaves, origin, dir, wing, len, len * 0.064, {
            curl: -0.08,
            twist: 0,
            fold: 0.19,
            rows: 4,
            shade: pinShade, flex: aging,
          });
          const segments = 5 + Math.floor(4 * Math.sin(t * Math.PI));
          for (let b = 0; b < segments; b++)
            for (const flank of [-1, 1]) {
              const f = (b + 0.38 + (flank + 1) * 0.12) / segments;
              const base = mix(origin, tip, f),
                az = yaw + flank * (0.97 - 0.43 * f);
              const bladeLen = len * (0.205 + 0.21 * Math.sin(f * Math.PI)) * (1 - 0.46 * f);
              blade(
                leaves,
                base,
                rad(az, 1, 0.18 - 0.41 * t),
                rad(az + Math.PI / 2, 1, flank * 0.16),
                bladeLen,
                bladeLen * (0.44 + 0.14 * t),
                {
                  curl: -0.1,
                  twist: 0.17 * flank,
                  fold: 0.12,
                  pointed: true, rows: 3,
                  shade: pinShade * (0.88 + 0.13 * f), flex: aging,
                },
              );
            }
        }
    }
    return { leaves, wood };
  }

  function sapling(id) {
    const rng = random(3612 + id * 73),
      leaves = new Mesh(),
      wood = new Mesh();
    const h = 0.52 + 0.42 * id;
    const trunk = [
      [0, -0.02, 0],
      [0.055, h * 0.31, -0.03],
      [-0.03, h * 0.72, 0.04],
      [-0.09, h, 0.07],
    ];
    tube(wood, trunk, 0.019, (t) => 1 - 0.92 * t, 6, 8, rng());
    for (let j = 0; j < 11; j++) {
      const t = 0.13 + j * 0.079,
        start = point(trunk, t),
        a = j * 2.399 + rng() * 0.7;
      const run = (0.14 + 0.17 * (1 - t)) * (0.72 + rng() * 0.5),
        end = add(start, rad(a, run, 0.07 + 0.08 * rng()));
      tube(wood, [start, mix(start, end, 0.52), end], 0.005, (t) => 1 - 0.83 * t, 4, 3, rng());
      for (let k = 0; k < 5; k++) {
        const yaw = a + (k % 2 ? -1 : 1) * (0.86 + 0.21 * rng()),
          len = 0.066 + 0.08 * rng();
        blade(
          leaves,
          mix(start, end, 0.2 + 0.19 * k),
          rad(yaw, 1, 0.27 - 0.62 * rng()),
          rad(yaw + Math.PI / 2, 1, 0.55 * (rng() - 0.5)),
          len,
          len * (0.44 + 0.19 * rng()),
          {
            curl: -0.17,
            twist: 0.66 * (rng() - 0.5),
            fold: 0.22,
            rows: 6,
            shade: 0.8 + 0.3 * rng(),
          },
        );
      }
    }
    return { leaves, wood };
  }
  // Evergreen shrubs spread by rhizomes. Arching canes carry alternating leaves;
  // the understory therefore has volume and parallax between the large boles.
  function salal(id, detailed = false) {
    const rng = random(26711 + id * 421),
      leaves = new Mesh(),
      wood = new Mesh();
    if (!detailed) leaves.middleIndices = [];
    const coarseRows = detailed ? null : [1];
    for (let stem = 0; stem < 7 + id; stem++) {
      const az = stem * 2.39996 + rng() * 0.7,
        run = 0.36 + 0.63 * rng(),
        h = 0.41 + 0.69 * rng();
      const base = rad(az, 0.04 + 0.22 * rng(), -0.016);
      const axis = [
        base,
        add(base, rad(az, 0.08, h * 0.46)),
        add(base, rad(az + 0.24, run * 0.49, h * 0.85)),
        add(base, rad(az + 0.34, run, h)),
      ];
      tube(wood, axis, 0.01 + 0.004 * rng(), (t) => 1 - 0.87 * t, 4, 5, rng());
      for (let j = 0; j < 5; j++) {
        const t = 0.27 + 0.13 * j,
          start = point(axis, t),
          side = j % 2 ? 1 : -1;
        const bearing = az + side * (0.69 + 0.44 * rng()),
          length = 0.17 + 0.21 * rng();
        const tip = add(start, rad(bearing, length, 0.1 + 0.16 * rng()));
        tube(wood, [start, tip], 0.0034, (t) => 1 - 0.86 * t, 3, 1, rng());
        for (let k = 0; k < 7; k++) {
          const u = (k + 0.45) / 7,
            yaw = bearing + (k % 2 ? 1 : -1) * (1.0 - 0.49 * u + 0.23 * rng());
          const root = mix(start, tip, u),
            l = 0.074 + 0.063 * rng();
          const dir = rad(yaw, 1, 0.28 - 0.58 * rng()),
            across = rad(yaw + 1.5708, 1, 0.52 * (rng() - 0.5));
          blade(leaves, root, dir, across, l, l * (0.56 + 0.16 * rng()), {
            curl: -0.19 + 0.13 * rng(),
            twist: 0.49 * (rng() - 0.5),
            fold: 0.22,
            rows: detailed ? 11 : 2,
            coarseRows,
            shade: 0.7 + 0.23 * (j / 5) + 0.36 * rng(),
          });
        }
      }
    }
    return { wood, leaves };
  }
  function shrubCell(i, j, out) {
    const rng = random(Math.floor(hash(i, j, 841) * 4294967296)),
      x = (i + rng()) * 5.7,
      z = (j + rng()) * 5.7;
    const wet = wetness(x, z),
      patch = field(x * 0.053 + z * 0.031, z * 0.062 - x * 0.016, 687);
    const colony = smooth((patch - 0.2) / 0.57) * (1 - 0.83 * smooth((wet - 0.57) / 0.21));
    const n = Math.floor(colony * (4.4 + 6.6 * rng()) + rng());
    const bank = 0.72 + 0.56 * smooth((wet - 0.29) / 0.32);
    const spread = 1.5 + 2.25 * rng();
    for (let k = 0; k < n; k++) {
      const a = TAU * rng(),
        r = spread * Math.sqrt(rng()),
        px = x + r * Math.cos(a),
        pz = z + r * Math.sin(a);
      out.push(
        placement(
          px,
          pz,
          24 + Math.floor(rng() * 3),
          (0.61 + 0.85 * rng()) * (0.73 + 0.56 * colony) * bank * (1.13 - (0.24 * r) / spread),
          TAU * rng(),
          rng(),
        ),
      );
    }
  }
  // Redwood sorrel bears three notched leaflets at the same petiole tip.
  // Each half of a leaflet cups up from its central vein and has its own lobe.
  function rosette(id) {
    const rng = random(4686 + id * 73),
      leaves = new Mesh(),
      wood = new Mesh(),
      support = tuft(0, 0);
    leaves.middleIndices = [];
    const rows = 12, half = 5, stride = 2 * half + 1, coarseCols = [0, 2, 5, 7, 10];
    for (let j = 0; j < 7 + id; j++) {
      const a = j * 2.39996 + rng() * 0.59,
        run = 0.045 + 0.112 * rng(),
        h = 0.048 + 0.145 * rng();
      const tip = rad(a, run, h),
        stem = [[0, -0.014, 0], rad(a, run * 0.29, h * 0.59), tip];
      tube(wood, stem, 0.0018 + 0.0005 * rng(), (t) => 1 - 0.47 * t, 4, 4, rng());
      const phase = rng() * 0.67;
      for (let k = 0; k < 3; k++) {
        const yaw = a + phase + (k * TAU) / 3,
          len = (0.037 + 0.035 * rng()) * (1 + 0.12 * (id - 1));
        const tilt = 0.28 - 0.58 * rng(),
          fold = 0.14 + 0.29 * rng(),
          tone = 0.72 + 0.31 * rng();
        const side = rad(yaw + Math.PI / 2, 1, 0),
          dir = rad(yaw, 1, 0);
        const first = leaves.vertices.length / 10;
        for (let row = 0; row <= rows; row++) {
          const u = row / rows;
          for (let col = -half; col <= half; col++) {
            const v = col / half,
              edge = Math.abs(v);
            const width = (0.012 + 0.61 * Math.sin(2.36 * u) ** 0.88) * len;
            const notch = 0.25 * Math.exp(-12 * v * v) + 0.18 * edge ** 3;
            const along = len * u * (1 - u ** 3 * notch);
            const p = add(tip, add(mul(dir, along), mul(side, width * v)));
            p[1] +=
              len * (tilt * u + 0.13 * Math.sin(Math.PI * u) + fold * edge * u - 0.12 * u * u);
            const n = norm(
              add(rad(yaw, -tilt - 0.12 * Math.cos(Math.PI * u), 1), mul(side, -fold * v)),
            );
            leaves.put(p, n, 0.5 + 0.49 * v, u, 1, tone * (0.91 + 0.09 * u));
            if (!col && row === 8) recordBlade(support, p, true);
            if (row && col > -half) {
              const at = first + row * stride + col + half;
              leaves.quad(at - stride - 1, at - stride, at, at - 1);
            }
          }
        }
        // Split at the midrib so the heart-shaped notch survives at distance.
        for (let row = 0; row < rows; row += 6) {
          const top = first + row * stride, bottom = top + 6 * stride;
          for (let i = 1; i < coarseCols.length; i++) {
            const a = coarseCols[i - 1], b = coarseCols[i];
            leaves.middleIndices.push(top + a, top + b, bottom + b, top + a, bottom + b, bottom + a);
          }
        }
      }
    }
    return { leaves, wood, tufts: [support] };
  }
  // False lily-of-the-valley spreads below ground. Two heart-shaped blades
  // on successive nodes form a low, continuous canopy in sheltered patches.
  function woodLily(id) {
    const rng = random(54109 + id * 673), leaves = new Mesh(), wood = new Mesh();
    const support = tuft(0, 0);
    leaves.middleIndices = [];
    const shoots = 5 + 2 * id;
    for (let j = 0; j < shoots; j++) {
      const a = 2.4 * j + rng(), spread = .23 * Math.sqrt(rng());
      const base = rad(a, spread, -.018), h = .095 + .205 * rng();
      const stem = [base, add(base, rad(a, .012, h * .56)), add(base, rad(a + .3, h * .28, h))];
      tube(wood, stem, .0024, t => 1 - .66 * t, 3, 3, rng());
      for (let leaf = 0; leaf < 2; leaf++) {
        const root = point(stem, leaf ? 1 : .59);
        const bearing = a + leaf * 2.64 + (rng() - .5) * 1.35;
        const dir = rad(bearing, 1, 0), side = rad(bearing + Math.PI / 2, 1, 0);
        const length = (.071 + .084 * rng()) * (leaf ? .79 : 1);
        const breadth = length * (.30 + .12 * rng()), tilt = -.20 + .88 * rng();
        const roll = (rng() - .5) * .74, phase = rng() * TAU;
        const start = add(root, add(mul(dir, .019), [0, .012, 0]));
        tube(wood, [root, start], .0015, t => 1 - .38 * t, 3, 1, rng());
        const tone = .81 + .33 * rng(), first = leaves.vertices.length / 10;
        const rows = 9, cols = 6;
        function surface(t, q) {
          const sine = Math.max(0, Math.sin(Math.PI * t));
          const w = breadth * (.005 + sine ** .65 * (1.48 - .86 * t));
          const lobes = .44 * (1 - t) ** 2 * Math.sqrt(sine) * Math.abs(q) ** 1.15;
          const along = length * (t - lobes + .023 * q * sine);
          const edge = w * q * (1 + .039 * Math.sin(7 * t + phase));
          const rise = length * ((tilt + .42) * t - .64 * t * t + .072 * sine) +
            edge * roll + w * (.24 - .28 * q * q + .05 * Math.sin(8 * t + phase) * q);
          return add(start, add(mul(dir, along), add(mul(side, edge), [0, rise, 0])));
        }
        for (let row = 0; row <= rows; row++) for (let col = 0; col <= cols; col++) {
          const t = row / rows, q = col * 2 / cols - 1, v = surface(t, q);
          const n = norm(cross(sub(surface(t, q + .008), surface(t, q - .008)),
            sub(surface(Math.min(1,t+.004),q), surface(Math.max(0,t-.004),q))));
          leaves.put(v, n, col / cols, t, t, tone);
          recordBlade(support, v, col === 3 && row === 5);
        }
        gridIndices(leaves.indices, first, cols, rows, 1, 1);
        gridIndices(leaves.middleIndices, first, cols, rows, 3, 3);
      }
    }
    return { leaves, wood, tufts: [support] };
  }

  function moss(id) {
    const rng = random(70231 + 81 * id),
      m = new Mesh(),
      pads = [];
    m.middleIndices = [];
    for (let c = 0; c < 4 + id; c++) {
      const a = c * 2.39 + rng() * 0.48,
        spread = c ? 0.13 + 0.19 * rng() : 0;
      const cx = Math.cos(a) * spread,
        cz = Math.sin(a) * spread,
        w = 0.12 + 0.17 * rng(),
        l = 0.17 + 0.22 * rng(),
        h = 0.025 + 0.038 * rng(),
        ph = rng() * TAU;
      pads.push({ cx, cz, w, l, h, ph });
      const pointOnPad = (r, az) => {
        const edge =
          1 +
          0.1 * Math.sin(az * 3 + ph) +
          0.12 * Math.sin(az * 5 - ph) +
          0.047 * Math.cos(az * 9 + ph);
        const x = r * Math.cos(az) * w * edge,
          z = r * Math.sin(az) * l * edge;
        const cap = Math.max(0, 1 - r * r);
        return [
          cx + x,
          -0.017 + h * cap ** 0.94 + cap * (0.005 * Math.sin(x * 57 + ph) * Math.sin(z * 48 - ph)),
          cz + z,
        ];
      };
      const rings = 8,
        sides = 27,
        first = m.vertices.length / 10;
      for (let j = 0; j <= rings; j++)
        for (let k = 0; k <= sides; k++) {
          const r = 0.0001 + j / rings,
            az = (k * TAU) / sides,
            p = pointOnPad(r, az);
          const n = norm(
            cross(
              sub(pointOnPad(r, az + 0.003), pointOnPad(r, az - 0.003)),
              sub(pointOnPad(r + 0.003, az), pointOnPad(Math.max(0.00001, r - 0.003), az)),
            ),
          );
          m.put(p, n, p[0], p[2], 0, 0.7 + 0.39 * Math.max(0, 1 - r * r));
          if (j && k) {
            let v = first + j * (sides + 1) + k;
            m.quad(v - sides - 2, v - sides - 1, v, v - 1);
          }
        }
      // At ground level these millimetre shoots resolve into the moss material.
      gridIndices(m.middleIndices, first, sides, rings, 2, 2);
      for (let k = 0; k < 48; k++) {
        const az = rng() * TAU,
          r = Math.sqrt(rng()) * 0.95,
          p = pointOnPad(r, az);
        const dir = rad(az, 0.55, 0.73),
          side = rad(az + Math.PI / 2, 1, 0);
        blade(m, p, dir, side, 0.004 + 0.007 * rng(), 0.0015 + 0.002 * rng(), {
          curl: -0.08,
          twist: 0,
          fold: 0.2,
          rows: 2,
          shade: 0.93,
        });
      }
    }
    return { leaves: m, wood: null, pads };
  }
  function fallenTwig(id) {
    const rng = random(9791 + 855 * id),
      m = new Mesh(),
      len = 0.34 + id * 0.15;
    const spine = [
      [-0.45 * len, 0.009, -0.03],
      [-0.14 * len, 0.035, 0.03],
      [0.19 * len, 0.029, -0.02],
      [0.55 * len, 0.009, 0.07],
    ];
    tube(m, spine, 0.01 + id * 0.002, (t) => 1 - 0.67 * t, 6, 6, rng());
    for (let j = 0; j < 3; j++) {
      const base = point(spine, 0.22 + 0.21 * j),
        end = add(base, [0.13, 0.016, (j % 2 ? 1 : -1) * (0.07 + 0.07 * rng())]);
      tube(m, [base, mix(base, end, 0.48), end], 0.0045, (t) => 1 - 0.83 * t, 4, 4, rng());
    }
    return { leaves: m, wood: null };
  }
  // Wind-thrown oak: a tapered bole, old broken limbs and irregular splinters.
  const logSpine = (x) => [
    x,
    0.19 + 0.075 * Math.cos(1.18 * x),
    0.063 * x * x + 0.11 * Math.sin(1.19 * x),
  ];
  const logRadius = (x) => 0.225 - 0.037 * x;
  function windthrow() {
    const m = new Mesh(),
      rng = random(92371);
    const path = Array.from({ length: 11 }, (_, i) => logSpine(-2.5 + 0.5 * i));
    tube(m, path, 1, (t) => logRadius(-2.5 + 5 * t), 22, 30, 0.78);
    const stud = (path, r) => tube(m, path, r, (t) => 0.06 + 0.94 * (1 - t) ** 0.64, 10, 10, rng());
    const heel = logSpine(-2.26);
    const rim = [],
      sides = 32;
    for (let j = 0; j < 5; j++)
      for (let k = 0; k <= sides; k++) {
        const a = (k * TAU) / sides,
          f = j / 4,
          c = Math.cos(a),
          sn = Math.sin(a);
        const tear =
          0.47 +
          0.78 * Math.exp((Math.cos(a - 0.6) - 1) * 6) +
          0.32 * Math.exp((Math.cos(a + 1.47) - 1) * 11) +
          0.1 * Math.sin(7 * a) +
          0.075 * Math.sin(13 * a);
        const r = (0.3 - 0.13 * f) * (1 + 0.14 * Math.sin(5 * a + 0.8 * f));
        const p = [
          heel[0] - 0.19 * f + r * c,
          heel[1] - 0.21 + f * tear,
          heel[2] + 0.17 * f + r * sn,
        ];
        const i = m.put(
          p,
          norm([c, 0.13 + 0.1 * f, sn]),
          k / sides,
          p[1] * 0.69,
          0,
          0.8 + 0.13 * Math.sin(3 * a),
        );
        if (k && j) m.quad(i - sides - 2, i - 1, i, i - sides - 1);
        if (j === 4) rim.push(p);
      }
    const centre = [heel[0] - 0.17, heel[1] + 0.19, heel[2] + 0.15];
    for (let k = 0; k < sides; k++) {
      const p = rim[k],
        q = rim[k + 1],
        n = norm(cross(sub(q, centre), sub(p, centre)));
      const indices = [centre, q, p].map((v) => m.put(v, n, v[0], v[2], 0, -0.46));
      m.indices.push(...indices);
    }
    for (let k = 0; k < 6; k++) {
      const a = (TAU * k) / 6 + 0.27 * rng(),
        out = 0.39 + 0.46 * rng();
      stud(
        [
          heel,
          add(heel, [-0.18, 0.12 + Math.sin(a) * 0.18, Math.cos(a) * out * 0.57]),
          add(heel, [-0.41 - rng() * 0.32, 0.18 + 0.4 * Math.sin(a), Math.cos(a) * out]),
        ],
        0.08 + 0.095 * rng(),
      );
    }
    for (const [x, dir, h, l] of [
      [-1.2, -1, 0.62, 0.72],
      [0.42, 1, 0.41, 0.66],
      [1.37, -1, 0.31, 0.46],
    ]) {
      const p = logSpine(x);
      stud(
        [p, add(p, [l * 0.53, h * 0.31, dir * l * 0.3]), add(p, [l, h, dir * l])],
        0.082 + 0.046 * rng(),
      );
    }
    for (let k = 0; k < 20; k++) {
      const a = (k * TAU) / 20,
        r = logRadius(2.5) * (0.5 + 0.42 * rng()),
        base = add(logSpine(2.42), [0, r * Math.cos(a), r * Math.sin(a)]);
      const length = 0.04 + 0.16 * rng() ** 1.7,
        first = m.vertices.length / 10;
      stud([base, add(base, [length, 0.014, 0.022 * Math.sin(a)])], 0.021 + 0.027 * rng());
      for (let j = first * 10 + 9; j < m.vertices.length; j += 10) m.vertices[j] = -0.7;
    }
    return { leaves: m, wood: null };
  }
  // Bank stones have an irregular footprint and a flattened, weathered crown.
  // The polar surface is also the contact surface for blown litter.
  function stoneRadius(a, k) {
    return (
      1 +
      0.1 * Math.sin(3 * a + 0.8 * k) +
      0.095 * Math.cos(5 * a - 0.6 * k) +
      0.038 * Math.sin(8 * a + 0.9)
    );
  }
  function stoneCap(f, a, k) {
    const top = Math.max(0, 1 - f ** 2.7);
    return (
      -0.035 +
      top ** 0.61 *
        (0.47 +
          0.05 * k +
          0.075 * f * Math.sin(2 * a + k) +
          0.042 * Math.cos(5 * f + Math.cos(a + 0.5 * k)))
    );
  }
  function bankStone(k) {
    const mesh = new Mesh(),
      rings = 10,
      sides = 33;
    const face = (f, a) => {
      const q = f * stoneRadius(a, k);
      return [q * Math.cos(a), stoneCap(f, a, k), q * (0.71 + 0.045 * k) * Math.sin(a)];
    };
    for (let j = 0; j <= rings; j++)
      for (let i = 0; i <= sides; i++) {
        const f = 0.0001 + (0.9999 * j) / rings,
          a = (i * TAU) / sides,
          p = face(f, a);
        const around = sub(face(f, a + 0.004), face(f, a - 0.004));
        const radial = sub(face(Math.min(1, f + 0.002), a), face(Math.max(0.00001, f - 0.002), a));
        const n = norm(cross(around, radial));
        mesh.put(p, n, p[0], p[2], 0, 0.92 + 0.06 * Math.cos(a * 3 + k));
        if (j && i) {
          const q = j * (sides + 1) + i;
          mesh.quad(q - sides - 2, q - 1, q, q - sides - 1);
        }
      }
    return { leaves: mesh, wood: null };
  }
  // Collision reads the same streamed instances and local surfaces as the renderer.
  function debrisHeight(x, z, objects) {
    let top = 0;
    if (!objects) return top;
    for (const o of objects) {
      const dx = (x - o.x) / o.size,
        dz = (z - o.z) / o.size;
      const u = o.cs * dx + o.sn * dz,
        v = o.cs * dz - o.sn * dx;
      if (o.type === 20) {
        if (Math.abs(u) > 2.5 || Math.abs(v) > 0.8) continue;
        const spine = logSpine(u),
          r = logRadius(u),
          d = v - spine[2];
        if (Math.abs(d) < r) top = Math.max(top, (spine[1] + Math.sqrt(r * r - d * d)) * o.size);
      } else {
        const k = o.type - 21,
          side = v / (0.71 + 0.045 * k),
          a = Math.atan2(side, u);
        const f = Math.hypot(u, side) / stoneRadius(a, k);
        if (f < 1) top = Math.max(top, stoneCap(f, a, k) * o.size);
      }
    }
    return top;
  }

  function terrain() {
    const m = new Mesh(),
      n = 172;
    for (let z = 0; z <= n; z++)
      for (let x = 0; x <= n; x++) {
        // Concentrate triangles around the observer, with a continuous outer skirt.
        const warp = (i) => {
          let u = (i - n / 2) / (n / 2);
          return 35 * u + 135 * u ** 3 + 216 * u ** 7;
        };
        m.put([warp(x), 0, warp(z)], [0, 1, 0], 0, 0, 0, 1);
        if (x && z) {
          let k = z * (n + 1) + x;
          m.quad(k - n - 2, k - 1, k, k - n - 1);
        }
      }
    return m;
  }
  // Build one hierarchy per species from the rings used to draw its wood.
  // Instances share it. Leaves and fine terminal growth can mingle in a canopy.
  function finishStructure(id, wood, foliage) {
    const spheres = wood.structure;
    delete wood.structure;
    let reach = 0,
      top = 0;
    for (const p of spheres) {
      reach = Math.max(reach, Math.hypot(p.x, p.z) + p.r);
      top = Math.max(top, p.y + p.r);
    }
    function enclose(points) {
      if (points.length === 1) return points[0];
      let x0 = Infinity,
        x1 = -Infinity,
        y0 = Infinity,
        y1 = -Infinity,
        z0 = Infinity,
        z1 = -Infinity;
      for (const p of points) {
        x0 = Math.min(x0, p.x - p.r);
        x1 = Math.max(x1, p.x + p.r);
        y0 = Math.min(y0, p.y - p.r);
        y1 = Math.max(y1, p.y + p.r);
        z0 = Math.min(z0, p.z - p.r);
        z1 = Math.max(z1, p.z + p.r);
      }
      const x = (x1 + x0) * 0.5,
        y = (y1 + y0) * 0.5,
        z = (z1 + z0) * 0.5;
      const axis = x1 - x0 > y1 - y0 && x1 - x0 > z1 - z0 ? 'x' : y1 - y0 > z1 - z0 ? 'y' : 'z';
      let r = 0;
      for (const p of points) r = Math.max(r, Math.hypot(p.x - x, p.y - y, p.z - z) + p.r);
      points.sort((a, b) => a[axis] - b[axis]);
      const mid = points.length >> 1;
      return { x, y, z, r, left: enclose(points.slice(0, mid)), right: enclose(points.slice(mid)) };
    }
    let projectedArea = 0;
    let bottom = Infinity,
      tip = 0,
      radius = 0;
    for (const mesh of foliage) {
      const v = mesh.vertices;
      for (let i = 0; i < v.length; i += 10) {
        bottom = Math.min(bottom, v[i + 1]);
        tip = Math.max(tip, v[i + 1]);
        radius = Math.max(radius, Math.hypot(v[i], v[i + 2]));
      }
      // Horizontal projection of every spray triangle, including internal
      // overlaps. Apply the needle/leaf coverage when estimating optical depth.
      const indices = mesh.indices;
      for (let i = 0; i < indices.length; i += 3) {
        const a = 10 * indices[i],
          b = 10 * indices[i + 1],
          c = 10 * indices[i + 2];
        projectedArea +=
          0.5 *
          Math.abs((v[b] - v[a]) * (v[c + 2] - v[a + 2]) - (v[b + 2] - v[a + 2]) * (v[c] - v[a]));
      }
    }
    structures[id] = {
      root: enclose(spheres),
      reach,
      top,
      crown: {
        height: (bottom + tip) * 0.5,
        depth: (tip - bottom) * 0.5,
        radius,
        extinction:
          id < 6
            ? 2.2
            : Math.min(4.4, Math.max(0.95, (0.35 * projectedArea) / (Math.PI * radius * radius))),
      },
    };
  }
  const treeTypes = 12,
    maxTreeSize = 1.15,
    treeSpacing = 7.4;
  function reach(o) {
    const s = structures[o.type],
      height = s.top * o.size;
    return s.reach * o.size + 0.00325 * stemLever(height) + 0.42;
  }
  function treesConflict(a, b) {
    const dx = b.x - a.x,
      dz = b.z - a.z,
      dy = b.y - a.y,
      d2 = dx * dx + dz * dz;
    if (d2 < (1.8 * (a.size + b.size)) ** 2) return true;
    if (d2 > (reach(a) + reach(b)) ** 2) return false;
    const ac = Math.cos(a.angle),
      as = Math.sin(a.angle),
      bc = Math.cos(b.angle),
      bs = Math.sin(b.angle);
    function overlap(p, q) {
      const ra = p.r * a.size,
        rb = q.r * b.size;
      const py = p.y * a.size,
        qy = q.y * b.size,
        y = dy + qy - py,
        sum = ra + rb;
      if (Math.abs(y) > sum) return false;
      const x = dx + (bc * q.x - bs * q.z) * b.size - (ac * p.x - as * p.z) * a.size;
      const z = dz + (bs * q.x + bc * q.z) * b.size - (as * p.x + ac * p.z) * a.size;
      // Main wind lean is positive along the same axis for both trees. Its
      // maximum relative offset is bounded by the higher of the two bends.
      const h = Math.max(0, py + ra, qy + rb);
      const flex = Math.min(1, Math.max(0, (h - 0.4) / 3.6));
      const wind =
        0.00325 * stemLever(h) +
        0.039 *
          flex *
          flex *
          (3 - 2 * flex) *
          (Math.min(10, Math.hypot(p.x, p.z) * a.size + ra) +
            Math.min(10, Math.hypot(q.x, q.z) * b.size + rb));
      if (x * x + y * y + z * z > (sum + wind + 0.06) ** 2) return false;
      if (p.left && (!q.left || ra >= rb)) return overlap(p.left, q) || overlap(p.right, q);
      if (q.left) return overlap(p, q.left) || overlap(p, q.right);
      return true;
    }
    return overlap(structures[a.type].root, structures[b.type].root);
  }
  // Downsample actual foliage positions into overlapping groups of branch tips.
  // Each group becomes an extinction volume for the outer optical shadow map.
  function opticalTree(model) {
    const mesh = new Mesh(),
      groups = new Map(),
      top = model.h;
    for (const leaves of [model.leaves, model.lowCards]) {
      const v = leaves.vertices;
      for (let i = 0; i < v.length; i += 40) {
        const x = v[i],
          y = v[i + 1],
          z = v[i + 2];
        const tier = Math.floor((7 * y) / top),
          a = Math.atan2(z, x) + Math.PI;
        const key = tier * 8 + Math.min(7, Math.floor((8 * a) / TAU));
        let g = groups.get(key);
        if (!g) {
          g = { sum: [0, 0, 0], sq: [0, 0, 0], n: 0 };
          groups.set(key, g);
        }
        for (let k = 0; k < 3; k++) {
          const value = v[i + k];
          g.sum[k] += value;
          g.sq[k] += value * value;
        }
        g.n++;
      }
    }
    for (const { sum, sq, n } of groups.values()) {
      const c = sum.map((v) => v / n),
        r = sq.map((v, k) => 0.25 + 1.88 * Math.sqrt(Math.max(0, v / n - c[k] ** 2)));
      const base = mesh.vertices.length / 10;
      for (let j = 0; j <= 4; j++)
        for (let i = 0; i <= 7; i++) {
          const a = (TAU * i) / 7,
            b = (Math.PI * j) / 4,
            normal = [Math.cos(a) * Math.sin(b), Math.cos(b), Math.sin(a) * Math.sin(b)];
          mesh.put(
            c.map((v, k) => v + r[k] * normal[k]),
            normal,
            0,
            0,
            0,
            0.34 + Math.min(0.23, n * 0.00042),
          );
          if (i && j) {
            const end = base + j * 8 + i;
            mesh.quad(end - 9, end - 8, end, end - 1);
          }
        }
    }
    const stemRadius = model.radius;
    tube(
      mesh,
      [
        [0, 0, 0],
        [0.04, 0.4 * top, 0.12],
        [0.22, 0.8 * top, 0.16],
      ],
      stemRadius,
      (t) => 1 - 0.88 * t,
      8,
      4,
      2,
    );
    return mesh;
  }
  // Integrate diffuse daylight through projected crown ellipsoids. Optical
  // depths add where crowns overlap. This long-term field controls recruitment
  // independently of the visitor's chosen hour or tile loading order.
  const skyRays = [
    [0, 0, 0.28],
    [0.43, 0.08, 0.18],
    [-0.43, -0.08, 0.18],
    [-0.08, 0.43, 0.18],
    [0.08, -0.43, 0.18],
  ];
  const skyReach = 62;
  function crownShadows(o, visit) {
    const c = structures[o.type].crown,
      height = c.height * o.size,
      depth = c.depth * o.size,
      r = c.radius * o.size;
    for (let k = 0; k < skyRays.length; k++) {
      const [sx, sz] = skyRays[k],
        len = Math.hypot(sx, sz);
      const major = Math.hypot(r, depth * len);
      visit(
        k,
        o.x - height * sx,
        o.z - height * sz,
        major,
        r,
        len ? sx / len : 1,
        len ? sz / len : 0,
        c.extinction,
      );
    }
  }
  function transmission(opacity) {
    let e = 0;
    for (let k = 0; k < skyRays.length; k++) e += skyRays[k][2] * Math.exp(-opacity[k]);
    return e;
  }
  function opticalDepth(dx, dz, a, b, c, s, extinction) {
    const u = (dx * c + dz * s) / a,
      v = (dz * c - dx * s) / b;
    return extinction * Math.sqrt(Math.max(0, 1 - u * u - v * v));
  }
  function exposureAt(x, z, stand) {
    const depths = [0, 0, 0, 0, 0];
    for (const tree of stand)
      crownShadows(tree, (k, cx, cz, a, b, c, s, extinction) => {
        depths[k] += opticalDepth(x - cx, z - cz, a, b, c, s, extinction);
      });
    return transmission(depths);
  }
  function finishBuild(job) {
    let part = job.next();
    while (!part.done) part = job.next();
    return part.value;
  }
  function skyMap(stand, cx, cz) {
    return finishBuild(buildSkyMap(stand, cx, cz));
  }
  function* buildSkyMap(stand, cx, cz, previous) {
    const n = 112,
      spacing = 3,
      left = spacing * (Math.floor(cx / spacing) - n / 2),
      top = spacing * (Math.floor(cz / spacing) - n / 2);
    const data = new Uint8Array(2 * n * n);
    // All cells sample the same world grid and have complete crown coverage.
    // Only the incoming strips need new optical depths.
    const dx = previous ? (previous.area[0] + spacing / 2 - left) / spacing : n;
    const dz = previous ? (previous.area[1] + spacing / 2 - top) / spacing : n;
    const x0 = Math.max(0, dx), x1 = Math.min(n, dx + n);
    const z0 = Math.max(0, dz), z1 = Math.min(n, dz + n);
    if (x0 < x1) {
      for (let j = z0; j < z1; j++) {
        const from = 2 * ((j - dz) * n + x0 - dx);
        data.set(previous.data.subarray(from, from + 2 * (x1 - x0)), 2 * (j * n + x0));
      }
    }
    const layers = skyRays.map(() => new Float32Array(n * n));
    const broadleaf = new Float32Array(n * n);
    for (let i = 0; i < stand.length; i++) {
      if (i && i % 32 === 0) yield;
      const o = stand[i];
      if (
        o.x < left - skyReach ||
        o.x > left + n * spacing + skyReach ||
        o.z < top - skyReach ||
        o.z > top + n * spacing + skyReach
      )
        continue;
      crownShadows(o, (k, x, z, a, b, c, s, extinction) => {
        const imin = Math.max(0, Math.ceil((x - a - left) / spacing));
        const imax = Math.min(n - 1, Math.floor((x + a - left) / spacing));
        const jmin = Math.max(0, Math.ceil((z - a - top) / spacing));
        const jmax = Math.min(n - 1, Math.floor((z + a - top) / spacing));
        if (imin >= x0 && imax < x1 && jmin >= z0 && jmax < z1) return;
        for (let j = jmin; j <= jmax; j++)
          for (let i = imin; i <= imax; i++) {
            if (i >= x0 && i < x1 && j >= z0 && j < z1) continue;
            const depth = opticalDepth(
              left + i * spacing - x,
              top + j * spacing - z,
              a,
              b,
              c,
              s,
              extinction,
            );
            layers[k][j * n + i] += depth;
            if (o.type < 6) broadleaf[j * n + i] += skyRays[k][2] * depth;
          }
      });
    }
    for (let i = 0; i < n * n; i++) {
      if (i && i % 512 === 0) yield;
      const x = i % n, z = Math.floor(i / n);
      if (x >= x0 && x < x1 && z >= z0 && z < z1) continue;
      let open = 0, crowns = 0;
      for (let k = 0; k < layers.length; k++) {
        open += skyRays[k][2] * Math.exp(-layers[k][i]);
        crowns += skyRays[k][2] * layers[k][i];
      }
      data[2 * i] = Math.round(255 * open);
      data[2 * i + 1] = Math.round(255 * (.045 + broadleaf[i]) / (.40 + crowns));
    }
    function sample(x, z) {
      const u = Math.max(0, Math.min(n - 1.001, x / spacing - left / spacing)),
        v = Math.max(0, Math.min(n - 1.001, z / spacing - top / spacing));
      const i = Math.floor(u),
        j = Math.floor(v),
        f = u - i,
        g = v - j;
      return (
        ((1 - g) * (data[2 * (j * n + i)] * (1 - f) + data[2 * (j * n + i + 1)] * f) +
          g * (data[2 * ((j + 1) * n + i)] * (1 - f) + data[2 * ((j + 1) * n + i + 1)] * f)) /
        255
      );
    }
    return { data, n, area: [left - spacing * 0.5, top - spacing * 0.5, n * spacing], sample };
  }
  function placement(x, z, type, size, angle, seed) {
    return { x, y: ground(x, z), z, type, size, angle, seed };
  }
  function candidate(i, j, subtree) {
    const s = subtree ? 25 : 0;
    const x = (i + 0.12 + 0.77 * hash(i, j, 11 + s)) * 7.4,
      z = (j + 0.12 + 0.77 * hash(i, j, 12 + s)) * 7.4;
    const wet = wetness(x, z),
      open = smooth((wet - 0.49) / 0.225);
    const stand = field(0.025 * x + 0.011 * z, 0.024 * z - 0.009 * x, 67);
    const chance = subtree
      ? (0.009 + 0.008 * stand) * (1 - 0.68 * open)
      : (0.76 + 0.16 * stand) * (1 - 0.74 * open);
    if (hash(i, j, 63 + s) >= chance) return null;
    const pines = smooth((0.49 - wet) / 0.24) * (0.17 + 0.6 * field(0.021 * x, 0.021 * z, 71));
    const birches = smooth((wet - 0.32) / 0.29) * 0.59;
    const species = hash(i, j, 461 + s);
    let type =
      species < pines
        ? 6
        : species < pines + birches
          ? hash(i, j, 89 + s) < 0.55
            ? 1
            : 4
          : Math.floor(hash(i, j, 13 + s) * 6);
    const cohort = hash(i, j, 215 + s);
    if (subtree) type = cohort < 0.75 ? 6 : type;
    else if (cohort < 0.68 + 0.06 * (1 - open)) type = hash(i, j, 872) < 0.44 ? 8 : 7;
    else if (cohort < 0.991 - 0.043 * open) type = 6;
    if (type >= 6 && hash(i, j, 592 + s) < 0.48) type += 3;
    return placement(
      x,
      z,
      type,
      subtree ? 0.39 + 0.22 * hash(i, j, 17) : 0.91 + (maxTreeSize - 0.91) * hash(i, j, 15),
      hash(i, j, 14 + s) * TAU,
      hash(i, j, 26 + s),
    );
  }
  function maxReach() {
    let r = 0;
    for (let id = 0; id < treeTypes; id++) {
      if (!structures[id]) tree(id);
      r = Math.max(r, reach({ type: id, size: maxTreeSize }));
    }
    return r;
  }
  // Thinning proceeds from older to younger canopy cohorts, using a bounded
  // neighbourhood so streamed tiles agree without knowing the load order.
  const adultCohort = (tree) => Math.min(3, Math.floor((1 - tree.seed) * 4));
  const saplingCohort = 4;
  // Only established canopy trees shade the next generation of saplings.
  function standSampler() {
    const radius = maxReach(),
      seeds = [new Map(), new Map()],
      selected = Array.from({ length: saplingCohort + 1 }, () => new Map());
    function cached(map, i, j, build) {
      const key = i + ',' + j;
      if (!map.has(key)) map.set(key, build());
      return map.get(key);
    }
    function seed(i, j, young) {
      return cached(seeds[Number(young)], i, j, () => candidate(i, j, young));
    }
    function visit(o, r, test) {
      for (
        let v = Math.floor((o.z - r) / treeSpacing);
        v <= Math.floor((o.z + r) / treeSpacing);
        v++
      )
        for (
          let u = Math.floor((o.x - r) / treeSpacing);
          u <= Math.floor((o.x + r) / treeSpacing);
          u++
        )
          if (test(u, v)) return true;
      return false;
    }
    function wins(o, i, j, stage) {
      const young = stage === saplingCohort;
      const blocked = visit(o, reach(o) + radius, (u, v) => {
        if (u === i && v === j) return false;
        const n = seed(u, v, young);
        if (!n || (!young && adultCohort(n) !== stage)) return false;
        if (n.seed < o.seed || (n.seed === o.seed && (v < j || (v === j && u < i)))) return false;
        return treesConflict(o, n);
      });
      if (blocked) return null;
      if (
        stage > 0 &&
        visit(o, reach(o) + radius, (u, v) => {
          const n = seed(u, v, false);
          if (!n || adultCohort(n) >= stage || !treesConflict(o, n)) return false;
          return !!treeAt(u, v, adultCohort(n));
        })
      )
        return null;
      if (young) {
        const neighbours = [];
        visit(o, skyReach, (u, v) => {
          const n = seed(u, v, false);
          if (n && treeAt(u, v, adultCohort(n))) neighbours.push(n);
        });
        const light = exposureAt(o.x, o.z, neighbours);
        const minimum = coniferForm(o.type) === 0 ? 0.13 : 0.35;
        if (hash(i, j, 992) > smooth((light - minimum) / (0.88 - minimum))) return null;
      }
      return o;
    }
    function treeAt(i, j, stage) {
      return cached(selected[stage], i, j, () => {
        const o = seed(i, j, stage === saplingCohort);
        if (!o || (stage < saplingCohort && adultCohort(o) !== stage)) return null;
        return wins(o, i, j, stage);
      });
    }
    return (i, j, young) => {
      if (young) return treeAt(i, j, saplingCohort);
      const o = seed(i, j, false);
      return o && treeAt(i, j, adultCohort(o));
    };
  }
  function getTree(i, j, young = false) {
    return standSampler()(i, j, young);
  }
  function treeCell(i, j, items, sample) {
    const adult = sample(i, j, false), young = sample(i, j, true);
    if (adult) items.push(adult);
    if (young) items.push(young);
  }
  function treeTile(u, v, sample = standSampler()) {
    const result = [];
    for (let j = v * 6; j < (v + 1) * 6; j++)
      for (let i = u * 6; i < (u + 1) * 6; i++)
        treeCell(i, j, result, sample);
    return result;
  }
  // Outcrops, windthrows and fern colonies have their own extent within a stand.
  function features(i, j, out) {
    const rng = random(Math.floor(hash(i, j, 736) * 4294967296));
    const x = (i + 0.16 + 0.68 * rng()) * 13,
      z = (j + 0.16 + 0.68 * rng()) * 13;
    const wet = wetness(x, z),
      edge = 1 - Math.min(1, Math.abs(wet - 0.51) * 4);
    const addFeature = (px, pz, type, size, angle) => {
      const o = placement(px, pz, type, size, angle, rng());
      if (type >= 20) {
        o.cs = Math.cos(angle);
        o.sn = Math.sin(angle);
      }
      out.push(o);
    };
    if (rng() < 0.055 + 0.19 * edge && wet < 0.7)
      addFeature(x, z, 20, 0.72 + 0.84 * rng(), TAU * rng());
    if (rng() < 0.11 + 0.3 * edge) {
      const axis = rng() * TAU,
        count = 2 + Math.floor(5 * rng());
      for (let k = 0; k < count; k++) {
        const along = (rng() - 0.5) * 4,
          cross = (rng() - 0.5) * 1.8;
        addFeature(
          x + along * Math.cos(axis) - cross * Math.sin(axis),
          z + along * Math.sin(axis) + cross * Math.cos(axis),
          21 + Math.floor(rng() * 3),
          (0.32 + 0.94 * rng()) * (1 - (0.44 * k) / count),
          rng() * TAU,
        );
      }
    }
    if (rng() < 0.14 + 0.49 * edge && wet < 0.69) {
      const count = 4 + Math.floor(7 * rng());
      for (let k = 0; k < count; k++) {
        const a = TAU * rng(),
          r = 2.7 * Math.sqrt(rng());
        addFeature(
          x + r * Math.cos(a),
          z + r * Math.sin(a),
          Math.floor(3 * rng()),
          0.91 + 0.99 * rng(),
          rng() * TAU,
        );
      }
    }
  }
  return {
    tree,
    treeTypes,
    opticalTree,
    coniferForm,
    skyMap,
    buildSkyMap,
    finishBuild,
    exposureAt,
    maxTreeSize,
    stemLever,
    fern,
    sapling,
    salal,
    shrubCell,
    sedge,
    meadowGrass,
    woodLily,
    meadow,
    rosette,
    moss,
    fallenTwig,
    windthrow,
    wetness,
    field,
    bankStone,
    features,
    debrisHeight,
    dryLeaf,
    terrain,
    ground,
    hash,
    getTree,
    treeTile,
    treeCell,
    standSampler,
    treesConflict,
    windPulse,
    gust,
    crownBend,
    random,
    Mesh,
  };
})();
