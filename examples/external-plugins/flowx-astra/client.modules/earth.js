import { layer, flare, glow, line, random, smooth, tau } from './light.js'
import { shader } from './gpu.js'

const rad = Math.PI / 180
// Stylised coastlines, in longitude/latitude pairs. No map server is needed.
const shores = [
  [-17,15,-16,23,-5,36,10,37,12,33,25,32,32,31,36,22,43,12,51,12,48,4,42,-2,40,-12,35,-20,32,-30,19,-35,12,-18,13,-10,9,4,0,6,-9,5],
  [43,-23,46,-15,50,-12,49,-20,45,-26],
  [-10,37,-9,44,-1,44,-5,49,2,51,10,54,9,57,14,55,24,55,30,60,23,60,17,56,12,59,5,59,5,63,16,69,29,71,41,67,40,64,50,68,66,69,70,73,78,71,101,78,112,73,126,73,138,71,140,74,160,69,178,69,177,64,161,60,156,51,157,61,141,58,141,46,131,42,129,35,126,35,124,40,118,39,123,37,120,34,122,30,118,24,107,21,109,13,105,9,101,14,104,2,100,6,98,15,94,16,91,22,87,21,80,15,78,8,74,12,72,20,68,24,58,25,52,27,48,30,51,25,56,26,60,22,52,16,44,12,40,20,35,30,35,36,27,37,29,42,39,41,41,44,33,46,27,43,24,37,20,40,15,45,18,40,13,42,8,44,3,42,-1,37],
  [-8,50,-5,54,-7,58,-3,59,2,52],[-11,51,-10,55,-6,55,-6,52],
  [129,32,136,35,141,41,143,45,146,44,140,35,132,32],
  [95,6,106,-5,102,-5],[105,-6,116,-8,114,-9,106,-8],[108,1,117,7,119,0,114,-4,110,-3],
  [119,18,123,17,126,6,122,8],[131,-1,143,-4,151,-10,142,-9],
  [113,-22,119,-18,130,-11,137,-15,142,-10,154,-27,149,-37,140,-38,134,-32,128,-31,116,-35],
  [-81,9,-75,12,-62,10,-50,1,-35,-6,-44,-22,-53,-34,-65,-55,-72,-50,-74,-17,-81,-6],
  [-166,67,-141,70,-110,70,-92,73,-79,65,-61,61,-54,48,-71,43,-80,32,-81,25,-88,30,-97,26,-82,9,-96,15,-104,20,-113,32,-123,39,-128,54,-150,60,-166,55],
  [-53,60,-65,75,-43,84,-18,81,-25,69],
]

function vector(lon, lat) {
  const c = Math.cos(lat * rad)
  return [c * Math.sin(lon * rad), Math.sin(lat * rad), c * Math.cos(lon * rad)]
}

function continents() {
  const dots = []
  for (let lat = -55; lat <= 82; lat += 1.24) {
    const step = 1.25 / Math.cos(lat * rad)
    for (const coast of shores) {
      const cuts = []
      for (let i = 0, j = coast.length - 2; i < coast.length; j = i, i += 2) {
        const y1 = coast[i + 1], y2 = coast[j + 1]
        if ((y1 > lat) !== (y2 > lat)) cuts.push(coast[i] + (coast[j] - coast[i]) * (lat - y1) / (y2 - y1))
      }
      cuts.sort((a, b) => a - b)
      for (let i = 0; i < cuts.length; i += 2) {
        for (let lon = Math.ceil(cuts[i] / step) * step; lon < cuts[i + 1]; lon += step) {
          dots.push(vector(lon, lat))
        }
      }
    }
  }
  return dots
}

const cities = [[121,31],[103,1],[55,25],[2,49],[139,36],[151,-34],[77,29],[31,30],[114,22],[37,56],[18,-34],[106,-6],[-74,41]]
const links = [[3,2],[2,0],[0,1],[1,5],[0,4],[3,9],[7,6],[6,8],[1,2],[7,10],[9,0],[8,11],[3,12]]

