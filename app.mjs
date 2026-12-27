import {createFramegate} from './framegate.mjs'
import {animate, sculpture, reduced} from './scene.mjs'
const $ = id => document.getElementById(id)
animate($('stack'))

const release = 'https://github.com/Bloodstride-Labs/framegate/releases/download/v0.1.5/'
function install() {
  const platform=$('platform').value
  const name=platform==='js' ? 'bloodstride-labs-framegate-0.1.5.tgz' : 'framegate-0.1.5-'+platform+'.whl'
  $('command').textContent=(platform==='js' ? 'npm install ' : 'python -m pip install ')+release+name
}
install()
$('platform').onchange=install
$('copy').onclick=async()=>{
  try {
    await navigator.clipboard.writeText($('command').textContent)
    $('copy').textContent='Copied'
  } catch {
    const command=$('command');
    const range=document.createRange();
    range.selectNodeContents(command);
    const selection=window.getSelection();
    if (!selection) {
      $('copy').textContent='Select the command below'
    } else {
      selection.removeAllRanges()
      selection.addRange(range)
      $('copy').textContent='Command selected — press Ctrl/Cmd+C'
    }
  }
  setTimeout(()=>{$('copy').textContent='Copy command'},1800)
}

async function benchmarks() {
  const rows=await (await fetch('./cases.json')).json()
  function render() {
    const trial=$('trial').value
    const focus=trial==='focus'
    const still=trial==='still'
    const motion=trial==='motion' || trial==='motion-repeat'
    const fixed=focus || still || motion
    for (const id of ['resolution','channels']) $(id).disabled=fixed
    $('scene').disabled=still
    for (const option of $('scene').options) {
      option.disabled=fixed && !rows.some(r=>r[trial] && r.scene===option.value)
    }
    if (fixed) {
      $('resolution').value=focus ? '720' : '1080'
      $('channels').value=focus ? '1' : '3'
      if ($('scene').selectedOptions[0]?.disabled) {
        $('scene').value=focus ? 'HoneyBee' : (motion ? 'pan' : 'still')
      }
    }
    const row=rows.find(r=>r.h===+$('resolution').value && r.channels===+$('channels').value && r.scene===$('scene').value)
    const full = row.allFocused || row.methods
    const narrow = fixed || trial === 'extended'
    const selected = trial === 'compare' ? full : row[trial]
    const sampleCount = (trial === 'compare' ? (row.allFocused ? 1200 : 30)
      : trial === 'methods' || trial === 'repeat' ? 30 : 1200)
    const scope = row.h+'p '+(row.channels===1?'grayscale':'BGR')+' · '+$('scene').selectedOptions[0].text
    $('comparison-note').textContent = scope+' · '+sampleCount.toLocaleString('en-US')+' samples per workflow'
    const table = (body,methods) => {
      const precise = row.h === 720 && row.channels === 1
      const list=Object.entries(methods).sort((a,b)=>a[1].median_ms-b[1].median_ms)
      const longest=list.at(-1)[1].median_ms
      body.replaceChildren()
      for(const [name,m] of list) {
        const tr=body.insertRow()
        if(name==='Framegate' || name==='abi3')tr.classList.add('accent')
        const label={
          Framegate:'Framegate 0.1.5', Previous:'Framegate 0.1.4',
          abi3:'0.1.5 · abi3', ctypes:'0.1.5 · ctypes', wide:'Rust · wide',
          imageproc:'Rust · imageproc', Scalar:'Framegate · scalar'
        }[name] || name
        for (const value of [label,m.median_ms.toFixed(precise?4:3),m.p95_ms.toFixed(precise?4:3),m.fps.toFixed(1),(m.scratch_bytes/1048576).toFixed(2)]) {
          tr.insertCell().textContent=value
        }
        tr.style.setProperty('--value',100*m.median_ms/longest+'%')
      }
    }
    table($('data'),selected)
    $('other-run').hidden = !narrow
    if (narrow) {
      $('other-title').textContent = 'All competitors · separate '+(row.allFocused?'1,200':'30')+'-sample run'
      table($('other-data'),full)
    } else {
      $('other-data').replaceChildren()
    }
    const source = narrow ? full : selected
    const ratios = [['OpenCV','OpenCV'],['NumPy','NumPy'],['wide','Rust wide'],['imageproc','Rust imageproc']]
      .map(([key,label]) => label+' '+(source[key].median_ms/source.Framegate.median_ms).toFixed(2)+'×')
    $('comparison-summary').textContent = (narrow ? 'Seven-workflow table below. ' : '') +
      'Median time ÷ Framegate 0.1.5 time · '+ratios.join(' · ')+'. Below 1× favors the other workflow.'
  }
  for(const id of ['resolution','channels','scene','trial']) $(id).onchange=render
  render()
}
benchmarks().catch(()=>{$('data').textContent='Results unavailable. See raw data below.'})

