import {createFramegate} from '../framegate.mjs'
async function load(url){
  const response=await fetch(url)
  if(!response.ok)throw Error('Cannot load the library')
  return response.arrayBuffer()
}

export async function execute(input,read=load){
  const bytes=await read(new URL('../framegate.wasm',import.meta.url))
  const api=await createFramegate(bytes)
  function example(moved){
    const width=320,height=180,data=new Uint8ClampedArray(width*height*4)
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const on=x>=(moved?150:90)&&x<(moved?220:160)&&y>=55&&y<125
      data.set(on?[255,89,43,255]:[30,19,26,255],(y*width+x)*4)
    }
    return {width,height,data}
  }
  if(Boolean(input.before)!==Boolean(input.after))throw Error('Choose both images.')
  const a=input.before||example(false),b=input.after||example(true)
  if(a.width!==b.width||a.height!==b.height)throw Error('The images must have equal dimensions.')
  const session=api(a.width,a.height,{channels:4,tile:[64,64]})
  try{
    const {count,rect,tiles,columns}=session.compare(a.data,b.data,input.cutoff)
    const rows=[]
    for(let i=0;i<tiles.length;i+=5)if(tiles[i]){
      const id=i/5
      rows.push({tileX:id%columns,tileY:Math.floor(id/columns),pixels:Number(tiles[i])})
    }
    rows.sort((a,b)=>b.pixels-a.pixels)
    return {stats:{Pixels:count,'Area changed':(100*count/(a.width*a.height)).toFixed(2)+'%',Tiles:rows.length},
      rows,report:{count,rect,tiles:rows,threshold:input.cutoff,width:a.width,height:a.height},
      picture:{width:b.width,height:b.height,rgba:b.data,rect},
      message:(input.before?'':'Sample images. ')+(count?'Bounds [x, y, width, height] = '+rect.join(', ')+'. Tiles are 64 × 64 pixels.':'No pixels exceeded the threshold.')}
  }finally{session.close()}
}