const globe = `
vec2 coords(vec3 n) {
  return vec2(atan(n.x,n.z)/(2.*PI)+.5,.5-asin(clamp(n.y,-1.,1.))/PI);
}
float storm(vec2 uv,float t) {
  vec2 p=uv*vec2(29.,17.)-vec2(t*.46,0.);
  p+=vec2(.31*sin(p.y*2.),.66*noise(p*1.5));
  return cloud(p+.93*cloud(p*1.4))+noise(p*124.)*.074;
}
vec3 terrain(vec3 n,vec3 ray,vec3 sun,float yaw,float t) {
  vec3 local=n;
  local.xy=rot(-.22)*local.xy;
  local.yz=rot(-.31)*local.yz;
  local.xz=rot(-yaw)*local.xz;
  vec2 uv=coords(local);
  vec2 atlas=uv*vec2(2.,1.);
  float rough=cloud(atlas*59.);
  vec2 coast=uv+.009*(vec2(rough,cloud(atlas*81.+21.))-.5);
  vec3 map=textureLod(artwork,coast,0.).rgb;
  float land=smoothstep(.25,.74,map.r);
  float altitude=cloud(atlas*19.)*.69+rough*.3;
  float dry=exp(-sq((uv.y-.365)*19.));
  float ice=smoothstep(.76,.95,abs(local.y)+rough*.08);
  vec3 earth=mix(vec3(.066,.23,.17),vec3(.6,.48,.29),dry*sat(altitude*2.));
  earth*=.54+altitude+rough*.14;
  earth+=vec3(.43,.39,.33)*smoothstep(.6,.8,altitude);
  float coastLight=textureLod(artwork,coast,3.5).r;
  vec3 ocean=mix(vec3(.006,.085,.204),vec3(.027,.46,.53),coastLight*.85+rough*.15);
  vec3 surface=mix(ocean,earth,land);
  surface=mix(surface,vec3(.87,.93,1.),ice);
  float light=dot(n,sun), facing=sat(dot(n,-ray));
  float day=smoothstep(-.15,.25,light);
  float dusk=exp(-sq((light-.04)*5.));
  float rain=storm(uv,t);
  float clouds=smoothstep(.49,.8,rain);
  surface*=1.-.43*smoothstep(.5,.75,storm(uv-.005,t));
  surface=mix(surface,vec3(.72,.86,1.)*(.65+rough*.8),clouds);
  vec3 night=vec3(.004,.02,.062)+surface*vec3(.16,.26,.36);
  vec3 lights=textureLod(artwork,uv,0.).rgb;
  float city=lights.g*2.5+textureLod(artwork,uv,2.).g*.91;
  city+=land*pow(noise(uv*580.),13.)*.51*smoothstep(.48,.64,rough);
  night+=vec3(1.,.58,.24)*city*(1.-clouds*.88);
  vec3 spec=vec3(1.,.79,.49)*pow(sat(dot(reflect(ray,n),sun)),48.)*(1.-land)*(1.-clouds);
  vec3 dayColor=surface*(.46+max(light,0.)) + spec*(.3+rough);
  vec3 rgb=mix(night,dayColor,day)+vec3(.29,.102,.04)*dusk*(clouds+.1);
  rgb+=vec3(.07,.31,.79)*pow(1.-facing,2.2)*(.45+day);
  rgb+=vec3(.44,.91,1.)*pow(1.-facing,9.);
  return rgb;
}
vec3 scene(vec2 p,float t) {
  float enter=pow(1.-t,4.);
  float distance=3.65-2.15*enter+.16*t;
  float yaw=.08+1.66*(1.-sq(1.-t));
  vec2 center=vec2(0.,.068-.68*enter);
  vec2 uv=p-center;
  vec3 ray=normalize(vec3(uv,-1.03));
  vec3 eye=vec3(0.,0.,distance);
  vec3 sun=normalize(vec3(.66-.34*t,.78,-.34+.6*t));
  float radius=1.03/sqrt(distance*distance-1.);
  vec2 sunrise=normalize(sun.xy)*radius;
  vec3 color=vec3(.004,.017,.054)+stars(p*(1.-.15*enter)+t*.032,t);
  float dust=cloud(p*3.+cloud(p*6.))
             *exp(-sq((p.y-.32*p.x+.03)*3.8));
  color+=vec3(.074,.21,.36)*dust*dust;
  vec3 moon=eye+vec3(-3.4+1.14*t,.84+.48*t,-6.4);
  float satellite=hit(eye-moon,ray,.34);
  if(satellite>0.) {
    vec3 n=normalize(eye+ray*satellite-moon);
    color=vec3(.091,.117,.16)+vec3(.84,.87,.91)*sat(dot(n,sun))*(.27+.77*cloud(coords(n)*27.));
  }
  float altitude=length(uv)-radius;
  float d=hit(eye,ray,1.);
  if(d>0.) {
    color=terrain(normalize(eye+ray*d),ray,sun,yaw,t);
  } else {
    color+=vec3(.07,.43,.93)*(.31+.8*sat(dot(normalize(uv),sun.xy)))*
      (exp(-altitude*165.)+.34*exp(-altitude*27.));
    color+=vec3(.45,.86,.99)*exp(-altitude*560.);
  }
  vec2 q=uv-sunrise;
  float halo=length(q);
  color+=vec3(1.,.38,.08)*exp(-halo*14.)*.93;
  color+=vec3(1.,.89,.53)*(1.83*exp(-halo*63.)+.38*exp(-abs(q.y)*760.-abs(q.x)*5.));
  return color;
}`

