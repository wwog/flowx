import { layer, line, glow, smooth } from './light.js'
import { shader } from './gpu.js'

const metal = `
const vec3 gold=vec3(1.,.54,.19);
const vec3 steel=vec3(.41,.55,.74);
float opening;
float box(vec3 p, vec3 bounds, float r) {
  vec3 q=abs(p)-bounds+r;
  return min(max(q.x,max(q.y,q.z)),0.)+length(max(q,0.))-r;
}
vec3 lid(vec3 p) {
  p.z+=.72;
  p.yz=rot(opening)*p.yz;
  return p-vec3(0.,.14,.72);
}
// Rounded shell, recessed inner well, lid rotating about the back edge and
// two raised metal clasps. Distances stay in the same local coordinate frame.
vec2 shell(vec3 p) {
  float base=box(p+vec3(0.,.48,0.),vec3(1.,.48,.72),.085);
  base=max(base,-box(p,vec3(.9,.24,.62),.065));
  vec2 d=vec2(base,0.);
  float top=box(lid(p),vec3(1.,.13,.72),.08);
  if(top<d.x) d=vec2(top,1.);
  float lock=box(vec3(abs(p.x)-.71,p.y+.19,p.z-.714),vec3(.085,.14,.035),.024);
  if(lock<d.x) d=vec2(lock,2.);
  return d;
}
vec3 normal(vec3 p) {
  vec2 e=vec2(.002,-.002);
  return normalize(e.xyy*shell(p+e.xyy).x+e.yyx*shell(p+e.yyx).x+
                   e.yxy*shell(p+e.yxy).x+e.xxx*shell(p+e.xxx).x);
}
vec3 studio(vec3 r) {
  float a=r.x*.72+r.z*.28;
  vec3 color=vec3(.085,.14,.235)+vec3(.33,.42,.54)*sat(r.y+.34);
  color+=vec3(.9,.95,1.)*exp(-sq((a+.45)*10.));
  color+=vec3(1.,.84,.61)*exp(-sq((a-.63)*25.));
  color+=vec3(.6,.83,1.)*exp(-sq((r.y-.34)*36.));
  color+=vec3(.52,.42,.81)*exp(-sq((r.y+.32)*16.));
  return color;
}
vec3 material(vec3 p, vec3 ray, float part, float k) {
  vec3 n=normal(p);
  float edge=pow(1.-sat(dot(-ray,n)),3.);
  vec3 reflection=studio(reflect(ray,n));
  vec3 q=part==1.?lid(p):p;
  float brushed=noise(vec2(q.x*25.+q.z*7.,q.y*640.+q.z*125.));
  float face=sat(dot(n,normalize(vec3(-.6,1.,.75))));
  vec3 base=vec3(.043,.061,.099)+steel*(.14*face+.11*brushed);
  vec3 color=base+reflection*(.09+.42*edge)+steel*.64*edge;
  vec3 trim=vec3(.9,.65,.34)*(.45+reflection*.89);
  if(part==2.) {
    vec2 d=abs(vec2(abs(p.x)-.71,p.y+.19));
    float inset=smoothstep(.044,.053,max(d.x,d.y*.55));
    color=mix(color*.29,trim,inset);
    color+=gold*2.*(1.-smoothstep(.006,.014,d.y))*step(d.x,.05);
  } else if(part==1.) {
    color+=steel*.22*face;
    if(q.y<-.075 || abs(q.y)<.009) color=trim;
    if(q.y<-.122) {
      float panel=max(abs(q.x)-.86,abs(q.z)-.58);
      color=mix(vec3(.048,.032,.029)+gold*(.06+.14*sat(p.y)),trim,smoothstep(-.01,0.,panel));
      color+=gold*exp(-46.*abs(panel+.045));
    }
    if(q.y>.124) {
      float band=abs(abs(q.x)-.73);
      vec2 crest=clamp(vec2(q.x,q.z)/.96+.5,0.,1.);
      color=mix(color,trim*.79,textureLod(artwork,crest,0.).r);
      color+=trim*.66*(1.-smoothstep(.008,.015,band));
    }
  } else {
    float belt=min(abs(p.y+.06),abs(p.y+.882));
    if(belt<.039) color=trim;
    if(belt<.009) color=gold*(1.1+brushed*.5);
    if(p.y<-.89) color*=.54;
    if(p.y<-.13 && p.y>-.812) {
      float rib=abs(abs(p.x)-.71);
      if(rib<.076) color*=.38;
      if(abs(rib-.076)<.006) color=steel*.56;
      if(abs(p.x)>.97 && abs(p.z)<.51) {
        float vent=abs(fract((p.z+.15)*11.)-.5);
        color*=.48+.52*smoothstep(.25,.37,vent);
      }
      if(p.z>.71 && abs(p.x)<.39) {
        vec2 uv=vec2(p.x,-(p.y+.48))/.586+.5;
        float logo=textureLod(artwork,clamp(uv,0.,1.),0.).r;
        color=mix(color,vec3(1.,.85,.64)+gold*.25,logo);
      }
    }
    if(p.y>-.25 && abs(p.x)<.94 && abs(p.z)<.666) {
      color=gold*(.65+.53*sat(-p.y*4.))+vec3(.32,.18,.06);
    }
    color+=gold*exp(-abs(p.y)*11.)*(.48+1.4*k);
  }
  return color;
}
vec3 scene(vec2 p,float t) {
  float k=smoothstep(.14,.36,t)*(1.-smoothstep(.68,.82,t));
  float enter=pow(1.-t,5.);
  float away=smoothstep(.77,.94,t);
  float size=(.178+.133*enter-.048*smoothstep(.14,.47,t))*(1.-.94*away);
  vec2 origin=vec2(0.,.025-.183*smoothstep(.1,.46,t)+.01*sin(10.*t)+.15*away);
  vec2 uv=(p-origin)/size;
  float a=.54+.46*enter-.55*t;
  float tilt=.41+.31*enter-.14*t;
  opening=2.07*k+.086*sin(35.*(t-.36))*exp(-18.*abs(t-.36))*k;
  vec3 eye=vec3(0.,0.,6.5);
  vec3 ray=normalize(vec3(uv,-6.5));
  ray.yz=rot(-tilt)*ray.yz;
  eye.yz=rot(-tilt)*eye.yz;
  ray.xz=rot(-a)*ray.xz;
  eye.xz=rot(-a)*eye.xz;
  vec3 color=vec3(.014,.021,.049);
  color+=vec3(.08,.138,.235)*exp(-length(p-vec2(.08,.15))*3.5);
  color+=vec3(.19,.077,.057)*exp(-length(p-vec2(-.15,-.18))*4.);
  color+=stars(p*1.05,t)*.31;
  color+=vec3(.042,.034,.062)*cloud(p*4.+t*.2);
  // Reflected light and fine circular grooves on the floor.
  float plane=-1.16;
  if(ray.y<-.025) {
    vec3 floorPoint=eye+ray*((plane-eye.y)/ray.y);
    float r=length(floorPoint.xz);
    float rings=pow(.5+.5*cos(19.*r),18.)*exp(-.35*r);
    vec3 floorLight=vec3(.09,.13,.21)+mix(steel,gold,k)*(.09+.4*rings);
    floorLight+=gold*k*.68*exp(-r*1.1);
    floorLight*=smoothstep(.51,1.52,r);
    color=mix(color,floorLight,exp(-r*.23)*(1.-away));
  }
  float distance=hit(eye,ray,2.17);
  if(distance>0. && away<.998) {
    for(int j=0;j<62;j++) {
      vec3 pos=eye+ray*distance;
      vec2 result=shell(pos);
      if(result.x<.0017) {
        color=material(pos,ray,result.y,k);
        break;
      }
      distance+=result.x;
      if(distance>8.7) break;
    }
  }
  float light=exp(-length(uv*vec2(1.,1.56))*1.52);
  float beam=exp(-abs(uv.x)*1.6)*smoothstep(-.26,.06,uv.y)*exp(-abs(uv.y)*.78);
  float shafts=noise(vec2(uv.x*7./(1.5+abs(uv.y))+t*.4,t*1.8));
  color+=gold*(light*1.55+beam*(.16+.67*shafts))*k;
  color+=vec3(.98,.75,.39)*k*exp(-abs(uv.y)*12.-abs(uv.x)*1.2);
  return mix(color,vec3(.024,.033,.065),away*.88);
}`

