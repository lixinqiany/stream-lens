import {buildSabrFormat} from 'googlevideo/utils';
import type {SabrFormat,FormatStream} from 'googlevideo/shared-types';
import type {Variant} from '../model';

export type SabrSource={videoId:string;config:string;clientName:number;clientVersion:string;video:SabrFormat;audio:SabrFormat;durationMs:number};

export function sabrMediaUrl(input:unknown,requireSabr=true) {
  if(typeof input!=='string'||input.length>16000)return;
  let url:URL;
  try{url=new URL(input);}catch{return;}
  if(url.protocol!=='https:'||url.username||url.password||url.port||!/(^|\.)googlevideo\.com$/.test(url.hostname)||url.pathname!=='/videoplayback'||requireSabr&&url.searchParams.get('sabr')!=='1')return;
  return url;
}

type PlayerFormat=FormatStream & {drmFamilies?:unknown[];audioTrack?:{audioIsDefault?:boolean}};
const isVideo=(f:PlayerFormat)=>/^video\/mp4;.*\bavc1\./i.test(f.mimeType||'')&&!!f.qualityLabel&&Number.isFinite(f.height);
const isAudio=(f:PlayerFormat)=>/^audio\/mp4;.*\bmp4a\.40\.2\b/i.test(f.mimeType||'')&&!!f.audioQuality;

export function sabrVariants(player:any,id:string):{variants:Variant[];duration:number}|undefined {
  const data=player.streamingData,session=player.sabrSession;
  const raw=sabrMediaUrl(data?.serverAbrStreamingUrl,false),media=sabrMediaUrl(session?.mediaUrl);
  const mediaId=raw?.searchParams.get('id');
  if(!media||!mediaId||mediaId!==media.searchParams.get('id'))return;
  const expires=Number(media.searchParams.get('expire'));
  if(!expires||expires*1000<=Date.now())return;
  const config=session.config,clientName=session.clientName,clientVersion=media.searchParams.get('cver')||session.clientVersion;
  const duration=Number(player.videoDetails.lengthSeconds);
  if(typeof config!=='string'||!config||config.length>128_000||!/^[-_+/=a-zA-Z0-9]+$/.test(config)||!Number.isSafeInteger(clientName)||clientName<1||clientName>1000||typeof clientVersion!=='string'||!/^\d+(?:\.\d+){1,4}$/.test(clientVersion)||!Number.isFinite(duration)||duration<=0||data.licenseInfos?.length)return;
  if(!Array.isArray(data.adaptiveFormats))return;
  const formats:PlayerFormat[]=data.adaptiveFormats.filter((f:PlayerFormat)=>f&&Number.isSafeInteger(f.itag)&&!f.drmFamilies?.length);
  const audio=formats.filter(isAudio).sort((a,b)=>Number(!!b.audioTrack?.audioIsDefault)-Number(!!a.audioTrack?.audioIsDefault)||(b.bitrate||0)-(a.bitrate||0))[0];
  if(!audio)return;
  const base={videoId:id,config,clientName,clientVersion,audio:buildSabrFormat(audio),durationMs:Math.round(duration*1000)};
  const variants:Variant[]=[];
  const seen=new Set<string>();
  for(const format of formats.filter(isVideo).sort((a,b)=>b.height!-a.height!||(b.fps||0)-(a.fps||0)||(b.bitrate||0)-(a.bitrate||0))){
    const label=`${format.height}p${(format.fps||0)>30?` ${format.fps}fps`:''}`;
    if(seen.has(label))continue;
    const video=buildSabrFormat(format);
    seen.add(label);
    variants.push({id:`yt-sabr-${video.itag}`,url:media.href,label,height:format.height,bandwidth:format.bitrate,sabr:{...base,video}});
  }
  return variants.length?{variants,duration}:undefined;
}
