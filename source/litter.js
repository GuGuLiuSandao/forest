// Fixed-step simulation. Cells retain displaced leaves while the viewer walks between them.
class ForestLitter {
  constructor() {
    this.cells = new Map();
    this.sources = [];
    this.active = [];
    this.accumulator = 0;
    this.cellSize = 3;
    this.region = '';
    this.targetRegion = '';
    this.missingCells = [];
    this.borderCells = [];
    this.activeCells = new Set();
    this.grasses = new ForestGrasses();
    this.debris = new Map();
    this.grassPose = {};
    this.time = 0;
    this.wind = 0;
    this.moss = new Map();
    this.roots = new Map();
    // Support points include the stalk and curled tip, in the same local frame as the renderer.
    this.blades = Array.from({ length: 8 }, (_, i) => Woodland.dryLeaf(i));
    this.projection = new Float64Array(
      Math.max(...this.blades.map((m) => m.vertices.length / 10)) * 2,
    );
    this.hulls = this.blades.map((mesh) => {
      const vertices = mesh.vertices,
        ids = new Set();
      for (let k = 0; k < 90; k++) {
        const y = 1 - (2 * (k + 0.5)) / 90,
          r = Math.sqrt(1 - y * y),
          a = k * 2.399963;
        const x = r * Math.cos(a),
          z = r * Math.sin(a);
        let best = Infinity,
          index = 0;
        for (let j = 0; j < vertices.length; j += 10) {
          const d = x * vertices[j] + y * vertices[j + 1] + z * vertices[j + 2];
          if (d < best) {
            best = d;
            index = j;
          }
        }
        ids.add(index);
      }
      return [...ids].flatMap((j) => vertices.slice(j, j + 3));
    });
  }
  make(x, z, size, seed, rng, type) {
    const yaw = rng() * Math.PI * 2,
      tilt = (rng() - 0.5) * 0.25,
      bank = (rng() - 0.5) * 0.3;
    const leaf = {
      x,
      z,
      size,
      seed,
      yaw,
      tilt,
      bank,
      restTilt: tilt,
      restBank: bank,
      type: type ?? Math.min(5, Math.floor(rng() * 6)),
      shade: 0.63 + 0.64 * rng(),
      pack: 0,
      grip: 0.57 + 1.48 * rng() ** 1.34,
      sail: rng() ** 1.4,
      yawSpeed: 0,
      rollSpeed: 0,
      tiltSpeed: 0,
      vx: 0,
      vz: 0,
      vy: 0,
      lift: 0,
      awake: false,
      readyAt: 0,
      y: 0,
      cell: null,
    };
    leaf.density = 0.065 + 0.065 * seed + 0.027 * (1 - leaf.sail); // dry mass per unit of blade area, kg/m²
    if (leaf.type >= 6) {
      leaf.density *= leaf.type === 6 ? 3.6 : 2.1;
      leaf.sail *= leaf.type === 6 ? 0.12 : 0.42;
    }
    leaf.phase = seed * 2 * Math.PI;
    leaf.airborne = false;
    leaf.perch = null;
    this.contact(leaf);
    this.rest(leaf);
    this.seat(leaf);
    return leaf;
  }
  static seedSources(stand, cx, cz) {
    return stand.filter(o => Math.abs(o.x - cx) < 110 && Math.abs(o.z - cz) < 110);
  }
  setSeedSources(stand, cx, cz) {
    this.sources = ForestLitter.seedSources(stand, cx, cz);
  }
  litterSources(x, z) {
    const share = [0.012, 0.01, 0.017];
    for (const tree of this.sources) {
      const d2 = (tree.x - x) ** 2 + (tree.z - z) ** 2;
      if (d2 > 48 ** 2) continue;
      const falloff = Math.max(0, 1 - d2 / 48 ** 2);
      share[tree.type < 6 ? 0 : Woodland.coniferForm(tree.type) === 0 ? 1 : 2] +=
        Math.exp(-d2 / 215) * falloff ** 2 * tree.size ** 2;
    }
    const total = share.reduce((a, b) => a + b);
    return [share[0] / total, (share[0] + share[1]) / total];
  }
  setDebris(objects) {
    this.debris = ForestLitter.buildDebris(objects);
  }
  static buildDebris(objects) {
    const debris = new Map();
    for (const o of objects) {
      if (o.type < 20) continue;
      const r = (o.type === 20 ? 3.4 : 1.4) * o.size;
      for (let j = Math.floor((o.z - r) / 2); j <= Math.floor((o.z + r) / 2); j++)
        for (let i = Math.floor((o.x - r) / 2); i <= Math.floor((o.x + r) / 2); i++) {
          const key = i + ',' + j;
          if (!debris.has(key)) debris.set(key, []);
          debris.get(key).push(o);
        }
    }
    return debris;
  }
  debrisHeight(x, z) {
    return Woodland.debrisHeight(
      x,
      z,
      this.debris.get(Math.floor(x / 2) + ',' + Math.floor(z / 2)),
    );
  }
  setMoss(plants, types) {
    this.moss = Woodland.finishBuild(ForestLitter.buildMoss(plants, types));
  }
  static *buildMoss(plants, types) {
    const moss = new Map();
    for (let i = 0; i < plants.length; i++) {
      if (i && i % 256 === 0) yield;
      const o = plants[i];
      const pads = types[o.type].pads;
      if (!pads) continue;
      const r = 0.91 * o.size,
        entry = { o, pads, cs: Math.cos(o.angle), sn: Math.sin(o.angle) };
      for (let j = Math.floor((o.z - r) / 2); j <= Math.floor((o.z + r) / 2); j++)
        for (let i = Math.floor((o.x - r) / 2); i <= Math.floor((o.x + r) / 2); i++) {
          const key = i + ',' + j;
          if (!moss.has(key)) moss.set(key, []);
          moss.get(key).push(entry);
        }
    }
    return moss;
  }
  mossHeight(x, z) {
    const plants = this.moss.get(Math.floor(x / 2) + ',' + Math.floor(z / 2));
    let top = 0;
    if (plants)
      for (const { o, pads, cs, sn } of plants) {
        const dx = (x - o.x) / o.size,
          dz = (z - o.z) / o.size;
        if (dx * dx + dz * dz > 0.83) continue;
        const px = cs * dx + sn * dz,
          pz = -sn * dx + cs * dz;
        for (const p of pads) {
          const u = (px - p.cx) / p.w,
            v = (pz - p.cz) / p.l,
            r2 = u * u + v * v;
          if (r2 > 1.66) continue;
          const a = Math.atan2(v, u);
          const edge =
            1 +
            0.1 * Math.sin(a * 3 + p.ph) +
            0.12 * Math.sin(a * 5 - p.ph) +
            0.047 * Math.cos(a * 9 + p.ph);
          const cap = Math.max(0, 1 - r2 / (edge * edge));
          const h =
            -0.017 +
            p.h * cap ** 0.94 +
            0.005 * cap * Math.sin((px - p.cx) * 57 + p.ph) * Math.sin((pz - p.cz) * 48 - p.ph);
          top = Math.max(top, h * o.size);
        }
      }
    return top;
  }
  setRoots(stand, types, cx, cz) {
    this.roots = Woodland.finishBuild(ForestLitter.buildRoots(stand, types, cx, cz, 55));
  }
  static *buildRoots(stand, types, cx, cz, radius) {
    const roots = new Map();
    for (let i = 0; i < stand.length; i++) {
      if (i && i % 32 === 0) yield;
      const o = stand[i];
      const foot = types[o.type].foot,
        r = foot.extent * o.size,
        entry = { o, foot, r };
      if (Math.hypot(o.x - cx, o.z - cz) > radius + r) continue;
      // The seedling crown can extend beyond the sampled root flare.
      const extent = r + 0.65;
      for (let j = Math.floor((o.z - extent) / 2); j <= Math.floor((o.z + extent) / 2); j++)
        for (let i = Math.floor((o.x - extent) / 2); i <= Math.floor((o.x + extent) / 2); i++) {
          const key = i + ',' + j;
          if (!roots.has(key)) roots.set(key, []);
          roots.get(key).push(entry);
        }
    }
    return roots;
  }
  // The low bole is solid. Surface roots outside this contour can support a leaf.
  trunkAt(x, z, clearance = 0, roots = this.roots) {
    const entries = roots.get(Math.floor(x / 2) + ',' + Math.floor(z / 2));
    if (entries)
      for (const { o, foot, r } of entries) {
        const dx = x - o.x,
          dz = z - o.z,
          d = Math.hypot(dx, dz);
        if (d > r + clearance) continue;
        const u = (((Math.atan2(dz, dx) - o.angle) / (2 * Math.PI) + 2) % 1) * foot.sides;
        const i = Math.floor(u),
          a = foot.core[i];
        const radius = (a + (u - i) * (foot.core[(i + 1) % foot.sides] - a)) * o.size + 0.001;
        if (d < radius + clearance) return { o, nx: d ? dx / d : 1, nz: d ? dz / d : 0, radius };
      }
    return null;
  }
  deflect(l) {
    const hit = this.trunkAt(l.x, l.z);
    if (!hit) return;
    const { o, nx, nz, radius } = hit;
    l.x = o.x + nx * (radius + 0.0001);
    l.z = o.z + nz * (radius + 0.0001);
    const into = Math.min(0, l.vx * nx + l.vz * nz);
    l.vx -= into * nx;
    l.vz -= into * nz;
  }
  supportHeight(x, z) {
    return Math.max(this.rootHeight(x, z), this.mossHeight(x, z), this.debrisHeight(x, z));
  }
  rootHeight(x, z, field = this.roots) {
    let height = 0;
    const roots = field.get(Math.floor(x / 2) + ',' + Math.floor(z / 2));
    if (roots)
      for (const { o, foot, r } of roots) {
        const dx = x - o.x,
          dz = z - o.z,
          d = Math.hypot(dx, dz);
        if (d >= r) continue;
        const u = (((Math.atan2(dz, dx) - o.angle) / (2 * Math.PI) + 2) % 1) * foot.sides;
        const v = (foot.bins * d) / r,
          i = Math.floor(u),
          j = Math.min(foot.bins - 1, Math.floor(v));
        const h = foot.heights,
          row = i * (foot.bins + 1) + j,
          next = ((i + 1) % foot.sides) * (foot.bins + 1) + j;
        const a = h[row] + (v - j) * (h[row + 1] - h[row]),
          b = h[next] + (v - j) * (h[next + 1] - h[next]);
        const local = a + (u - i) * (b - a);
        if (local > 0)
          height = Math.max(
            height,
            local * o.size - (Woodland.ground(x, z) - o.y) * Math.min(1, local / 1.4),
          );
      }
    return height;
  }
  contact(l) {
    l.restWind2 = undefined;
    l.support = this.supportHeight(l.x, l.z);
    const base = Woodland.ground(l.x, l.z) + l.support;
    l.slopeX =
      (Woodland.ground(l.x + 0.045, l.z) + this.supportHeight(l.x + 0.045, l.z) - base) / 0.045;
    l.slopeZ =
      (Woodland.ground(l.x, l.z + 0.045) + this.supportHeight(l.x, l.z + 0.045) - base) / 0.045;
    l.groundNormalY = 1 / Math.hypot(1, l.slopeX, l.slopeZ);
    l.y = base + 0.0014;
    l.stems = this.grasses.shelter(l.x, l.y + 0.15 * l.size, l.z);
  }
  rest(l) {
    const cs = Math.cos(l.yaw),
      sn = Math.sin(l.yaw);
    l.restPitch = l.restTilt + Math.atan(sn * l.slopeX - cs * l.slopeZ);
    l.restRoll =
      l.restBank + Math.asin((cs * l.slopeX + sn * l.slopeZ) / Math.hypot(1, l.slopeX, l.slopeZ));
    l.tilt = l.restPitch;
    l.bank = l.restRoll + Math.PI * Math.round((l.bank - l.restRoll) / Math.PI);
  }
  clearance(l) {
    // Transform the local slope plane into blade coordinates (transpose of yaw * pitch * roll).
    const cy = Math.cos(l.yaw),
      sy = Math.sin(l.yaw),
      cp = Math.cos(l.tilt),
      sp = Math.sin(l.tilt),
      cb = Math.cos(l.bank),
      sb = Math.sin(l.bank);
    const x = -l.slopeX * cy - l.slopeZ * sy,
      z = l.slopeX * sy - l.slopeZ * cy;
    const y = cp + sp * z,
      nx = cb * x + sb * y,
      ny = -sb * x + cb * y,
      nz = -sp + cp * z;
    let bottom = 0;
    const hull = this.hulls[l.type];
    for (let k = 0; k < hull.length; k += 3)
      bottom = Math.min(bottom, nx * hull[k] + ny * hull[k + 1] + nz * hull[k + 2]);
    return -bottom * l.size;
  }
  seat(l) {
    l.lift = 0;
    l.cy = l.y + l.pack + this.clearance(l);
  }
  cell(i, j) {
    const key = i + ',' + j;
    let cell = this.cells.get(key);
    if (cell) return cell;
    const rng = Woodland.random(Math.floor(Woodland.hash(i, j, 453) * 4294967295));
    cell = { i, j, items: new Set(), landings: new Set(), seen: 0 };
    this.cells.set(key, cell);
    const x0 = i * this.cellSize,
      z0 = j * this.cellSize;
    const pocket =
      0.5 +
      0.28 * Math.sin(x0 * 0.38 + 0.7 * Math.sin(z0 * 0.31)) +
      0.21 * Math.cos(z0 * 0.47 - x0 * 0.28);
    const opening = Woodland.meadow(x0 + 1.5, z0 + 1.5);
    const count = Math.floor((38 + 177 * pocket + 35 * rng()) * (1 - 0.88 * opening));
    const [hardwood, fir] = this.litterSources(x0 + 1.5, z0 + 1.5);
    const centres = Array.from({ length: 3 }, () => [0.45 + 2.1 * rng(), 0.45 + 2.1 * rng()]);
    for (let k = 0; k < count; k++) {
      const clustered = k > count * 0.24,
        centre = centres[k % 3];
      const xx = clustered ? centre[0] + (rng() + rng() - 1) * 0.66 : 3 * rng();
      const zz = clustered ? centre[1] + (rng() + rng() - 1) * 0.79 : 3 * rng();
      const x = x0 + Math.min(2.998, Math.max(0.002, xx)),
        z = z0 + Math.min(2.998, Math.max(0.002, zz));
      const donor = rng(),
        type = donor < hardwood ? Math.floor(6 * rng()) : donor < fir ? 6 : 7;
      const size =
        type === 6
          ? 0.021 + 0.026 * rng()
          : type === 7
            ? 0.050 + 0.095 * rng()
            : 0.05 + 0.151 * rng() ** 1.75;
      const l = this.make(x, z, size, rng(), rng, type);
      if (clustered) {
        l.pack = 0.009 * rng() ** 2;
        l.shade *= 0.55 + 0.45 * rng();
        l.grip *= 0.92 + 0.38 * rng();
        l.cy += l.pack;
      }
      if (this.trunkAt(x, z) || l.slopeX ** 2 + l.slopeZ ** 2 > 2.25) continue;
      // Old litter mostly lies below the sward. Some of the latest fall is
      // still bridged across blades that can actually reach the leaf.
      if (
        Woodland.hash(i, j, 1947 + k) > 0.84 &&
        this.catchGrass(l, l.y + 0.025, l.y + 1.4, this.time, this.wind)
      )
        l.pack = 0;
      cell.items.add(l);
      l.cell = cell;
    }
    return cell;
  }
  regionAround(x, z, time) {
    const ix = Math.floor(x / 3),
      iz = Math.floor(z / 3),
      key = ix + ',' + iz;
    if (this.targetRegion !== key) {
      this.targetRegion = key;
      this.missingCells = [];
      this.borderCells = [];
      for (let j = iz - 7; j <= iz + 7; j++)
        for (let i = ix - 7; i <= ix + 7; i++) {
          if (this.cells.has(i + ',' + j)) continue;
          const border = Math.abs(i - ix) === 7 || Math.abs(j - iz) === 7;
          (border ? this.borderCells : this.missingCells).push([i, j]);
        }
    }
    // Keep the current simulation intact until the new 13 x 13 window is ready.
    // A one-cell apron normally supplies the entire incoming strip in advance.
    if (this.missingCells.length || this.borderCells.length) {
      const until = performance.now() + 1.5;
      while (this.missingCells.length) {
        this.cell(...this.missingCells.pop()).seen = time;
        if (this.region && this.missingCells.length && performance.now() >= until) return;
      }
      if (this.borderCells.length && performance.now() < until)
        this.cell(...this.borderCells.pop()).seen = time;
    }
    if (this.region === key) return;
    const previous = this.active;
    this.region = key;
    this.active = [];
    this.activeCells.clear();
    for (let j = iz - 6; j <= iz + 6; j++)
      for (let i = ix - 6; i <= ix + 6; i++) {
        const c = this.cell(i, j);
        c.seen = time;
        this.activeCells.add(c);
        for (const l of c.items) this.active.push(l);
      }
    for (const l of previous) if (l.awake && !this.activeCells.has(l.cell)) this.active.push(l);
    if (this.cells.size > 540) {
      const old = [...this.cells.entries()].sort((a, b) => a[1].seen - b[1].seen);
      for (const [k, cell] of old) {
        if (this.cells.size <= 400) break;
        if (!this.activeCells.has(cell)) this.cells.delete(k);
      }
    }
  }
  deposit(id, l, time, historical) {
    const cell = this.cells.get(Math.floor(l.x / 3) + ',' + Math.floor(l.z / 3));
    if (!cell || !this.activeCells.has(cell) || cell.landings.has(id) || this.trunkAt(l.x, l.z))
      return;
    cell.landings.add(id);
    cell.items.add(l);
    l.cell = cell;
    this.active.push(l);
    l.awake = !historical;
    l.readyAt = time + 0.18;
    if (l.perch) {
      l.awake = false;
      this.onGrass(l, 1 / 40, time, this.wind);
      return;
    }
    if (historical) {
      l.vx = l.vy = l.vz = l.yawSpeed = l.rollSpeed = l.tiltSpeed = 0;
      this.rest(l);
      this.seat(l);
    }
  }
  projectVelocity(l, impactOnly) {
    const sx = l.slopeX,
      sz = l.slopeZ;
    const inward = (sx * l.vx + sz * l.vz - l.vy) / (1 + sx * sx + sz * sz);
    if (impactOnly && inward <= 0) return;
    l.vx -= inward * sx;
    l.vz -= inward * sz;
    l.vy += inward;
  }
  // A steep root or the edge of a moss pad pushes the blade out along the
  // contact normal. Correcting vertically would catapult leaves at a near-vertical face.
  slideOff(l) {
    const sx = l.slopeX,
      sz = l.slopeZ;
    if (sx * sx + sz * sz <= 2.25) return false;
    const depth = Math.max(0, l.y + this.clearance(l) - l.cy) / (1 + sx * sx + sz * sz);
    l.x -= depth * sx;
    l.z -= depth * sz;
    l.cy += depth;
    this.projectVelocity(l, true);
    l.lift = 0;
    l.airborne = true;
    return true;
  }
  // Intersect the grass contact with the folded lamina in the resting pose.
  // A shoulder beside a narrow leaf or in a notch cannot suspend it.
  bearing(l, dx, dz, pitch, roll) {
    const cs = Math.cos(l.yaw),
      sn = Math.sin(l.yaw),
      cb = Math.cos(roll),
      sb = Math.sin(roll),
      cp = Math.cos(pitch),
      sp = Math.sin(pitch);
    const x = (cs * dx + sn * dz) / l.size,
      z = (cs * dz - sn * dx) / l.size;
    const { vertices: v, indices } = this.blades[l.type],
      projected = this.projection;
    for (let i = 0, j = 0; i < v.length; i += 10, j += 2) {
      projected[j] = cb * v[i] - sb * v[i + 1];
      projected[j + 1] = sp * (sb * v[i] + cb * v[i + 1]) + cp * v[i + 2];
    }
    for (let k = 0; k < indices.length; k += 3) {
      const a = indices[k] * 2,
        b = indices[k + 1] * 2,
        c = indices[k + 2] * 2;
      const ax = projected[a],
        az = projected[a + 1],
        bx = projected[b] - ax,
        bz = projected[b + 1] - az,
        cx = projected[c] - ax,
        cz = projected[c + 1] - az,
        area = bx * cz - bz * cx;
      if (Math.abs(area) < 1e-8) continue;
      const u = ((x - ax) * cz - (z - az) * cx) / area,
        w = (bx * (z - az) - bz * (x - ax)) / area;
      if (u < 0 || w < 0 || u + w > 1) continue;
      const va = 10 * indices[k],
        vb = 10 * indices[k + 1],
        vc = 10 * indices[k + 2];
      return [0, 1, 2].map((i) => (1 - u - w) * v[va + i] + u * v[vb + i] + w * v[vc + i]);
    }
    return null;
  }
  alignToGrass(l, point, lean) {
    const [x, y, z] = l.perch.bearing;
    const cs = Math.cos(l.yaw),
      sn = Math.sin(l.yaw);
    l.bank = l.restRoll - 0.64 * lean * cs;
    l.tilt = l.restPitch + 0.64 * lean * sn;
    const cb = Math.cos(l.bank),
      sb = Math.sin(l.bank),
      cp = Math.cos(l.tilt),
      sp = Math.sin(l.tilt);
    const bx = cb * x - sb * y,
      by = sb * x + cb * y,
      bz = sp * by + cp * z;
    l.x = point.x - l.size * (cs * bx - sn * bz);
    l.cy = point.y - l.size * (cp * by - sp * z);
    l.z = point.z - l.size * (sn * bx + cs * bz);
  }
  catchGrass(l, low, high, time, wind) {
    const pitch = l.restTilt + 0.27 * Math.sin(l.phase),
      roll = l.restBank + 0.35 * Math.cos(l.phase);
    const a = this.grasses.intercept(l, low, high, time, wind, (dx, dz) =>
      this.bearing(l, dx, dz, pitch, roll),
    );
    if (!a) return false;
    l.perch = a;
    l.restPitch = pitch;
    l.restRoll = roll;
    l.slopeX = l.slopeZ = 0;
    l.groundNormalY = 1;
    l.airborne = l.awake = false;
    l.pack = l.lift = 0;
    l.vx = l.vy = l.vz = l.yawSpeed = l.rollSpeed = l.tiltSpeed = 0;
    l.readyAt = time + 0.18;
    const p = this.grassPose;
    this.grasses.position(a.tuft, a.shoulder, time, wind, p);
    this.alignToGrass(l, p, 0);
    return true;
  }
  onGrass(l, dt, time, wind) {
    const a = l.perch,
      p = this.grassPose,
      oldX = l.x,
      oldY = l.cy,
      oldZ = l.z;
    this.grasses.position(a.tuft, a.shoulder, time, wind, p);
    this.alignToGrass(l, p, p.lean);
    const x = l.x,
      z = l.z,
      cy = l.cy;
    const vx = (x - oldX) / dt,
      vy = (cy - oldY) / dt,
      vz = (z - oldZ) / dt;
    const shelter = this.grasses.shelter(x, cy, z);
    const u = 2.7 * wind * Woodland.windPulse(x, z, time) * (1 - 0.73 * shelter);
    const pressure = (0.6 * u * u) / l.density;
    const lift = pressure * (0.11 + 0.45 * l.sail);
    const drag = pressure * (0.14 + 0.13 * Math.abs(Math.sin(l.bank)));
    const grip = (0.32 + 0.45 * l.grip) * (1 + 0.35 * shelter);
    if (time < l.readyAt || (lift < 9.81 + grip && drag < grip * Math.max(0, 9.81 - lift) + 1.6))
      return;
    l.perch = null;
    l.airborne = true;
    l.awake = true;
    // Inherit the swaying blade's motion. The gust can roll a leaf off a
    // shoulder before it is strong enough to lift it outright.
    l.vx = Math.max(-1, Math.min(1, vx)) + dt * drag;
    l.vz = Math.max(-0.6, Math.min(0.6, vz)) + dt * drag * 0.32;
    l.vy = Math.max(-0.7, Math.min(0.7, vy)) + dt * (lift - 9.81);
    l.rollSpeed = (l.seed < 0.5 ? -1 : 1) * Math.min(9, (drag * dt) / l.size);
    l.readyAt = time + 0.16;
  }
  // Semi-implicit quadratic drag, resolved normal to and along the blade.
  // For stationary air both terms dissipate kinetic energy. Gravity is in m/s².
  flight(l, dt, time, wind) {
    const previousY = l.cy;
    const above = l.cy - Woodland.ground(l.x, l.z),
      exposure = 1 + 0.42 * Math.min(1, Math.max(0, above) / 7);
    const wave = Woodland.windPulse(l.x, l.z, time),
      shelter = above < 1.45 ? this.grasses.shelter(l.x, l.cy, l.z) : 0,
      u = 2.7 * wind * wave * exposure * (1 - 0.86 * shelter);
    const wx = u,
      wz = u * (0.32 + 0.18 * Math.sin(l.z * 0.18 - time * 0.72));
    // Wind passing a tussock rolls up in its lee. Sample the actual upwind
    // stems; the vertical component reverses with the eddy and dies off aloft.
    let wake = 0;
    if (wind > 0 && above > 0 && above < 1.35) {
      const x = l.x - 0.43,
        z = l.z - 0.15;
      const upstream = this.grasses.shelter(x, Woodland.ground(x, z) + 0.06, z);
      wake =
        upstream *
        Math.sin(2.8 * l.x - 0.92 * l.z - time * 2.6) *
        0.58 *
        Math.exp(-((above - 0.36) ** 2) / 0.21);
    }
    const wy =
      u *
      (wake +
        0.22 * Math.sin(l.x * 0.31 - time * 1.32) +
        0.13 * Math.sin(l.z * 0.67 + l.x * 0.24 - time * 1.7)) *
      Math.min(1, Math.max(0, above) / 0.38);
    const stemDrag = 1 / (1 + dt * shelter * (5 + 3 * Math.hypot(l.vx, l.vz)));
    l.vx *= stemDrag;
    l.vz *= stemDrag;
    l.vy -= 9.81 * dt;
    const rx = wx - l.vx,
      ry = wy - l.vy,
      rz = wz - l.vz;
    const cp = Math.cos(l.tilt),
      sp = Math.sin(l.tilt),
      cb = Math.cos(l.bank),
      sb = Math.sin(l.bank),
      cy = Math.cos(l.yaw),
      sy = Math.sin(l.yaw);
    const nx = -cy * sb - sy * sp * cb,
      ny = cp * cb,
      nz = -sy * sb + cy * sp * cb;
    const vn = rx * nx + ry * ny + rz * nz,
      tx = rx - vn * nx,
      ty = ry - vn * ny,
      tz = rz - vn * nz;
    const k = 0.6 / l.density,
      kn = k * 1.18 * Math.abs(vn) * dt,
      kt = k * 0.105 * Math.hypot(tx, ty, tz) * dt;
    const dn = (vn * kn) / (1 + kn),
      tangent = kt / (1 + kt);
    l.vx += dn * nx + tangent * tx;
    l.vy += dn * ny + tangent * ty;
    l.vz += dn * nz + tangent * tz;
    // Camber also turns the flow at shallow incidence. Rotate the remaining
    // relative velocity: this lift does no work in the air frame, including
    // during a still-air fall. A leaf rolling over reverses the lift direction.
    const flowX = wx - l.vx,
      flowY = wy - l.vy,
      flowZ = wz - l.vz;
    const airspeed = Math.hypot(flowX, flowY, flowZ);
    if (airspeed > 0.08) {
      const fx = flowX / airspeed,
        fy = flowY / airspeed,
        fz = flowZ / airspeed;
      const incidence = fx * nx + fy * ny + fz * nz;
      const span = Math.sqrt(Math.max(0, 1 - incidence * incidence));
      if (span > 0.08) {
        const turn = Math.min(0.48, dt * k * (0.09 + 0.32 * l.sail) * airspeed * span * span);
        const along = airspeed * (1 - Math.cos(turn)),
          across = (airspeed * Math.sin(turn)) / span;
        l.vx += along * fx + across * (nx - fx * incidence);
        l.vy += along * fy + across * (ny - fy * incidence);
        l.vz += along * fz + across * (nz - fz * incidence);
      }
    }
    if (above < l.size * 2.2 && wind > 0) {
      this.contact(l);
      const gap = Math.max(0, l.cy - l.y - this.clearance(l));
      const nearBed = Math.max(0, 1 - gap / (l.size * 0.85));
      const pressure = (0.6 * Math.max(0, wx * rx + wz * rz)) / l.density;
      l.vy += dt * nearBed * nearBed * pressure * (0.038 + 0.62 * l.sail * l.sail) * Math.abs(ny);
    }
    // An offset centre of pressure and an unsteady wake give different leaves
    // flutter and autorotation. The frequency scales with airspeed and chord.
    const speed = Math.hypot(rx, ry, rz),
      load = dn / dt;
    l.phase += (dt * 2 * Math.PI * 0.13 * speed) / Math.max(0.055, l.size);
    const damp = 1 + dt * (1.7 + 1.15 * speed),
      moment = load / Math.max(0.055, l.size);
    l.rollSpeed =
      (l.rollSpeed + dt * moment * (0.13 * Math.sin(l.phase) + 0.065 * (2 * l.seed - 1))) / damp;
    l.tiltSpeed =
      (l.tiltSpeed +
        dt * moment * (0.105 * Math.cos(l.phase * 0.91 + l.seed * 5) - 0.07 * Math.sin(l.tilt))) /
      damp;
    l.yawSpeed =
      (l.yawSpeed + dt * 0.37 * load * Math.sin(l.bank + l.phase * 0.34)) /
      (1 + dt * (1 + 0.4 * speed));
    l.bank += dt * l.rollSpeed;
    l.tilt += dt * l.tiltSpeed;
    l.yaw += dt * l.yawSpeed;
    l.x += dt * l.vx;
    l.z += dt * l.vz;
    l.cy += dt * l.vy;
    if (above > 2.9 + dt * Math.abs(l.vy)) {
      l.lift = Math.max(0, above);
      return false;
    }
    this.deflect(l);
    this.contact(l);
    const clearance = this.clearance(l),
      seat = l.y + clearance;
    if (
      l.cy < previousY &&
      time >= l.readyAt &&
      above < 1.45 &&
      Math.hypot(l.vx, l.vz) < 2.8 &&
      this.catchGrass(l, Math.max(l.y + 0.012, l.cy - clearance), previousY - clearance, time, wind)
    )
      return true;
    l.lift = l.cy - seat;
    if (l.lift > 0) return false;
    if (this.slideOff(l)) return false;
    this.projectVelocity(l, true);
    l.cy = seat;
    l.lift = 0;
    l.airborne = false;
    l.pack = 0;
    l.vx *= 0.69;
    l.vy *= 0.69;
    l.vz *= 0.69;
    l.rollSpeed *= 0.69;
    l.tiltSpeed *= 0.58;
    l.yawSpeed *= 0.71;
    return true;
  }
  // Bound the force on a stationary leaf at the strongest point of a gust.
  // Projection onto the slope can only reduce drag; gravity along it is g*sin(tilt).
  restingWindSquared(l) {
    const ny = l.groundNormalY;
    const mu = 0.45 + 0.3 * l.grip + 0.68 * l.stems;
    const snag = 8.4 * l.stems + (0.35 + 8.5 * Math.max(0, l.grip - 0.55) * l.sail) * (1 + 12 * l.pack);
    const lift = (0.038 + 0.62 * l.sail * l.sail) * ny;
    const drag = 0.077 + 0.16 * l.sail + 0.2 * Math.abs(Math.sin(l.bank));
    const gravity = 9.81 * Math.sqrt(Math.max(0, 1 - ny * ny));
    const q = Math.min(9.81 / lift, (mu * 9.81 * ny + snag - gravity) / (drag + mu * lift));
    // windPulse peaks at 1.25 and the crosswind is at most half of the gust.
    const speed = 1.25 * (1.8 + 0.9 * l.sail) * (1 - 0.88 * l.stems);
    return Math.max(0, q) * l.density / (0.6 * 1.25 * speed * speed);
  }
  step(dt, time, wind, x, z) {
    for (const l of this.active) {
      const d2 = (l.x - x) ** 2 + (l.z - z) ** 2;
      if (!l.awake && d2 > (l.perch ? 18 : 16) ** 2) continue;
      const localWind = wind * (d2 <= 16 ** 2 ? 1 : Math.max(0, (18 - Math.sqrt(d2)) * 0.5));
      if (l.perch) {
        this.onGrass(l, dt, time, localWind);
      } else if (l.airborne) {
        this.flight(l, dt, time, localWind);
      } else {
        if (!l.awake && l.vx === 0 && l.vz === 0) {
          l.restWind2 ??= this.restingWindSquared(l);
          if (time < l.readyAt || localWind * localWind < l.restWind2) continue;
        }
        const gust = localWind * Woodland.windPulse(l.x, l.z, time);
        const u = gust * (1.8 + 0.9 * l.sail) * (1 - 0.88 * l.stems),
          cross = 0.32 + 0.18 * Math.sin(l.z * 0.18 - time * 0.72);
        const relX = u - l.vx,
          relZ = u * cross - l.vz,
          speed2 = relX * relX + relZ * relZ, speed = Math.sqrt(speed2);
        const q = (0.6 * speed2) / l.density,
          mu = 0.45 + 0.3 * l.grip + 0.68 * l.stems;
        const lift = q * (0.038 + 0.62 * l.sail * l.sail) * l.groundNormalY,
          normal = Math.max(0, 9.81 * l.groundNormalY - lift);
        const drag =
          ((0.6 * speed) / l.density) * (0.077 + 0.16 * l.sail + 0.2 * Math.abs(Math.sin(l.bank)));
        // Resolve wind and gravity into the contact plane before applying friction.
        const sx = l.slopeX,
          sz = l.slopeZ,
          ax = relX * drag,
          az = relZ * drag;
        const reaction = (9.81 + sx * ax + sz * az) / (1 + sx * sx + sz * sz);
        const fx = ax - reaction * sx,
          fy = reaction - 9.81,
          fz = az - reaction * sz;
        const drive = Math.sqrt(fx * fx + fy * fy + fz * fz),
          staticFriction = mu * normal;
        // A curled edge can snag on fibres while wind builds pressure beneath it.
        const snag =
          8.4 * l.stems + (0.35 + 8.5 * Math.max(0, l.grip - 0.55) * l.sail) * (1 + 12 * l.pack);
        if (!l.awake && ((drive <= staticFriction + snag && lift < 9.81) || time < l.readyAt))
          continue;
        l.awake = true;
        l.pack = 0;
        if (lift > 9.81 + 1.8 * l.stems && time >= l.readyAt) {
          l.airborne = true;
          l.vy += Math.min(2.4, (lift - 9.81) * dt);
          l.rollSpeed += (l.seed > 0.5 ? 1 : -1) * dt * q * 0.38;
          l.cy += Math.max(0.0002, l.vy * dt);
          l.lift = Math.max(0.0002, l.vy * dt);
        } else {
          const vx = l.vx + fx * dt,
            vy = l.vy + fy * dt,
            vz = l.vz + fz * dt;
          const keep = Math.max(
            0,
            1 - (dt * 0.81 * staticFriction) / Math.max(0.0001, Math.hypot(vx, vy, vz)),
          );
          const stemDrag = 1 / (1 + dt * l.stems * (9 + 4 * Math.hypot(vx, vz)));
          l.vx = vx * keep * stemDrag;
          l.vy = vy * keep * stemDrag;
          l.vz = vz * keep * stemDrag;
          l.x += l.vx * dt;
          l.cy += l.vy * dt;
          l.z += l.vz * dt;
          const sliding = Math.hypot(l.vx, l.vy, l.vz),
            pitch = l.tilt,
            roll = l.bank;
          this.deflect(l);
          this.contact(l);
          const separation = l.cy - l.y - this.clearance(l);
          if (sliding > 0.12 && separation > 0.003 + 4.905 * dt * dt) {
            // The surface can push upward but cannot pull a rolling leaf down over a lip.
            l.airborne = true;
            l.lift = separation;
          } else if (!this.slideOff(l)) {
            this.projectVelocity(l, false);
            this.rest(l);
            const tilt0 = l.tilt,
              bank0 = l.bank;
            const torque =
              (l.seed > 0.5 ? 1 : -1) *
              Math.min(100, (drag * speed * (0.14 + 0.55 * l.sail)) / l.size) *
              Math.min(1, sliding * 8);
            l.rollSpeed =
              (l.rollSpeed + dt * (torque + 9 * Math.sin(2 * (bank0 - roll)))) / (1 + 6 * dt);
            l.tiltSpeed =
              (l.tiltSpeed + dt * (28 * (tilt0 - pitch) + 0.17 * torque)) / (1 + 7 * dt);
            l.yawSpeed =
              (l.yawSpeed + dt * sliding * Math.sin(l.seed * 17 + l.bank) * 3) / (1 + 4 * dt);
            l.yaw += l.yawSpeed * dt;
            l.tilt = pitch + l.tiltSpeed * dt;
            l.bank = roll + l.rollSpeed * dt;
            this.seat(l);
            if (
              sliding < 0.012 &&
              drive < staticFriction &&
              Math.abs(bank0 - l.bank) + Math.abs(tilt0 - l.tilt) < 0.045 &&
              Math.abs(l.rollSpeed) + Math.abs(l.tiltSpeed) < 0.24
            ) {
              l.awake = false;
              l.vx = l.vy = l.vz = l.yawSpeed = l.rollSpeed = l.tiltSpeed = 0;
              this.rest(l);
              this.seat(l);
            }
          }
        }
      }
      const i = Math.floor(l.x / 3), j = Math.floor(l.z / 3);
      if (l.cell.i !== i || l.cell.j !== j) {
        const c = this.cell(i, j);
        l.cell.items.delete(l);
        c.items.add(l);
        l.cell = c;
      }
    }
  }
  update(dt, time, wind, x, z) {
    this.time = time;
    this.wind = wind;
    this.regionAround(x, z, time);
    this.accumulator += Math.min(dt, 0.1);
    const step = 1 / 40;
    while (this.accumulator + 1e-9 >= step) {
      this.step(step, time - this.accumulator, wind, x, z);
      this.accumulator -= step;
    }
  }
}
