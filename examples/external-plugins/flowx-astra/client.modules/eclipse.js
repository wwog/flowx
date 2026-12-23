import { shader } from './gpu.js'
import { flare, glow, random, tau } from './light.js'

const gravity = `
// Photon orbit in Schwarzschild radii. Integrate (1/r, d(1/r)/dφ)
// to successive crossings of the accretion plane using leapfrog steps.
vec2 orbit(vec2 state, float arc) {
  float h=arc/26., u=state.x, v=state.y;
  for(int i=0;i<26;i++) {
    v+=.5*h*u*(1.5*u-1.);
    u+=h*v;
    v+=.5*h*u*(1.5*u-1.);
    if(u>1. || u<0.) break;
  }
  return vec2(u,v);
}

vec3 gas(vec3 point, float radius, float t, float layer) {
  float r=radius;
  float a=atan(point.z,point.x);
  float swirl=a+r*.87-t*13./pow(r*.245,1.5);
  vec2 axis=vec2(cos(swirl),sin(swirl));
  float turbulence=cloud(axis*3.+r*1.72);
  float lane=r+.095*turbulence+.023*cos(a*6.+r*7.-t*5.);
  // Dampen subpixel detail on the tightly folded second and third images.
  float fine=sat(frame.z*.0011/(1.+layer*1.3));
  float filaments=mix(.5,noise(vec2(lane*53.,axis.x*5.)),fine);
  float threads=mix(.5,noise(vec2(lane*21.,axis.y*4.)),sqrt(fine));
  float hot=.1+.6*turbulence*turbulence+.51*filaments+.56*threads*threads;
  hot*=.55+cloud(vec2(lane*5.,axis.y*2.3));
  float left=sat(.54-.55*point.x);
  vec3 tint=mix(vec3(.42,.21,.97),vec3(1.,.39,.108),left);
  tint=mix(tint,vec3(1.,.71,.38),smoothstep(.62,1.,left)*.62);
  float heat=hot*pow(3.1/r,1.98)*(1.46+left*.83);
  heat*=smoothstep(2.42,3.16,r)*(1.-smoothstep(8.,13.5,r));
  return (heat*tint+.37*heat*heat*vec3(1.,.84,.8))*(1.-layer*.32);
}

vec3 planet(vec3 ray,vec3 center,float radius,vec3 sun,float t,float variant) {
  float depth=hit(-center,ray,radius);
  if(depth<0.) return vec3(-1.);
  vec3 n=normalize(ray*depth-center);
  float rim=pow(1.-sat(dot(n,-ray)),3.);
  float facing=dot(n,sun);
  float lit=smoothstep(-.26,.66,facing);
  vec3 q=n;
  q.xy=rot(.35)*q.xy;
  q.xz=rot(t*.49)*q.xz;
  vec2 uv=vec2(atan(q.x,q.z),asin(clamp(q.y,-1.,1.)));
  float f=cloud(uv*5.);
  float bands=cloud(vec2(uv.x*3.,uv.y*42.+f*3.8));
  vec3 base=mix(vec3(.12,.055,.18),vec3(.84,.42,.28),bands)*(.46+f);
  if(variant>.5) base=vec3(.32,.39,.6)*cloud(uv*21.);
  vec3 color=vec3(.009,.009,.036)+base*(.035+lit*.93);
  color+=mix(vec3(1.,.56,.19),vec3(.45,.28,1.),variant)*rim*(.08+2.*lit);
  color+=vec3(1.,.74,.51)*pow(rim,4.)*lit;
  return color;
}

vec3 scene(vec2 p,float t) {
  float approach=pow(1.-t,4.);
  float distance=16.4-10.3*approach+1.16*t;
  vec2 uv=p-vec2(0.,.057);
  uv=rot(-.235-.29*approach+.066*t)*uv;
  vec3 ray=normalize(vec3(uv,-1.));
  float tilt=.085+.24*approach+.051*sin(t*4.);
  vec3 eye=vec3(0.,0.,1.);
  vec3 lateral=normalize(vec3(uv,.0000001));
  float impact=distance*length(ray.xy)/sqrt(1.-1./distance);
  float rim=abs(impact-2.598);
  vec3 normal=normalize(vec3(0.,1.,tilt));
  float alpha=atan(dot(eye,normal),-dot(lateral,normal));
  float u=1./distance;
  vec2 state=vec2(u,sqrt(max(0.,1./max(.0001,impact*impact)-u*u+u*u*u)));
  vec3 radiance=vec3(0.);
  for(int i=0;i<3;i++) {
    state=orbit(state,i==0?alpha:PI);
    if(state.x<=0. || state.x>=1.) break;
    float r=1./state.x;
    vec3 direction=eye*cos(alpha)+lateral*sin(alpha);
    if(r<13.5 && r>2.42) radiance+=gas(direction,r,t,float(i));
    alpha+=PI;
  }
  float blue=smoothstep(-.23,.22,uv.x);
  vec3 glow=mix(vec3(1.,.31,.10),vec3(.39,.18,.93),blue);
  vec2 skyUV=p*(1.-approach*.14)+t*.046;
  float dust=cloud(skyUV*3.+cloud(skyUV*3.8+t*.05)*2.);
  float clouds=pow(dust,3.4)*exp(-sq((uv.y+.08*uv.x)*3.2));
  vec3 space=vec3(.01,.01,.036)+glow*clouds*.86;
  space+=stars(skyUV*(1.-.046/(.066+dot(uv,uv))),t)*.94;
  space+=(glow*.31+vec3(.09,.035,.08))*exp(-rim*1.78);
  space+=glow*.32*exp(-abs(uv.y)*19.-abs(uv.x)*2.4);
  vec3 color=mix(vec3(.004,.002,.009),space,smoothstep(2.565,2.62,impact));
  color+=glow*(.4*exp(-rim*8.)+1.59*exp(-rim*60.));
  color+=radiance;
  color+=glow*.16*exp(-abs(uv.y)*600.-abs(uv.x)*3.);
  // Planets travel across the field at different depths, lit by the disc.
  float narrow=1.-smoothstep(1.03,1.58,frame.x/frame.z);
  vec3 foreground=normalize(vec3(p,-2.6));
  vec3 pos=vec3(-3.12+t*.91+.72*narrow,-.89+.26*t-.38*narrow,-10.4);
  vec3 giant=planet(foreground,pos,.56,normalize(vec3(-pos.xy,-2.)),t,0.);
  if(giant.r>=0.) color=giant;
  vec3 moon=planet(foreground,vec3(4.75-.64*t-1.18*narrow,2.62-.06*t,-20.8),.44,
                   normalize(vec3(-1.,-.5,-.57)),t,1.);
  if(moon.r>=0.) color=moon;
  return color;
}`

