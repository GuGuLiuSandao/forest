'use strict';
(async function enterForest() {
  const canvas = document.querySelector('#forest'),
    status = document.querySelector('#status');
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: true,
    powerPreference: 'high-performance',
  });
  if (!gl) throw Error('Open Forest in a browser with WebGL 2 and hardware acceleration enabled.');
  const query = new URLSearchParams(location.search);
  const num = (name, def, lo, hi) => {
    const v = Number(query.get(name));
    return query.has(name) && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : def;
  };
  const rad = Math.PI / 180,
    TAU = 2 * Math.PI,
    W = Woodland;
  const sim = {
    wind: num('wind', 1, 0, 2.2),
    mist: num('mist', 1, 0.15, 1.8),
    leaves: num('leaves', 1, 0, 2),
  };
  let breeze = sim.wind;
  const camera = {
    x: num('x', 1421, -100000, 100000),
    z: num('z', -1234, -100000, 100000),
    yaw: num('yaw', -15, -360, 360) * rad,
    pitch: num('pitch', 8, -80, 85) * rad,
    height: num('eye', 1.66, 0.18, 25),
    fov: num('fov', 59, 32, 90) * rad,
  };
  const still = query.get('still') === '1',
    timeOffset = num('t', 7.5, 0, 1000000);
  const normalize = (v) => {
    const d = Math.hypot(...v) || 1;
    return v.map((q) => q / d);
  };
  const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  function look(eye, axis, upAxis = [0, 1, 0]) {
    const z = axis.map((v) => -v),
      x = normalize(cross(upAxis, z)),
      y = cross(z, x);
    return [
      x[0],
      y[0],
      z[0],
      0,
      x[1],
      y[1],
      z[1],
      0,
      x[2],
      y[2],
      z[2],
      0,
      -dot(x, eye),
      -dot(y, eye),
      -dot(z, eye),
      1,
    ];
  }
  function product(a, b) {
    const r = new Float32Array(16);
    for (let c = 0; c < 4; c++)
      for (let i = 0; i < 4; i++)
        for (let k = 0; k < 4; k++) r[4 * c + i] += a[4 * k + i] * b[4 * c + k];
    return r;
  }
  function ortho(l, r, b, t, n, f) {
    return [
      2 / (r - l),
      0,
      0,
      0,
      0,
      2 / (t - b),
      0,
      0,
      0,
      0,
      -2 / (f - n),
      0,
      -(r + l) / (r - l),
      -(t + b) / (t - b),
      -(f + n) / (f - n),
      1,
    ];
  }
  function perspective(fov, aspect) {
    const v = 1 / Math.tan(fov / 2),
      n = 0.13,
      f = S.clipFar;
    return [
      v / aspect,
      0,
      0,
      0,
      0,
      v,
      0,
      0,
      0,
      0,
      (f + n) / (n - f),
      -1,
      0,
      0,
      (2 * f * n) / (n - f),
      0,
    ];
  }
  // Like the ocean sun, the moon is a direction on the sky at infinity.
  const climate = ForestClimate;
  let hour = num('hour', climate.presets[query.get('period')] ?? 0, 0, 23.95);
  let lighting = climate.light(hour);
  const shadowSize = Math.min(2048, gl.getParameter(gl.MAX_TEXTURE_SIZE));
  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
    return s;
  }
  function program(v, f) {
    const h = gl.createProgram(),
      vs = compile(gl.VERTEX_SHADER, v),
      fs = compile(gl.FRAGMENT_SHADER, f);
    gl.attachShader(h, vs);
    gl.attachShader(h, fs);
    gl.linkProgram(h);
    if (!gl.getProgramParameter(h, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(h));
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    const u = {};
    for (let i = 0; i < gl.getProgramParameter(h, gl.ACTIVE_UNIFORMS); i++) {
      const n = gl.getActiveUniform(h, i).name;
      u[n] = gl.getUniformLocation(h, n);
    }
    return { h, u };
  }
  const S = ForestGLSL;
  const surf = program(S.vertex, S.surface),
    distant = program(S.distantVertex, S.distantFragment),
    shadow = program(S.vertex, S.shadow),
    transmission = program(S.vertex, S.transmission),
    contact = program(S.contactVertex, S.contactFragment),
    sky = program(S.full, S.sky),
    survey = program(S.full, S.surveyFloor),
    mist = program(S.full, S.mist),
    compose = program(S.full, S.composite),
    lens = program(S.full, S.lens);
  const samplers = [
    [
      surf,
      {
        uMap: 0,
        uNormal: 1,
        uOther: 2,
        uShadow: 3,
        uRoots: 4,
        uCanopy: 5,
        uWideCanopy: 11,
        uSoil: 6,
        uVelvet: 7,
        uMould: 8,
        uHerbs: 10,
        uFloorField: 12,
        uNeedleBed: 13,
        uSkyView: 9,
      },
    ],
    [shadow, { uMap: 0, uFloorField: 12 }],
    [distant, { uAtlas: 0, uTreeNormals: 1, uCanopy: 5, uWideCanopy: 11 }],
    [sky, { uLuna: 0 }],
    [transmission, { uMap: 0, uFloorField: 12 }],
    [mist, { uDepth: 0, uFarBaseDepth: 1, uFarDepth: 2, uShadow: 3, uCanopy: 5, uWideCanopy: 11 }],
    [lens, { uImage: 0, uDepth: 1 }],
    [compose, { uScene: 0, uFog: 1, uDepth: 2, uDistantScene: 3 }],
  ];
  for (const [p, units] of samplers) {
    gl.useProgram(p.h);
    for (const [name, u] of Object.entries(units)) gl.uniform1i(p.u[name], u);
  }
  const i1 = (p, n, v) => {
    if (p.u[n]) gl.uniform1i(p.u[n], v);
  };
  const f1 = (p, n, v) => {
    if (p.u[n]) gl.uniform1f(p.u[n], v);
  };
  const v3 = (p, n, v) => {
    if (p.u[n]) gl.uniform3fv(p.u[n], v);
  };
  const mat = (p, n, v) => {
    if (p.u[n]) gl.uniformMatrix4fv(p.u[n], false, v);
  };
  function bind(unit, tex, target = gl.TEXTURE_2D) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(target, tex);
  }
  const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
  const maps = {};
  for (const [name, image] of generateForestMaterials()) {
    const tex = gl.createTexture();
    bind(0, tex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      image.width,
      image.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      image.data,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    if (name === 'moon') {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    if (aniso)
      gl.texParameterf(
        gl.TEXTURE_2D,
        aniso.TEXTURE_MAX_ANISOTROPY_EXT,
        Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)),
      );
    gl.generateMipmap(gl.TEXTURE_2D);
    maps[name] = tex;
    // Let the browser paint its loading state between generated surfaces.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  // Vertex arrays are shared by the visible scene, the directional shadow map and impostor baker.
  function upload(mesh) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(mesh.vertices), gl.STATIC_DRAW);
    for (const [i, size, offset] of [
      [0, 3, 0],
      [1, 3, 12],
      [2, 2, 24],
      [3, 2, 32],
    ]) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, size, gl.FLOAT, false, 40, offset);
    }
    if (mesh.collars) {
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(mesh.collars), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(7);
      gl.vertexAttribPointer(7, 3, gl.FLOAT, false, 0, 0);
    }
    if (mesh.grassRoots) {
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(mesh.grassRoots), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(7);
      gl.vertexAttribPointer(7, 2, gl.FLOAT, false, 0, 0);
    }
    if (mesh.hinges) {
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(mesh.hinges), gl.STATIC_DRAW);
      for (let i = 0; i < 3; i++) {
        gl.enableVertexAttribArray(7 + i);
        gl.vertexAttribPointer(7 + i, 3, gl.FLOAT, false, 36, i * 12);
      }
    }
    const short = mesh.vertices.length / 10 < 65536;
    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    const IndexArray = short ? Uint16Array : Uint32Array;
    const middleStart = mesh.indices.length + (mesh.shadowIndices?.length ?? 0);
    const elements = new IndexArray(middleStart + (mesh.middleIndices?.length ?? 0));
    elements.set(mesh.indices);
    if (mesh.shadowIndices) elements.set(mesh.shadowIndices, mesh.indices.length);
    if (mesh.middleIndices) elements.set(mesh.middleIndices, middleStart);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, elements, gl.STATIC_DRAW);
    for (let j = 4; j <= 6; j++) {
      gl.enableVertexAttribArray(j);
      gl.vertexAttribDivisor(j, 1);
    }
    const type = short ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT;
    const result = { vao, count: mesh.indices.length, type, offset: 0 };
    if (mesh.shadowIndices)
      result.shadow = {
        vao,
        type,
        count: mesh.shadowIndices.length,
        offset: mesh.indices.length * IndexArray.BYTES_PER_ELEMENT,
      };
    if (mesh.middleIndices)
      result.middle = {
        vao,
        type,
        count: mesh.middleIndices.length,
        offset: middleStart * IndexArray.BYTES_PER_ELEMENT,
      };
    return result;
  }
  function batch() {
    return { data: [], buffer: gl.createBuffer(), count: 0 };
  }
  function sync(b) {
    b.count = b.data.length / 12;
    if (!b.count) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, b.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(b.data), gl.DYNAMIC_DRAW);
  }
  function instance(b, o, shade = 1, tilt = 0, roll = 0, tile = 0, transition = 0) {
    b.data.push(
      o.x,
      o.y,
      o.z,
      o.size,
      Math.cos(o.angle),
      Math.sin(o.angle),
      o.seed,
      shade,
      tilt,
      roll,
      tile,
      transition,
    );
  }
  const unit = batch();
  instance(unit, { x: 0, y: 0, z: 0, size: 1, angle: 0, seed: 0.5 });
  sync(unit);
  const { bakeDistance, bakeEyeHeight } = S;
  const trees = Array.from({ length: S.treeTypes }, (_, i) => {
    const t = W.tree(i);
    // Perspective silhouettes extend beyond their orthographic bounds on the
    // near side. Include that projection even for the widest rotated crown.
    const padding = bakeDistance / (bakeDistance - t.r);
    return {
      ...t,
      viewWidth: 2 * t.r * padding,
      viewHeight: (t.h + 1.5) * padding,
      foliageMap: t.pine ? (t.redwood ? maps.needles : maps.firNeedles) : (i % 3 === 1 ? maps.birchSprays : maps.sprays),
      foliageNormal: t.pine ? (t.redwood ? maps.needleNormals : maps.firFoliageN) : (i % 3 === 1 ? maps.birchFoliageN : maps.oakFoliageN),
      barkMap: t.redwood ? maps.redwood : maps.bark,
      barkNormal: t.redwood ? maps.redwoodN : maps.barkN,
      optical: upload(W.opticalTree(t)),
      outer: batch(),
      wood: upload(t.wood),
      leaves: upload(t.leaves),
      lowCards: upload(t.lowCards),
      closeLeaves: upload(t.closeLeaves),
      twigWood: upload(t.twigWood),
      close: batch(),
      cards: batch(),
      near: batch(),
      middle: batch(),

      caster: batch(),
      castCards: batch(),
      castBlades: batch(),
    };
  });
  // At this lunar elevation a tall crown several stands away can cast light
  // and shadow across the observer. Extend depth without widening the texels.
  const canopyHeight = Math.max(...trees.map((tr) => tr.h)) * W.maxTreeSize;
  let lightDistance, lightDepth;
  function setLightVolume() {
    lightDistance = Math.min(390, (canopyHeight + 38) / Math.max(0.09, lighting.key[1]));
    lightDepth = lightDistance + 68;
  }
  setLightVolume();
  // Contiguous variant ranges are the type numbers stored in the seeded plant cells.
  const plantGroups = [
    [3, 18, W.fern],
    [2, 9, W.sapling],
    [4, 8, W.sedge],
    [3, 9, W.rosette],
    [3, 11, W.moss],
    [2, 12, W.fallenTwig],
    [3, 14, W.meadowGrass],
    [1, 15, W.windthrow],
    [3, 16, W.bankStone],
    [3, 9, W.salal],
    [3, 17, W.woodLily],
  ];
  const plantsByType = plantGroups.flatMap(([count, kind, make]) =>
    Array.from({ length: count }, (_, variant) => {
      const plant = make(variant);
      const detailed = make === W.fern || make === W.salal ? make(variant, true).leaves : null;
      return {
        kind,
        shrub: make === W.salal,
        pads: plant.pads,
        tufts: plant.tufts,
        envelope: plant.envelope ? upload(plant.envelope) : null,
        farGrass: batch(),
        mesh: upload(plant.leaves),
        wood: plant.wood ? upload(plant.wood) : null,
        detail: detailed ? upload(detailed) : null,
        close: batch(),
        stem: batch(),
        near: batch(),
      };
    }),
  );
  const dryMeshes = Array.from({ length: 8 }, (_, i) => ({
    mesh: upload(W.dryLeaf(i)),
    floor: batch(),
    air: batch(),
  }));
  const litter = new ForestLitter(),
    floorMesh = upload(W.terrain());
  const square = new W.Mesh();
  for (const [x, y] of [
    [-0.5, 0],
    [0.5, 0],
    [0.5, 1],
    [-0.5, 1],
  ])
    square.put([x, y, 0], [0, 0, 1], x + 0.5, y);
  square.quad(0, 1, 2, 3);
  const distantTrees = batch();
  const billMesh = upload(square),
    empty = gl.createVertexArray();
  function draw(mesh, b, mode = gl.TRIANGLES) {
    if (!b.count) return;
    gl.bindVertexArray(mesh.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, b.buffer);
    for (let j = 4; j <= 6; j++) gl.vertexAttribPointer(j, 4, gl.FLOAT, false, 48, (j - 4) * 16);
    gl.drawElementsInstanced(mode, mesh.count, mesh.type, mesh.offset, b.count);
  }
  function full() {
    gl.bindVertexArray(empty);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  function targetTexture(w, h, depth = false, smooth = true) {
    const t = gl.createTexture();
    bind(0, t);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      depth ? gl.DEPTH_COMPONENT24 : gl.RGBA8,
      w,
      h,
      0,
      depth ? gl.DEPTH_COMPONENT : gl.RGBA,
      depth ? gl.UNSIGNED_INT : gl.UNSIGNED_BYTE,
      null,
    );
    const filter = smooth ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  function fbo(color, depth) {
    const f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    if (color)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0);
    else {
      gl.drawBuffers([gl.NONE]);
      gl.readBuffer(gl.NONE);
    }
    if (depth)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      throw Error('The GPU could not create the forest render target.');
    return f;
  }
  const depthMap = targetTexture(shadowSize, shadowSize, true);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
  const shadowFbo = fbo(null, depthMap);
  const opticalSize = 1024,
    canopyMap = targetTexture(opticalSize, opticalSize);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  const canopyFbo = fbo(canopyMap, null);
  const wideSize = 768,
    wideMap = targetTexture(wideSize, wideSize);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  const wideFbo = fbo(wideMap, null);
  function material(p, k) {
    i1(p, 'uKind', k);
    const key = [
      'bark',
      'sprays',
      'earth',
      null,
      'dry',
      'dry',
      null,
      null,
      'grass',
      'green',
      'green',
      'earth',
      'bark',
      'green',
      'grass',
      'bark',
      'bark',
      'woodLily',
      'fern',
    ][k];
    bind(0, maps[key]);
    if (p === surf) {
      bind(1, k === 2 || k === 11 ? maps.earthN : maps.barkN);
      bind(2, k === 2 || k === 11 ? maps.thatch : maps.rugged);
    }
  }
  function illuminant(p) {
    v3(p, 'uLight', lighting.key);
    v3(p, 'uDirect', lighting.direct);
    v3(p, 'uSky', lighting.sky);
    v3(p, 'uHorizon', lighting.horizon);
    v3(p, 'uZenith', lighting.zenith);
    f1(p, 'uDay', lighting.day);
    f1(p, 'uLowSun', lighting.lowSun);
    f1(p, 'uTwilight', lighting.twilight);
    f1(p, 'uLunarIntensity', lighting.lunarIntensity);
  }
  function globals(p, vp, eye, lightVP, time, bake = 0) {
    gl.useProgram(p.h);
    mat(p, 'uVP', vp);
    mat(p, 'uLightVP', lightVP);
    v3(p, 'uEye', eye);
    illuminant(p);
    f1(p, 'uTime', time);
    f1(p, 'uWind', bake ? 0 : breeze);
    i1(p, 'uBake', bake);
    f1(p, 'uShadowTexel', 1 / shadowSize);
    f1(p, 'uShadowDepthScale', 142 / (lightDepth - 1));
  }
  // View the crown from the forest floor at a representative far distance.
  // The off-axis frustum keeps the trunk vertical and the horizon at eye height.
  const tileW = 224,
    tileH = Math.min(464, Math.floor(gl.getParameter(gl.MAX_TEXTURE_SIZE) / trees.length)),
    layers = trees.length * S.atlasViews;
  // Keep each far-tree silhouette inside its own atlas layer at every mip.
  for (const name of ['impostor', 'treeNormals']) {
    maps[name] = gl.createTexture();
    bind(0, maps[name], gl.TEXTURE_2D_ARRAY);
    const levels = 1 + Math.floor(Math.log2(Math.max(tileW, tileH)));
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, gl.RGBA8, tileW, tileH, layers);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  }
  const bakeDepth = targetTexture(tileW, tileH, true, false),
    bakeFbo = fbo(null, bakeDepth);
  gl.clearColor(0, 0, 0, 0);
  gl.enable(gl.DEPTH_TEST);
  gl.viewport(0, 0, tileW, tileH);
  bind(3, depthMap);
  bind(11, wideMap);
  bind(7, maps.moss);
  bind(8, maps.mould);
  bind(13, maps.needleBed);
  bind(9, maps.earth);
  bind(12, maps.earth);
  gl.useProgram(surf.h);
  v3(surf, 'uFloorArea', [0, 0, 1]);
  for (let row = 0; row < trees.length; row++)
    for (let col = 0; col < S.atlasViews; col++) {
      const tr = trees[row],
        a = (TAU * col) / S.atlasViews;
      const eye = [Math.sin(a) * bakeDistance, bakeEyeHeight, Math.cos(a) * bakeDistance],
        axis = [-Math.sin(a), 0, -Math.cos(a)];
      const near = bakeDistance - tr.r - 1,
        far = bakeDistance + tr.r + 1;
      const projection = [
        2 * bakeDistance / tr.viewWidth, 0, 0, 0,
        0, 2 * bakeDistance / tr.viewHeight, 0, 0,
        0, 1 - (1 + 2 * bakeEyeHeight) / tr.viewHeight, -(far + near) / (far - near), -1,
        0, 0, -2 * far * near / (far - near), 0,
      ];
      const v = product(projection, look(eye, axis));
      const layer = row * S.atlasViews + col;
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, maps.impostor, 0, layer);
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, maps.treeNormals, 0, layer);
      if (!layer) {
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
          throw Error('The GPU could not create the distant canopy texture.');
      }
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      globals(surf, v, eye, v, 0, 1);
      f1(surf, 'uBakeInvWidth', 1 / tr.viewWidth);
      material(surf, 0);
      bind(0, tr.barkMap);
      bind(1, tr.barkNormal);
      draw(tr.wood, unit);
      material(surf, 1);
      bind(0, tr.foliageMap);
      bind(1, tr.foliageNormal);
      draw(tr.leaves, unit);
      draw(tr.lowCards, unit);
    }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(bakeFbo);
  gl.deleteTexture(bakeDepth);
  for (const atlas of [maps.impostor, maps.treeNormals]) {
    bind(0, atlas, gl.TEXTURE_2D_ARRAY);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
  }
  const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES));
  const emptyColor = new Float32Array(4);
  let targets = null;
  function resize() {
    const dpr = Math.min(devicePixelRatio || 1, 1.6),
      cap = Math.min(dpr, Math.sqrt(2300000 / (innerWidth * innerHeight)));
    const w = Math.max(1, Math.round(innerWidth * cap)),
      h = Math.max(1, Math.round(innerHeight * cap));
    if (targets && w === targets.w && h === targets.h) return;
    if (targets) {
      for (const t of [
        targets.color,
        targets.depth,
        targets.fog,
        targets.graded,
        targets.farColor,
        targets.farBaseDepth,
        targets.farDepth,
      ])
        gl.deleteTexture(t);
      for (const f of [targets.fbo, targets.ms, targets.fogFbo, targets.farFbo, targets.gradedFbo])
        gl.deleteFramebuffer(f);
      for (const b of targets.rbs) gl.deleteRenderbuffer(b);
    }
    canvas.width = w;
    canvas.height = h;
    const color = targetTexture(w, h),
      depth = targetTexture(w, h, true, false),
      sceneFbo = fbo(color, depth);
    const fw = Math.max(1, Math.ceil(w * 0.5)),
      fh = Math.max(1, Math.ceil(h * 0.5)),
      fog = targetTexture(fw, fh),
      fogFbo = fbo(fog, null);
    const farColor = targetTexture(w, h),
      farDepth = targetTexture(w, h),
      farBaseDepth = targetTexture(w, h, true, false),
      farFbo = fbo(farColor, farBaseDepth);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, farDepth, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      throw Error('The GPU could not initialize the distant forest.');
    const ms = gl.createFramebuffer(),
      rbs = [];
    gl.bindFramebuffer(gl.FRAMEBUFFER, ms);
    for (const [attachment, format] of [
      [gl.COLOR_ATTACHMENT0, gl.RGBA8],
      [gl.DEPTH_ATTACHMENT, gl.DEPTH_COMPONENT24],
    ]) {
      const r = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, r);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, r);
      rbs.push(r);
    }
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      throw Error('The GPU could not create the multisample framebuffer.');
    const graded = targetTexture(w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 3);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    const gradedFbo = fbo(graded, null);
    targets = {
      graded,
      gradedFbo,
      w,
      h,
      fw,
      fh,
      fog,
      color,
      depth,
      fbo: sceneFbo,
      fogFbo,
      farFbo,
      farColor,
      farBaseDepth,
      farDepth,
      ms,
      rbs,
    };
    sceneKey = '';
  }
  let stand = [],
    plants = [],
    nearby = [],
    cellKey = '',
    sceneKey = '';
  const rootGrid = 256,
    rootSpan = 94,
    roots = targetTexture(rootGrid, rootGrid);
  const skyViewMap = targetTexture(64, 64);
  const floorGrid = 960, floorSpan = 336;
  const floorField = targetTexture(floorGrid, floorGrid), floorFbo = fbo(floorField, null);
  function mapFloor(cx, cz) {
    const step = floorSpan / floorGrid;
    const area = [Math.round(cx / step) * step, Math.round(cz / step) * step, floorSpan];
    gl.bindFramebuffer(gl.FRAMEBUFFER, floorFbo);
    gl.viewport(0, 0, floorGrid, floorGrid);
    gl.disable(gl.DITHER);
    gl.useProgram(survey.h);
    v3(survey, 'uFloorArea', area);
    full();
    gl.enable(gl.DITHER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    bind(12, floorField);
    for (const p of [surf, shadow, transmission]) {
      gl.useProgram(p.h);
      v3(p, 'uFloorArea', area);
    }
  }
  const herbGrid = 384, herbSpan = 36;
  const herbTexture = targetTexture(herbGrid, herbGrid);
  const herbField = new Uint8Array(herbGrid * herbGrid);
  let herbArea = [0, 0, herbSpan];
  let diffuseSky;
  const rootField = new Uint8Array(rootGrid * rootGrid);
  let rootArea = [0, 0, rootSpan];
  // A moving, world-aligned contact field shades the soil immediately under each root flare.
  function mapRoots(cx, cz) {
    const texel = rootSpan / rootGrid;
    cx = Math.round(cx / texel) * texel;
    cz = Math.round(cz / texel) * texel;
    rootField.fill(0);
    rootArea = [cx, cz, rootSpan];
    for (const o of stand) {
      const footprint = (0.55 + trees[o.type].radius * 3.8) * o.size;
      if (
        Math.abs(o.x - cx) > rootSpan * 0.5 + footprint ||
        Math.abs(o.z - cz) > rootSpan * 0.5 + footprint
      )
        continue;
      const scale = rootGrid / rootSpan,
        x = (o.x - cx) * scale + rootGrid * 0.5 - 0.5,
        z = (o.z - cz) * scale + rootGrid * 0.5 - 0.5;
      const r = footprint * scale;
      for (let j = Math.max(0, Math.ceil(z - r)); j <= Math.min(rootGrid - 1, z + r); j++) {
        for (let i = Math.max(0, Math.ceil(x - r)); i <= Math.min(rootGrid - 1, x + r); i++) {
          const d = ((i - x) ** 2 + (j - z) ** 2) / (r * r);
          if (d >= 1) continue;
          const k = i + j * rootGrid;
          rootField[k] = Math.max(rootField[k], 255 * (1 - d) ** 2.3);
        }
      }
    }
    bind(4, roots);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R8,
      rootGrid,
      rootGrid,
      0,
      gl.RED,
      gl.UNSIGNED_BYTE,
      rootField,
    );
  }
  const treeRange = 320;
  // Diffuse contact shadows are anchored to individual grass tufts and herb
  // crowns. A fixed world texel size keeps the footprints still while walking.
  function mapUndergrowth(cx, cz) {
    const scale = herbGrid / herbSpan, half = herbSpan / 2;
    cx = Math.round(cx * scale) / scale;
    cz = Math.round(cz * scale) / scale;
    herbArea = [cx, cz, herbSpan];
    herbField.fill(0);
    function imprint(x, z, radius, opacity) {
      const u = (x - cx + half) * scale - .5, v = (z - cz + half) * scale - .5;
      const r = radius * scale, inv = 1 / (r * r);
      for (let j = Math.max(0, Math.ceil(v - r)); j <= Math.min(herbGrid - 1, v + r); j++) {
        const row = j * herbGrid, dv = (j - v) ** 2 * inv;
        for (let i = Math.max(0, Math.ceil(u - r)); i <= Math.min(herbGrid - 1, u + r); i++) {
          const f = 1 - dv - (i - u) ** 2 * inv;
          if (f > 0) herbField[row + i] += (255 - herbField[row + i]) * f * f * opacity;
        }
      }
    }
    for (const o of plants) {
      if (Math.abs(o.x - cx) > half + 3 || Math.abs(o.z - cz) > half + 3) continue;
      const tufts = litter.grasses.instances.get(o);
      if (tufts) {
        for (const t of tufts) {
          const radius = Math.max(.09, Math.min(.53, .53 * t.radius + .19 * t.height));
          imprint(t.x, t.z, radius, Math.min(.9, .42 + 1.2 * t.height) * Math.sqrt(t.cover));
        }
      } else if (o.type < 3) {
        imprint(o.x, o.z, .43 * o.size, .68);
      }
    }
    bind(10, herbTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, herbGrid, herbGrid, 0, gl.RED, gl.UNSIGNED_BYTE, herbField);
  }
  const treeTiles = new Map(),
    plantTiles = new Map(),
    featureTiles = new Map(),
    shrubTiles = new Map(),
    meadowTiles = new Map();
  // Only the newly exposed strips are generated when the prefetch window moves.
  function gatherTiles(cache, cx, cz, spacing, cells, reach, populate) {
    const span = spacing * cells,
      current = new Set(),
      result = [];
    for (let z = Math.floor((cz - reach) / span); z <= Math.floor((cz + reach) / span); z++)
      for (let x = Math.floor((cx - reach) / span); x <= Math.floor((cx + reach) / span); x++) {
        const key = x + ',' + z;
        let items = cache.get(key);
        if (!items) {
          items = [];
          for (let j = z * cells; j < (z + 1) * cells; j++)
            for (let i = x * cells; i < (x + 1) * cells; i++) populate(i, j, items);
          cache.set(key, items);
        }
        current.add(key);
        for (const o of items) result.push(o);
      }
    for (const key of cache.keys()) if (!current.has(key)) cache.delete(key);
    return result;
  }
  function meadowCell(i, j, plants) {
    const gx = (i + 0.19 + 0.62 * W.hash(i, j, 51)) * 2.1,
      gz = (j + 0.19 + 0.62 * W.hash(i, j, 53)) * 2.1,
      cover = W.meadow(gx, gz);
    if (cover > 0.025) {
      const seed = W.hash(i, j, 812);
      plants.push({
        x: gx,
        z: gz,
        y: W.ground(gx, gz),
        size: 0.85 + 0.39 * W.hash(i, j, 118),
        angle: seed * TAU,
        seed,
        type: 17 + Math.floor(W.hash(i, j, 815) * 3),
        cover,
      });
    }
  }
  function plantCell(i, j, plants) {
    const x = (i + W.hash(i, j, 51)) * 2.1,
      z = (j + W.hash(i, j, 53)) * 2.1,
      n = W.hash(i, j, 54);
    const light = diffuseSky.sample(x, z), wet = W.wetness(x, z);
    const cover = W.meadow(x, z);
    // Metre-scale rhizome colonies follow the damp hollows. The sky map is
    // aligned to world coordinates, so a return visit regrows the same plants.
    const bank = W.field(x * .084 - z * .041, z * .084 + x * .041, 607);
    const seam = W.field(x * .32 + z * .14, z * .32 - x * .14, 608);
    const bed = Math.max(.03, Math.min(.98, .68 * bank + .32 * seam + .54 * (wet - .4)));
    const fernBed = Math.max(0, Math.min(1, (bed - .27) * 2.9)) * (1 - .54 * cover);
    const fans = Math.floor(fernBed * (1.45 + 2.8 * (1 - light)) + W.hash(i, j, 563));
    for (let k = 0; k < fans; k++) {
      const az = TAU * W.hash(i, j, 1712 + k), reach = 1.18 * Math.sqrt(W.hash(i, j, 1716 + k));
      const px = x + reach * Math.cos(az), pz = z + reach * Math.sin(az);
      const seed = W.hash(i, j, 1720 + k);
      plants.push({x: px, y: W.ground(px, pz) - .015, z: pz, seed, angle: az,
        size: (.37 + .83 * seed) * (.61 + .86 * fernBed), type: Math.floor(3 * W.hash(i,j,1725+k))});
    }
    if (n < bed * (1 - .81 * cover) && Math.floor(n * 100) % 5 >= 3) {
      plants.push({x, y: W.ground(x,z) - .01, z, size: .25 + (.65 + .62 * bed) * W.hash(i,j,59),
        angle: TAU * n, seed: W.hash(i,j,56), type: Math.floor(n * 100) % 5});
    }
    const lilyBed = Math.min(1, Math.max(0, (.62 * bank + .38 * seam - .31) * 2.9)) *
      (.47 + .53 * (1 - light)) * (1 - .40 * cover);
    const runners = Math.floor(6.4 * lilyBed * lilyBed + W.hash(i,j,1740));
    for (let k = 0; k < runners; k++) {
      const az = TAU * W.hash(i,j,1745+k), r = Math.sqrt(W.hash(i,j,1753+k)) * 1.30;
      const px = x + r * Math.cos(az), pz = z + r * Math.sin(az), seed = W.hash(i,j,1762+k);
      plants.push({x: px, y: W.ground(px,pz) - .008, z: pz, angle: az, seed,
        size: (.64 + .60 * seed) * (.85 + .28 * lilyBed), type: 27 + Math.floor(3 * W.hash(i,j,1770+k))});
    }
    // Damp hollows collect moss, leaves and low growth in irregular colonies.
    const pocket = W.field(.82 * x + .34 * z, .82 * z - .34 * x, 712);
    const mossHabitat = .36 * wet + .49 * (.68 * bank + .32 * seam) + .26 * (1 - light)
      + .035 - .12 * cover + .32 * (pocket - .5);
    const pads = Math.min(6, Math.floor(20 * Math.max(0, mossHabitat - .50) + W.hash(i,j,610)));
    for (let k = 0; k < pads; k++) {
      const azimuth = W.hash(i, j, 617 + k) * TAU,
        r = W.hash(i, j, 656 + k) * 1.37;
      const mx = x + r * Math.cos(azimuth),
        mz = z + r * Math.sin(azimuth),
        seed = W.hash(i, j, 713 + k);
      plants.push({
        x: mx,
        z: mz,
        y: W.ground(mx, mz),
        size: 0.45 + 0.94 * seed,
        seed,
        angle: azimuth,
        type: 12 + (k % 3),
      });
    }
    if (n < 0.27)
      plants.push({
        x,
        z,
        y: W.ground(x, z),
        size: 0.7 + n * 1.7,
        angle: TAU * W.hash(i, j, 751),
        seed: n,
        type: 15 + (i & 1),
      });
    // Short rhizomes follow patches of moist duff. Leave dry banks and the
    // centres of tussock meadows open instead of scattering isolated triplets.
    const carpet =
      W.field(0.11 * x + 0.047 * z, 0.11 * z - 0.047 * x, 451) * 0.64 +
      W.field(0.26 * x - 0.13 * z, 0.26 * z + 0.13 * x, 452) * 0.36;
    const sorrel = Math.max(0, Math.min(1, (carpet - 0.37) * 3.5)) * (1 - 0.49 * cover);
    for (let runner = 0; runner < Math.floor(13 * sorrel * sorrel); runner++) {
      const az = TAU * W.hash(i, j, 961 + 17 * runner);
      const radius = 0.27 + 1.13 * Math.sqrt(W.hash(i, j, 967 + 17 * runner));
      const px = x + radius * Math.cos(az),
        pz = z + radius * Math.sin(az),
        seed = W.hash(i, j, 973 + 17 * runner);
      plants.push({
        x: px,
        z: pz,
        y: W.ground(px, pz) - 0.003,
        size: 0.7 + 0.57 * seed,
        angle: az + seed,
        seed,
        type: 9 + Math.floor(3 * W.hash(i, j, 979 + 17 * runner)),
      });
    }
    // Woodland sedges form clumps with small satellite tussocks on the margins.
    const cluster = 4 + Math.floor(13 * bed);
    for (let k = 0; k < cluster; k++) {
      const bearing = W.hash(i, j, 301 + k) * TAU,
        radius = 0.09 + W.hash(i, j, 321 + k) * 1.22;
      const gx = x + Math.cos(bearing) * radius,
        gz = z + Math.sin(bearing) * radius;
      const seed = W.hash(i, j, 351 + k);
      if (seed > (bed * 0.86 + 0.16) * (1 - 0.9 * cover)) continue;
      plants.push({
        x: gx,
        z: gz,
        y: W.ground(gx, gz) - 0.004,
        size: (0.39 + 1.12 * W.hash(i, j, 546 + k)) * (0.53 + 0.83 * bed),
        angle: bearing,
        seed,
        type: 5 + Math.floor(W.hash(i, j, 414 + k) * 7),
      });
    }
  }
  function grow() {
    const ix = Math.floor(camera.x / 7.4),
      iz = Math.floor(camera.z / 7.4),
      key = ix + ',' + iz;
    if (key === cellKey) return;
    cellKey = key;
    const cx = (ix + 0.5) * 7.4,
      cz = (iz + 0.5) * 7.4;
    mapFloor(cx, cz);
    stand = gatherTiles(treeTiles, cx, cz, 7.4 * 6, 1, treeRange + 8, (i, j, items) => {
      items.push(...W.treeTile(i, j));
    });
    const exposure = W.skyMap(stand, cx, cz);
    diffuseSky = exposure;
    bind(9, skyViewMap);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RG8,
      exposure.n,
      exposure.n,
      0,
      gl.RG,
      gl.UNSIGNED_BYTE,
      exposure.data,
    );
    plants = gatherTiles(plantTiles, cx, cz, 2.1, 6, 56, plantCell);
    const features = gatherTiles(featureTiles, cx, cz, 13, 3, 62, W.features);
    plants.push(...features);
    const meadowPatches = gatherTiles(meadowTiles, cx, cz, 2.1, 8, 150, meadowCell);
    plants.push(...meadowPatches);
    const shrubs = gatherTiles(shrubTiles, cx, cz, 5.7, 4, 118, W.shrubCell);
    plants.push(...shrubs);
    litter.setSeedSources(stand, cx, cz);
    litter.setDebris(features);
    litter.setRoots(stand, trees, cx, cz);
    plants = plants.filter(
      (o) => o.type < 24 || (!litter.trunkAt(o.x, o.z, 0.14) && litter.rootHeight(o.x, o.z) < 0.24),
    );
    plants = plants.filter(
      (o) =>
        (o.type !== 3 && o.type !== 4) ||
        (o.seed < 0.04 + 0.36 * exposure.sample(o.x, o.z) ** 2 &&
          !litter.trunkAt(o.x, o.z, 0.4 * o.size) &&
          litter.rootHeight(o.x, o.z) < 0.035),
    );
    plants = plants.map((o) =>
      o.type >= 17 && o.type <= 19
        ? { ...o, cover: Math.sqrt(o.cover) * (0.48 + 0.52 * exposure.sample(o.x, o.z)) }
        : o,
    );
    mapRoots(cx, cz);
    litter.setMoss(plants, plantsByType);
    litter.grasses.rebuild(plants, plantsByType, cx, cz);
    mapUndergrowth(cx, cz);
  }
  function fade(start, end, d) {
    const t = Math.max(0, Math.min(1, (d - start) / (end - start)));
    return t * t * (3 - 2 * t);
  }
  // A radial bound alone clips crowns at the edges when looking up or turning in a wide viewport.
  function frustum(matrix) {
    const planes = [];
    for (const axis of [0, 1, 2])
      for (const sign of [-1, 1]) {
        const p = [0, 4, 8, 12].map((i) => matrix[i + 3] + sign * matrix[i + axis]);
        const norm = Math.hypot(p[0], p[1], p[2]);
        planes.push(p.map((n) => n / norm));
      }
    return (x, y, z, rx, ry, rz) =>
      planes.every(
        (p) =>
          p[0] * x +
            p[1] * y +
            p[2] * z +
            p[3] +
            Math.abs(p[0]) * rx +
            Math.abs(p[1]) * ry +
            Math.abs(p[2]) * rz >=
          0,
      );
  }
  function fillVisible(aspect, view, lightVP, wideVP) {
    const key = [camera.x, camera.z, camera.yaw, camera.pitch, camera.height, camera.fov, aspect].join('|');
    if (key === sceneKey) return;
    sceneKey = key;
    grow();
    nearby = [];
    const visible = frustum(view),
      casts = frustum(lightVP),
      outerCasts = frustum(wideVP),
      distantList = [];
    distantTrees.data.length = 0;
    for (const tr of trees) {
      tr.outer.data.length = 0;
      tr.close.data.length = tr.cards.data.length = 0;
      tr.near.data.length = tr.middle.data.length = 0;

      tr.caster.data.length = tr.castCards.data.length = tr.castBlades.data.length = 0;
    }
    for (const plant of plantsByType)
      plant.farGrass.data.length =
        plant.near.data.length =
        plant.close.data.length =
        plant.stem.data.length =
          0;

    for (const o of stand) {
      const dx = o.x - camera.x,
        dz = o.z - camera.z,
        d = Math.hypot(dx, dz),
        tr = trees[o.type];
      if (d < 32) nearby.push(o);
      if (d >= treeRange) continue;
      const shade = 0.78 + 0.38 * o.seed,
        radius = tr.r * o.size + 1.5 + 0.00325 * W.stemLever(tr.h * o.size),
        halfHeight = (tr.h + 2) * o.size * 0.5,
        middle = o.y + halfHeight - 0.6;
      const closeEnd = 20 + 0.2 * radius + 2 * o.seed,
        blend = fade(closeEnd - 8, closeEnd, d);
      if (outerCasts(o.x, middle, o.z, radius, halfHeight + 2, radius)) instance(tr.outer, o);
      if (casts(o.x, middle, o.z, radius, halfHeight + 2, radius)) {
        instance(tr.caster, o, shade);
        if (blend > 0) instance(tr.castCards, o, shade, 0, 0, 0, 1 - blend);
        if (blend < 1) instance(tr.castBlades, o, shade, 0, 0, 0, blend);
      }
      if (!visible(o.x, middle, o.z, radius, halfHeight + 2, radius)) continue;
      const farOpacity = fade(S.meshStart - 2, S.meshStart + 14, d) * (1 - fade(238, treeRange, d));
      if (farOpacity > 0) {
        distantList.push({ o, tr, shade, distance: d, farOpacity });
      }
      // The compositor has finished blending before the nearest point of this crown is culled.
      if (d - radius >= S.meshEnd) continue;
      const middleStart = 52 + 7 * o.seed;
      const mid = tr.wood.middle ? fade(middleStart, middleStart + 14, d) : 0;
      if (mid < 1) instance(tr.near, o, shade, mid);
      if (mid > 0) instance(tr.middle, o, shade, mid < 1 ? -mid : 0);
      if (blend < 1) instance(tr.close, o, shade, 0, 0, 0, blend);
      if (blend > 0) instance(tr.cards, o, shade, 0, 0, 0, 1 - blend);
    }
    // These vertical planes face the eye in XZ. Panning in place must keep their order.
    distantList.sort((a, b) => b.distance - a.distance);
    for (const { o, tr, shade, farOpacity } of distantList)
      instance(distantTrees, o, shade, tr.viewWidth, tr.viewHeight, o.type, farOpacity);
    sync(distantTrees);
    for (const o of plants) {
      const end =
          (o.type >= 27 ? 38 : o.type >= 24
            ? 111
            : o.type >= 17 && o.type <= 19
              ? 144
              : o.type >= 17
                ? 55
                : o.type >= 12
                  ? 27
                  : o.type >= 5
                    ? 36
                    : 46) +
          2 * o.seed,
        dist = Math.hypot(o.x - camera.x, o.z - camera.z);
      if (
        dist >= end ||
        !visible(o.x, o.y + 0.65 * o.size, o.z, 3.5 * o.size, 1.5 * o.size, 3.5 * o.size)
      )
        continue;
      const plant = plantsByType[o.type],
        shade = 0.78 + 0.39 * o.seed;
      const retract = fade(end * 0.65, end, dist);
      if (plant.kind === 14) {
        const far = fade(30, 46, dist);
        if (far < 1) {
          const blades = dist < 10 + o.seed ? plant.close : plant.near;
          instance(blades, o, shade, 0, 0, 1 - o.cover, far);
        }
        if (far > 0) instance(plant.farGrass, o, shade, 0, 0, 1 - o.cover * (1 - retract), 1 - far);

        continue;
      }
      if (plant.mesh.middle) {
        instance(dist < 9 + o.seed ? plant.close : plant.near, o, shade, 0, 0, retract);
        if (plant.wood) instance(plant.stem, o, shade, 0, 0, retract);
        continue;
      }
      const detail = plant.detail ? 1 - fade(7 + o.seed, 12 + o.seed, dist) : 0;
      if (detail > 0) instance(plant.close, o, shade, 0, 0, retract, 1 - detail);
      if (detail < 1) instance(plant.near, o, shade, 0, 0, retract, detail);
      if (plant.wood || plant.detail) instance(plant.stem, o, shade, 0, 0, retract);
    }
    for (const tr of trees) {
      sync(tr.outer);
      sync(tr.near);
      sync(tr.middle);
      sync(tr.caster);
      sync(tr.castCards);
      sync(tr.castBlades);
      sync(tr.close);
      sync(tr.cards);
    }
    for (const plant of plantsByType) {
      sync(plant.farGrass);
      sync(plant.near);
      sync(plant.close);
      sync(plant.stem);
    }
  }
  // The same seeded events exist regardless of the direction the observer faces.
  // A leaf starts at a canopy attachment and joins the ground simulation on contact.
  const releaseTimes = new Map(),
    flying = new Map(),
    flightStep = 1 / 60;
  function onTwig(o, a, seed, t) {
    const cs = Math.cos(o.angle),
      sn = Math.sin(o.angle),
      size =
        W.coniferForm(o.type) === 0
          ? 0.027 + 0.019 * seed
          : o.type >= 7
            ? 0.058 + 0.048 * seed
            : 0.095 + 0.096 * seed;
    const x = o.x + (cs * a[0] - sn * a[2]) * o.size,
      z = o.z + (sn * a[0] + cs * a[2]) * o.size,
      y = o.y + a[1] * o.size;
    const bend = W.crownBend(x, y, z, o, t, breeze);
    const yaw = o.angle + TAU * seed,
      tilt = 0.46 + 0.56 * Math.sin(seed * 13) + breeze * 0.15 * W.windPulse(x, z, t - 0.16),
      bank = 0.55 * Math.cos(seed * 9) + breeze * 0.12 * Math.sin(t * 3.2 + seed * 24);
    // The local end of the petiole stays on the twig while the blade turns about it.
    const ex = size * (0.027 * Math.cos(bank) - 0.029 * Math.sin(bank));
    const ey = size * (0.027 * Math.sin(bank) + 0.029 * Math.cos(bank)),
      ez = -0.56 * size;
    const dz = Math.sin(tilt) * ey + Math.cos(tilt) * ez;
    return {
      x: x + bend[0] - Math.cos(yaw) * ex + Math.sin(yaw) * dz,
      y: y - Math.cos(tilt) * ey + Math.sin(tilt) * ez,
      z: z + bend[1] - Math.sin(yaw) * ex - Math.cos(yaw) * dz,
      size,
      angle: yaw,
      tilt,
      bank,
      seed,
    };
  }
  const shedType = (o, seed) =>
    W.coniferForm(o.type) === 0 ? 6 : o.type >= 7 ? 7 : Math.min(5, Math.floor(seed * 6));
  function release(o, a, seed, born, id) {
    if (!a || flying.has(id)) return;
    const p = onTwig(o, a, seed, born),
      prev = onTwig(o, a, seed, born - 0.01);
    const l = litter.make(
      p.x,
      p.z,
      p.size,
      seed,
      W.random((seed * 4294967295) >>> 0),
      shedType(o, seed),
    );
    l.cy = p.y;
    l.airborne = true;
    l.awake = true;
    l.shade = 1.04;
    l.yaw = p.angle;
    l.tilt = p.tilt;
    l.bank = p.bank;
    l.vx = (p.x - prev.x) * 100;
    l.vy = (p.y - prev.y) * 100;
    l.vz = (p.z - prev.z) * 100;
    l.tiltSpeed = (p.tilt - prev.tilt) * 100;
    l.rollSpeed = (p.bank - prev.bank) * 100;
    flying.set(id, { born, ticks: 0, l });
  }
  function shed(time) {
    for (const g of dryMeshes) g.air.data.length = 0;
    for (const o of nearby) {
      const tr = trees[o.type];
      if (!tr.anchors.length) continue;
      for (let ch = 0; ch < (tr.pine ? 3 : 10); ch++) {
        const seed = (o.seed + ch * 0.618033989) % 1;
        const period = 23 + seed * 13,
          origin = -period * ((seed * 6.37) % 1);
        const event = Math.floor((time - origin) / period),
          key = o.x + ',' + o.z + ',' + ch;
        const previous = releaseTimes.get(key);
        const enabled = sim.leaves > 0 && seed <= sim.leaves / 2;
        if (enabled) {
          const next = W.hash(Math.floor(o.seed * 160000), event + 1, ch),
            a = tr.anchors[Math.floor(next * tr.anchors.length)];
          if (a) {
            const p = onTwig(o, a, next, time);
            // Introduce the next attached blade at full scale, on its own twig.
            const arrival = Math.min(1, Math.max(0, (time - origin - event * period) / 2));
            instance(dryMeshes[shedType(o, next)].air, p, 1.04, p.tilt, p.bank, 0, 1 - arrival);
          }
        }
        if (previous?.event === event) {
          previous.last = time;
          continue;
        }
        releaseTimes.set(key, { event, last: time });
        if (!enabled) continue;
        // Opening a scene halfway through a fall reconstructs the same fixed steps.
        const first = previous ? previous.event + 1 : Math.ceil((time - 38 - origin) / period);
        for (let e = first; e <= event; e++) {
          const n = W.hash(Math.floor(o.seed * 160000), e, ch),
            anchor = tr.anchors[Math.floor(n * tr.anchors.length)];
          release(o, anchor, n, origin + e * period, key + ',' + e);
        }
      }
    }
    for (const [id, f] of flying) {
      const l = f.l,
        steps = Math.floor((time - f.born) / flightStep + 1e-8);
      const historical = f.ticks === 0 && steps > 6;
      let landed = false;
      while (f.ticks < steps && !landed) {
        f.ticks++;
        landed = litter.flight(l, flightStep, f.born + f.ticks * flightStep, breeze);
      }
      if (landed) {
        litter.deposit(id, l, time, historical && steps - f.ticks > 6);
        flying.delete(id);
      } else if (Math.hypot(l.x - camera.x, l.z - camera.z) > 70) {
        flying.delete(id);
      } else {
        instance(
          dryMeshes[l.type].air,
          { x: l.x, y: l.cy, z: l.z, size: l.size, angle: l.yaw, seed: l.seed },
          l.shade,
          l.tilt,
          l.bank,
        );
      }
    }
    for (const [key, schedule] of releaseTimes)
      if (time - schedule.last > 45) releaseTimes.delete(key);
    for (const g of dryMeshes) sync(g.air);
  }
  function groundCover(sx, cz, aspect) {
    for (const g of dryMeshes) g.floor.data.length = 0;
    const cone = Math.tan(camera.fov * 0.5) * aspect + 0.4 + Math.abs(camera.pitch) * 1.5;
    for (const l of litter.active) {
      const dx = l.x - camera.x,
        dz = l.z - camera.z,
        d = dx * dx + dz * dz,
        front = sx * dx - cz * dz;
      if (d > 18 * 18) continue;
      if (
        Math.abs(camera.pitch) < 1.02 &&
        (front < -0.7 || Math.abs(cz * dx + sx * dz) > Math.max(0, front) * cone + 1.2)
      )
        continue;
      const cs = Math.cos(l.yaw),
        sn = Math.sin(l.yaw);

      const b = dryMeshes[l.type].floor;
      b.data.push(
        l.x,
        l.cy,
        l.z,
        l.size,
        cs,
        sn,
        l.seed,
        l.shade,
        l.tilt,
        l.bank,
        l.airborne || l.perch ? 0 : l.support,
        Math.max(0, (Math.sqrt(d) - 16) / 2),
      );
    }
    for (const g of dryMeshes) sync(g.floor);
  }
  const keys = new Set(),
    panel = document.querySelector('#panel'),
    settings = document.querySelector('#settings'),
    move = document.querySelector('#move');
  let drag = null,
    stick = [0, 0],
    stickId = null;
  function toggle() {
    panel.hidden = !panel.hidden;
    settings.setAttribute('aria-expanded', String(!panel.hidden));
  }
  settings.onclick = toggle;
  const posture = document.getElementById('posture');
  let lowered = false, standingHeight = camera.height, targetHeight = null;
  function changePosture() {
    if (!lowered && targetHeight === null) standingHeight = camera.height;
    lowered = !lowered;
    targetHeight = lowered ? Math.min(.40, standingHeight) : standingHeight;
    posture.setAttribute('aria-pressed', String(lowered));
  }
  posture.onclick = changePosture;
  const dial = document.getElementById('hour'),
    clock = document.getElementById('clock');
  const periods = [...document.querySelectorAll('[data-period]')];
  function selectHour(value) {
    hour = value;
    const minutes = Math.round(hour * 60);
    clock.value = [Math.floor(minutes / 60), minutes % 60]
      .map((n) => String(n).padStart(2, '0'))
      .join(':');
    dial.value = hour;
    dial.setAttribute('aria-valuetext', clock.value);
    for (const b of periods)
      b.setAttribute(
        'aria-pressed',
        String(Math.abs(hour - climate.presets[b.dataset.period]) < 0.01),
      );
    lighting = climate.light(hour);
    setLightVolume();
    sceneKey = '';
  }
  dial.oninput = () => selectHour(Number(dial.value));
  for (const b of periods) b.onclick = () => selectHour(climate.presets[b.dataset.period]);
  selectHour(hour);
  for (const key of Object.keys(sim)) {
    const input = document.getElementById(key);
    input.value = sim[key];
    input.oninput = () => {
      sim[key] = Number(input.value);
    };
  }
  addEventListener('keydown', (e) => {
    if (e.code === 'KeyH' && !e.repeat) toggle();
    if (e.code === 'Escape' && !panel.hidden) toggle();
    if (e.target.tagName === 'INPUT') return;
    if (e.code === 'KeyC' && !e.repeat) changePosture();
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code))
      e.preventDefault();
    keys.add(e.code);
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  addEventListener('blur', () => {
    keys.clear();
    stick = [0, 0];
    drag = null;
  });
  canvas.onpointerdown = (e) => {
    if (drag) return;
    canvas.setPointerCapture(e.pointerId);
    drag = [e.clientX, e.clientY, e.pointerId];
  };
  canvas.onpointermove = (e) => {
    if (!drag || e.pointerId !== drag[2]) return;
    camera.yaw -= (e.clientX - drag[0]) * 0.003;
    camera.pitch = Math.max(-1.28, Math.min(1.48, camera.pitch + (e.clientY - drag[1]) * 0.003));
    drag = [e.clientX, e.clientY, e.pointerId];
  };
  canvas.onlostpointercapture = (e) => {
    if (drag && drag[2] === e.pointerId) drag = null;
  };
  canvas.oncontextmenu = (e) => e.preventDefault();
  function joystick(e) {
    const r = move.getBoundingClientRect(),
      x = (e.clientX - r.left - r.width / 2) / 25,
      y = (e.clientY - r.top - r.height / 2) / 25,
      d = Math.max(1, Math.hypot(x, y));
    stick = [x / d, -y / d];
    move.firstElementChild.style.transform =
      'translate(' + stick[0] * 18 + 'px,' + -stick[1] * 18 + 'px)';
  }
  move.onpointerdown = (e) => {
    move.setPointerCapture(e.pointerId);
    stickId = e.pointerId;
    joystick(e);
  };
  move.onpointermove = (e) => {
    if (stickId === e.pointerId) joystick(e);
  };
  move.onlostpointercapture = () => {
    stickId = null;
    stick = [0, 0];
    move.firstElementChild.style.transform = '';
  };
  function walk(dt) {
    if (targetHeight !== null) {
      camera.height += (targetHeight - camera.height) * (1 - Math.exp(-8 * dt));
      if (Math.abs(targetHeight - camera.height) < .001) {
        camera.height = targetHeight;
        targetHeight = null;
      }
    }
    camera.yaw += ((keys.has('ArrowRight') ? 1 : 0) - (keys.has('ArrowLeft') ? 1 : 0)) * dt;
    const f =
      (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) -
      (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) +
      stick[1];
    const s = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0) + stick[0];
    if (!f && !s) return;
    const speed = lowered ? .72 : keys.has('ShiftLeft') || keys.has('ShiftRight') ? 5.7 : 2.15;
    const step = (dt * speed) /
      Math.max(1, Math.hypot(f, s));
    const oldX = camera.x,
      oldZ = camera.z;
    camera.x += step * (f * Math.sin(camera.yaw) + s * Math.cos(camera.yaw));
    camera.z += step * (-f * Math.cos(camera.yaw) + s * Math.sin(camera.yaw));
    if (litter.debrisHeight(camera.x, camera.z) > 0.19) {
      if (litter.debrisHeight(camera.x, oldZ) < 0.19) camera.z = oldZ;
      else if (litter.debrisHeight(oldX, camera.z) < 0.19) camera.x = oldX;
      else {
        camera.x = oldX;
        camera.z = oldZ;
      }
    }
    const hit = litter.trunkAt(camera.x, camera.z, 0.22);
    if (hit) {
      camera.x = hit.o.x + hit.nx * (hit.radius + 0.22);
      camera.z = hit.o.z + hit.nz * (hit.radius + 0.22);
    }
  }
  // Only one sampled frame can be outstanding. Reading an available timer
  // query avoids waiting on the GPU and distorting the frame times on screen.
  function performanceDisplay() {
    const panel = document.getElementById('perf'),
      frameText = document.getElementById('frameStats'),
      deviceText = document.getElementById('deviceStats');
    const timer = gl.getExtension('EXT_disjoint_timer_query_webgl2'),
      debug = gl.getExtension('WEBGL_debug_renderer_info');
    const device = String(gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    const model = device.match(/ANGLE Metal Renderer: ([^,]+)/)?.[1] || device;
    let start = 0, count = 0, nextSample = 0, pending = null, gpuMs = null;
    let width = 0, height = 0;
    frameText.textContent = 'FPS …';
    panel.hidden = false;
    return {
      begin(now) {
        if (pending) {
          const disjoint = gl.getParameter(timer.GPU_DISJOINT_EXT);
          if (disjoint || gl.getQueryParameter(pending, gl.QUERY_RESULT_AVAILABLE)) {
            gpuMs = disjoint ? null : gl.getQueryParameter(pending, gl.QUERY_RESULT) / 1e6;
            gl.deleteQuery(pending);
            pending = null;
          }
        }
        if (!start || now - start > 2500) {
          start = now;
          count = 0;
        } else count++;
        if (now - start >= 550) {
          const ms = (now - start) / count;
          const gpu = gpuMs === null ? (timer ? 'sampling…' : 'timing unavailable') : gpuMs.toFixed(1) + ' ms';
          frameText.textContent = Math.round(1000 / ms) + ' FPS · Frame ' + ms.toFixed(1) + ' ms · GPU ' + gpu;
          start = now;
          count = 0;
        }
        if (width !== canvas.width || height !== canvas.height) {
          width = canvas.width;
          height = canvas.height;
          deviceText.textContent = 'GPU ' + model + ' · ' + width + ' × ' + height;
        }
        if (timer && !pending && now >= nextSample) {
          pending = gl.createQuery();
          nextSample = now + 470;
          if (pending) {
            gl.beginQuery(timer.TIME_ELAPSED_EXT, pending);
            return true;
          }
        }
        return false;
      },
      end() { gl.endQuery(timer.TIME_ELAPSED_EXT); },
    };
  }
  const perf = query.get('ui') === '0' ? null : performanceDisplay();
  let last = performance.now(),
    time = timeOffset,
    frames = 0;
  function render(now) {
    const dt = Math.min(0.075, Math.max(0, (now - last) * 0.001));
    const timing = perf?.begin(now);
    last = now;
    if (!still) time += dt;
    breeze += (sim.wind - breeze) * (1 - Math.exp(-dt / 0.56));
    walk(dt);
    resize();
    const { w, h, fw, fh } = targets,
      aspect = w / h,
      sy = Math.sin(camera.yaw),
      cy = Math.cos(camera.yaw),
      sp = Math.sin(camera.pitch),
      cp = Math.cos(camera.pitch),
      tan = Math.tan(camera.fov * 0.5);
    const eye = [camera.x, W.ground(camera.x, camera.z) + camera.height, camera.z],
      dir = [sy * cp, sp, -cy * cp];
    const right = [cy * tan * aspect, 0, sy * tan * aspect],
      up = [-sy * sp * tan, cp * tan, cy * sp * tan];
    const view = product(perspective(camera.fov, aspect), look(eye, dir));
    const centre = [eye[0] + sy * 11, eye[1] + 3, eye[2] - cy * 11];
    const lightEye = centre.map((v, i) => v + lighting.key[i] * lightDistance);
    const lightView = look(
        lightEye,
        lighting.key.map((v) => -v),
      ),
      extent = 34,
      texel = (2 * extent) / shadowSize;
    lightView[12] = Math.round(lightView[12] / texel) * texel;
    lightView[13] = Math.round(lightView[13] / texel) * texel;
    const lightVP = product(ortho(-extent, extent, -extent, extent, 1, lightDepth), lightView);
    const wideVP = product(ortho(-180, 180, -180, 180, 1, lightDepth + 160), lightView);
    fillVisible(aspect, view, lightVP, wideVP);
    litter.update(still ? 0 : dt, time, breeze, camera.x, camera.z);
    shed(time);
    groundCover(sy, cy, aspect);
    const baseY = eye[1] - camera.height;
    gl.bindFramebuffer(gl.FRAMEBUFFER, canopyFbo);
    gl.viewport(0, 0, opticalSize, opticalSize);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ZERO, gl.SRC_COLOR);
    gl.clearColor(1, 1, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, wideFbo);
    gl.viewport(0, 0, wideSize, wideSize);
    gl.clear(gl.COLOR_BUFFER_BIT);
    globals(transmission, wideVP, eye, lightVP, time);
    f1(transmission, 'uBaseY', baseY);
    i1(transmission, 'uKind', -3);
    for (const tr of trees) draw(tr.optical, tr.outer);
    gl.bindFramebuffer(gl.FRAMEBUFFER, canopyFbo);
    gl.viewport(0, 0, opticalSize, opticalSize);
    bind(11, wideMap);
    gl.generateMipmap(gl.TEXTURE_2D);
    globals(transmission, lightVP, eye, lightVP, time);
    f1(transmission, 'uBaseY', baseY);
    material(transmission, 0);
    for (const tr of trees) draw(tr.wood.shadow ?? tr.wood, tr.caster);
    material(transmission, 1);
    for (const tr of trees) {
      bind(0, tr.foliageMap);
      draw(tr.leaves.shadow ?? tr.leaves, tr.caster);
      draw(tr.lowCards, tr.castCards);
    }
    material(transmission, 13);
    for (const tr of trees) draw(tr.closeLeaves, tr.castBlades);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    bind(5, canopyMap);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.depthFunc(gl.LESS);
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFbo);
    gl.viewport(0, 0, shadowSize, shadowSize);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    globals(shadow, lightVP, eye, lightVP, time);
    material(shadow, 2);
    // At grazing moon angles the PCF footprint spans several terrain depths.
    // Bias the soil caster by its projected slope before drawing the other occluders.
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(3.5, 3);
    draw(floorMesh, unit);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    material(shadow, 0);
    for (const tr of trees) draw(tr.wood.shadow ?? tr.wood, tr.caster);
    for (const plant of plantsByType) {
      if (plant.wood) {
        material(shadow, 10);
        draw(plant.wood, plant.stem);
      }
      material(shadow, plant.kind);
      const caster = plant.mesh.shadow ?? plant.mesh.middle ?? plant.mesh;
      draw(caster, plant.detail ? plant.stem : plant.near);
      if (plant.mesh.middle) draw(caster, plant.close);
    }
    material(shadow, 5);
    for (const g of dryMeshes) {
      draw(g.mesh, g.floor);
      draw(g.mesh, g.air);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.ms);
    gl.viewport(0, 0, w, h);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(sky.h);
    v3(sky, 'uEye', eye);
    v3(sky, 'uForward', dir);
    v3(sky, 'uRight', right);
    v3(sky, 'uUp', up);
    illuminant(sky);
    v3(sky, 'uSun', lighting.sun);
    v3(sky, 'uMoon', lighting.moon);
    f1(sky, 'uTime', time);
    bind(0, maps.moon);
    full();
    gl.enable(gl.DEPTH_TEST);
    globals(surf, view, eye, lightVP, time);
    f1(surf, 'uBaseY', baseY);
    bind(6, maps.earth);
    bind(7, maps.moss);
    bind(8, maps.mould);
    bind(13, maps.needleBed);
    bind(5, canopyMap);
    bind(3, depthMap);
    bind(4, roots);
    v3(surf, 'uRootArea', rootArea);
    bind(10, herbTexture);
    v3(surf, 'uHerbArea', herbArea);
    v3(surf, 'uSkyArea', diffuseSky.area);
    bind(9, skyViewMap);
    material(surf, 2);
    draw(floorMesh, unit);
    material(surf, 11);
    for (const plant of plantsByType) if (plant.kind === 11) draw(plant.mesh, plant.near);
    gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    material(surf, 14);
    for (const plant of plantsByType) if (plant.envelope) draw(plant.envelope, plant.farGrass);
    // Draw the shrub layer before the far-background copy. Trees in either
    // representation then correctly occlude (or stand behind) the same foliage.
    for (const f of plantsByType)
      if (f.shrub) {
        material(surf, 10);
        draw(f.wood, f.stem);
        material(surf, f.kind);
        draw(f.mesh, f.near);
        draw(f.detail, f.close);
      }
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    // Both layers start with the same sky and terrain. A canopy opening in either
    // representation therefore reveals an actual background during the crossfade.
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, targets.ms);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, targets.farFbo);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    gl.blitFramebuffer(
      0,
      0,
      w,
      h,
      0,
      0,
      w,
      h,
      gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT,
      gl.NEAREST,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.farFbo);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    gl.clearBufferfv(gl.COLOR, 1, emptyColor);
    globals(distant, view, eye, lightVP, time);
    bind(0, maps.impostor, gl.TEXTURE_2D_ARRAY);
    bind(1, maps.treeNormals, gl.TEXTURE_2D_ARRAY);
    f1(distant, 'uBaseY', baseY);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    draw(billMesh, distantTrees);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.ms);
    // Soft contact remains visible under the diffuse sky, including under a curled margin.
    gl.useProgram(contact.h);
    mat(contact, 'uVP', view);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ZERO, gl.SRC_COLOR);
    gl.depthMask(false);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(-1, -2);
    for (const [type, g] of dryMeshes.entries()) {
      i1(contact, 'uKind', Math.max(5, type));
      draw(billMesh, g.floor);
    }
    i1(contact, 'uKind', 8);
    for (const [type, plant] of plantsByType.entries())
      if (type >= 3 && !plant.tufts && !plant.pads)
        draw(billMesh, plant.wood ? plant.stem : plant.near);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.useProgram(surf.h);
    material(surf, 0);
    for (const tr of trees) {
      bind(0, tr.barkMap);
      bind(1, tr.barkNormal);
      draw(tr.wood, tr.near);
      if (tr.wood.middle) draw(tr.wood.middle, tr.middle);
    }
    gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    material(surf, 1);
    for (const tr of trees) {
      bind(0, tr.foliageMap);
      bind(1, tr.foliageNormal);
      draw(tr.leaves, tr.near);
      if (tr.leaves.middle) draw(tr.leaves.middle, tr.middle);
      draw(tr.lowCards, tr.cards);
    }
    material(surf, 0);
    for (const tr of trees) draw(tr.twigWood, tr.close);
    material(surf, 13);
    for (const tr of trees) draw(tr.closeLeaves, tr.close);
    for (const f of plantsByType) {
      if (f.kind === 11 || f.shrub) continue;
      if (f.wood) {
        material(surf, 10);
        draw(f.wood, f.stem);
      }
      material(surf, f.kind);
      draw(f.mesh.middle ?? f.mesh, f.near);
      if (f.mesh.middle || f.detail) draw(f.detail ?? f.mesh, f.close);
    }
    material(surf, 5);
    for (const g of dryMeshes) draw(g.mesh, g.floor);
    material(surf, 4);
    for (const g of dryMeshes) draw(g.mesh, g.air);
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.disable(gl.DEPTH_TEST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, targets.ms);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, targets.fbo);
    gl.blitFramebuffer(
      0,
      0,
      w,
      h,
      0,
      0,
      w,
      h,
      gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT,
      gl.NEAREST,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.fogFbo);
    gl.viewport(0, 0, fw, fh);
    gl.useProgram(mist.h);
    bind(0, targets.depth);
    bind(1, targets.farBaseDepth);
    bind(2, targets.farDepth);
    bind(3, depthMap);
    bind(5, canopyMap);
    f1(mist, 'uBaseY', baseY);
    mat(mist, 'uLightVP', lightVP);
    v3(mist, 'uEye', eye);
    v3(mist, 'uForward', dir);
    v3(mist, 'uRight', right);
    v3(mist, 'uUp', up);
    illuminant(mist);
    f1(mist, 'uTime', time);
    f1(mist, 'uMist', sim.mist * lighting.fog);
    full();
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.gradedFbo);
    gl.viewport(0, 0, w, h);
    gl.useProgram(compose.h);
    bind(0, targets.color);
    bind(1, targets.fog);
    bind(2, targets.depth);
    bind(3, targets.farColor);
    gl.uniform2f(compose.u.uFogSize, fw, fh);
    gl.uniform2f(compose.u.uFocal, tan * aspect, tan);
    f1(compose, 'uDay', lighting.day);
    // Meter the broad patch of sky available to an observer below the canopy.
    const opening =
      (diffuseSky.sample(camera.x, camera.z) * 2 +
        diffuseSky.sample(camera.x + 5, camera.z + 3) +
        diffuseSky.sample(camera.x - 5, camera.z - 3)) *
      0.25;
    f1(compose, 'uAdaptation', 1 + lighting.lowSun * (1.18 - 0.65 * opening));
    gl.uniform2f(compose.u.uPitch, sp, cp);
    full();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(lens.h);
    bind(0, targets.graded);
    gl.generateMipmap(gl.TEXTURE_2D);
    bind(1, targets.depth);
    gl.uniform2f(lens.u.uScreen, w, h);
    f1(lens, 'uPupilPixels', ((0.0023 + 0.0011 * (1 - lighting.day)) * h) / (2 * tan));
    full();
    if (timing) perf.end();
    if (!frames++) {
      status.hidden = true;
      document.querySelector('#controls').hidden = query.get('ui') === '0';
      if (query.get('ui') === '0') move.style.display = 'none';
      canvas.dataset.ready = 'true';
    }
    requestAnimationFrame(render);
  }
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    status.hidden = false;
    status.textContent = 'Restoring the graphics context…';
  });
  canvas.addEventListener('webglcontextrestored', () => location.reload());
  requestAnimationFrame(render);
})().catch((error) => {
  const box = document.querySelector('#status');
  box.hidden = false;
  box.textContent = 'Forest could not start.\n' + error.message;
  console.error(error);
});