async function demo(){
  const open=await createFramegate()
  const canvas=$('view'), g=canvas.getContext('2d',{willReadFrequently:true})
  const video=$('source'), W=canvas.width,H=canvas.height
  const note=$('note').textContent
  let stream, mode='sample', paused=false, last=0, clock=.3, url, active=true, started=false
  let camera, epoch=0
  function configure() {
    stream?.close()
    stream=open(W,H,{roi:$('roi').checked ? [160,90,320,180] : [0,0,W,H],
                     tile:$('tiles').checked ? [32,30] : null})
    started=false
    for (const id of ['box','count','time']) $(id).textContent='—'
  }
  configure()
  function sample(){
    g.fillStyle='#121114';g.fillRect(0,0,W,H)
    g.fillStyle='#313035'
    for(let i=0;i<W;i+=16)for(let j=0;j<H;j+=16)g.fillRect(i,j,1.5,1.5)
    sculpture(g,clock,320+165*Math.sin(clock),180+45*Math.cos(clock*1.7),.83,2)
  }
  function draw(){
    if(mode==='sample')sample()
    else if(video.readyState>=2){
      g.fillStyle='#000';g.fillRect(0,0,W,H)
      const scale=Math.min(W/video.videoWidth,H/video.videoHeight)
      const w=video.videoWidth*scale,h=video.videoHeight*scale
      g.drawImage(video,(W-w)/2,(H-h)/2,w,h)
    } else return
    const input=g.getImageData(0,0,W,H).data
    const start=performance.now()
    const r=stream.push(input,+$('threshold').value)
    const elapsed=performance.now()-start
    $('status').textContent=(paused?'Paused':'Live')+' / Blood WASM'
    if($('roi').checked) {
      g.strokeStyle='#e6e5ec';g.lineWidth=1;g.setLineDash([6,6])
      g.strokeRect(160,90,320,180);g.setLineDash([])
    }
    if(!r)return
    started=true
    $('time').textContent=elapsed<.01 ? '<0.01 ms' : elapsed.toFixed(2)+' ms'
    $('count').textContent=r.count.toLocaleString('en-US')
    $('box').textContent=r.rect.join(' ')
    if(r.tiles){
      for(let i=0;i<r.tiles.length;i+=5){
        const n=Number(r.tiles[i])
        if(n===0)continue
        const x=i/5%r.columns*32+($('roi').checked?160:0)
        const y=Math.floor(i/5/r.columns)*30+($('roi').checked?90:0)
        g.fillStyle='rgba(255,51,65,'+(.075+.4*n/960)+')'
        g.fillRect(x,y,31,29)
      }
    }
    if(r.count){
      g.strokeStyle='#ff3741';g.lineWidth=2;g.strokeRect(...r.rect)
      const [x,y,w,h]=r.rect
      g.fillStyle='#fff'
      for(const u of [x,x+w])for(const v of [y,y+h])g.fillRect(u-2,v-2,5,5)
    }
  }
  function play(on){
    paused=!on
    $('pause').textContent=paused?'Resume':'Pause'
    $('status').textContent=(paused?'Paused':'Live')+' / Blood WASM'
    for(const id of ['tiles','roi','threshold']) $(id).disabled=paused
    if(mode!=='sample'){
      if(paused)video.pause()
      else video.play().catch(()=>{$('note').textContent='Could not play this source. Try an MP4 or WebM video.'})
    }
  }
  function stopSource(){
    camera?.getTracks().forEach(t=>t.stop())
    camera=null
    video.pause()
    video.srcObject=null
    video.removeAttribute('src')
    if(url)URL.revokeObjectURL(url)
    url=null
  }
  function select(next){
    mode=next
    for(const id of ['cam','sample','local'])$(id).setAttribute('aria-pressed',String(id===mode))
    configure()
    play(true)
  }
  async function switchTo(next,file) {
    const ticket=++epoch
    stopSource()
    $('note').textContent=note
    if(next==='cam'){
      try{
        const media=await navigator.mediaDevices.getUserMedia({video:true,audio:false})
        if(ticket!==epoch){media.getTracks().forEach(t=>t.stop());return}
        camera=media
        video.srcObject=media
        $('note').textContent='Camera on. Choose Sample to turn it off. Frames stay on this device.'
      } catch {
        if(ticket!==epoch)return
        $('note').textContent='Camera unavailable. The sample is running instead.'
        next='sample'
      }
    } else if(next==='local'){
      url=URL.createObjectURL(file)
      video.src=url
    }
    select(next)
  }
  $('pause').onclick=()=>play(paused)
  $('cam').onclick=()=>switchTo('cam')
  $('sample').onclick=()=>switchTo('sample')
  $('local').onclick=()=>$('file').click()
  $('file').onchange=()=>{
    const f=$('file').files[0]
    if(f)switchTo('local',f)
    $('file').value=''
  }
  $('threshold').oninput=()=>{$('level').textContent=$('threshold').value}
  $('roi').onchange=$('tiles').onchange=configure
  video.onerror=()=>{if(mode==='local'){$('note').textContent='Unsupported video. Try MP4 or WebM.'}}
  window.addEventListener('pagehide',()=>{epoch++;stopSource();select('sample')})
  new IntersectionObserver(([entry])=>{active=entry.isIntersecting}).observe(canvas)
  function tick(ms){
    if(active && !paused && ms-last>48){
      clock+=.045;last=ms;draw()
      if(reduced && started && mode==='sample' && clock<.45) {clock=.5;play(false)}
    }
    requestAnimationFrame(tick)
  }
  tick(0)
}
demo().catch(err=>{$('status').textContent='WebAssembly unavailable';$('note').textContent=err.message})
