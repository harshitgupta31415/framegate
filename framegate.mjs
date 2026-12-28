// Byte transport and ABI marshalling. Only the Blood module inspects pixels.
export async function createFramegate(source = new URL('./framegate.wasm', import.meta.url)) {
  if (source instanceof URL || typeof source === 'string') {
    const response = await fetch(source)
    if (!response.ok) throw Error('Cannot load Framegate (' + response.status + ')')
    source = await response.arrayBuffer()
  }
  const compiled = await WebAssembly.instantiate(source)
  const e = (compiled.instance ?? compiled).exports
  e.__wasm_call_ctors?.()
  const allocate = n => {
    const p = e.blood_alloc(n, 16) >>> 0
    if (!p) throw RangeError('Insufficient WebAssembly memory')
    return p
  }
  return function open(width, height, {
    channels = 4, stride = width * channels, roi = [0, 0, width, height], tile = null,
    scalar = false
  } = {}) {
    const [x, y, w, h] = roi
    const [tw, th] = tile ?? [0, 0]
    const cfg = [width, height, channels, stride, stride, x, y, w, h, 0, tw, th, +scalar]
    if (cfg.some(v => !Number.isInteger(v) || v < 0 || v > 2147483647) ||
        ![1, 3, 4].includes(channels) || x + w > width || y + h > height ||
        stride < width * channels || (tile !== null && (!tw || !th)) || +scalar > 1)
      throw RangeError('Invalid layout, ROI or tile')
    const nx = tw ? Math.ceil(w / tw) : 0, ny = th ? Math.ceil(h / th) : 0
    const size = width && height ? (height - 1) * stride + width * channels : 0
    const words = 5 * (1 + nx * ny)
    const cap = Math.max(16, Math.ceil(size / 16) * 16)
    const bytes = cap * 2 + 112 + 8 * words
    if (bytes > 0x7fffffff) throw RangeError('Comparison exceeds memory limit')
    const base = allocate(bytes), config = base + cap * 2, out = config + 112
    let prev = base, next = base + cap, ready = false, closed = false
    new BigUint64Array(e.memory.buffer, config, 13).set(cfg.map(BigInt))
    function validate(frame, t) {
      if (closed) throw Error('Closed Framegate session')
      if (!Number.isInteger(t) || t < 0 || t > 255) throw RangeError('Invalid threshold')
      if (!(frame instanceof Uint8Array || frame instanceof Uint8ClampedArray) ||
          frame.byteLength < size) throw RangeError('Expected a complete byte frame')
    }
    function upload(frame, ptr) {
      new Uint8Array(e.memory.buffer, ptr, size).set(frame.subarray(0, size))
    }
    function run(t) {
      new BigUint64Array(e.memory.buffer, config, 13)[9] = BigInt(t)
      const status = e.fg_compare(prev, size, next, size, config, 13, out, words)
      if (status !== 1) throw Error('Framegate status ' + status)
      const values = new BigUint64Array(e.memory.buffer, out, words)
      return {
        count: Number(values[0]), rect: Array.from(values.subarray(1, 5), Number),
        tiles: tile ? values.subarray(5) : null, columns: nx, rows: ny
      }
    }
    return {
      compare(a, b, threshold = 0) {
        validate(a, threshold)
        validate(b, threshold)
        ready = false
        upload(a, prev)
        upload(b, next)
        return run(threshold)
      },
      push(frame, threshold = 0) {
        validate(frame, threshold)
        upload(frame, next)
        const result = ready ? run(threshold) : null
        ;[prev, next] = [next, prev]
        ready = true
        return result
      },
      reset() { ready = false },
      close() {
        if (!closed) e.blood_free(base, bytes)
        closed = true
      }
    }
  }
}

// Consume arbitrary byte boundaries with one reusable Wasm session. Yield
// summaries instead of retaining an unbounded list of per-frame differences.
export async function* motionEvents(open,chunks,width,height,
  {channels=1,threshold=0,minimum=1,startHits=1,endQuiet=1}={}){
  const size=width*height*channels
  if(![width,height,channels,threshold,minimum,startHits,endQuiet].every(Number.isSafeInteger)||
    width<1||height<1||![1,3,4].includes(channels)||size>67108864||minimum<1||
    minimum>width*height||threshold<0||threshold>255||startHits<1||endQuiet<1)
    throw RangeError('Invalid frame or event settings')
  const frame=new Uint8Array(size), session=open(width,height,{channels})
  let used=0,index=0,current=null,quiet=0
  try{
    for await(const bytes of chunks){
      if(!(bytes instanceof Uint8Array))throw TypeError('Expected byte chunks')
      let i=0
      while(i<bytes.length){
        const length=Math.min(bytes.length-i,size-used)
        frame.set(bytes.subarray(i,i+length),used)
        i+=length
        used+=length
        if(used!==size)continue
        used=0
        const result=session.push(frame,threshold)
        const here=index++
        if(!result)continue
        if(result.count>=minimum){
          quiet=0
          if(!current)current={start:here,end:here,hits:0,peak:0,peakFrame:here}
          current.hits++
          current.end=here+1
          if(result.count>current.peak){
            current.peak=result.count
            current.peakFrame=here
          }
        }else if(current){
          if(current.hits<startHits){current=null;quiet=0}
          else if(++quiet>=endQuiet){
            yield current
            current=null
            quiet=0
          }
        }
      }
    }
    if(used)throw RangeError('Truncated final frame')
    if(current&&current.hits>=startHits)yield current
  }finally{session.close()}
}

