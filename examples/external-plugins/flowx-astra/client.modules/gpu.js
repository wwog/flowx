import { random } from './light.js'

// A single drawing buffer is shared by the splash and its settings posters.
// Scene resources live only for the duration of the animation or still.
let device
function context() {
  if (device && !device.isContextLost()) return device
  if (!window.WebGL2RenderingContext) return
  const canvas = document.createElement('canvas')
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'low-power' })
  if (!gl) return
  const rand = random(879)
  const bytes = Uint8Array.from({ length: 256 * 256 * 4 }, () => 256 * rand())
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 256, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  device = gl
  return gl
}

const vertex = `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.);
  gl_Position = vec4(p, 0., 1.);
}`

const common = `#version 300 es
precision highp float;
uniform vec4 frame;
uniform sampler2D grain, artwork;
out vec4 pixel;
const float PI = 3.14159265;
float sat(float v) { return clamp(v,0.,1.); }
float sq(float v) { return v*v; }
mat2 rot(float a) { float c=cos(a), s=sin(a); return mat2(c,s,-s,c); }
float noise(vec2 p) {
  vec2 f=fract(p);
  return textureLod(grain, (floor(p)+f*f*(3.-2.*f)+.5)/256.,0.).r;
}
float cloud(vec2 p) {
  float f=0., w=.55;
  for(int i=0;i<5;i++){
    f+=noise(p)*w;
    p=mat2(1.61,1.26,-1.26,1.61)*p+17.2;
    w*=.49;
  }
  return f;
}
// Distance to the front intersection of a unit ray and a sphere.
float hit(vec3 origin, vec3 ray, float radius) {
  float b=dot(origin,ray), d=b*b-dot(origin,origin)+radius*radius;
  if(d<0.) return -1.;
  return -b-sqrt(d);
}
vec3 stars(vec2 p, float t) {
  vec3 light=vec3(0.);
  for(int i=0;i<3;i++) {
    vec2 uv=p*(28.+float(i)*28.);
    vec4 seed=textureLod(grain,(floor(uv)+.5)/256.,0.);
    float d=length(fract(uv)-.8*seed.rg-.1);
    float intensity=pow(seed.b,12.)*(.73+.27*sin(t*10.+seed.a*100.));
    light+=mix(vec3(.49,.75,1.),vec3(1.,.84,.65),seed.a)*intensity*
      (exp(-d*45.)*2.6+.13*exp(-d*10.));
    p=p.yx*1.02+vec2(31.,t*.004);
  }
  return light;
}
vec3 scene(vec2 p,float t);
void main() {
  vec2 p=(gl_FragCoord.xy-frame.xy*.5)/frame.z;
  vec3 col=scene(p,frame.w);
  col*=1.-.48*smoothstep(.35,1.16,length(p));
  col+=(textureLod(grain,gl_FragCoord.xy/256.,0.).g-.5)*.018;
  pixel=vec4(col,1.);
}`

export function shader(fragment, texture) {
  const gl = context()
  if (!gl) return
  const program = gl.createProgram()
  const map = gl.createTexture()
  function dispose() {
    gl.useProgram(null)
    gl.deleteProgram(program)
    gl.deleteTexture(map)
    gl.canvas.width = gl.canvas.height = 1
  }
  try {
    for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, common + fragment]]) {
      const stage = gl.createShader(kind)
      gl.shaderSource(stage, source)
      gl.compileShader(stage)
      gl.attachShader(program, stage)
      gl.deleteShader(stage)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getAttachedShaders(program).map(s => gl.getShaderInfoLog(s)).join(' ') + gl.getProgramInfoLog(program))
    }
    gl.useProgram(program)
    const frame = gl.getUniformLocation(program, 'frame')
    if (texture) {
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, map)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, texture())
      gl.generateMipmap(gl.TEXTURE_2D)
      gl.uniform1i(gl.getUniformLocation(program, 'artwork'), 1)
      gl.activeTexture(gl.TEXTURE0)
    }
    return {
      draw(g, t, width, height) {
        if (gl.isContextLost()) return false
        const canvas = gl.canvas
        const scale = Math.min(1.48, g.canvas.width / width, Math.sqrt(1750000 / (width * height)))
        const w = Math.round(width * scale), h = Math.round(height * scale)
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w
          canvas.height = h
          gl.viewport(0, 0, w, h)
        }
        gl.useProgram(program)
        gl.activeTexture(gl.TEXTURE1)
        gl.bindTexture(gl.TEXTURE_2D, map)
        gl.uniform4f(frame, w, h, scale * 1000, t)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        g.drawImage(canvas, -width / 2, -height / 2, width, height)
        return true
      },
      dispose,
    }
  } catch (error) {
    dispose()
    console.warn('[Astra] WebGL unavailable', error)
  }
}
