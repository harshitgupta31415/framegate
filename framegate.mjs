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
      // Only packed, unmodified gray sessions can omit rectangle tracking.
      pushCount: channels===1 && stride===width && w===width && h===height &&
        !tile && !scalar && typeof e.fg_count_gray==='function' ? function(frame,threshold=0){
          validate(frame,threshold)
          upload(frame,next)
          const count=ready ? e.fg_count_gray(prev,size,next,size,threshold) : null
          if(count!==null && count<0)throw Error('Invalid packed frame')
          ;[prev,next]=[next,prev]
          ready=true
          return count
        } : undefined,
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
  const session=open(width,height,{channels})
  let frame
  let used=0,index=0,current=null,quiet=0
  try{
    for await(const bytes of chunks){
      if(!(bytes instanceof Uint8Array))throw TypeError('Expected byte chunks')
      let i=0
      while(i<bytes.length){
        let image
        if(used===0 && bytes.length-i>=size){
          image=bytes.subarray(i,i+size)
          i+=size
        }else{
          frame??=new Uint8Array(size)
          const length=Math.min(bytes.length-i,size-used)
          frame.set(bytes.subarray(i,i+length),used)
          i+=length
          used+=length
          if(used!==size)continue
          used=0
          image=frame
        }
        const count=session.pushCount ? session.pushCount(image,threshold) : session.push(image,threshold)?.count
        const here=index++
        if(count==null)continue
        if(count>=minimum){
          quiet=0
          if(!current)current={start:here,end:here,hits:0,peak:0,peakFrame:here}
          current.hits++
          current.end=here+1
          if(count>current.peak){
            current.peak=count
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

// Summaries are attributed to the timestamp of the newer frame.
export async function* zoneWindows(open,frames,width,height,zones,
    {interval,origin=0,channels=1,maxGap=Infinity,maxBytes=134217728}={}){
  if(!Number.isSafeInteger(interval)||interval<1||!Number.isSafeInteger(origin)||
     !(maxGap===Infinity||Number.isSafeInteger(maxGap)&&maxGap>0))throw RangeError('Invalid window settings')
  const create=()=>watchZones(open,width,height,zones,{channels,maxBytes})
  let monitor=create(),last=null,window=null
  const ids=zones.map(z=>z.id)
  try{
    for await(const {frame,time} of frames){
      if(!Number.isSafeInteger(time-origin)||(last!==null&&time<=last))throw RangeError('Invalid timestamp')
      const start=origin+Math.floor((time-origin)/interval)*interval
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(start+interval))throw RangeError('Window overflow')
      if(window&&window.start!==start){
        yield window
        window=null
      }
      if(!window)window={start,end:start+interval,frames:0,comparisons:0,gaps:0,
        zones:ids.map(id=>({id,active:0,total:0,peak:0,peakTime:null}))}
      if(last!==null&&time-last>maxGap){
        monitor.close();monitor=create();window.gaps++
      }
      const {results}=monitor.push(frame,time)
      last=time
      window.frames++
      if(results.length)window.comparisons++
      for(const [i,{count,active}] of results.entries()){
        const stat=window.zones[i]
        stat.total+=count
        if(!Number.isSafeInteger(stat.total))throw RangeError('Window total exceeds safe integer range')
        stat.active+=Number(active)
        if(stat.peakTime===null||count>stat.peak){stat.peak=count;stat.peakTime=time}
      }
    }
    if(window)yield window
  }finally{monitor.close()}
}

// Combine adjacent active tiles using their exact native, frame-relative bounds.
export function regions(result,{minimum=1,connectivity=4}={}){
  const {tiles,columns,rows}=result
  if(!(tiles instanceof BigUint64Array)||!Number.isInteger(columns)||!Number.isInteger(rows)||
     columns<1||rows<1||columns*rows>1000000||tiles.length!==5*columns*rows||
     !Number.isSafeInteger(minimum)||minimum<1||![4,8].includes(connectivity))
    throw RangeError('Expected a tiled result and valid region options')
  const seen=new Uint8Array(columns*rows),stack=new Uint32Array(columns*rows),output=[]
  const cutoff=BigInt(minimum)
  function visit(index,used){
    if(seen[index]||tiles[5*index]<cutoff)return used
    seen[index]=1
    stack[used]=index
    return used+1
  }
  for(let seed=0;seed<seen.length;seed++){
    let used=visit(seed,0)
    if(!used)continue
    let x=Infinity,y=Infinity,right=0,bottom=0,count=0,blocks=0
    while(used){
      const i=stack[--used],at=i*5,tx=Number(tiles[at+1]),ty=Number(tiles[at+2])
      x=Math.min(x,tx);y=Math.min(y,ty)
      right=Math.max(right,tx+Number(tiles[at+3]))
      bottom=Math.max(bottom,ty+Number(tiles[at+4]))
      count+=Number(tiles[at]);blocks++
      const col=i%columns,row=Math.floor(i/columns)
      for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
        if((dx===0&&dy===0)||(connectivity===4&&dx&&dy)||
           col+dx<0||row+dy<0||col+dx>=columns||row+dy>=rows)continue
        used=visit(i+dy*columns+dx,used)
      }
    }
    output.push({rect:[x,y,right-x,bottom-y],count,blocks})
  }
  return output
}

// Calibrate minimum changed-pixel counts on a quiet recording. Keep no frames.
export async function calibrateZones(open,frames,width,height,zones,
  {quantile=.99,margin=1,limit=3000,signal,...options}={}){
  if(!Number.isFinite(quantile)||quantile<=0||quantile>1||!Number.isSafeInteger(margin)||margin<1||
     !Number.isSafeInteger(limit)||limit<1||limit>50000)throw RangeError('Invalid calibration options')
  signal?.throwIfAborted()
  const monitor=watchZones(open,width,height,zones,options)
  try{
    const settings=zones.map(({id,roi,threshold=0})=>({id,roi:roi.slice(),threshold}))
    const counts=settings.map(()=>new Uint32Array(limit))
    let comparisons=0
    for await(const {frame,time} of frames){
      signal?.throwIfAborted()
      const {results}=monitor.push(frame,time)
      if(!results.length)continue
      for(const [i,result] of results.entries())counts[i][comparisons]=result.count
      if(++comparisons===limit)break
    }
    signal?.throwIfAborted()
    if(!comparisons)throw RangeError('Calibration needs two or more frames')
    return settings.map((zone,i)=>{
      const sorted=counts[i].subarray(0,comparisons).sort()
      const noise=sorted[Math.ceil(quantile*comparisons)-1]
      const area=zone.roi[2]*zone.roi[3]
      const saturated=margin>area-noise
      return {...zone,comparisons,noise,minimum:saturated?null:noise+margin,saturated}
    })
  }finally{monitor.close()}
}

// Convert confirmed motion into disjoint edit ranges. Keep only one pending clip.
export async function* motionClips(open,chunks,width,height,
    {preRoll=0,postRoll=0,mergeGap=0,signal,...settings}={}){
  if(![preRoll,postRoll,mergeGap].every(v=>Number.isInteger(v)&&v>=0&&v<=2147483647))
    throw RangeError('Use nonnegative frame counts')
  const size=width*height*(settings.channels??1)
  let bytes=0, pending=null
  async function* source(){
    signal?.throwIfAborted()
    for await(const chunk of chunks){
      signal?.throwIfAborted()
      if(!(chunk instanceof Uint8Array))throw TypeError('Expected byte chunks')
      bytes+=chunk.length
      if(!Number.isSafeInteger(bytes)||bytes/size>2147483647)throw RangeError('Frame limit exceeded')
      yield chunk
    }
  }
  for await(const event of motionEvents(open,source(),width,height,settings)){
    signal?.throwIfAborted()
    const start=Math.max(0,event.start-preRoll), end=event.end+postRoll
    if(pending&&start>pending.end+mergeGap){
      yield pending
      pending=null
    }
    if(!pending){
      pending={start,end,events:1,hits:event.hits,peak:event.peak,peakFrame:event.peakFrame}
    }else{
      pending.events++
      pending.end=end
      pending.hits+=event.hits
      if(event.peak>pending.peak){
        pending.peak=event.peak
        pending.peakFrame=event.peakFrame
      }
    }
  }
  signal?.throwIfAborted()
  if(pending){
    pending.end=Math.min(pending.end,bytes/size)
    yield pending
  }
}