function insignia() {
  return layer(256, 256, g => {
    g.fillStyle = '#fff'
    g.fill(new Path2D('M-102 -86Q-70 6-5 2Q-10 20-54 39Q-90 55-99 68Q-83 52-26 34Q-38 54-61 64Q-86 76-92 85Q-84 77-52 65Q-27 56 10 20Q47 9 83 86Q94-23 19-32C-15-42-63-41-102-86M19-32C33-31 39-61 72-51L85-53C63-41 67-31 58-13Q43-28 19-32'))
  })
}

// Project the same opening hinge on devices without hardware acceleration.
function fallback(g, t) {
  const open = smooth(.14, .36, t) * (1 - smooth(.68, .82, t))
  const yaw = .54 + .46 * (1 - t) ** 5 - .55 * t
  const size = 180 - open * 50
  function face(points, color) {
    const corners = points.map(([x,y,z]) => {
      const u = x * Math.cos(yaw) - z * Math.sin(yaw)
      const v = z * Math.cos(yaw) + x * Math.sin(yaw)
      const d = size * 6 / (6 - v)
      return [d * u, d * (v * .34 - y)]
    })
    line(g, [...corners, corners[0]], '#ffc981', 3)
    g.fillStyle = color
    g.fill()
  }
  g.save()
  g.globalAlpha = 1 - smooth(.77, .94, t)
  g.translate(0, 170 * smooth(.1, .46, t))
  glow(g, 0, 0, 520, '#304468')
  const a = open * 2.07
  const front = z => [[-1,0,z],[1,0,z]]
  const back = front(-.72)
  face([...back, ...front(.72).reverse()], '#ffbe51')
  face([[1,0,.72],[1,0,-.72],[1,-1,-.72],[1,-1,.72]], '#172031')
  face([...front(.72),[1,-1,.72],[-1,-1,.72]], '#263554')
  face([...back,...[1,-1].map(x => [x,1.44*Math.sin(a),1.44*Math.cos(a)-.72])], '#495777')
  glow(g, 0, 0, 190 * open + 1, '#ffbc57')
  g.restore()
}

export function chest() {
  const gpu = shader(metal, insignia)
  return {
    draw(g, t, width, height) {
      if (!gpu?.draw(g, t, width, height)) fallback(g, t)
    },
    dispose: gpu?.dispose,
  }
}