function atlas() {
  const rand = random(342)
  return layer(2048, 1024, g => {
    g.fillStyle = '#ff0000'
    for (const coast of shores) {
      g.beginPath()
      for (let i = 0; i < coast.length; i += 2) g.lineTo(coast[i] * 2048 / 360, -coast[i+1] * 1024 / 180)
      g.fill()
    }
    g.globalCompositeOperation = 'lighter'
    for (const [lon, lat] of [...cities, [116,40],[114,31],[105,30],[120,24],[120,36],[100,14],[73,19],[13,52],[12,42],[45,32],[135,35],[127,37],[85,26],[88,23],[28,41],[0,52],[101,3],[112,23]]) {
      const x = lon * 2048 / 360, y = -lat * 1024 / 180
      for (let j = 0; j < 540; j++) {
        const a = rand() * tau, r = rand() ** 2 * 60
        g.fillStyle = j % 6 ? '#00a500' : '#00ff00'
        g.fillRect(x + Math.sin(a) * r, y + Math.cos(a) * r * .69, 1.7, 1.7)
      }
      glow(g, x, y, 26, '#004e00')
    }
  })
}

function routes() {
  return links.map(([from, to]) => {
    const a = vector(...cities[from]), b = vector(...cities[to])
    const angle = Math.acos(a.reduce((sum, n, i) => sum + n * b[i], 0))
    return Array.from({ length: 89 }, (_, i) => {
      const t = i / 88
      const scale = (1.004 + .24 * angle * Math.sin(Math.PI * t)) / Math.sin(angle)
      return a.map((n, j) => (n * Math.sin((1 - t) * angle) + b[j] * Math.sin(t * angle)) * scale)
    })
  })
}

// Keep the great circles in the same camera space as the ray-traced surface.
// Split each arc at its horizon so paths never join across the far hemisphere.
function camera(t) {
  const approach = (1 - t) ** 4
  const distance = 3.65 - 2.15 * approach + .16 * t
  const center = 680 * approach - 68
  const radius = 1030 / Math.sqrt(distance * distance - 1)
  const yaw = .08 + 1.66 * (1 - (1 - t) ** 2)
  const c = Math.cos(yaw), s = Math.sin(yaw)
  function project([x, y, z]) {
    const a = x * c - z * s, b = x * s + z * c
    const v = y * Math.cos(.31) - b * Math.sin(.31)
    const depth = b * Math.cos(.31) + y * Math.sin(.31)
    const scale = 1030 / (distance - depth)
    const u = scale * (a * Math.cos(.22) - v * Math.sin(.22))
    const h = scale * (a * Math.sin(.22) + v * Math.cos(.22))
    if (depth < 1 / distance && u*u + h*h < radius*radius) return
    return [u, center - h]
  }
  return { project, center, radius }
}

function fallback() {
  const dots = continents()
  return (g, { center, radius, project }) => {
    glow(g, 0, center, radius * 1.29, '#1481ba')
    g.fillStyle = '#092340'
    g.beginPath()
    g.arc(0, center, radius, 0, tau)
    g.fill()
    g.fillStyle = '#82dfe4'
    for (const dot of dots) {
      const p = project(dot)
      if (p) g.fillRect(...p, 2.5, 2.5)
    }
    flare(g, .53 * radius, center - .85 * radius, 135, '#ffab52')
  }
}

export function earth() {
  const gpu = shader(globe, atlas)
  const paths = routes()
  const ports = cities.map(city => vector(...city))
  let software
  return {
    dispose: gpu?.dispose,
    draw(g, t, w, h) {
      const view = camera(t)
      if (!gpu?.draw(g, t, w, h)) {
        software ??= fallback()
        software(g, view)
      }
      g.save()
      g.globalCompositeOperation = 'lighter'
      g.globalAlpha = smooth(.11, .35, t)
      for (const [i, path] of paths.entries()) {
        const end = Math.ceil(88 * smooth(.09 + i * .014, .41 + i * .023, t))
        const head = Math.min(end, Math.floor(((t * 2.2 + i * .27) % 1) * 89))
        const arc = path.slice(0, end + 1).map(view.project)
        g.beginPath()
        let connected = false
        for (const p of arc) {
          if (p) connected ? g.lineTo(...p) : g.moveTo(...p)
          connected = !!p
        }
        g.strokeStyle = '#ffc4888d'
        g.lineWidth = 1.15
        g.stroke()
        if (arc[head]) {
          const streak = []
          for (let j = head; arc[j] && j > head - 10; j--) streak.push(arc[j])
          line(g, streak, '#ffc070', 1.8)
          glow(g, ...arc[head], 10, '#ffd790')
        }
      }
      for (const port of ports) {
        const p = view.project(port)
        if (!p) continue
        glow(g, ...p, 16, '#ffb756ae')
        glow(g, ...p, 5.5, '#ffe4bd')
        g.beginPath()
        g.arc(...p, 7 + 2 * Math.sin(t * 14 + p[0] * .02), 0, tau)
        g.strokeStyle = '#ffca7678'
        g.stroke()
      }
      g.restore()
    },
  }
}
