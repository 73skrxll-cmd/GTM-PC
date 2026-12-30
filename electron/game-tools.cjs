const path=require('node:path');
const {acceptsGame,fileKey}=require('./game-selection.cjs');
const {graphicsAdapters}=require('../shared/graphics-adapters.mjs');

function currentGame(state,id,version){
  if(!state?.ok||!['10','11'].includes(version)||state.windows?.version!==version)
    throw Error('Выберите установленную версию Windows.');
  const rows=state.savedGames?.filter(g=>g.id===id)||[];
  if(rows.length!==1||!acceptsGame(id,rows[0].gamePath))
    throw Error('Игра не найдена. Обновите библиотеку.');
  return rows[0];
}

function driverNotice(profile){
  if(!profile?.profileName)return '';
  const apps=profile.applications;
  return 'Профиль NVIDIA «'+profile.profileName+'».\n'+(apps?.length>1?
    'Настройка действует на все файлы профиля ('+apps.length+')\n'+apps.join('\n')+'\n\n':'');
}

// Only the protected game journal supplies paths. The renderer cannot choose a
// profile name, a driver setting, a command line or an executable to launch.
function createGameTools({driver,session,gameState,system,confirm,activities,readSignal,exists,clipboard,shell,programFiles,onProfileChanged}){
  const assertUnique=(state,game)=>{
    const exe=path.win32.basename(game.gamePath).toLowerCase();
    if(state.savedGames.some(row=>row.id!==game.id&&path.win32.basename(row.gamePath).toLowerCase()===exe))
      throw Error('В библиотеке несколько игр с таким именем EXE. Выберите профиль в панели NVIDIA вручную.');
  };
  async function profile(action,id,version){
    if(action==='inspect'){
      if(session.isRunning())throw Error('Дождитесь окончания операции.');
      const state=await gameState(),game=currentGame(state,id,version);
      if(!await driver.managed(game))assertUnique(state,game);
      return driver.inspect(game,readSignal);
    }
    if(!['apply','restore','forget'].includes(action))throw Error('Неизвестное действие с профилем.');
    return session.exclusive(action==='apply'?'apply':'restore',async phase=>{
      const state=await gameState(),game=currentGame(state,id,version);
      const apply=action==='apply',forget=action==='forget';
      if(apply){
        if(state.needsRecovery)throw Error('Сначала завершите восстановление библиотеки.');
        assertUnique(state,game);
        if(!await exists(game.gamePath))throw Error('Файл игры недоступен.');
        if(!graphicsAdapters(await system()).nvidia)throw Error('Видеокарта NVIDIA не обнаружена.');
      }else if(!await driver.managed(game))throw Error('У GTM PC нет сохранённых изменений для этой игры.');
      const prepared=apply?await driver.prepare(game,readSignal):await driver.recovery(game);
      phase('confirmation');
      const answer=await confirm({
        type:apply||forget?'warning':'question',
        message:apply?'Включить максимальную производительность NVIDIA?':forget?'Удалить запись без восстановления?':'Вернуть исходный режим питания NVIDIA?',
        detail:game.gamePath+'\n'+driverNotice(prepared)+(apply?
          'Драйвер может применить настройку ко всем пользователям и копиям игры с тем же именем EXE. Возможны больший нагрев и расход энергии. Глобальный профиль останется прежним.':
          forget?'Только для недоступного драйвера. Если настройка сохранится после его переустановки, вернуть её придётся вручную.':
          'GTM PC отменит своё изменение в профиле драйвера. Ручные изменения сохранятся.'),
        buttons:['Отмена',apply?(prepared.applications?.length>1?'Включить для всего профиля':'Включить'):forget?'Удалить запись':'Восстановить'],defaultId:0,cancelId:0
      });
      if(answer.response!==1)return {cancelled:true};
      phase('windows');
      const updated=await gameState(),latest=currentGame(updated,id,version);
      if(fileKey(latest.gamePath)!==fileKey(game.gamePath)||apply&&updated.needsRecovery)
        throw Error('Библиотека изменилась. Обновите список игр.');
      if(apply){
        assertUnique(updated,latest);
        if(!await exists(latest.gamePath))throw Error('Файл игры недоступен.');
      }
      const event={target:{page:'gaming',game:id},kind:apply?'apply':'restore'};
      try{
        const result=apply?await driver.apply(latest,prepared):await driver[action](latest);
        if(apply&&result.state==='active'||action==='restore'&&result.state==='available')
          await onProfileChanged?.([latest.gamePath,...(prepared.applications||[])]);
        await activities.add([{...event,title:'Профиль NVIDIA · '+path.win32.basename(latest.gamePath),
          status:forget||result.state==='external'?'warning':'success',detail:result.message}]);
        return result;
      }catch(error){
        await activities.add([{...event,status:'error',title:'Не удалось изменить профиль NVIDIA',detail:error.message}]);
        throw error;
      }
    });
  }
  async function open(action,id,version){
    const hw=await system(),build=Number(hw.build);
    if(!['10','11'].includes(version)||hw.version!==version)throw Error('Выберите установленную версию Windows.');
    if(action==='graphics'&&version==='11'&&build>=22621)
      return shell.openExternal('ms-settings:display-advancedgraphics');
    if(action==='startup'&&build>=17134)return shell.openExternal('ms-settings:startupapps');
    if(action==='amd'&&graphicsAdapters(hw).amd){
      const location=path.win32.join(programFiles,'AMD','CNext','CNext','RadeonSoftware.exe');
      if(!await exists(location)||await shell.openPath(location))throw Error('Откройте AMD Software через меню «Пуск». Проверьте, установлен ли Adrenalin Edition.');
      return;
    }
    if(action==='copy'){
      const game=currentGame(await gameState(),id,version);
      clipboard.writeText(game.gamePath);
      return;
    }
    throw Error('Действие недоступно на этом ПК.');
  }
  return {profile,open};
}

module.exports={createGameTools,currentGame,driverNotice};
