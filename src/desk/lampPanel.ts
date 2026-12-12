import * as THREE from "three";

// Millimetres on the lamp's top face. The print and the touch targets share an origin.
const panelZ = 78;
const surface = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.019);

export function lampTouch(ray: THREE.Ray, lamp: THREE.Group) {
  const local = ray.clone().applyMatrix4(lamp.matrixWorld.clone().invert());
  const point = local.intersectPlane(surface, new THREE.Vector3());
  if (!point) return;
  const x = point.x * 1000;
  const y = point.z * 1000 - panelZ;
  if (Math.hypot(x + 49, y) <= 9) return "power";
  if (Math.hypot(x + 28, y) <= 9) return "mode";
  if (Math.abs(y) <= 7 && Math.abs(x - 26) <= 33) {
    return THREE.MathUtils.clamp(Math.floor((x + 4) / 7.5) + 1, 1, 8) / 8;
  }
}

// Apply ink to the plastic's diffuse colour. The light scattered below it
// contributes separately, so the scale stays legible even without power.
export function lampPanel(base: THREE.MeshStandardMaterial, transform: THREE.Matrix4) {
  const material = base.clone();
  const lights = { value: 0 };
  material.onBeforeCompile = shader => {
    shader.uniforms.panelLights = lights;
    shader.uniforms.baseTransform = { value: transform };
    shader.vertexShader = `
      uniform mat4 baseTransform;
      varying vec3 panelPosition;
    ` + shader.vertexShader.replace("#include <begin_vertex>", `
      #include <begin_vertex>
      panelPosition = (baseTransform * vec4(position, 1.)).xyz * 1000.;
    `);
    shader.fragmentShader = `
      varying vec3 panelPosition;
      uniform float panelLights;
      float strokeDistance(vec2 p, vec2 a, vec2 b) {
        vec2 d = b - a;
        return length(p - a - d * clamp(dot(p - a, d) / dot(d, d), 0., 1.));
      }
    ` + shader.fragmentShader.replace("#include <color_fragment>", `
      #include <color_fragment>
      vec2 p = panelPosition.xz - vec2(0., ${panelZ}.);
      float aa = max(.08, .5 * max(fwidth(p.x), fwidth(p.y)));
      if (panelPosition.y > 18.95 && abs(p.y) < 17.) {
        vec2 power = p + vec2(49., 0.);
        vec2 m = p + vec2(28., 0.);
        float line = min(abs(length(power)-6.55), abs(length(m)-6.55));
        float arc = max(abs(length(power)-3.65), min(.95-abs(power.x), -power.y));
        float icon = min(arc, strokeDistance(power, vec2(0.,-4.8), vec2(0.,-1.)));
        m.x = abs(m.x);
        icon = min(icon, strokeDistance(m, vec2(2.55,3.), vec2(2.55,-3.)));
        icon = min(icon, strokeDistance(m, vec2(2.55,-3.), vec2(0.,2.85)));

        vec2 scalePos = p - vec2(26.,0.);
        line = min(line, abs(length(vec2(max(abs(scalePos.x)-27.5,0.),p.y))-4.5));
        // Each aperture follows the printed ramp and its 7.5 mm touch zone.
        float x = scalePos.x + 30.;
        float top = 1.1 - .068 * x;
        float edge = max(top - p.y, p.y - 3.);
        float cell = abs(mod(x, 7.5) - 3.75) - 3.75;
        float ramp = max(edge, abs(scalePos.x) - 30.);
        float grid = max(ramp, min(abs(ramp), -cell));
        line = min(line, grid);
        float ink = 1. - smoothstep(.29-aa, .29+aa, line);
        float symbol = 1. - smoothstep(.44-aa, .44+aa, icon);
        float aperture = max(max(ramp, cell), x - 7.5 * panelLights);
        float fill = 1. - smoothstep(-.48-aa, -.48+aa, aperture);
        float onMask = step(.5, panelLights);
        float light = onMask * max(symbol, fill);
        float spill = onMask * exp(-1.6 * max(0., min(icon, aperture)));
        diffuseColor.rgb *= mix(vec3(1.), vec3(.22,.24,.26), max(ink, symbol));
        diffuseColor.rgb *= mix(vec3(1.), vec3(.55,.035,.025), max(light, .32*spill));
        totalEmissiveRadiance += vec3(1.,.006,.003) * (.82*light + .14*spill) * (1.-ink);
      }
    `);
  };
  return { material, lights };
}
