const path = require('node:path');
const fs = require('node:fs/promises');
const {randomUUID, createHash} = require('node:crypto');
const {execFile} = require('node:child_process');
const {windowsPowerShellEnvironment, windowsPowerShellExecutable, workerArgs} = require('./windows-powershell.cjs');
const {acceptsGame, fileKey} = require('./game-selection.cjs');

const nativeSource = dir => path.win32.join(dir.replace(/app\.asar([\\/])electron$/, 'app.asar.unpacked$1electron'), 'nvidia-native.cs');
const source = nativeSource(__dirname);
const script = `$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:GTM_NVIDIA_REQUEST)) | ConvertFrom-Json
Add-Type -TypeDefinition ([IO.File]::ReadAllText($p.source))
[GtmNvidia]::Execute($p.mode,$p.path,$p.name,[bool]$p.created,[string]$p.scope) | ConvertTo-Json -Compress -Depth 4`;
const unavailable = 'Драйвер NVIDIA недоступен. Проверьте драйвер и наличие видеокарты NVIDIA.';
const changed = 'Профиль NVIDIA изменился. GTM PC оставил его без изменений. Проверьте режим питания в панели NVIDIA.';
const queryFailed = 'Не удалось проверить настройки NVIDIA. Закройте панель управления NVIDIA и повторите проверку.';
const result = (state, message, managed = false) => ({state, message, managed});
const unavailableCode = row => row.State === 'error' && [-2,-3,-6,-9,-104].includes(row.Code);
const invalidJournal = () => Error('Запись о профиле NVIDIA повреждена. Изменения заблокированы, проверьте настройки в панели NVIDIA.');
const validName = name => typeof name === 'string' && name.length > 0 && name.length < 2048 && !name.includes('\0');
const validScope = scope => typeof scope === 'string' && /^[A-F0-9]{64}$/.test(scope);
const validApps = apps => Array.isArray(apps) && apps.length > 0 && apps.length <= 64 &&
  apps.some(exe => typeof exe === 'string' && /\.exe$/i.test(exe)) &&
  apps.every(exe => validName(exe) && exe.trim() === exe && !exe.endsWith('.') && !/[\\/:*?"<>|\x00-\x1f\x7f-\x9f\p{Cf}\uFFFD]/u.test(exe));
const displayName = name => name.replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, ' ');
const conflicts = {
  ambiguous:'Драйвер нашёл несколько совпадений для этого EXE.',
  global:'Драйвер вернул глобальный профиль. Его изменение затронуло бы все игры.',
  path:'Путь в профиле NVIDIA не совпадает с файлом игры в библиотеке.',
  large:'В профиле больше 64 приложений. GTM PC не изменяет такие профили.',
  special:'Профиль содержит приложение с особыми условиями запуска. Выберите его в панели NVIDIA.'
};

function incompleteList(row) {
  const count = Number.isInteger(row.Expected) && row.Expected > 0 && row.Expected <= 64 &&
    Number.isInteger(row.Received) && row.Received >= 0 && row.Received < row.Expected
    ? ' Проверено '+row.Received+' из '+row.Expected+'.' : '';
  const reason = {
    name:'Драйвер вернул профиль без имени.',
    empty:'Драйвер нашёл игру, но сообщил о пустом профиле.',
    count:'Драйвер вернул неверное число файлов.',
    blank:'В профиле есть запись без имени файла.',
    identifier:'В профиле есть некорректная или неподтверждённая запись приложения.',
    duplicate:'Драйвер повторил одну и ту же запись при чтении профиля.',
    api:'Не удалось прочитать все файлы профиля.'+
      (Number.isSafeInteger(row.Code) && row.Code < 0 ? ' Код NVAPI '+row.Code+'.' : '')
  };
  return (Object.hasOwn(reason, row.Issue) ? reason[row.Issue] : 'Не удалось проверить все файлы профиля.')+
    count+' Изменения заблокированы.';
}

function summary(entry) {
  if (!entry || entry.created) return {};
  return {profileName:displayName(entry.name), applications:entry.applications};
}

function owns(row, record) {
  return row.State === 'max' && row.Name === record.name &&
    (record.scope ? row.Scope === record.scope : row.Applications?.length === 1);
}

function worker(input, signal) {
  signal?.throwIfAborted();
  const env = windowsPowerShellEnvironment();
  env.GTM_NVIDIA_REQUEST = Buffer.from(JSON.stringify({...input, source})).toString('base64');
  return new Promise((resolve, reject) => {
    execFile(windowsPowerShellExecutable(), [...workerArgs, '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      env, windowsHide:true, maxBuffer:1024*1024, timeout:input.mode === 'inspect' ? 25000 : 0, signal
    }, (error, output) => {
      if (error) return reject(signal?.aborted ? signal.reason : Error(queryFailed));
      try {
        const row = JSON.parse(output.replace(/^\uFEFF/, ''));
        if (!['missing','available','max','external','conflict','changed','error'].includes(row.State)) throw Error();
        if (['max','available'].includes(row.State) &&
            (!validName(row.Name) || !validScope(row.Scope) || !validApps(row.Applications))) throw Error();
        resolve(row);
      } catch { reject(Error(queryFailed)); }
    });
  });
}

// Mutations are serialized by the main process optimizer session. Store intent on
// disk before touching DRS and never infer ownership solely from a driver value.
function createNvidia(directory, execute = worker) {
  const root = path.join(directory, 'nvidia-profiles');
  async function context(saved) {
    if (!saved || !acceptsGame(saved.id, saved.gamePath) || saved.gamePath.length >= 2048)
      throw Error('Выберите игру из библиотеки с доступным путём к EXE.');
    const game = path.win32.normalize(saved.gamePath);
    const key = createHash('sha256').update(fileKey(game)).digest('hex');
    const file = path.join(root, key+'.json');
    let record = null;
    try {
      const row = JSON.parse(await fs.readFile(file, 'utf8'));
      if (![1,2].includes(row?.version) || row.key !== key || !validName(row.name) ||
          typeof row.created !== 'boolean' || (row.created && !/^GTM PC [0-9a-f-]{36}$/.test(row.name))) throw invalidJournal();
      if (row.version === 2 && !row.created) {
        if (!validScope(row.scope) || !validApps(row.applications)) throw invalidJournal();
      } else if (row.scope !== undefined || row.applications !== undefined) throw invalidJournal();
      record = row;
    } catch (error) {
      if (error.code !== 'ENOENT') throw invalidJournal();
    }
    const run = (mode, entry = record, signal) => execute({
      mode, path:game, name:entry?.name || '', created:entry?.created === true, scope:entry?.scope || ''
    }, signal);
    return {file, key, record, run};
  }

  function describe(row, record) {
    const meta = validName(row.Name) && !record?.created ? {
      profileName:displayName(row.Name), applications:validApps(row.Applications) ? row.Applications : undefined
    } : {};
    return {...status(row, record), ...meta};
  }

  function status(row, record) {
    if (unavailableCode(row)) return result('unsupported', unavailable, !!record);
    if (row.State === 'error') throw Error(queryFailed);
    if (row.State === 'conflict' && row.Reason === 'incomplete')
      return result('conflict', incompleteList(row)+(record?' Запись для отката сохранена.':''), !!record);
    if (record) {
      if (owns(row,record))
        return result('active', 'Максимальная производительность NVIDIA включена. Перезапустите игру.', true);
      return result('pending', 'Настройки изменились или операция прервалась. Завершите восстановление. Сторонние изменения сохранятся.', true);
    }
    if (row.State === 'missing' || row.State === 'available')
      return result('available', 'Помогает видеокарте поддерживать высокие частоты в игре. Могут вырасти нагрев и расход энергии.');
    if (row.State === 'conflict')
      return result('conflict', conflicts[row.Reason] || 'Не удалось проверить состав профиля NVIDIA.');
    return result('external', row.State === 'max' || row.Reason === 'alreadyMax' ? 'Максимальная производительность уже выбрана в драйвере.'
      : 'В профиле NVIDIA уже задан свой режим питания. GTM PC сохранит его.');
  }

  async function inspect(saved, signal) {
    const {run, record} = await context(saved);
    return describe(await run('inspect', null, signal), record);
  }

  // Only the main process can prepare an operation. The native worker verifies
  // the approved profile and membership again in the actual mutation session.
  async function prepare(saved, signal) {
    const {key, record, run} = await context(saved);
    const before = await run('inspect', null, signal);
    const current = describe(before, record);
    if (current.state !== 'available') throw Error(current.message);
    const created = before.State === 'missing';
    const entry = {version:2, key, name:created ? 'GTM PC '+randomUUID() : before.Name, created};
    if (!created) {
      if (!validScope(before.Scope) || !validApps(before.Applications) || !validName(before.Name)) throw Error(queryFailed);
      entry.scope = before.Scope;
      entry.applications = before.Applications;
    }
    return {entry, ...summary(entry)};
  }

  async function apply(saved, prepared) {
    const {file, key, record, run} = await context(saved);
    const entry = prepared?.entry;
    if (record || !entry || entry.key !== key) throw Error('Профиль NVIDIA изменился. Повторите проверку.');
    // Publish a complete, flushed file without replacing a concurrent owner's
    // entry. An interrupted write leaves only an ignored temporary file.
    const temp = path.join(root, randomUUID()+'.tmp');
    try {
      await fs.mkdir(root, {recursive:true});
      const handle = await fs.open(temp, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify(entry));
        await handle.sync();
      } finally { await handle.close(); }
      await fs.link(temp, file);
    } catch {
      throw Error('Не удалось сохранить резервную копию. Драйвер не изменён.');
    } finally { await fs.unlink(temp).catch(()=>{}); }
    const row = await run('apply', entry);
    if (owns(row,entry)) return describe(row, entry);
    // An error before SaveSettings never persisted a write. If saving began,
    // retain the recovery record unless a separate session confirms rollback.
    if (row.State === 'error' && row.Saving === false) {
      await fs.unlink(file);
      if (row.Reason === 'incomplete') throw Error(incompleteList(row));
      if (row.Code === -1001) throw Error('Профиль NVIDIA изменился после проверки. Настройки не применены. Проверьте список файлов ещё раз.');
      throw Error('Драйвер NVIDIA не принял изменение. Проверьте профиль и права доступа в панели NVIDIA.');
    }
    if (row.Saving === true) {
      try {
        const rollback = await run('restore', entry);
        if (['available','missing','changed'].includes(rollback.State)) await fs.unlink(file);
      } catch { /* Keep the recovery record if rollback cannot be verified. */ }
    }
    throw Error('Не удалось подтвердить применение. Обновите состояние NVIDIA и при необходимости завершите восстановление.');
  }

  async function restore(saved) {
    const {file, record, run} = await context(saved);
    if (!record) return result('external', 'Сохранённых изменений NVIDIA нет.');
    const row = await run('restore');
    if (row.Reason === 'incomplete') throw Error(incompleteList(row)+' Запись для отката сохранена.');
    if (!['available','missing','changed'].includes(row.State) && row.Reason !== 'alreadyMax')
      throw Error(unavailableCode(row) ? unavailable : 'Не удалось подтвердить восстановление NVIDIA. Закройте панель NVIDIA и повторите.');
    await fs.unlink(file);
    if (row.Reason === 'alreadyMax') return describe(row,null);
    return row.State === 'changed' ? result('external', changed) :
      {...describe(row, null), message:'Исходный режим питания NVIDIA восстановлен. Перезапустите игру.'};
  }

  async function forget(saved) {
    const {record, file, run} = await context(saved);
    if (!record || !unavailableCode(await run('inspect')))
      throw Error('Сброс записи доступен только при недоступном драйвере NVIDIA.');
    await fs.unlink(file);
    return result('unsupported', 'Запись удалена. Если драйвер сохранил профиль, восстановите его вручную в панели NVIDIA.');
  }

  return {inspect, prepare, apply, restore, forget, managed:async saved => !!(await context(saved)).record,
    recovery:async saved => summary((await context(saved)).record)};
}

module.exports = {createNvidia, nativeSource};
