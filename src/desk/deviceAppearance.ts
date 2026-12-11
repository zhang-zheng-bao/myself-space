import wallpaperImage from './assets/coastal-twilight.jpg?inline';

export type HomeDevice = 'laptop' | 'tablet' | 'phone';
export type HomeApp = { id: string; label: string; x: number; y: number; size: number };
export const homeSize = { laptop: [1024, 640], tablet: [1024, 720], phone: [400, 860] } as const;
export const homeApps: Record<HomeDevice, HomeApp[]> = {
  laptop: ['about:关于我','experience:经历','plan:规划','works:作品','resume:简历'].map((v,i) => ({id:v.split(':')[0],label:v.split(':')[1],x:344+i*70,y:552,size:52})),
  tablet: ['photos:相册','videos:视频','works:作品','posts:图文','slides:演示'].map((v,i) => ({id:v.split(':')[0],label:v.split(':')[1],x:112+i*170,y:300,size:76})),
  phone: [{id:'wechat',label:'微信',x:84,y:728,size:64},{id:'music',label:'音乐',x:252,y:728,size:64}],
};
export const laptopDesktopApps = homeApps.laptop.map((app, index) => ({
  ...app, x: 30, y: 52 + index * 89, size: 50,
}));
export const wallpaperUrl = wallpaperImage;
const uri = (svg: string) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
// Embed the bitmap so SVG images also render it in Three.js canvas textures.
function wallpaper(device: HomeDevice) {
 const [w,h] = homeSize[device];
 return `<image href="${wallpaperImage}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice"/>`;
}
const iconColors: Record<string,string[]> = {about:['#89d9ff','#1567eb'],experience:['#ffbc71','#ed693a'],plan:['#8ae2d4','#199e8e'],works:['#a69aff','#5842bc'],resume:['#90bfff','#477cd8'],photos:['#35c9ae','#137f85'],videos:['#fe85a6','#e63464'],posts:['#83e0ae','#22a767'],slides:['#81c9ff','#4274d6'],wechat:['#64ec80','#08b94f'],music:['#ff718e','#ee2655']};
// TDesign Icons 0.4.7. Inline the glyphs so Three.js can rasterize each screen offline.
const glyphs = import.meta.glob<string>('./assets/tdesign/*.svg', {
  eager: true, query: '?raw', import: 'default',
});
function iconMarkup(id:string,x:number,y:number,size:number) {
 const c=iconColors[id]||iconColors.works;
 const gradient = `icon-${id}-${x}-${y}`;
 return `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="0 0 100 100"><defs><linearGradient id="${gradient}" x1="0%" y1="0%" x2="28%" y2="100%"><stop stop-color="${c[0]}"/><stop offset="1" stop-color="${c[1]}"/></linearGradient></defs><rect x="2" y="2" width="96" height="96" rx="23" fill="url(#${gradient})" stroke="#ffffff" stroke-opacity=".35"/>${glyphs[`./assets/tdesign/${id}.svg`]}</svg>`;
}
export const appIconUrl = (id:string) => uri(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">${iconMarkup(id,0,0,100)}</svg>`);
export function homeScreenUrl(device:HomeDevice, time=new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})) {
 const [w,h]=homeSize[device];
 const text=(x:number,y:number,value:string,size=16,extra='')=>`<text x="${x}" y="${y}" font-size="${size}" ${extra}>${value}</text>`;
 let ui='';
 if(device==='laptop') {
  ui = `<rect width="1024" height="28" fill="#182335" fill-opacity=".38"/>
    <g transform="translate(19 5) scale(.8)">
      <path d="M12 5C12 2.7 14.3.6 16.6.3c.2 2.5-1.9 4.9-4.6 4.7Zm6.7 2.5c-3.5 2.1-3 6.7.6 8.1-.8 2.1-2.6 5.8-4.7 5.8-1.2 0-1.8-.8-3.3-.8s-2.3.8-3.5.8c-2.5 0-5.8-5.7-5.8-10C2 7.8 4.3 5.2 7.4 5.2c1.6 0 2.8.9 4 .9 1.4 0 2.5-1 4.2-1 1.3 0 2.5.6 3.1 2.4Z"/>
    </g>
    ${text(45,20,'访达　 文件　 编辑　 显示　 前往　 窗口　 帮助',13)}
    <g transform="translate(879 7)" fill="none" stroke="white" stroke-width="1.5" stroke-linecap="round">
      <circle cx="5" cy="5" r="4"/><path d="m8 8 4 4"/>
      <rect x="26" y="2" width="17" height="9" rx="2"/><rect x="28" y="4" width="12" height="5" rx="1" fill="white" stroke="none"/><path d="M45 5v3"/>
      <path d="M60 4q7-6 14 0m-11 3q4-3.5 8 0m-6 3q2-1.8 4 0"/><circle cx="67" cy="12" r="1" fill="white" stroke="none"/>
    </g>
    ${text(1004,20,time,12,'text-anchor="end"')}
    <rect x="324" y="540" width="376" height="76" rx="19" fill="#fff" fill-opacity=".23" stroke="#fff" stroke-opacity=".3"/>`;
  laptopDesktopApps.forEach(a=>{ui+=iconMarkup(a.id,a.x,a.y,a.size)+text(a.x+a.size/2,a.y+a.size+17,a.label,14,'text-anchor="middle"');});
 } else {
  ui=text(26,32,time,15)+text(w-26,32,device==='phone'?'5G · 86%':'Wi-Fi · 86%',14,'text-anchor="end"');
  ui+=text(device==='phone'?200:76,device==='phone'?190:170,time,device==='phone'?80:86,device==='phone'?'text-anchor="middle" font-weight="200"':'font-weight="200"');
  if(device==='phone') ui+='<rect x="159" y="9" width="82" height="22" rx="12" fill="#080910"/><rect x="24" y="256" width="352" height="94" rx="24" fill="#fff" fill-opacity=".8"/>'+iconMarkup('wechat',40,277,44)+text(98,292,'微信',17,'fill="#1d2632" font-weight="600"')+text(98,321,'聊天与视频通话',16,'fill="#515865"')+'<rect x="28" y="710" width="344" height="119" rx="32" fill="#fff" fill-opacity=".18"/>';
  else ui+=text(80,212,'点开一个应用看看',21,'opacity=".8"');
  ui+='<rect x="'+(w/2-65)+'" y="'+(h-18)+'" width="130" height="5" rx="3" fill="#fff" fill-opacity=".8"/>';
 }
 homeApps[device].forEach(a=>{ui+=iconMarkup(a.id,a.x,a.y,a.size)+(device==='laptop'?`<circle cx="${a.x+a.size/2}" cy="609" r="2" fill="#eef2fa"/>`:device==='phone'?'':text(a.x+a.size/2,a.y+a.size+21,a.label,16,'text-anchor="middle"'));});
 return uri(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice">${wallpaper(device)}</svg><g fill="white" font-family="Segoe UI,Microsoft YaHei,sans-serif">${ui}</g></svg>`);
}
