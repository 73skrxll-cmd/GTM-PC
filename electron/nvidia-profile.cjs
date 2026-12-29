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
[GtmNvidia]::Execute($p.mode,$p.path,$p.name,[bool]$p.created) | ConvertTo-Json -Compress`;
const unavailable = 'Драйвер NVIDIA недоступен. Проверьте драйвер и наличие видеокарты NVIDIA.';
const changed = 'Профиль NVIDIA изменён извне. Текущие параметры сохранены.';
const queryFailed = 'Не удалось проверить настройки NVIDIA. Закройте панель управления NVIDIA и повторите проверку.';
const result = (state, message, managed = false) => ({state, message, managed});
const unavailableCode = row => row.State === 'error' && [-2,-3,-6,-9,-104].includes(row.Code);
const invalidJournal = () => Error('Запись о профиле NVIDIA повреждена. Изменения заблокированы, проверьте настройки в панели NVIDIA.');
const validName = name => typeof name === 'string' && name.length > 0 && name.length < 2048 && !name.includes('\0');

function worker(input, signal) {
  signal?.throwIfAborted();
  const env = windowsPowerShellEnvironment();
  env.GTM_NVIDIA_REQUEST = Buffer.from(JSON.stringify({...input, source})).toString('base64');
  return new Promise((resolve, reject) => {
    execFile(windowsPowerShellExecutable(), [...workerArgs, '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      env, windowsHide:true, maxBuffer:65536, timeout:input.mode === 'inspect' ? 25000 : 0, signal
    }, (error, output) => {
      if (error) return reject(signal?.aborted ? signal.reason : Error(queryFailed));
      try {
        const row = JSON.parse(output.replace(/^\uFEFF/, ''));
        if (!['missing','available','max','external','conflict','changed','error'].includes(row.State)) throw Error();
        if (['max','available'].includes(row.State) && !validName(row.Name)) throw Error();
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
      if (row?.version !== 1 || row.key !== key || !validName(row.name) ||
          typeof row.created !== 'boolean' || (row.created && !/^GTM PC [0-9a-f-]{36}$/.test(row.name))) throw invalidJournal();
      record = row;
    } catch (error) {
      if (error.code !== 'ENOENT') throw invalidJournal();
    }
    const run = (mode, entry = record, signal) => execute({
      mode, path:game, name:entry?.name || '', created:entry?.created === true
    }, signal);
    return {file, key, record, run};
  }

  function describe(row, record) {
    if (unavailableCode(row)) return result('unsupported', unavailable, !!record);
    if (row.State === 'error') throw Error(queryFailed);
    if (record) {
      if (row.State === 'max' && row.Name === record.name)
        return result('active', 'Максимальная производительность NVIDIA включена. Перезапустите игру.', true);
      return result('pending', 'Настройки изменились или операция прервалась. Завершите восстановление. Сторонние изменения сохранятся.', true);
    }
    if (row.State === 'missing' || row.State === 'available')
      return result('available', 'Помогает видеокарте поддерживать высокие частоты в игре. Могут вырасти нагрев и расход энергии.');
    if (row.State === 'conflict')
      return result('conflict', 'Профиль NVIDIA общий или игра определена неоднозначно. Настройте её вручную в панели NVIDIA.');
    return result('external', row.State === 'max' ? 'Максимальная производительность уже выбрана в драйвере.'
      : 'Режим питания уже задан в драйвере. Изменить его можно в панели NVIDIA.');
  }

  async function inspect(saved, signal) {
    const {run, record} = await context(saved);
    return describe(await run('inspect', null, signal), record);
  }

  async function apply(saved) {
    const {file, key, record, run} = await context(saved);
    const before = await run('inspect');
    const status = describe(before, record);
    if (status.state === 'active') return status;
    if (status.state !== 'available') throw Error(status.message);
    const created = before.State === 'missing';
    const entry = {version:1, key, name:created ? 'GTM PC '+randomUUID() : before.Name, created};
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
    if (row.State === 'max' && row.Name === entry.name) return describe(row, entry);
    // An error before SaveSettings never persisted a write. If saving began,
    // retain the recovery record unless a separate session confirms rollback.
    if (row.State === 'error' && row.Saving === false) {
      await fs.unlink(file);
      throw Error('Драйвер NVIDIA не принял изменение. Проверьте профиль и права доступа в панели NVIDIA.');
    }
    try {
      const rollback = await run('restore', entry);
      if (['available','missing','changed'].includes(rollback.State)) await fs.unlink(file);
    } catch { /* Keep the on-disk recovery record if rollback cannot be verified. */ }
    throw Error('Не удалось подтвердить применение. Обновите состояние NVIDIA и при необходимости завершите восстановление.');
  }

  async function restore(saved) {
    const {file, record, run} = await context(saved);
    if (!record) return result('external', 'Сохранённых изменений NVIDIA нет.');
    const row = await run('restore');
    if (!['available','missing','changed'].includes(row.State))
      throw Error(unavailableCode(row) ? unavailable : 'Не удалось подтвердить восстановление NVIDIA. Закройте панель NVIDIA и повторите.');
    await fs.unlink(file);
    return row.State === 'changed' ? result('external', changed) :
      result('available', 'Исходный режим питания NVIDIA восстановлен. Перезапустите игру.');
  }

  async function forget(saved) {
    const {record, file, run} = await context(saved);
    if (!record || !unavailableCode(await run('inspect')))
      throw Error('Сброс записи доступен только при недоступном драйвере NVIDIA.');
    await fs.unlink(file);
    return result('unsupported', 'Запись удалена. Если драйвер сохранил профиль, восстановите его вручную в панели NVIDIA.');
  }

  return {inspect, apply, restore, forget, managed:async saved => !!(await context(saved)).record};
}

module.exports = {createNvidia, nativeSource};