// Each camera zone owns its own previous frame and Blood comparison context.
export function watchZones(open,width,height,zones,{channels=1,maxBytes=134217728}={}){
  const size=width*height*channels
  if(!Array.isArray(zones)||!zones.length||zones.length>64||![1,3,4].includes(channels)||
    ![width,height,maxBytes].every(x=>Number.isSafeInteger(x)&&x>0)||size*2*zones.length>maxBytes)
    throw RangeError('Invalid layout or frame memory budget')
  const ids=new Set()
  const settings=Array.from(zones,({id,roi,threshold=0,minimum=1})=>{
    if(typeof id!=='string'||!id||ids.has(id)||!Array.isArray(roi)||roi.length!==4||
       !Array.from(roi).every(x=>Number.isInteger(x)&&x>=0)||!roi[2]||!roi[3]||
       roi[0]+roi[2]>width||roi[1]+roi[3]>height||!Number.isInteger(threshold)||
       threshold<0||threshold>255||!Number.isInteger(minimum)||minimum<1||minimum>roi[2]*roi[3])
      throw RangeError('Invalid zone')
    ids.add(id)
    return {id,roi:roi.slice(),threshold,minimum}
  })
  let sessions=[],closed=false,last=null
  function close(){
    for(const session of sessions)session.close()
    sessions=[];closed=true
  }
  try{
    for(const {roi} of settings)sessions.push(open(width,height,{channels,roi}))
  }catch(error){close();throw error}
  function push(frame,time){
    if(closed)throw Error('Monitor closed')
    if(!(frame instanceof Uint8Array)||frame.length!==size||!Number.isSafeInteger(time)||
       (last!==null&&time<=last))throw RangeError('Expected a complete frame and increasing timestamp')
    const previous=last
    const results=[]
    try{
      for(const [i,{id,threshold,minimum}] of settings.entries()){
        const r=sessions[i].push(frame,threshold)
        if(r)results.push({id,count:r.count,rect:r.rect,active:r.count>=minimum})
      }
    }catch(error){close();throw error}
    last=time
    return {time,previous,results}
  }
  return {push,close}
}

// Distinct entry and release streaks per region. No event list is retained.
export async function* zoneEvents(open,frames,width,height,zones,
  {channels=1,startHits=2,endQuiet=2,maxGap=Infinity,maxBytes=134217728}={}){
  if(![startHits,endQuiet].every(v=>Number.isSafeInteger(v)&&v>0)||
    !(maxGap===Infinity||Number.isSafeInteger(maxGap)&&maxGap>0))
    throw RangeError('Invalid streak or gap limits')
  const create=()=>watchZones(open,width,height,zones,{channels,maxBytes})
  let monitor=create(),last=null
  const states=new Map()
  function* flush(reason){
    for(const state of states.values()){
      if(state.hits>=startHits)yield {...state,reason}
    }
    states.clear()
  }
  try{
    for await(const {time,frame} of frames){
      if(!Number.isSafeInteger(time)||(last!==null&&time<=last))throw RangeError('Expected increasing integer times')
      if(last!==null&&time-last>maxGap){
        yield* flush('gap')
        monitor.close()
        monitor=create()
      }
      const batch=monitor.push(frame,time)
      last=time
      for(const {id,count,active,rect} of batch.results){
        let state=states.get(id)
        if(active){
          if(!state){
            state={id,start:time,lastHit:time,hits:0,peak:0,peakTime:time,rect:null,quiet:0}
            states.set(id,state)
          }
          state.hits++
          state.lastHit=time
          state.quiet=0
          if(count>state.peak){state.peak=count;state.peakTime=time;state.rect=rect}
        }else if(state){
          if(state.hits<startHits)states.delete(id)
          else if(++state.quiet>=endQuiet){
            states.delete(id)
            yield {...state,reason:'quiet'}
          }
        }
      }
    }
    yield* flush('end')
  }finally{monitor.close()}
}
