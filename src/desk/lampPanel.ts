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
  // Cool white plastic under the desk's warm ambient light.
  material.color.multiply(new THREE.Color(.25, .34, .42));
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
      // Irradiance from a point emitter under the diffuser (mm): I cos(theta) / r².
      // Keep the ten internal sources local to the shell, away from the room's light list.
      float led(vec2 offset, float depth, float intensity) {
        float r2 = dot(offset, offset) + depth * depth;
        float aperture = 1. - smoothstep(.55, 2.1, dot(offset, offset) / (depth * depth));
        return intensity * depth * inversesqrt(r2) / r2 * mix(.08, 1., aperture);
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
        line = min(line, min(arc, strokeDistance(power, vec2(0.,-4.8), vec2(0.,-1.))));
        m.x = abs(m.x);
        line = min(line, strokeDistance(m, vec2(2.55,3.), vec2(2.55,-3.)));
        line = min(line, strokeDistance(m, vec2(2.55,-3.), vec2(0.,2.85)));

        vec2 scalePos = p - vec2(26.,0.);
        line = min(line, abs(length(vec2(max(abs(scalePos.x)-27.5,0.),p.y))-4.5));
        float x = scalePos.x + 29.;
        float top = 1.3 - .075 * x;
        float ticks = abs(mod(x + 58./24.,58./12.) - 58./24.);
        float grid = min(ticks, min(abs(p.y-top), abs(p.y-3.)));
        line = min(line, max(grid, max(abs(scalePos.x)-29., max(top-p.y,p.y-3.))));
        float ink = 1. - smoothstep(.38-aa, .38+aa, line);
        float glow = 0.;
        if (panelLights > 0.) {
          glow = led(power, 3.6, 13.) + led(m, 3.4, 11.6);
          for (int i=0; i<8; i++) {
            if (float(i) < panelLights)
              glow += led(scalePos - vec2((float(i)-3.5)*7.5,0.), 2.7, 7.3);
          }
        }
        diffuseColor.rgb *= mix(vec3(1.), vec3(.22,.24,.26), ink);
        glow *= 1. - smoothstep(10., 17., abs(p.y));
        totalEmissiveRadiance += vec3(2.6,.015,.16)*glow*(1.-.92*ink);
      }
    `);
  };
  return { material, lights };
}