function debris() {
  const rand = random(4864)
  // Each fragment has its own Keplerian phase and spin. The belt is sparse
  // where it passes in front of the central shadow.
  const rocks = Array.from({ length: 245 }, () => {
    const shape = Array.from({ length: 7 }, (_, i) => {
      const radius = .5 + rand() * .6
      return [Math.cos(tau * i / 7) * radius, Math.sin(tau * i / 7) * radius]
    })
    return { phase: rand() * tau, radius: 440 + rand() * 452, height: (rand() - .5) * 138,
      size: 1.5 + rand() ** 7 * 9.8, spin: rand() * 7, shape }
  })
  return (g, t) => {
    g.save()
    g.translate(0, -57)
    g.rotate(.29 - t * .13)
    for (const rock of rocks) {
      const a = rock.phase + t * .74 * (500 / rock.radius) ** 1.5
      const z = Math.sin(a) * rock.radius
      const k = 1550 / (1550 - z)
      const x = Math.cos(a) * rock.radius * k, y = (rock.height + z * .36) * k
      if (Math.abs(x) < 255 || x * x + y * y < 156000) continue
      const d = rock.size * k
      const spin = rock.spin * t
      g.save()
      g.translate(x, y)
      g.scale(d, d * .77)
      g.rotate(spin)
      g.beginPath()
      for (const p of rock.shape) g.lineTo(...p)
      g.closePath()
      const light = Math.atan2(-y, -x) - spin
      const nx = Math.cos(light), ny = Math.sin(light)
      const mineral = g.createLinearGradient(-nx, -ny, nx, ny)
      mineral.addColorStop(0, '#070716')
      mineral.addColorStop(.6, '#141229')
      mineral.addColorStop(.9, x < 0 ? '#c9885e' : '#8267ba')
      mineral.addColorStop(1, '#ffeecc')
      g.fillStyle = mineral
      g.fill()
      g.restore()
    }
    g.restore()
  }
}

function fallback(g,t) {
  g.save()
  g.translate(0,-57)
  g.rotate(-.19)
  glow(g, 0, 0, 489, '#9e51dd')
  g.fillStyle = '#050412'
  g.strokeStyle = '#ffe1aa'
  g.lineWidth = 5
  g.beginPath()
  g.arc(0, 0, 152, 0, tau)
  g.fill()
  g.stroke()
  for (let i = 0; i < 315; i++) {
    const r = 166 + i ** 1.1
    const a = (i * 127 + t * 4 * (166 / r) ** 1.5) % 3.14
    g.beginPath()
    g.ellipse(0, 0, r, r * .12, 0, a, a + 1.2)
    g.strokeStyle = i % 2 ? '#ffe4b99a' : '#cfadff82'
    g.lineWidth = .3 + 3 * (166 / r) ** 2
    g.stroke()
  }
  flare(g,-164,0,124,'#ff9146')
  g.restore()
}

export function eclipse() {
  const gpu = shader(gravity)
  const belt = debris()
  return {
    dispose: gpu?.dispose,
    draw(g, t, w, h) {
      if (!gpu?.draw(g, t, w, h)) fallback(g, t)
      belt(g, t)
    },
  }
}
