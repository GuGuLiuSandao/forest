// A late-summer sky at 43° N, with local solar noon at 12:30 on the clock.
// The selected hour is independent of the wind and the physics timestep.
const ForestClimate = (() => {
  const rad = Math.PI / 180,
    latitude = 43 * rad,
    obliquity = 23.44 * rad;
  const presets = { night: 0, dawn: 6.5, noon: 12, sunset: 18.0 };
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  function smooth(a, b, v) {
    const f = clamp((v - a) / (b - a));
    return f * f * (3 - 2 * f);
  }
  const mix = (a, b, f) => a.map((v, i) => v + (b[i] - v) * f);
  function equatorial(longitude) {
    const l = longitude * rad;
    return {
      ra: Math.atan2(Math.sin(l) * Math.cos(obliquity), Math.cos(l)),
      dec: Math.asin(Math.sin(l) * Math.sin(obliquity)),
    };
  }
  const solarOrbit = equatorial(145),
    lunarOrbit = equatorial(291);
  function direction(hour, orbit) {
    const angle = (hour - 12.5) * 15 * rad + solarOrbit.ra - orbit.ra;
    const meridian = Math.cos(orbit.dec) * Math.cos(angle);
    const east = -Math.cos(orbit.dec) * Math.sin(angle);
    const south = Math.sin(latitude) * meridian - Math.cos(latitude) * Math.sin(orbit.dec);
    const up = Math.sin(latitude) * Math.sin(orbit.dec) + Math.cos(latitude) * meridian;
    const bearing = 0.552;
    return [
      -east * Math.cos(bearing) - south * Math.sin(bearing),
      up,
      east * Math.sin(bearing) - south * Math.cos(bearing),
    ];
  }
  const sunDirection = (hour) => direction(hour, solarOrbit);
  function light(hour) {
    const sun = sunDirection(hour),
      moon = direction(hour, lunarOrbit);
    const day = smooth(-0.14, 0.2, sun[1]);
    const twilight = smooth(-0.22, -0.035, sun[1]) * (1 - smooth(0.19, 0.52, sun[1]));
    const lowSun = smooth(-0.022, 0.085, sun[1]) * (1 - smooth(0.26, 0.54, sun[1]));
    const lunarIntensity = smooth(-0.005, 0.3, moon[1]) * (1 - day);
    // The shadow camera needs a direction even between moonset and sunrise.
    const solar = sun[1] > 0;
    const sourceDirection = solar || moon[1] <= 0 ? sun : moon;
    const up = Math.max(0, sourceDirection[1]);
    const length = Math.hypot(sourceDirection[0], up, sourceDirection[2]);
    const key = [sourceDirection[0] / length, up / length, sourceDirection[2] / length];
    const elevation = key[1],
      altitude = Math.asin(clamp(elevation)) / rad;
    const airMass = 1 / (elevation + 0.50572 * (altitude + 6.07995) ** -1.6364);
    const source = solar ? 122000 : moon[1] > 0 ? 0.275 : 0;
    const extinction = solar ? [0.095, 0.19, 0.51] : [0.119, 0.206, 0.397];
    const channels = extinction.map(
      (ext, i) =>
        source * [1, 0.977, 0.952][i] * Math.exp(-ext * airMass) * smooth(0, 0.026, elevation),
    );
    const illuminance = 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    // Adaptation opens the lens at low sun angles. The night exposure is
    // capped, so dark adaptation never turns a moonless forest into daylight.
    const skyAdapt = smooth(-0.19, 0.17, sun[1]);
    const exposure = (1 + lowSun * 1.04) / (1 / 8 + (122000 / 5.2 - 1 / 8) * skyAdapt ** 2);
    const direct = channels.map((v, i) => v * exposure * (solar ? 1 : [0.73, 1.11, 2.0][i]));
    const nightZenith = mix([0.004, 0.009, 0.021], [0.009, 0.019, 0.043], lunarIntensity);
    const nightHorizon = mix([0.011, 0.02, 0.043], [0.043, 0.068, 0.111], lunarIntensity);
    const nightSky = mix([0.014, 0.021, 0.041], [0.118, 0.163, 0.238], lunarIntensity);
    const blueTwilight = smooth(-0.314, -0.12, sun[1]) * (1 - day);
    const zenith = mix(nightZenith, [0.093, 0.278, 0.59], day);
    const horizon = mix(nightHorizon, [0.64, 0.82, 1.03], day);
    const sky = mix(nightSky, [0.51, 0.67, 0.9], day);
    for (let i = 0; i < 3; i++) {
      zenith[i] += blueTwilight * [0.014, 0.031, 0.069][i];
      horizon[i] += blueTwilight * [0.037, 0.059, 0.105][i];
      sky[i] += blueTwilight * [0.014, 0.025, 0.045][i];
      horizon[i] =
        horizon[i] * (1 - twilight * [0.1, 0.45, 0.67][i]) + twilight * [0.39, 0.145, 0.044][i];
      sky[i] *= 1 - twilight * [0.27, 0.45, 0.5][i];
    }
    const hoursFromDawn = ((((hour - 6.5 + 12) % 24) + 24) % 24) - 12;
    return {
      sun,
      moon,
      key,
      illuminance,
      exposure,
      direct,
      sky,
      zenith,
      horizon,
      day,
      twilight,
      lowSun,
      lunarIntensity,
      fog: 0.36 + 0.74 * (1 - day) + 0.87 * Math.exp(-(hoursFromDawn ** 2) / 5.4) + 0.26 * lowSun,
    };
  }
  return { presets, sunDirection, light };
})();
