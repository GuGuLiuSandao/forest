// Permeable tussocks. The envelope attenuates air and dissipates motion among
// stems. Only a blade shoulder within the leaf's footprint can bear its weight.
class ForestGrasses {
  constructor(instances = new WeakMap()) {
    this.cells = new Map();
    this.instances = instances;
  }
  key(x, z) {
    return Math.floor(x) * 524288 + Math.floor(z);
  }
  rebuild(plants, types, cx, cz) {
    this.cells.clear();
    Woodland.finishBuild(this.build(plants, types, cx, cz));
  }
  *build(plants, types, cx, cz) {
    for (let i = 0; i < plants.length; i++) {
      if (i && i % 128 === 0) yield;
      const o = plants[i];
      const tufts = types[o.type].tufts;
      if (!tufts || Math.abs(o.x - cx) > 42 || Math.abs(o.z - cz) > 42) continue;
      const cover = o.cover ?? 1;
      if (cover < 0.06) {
        this.instances.delete(o);
        continue;
      }
      let entries = this.instances.get(o);
      if (!entries || entries[0].cover !== cover) {
        const cs = Math.cos(o.angle),
          sn = Math.sin(o.angle),
          spread = o.cover === undefined ? 1 : 0.28 + 0.72 * Math.sqrt(cover);
        entries = tufts.map((tuft) => {
          const x = o.x + o.size * (cs * tuft.x - sn * tuft.z),
            z = o.z + o.size * (sn * tuft.x + cs * tuft.z);
          const y = o.cover === undefined ? o.y : Woodland.ground(x, z) - 0.009;
          const height = o.size * cover * tuft.height,
            radius = Math.max(0.055, tuft.radius * o.size * spread);
          return {
            o,
            tuft,
            x,
            y,
            z,
            cs,
            sn,
            height,
            radius,
            cover,
            spread,
            broadleaf: types[o.type].kind === 9 || types[o.type].kind === 17,
          };
        });
        this.instances.set(o, entries);
      }
      for (const entry of entries) {
        const { x, z, radius, height } = entry;
        // Include the leaf footprint and the maximum downwind travel of the sampled midribs.
        const r = radius + 0.12 + 1.85 * height * height;
        for (let j = Math.floor(z - r); j <= Math.floor(z + r); j++)
          for (let i = Math.floor(x - r); i <= Math.floor(x + r); i++) {
            const key = this.key(i, j);
            let bin = this.cells.get(key);
            if (!bin) {
              bin = [];
              this.cells.set(key, bin);
            }
            bin.push(entry);
          }
      }
    }
  }
  // Integrate stem density across overlapping tussocks; the open air above them has zero cover.
  shelter(x, y, z) {
    const entries = this.cells.get(this.key(x, z));
    if (!entries) return 0;
    let stems = 0;
    for (const t of entries) {
      const relative = (y - t.y) / t.height;
      if (relative >= 1) continue;
      const dx = x - t.x,
        dz = z - t.z,
        r = t.radius * (0.71 + 0.2 * Math.min(1, Math.max(0, relative)));
      const f = 1 - (dx * dx + dz * dz) / (r * r);
      if (f > 0) stems += t.cover * f * f * Math.min(1, (1 - relative) * 1.65);
    }
    return 1 - Math.exp(-2.7 * stems);
  }
  // Displace the support point by the same height-dependent bend as the grass shader.
  position(t, shoulder, time, wind, out) {
    const o = t.o;
    const localX = (shoulder[0] - t.tuft.x) * o.size * t.spread,
      localZ = (shoulder[2] - t.tuft.z) * o.size * t.spread;
    const dx = t.cs * localX - t.sn * localZ,
      dz = t.sn * localX + t.cs * localZ;
    const h = shoulder[1] * o.size * t.cover;
    let x = t.x + dx,
      y = t.y + h,
      z = t.z + dz;
    if (o.cover !== undefined) {
      // A creeping tiller is rooted downslope or upslope of its parent. The
      // renderer opens each blade around that root and seats it on the terrain.
      if (shoulder.root) {
        const rx = (shoulder.root[0] - t.tuft.x) * o.size;
        const rz = (shoulder.root[1] - t.tuft.z) * o.size;
        const ox = t.cs * rx - t.sn * rz, oz = t.sn * rx + t.cs * rz;
        x += ox * (1 - t.spread);
        z += oz * (1 - t.spread);
        y = Woodland.ground(t.x + ox, t.z + oz) - .009 + h;
      }
      const b =
        wind *
        (0.21 + 0.68 * Woodland.windPulse(x, z, time) + 0.07 * Math.sin(time * 2.7 + x * 3.1)) *
        h *
        h *
        0.76;
      x += b;
      z += 0.31 * b;
      out.lean = Math.atan2(2 * b, Math.max(0.03, h));
    } else {
      let flex = Math.min(1, Math.max(0, h / (t.broadleaf ? 0.72 : 0.4)));
      flex *= flex * (3 - 2 * flex);
      const a =
        wind *
        flex *
        ((t.broadleaf
          ? 0.115 * (0.78 + 0.62 * Woodland.gust(o.x, o.z, time - 0.14))
          : 0.26 * (0.24 + 0.84 * Woodland.windPulse(o.x, o.z, time - 0.14))) +
          0.026 * Math.sin(time * 3 + x * 0.4 + z * 0.7));
      out.lean = a;
      x = o.x + dx * Math.cos(a) + h * Math.sin(a);
      y = o.y + h * Math.cos(a) - dx * Math.sin(a);
    }
    out.x = x;
    out.y = y;
    out.z = z;
  }
  // Test the swept fall in height. A leaf already under a blade cannot snap up onto it.
  intercept(l, low, high, time, wind, bearingAt) {
    const bin = this.cells.get(this.key(l.x, l.z));
    if (!bin) return null;
    const reach = l.size * (0.22 + 0.16 * Math.abs(Math.cos(l.bank))),
      p = {};
    let best = low,
      anchor = null;
    for (const t of bin) {
      if (t.y + t.height + 0.09 < low || t.y - 0.05 > high) continue;
      const dx = l.x - t.x,
        dz = l.z - t.z;
      const spread = 0.72 * t.radius + reach + wind * 0.8 * t.height * t.height;
      if (dx * dx + dz * dz > spread * spread) continue;
      for (const shoulder of t.tuft.shoulders) {
        this.position(t, shoulder, time, wind, p);
        if (p.y < best || p.y > high || (l.x - p.x) ** 2 + (l.z - p.z) ** 2 > reach * reach)
          continue;
        const bearing = bearingAt(p.x - l.x, p.z - l.z);
        if (!bearing) continue;
        best = p.y;
        anchor = { tuft: t, shoulder, bearing };
      }
    }
    return anchor;
  }
}
