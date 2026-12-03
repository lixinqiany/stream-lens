import {resolveYoutube,youtubeId,type YoutubePlayerReply} from '../../core/sites/youtube';

// Chrome serializes this function into the page, so it must be self-contained.
async function readPlayerResponse(videoId:string,requestBody?:string) {
  if(location.protocol!=='https:'||!['youtube.com','www.youtube.com','m.youtube.com','music.youtube.com'].includes(location.hostname))return;
  const currentId=location.pathname==='/watch'
    ? new URLSearchParams(location.search).get('v')
    : location.pathname.match(/^\/(?:shorts|embed)\/([^/]+)(?:\/|$)/)?.[1];
  if(currentId!==videoId)return;
  const page=window as Window & {ytcfg?:{get?:(name:string)=>unknown};ytInitialPlayerResponse?:unknown};

  if(requestBody){
    if(location.origin!=='https://www.youtube.com')return;
    const key=page.ytcfg?.get?.('INNERTUBE_API_KEY');
    if(typeof key!=='string'||!/^[A-Za-z0-9_-]{1,120}$/.test(key))return;
    const response=await fetch('/youtubei/v1/player?key='+key,{
      method:'POST',headers:{'Content-Type':'application/json'},body:requestBody,
      credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(8_000),
    });
    if(!response.ok)return {status:response.status};
    if(Number(response.headers.get('content-length'))>5_000_000)return;
    const raw=await response.text();
    if(raw.length>5_000_000)return;
    return {status:response.status,player:JSON.parse(raw)} satisfies YoutubePlayerReply;
  }

  function sabrSession(response:any) {
    const raw=response.streamingData?.serverAbrStreamingUrl;
    const initial=page.ytInitialPlayerResponse as typeof response;
    const configFrom=(data:any)=>data?.playerConfig?.mediaCommonConfig?.mediaUstreamerRequestConfig?.videoPlaybackUstreamerConfig;
    const config=configFrom(response)??(initial?.playabilityStatus?.status==='OK'&&initial.videoDetails?.videoId===videoId?configFrom(initial):undefined);
    if(typeof raw!=='string'||typeof config!=='string'||typeof performance==='undefined')return;
    const mediaId=new URL(raw).searchParams.get('id');
    if(!mediaId)return;
    const matches=performance.getEntriesByType('resource').slice(-400);
    for(let i=matches.length-1;i>=0;i--){
      const {name,responseStatus}=matches[i] as PerformanceResourceTiming;
      if(responseStatus&&responseStatus!==200)continue;
      if(!name.includes('/videoplayback?'))continue;
      const url=new URL(name);
      if(url.protocol!=='https:'||!/(^|\.)googlevideo\.com$/.test(url.hostname)||url.pathname!=='/videoplayback'||url.searchParams.get('sabr')!=='1'||url.searchParams.get('id')!==mediaId)continue;
      const clientName=Number(page.ytcfg?.get?.('INNERTUBE_CONTEXT_CLIENT_NAME'))||1;
      return {mediaUrl:url.href,config,clientName,clientVersion:page.ytcfg?.get?.('INNERTUBE_CLIENT_VERSION')};
    }
  }

  function playbackData(response:any,fromPlayer=false) {
    const status=response?.playabilityStatus?.status;
    const details=response?.videoDetails;
    if(typeof status!=='string'||(details?.videoId!==videoId&&!(fromPlayer&&!details?.videoId&&status!=='OK')))return;
    const streams=response.streamingData;
    return {
      playabilityStatus:{status},
      videoDetails:{videoId:details?.videoId,lengthSeconds:details?.lengthSeconds,isLive:details?.isLive,isLiveNow:details?.isLiveNow},
      microformat:{playerMicroformatRenderer:{liveBroadcastDetails:{isLiveNow:response.microformat?.playerMicroformatRenderer?.liveBroadcastDetails?.isLiveNow}}},
      streamingData:{adaptiveFormats:Array.isArray(streams?.adaptiveFormats)?streams.adaptiveFormats.slice(0,200):undefined,drmFamilies:streams?.drmFamilies,licenseInfos:streams?.licenseInfos,serverAbrStreamingUrl:streams?.serverAbrStreamingUrl},
      sabrSession:status==='OK'?sabrSession(response):undefined,
    };
  }

  let current:ReturnType<typeof playbackData>;
  for(const player of document.querySelectorAll<Element & {getPlayerResponse?:()=>unknown}>('#movie_player,#shorts-player')){
    if(player.classList.contains('ad-showing')||player.classList.contains('ad-interrupting'))continue;
    try{
      current=playbackData(player.getPlayerResponse?.(),true);
      if(current)break;
    }catch{
      // The player can be replaced during navigation while the page's initial response is still available.
    }
  }
  const initial=playbackData(page.ytInitialPlayerResponse);
  if(!current)return initial?[initial]:[];
  return initial?.playabilityStatus.status==='OK'?[current,initial]:[current];
}

export async function resolveYoutubeInTab(pageUrl:string,tabId?:number){
  const videoId=youtubeId(pageUrl);
  if(videoId&&tabId===undefined){
    const tabs=await chrome.tabs.query({url:['https://*.youtube.com/*']}).catch(()=>[]);
    const matches=tabs.filter(tab=>!tab.discarded&&tab.id!==undefined&&tab.url&&youtubeId(tab.url)===videoId);
    tabId=(matches.find(tab=>tab.active)||matches[0])?.id;
  }
  if(!videoId||tabId===undefined)return resolveYoutube(pageUrl);

  const target={tabId};
  const results=await chrome.scripting.executeScript({target,world:'MAIN',func:readPlayerResponse,args:[videoId]}).catch(()=>[]);
  const responses:unknown=results[0]?.result;
  return resolveYoutube(pageUrl,Array.isArray(responses)?responses:undefined,async body=>{
    const replies=await chrome.scripting.executeScript({target,world:'MAIN',func:readPlayerResponse,args:[videoId,body]}).catch(()=>[]);
    const reply=replies[0]?.result;
    return reply&&'status' in reply?reply:undefined;
  });
}
