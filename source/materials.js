// Radial gradient kernels on an equilateral lattice. Offsetting the column by
// half the row period makes the rectangular texture wrap on both axes.
function makeSoilGrain(lattice) {
  const soilGradientX = Float32Array.from(lattice, (a) => Math.cos(2 * Math.PI * a));
  const soilGradientY = Float32Array.from(lattice, (a) => Math.sin(2 * Math.PI * a));
  return function soilGrain(u, v, period, salt) {
    const r = v * period,
      q = u * period - 0.5 * r;
    const i = Math.floor(q),
      j = Math.floor(r),
      a = q - i,
      b = r - j;
    const dx = a + 0.5 * b,
      dy = 0.8660254 * b,
      mask = period - 1;
    function kernel(col, row, x, y) {
      const w = Math.max(0, 0.75 - x * x - y * y),
        w2 = w * w;
      const ix = (((col + (row >> 1)) & mask) + 17 * salt) & 255;
      const iy = (((row & mask) + 31 * salt) & 255) << 8;
      return w2 * w2 * (soilGradientX[iy + ix] * x + soilGradientY[iy + ix] * y);
    }
    const centre =
      a + b < 1 ? kernel(i, j, dx, dy) : kernel(i + 1, j + 1, dx - 1.5, dy - 0.8660254);
    const value =
      0.5 +
      4.8 * (centre + kernel(i + 1, j, dx - 1, dy) + kernel(i, j + 1, dx - 0.5, dy - 0.8660254));
    return Math.max(0, Math.min(1, value));
  };
}

