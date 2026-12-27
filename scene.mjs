// Perspective projection of glass frame planes and a parametric torus knot.
// This is the input scene and the decorative hero. It never reads pixel values.
const {sin, cos, PI, hypot, max, min} = Math
export const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches

function knot(t) {
  const r = 78 + 33 * cos(3 * t)
  return [r * cos(2 * t), r * sin(2 * t), 48 * sin(3 * t)]
}

// Precompute a tube around the curve using its normal and binormal.
const cloud = []
for (let k = 0; k < 320; k++) {
  const t = k * PI / 160, p = knot(t), q = knot(t + .001)
  const tangent = q.map((v, i) => v - p[i]), length = hypot(...tangent)
  const [a, b, c] = tangent.map(v => v / length), s = hypot(a, b)
  for (let j = 0; j < 36; j++) {
    const u = j * PI / 18, r = 22
    const x = p[0] + r * (b*cos(u) + c*a*sin(u)) / s
    const y = p[1] + r * (-a*cos(u) + c*b*sin(u)) / s
    const z = p[2] - r * s*sin(u)
    cloud.push([x,y,z, j % 6 === 0, t])
  }
}

export function sculpture(g, time, cx, cy, scale, step = 1) {
  const ca = cos(time), sa = sin(time), cb = cos(.6*time), sb = sin(.6*time)
  g.save()
  g.translate(cx,cy)
  g.scale(scale,scale)
  g.globalCompositeOperation = 'lighter'
  const glow = g.createRadialGradient(0,0,5,0,0,152)
  glow.addColorStop(0,'#ff000029')
  glow.addColorStop(1,'#ff000000')
  g.fillStyle = glow
  g.fillRect(-153,-153,306,306)
  const shades = ['#7b01085c','#fe101874','#ff182689','#ff2934ae','#ff545fc7','#ffb9abc9','#fff6e7ed']
  for (let i = 0; i < cloud.length; i += step) {
    const [x,y,z,edge,t] = cloud[i]
    const dx = x*ca - y*sa, dy = x*sa + y*ca
    const depth = z*cb + dy*sb, p = 500/(500-depth)
    const light = min(6,max(0,Math.floor(2.4 + .024*depth + 1.3*sin(5*t+time*3) + (edge ? 1.6 : 0))))
    const size = p*(edge ? 2.1 : 1.45)
    g.fillStyle = shades[light]
    g.fillRect(dx*p, (dy*cb - z*sb)*p, size, size)
  }
  g.restore()
}

