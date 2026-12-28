const path=require('node:path').win32;
const {randomUUID}=require('node:crypto');
const {games}=require('../shared/optimization.json');

const isCustomGame=id=>typeof id==='string'&&/^custom-[a-f0-9]{32}$/.test(id);
const executable=location=>typeof location==='string'&&/^[a-z]:[\\/]/i.test(location)
  &&path.extname(location).toLowerCase()==='.exe'
  &&!/[<>:"|?*\x00-\x1f]/.test(location.slice(2))
  &&!location.split(/[\\/]/).some(part=>part==='.'||part==='..');
const fileKey=file=>path.normalize(file).toLowerCase();
function acceptsGame(id,location){
  return executable(location)&&(isCustomGame(id)||games.some(game=>game.id===id&&id!=='none'));
}
function customGame(location,id='custom-'+randomUUID().replaceAll('-','')){
  if(!isCustomGame(id)||!executable(location))throw Error('Выберите локальный EXE-файл игры.');
  return {id,name:path.basename(location).replace(/\.exe$/i,''),gamePath:location};
}

// Identity comes from a native file picker or the protected journal. The renderer
// can only refer back to the ID, never supply a path for an elevated operation.
function selectGame(location,savedGames=[]){
  if(!executable(location))throw Error('Выберите локальный EXE-файл игры.');
  const saved=savedGames.find(row=>acceptsGame(row.id,row.gamePath)&&fileKey(row.gamePath)===fileKey(location));
  if(saved){
    const game=games.find(game=>game.id===saved.id);
    return {id:saved.id,name:game?.name||path.parse(saved.gamePath).name,gamePath:saved.gamePath,existing:true};
  }
  const exe=path.basename(location).toLowerCase();
  const match=games.find(game=>game.id!=='none'&&game.executables.includes(exe));
  if(match&&!savedGames.some(row=>row.id===match.id))return {id:match.id,name:match.name,gamePath:location};
  return customGame(location);
}
module.exports={isCustomGame,acceptsGame,customGame,selectGame,fileKey};
