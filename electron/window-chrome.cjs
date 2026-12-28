const palettes={black:{color:'#0b0b0c',symbolColor:'#f4f4f5',page:'#050505'},white:{color:'#fafafa',symbolColor:'#161619',page:'#f3f3f4'}};
function windowChromeOptions(platform){return platform==='win32'?{titleBarStyle:'hidden',titleBarOverlay:{color:palettes.black.color,symbolColor:palettes.black.symbolColor,height:34}}:{}}
function applyWindowTheme(window,theme){
 if(typeof theme!=='string'||!Object.hasOwn(palettes,theme))throw Error('Неизвестная тема окна.');
 const {color,symbolColor,page}=palettes[theme];window.setTitleBarOverlay({color,symbolColor,height:34});window.setBackgroundColor(page);
}
module.exports={windowChromeOptions,applyWindowTheme};
