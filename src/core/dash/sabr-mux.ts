import {t} from '../../i18n';
import {boxes,mergeDashInit,patchDashFragment} from './mp4';

type TrackReader=ReadableStreamDefaultReader<ArrayBufferView<ArrayBufferLike>>;
const bytes=(view:ArrayBufferView<ArrayBufferLike>)=>new Uint8Array(view.buffer,view.byteOffset,view.byteLength);

function fragmentDurations(data:Uint8Array<ArrayBuffer>) {
  const view=new DataView(data.buffer,data.byteOffset),moov=boxes(data).find(box=>box.type==='moov')!;
  const children=boxes(data,moov.start+moov.header,moov.start+moov.size);
  function clearDuration(box:ReturnType<typeof boxes>[number],offset:number) {
    const start=box.start+box.header;
    if(data[start]===1)view.setBigUint64(start+offset+8,0n);else view.setUint32(start+offset,0);
  }
  clearDuration(children.find(box=>box.type==='mvhd')!,16);
  for(const track of children.filter(box=>box.type==='trak')){
    const contents=boxes(data,track.start+track.header,track.start+track.size);
    const header=contents.find(box=>box.type==='tkhd')!,mdia=contents.find(box=>box.type==='mdia')!;
    const media=boxes(data,mdia.start+mdia.header,mdia.start+mdia.size).find(box=>box.type==='mdhd')!;
    clearDuration(header,20);clearDuration(media,16);
  }
  return data;
}

function timescale(data:Uint8Array) {
  let start=0,end=data.byteLength;
  for(const name of ['moov','trak','mdia','mdhd']){
    const box=boxes(data,start,end).find(b=>b.type===name);
    if(!box)throw new Error(t('track_media_information_is_missing'));
    start=box.start+box.header;end=box.start+box.size;
  }
  const offset=start+(data[start]===1?20:12);
  const scale=offset+4<=end?new DataView(data.buffer,data.byteOffset).getUint32(offset):0;
  if(!scale)throw new Error(t('invalid_dash_timescale'));
  return scale;
}

async function* fragments(reader:TrackReader,scale:number) {
  for(;;){
    const next=await reader.read();if(next.done)return;
    const data=bytes(next.value),top=boxes(data),view=new DataView(data.buffer,data.byteOffset);
    for(let i=0;i<top.length;i++){
      const box=top[i];if(box.type!=='moof')continue;
      const mdat=top[i+1],traf=boxes(data,box.start+box.header,box.start+box.size).find(b=>b.type==='traf');
      const tfdt=traf&&boxes(data,traf.start+traf.header,traf.start+traf.size).find(b=>b.type==='tfdt');
      if(mdat?.type!=='mdat'||!tfdt)throw new Error(t('dash_fragment_contains_no_media_data'));
      const base=tfdt.start+tfdt.header;
      const ticks=data[base]===1?Number(view.getBigUint64(base+4)):view.getUint32(base+4);
      if(!Number.isSafeInteger(ticks))throw new Error(t('invalid_dash_timescale'));
      yield {timeMs:Math.round(ticks*1000/scale),data:data.slice(box.start,mdat.start+mdat.size)};
    }
  }
}

export async function* muxSabr(video:TrackReader,audio:TrackReader) {
  const [videoInit,audioInit]=await Promise.all([video.read(),audio.read()]);
  if(videoInit.done||audioInit.done)throw new Error(t('track_initialization_data_is_missing'));
  const v=bytes(videoInit.value),a=bytes(audioInit.value),init=mergeDashInit(v,a);
  // The media length comes from the fragments. Some players otherwise count the source headers twice.
  yield {data:fragmentDurations(init.data),timeMs:0};
  const tracks=[fragments(video,timescale(v)),fragments(audio,timescale(a))];
  const ids=[init.videoId,init.audioId];
  const next=await Promise.all(tracks.map(track=>track.next()));
  if(next.some(item=>item.done))throw new Error(t('video_or_audio_track_is_missing'));
  let sequence=1;
  while(!next[0].done||!next[1].done){
    const index=next[1].done||!next[0].done&&next[0].value.timeMs<=next[1].value.timeMs?0:1;
    const item=next[index];
    if(item.done)break;
    yield {timeMs:item.value.timeMs,data:patchDashFragment(item.value.data,ids[index],sequence++)};
    next[index]=await tracks[index].next();
  }
}