export function animate(canvas) {
  const g = canvas.getContext('2d')
  let yaw = -.75, pitch = -.31, drag, last = -100, live = true
  const draw = ms => {
    const time = reduced ? 1 : ms / 1000
    const cssW = canvas.clientWidth, cssH = canvas.clientHeight
    if (!cssW || !cssH) return
    const dpr = min(devicePixelRatio, 2)
    const w = Math.round(dpr*cssW), h = Math.round(dpr*cssH)
    if (canvas.width !== w || canvas.height !== h) { canvas.width=w; canvas.height=h }
    g.setTransform(1,0,0,1,0,0)
    g.clearRect(0,0,w,h)
    const s = min(w/670,h/555)
    g.setTransform(s,0,0,s,w*.505,h*.51)
    const ry = yaw + .056*sin(.57*time), rx = pitch + .038*cos(.45*time)
    const project = (x,y,z) => {
      const dx=x*cos(ry)+z*sin(ry), dz=z*cos(ry)-x*sin(ry)
      const v = 1200/(1200-dz*cos(rx)-y*sin(rx))
      return [v*dx,v*(y*cos(rx)-dz*sin(rx))]
    }
    function path(points, color, width=1, fill) {
      g.beginPath()
      points.forEach(([x,y],i) => i ? g.lineTo(x,y) : g.moveTo(x,y))
      if (fill) { g.closePath();g.fillStyle=fill;g.fill() }
      g.lineWidth=width;g.strokeStyle=color;g.stroke()
    }
    function haze(x,y,r,power) {
      const glow = g.createRadialGradient(x,y,0,x,y,r)
      glow.addColorStop(0,'rgba(255,14,29,'+power+')')
      glow.addColorStop(1,'#ff000000')
      g.fillStyle=glow;g.fillRect(x-r,y-r,r*2,r*2)
    }
    haze(45,10,290,.27)
    for(let y=-227;y<227;y+=18) for(let x=-300;x<331;x+=18) {
      g.fillStyle='#ffa09c2a';g.fillRect(x,y,1,1)
    }
    const a = 192, b = 146
    for(const x of [-a,a]) for(const y of [-b,b]) {
      g.setLineDash([3,5]);path([project(x,y,-190),project(x,y,190)],'#ff848558');g.setLineDash([])
    }
    for(let i=0;i<4;i++) {
      const z=(i-1.5)*(97+5*sin(time*.8)), front=i===3
      const P=(x,y,d=0)=>project(x,y,z+d)
      const corners=[[-a,-b],[a,-b],[a,b],[-a,b],[-a,-b]]
      const frame=d=>corners.map(([x,y])=>P(x,y,d))
      const face=frame(0), base=frame(-7)
      const glass=g.createLinearGradient(...face[0],...face[2])
      glass.addColorStop(0,front?'#ff76756c':'#ff354693')
      glass.addColorStop(.23,'#7f07155a')
      glass.addColorStop(.54,'#42000960')
      glass.addColorStop(.78,'#ec00032d')
      glass.addColorStop(1,'#ff1d379a')
      g.shadowColor='#ff001a';g.shadowBlur=15*s
      path(base,'#ed1124',2,front?'#23040820':'#23040886')
      g.shadowBlur=0
      for (let j=0;j<4;j++) {
        path([base[j],base[j+1],face[j+1],face[j]],'#ff4f5566',1,j%2?'#fd1922a1':'#fe576288')
      }
      path(face,'#ff564f',1.7,glass)
      for(let j=-8;j<=8;j++) path([P(j*20,-b),P(j*20,b)],'#ffc2bd26',.6)
      for(let j=-6;j<=6;j++) path([P(-a,j*20),P(a,j*20)],'#ffc2bd26',.6)
      if(i===1 || i===2) {
        const [x,y]=P(0,0,42)
        g.save();g.globalAlpha = i===1 ? .45 : 1
        sculpture(g,.29*time+.25,x,y,1.14,i===1?2:1)
        g.restore()
      }
      if(front) {
        const scan=119*sin(.85*time)
        g.shadowColor='#ff2828';g.shadowBlur=8*s
        path([P(-a,scan),P(a,scan)],'#ff8b88',1.25)
        g.shadowBlur=0
        for (const u of [-1,1]) for (const v of [-1,1]) {
          path([P(125*u,100*v),P(150*u,100*v),P(150*u,75*v)],'#fff3e9',2)
          const [x,y]=P(a*u,b*v)
          haze(x,y,32,.6);g.fillStyle='#fff';g.fillRect(x-2,y-2,4,4)
        }
        for(let k=-16;k<=16;k++){
          path([P(k*10,-b),P(k*10,-b+(k%4?5:11))],'#ffd6cfaf',1)
        }
      }
      const rim=g.createLinearGradient(...face[0],...face[2])
      for(const [at,color] of [[0,'#ffdfdb'],[.4,'#fa2934'],[.7,'#ff3240'],[1,'#fff']])rim.addColorStop(at,color)
      path(face,rim,1.5)
    }
  }
  function move(dx,dy) {
    yaw=max(-1.32,min(-.18,yaw+dx))
    pitch=max(-.62,min(.35,pitch+dy))
    draw(performance.now())
  }
  canvas.onpointerdown=e=>{drag=[e.clientX,e.clientY];canvas.setPointerCapture(e.pointerId)}
  canvas.onpointermove=e=>{
    if(!drag)return
    move((e.clientX-drag[0])*.005,(e.clientY-drag[1])*.005)
    drag=[e.clientX,e.clientY]
  }
  canvas.onlostpointercapture=()=>{drag=null}
  canvas.onkeydown=e=>{
    if(e.key.startsWith('Arrow')) {
      e.preventDefault()
      move(.1*((e.key==='ArrowRight')-(e.key==='ArrowLeft')),.1*((e.key==='ArrowDown')-(e.key==='ArrowUp')))
    }
  }
  new IntersectionObserver(([entry])=>{live=entry.isIntersecting}).observe(canvas)
  new ResizeObserver(()=>draw(performance.now())).observe(canvas)
  function tick(ms) {
    if(live && ms-last>=42 && !drag) {draw(ms);last=ms}
    if(!reduced) requestAnimationFrame(tick)
  }
  tick(0)
}