// All surface maps start from seeded noise or branching rules and are built once at startup.
function* generateForestMaterials() {
  const random = Woodland.random(0x64a9bb);
  const lattice = Float32Array.from({ length: 256 * 256 }, random);
  const tau = Math.PI * 2;
  const clamp = (x) => Math.max(0, Math.min(1, x));
  const mix = (a, b, t) => a + (b - a) * t;
  function smooth(lo, hi, x) {
    const t = clamp((x - lo) / (hi - lo));
    return t * t * (3 - 2 * t);
  }

  // Power-of-two lattice periods make even the warped height fields join at the UV seam.
  function noise(u, v, nx, ny, salt = 0) {
    const x = u * nx,
      y = v * ny,
      ix = Math.floor(x),
      iy = Math.floor(y);
    const sx = x - ix,
      sy = y - iy;
    const x0 = ((ix & (nx - 1)) + salt * 17) & 255;
    const x1 = (((ix + 1) & (nx - 1)) + salt * 17) & 255;
    const y0 = (((iy & (ny - 1)) + salt * 31) & 255) << 8;
    const y1 = ((((iy + 1) & (ny - 1)) + salt * 31) & 255) << 8;
    const fx = sx * sx * (3 - 2 * sx),
      fy = sy * sy * (3 - 2 * sy);
    return mix(
      mix(lattice[y0 + x0], lattice[y0 + x1], fx),
      mix(lattice[y1 + x0], lattice[y1 + x1], fx),
      fy,
    );
  }

  function normalMap(height, size, relief) {
    const image = new ImageData(size, size),
      data = image.data,
      mask = size - 1;
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const i = y * size + x;
        const dx =
          relief * (height[y * size + ((x - 1) & mask)] - height[y * size + ((x + 1) & mask)]);
        const dy =
          relief * (height[((y - 1) & mask) * size + x] - height[((y + 1) & mask) * size + x]);
        const scale = 127.5 / Math.sqrt(1 + dx * dx + dy * dy);
        data[i * 4] = 127.5 + dx * scale;
        data[i * 4 + 1] = 127.5 + dy * scale;
        data[i * 4 + 2] = 127.5 + scale;
        data[i * 4 + 3] = 255;
      }
    return image;
  }

  // Distances to adjacent elongated cells form furrows between individual bark plates.
  function bark() {
    const size = 1024,
      height = new Float32Array(size * size);
    const color = new ImageData(size, size),
      scaly = new ImageData(size, size);
    const xy = new Float32Array(32 * 8 * 2);
    for (let i = 0; i < xy.length; i++) xy[i] = 0.08 + 0.84 * random();
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const i = y * size + x,
          u = x / size,
          v = y / size;
        const warp = (noise(u, v, 8, 4, 1) - 0.5) * 0.06 + (noise(u, v, 32, 16, 2) - 0.5) * 0.014;
        const px = (u + warp) * 32,
          py = (v + 0.024 * noise(u, v, 8, 4, 8)) * 8;
        const ix = Math.floor(px),
          iy = Math.floor(py);
        let d1 = 10,
          d2 = 10,
          cell = 0;
        for (let j = iy - 1; j <= iy + 1; j++)
          for (let k = ix - 1; k <= ix + 1; k++) {
            const m = ((j & 7) * 32 + (k & 31)) * 2;
            const dx = k + xy[m] - px,
              dy = j + xy[m + 1] - py,
              d = dx * dx + dy * dy;
            if (d < d1) {
              d2 = d1;
              d1 = d;
              cell = m;
            } else if (d < d2) d2 = d;
          }
        const fibre = noise(u + warp, v, 128, 32, 3);
        const grain = noise(u + warp * 0.75, v, 256, 128, 4);
        const chip = noise(u, v, 64, 64, 6);
        const sand = noise(u, v, 512, 512, 5);
        const ridges = smooth(0.05, 0.38, Math.abs(fibre * 2 - 1) + (grain - 0.5) * 0.34);
        const edge = Math.sqrt(d2) - Math.sqrt(d1) + 0.075 * (grain - 0.5) + 0.045 * (sand - 0.5);
        const plate = smooth(0.012, 0.115, edge);
        const lip = smooth(0.061, 0.107, edge) * (1 - smooth(0.107, 0.19, edge));
        const fracture = Math.abs(noise(u + 0.014 * chip, v + 0.008 * grain, 16, 64, 17) - 0.5);
        const score = (1 - smooth(0.014, 0.065, fracture)) * smooth(0.46, 0.72, chip);
        const weather = noise(u, v, 4, 8, 19);
        const islands =
          0.32 * noise(u, v, 8, 8, 9) +
          0.22 * noise(u, v, 32, 32, 18) +
          0.2 * chip +
          0.15 * noise(u, v, 128, 128, 10) +
          0.11 * sand;
        const lichen = smooth(0.54, 0.6, islands) * (0.42 + 0.58 * grain);
        const pit = random();
        height[i] =
          plate * (0.24 + 0.17 * ridges + 0.09 * lip) +
          0.11 * fibre +
          0.12 * grain +
          0.065 * chip +
          0.056 * sand +
          0.027 * pit -
          0.14 * score +
          0.035 * lichen;
        const face =
          36 +
          plate * (26 + 16 * xy[cell] + 14 * ridges + 12 * lip) +
          38 * (weather - 0.5) +
          24 * (grain - 0.5) +
          29 * (chip - 0.5) +
          28 * (sand - 0.5) +
          33 * (pit - 0.5) -
          23 * score -
          9 * (1 - plate);
        const j = 4 * i,
          speckled = 0.66 + 0.34 * sand;
        color.data[j] = mix(face * 1.08, 147 * speckled, 0.48 * lichen);
        color.data[j + 1] = mix(face * 0.98, 149 * speckled, 0.48 * lichen);
        color.data[j + 2] = mix(face * 0.88, 139 * speckled, 0.48 * lichen);
        color.data[j + 3] = 255;
        // Birch exfoliates in thin horizontal strips with corky, broken lenticels.
        const layers = noise(u, v, 4, 16, 42),
          paperFibre = noise(u, v + 0.008 * layers, 64, 256, 46);
        const drift = 0.016 * noise(u, v, 4, 4, 47) + 0.002 * (fibre - 0.5);
        const tear = noise(u, v + drift, 32, 256, 48),
          gap = noise(u, v, 64, 64, 43);
        const lenticel = smooth(0.59, 0.8, tear) * smooth(0.41, 0.65, gap);
        const paperEdge = Math.abs(noise(u, v + drift, 8, 32, 45) - 0.53);
        const peeling = (1 - smooth(0.008, 0.058, paperEdge)) * smooth(0.48, 0.7, layers);
        const stain = smooth(0.52, 0.73, 0.6 * weather + 0.4 * noise(u, v, 16, 16, 49));
        const fibreLine = (paperFibre - 0.5) * 19 + (sand - 0.5) * 15;
        const paper =
          177 + 24 * (layers - 0.5) - 34 * stain - 77 * lenticel + 15 * peeling + fibreLine;
        scaly.data[j] = paper * 1.047 + 7 * stain;
        scaly.data[j + 1] = paper * 0.988;
        scaly.data[j + 2] = paper * 0.89 - 8 * stain;
        scaly.data[j + 3] =
          255 * clamp(0.45 + 0.13 * layers + 0.09 * paperFibre + 0.2 * peeling - 0.25 * lenticel);
      }
    const normal = normalMap(height, size, 5.7);
    for (let i = 0; i < height.length; i++) normal.data[i * 4 + 3] = 255 * clamp(height[i]);
    return { bark: color, barkN: normal, rugged: scaly };
  }

  // Long fibrous strips split and converge along a redwood bole. The same
  // fissures drive pigment, relief and the close-range parallax intersection.
  function redwoodBark() {
    const size = 1024,
      color = new ImageData(size, size),
      height = new Float32Array(size * size);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const u = x / size,
          v = y / size;
        const drift =
          0.047 * (noise(u, v, 8, 4, 81) - 0.5) + 0.009 * (noise(u, v, 32, 8, 82) - 0.5);
        const s = u + drift;
        const fold = noise(s, v, 32, 4, 83),
          split = noise(s + 0.013 * fold, v, 64, 8, 84);
        const fibre = noise(s + 0.003 * split, v, 256, 32, 85),
          splinter = noise(s, v, 128, 64, 86);
        const cleft = 1 - smooth(0.015, 0.19, Math.abs(fold - 0.5) * 2);
        const splitEdge =
          (1 - smooth(0.014, 0.13, Math.abs(split - 0.47) * 2)) * smooth(0.22, 0.74, splinter);
        const weather = noise(s, v, 8, 4, 87),
          dust = noise(u, v, 512, 256, 88);
        // Vertical seams split into shorter, fibrous plates where the outer
        // bark frays. Broken ends interrupt the grain locally at different heights.
        const seam = noise(s + 0.006 * fibre, v + 0.028 * fold, 64, 16, 89);
        const torn = 1 - smooth(0.012, 0.19, Math.abs(seam - 0.55) * 2);
        const end = noise(s, v + 0.037 * seam, 32, 64, 90);
        const breakage =
          (1 - smooth(0.03, 0.22, Math.abs(end - 0.5) * 2)) * smooth(0.51, 0.75, seam);
        const relief =
          0.33 +
          0.32 * fold +
          0.17 * fibre +
          0.11 * splinter +
          0.07 * dust -
          0.34 * cleft -
          0.17 * splitEdge -
          0.17 * torn -
          0.19 * breakage;
        const i = y * size + x;
        height[i] = clamp(relief);
        const face =
          43 +
          77 * relief +
          33 * weather +
          28 * (fibre - 0.5) +
          31 * (dust - 0.5) -
          18 * cleft -
          9 * torn;
        // Raised, weather-exposed fibres bleach to silver-brown. A fresh split
        // keeps its rusty core. Both follow the relief of the same bark.
        const patina = smooth(0.29, 0.67, 0.46 * weather + 0.27 * fibre + 0.27 * fold);
        const grey = (0.3 + 0.66 * patina) * (1 - 0.63 * cleft) * (1 - 0.26 * splitEdge);
        color.data[4 * i] = face * mix(1.21, 0.92, grey);
        color.data[4 * i + 1] = face * mix(0.75, 0.94, grey);
        color.data[4 * i + 2] = face * mix(0.53, 0.9, grey);
        color.data[4 * i + 3] = 255;
      }
    const normal = normalMap(height, size, 7.2);
    for (let i = 0; i < height.length; i++) normal.data[i * 4 + 3] = 255 * height[i];
    return { redwood: color, redwoodN: normal };
  }

  function sheet(w, h) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    return canvas.getContext('2d', { willReadFrequently: true });
  }
  function pixels(ctx) {
    return ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
  }

  // Blade margins, midrib, paired secondary veins and finer veinlets share a local coordinate system.
  function blade(id, birch) {
    const w = 108,
      h = 224,
      ctx = sheet(w, h),
      image = ctx.createImageData(w, h);
    const rng = Woodland.random(id * 253 + 831);
    const lean = (rng() - 0.5) * 0.18,
      teeth = 13 + Math.floor(rng() * 12);
    const pairs = 6 + Math.floor(rng() * 5),
      phase = rng(),
      pigment = rng();
    for (let y = 0; y < h; y++) {
      const t = (h - 5 - y) / (h - 10);
      if (t < 0 || t > 1) continue;
      const sine = Math.sin(Math.PI * t);
      const mid = 0.5 + lean * sine + 0.027 * Math.sin(2.4 * Math.PI * t + phase) * sine;
      const width = .47 * sine ** (birch ? .69 : .81) * (birch ? 1.29 - .71*t : 1.03 - .08*t);
      for (let x = 0; x < w; x++) {
        const lateral = x / w - mid,
          side = Math.sign(lateral);
        const saw = (t * teeth + (side > 0 ? 0.31 : 0.03)) % 1;
        const lobe = birch ? 0 : .33 * (.5 + .5 * Math.cos((7 + (id % 2)) * Math.PI * t + .74 * side)) ** 2;
        const edge = width * (1 - lobe - 0.044 * saw + 0.02 * Math.sin(18 * t + side * 3));
        const alpha = clamp((edge - Math.abs(lateral)) * w + 0.5);
        if (!alpha) continue;
        const q = Math.abs(lateral) / Math.max(width, 0.001);
        const branch = (t - 0.075 * (1.3 - t) * q ** 0.75) * pairs + (side > 0 ? 0.3 : 0);
        const veinDist = Math.abs(branch - Math.round(branch));
        const secondary = Math.exp(-veinDist * veinDist * 540) * (1 - q * 0.82);
        const centre = Math.exp(-Math.abs(lateral) * (103 + t * 140));
        const fine = Math.cos(t * 177 + q * 18 + 0.8 * Math.sin(branch * tau));
        const stain = noise(x / w, t, 8, 16, id) * 0.54 + noise(x / w, t, 32, 64, id) * 0.46;
        const fold = 0.89 + 0.13 * side * (1 - q) + 0.12 * sine - 0.15 * q;
        const tone =
          fold * (0.82 + 0.34 * stain + 0.028 * fine + 0.035 * rng()) +
          0.19 * secondary +
          0.24 * centre;
        const j = (y * w + x) * 4;
        image.data[j] = (73 + 31 * pigment) * tone;
        image.data[j + 1] = (84 + 35 * pigment) * tone;
        image.data[j + 2] = (41 + 22 * pigment) * tone;
        image.data[j + 3] = alpha * 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    return ctx.canvas;
  }

  function stroke(ctx, x, y, mx, my, ex, ey, width, color) {
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(mx, my, ex, ey);
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.stroke();
  }
  function attach(ctx, leaf, x, y, angle, length, width) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle + Math.PI / 2);
    ctx.drawImage(leaf, -width * 0.5, -length, width, length);
    ctx.restore();
  }

  // Only distant crown sprays use cutouts. Nearby lower boughs have individual leaf meshes.
  function foliage(blades, birch) {
    const size = 512,
      ctx = sheet(size * 2, size * 2), normals = sheet(size * 2, size * 2);
    normals.fillStyle = 'rgb(128,128,255)';
    normals.fillRect(0,0,size*2,size*2);
    const stamp = sheet(blades[0].width, blades[0].height);
    function leafAt(leaf,x,y,angle,len,width,bank) {
      const w = leaf.width, h = leaf.height, face = bank * .81;
      const normal = tilt => {
        const tx = -Math.sin(angle)*tilt+.15*Math.cos(angle);
        const ty = Math.cos(angle)*tilt+.15*Math.sin(angle);
        return 'rgb('+[128+119*tx,128+119*ty,128+119*Math.sqrt(Math.max(.05,1-tx*tx-ty*ty))].map(Math.round)+')';
      };
      const pigment = stamp.createLinearGradient(0,0,w,0);
      pigment.addColorStop(0,normal(face-.29)); pigment.addColorStop(.46,normal(face-.17));
      pigment.addColorStop(.54,normal(face+.15)); pigment.addColorStop(1,normal(face+.36));
      stamp.clearRect(0,0,w,h); stamp.drawImage(leaf,0,0);
      stamp.globalCompositeOperation='source-in'; stamp.fillStyle=pigment; stamp.fillRect(0,0,w,h);
      stamp.globalCompositeOperation='source-over';
      const projected = width * Math.sqrt(Math.max(.14,1-face*face));
      attach(ctx,leaf,x,y,angle,len,projected);
      attach(normals,stamp.canvas,x,y,angle,len,projected);
    }
    for (let id = 0; id < 4; id++) {
      const rng = Woodland.random(291 + id * 937),
        count = 12,
        bend = (rng() - 0.5) * 84;
      for (const layer of [ctx,normals]) {
        layer.save(); layer.translate((id & 1) * size, (id >> 1) * size);
        layer.beginPath(); layer.rect(4, 4, size - 8, size - 8); layer.clip();
      }
      const stem = (t) => [
        size * 0.5 + bend * t * t + 7 * Math.sin(t * 4 + id),
        size * (0.97 - 0.89 * t),
      ];
      for (let j = 0; j < count; j++) {
        const t = j / count,
          [x, y] = stem(t),
          [ex, ey] = stem((j + 1) / count);
        stroke(ctx, x, y, x, y, ex, ey, 4.2 * (1 - 0.78 * t), '#685b43');
      }
      for (let j = 0; j < count; j++) {
        const t = 0.07 + (0.86 * j) / count,
          [x, y] = stem(t),
          sign = j % 2 ? -1 : 1;
        const run = size * 0.43 * (1 - 0.45 * t) * (0.79 + 0.21 * rng()),
          lift = (0.4 + 0.33 * rng()) * run;
        stroke(
          ctx,
          x,
          y,
          x + run * sign * 0.52,
          y - lift * 0.49 + run * 0.13,
          x + sign * run,
          y - lift,
          2.1,
          '#746849',
        );
        const leafCount = (birch ? 6 : 5) + Math.floor(rng() * 3);
        for (let k = 0; k < leafCount; k++) {
          const q = 0.11 + (0.82 * k) / leafCount,
            lx = x + sign * run * q,
            ly = y - lift * q + run * 0.07 * Math.sin(q * Math.PI);
          const len = (birch ? 37 : 46) + 27 * rng(),
            angle = Math.atan2(
              k % 2 ? 0.45 + 0.4 * rng() : -1.28 + 0.33 * rng(),
              sign * (0.44 + 0.56 * rng()),
            );
          leafAt(
            blades[(id + k + j) % blades.length],
            lx,
            ly,
            angle,
            len,
            len * (.47 + .21 * rng()),
            .81 * Math.sin(1.74*j + 2.19*k + id),
          );
        }
        leafAt(blades[id], x + sign * run, y - lift, Math.atan2(-lift, sign * run), 41, 21, .46*Math.sin(id+j));
      }
      const [x, y] = stem(0.97);
      leafAt(blades[id], x, y, -Math.PI / 2, 29, 14, .17);
      ctx.restore(); normals.restore();
    }
    const result = pixels(ctx);
    // Supply natural colours for transparent texels when WebGL builds the smaller mip levels.
    for (let i = 0; i < result.data.length; i += 4)
      if (!result.data[i + 3]) {
        result.data[i] = 67;
        result.data[i + 1] = 92;
        result.data[i + 2] = 45;
      }
    return birch ? {birchSprays: result, birchFoliageN: pixels(normals)} :
      {sprays: result, oakFoliageN: pixels(normals)};
  }

  function pineSprays(redwood) {
    const tile = 512, color = sheet(tile * 2, tile * 2), normals = sheet(tile * 2, tile * 2);
    const rgb = (r, g, b) => 'rgb(' + [r, g, b].map(Math.round).join(',') + ')';
    normals.fillStyle = 'rgb(128,128,255)';
    normals.fillRect(0, 0, tile * 2, tile * 2);
    function needle(ctx, x, y, dx, dy, w, pigment) {
      const len = Math.hypot(dx, dy), sx = -dy * w / len, sy = dx * w / len;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + dx * .45 + sx, y + dy * .45 + sy, x + dx, y + dy);
      ctx.quadraticCurveTo(x + dx * .45 - sx, y + dy * .45 - sy, x, y);
      ctx.fillStyle = pigment;
      ctx.fill();
    }
    for (let k = 0; k < 4; k++) {
      const rng = Woodland.random(7381 + 719 * k + (redwood ? 0 : 773));
      for (const ctx of [color, normals]) {
        ctx.save();
        ctx.translate((k % 2) * tile, Math.floor(k / 2) * tile);
        ctx.beginPath(); ctx.rect(3, 3, tile - 6, tile - 6); ctx.clip();
      }
      const reach = [157, 181, 165, 148][k], whorls = [12, 15, 11, 14][k];
      const spine = t => [250 + (13 + k * 6) * t * Math.sin(k + 3 * t), 494 - 466 * t];
      for (let j = 0; j < whorls; j++) {
        const p = spine(j / whorls), q = spine((j + 1) / whorls);
        stroke(color, ...p, ...p, ...q, 4.7 - 3.6 * j / whorls, '#756044');
        for (const side of [-1, 1]) {
          const t = (j + .49 * rng()) / whorls;
          const [x, y] = spine(t);
          const cohort = .81 + .21*Math.sin(j*1.4+k+side*.7);
          const span = reach * (.28 + .72 * Math.sin(Math.PI * (.09 + .88 * t))) *
            (.65 + .47 * rng()) * cohort;
          const rise = (31 + (k % 2 ? 65 : 46) * rng()) * (1 - .39 * t);
          const dip = (.09 + .17 * rng()) * span;
          const along = u => [x + side * span * u, y - rise * u + dip * u * (1 - u)];
          const end = along(1);
          stroke(color, x, y, x + side * span * .5, y - rise * .5 + dip * .5, ...end, 2.6, '#626646');
          const ranks = Math.floor((redwood ? 10 : 12) + span * .093);
          for (let n = 0; n < ranks; n++)
            for (const flank of [-1, 1]) {
              const u = (n + .2 + .50 * rng()) / ranks, base = along(u);
              const spiral = n * 2.39996 + j * 1.1 + flank;
              const radial = redwood ? 1 : .43 + .69 * Math.abs(Math.sin(spiral));
              const az = Math.atan2(-rise + dip * (1 - 2 * u), side * span) +
                flank * (redwood ? .82 + .62 * rng() : .47 + .96 * rng()) * radial;
              const len = (15 + 22 * rng()) * (.53 + .47 * Math.sin(Math.PI * (.14 + .76 * u)));
              const dx = Math.cos(az) * len, dy = Math.sin(az) * len;
              const width = (redwood ? 3.1 : 2.7) + 2.2 * rng();
              const fresh = .24*t + .34*u + .30*Math.max(0,(u-.70)/.30) + .12*rng();
              const tone = (44 + 51 * fresh) * (.85 + .30 * rng());
              needle(color, ...base, dx, dy, width,
                rgb(tone * (.71 + .30*fresh), tone * (redwood ? 1.30 : 1.22), tone * (redwood ? .72-.15*fresh : .84-.21*fresh)));
              const curl = flank * (.43 + .22 * rng());
              needle(normals, ...base, dx, dy, width,
                rgb(128 - Math.sin(az) * curl * 127, 128 + Math.cos(az) * curl * 127, 232));
            }
        }
      }
      for (const ctx of [color, normals]) ctx.restore();
    }
    const out = pixels(color);
    for (let i = 0; i < out.data.length; i += 4)
      if (!out.data[i + 3]) {
        out.data[i] = 55; out.data[i + 1] = 79; out.data[i + 2] = 43;
      }
    return redwood ? { needles: out, needleNormals: pixels(normals) } :
      { firNeedles: out, firFoliageN: pixels(normals) };
  }
  // Mesh UVs span the actual blade from margin to margin. Veins remain aligned as it folds.
  function lamina(dry) {
    const w = 256,
      h = 512,
      img = new ImageData(w, h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const u = x / (w - 1),
          t = y / (h - 1),
          q = Math.abs(u * 2 - 1),
          side = u > 0.5 ? 1 : -1;
        const drift = 0.055 * Math.sin(7.3 * t + side) + 0.028 * Math.sin(19 * t + q);
        const path =
          (t - 0.112 * q ** 0.83 - 0.029 * q * q * Math.sin(15 * t + side)) * 7.4 +
          drift +
          (side > 0 ? 0.31 : 0);
        const rib = Math.abs(path - Math.round(path));
        const secondary = Math.exp(-rib * rib * 490) * (1 - 0.72 * q);
        const mid = Math.exp(-q * (47 + 69 * t));
        // Tertiary veins enclose irregular areoles between successive ribs.
        // Warping a Voronoi edge field keeps the loops attached to those ribs.
        const warp = 0.56 * noise(u, t, 16, 16, 173) - 0.28;
        const vx = q * 11.7 + 0.46 * path + warp,
          vy = path * 3.55 + 0.61 * q + 0.37 * noise(u, t, 32, 16, 174);
        const ix = Math.floor(vx),
          iy = Math.floor(vy);
        let nearest = 9,
          second = 9;
        for (let oy = -1; oy <= 1; oy++)
          for (let ox = -1; ox <= 1; ox++) {
            const j = ((iy + oy) & 255) * 256 + ((ix + ox) & 255);
            const dx = ix + ox + 0.12 + 0.76 * lattice[j] - vx,
              dy = iy + oy + 0.12 + 0.76 * lattice[j ^ 27329] - vy;
            const dist = dx * dx + dy * dy;
            if (dist < nearest) {
              second = nearest;
              nearest = dist;
            } else second = Math.min(second, dist);
          }
        const veins =
          Math.exp(-((Math.sqrt(second) - Math.sqrt(nearest)) ** 2) * 540) * (0.45 + 0.55 * q);
        const mottled =
          0.43 * noise(u, t, 8, 8, 54) +
          0.31 * noise(u, t, 32, 32, 57) +
          0.26 * noise(u, t, 128, 128, 60);
        const spot = smooth(0.55, 0.7, mottled);
        const edge = smooth(0.72, 1, q) * (0.46 + 0.54 * noise(u, t, 16, 64, 67));
        const light =
          0.85 +
          0.18 * t +
          0.07 * (1 - q) +
          0.17 * secondary +
          0.21 * mid +
          0.052 * veins +
          0.29 * (mottled - 0.5) -
          0.18 * edge;
        const j = (y * w + x) * 4;
        img.data[j] = (dry ? 148 - 44 * spot : 82 - 18 * spot) * light;
        img.data[j + 1] = (dry ? 100 - 51 * spot : 106 - 19 * spot) * light;
        img.data[j + 2] = (dry ? 52 - 20 * spot : 53 - 15 * spot) * light;
        img.data[j + 3] =
          255 * clamp(0.24 + 0.42 * mid + 0.17 * secondary + 0.069 * veins + 0.14 * mottled);
      }
    return img;
  }
  // Encode pigment, dry tissue and the slope across vascular bundles separately.
  // Each of the four blades has its own uneven spacing and margin damage.
  function grassSurface() {
    const width = 128, height = 512, img = new ImageData(width * 4, height);
    for (let blade = 0; blade < 4; blade++) {
      const rng = Woodland.random(81109 + blade);
      const ribs = Array.from({ length: 9 }, (_, i) => (i + .18 + .56 * rng()) / 9);
      for (let y = 0; y < height; y++) {
        const t = y / (height - 1);
        for (let x = 0; x < width; x++) {
          const u = x / (width - 1), margin = Math.abs(2 * u - 1);
          const drift = .023 * Math.sin(7 * t + blade) + .016 * Math.sin(3 * t + 1.9 * blade);
          const cell = noise(u, t, 64, 128, 33 + blade);
          const chlorophyll = noise(u + drift, t, 16, 8, 71 + blade);
          const position = u + drift * (1 - margin) * Math.sin(t * Math.PI);
          const vein = ribs[Math.min(8, Math.floor(9 * Math.max(0, Math.min(.999, position))))];
          const delta = (position - vein) / .020;
          const rib = Math.exp(-delta * delta);
          const mid = (u - .5 - .34 * drift) / .035, ridge = Math.exp(-mid * mid);
          const dry = smooth(.56, .82, noise(u, t, 8, 32, 99 + blade)) *
            (.20 + .80 * smooth(.53, 1, margin));
          const idx = 4 * (y * img.width + blade * width + x);
          img.data[idx] = 255 * clamp(.39 + .31 * chlorophyll + .15 * cell + .12 * rib + .13 * ridge);
          img.data[idx + 1] = 255 * dry;
          img.data[idx + 2] = 128 + 42 * delta * rib + 68 * mid * ridge;
          img.data[idx + 3] = 255;
        }
      }
    }
    return img;
  }
  // Open venation of a fern pinna. A lateral leaves the costa, then forks
  // towards the margin. Vein relief and chlorophyll vary independently.
  function fernSurface() {
    const w = 256, h = 512, img = new ImageData(w, h);
    const rib = f => Math.exp(-170 * (f - Math.round(f)) ** 2);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const u = x / (w - 1), t = y / (h - 1), q = Math.abs(2 * u - 1);
      const costa = Math.exp(-q * (31 + 55 * t));
      const along = t * 12.3 + (u > .5 ? .24 : 0) - 1.03 * q - .16 * q * q;
      const fork = .46 * smooth(.28, .95, q);
      const veins = Math.max(rib(along + fork), rib(along - fork)) * (1 - .63 * q);
      const blotch = noise(u, t, 8, 16, 921);
      const cells = noise(u, t, 64, 128, 922);
      const pigment = .69 + .20 * t + .19 * blotch + .13 * cells + .19 * costa + .13 * veins;
      const rim = smooth(.83, 1, q) * (.31 + .69 * blotch);
      const k = 4 * (y * w + x);
      img.data[k] = (72 + 17 * t + 16 * rim) * pigment;
      img.data[k + 1] = (99 + 18 * t - 6 * rim) * pigment;
      img.data[k + 2] = (50 + 12 * (1 - t) - 11 * rim) * pigment;
      img.data[k + 3] = 255 * (.18 + .10 * cells + .44 * costa + .24 * veins);
    }
    return img;
  }
  // Arcuate primary veins emerge from the petiole, following the cupped blade
  // to the apex. Smaller transverse veins enclose the tissue between them.
  function lilySurface() {
    const w = 256, h = 512, image = new ImageData(w,h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const t = y / h, q = x / w * 2 - 1, side = Math.abs(q);
      const course = side * (3.5 + .48 * t) + .21 * Math.sin(t * 4.4) +
        .14 * (noise(x/w,t,8,8,41)-.5);
      const rib = Math.exp(-460 * (course - Math.round(course)) ** 2);
      const centre = Math.exp(-side * (42 + 48 * t));
      const cross = 20 * t + course * .83 + 2.3 * noise(x/w,t,8,8,102);
      const network = Math.exp(-190 * (cross - Math.round(cross)) ** 2);
      const cells = .55 * noise(x/w,t,16,32,86) + .45 * noise(x/w,t,128,128,32);
      const body = .72 + .26 * cells + .10 * Math.sin(Math.PI*t) + .10 * (1-side);
      const i = 4 * (y*w+x);
      image.data[i] = 81 * body + 17 * rib + 12 * centre + 6 * network;
      image.data[i+1] = 117 * body + 15 * rib + 20 * centre + 5 * network;
      image.data[i+2] = 53 * body + 9 * rib + 9 * centre + 3 * network;
      image.data[i+3] = 255 * (.22 + .30 * centre + .23 * rib + .06 * network + .09 * cells);
    }
    return image;
  }

  function mossMap() {
    const size = 512,
      img = new ImageData(size, size);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const u = x / size,
          v = y / size,
          coarse = noise(u, v, 8, 8, 114),
          buds = noise(u, v, 64, 64, 122),
          tips = noise(u, v, 256, 256, 124);
        const fibre = noise(u + 0.018 * buds, v, 128, 64, 125);
        const h = 0.33 * coarse + 0.32 * buds + 0.23 * tips + 0.12 * fibre;
        const pigment = smooth(0.46, 0.73, h);
        const i = 4 * (y * size + x);
        img.data[i] = 36 + 67 * h + 30 * pigment;
        img.data[i + 1] = 44 + 73 * h + 21 * pigment;
        img.data[i + 2] = 18 + 47 * h + 9 * pigment;
        img.data[i + 3] = 255 * h;
      }
    // Top-down feather moss: stems creep in the same local direction while their
    // pinnae branch left and right. Younger terminal leaves rise above old tissue.
    const rng = Woodland.random(87951), mask = size - 1;
    function pinna(x, y, dx, dy, lift, age) {
      const steps = Math.ceil(Math.hypot(dx, dy) * 1.4);
      for (let k = 0; k <= steps; k++) {
        const t = k / steps, px = x + t * dx - .10 * dy * t * t;
        const py = y + t * dy + .10 * dx * t * t;
        const width = .28 + .64 * Math.sin(Math.PI * (.15 + .82 * t));
        for (let v = Math.floor(py - 1); v <= py + 1; v++)
          for (let u = Math.floor(px - 1); u <= px + 1; u++) {
            const w = clamp(width + .46 - Math.hypot(px - u, py - v));
            if (!w) continue;
            const i = 4 * ((v & mask) * size + (u & mask));
            const h = lift + 17 * t, blend = w * smooth(-32, 12, h - img.data[i+3]);
            if (!blend) continue;
            const tip = .75 * age + .25 * t;
            img.data[i] = mix(img.data[i], 43 + 88 * tip, blend);
            img.data[i+1] = mix(img.data[i+1], 61 + 83 * tip, blend);
            img.data[i+2] = mix(img.data[i+2], 21 + 39 * tip, blend);
            img.data[i+3] = Math.max(img.data[i+3], h * w);
          }
      }
    }
    for (let i = 0; i < 2100; i++) {
      const x = size * rng(), y = size * rng();
      const a = 6 * noise(x / size,y / size,4,4,60) + (rng() - .5) * 3.8;
      const run = 8 + 24 * rng(), curl = (rng() - .5) * .98;
      const level = 107 + 82 * rng(), fresh = .13 + .53 * rng();
      for (let j = 0; j < 9; j++) {
        const t = j / 9, heading = a + curl * t, dx = Math.cos(heading), dy = Math.sin(heading);
        const px = x + run * t * dx, py = y + run * t * dy;
        for (const side of [-1,1]) {
          const len = run * (.10 + .15 * Math.sin(Math.PI * t)) * (.82 + .28 * rng());
          const bearing = heading + side * (.64 + .43 * rng());
          pinna(px,py,Math.cos(bearing)*len,Math.sin(bearing)*len,level+17*t,fresh+.25*t);
        }
      }
    }
    return img;
  }
  const soilGrain = makeSoilGrain(lattice);
  // Overwintered grass lies in overlapping fans against the soil. Store its
  // age, pigment, relief and coverage separately so it responds to the live light.
  function thatchMap() {
    const size = 512, mask = size - 1, img = new ImageData(size, size);
    const rng = Woodland.random(130029);
    for (let patch = 0; patch < 154; patch++) {
      const x = size * rng(), y = size * rng(), az = tau * rng();
      const old = rng(), count = 7 + Math.floor(12 * rng());
      for (let j = 0; j < count; j++) {
        const a = az + 2.8 * (rng() - 0.5), cs = Math.cos(a), sn = Math.sin(a);
        const len = 10 + 65 * rng() ** 1.4, width = 0.52 + 1.13 * rng(),
          bend = len * (rng() - 0.5) * 0.81, age = 0.66 * old + 0.34 * rng();
        const sx = x + 11 * (rng() - 0.5), sy = y + 11 * (rng() - 0.5);
        const tone = 0.31 + 0.56 * rng();
        for (let k = 0; k <= Math.ceil(len); k++) {
          const t = Math.min(1, k / len), side = bend * t * t;
          const px = sx + cs * len * t - sn * side, py = sy + sn * len * t + cs * side;
          const r = width * (0.78 + 0.22 * Math.sin(t * Math.PI)) * (1 - 0.87 * t ** 2);
          for (let v = Math.floor(py - r - 1); v <= py + r + 1; v++)
            for (let u = Math.floor(px - r - 1); u <= px + r + 1; u++) {
              const dist = Math.hypot(u - px, v - py), f = clamp(r + 0.55 - dist);
              if (!f) continue;
              const n = 4 * ((v & mask) * size + (u & mask));
              const ridge = 1 - Math.min(1, dist / r);
              img.data[n] = mix(img.data[n], 255 * age, f);
              img.data[n + 1] = mix(img.data[n + 1], 255 * tone * (0.81 + 0.16 * ridge + 0.13 * t), f);
              img.data[n + 2] = mix(img.data[n + 2], 66 + 84 * ridge + 71 * Math.sin(Math.PI * t), f);
              img.data[n + 3] = mix(img.data[n + 3], 255, f);
            }
        }
      }
    }
    return img;
  }
  // Build the compressed organic horizon in a periodic tile. The alpha channel
  // records the material standing above the soil, including splits in the lamina.
  function leafMould() {
    const size = 1024, mask = size - 1, tile = new ImageData(size,size);
    const rng = Woodland.random(417893);
    function lay(x,y,r,g,b,relief,coverage) {
      const i = 4 * ((y & mask) * size + (x & mask));
      tile.data[i] = mix(tile.data[i],r,coverage);
      tile.data[i+1] = mix(tile.data[i+1],g,coverage);
      tile.data[i+2] = mix(tile.data[i+2],b,coverage);
      tile.data[i+3] = mix(tile.data[i+3],relief,coverage);
    }
    for (let patch = 0; patch < 216; patch++) {
      const cx = size * rng(), cy = size * rng(), orientation = tau * rng();
      const scatter = 22 + 68 * rng(), count = 6 + Math.floor(16 * rng());
      for (let j = 0; j < count; j++) {
        const x = cx + (rng() - .5) * scatter, y = cy + (rng() - .5) * scatter;
        const az = orientation + (rng() - .5) * 4.8, cs = Math.cos(az), sn = Math.sin(az);
        const len = 6 + 27 * rng(), width = len * (.19 + .23 * rng());
        const tear = -.72 + .94 * rng(), turn = rng() * tau, tone = 58 + 62 * rng();
        const curl = 21 + 67 * rng(), rust = rng(), brokenSide = rng() < .5 ? -1 : 1;
        const extent = Math.ceil(len + width + 2);
        for (let v = Math.floor(y-extent); v <= y+extent; v++)
          for (let u = Math.floor(x-extent); u <= x+extent; u++) {
            const dx = u-x, dy=v-y, t = (dx*cs+dy*sn)/len;
            if (Math.abs(t) >= 1) continue;
            const nerve = .17 * Math.sin(3*t+turn) + .19*t*t;
            const q = (-dx*sn+dy*cs)/width - nerve;
            const shape = (1-t*t) ** .73 * (1-.22*t);
            const ribs = 4.3*(t-.29*Math.abs(q))+.2*Math.sin(5*t+turn);
            const vein = Math.exp(-79*(ribs-Math.round(ribs))**2);
            const fibre = noise(u/size,v/size,128,128,72);
            const rim = shape*(.81+.15*Math.cos(4*ribs+turn)+.09*fibre)-Math.abs(q);
            const split = t-tear+.31*q*brokenSide+.23*Math.sin(4*q+turn)+.19*(fibre-.5);
            const inside = Math.min(width*rim, len*split);
            if (inside <= -.55) continue;
            const ridge = Math.exp(-11*Math.abs(q));
            const lip = Math.exp(-Math.max(0,inside)*.7);
            const stain = .70+.27*fibre+.14*vein+.12*ridge+.18*lip-.12*q*brokenSide;
            const ochre=tone*stain;
            lay(u,v,ochre*(1.04+.15*rust),ochre*(.78+.12*rust),ochre*(.61-.12*rust),
              96+curl*(.32+.41*ridge+.55*lip)+29*fibre,clamp(inside+.55));
          }
      }
    }
    // Short, detached needle pairs still show a raised spine over older fragments.
    for (let j=0;j<5300;j++) {
      const x=rng()*size, y=rng()*size, az=tau*rng(), cs=Math.cos(az), sn=Math.sin(az);
      const len=4+22*rng(), bow=(rng()-.5)*len*.26, tone=55+64*rng();
      for (let k=0;k<=len;k+=.8) {
        const t=k/len, bend=4*t*(1-t)*bow, px=x+cs*k-sn*bend,py=y+sn*k+cs*bend;
        for (let v=Math.floor(py)-1;v<=py+1;v++) for(let u=Math.floor(px)-1;u<=px+1;u++){
          const w=clamp(1.04-Math.hypot(px-u,py-v))*(.72+.24*Math.sin(Math.PI*t));
          if(w) lay(u,v,tone*1.16,tone*.89,tone*.60,124+57*Math.sin(Math.PI*t),w);
        }
      }
    }
    return tile;
  }

  // Shed conifer sprays break down as a stem with a few attached needles.
  // Rasterise the buried layer; loose shoots above it are separate bodies.
  function needleBed() {
    const size = 768, img = new ImageData(size, size), rng = Woodland.random(774103);
    function stroke(x, y, dx, dy, bow, width, tone, relief) {
      const length = Math.hypot(dx, dy), steps = Math.ceil(length * 1.2);
      const nx = -dy / length, ny = dx / length;
      for (let k = 0; k <= steps; k++) {
        const t = k / steps, curve = 4 * t * (1 - t) * bow;
        const px = x + dx * t + nx * curve, py = y + dy * t + ny * curve;
        const radius = width * (1 - .77 * t * t);
        for (let j = Math.floor(py - radius - .5); j <= py + radius + .5; j++)
          for (let i = Math.floor(px - radius - .5); i <= px + radius + .5; i++) {
            const w = clamp(radius + .5 - Math.hypot(i - px, j - py));
            if (!w) continue;
            const n = 4 * (((j + size) % size) * size + (i + size) % size);
            const light = tone * (.82 + .20 * t + .12 * w);
            img.data[n] = mix(img.data[n], 1.16 * light, w);
            img.data[n+1] = mix(img.data[n+1], .87 * light, w);
            img.data[n+2] = mix(img.data[n+2], .59 * light, w);
            img.data[n+3] = mix(img.data[n+3], relief + 22 * w, w);
          }
      }
    }
    for (let k = 0; k < 4100; k++) {
      const x = rng() * size, y = rng() * size, az = tau * rng();
      const cs = Math.cos(az), sn = Math.sin(az);
      const twig = k > 3680, length = twig ? 11 + 32 * rng() : 3 + 13 * rng();
      const bow = (rng() - .5) * length * .19, tone = 49 + 65 * rng();
      stroke(x, y, cs * length, sn * length, bow, twig ? 1.14 : .69, tone, 100);
      if (!twig) continue;
      const pairs = 4 + Math.floor(length * .17);
      for (let j = 0; j < pairs; j++) for (const side of [-1, 1]) {
        if (rng() < .22) continue;
        const u = (j + .21 + .25 * rng()) / pairs, c = 4 * u * (1 - u) * bow;
        const angle = az + side * (.70 + .52 * rng());
        const len = (.13 + .16 * Math.sin(Math.PI * u)) * length * (.64 + .39 * rng());
        stroke(x + cs * length * u - sn * c, y + sn * length * u + cs * c,
          Math.cos(angle) * len, Math.sin(angle) * len, side * .09 * len, .85, tone, 125);
      }
    }
    return img;
  }
  function floorMaps() {
    const size = 1024,
      height = new Float32Array(size * size),
      earth = new ImageData(size, size);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const i = y * size + x,
          u = x / size,
          v = y / size;
        const humus = soilGrain(u, v, 8, 29);
        const a = u + 0.025 * (humus - 0.5),
          b = v + 0.016 * Math.sin(tau * (u + v));
        const detritus = soilGrain(a + b, b - a, 32, 31);
        const coarse = soilGrain(2 * a + b, 2 * b - a, 64, 32);
        const grit = soilGrain(a - 2 * b, b + 2 * a, 128, 33);
        const moss = smooth(0.49, 0.72, 0.6 * humus + 0.25 * detritus + 0.15 * coarse);
        const pebbles = smooth(0.52, 0.86, coarse * 0.75 + grit * 0.25);
        const grain = random();
        height[i] = 0.35 * detritus + 0.22 * coarse + 0.09 * grit + 0.24 * pebbles + 0.045 * grain;
        const value =
          37 + 25 * detritus + 21 * coarse + 24 * grit + 23 * pebbles + 18 * (grain - 0.5);
        earth.data[4 * i] = value * (1.09 - moss * 0.23);
        earth.data[4 * i + 1] = value * (0.91 + moss * 0.13);
        earth.data[4 * i + 2] = value * (0.73 - moss * 0.06);
        earth.data[4 * i + 3] = 255;
      }
    // A hummock contains broken fibres and woody fragments at several scales. Their rims
    // rise through the same height field that produces the normals and the parallax relief.
    for (let k = 0; k < 5800; k++) {
      const x = random() * size,
        y = random() * size,
        a = random() * tau,
        cs = Math.cos(a),
        sn = Math.sin(a);
      const fibre = k < 1780,
        len = fibre ? 2.7 + 16 * random() ** 2 : 1.2 + 4.5 * random() ** 2;
      const wide = fibre ? 0.45 + 1.2 * random() : 0.65 + 2.7 * random(),
        r = Math.ceil(len + wide + 1);
      const tone = 36 + 66 * random(),
        arch = 0.08 + 0.12 * random();
      for (let yy = Math.floor(y - r); yy <= y + r; yy++)
        for (let xx = Math.floor(x - r); xx <= x + r; xx++) {
          const dx = xx - x,
            dy = yy - y,
            along = (dx * cs + dy * sn) / len;
          if (Math.abs(along) >= 1) continue;
          const cross = (-dx * sn + dy * cs - (1 - along * along) * len * arch) / wide;
          const inside = 1 - along * along - cross * cross;
          if (inside <= 0) continue;
          const at = (yy & 1023) * size + (xx & 1023),
            n = at * 4;
          height[at] += 0.19 * Math.sqrt(inside);
          const weight = clamp(inside * 2.7) * 0.78;
          earth.data[n] = mix(earth.data[n], tone * 1.24, weight);
          earth.data[n + 1] = mix(earth.data[n + 1], tone * 0.96, weight);
          earth.data[n + 2] = mix(earth.data[n + 2], tone * 0.72, weight);
        }
    }
    // Fallen needles form overlapping, slightly curved strokes in the duff.
    // Rasterise the contact rim and cylindrical relief into the same periodic
    // substrate; near the eye loose shoots are separate simulated geometry.
    for (let i = 0; i < 6100; i++) {
      const x = random() * size,
        y = random() * size,
        az = tau * random(),
        length = 5 + 21 * random() ** 1.5;
      const cs = Math.cos(az),
        sn = Math.sin(az),
        curve = (random() - 0.5) * 0.24 * length;
      const light = 42 + 56 * random(),
        radius = 0.3 + 0.35 * random(),
        fresh = random();
      for (let k = 0; k <= length; k += 0.7) {
        const f = k / length,
          arch = 4 * curve * f * (1 - f);
        const px = x + cs * k - sn * arch,
          py = y + sn * k + cs * arch;
        for (let j = Math.floor(py - 1); j <= py + 1; j++)
          for (let h = Math.floor(px - 1); h <= px + 1; h++) {
            const dist = Math.hypot(h - px, j - py),
              weight = clamp(radius + 0.48 - dist) * (0.35 + 0.55 * Math.sin(Math.PI * f) ** 0.36);
            if (weight <= 0) continue;
            const idx = (j & 1023) * size + (h & 1023);
            for (let c = 0; c < 3; c++)
              earth.data[4 * idx + c] = mix(
                earth.data[4 * idx + c],
                light * [1.27, 0.87 + 0.15 * fresh, 0.5][c],
                weight,
              );
            height[idx] = Math.min(0.96, height[idx] + weight * 0.046);
          }
      }
    }
    // Compressed bark scales and half-buried woody fibres belong to the duff.
    // Their jagged rims, raised centres and embedded ends all share the
    // periodic height field; loose leaves above it remain simulated objects.
    const debris = Woodland.random(36043),
      mask = size - 1;
    function splinter(x, y, heading, length, width, pigment, depth, seed) {
      const cs = Math.cos(heading),
        sn = Math.sin(heading);
      const rx = Math.ceil(Math.abs(cs) * length + Math.abs(sn) * width * 1.6 + 2);
      const ry = Math.ceil(Math.abs(sn) * length + Math.abs(cs) * width * 1.6 + 2);
      for (let py = Math.floor(y - ry); py <= y + ry; py++)
        for (let px = Math.floor(x - rx); px <= x + rx; px++) {
          const dx = px - x,
            dy = py - y,
            u = (dx * cs + dy * sn) / length;
          if (Math.abs(u) >= 1) continue;
          const wave = 0.27 * Math.sin(2.8 * u + seed) + 0.13 * u * u;
          const side = (-dx * sn + dy * cs) / width - wave;
          const profile =
            (1 - u * u) ** 0.47 *
            (0.67 + 0.19 * Math.sin(4 * u + seed) + 0.11 * Math.sin(11 * u - seed));
          const edge = profile - Math.abs(side) + 0.055 * Math.sin(19 * u + 4.3 * side + seed);
          if (edge <= -0.15) continue;
          const i = (py & mask) * size + (px & mask),
            j = i * 4;
          const ridge =
            0.5 + 0.5 * Math.sin(side * 16 + 1.3 * u + seed + 0.55 * Math.sin(3 * u + seed));
          const tooth = 0.45 + 0.55 * Math.sin(side * 31 + u * 3 + seed);
          const body = smooth(-0.03, 0.15, edge),
            lip = smooth(0.01, 0.25, edge);
          const bleach = pigment * (0.78 + 0.28 * ridge + 0.11 * tooth + 0.15 * u);
          const embedded = 0.67 + 0.33 * Math.sin(2.6 * u + seed);
          const overlap = body * embedded;
          const contact = 1 - 0.21 * (1 - body) * smooth(-0.15, 0.01, edge);
          const damp = 0.22 * (1 - embedded);
          earth.data[j] = mix(earth.data[j] * contact, bleach * (1.09 - damp), overlap);
          earth.data[j + 1] = mix(earth.data[j + 1] * contact, bleach * (0.87 - damp), overlap);
          earth.data[j + 2] = mix(earth.data[j + 2] * contact, bleach * (0.64 - damp), overlap);
          height[i] = clamp(
            height[i] + depth * overlap * (0.32 + 0.68 * lip) * (0.73 + 0.27 * ridge),
          );
        }
    }
    for (let patch = 0; patch < 260; patch++) {
      const x = debris() * size,
        y = debris() * size,
        heading = debris() * tau;
      const n = 2 + Math.floor(8 * debris()),
        pigment = 43 + 64 * debris();
      for (let j = 0; j < n; j++) {
        const az = debris() * tau,
          r = Math.sqrt(debris()) * 43,
          length = 4 + 27 * debris() ** 1.8;
        splinter(
          x + Math.cos(az) * r,
          y + Math.sin(az) * r,
          heading + (debris() - 0.5) * 2.9,
          length,
          0.9 + length * (0.07 + 0.23 * debris()),
          pigment * (0.8 + 0.34 * debris()),
          0.2 + 0.19 * debris(),
          debris() * tau,
        );
      }
    }
    for (let k = 0; k < 72; k++) {
      let x = debris() * size,
        y = debris() * size,
        a = tau * debris();
      const n = 3 + Math.floor(4 * debris()),
        grain = 38 + 40 * debris();
      for (let j = 0; j < n; j++) {
        const len = 4.5 + 6.5 * debris(),
          radius = (1.4 + 1.0 * debris()) * (1 - (0.5 * j) / n);
        const dx = Math.cos(a) * len,
          dy = Math.sin(a) * len;
        splinter(x + dx, y + dy, a, len * 1.2, radius, grain, 0.31, k);
        if (j === 1)
          splinter(x + dx, y + dy, a + 0.68, len * 0.94, radius * 0.68, grain * 0.89, 0.2, k);
        x += 2 * dx;
        y += 2 * dy;
        a += (debris() - 0.5) * 0.64;
      }
    }
    const normal = normalMap(height, size, 3.7);
    for (let i = 0; i < height.length; i++) normal.data[i * 4 + 3] = 255 * clamp(height[i]);
    return { earth, earthN: normal };
  }

  function moon() {
    const size = 512,
      image = new ImageData(size, size);
    const albedo = new Float32Array(size * size),
      depth = new Float32Array(size * size);
    // Overlapping basalt basins break up the brighter highlands on the sunlit hemisphere.
    const basins = [
      [-0.46, -0.26, 0.34, 0.24],
      [-0.22, -0.49, 0.24, 0.17],
      [0.05, -0.5, 0.27, 0.2],
      [0.31, -0.24, 0.25, 0.2],
      [0.49, -0.01, 0.26, 0.18],
      [0.69, -0.28, 0.12, 0.15],
      [-0.59, 0.06, 0.19, 0.27],
      [-0.34, 0.18, 0.24, 0.14],
      [0.42, 0.21, 0.16, 0.18],
    ];
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const i = y * size + x,
          u = (x + 0.5) / size,
          v = (y + 0.5) / size;
        const px = u * 2 - 1,
          py = v * 2 - 1,
          r2 = px * px + py * py;
        depth[i] = Math.sqrt(Math.max(0, 1 - r2));
        const fine = noise(u, v, 64, 64, 51),
          rough = noise(u, v, 16, 16, 52);
        const wx = (noise(u, v, 8, 8, 53) - 0.5) * 0.14,
          wy = (rough - 0.5) * 0.11;
        let basin = 5;
        for (const [cx, cy, rx, ry] of basins) {
          const dx = (px - cx + wx) / rx,
            dy = (py - cy + wy) / ry;
          basin = Math.min(basin, dx * dx + dy * dy);
        }
        const sea = 1 - smooth(0.67, 1.24, basin + 0.27 * fine);
        albedo[i] =
          (150 + 23 * rough + 32 * fine + 16 * noise(u, v, 256, 256, 58) - 52 * sea) *
          (0.84 + 0.16 * depth[i]);
      }
    const rng = Woodland.random(88219);
    for (let k = 0; k < 2400; k++) {
      const cy = k === 0 ? 0.57 : rng() * 2 - 1,
        cx = k === 0 ? -0.16 : rng() * 2 - 1;
      const cz = Math.sqrt(Math.max(0, 1 - cx * cx - cy * cy));
      if (cz < 0.025) continue;
      const radius = k === 0 ? 0.032 : 0.003 + 0.072 * rng() ** 5;
      const rayCrater = k === 0 || (radius > 0.029 && rng() < 0.04);
      const reach = radius * (rayCrater ? 7.5 : 1.65),
        phase = rng() * tau;
      const at = (v) => (v + 1) * size * 0.5;
      for (
        let y = Math.max(0, Math.floor(at(cy - reach)));
        y < Math.min(size, at(cy + reach));
        y++
      ) {
        for (
          let x = Math.max(0, Math.floor(at(cx - reach)));
          x < Math.min(size, at(cx + reach));
          x++
        ) {
          const i = y * size + x,
            dx = ((x + 0.5) * 2) / size - 1 - cx,
            dy = ((y + 0.5) * 2) / size - 1 - cy;
          const dz = depth[i] - cz,
            r = Math.sqrt(dx * dx + dy * dy + dz * dz) / radius;
          if (r > reach / radius) continue;
          if (r < 1.65) {
            const rim = Math.exp(-((r - 0.93) ** 2) * 85);
            albedo[i] +=
              25 * rim - 12 * (1 - smooth(0.3, 0.89, r)) + (12 * rim * (dx - dy)) / radius;
          }
          if (rayCrater && r > 1) {
            const angle = Math.atan2(dy, dx);
            const spoke =
              Math.max(0, Math.cos(angle * 11 + 2.3 * Math.sin(angle * 4 + phase) + phase)) ** 17;
            albedo[i] += 24 * spoke * (1 - r / 7.5) ** 2;
          }
        }
      }
    }
    for (let i = 0; i < albedo.length; i++) {
      const j = i * 4;
      image.data[j] = image.data[j + 1] = image.data[j + 2] = albedo[i];
      image.data[j + 3] = 255;
    }
    return image;
  }

  yield* Object.entries(bark());
  yield* Object.entries(redwoodBark());
  for (const birch of [false,true]) {
    const blades = Array.from({ length: 8 }, (_, i) => blade(i,birch));
    yield* Object.entries(foliage(blades,birch));
  }
  yield* Object.entries(pineSprays(true));
  yield* Object.entries(pineSprays(false));
  yield ['green', lamina(false)];
  yield ['fern', fernSurface()];
  yield ['dry', lamina(true)];
  yield ['grass', grassSurface()];
  yield ['woodLily', lilySurface()];
  yield ['moss', mossMap()];
  yield ['mould', leafMould()];
  yield ['needleBed', needleBed()];
  yield ['thatch', thatchMap()];
  yield* Object.entries(floorMaps());
  yield ['moon', moon()];
}
