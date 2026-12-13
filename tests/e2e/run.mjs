/**
 * Teste ponta a ponta no aplicativo compilado, com microfone simulado por arquivo.
 * Primeira execução baixa os modelos (~200 MB) para tests/e2e/.cache.
 * Uso: npm run test:e2e   (SHOTS=1 salva capturas em tests/e2e/.cache/shots)
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const root = resolve(import.meta.dirname, '../..')
const require = createRequire(import.meta.url)
const ffmpeg = require('ffmpeg-static')
// Para testar o app empacotado: VOCAL_APP=dist/linux-unpacked/vocal-trainer node tests/e2e/run.mjs
const packaged = process.env.VOCAL_APP && resolve(process.env.VOCAL_APP)
const cache = join(import.meta.dirname, '.cache')
const shots = join(cache, 'shots')
mkdirSync(shots, { recursive: true })
const ff = (...a) => {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-y', ...a], { maxBuffer: 1e9 })
  if (r.status) throw new Error(String(r.stderr))
  return r.stdout
}
const wav = (file, rate, samples) => {
  const raw = `${file}.f32`
  writeFileSync(raw, Buffer.from(Float32Array.from(samples).buffer))
  ff('-f', 'f32le', '-ar', String(rate), '-ac', '1', '-i', raw, '-c:a', 'pcm_s16le', file)
  rmSync(raw)
}

// ——— Material de teste: fala em domínio público sobre acordes sintéticos ———
const speech = join(cache, 'jfk.flac')
if (!existsSync(speech)) {
  const r = await fetch('https://raw.githubusercontent.com/openai/whisper/main/tests/jfk.flac')
  writeFileSync(speech, Buffer.from(await r.arrayBuffer()))
}
const chords = join(cache, 'chords.wav')
const sr = 44100
const seq = [[48, 55, 64], [45, 52, 60], [41, 48, 57], [43, 50, 59]]
wav(chords, sr, Array.from({ length: sr * 24 }, (_, i) => {
  const t = i / sr
  const chord = seq[Math.floor(t / 1.5) % 4]
  const env = Math.exp(-(t % 1.5) * 1.5)
  return 0.07 * env * chord.reduce((s, m) => { const w = 2 * Math.PI * 440 * 2 ** ((m - 69) / 12) * t; return s + Math.sin(w) + 0.5 * Math.sin(2 * w) + 0.25 * Math.sin(3 * w) }, 0)
}))
const song = join(cache, 'Artista Teste - Canção de Teste.mp3')
ff('-i', chords, '-i', speech, '-filter_complex', '[1:a]volume=1.5,adelay=4000|4000[v];[0:a][v]amix=inputs=2:normalize=0', '-ac', '2', '-ar', '44100', '-b:a', '256k', song)
// Microfone: alterna A3 exato e A3 +30 cents a cada 2 s, com timbre de voz.
// Longo de propósito: ao repetir o arquivo, o Chromium insere 5 ms de silêncio.
const mic = join(cache, 'mic.wav')
let ph = 0
wav(mic, 48000, Array.from({ length: 48000 * 150 }, (_, i) => {
  ph += (2 * Math.PI * 220 * 2 ** ((i % 192000 < 96000 ? 0 : 30) / 1200)) / 48000
  return 0.15 * (Math.sin(ph) + 0.7 * Math.sin(2 * ph) + 0.4 * Math.sin(3 * ph))
}))

const data = mkdtempSync(join(tmpdir(), 'vocal-e2e-'))
const models = join(cache, 'models')
if (existsSync(models)) cpSync(models, join(data, 'models'), { recursive: true })

const launch = async () => {
  const app = await electron.launch({
    executablePath: packaged ?? require('electron'),
    args: ['--ozone-platform=headless', '--ozone-override-screen-size=1600,1000', '--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${mic}`, `--user-data-dir=${data}`, ...(packaged ? [] : [root])]
  })
  app.process().stderr.on('data', (d) => /ERROR \[|Uncaught/.test(d) && console.log(String(d).trim()))
  const page = await app.firstWindow()
  page.on('console', (m) => m.type() === 'error' && console.log('console:', m.text()))
  await page.waitForSelector('.page-header')
  return { app, page }
}
const stubDialogs = (app, open, save) =>
  app.evaluate(({ dialog }, [o, s]) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [o] })
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: s })
  }, [open, save])
const step = async (name, fn) => {
  const t = Date.now()
  try {
    const note = await fn()
    console.log(`✓ ${name} (${((Date.now() - t) / 1000).toFixed(1)} s)${note ? ` — ${note}` : ''}`)
  } catch (e) {
    await page.screenshot({ path: join(shots, 'falha.png') }).catch(() => {})
    console.log(`✗ ${name}`)
    throw e
  }
}
const nav = (name) => page.click(`.sidebar button[title="${name}"]`)
const shot = (name) => process.env.SHOTS && page.screenshot({ path: join(shots, `${name}.png`) })
const call = (channel, ...args) => page.evaluate(([c, a]) => window.bridge.invoke(c, ...a), [channel, args])
const until = async (check, timeout = 300000) => {
  for (const end = Date.now() + timeout; Date.now() < end; await page.waitForTimeout(300)) if (await check()) return
  throw new Error('tempo esgotado')
}
/** Cards empilhados na mesma coluna têm de ficar a 20 px um do outro. */
const gaps = async (name) => {
  const found = await page.evaluate(() => {
    const boxes = [...document.querySelectorAll('main .panel')].map((p) => p.getBoundingClientRect())
    return boxes.flatMap((b) => {
      const above = boxes.filter((a) => a.bottom <= b.top + 1 && a.left < b.right && a.right > b.left).map((a) => b.top - a.bottom)
      return above.length ? [Math.round(Math.min(...above))] : []
    })
  })
  assert.ok(found.every((g) => g <= 24), `${name}: espaço entre cards ${found}`)
}
const decode = (file, rate = 44100) => {
  const b = ff('-i', file, '-f', 'f32le', '-ac', '1', '-ar', String(rate), '-')
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.length & ~3)))
}
const rms = (x, a = 0, b = x.length) => { let s = 0; for (let i = a; i < b; i++) s += x[i] ** 2; return Math.sqrt(s / (b - a)) }

let { app, page } = await launch()
let failed = false
let spoken = null
try {
  await step('ponte isolada: sem Node no renderer e IPC validado', async () => {
    assert.equal(await page.evaluate(() => typeof window.require + typeof window.process), 'undefinedundefined')
    await assert.rejects(call('songs:melody', '../../etc/passwd'), /inválido/)
    assert.equal(await page.evaluate(() => fetch('app://ui/../../../../etc/passwd').then((r) => r.status)), 404)
  })
  await shot('01-inicio-vazio')

  // A busca de letra nunca sai para a rede: responde o que estiver em globalThis.lrclib.
  await app.evaluate(() => {
    const real = globalThis.fetch
    globalThis.lrclib = []
    globalThis.fetch = (u, o) => {
      if (!String(u).includes('lrclib.net')) return real(u, o)
      globalThis.asked = String(u)
      return Promise.resolve(Response.json(globalThis.lrclib))
    }
  })
  await step('importa MP3 e lê título e artista do nome', async () => {
    await stubDialogs(app, song, '')
    await nav('Biblioteca')
    await page.click('text=Importar arquivos')
    await page.waitForSelector('.list li')
    const [s] = await call('songs:list')
    assert.equal(s.title, 'Canção de Teste')
    assert.equal(s.artist, 'Artista Teste')
    assert.ok(Math.abs(s.duration - 24) < 0.2)
    await call('songs:importPaths', [song])
    assert.equal((await call('songs:list')).length, 1, 'reimportar não duplica')
  })
  const [{ id: songId }] = await call('songs:list')
  const songFile = (f) => join(data, 'library', songId, f)

  // Sem rede: um yt-dlp falso no lugar do oficial, servido pelo fetch do processo principal.
  if (process.platform === 'linux') await step('YouTube: confere o baixador, cancela, explica erro e importa', async () => {
    const tools = join(data, 'tools')
    const mode = join(data, 'modo-yt')
    const audio = join(cache, 'yt.m4a')
    ff('-i', chords, '-t', '8', '-c:a', 'aac', audio)
    const script = `#!/bin/sh
for a in "$@"; do case "$a" in */audio.*) out=$(dirname "$a");; esac; done
echo "$ELECTRON_RUN_AS_NODE $*" > "${mode}.args"
case $(cat "${mode}") in
  privado) echo "ERROR: [youtube] x: Private video. Sign in" >&2; exit 1;;
  lento) echo "VT 50 100"; sleep 60;;
  vivo) exit 0;;
  *) echo "VT 50 100"; cp "${audio}" "$out/audio.m4a";;
esac
`
    const serve = (sum) => app.evaluate((_e, [body, hash]) => {
      globalThis.realFetch ??= globalThis.fetch
      globalThis.fetch = async (u) => {
        const url = String(u)
        if (url.includes('/oembed')) return Response.json({ title: 'Banda Livre - Música Aberta (Official Video)', author_name: 'Canal' })
        if (url.endsWith('SHA2-256SUMS')) return new Response(['yt-dlp_linux', 'yt-dlp_linux_aarch64'].map((n) => `${hash}  ${n}\n`).join(''))
        return new Response(body)
      }
    }, [script, sum])
    const start = async (m) => { writeFileSync(mode, m); await page.click('dialog button:has-text("Baixar áudio")') }
    const error = async (text) => {
      await page.waitForSelector(`dialog [role="alert"]:has-text("${text}")`)
      await page.waitForSelector('dialog button:has-text("Baixar áudio")')
    }
    await page.click('text=Link do YouTube')
    await serve('0'.repeat(64))
    await page.fill('[aria-label="Link do vídeo"]', 'https://youtu.be/aqz-KE-bpKQ?si=x')
    await page.click('dialog button:has-text("Buscar")')
    await page.waitForSelector('dialog input[value="Música Aberta"]')
    await shot('02b-youtube')
    await start('ok')
    await error('Não foi possível preparar o download')
    assert.deepEqual(readdirSync(tools), [], 'baixador com SHA-256 errado é descartado')
    await serve(createHash('sha256').update(script).digest('hex'))
    await start('lento')
    await page.waitForSelector('dialog progress[value="0.5"]')
    await page.click('dialog button:has-text("Cancelar")')
    await page.waitForSelector('dialog button:has-text("Baixar áudio")')
    assert.equal(spawnSync('pgrep', ['-f', tools]).status, 1, 'cancelar encerra o baixador')
    await start('privado')
    await error('Este vídeo é privado')
    await start('vivo')
    await error('mais de 60 minutos')
    await start('ok')
    await page.waitForSelector('dialog', { state: 'detached' })
    const s = (await call('songs:list')).find((x) => x.id !== songId)
    assert.deepEqual([s.title, s.artist, s.sourceUrl], ['Música Aberta', 'Banda Livre', 'https://www.youtube.com/watch?v=aqz-KE-bpKQ'])
    assert.ok(Math.abs(s.duration - 8) < 0.2)
    assert.deepEqual(readdirSync(tools).filter((f) => f.startsWith('dl-')), [], 'sem restos')
    assert.match(readFileSync(`${mode}.args`, 'utf8'), /^1 .*--ignore-config.* -- https:\/\/www\.youtube\.com\/watch\?v=aqz-KE-bpKQ\n$/)
    writeFileSync(mode, 'privado')
    assert.equal((await call('youtube:download', s.sourceUrl, { title: 'x', artist: '' })).id, s.id, 'link repetido não baixa de novo')
    await call('songs:delete', s.id)
    await app.evaluate(() => { globalThis.fetch = globalThis.realFetch })
    await page.reload()
    await nav('Biblioteca')
    await page.waitForSelector('.list li')
  })
  await step('cancela a separação e não deixa restos', async () => {
    await page.click('text=Separar voz')
    await page.waitForSelector('progress')
    await page.waitForTimeout(1500)
    await page.click('[aria-label="Cancelar processamento"]')
    await page.waitForSelector('button:has-text("Separar voz")')
    assert.equal(existsSync(songFile('instrumental.flac')), false)
  })
  await step('separa voz e instrumental', async () => {
    await page.click('text=Separar voz')
    await page.waitForTimeout(3500)
    await shot('02-separando')
    await page.waitForSelector('text=Voz separada', { timeout: 900000 })
    const voc = decode(songFile('vocals.flac'))
    const inst = decode(songFile('instrumental.flac'))
    const ref = decode(chords)
    // Antes dos 4 s e depois dos 15,5 s não há voz: a faixa vocal deve ficar quase muda.
    const quiet = rms(voc, sr * 17, sr * 23)
    const loud = rms(voc, sr * 5, sr * 14)
    assert.ok(loud / quiet > 10, `voz ${loud} / sem voz ${quiet}`)
    let err = 0
    let sig = 0
    for (let i = sr * 5; i < sr * 14; i++) { err += (inst[i] - ref[i]) ** 2; sig += ref[i] ** 2 }
    const sdr = 10 * Math.log10(sig / err)
    assert.ok(sdr > 5, `SDR ${sdr}`)
    return `SDR do instrumental ${sdr.toFixed(1)} dB`
  })
  await step('reconhece a letra com tempo por palavra', async () => {
    await call('settings:set', { lyricsLanguage: 'english' })
    await page.click('text=Gerar letra')
    await page.waitForSelector('button:has-text("Gerar letra")', { state: 'detached', timeout: 30000 })
    await page.waitForFunction(() => document.querySelectorAll('.list .tag').length === 2, null, { timeout: 900000 })
    const l = await call('lyrics:get', songId)
    const text = l.lines.map((x) => x.text).join(' ')
    assert.match(text, /my fellow America.*what your country can do for you/i)
    const ask = l.lines.flatMap((x) => x.words).find((w) => /country/i.test(w.text))
    // "country" é dito por volta de 4,5–6,5 s na fala, mais 4 s de introdução.
    assert.ok(ask.start > 7 && ask.start < 12, `country em ${ask.start}`)
    return text.slice(0, 60)
  })
  await step('alinha letra colada', async () => {
    await call('lyrics:save', songId, { synced: false, offset: 0, lines: ['And so my fellow Americans', 'ask not what your country can do for you', 'ask what you can do for your country'].map((text) => ({ start: 0, end: 0, text })) })
    await call('jobs:start', 'lyrics', songId)
    await until(async () => (await call('lyrics:get', songId)).synced)
    const l = await call('lyrics:get', songId)
    assert.equal(l.lines.length, 3)
    assert.ok(l.lines[0].start >= 3.8 && l.lines[0].start < 5.5 && l.lines[1].start > 6 && l.lines[2].start > l.lines[1].end - 0.5, JSON.stringify(l.lines.map((x) => x.start)))
    return l.lines.map((x) => x.start.toFixed(1)).join(', ')
  })

  await step('afinador: nota, oitava, Hz e cents', async () => {
    await nav('Afinador')
    const seen = new Set()
    let hz = []
    for (let i = 0; i < 60; i++) {
      await page.waitForTimeout(100)
      const r = await page.evaluate(() => ({ note: document.querySelector('.readout-note').textContent, data: document.querySelector('.readout-data').textContent, state: document.querySelector('.readout').dataset.state }))
      if (r.state !== 'voiced') continue
      seen.add(r.note)
      hz.push(parseFloat(r.data))
    }
    assert.deepEqual([...seen], ['A3'])
    hz = hz.sort((a, b) => a - b)
    assert.ok(Math.abs(hz[3] - 220) < 1 && Math.abs(hz.at(-4) - 223.8) < 1, `${hz[3]} / ${hz.at(-4)}`)
    if (process.env.SHOTS) {
      // Captura no meio de um trecho estável, com ponteiro e números de acordo.
      for (const v of ['Acima', 'Afinado']) await page.waitForFunction((x) => document.querySelector('.verdict').textContent.startsWith(x), v)
      await page.waitForTimeout(700)
    }
    await shot('03-afinador')
    return `${hz[3]} Hz e ${hz.at(-4)} Hz`
  })

  await step('karaokê: toca, muda tom e velocidade sem perder a posição', async () => {
    await nav('Biblioteca')
    await page.click('.list .btn-primary')
    await page.waitForSelector('.play:enabled')
    await page.click('.play')
    await page.waitForTimeout(6500)
    await shot('04-karaoke')
    const at = () => page.$eval('.deck .scrub', (e) => Number(e.value))
    const a = await at()
    assert.ok(a > 5.5 && a < 7.2, `posição ${a}`)
    assert.ok(await page.$('.lyrics li.now'))
    await page.click('[aria-label="Aumentar Tom"]')
    await page.click('[aria-label="Aumentar Tom"]')
    for (let i = 0; i < 5; i++) await page.click('[aria-label="Diminuir Velocidade"]')
    await page.waitForTimeout(600)
    const b = await at()
    const t = Date.now()
    await page.waitForTimeout(3000)
    const speed = ((await at()) - b) / ((Date.now() - t) / 1000)
    assert.ok(Math.abs(speed - 0.75) < 0.06, `velocidade ${speed}`)
    assert.equal((await call('songs:list'))[0].semitones, 2, 'tom fica salvo na música')
    await page.click('.play')
    await page.click('.stepper button.changed >> nth=0')
    await page.click('.stepper button.changed >> nth=0')
  })

  await step('grava com o instrumental, sem falhas com a interface travada', async () => {
    await page.$eval('.deck .scrub', (e) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, '3'); e.dispatchEvent(new Event('input', { bubbles: true })) })
    await page.waitForSelector('.record:enabled')
    await page.click('.record')
    await page.waitForSelector('.recording')
    await page.waitForTimeout(1500)
    await page.evaluate(() => { const t = performance.now(); while (performance.now() - t < 3000); })
    await page.waitForTimeout(2500)
    await shot('05-gravando')
    await page.click('.sidebar button[title="Início"]', { force: true })
    assert.ok(await page.$('.recording'), 'navegar durante a gravação é bloqueado')
    await page.click('.record.on')
    await page.waitForSelector('.waveform')
    const [r] = await call('recordings:list')
    assert.ok(r.duration > 6.5 && r.duration < 11, `duração ${r.duration}`)
    assert.ok(r.songOffset > 2 && r.songOffset < 3, `início na música ${r.songOffset}`)
    assert.equal(r.bits, 24)
    const file = join(data, 'recordings', `${r.id}.wav`)
    assert.equal(statSync(file).size, 44 + Math.round(r.duration * r.sampleRate) * 3)
    // Continuidade: um corte em um tom puro apareceria como salto entre amostras.
    const x = decode(file, r.sampleRate)
    let jump = 0
    let gap = 0
    let run = 0
    for (let i = 4800; i < x.length - 4800; i++) {
      jump = Math.max(jump, Math.abs(x[i] - x[i - 1]))
      run = Math.abs(x[i]) < 1e-4 ? run + 1 : 0
      gap = Math.max(gap, run)
    }
    assert.ok(gap < 30, `silêncio de ${gap} amostras`)
    assert.doesNotMatch(readFileSync(join(data, 'vocal-trainer.log'), 'utf8'), /falha\(s\) de continuidade/)
    return `${r.duration.toFixed(1)} s, maior salto ${jump.toFixed(3)}`
  })

  await step('ouve, aplica efeitos e reduz ruído sem tocar no original', async () => {
    const [r] = await call('recordings:list')
    const file = join(data, 'recordings', `${r.id}.wav`)
    const before = readFileSync(file)
    await page.waitForSelector('.play:enabled')
    await page.click('.play')
    await page.waitForTimeout(1200)
    await shot('06-gravacoes')
    await page.click('.play')
    await page.click('text=Redução de ruído')
    await until(async () => (await call('recordings:list')).find((x) => x.id === r.id).denoised)
    assert.ok(readFileSync(file).equals(before))
  })
  await step('exporta original, tratada e mix com tom e velocidade alterados', async () => {
    const [r] = await call('recordings:list')
    const exportAs = async (button, format, name) => {
      const out = join(data, name)
      await stubDialogs(app, '', out)
      await page.selectOption('select[aria-label="Formato"]', format)
      await page.click(`button:has-text("${button}"):enabled`)
      await page.waitForSelector(`.toast:has-text("${name}")`, { timeout: 60000 })
      return out
    }
    const raw = await exportAs('Original', 'wav', 'original.wav')
    assert.ok(readFileSync(raw).equals(readFileSync(join(data, 'recordings', `${r.id}.wav`))), 'WAV original idêntico')
    await exportAs('Com efeitos', 'mp3', 'tratada.mp3')
    const mix = decode(await exportAs('Mix com a música', 'flac', 'mix.flac'), 44100)
    assert.ok(rms(mix) > 0.02)
    assert.ok(Math.abs(mix.length / 44100 - r.duration) < 0.3)
  })
  await step('descarta a voz do mix e confere o alinhamento do instrumental', async () => {
    // Mix só com instrumental deve coincidir com a faixa a partir de songOffset.
    const [r] = await call('recordings:list')
    const out = join(data, 'alinhado.wav')
    await stubDialogs(app, '', out)
    await page.$eval('.slider input', (e) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, '0'); e.dispatchEvent(new Event('input', { bubbles: true })) })
    await page.selectOption('select[aria-label="Formato"]', 'wav')
    await page.click('button:has-text("Mix com a música"):enabled')
    await page.waitForSelector('.toast:has-text("alinhado.wav")', { timeout: 60000 })
    const got = decode(out)
    const ref = decode(songFile('instrumental.flac'))
    const n = 44100 * 2
    const base = Math.round((r.songOffset + 1) * 44100)
    let best = [0, 0]
    for (let lag = -2000; lag <= 2000; lag += 4) {
      let d = 0
      for (let i = 0; i < n; i += 3) d += got[44100 + i] * ref[base + lag + i]
      if (d > best[1]) best = [lag, d]
    }
    assert.ok(Math.abs(best[0]) < 44, `desalinhado em ${(best[0] / 44.1).toFixed(1)} ms`)
    return `erro ${(best[0] / 44.1).toFixed(2)} ms`
  })

  await step('presets: aplica, cria um próprio e deixa automático', async () => {
    const [r] = await call('recordings:list')
    const original = readFileSync(join(data, 'recordings', `${r.id}.wav`))
    const fxNow = async () => (await call('recordings:list'))[0].fx
    await page.click('.chips button:has-text("Balada")')
    await until(async () => (await fxNow()).reverb === 0.55, 10000)
    // Mudar um controle desfaz a correspondência e oferece salvar.
    await page.click('text=Cortar graves abaixo de 85 Hz')
    await page.click('button:has-text("Salvar como preset")')
    await page.fill('dialog input', 'Meu som')
    await page.click('dialog button:has-text("Salvar preset")')
    await page.waitForSelector('.chips button[aria-pressed="true"]:has-text("Meu som")')
    await page.click('text=Aplicar ao finalizar cada gravação')
    await until(async () => { const c = await call('settings:get'); return c.fxPresets.length === 1 && c.finishPreset === c.fxPresets[0].id }, 10000)
    await page.waitForTimeout(700)
    await shot('06b-presets')
    // Excluir o preset automático volta ao original.
    await page.click('button:has-text("Excluir preset")')
    await until(async () => (await call('settings:get')).finishPreset === 'original', 10000)
    await page.click('.chips button:has-text("Estúdio")')
    await page.click('text=Aplicar ao finalizar cada gravação')
    await until(async () => (await call('settings:get')).finishPreset === 'studio', 10000)
    assert.ok(readFileSync(join(data, 'recordings', `${r.id}.wav`)).equals(original))
    await assert.rejects(call('settings:set', { fxPresets: [{ id: 'x', name: 'a', fx: {} }] }), /inválido/)
  })

  await step('segundo take com tom +3 e 80% da velocidade; exporta o mix transposto', async () => {
    await nav('Karaokê')
    await page.waitForSelector('.play:enabled')
    for (let i = 0; i < 3; i++) await page.click('[aria-label="Aumentar Tom"]')
    for (let i = 0; i < 4; i++) await page.click('[aria-label="Diminuir Velocidade"]')
    await page.waitForSelector('.record:enabled')
    await page.click('.record')
    await page.waitForSelector('.recording')
    await page.waitForTimeout(11500)
    await page.click('.record.on')
    await page.waitForSelector('.waveform')
    const [r] = await call('recordings:list')
    assert.deepEqual([r.semitones, r.rate], [3, 0.8])
    assert.deepEqual([r.fx.compressor, r.fx.denoise, r.denoised], [0.55, true, true], 'preset Estúdio aplicado ao finalizar')
    assert.deepEqual(Object.keys(r.notes), ['57'])
    const out = join(data, 'transposto.wav')
    await stubDialogs(app, '', out)
    await page.waitForSelector('.play:enabled')
    await page.$eval('.slider input', (e) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, '0'); e.dispatchEvent(new Event('input', { bubbles: true })) })
    await page.click('button:has-text("Mix com a música"):enabled')
    await page.waitForSelector('.toast:has-text("transposto.wav")', { timeout: 60000 })
    const x = decode(out)
    // Primeiro acorde (C3 E4 G3) sobe 3 semitons: D♯3 presente, C3 ausente.
    const power = (f) => { let c = 0, s = 0; for (let i = 0; i < 44100; i++) { const w = 2 * Math.PI * f * i / 44100; c += x[22050 + i] * Math.cos(w); s += x[22050 + i] * Math.sin(w) } return Math.hypot(c, s) }
    const up = power(440 * 2 ** ((51 - 69) / 12))
    const orig = power(440 * 2 ** ((48 - 69) / 12))
    assert.ok(up > orig * 5, `${up} vs ${orig}`)
    return `acorde transposto ${(up / orig).toFixed(0)}× mais forte que o original`
  })

  await step('exercício com avaliação pelo microfone', async () => {
    await nav('Exercícios')
    await shot('07-exercicios')
    await page.click('li:has-text("Nota longa") button:has-text("Treinar")')
    await page.selectOption('.inline select', '57')
    await page.waitForSelector('text=Começar')
    await page.click('button:has-text("Começar"):enabled')
    await page.waitForTimeout(11000)
    await shot('08-treino')
    await page.click('button:has-text("Parar")')
    await page.waitForSelector('text=Resultado')
    const [s] = await call('sessions:list')
    // O microfone canta A3 (±30 cents) e o alvo da primeira rodada é A3.
    assert.ok(s.accuracy > 0.95, `acerto ${s.accuracy}`)
    assert.ok(s.avgCents > 8 && s.avgCents < 22, `desvio ${s.avgCents}`)
    assert.equal(s.lowMidi, 57)
    return `${Math.round(s.accuracy * 100)}%, ${s.avgCents.toFixed(1)} cents`
  })
  await step('cria exercício personalizado', async () => {
    await page.click('text=Todos os exercícios')
    await page.click('text=Criar exercício')
    await page.fill('dialog input >> nth=0', 'Meu treino')
    await shot('09-criar')
    await page.click('text=Salvar exercício')
    await page.waitForSelector('b:has-text("Meu treino")')
  })
  await step('tessitura aparece em cada tela e o tom sugerido é aplicado', async () => {
    // Histórico conhecido: voz entre D3 e A3, e extensão de barítono.
    const notes = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [50 + i, 40]))
    await call('sessions:save', { kind: 'karaoke', songId, exerciseId: null, label: 'Canção de Teste', startedAt: Date.now(), duration: 320, accuracy: 0.8, avgCents: 20, lowMidi: 44, highMidi: 69, notes })
    // Melodia em A3–E4: precisa descer para caber.
    writeFileSync(songFile('melody.json'), JSON.stringify({ hop: 0.02, midi: Array.from({ length: 1200 }, (_, i) => 57 + Math.floor(i / 150)) }))
    await page.reload()
    await page.waitForSelector('text=tessitura')
    await page.waitForTimeout(400)
    await shot('15-inicio-voz')
    await gaps('Início')
    assert.match(await page.textContent('main'), /D3–A3.*barítono/s)
    await nav('Karaokê')
    await page.click('.list .btn')
    await page.waitForSelector('.fit')
    await page.waitForSelector('.play:enabled')
    if (await page.$('.fit button')) {
      await shot('16-karaoke-tom')
      await page.click('.fit button')
    }
    await page.waitForSelector('.fit button', { state: 'detached' })
    const text = await page.textContent('.fit')
    await nav('Exercícios')
    await page.click('li:has-text("Nota longa") button:has-text("Treinar")')
    await page.waitForSelector('text=Sua tessitura: D3–A3')
    await page.click('text=Todos os exercícios')
    return text
  })
  await step('busca a letra: automática só quando é segura, manual com escolha', async () => {
    const before = await call('lyrics:get', songId)
    const row = { id: 7, trackName: 'Canção de Teste', artistName: 'Artista Teste', albumName: 'Disco', duration: 24, syncedLyrics: '[00:04.40]primeiro verso\n[00:09.00]segundo verso\n[00:14.00]terceiro verso\n[00:19.00]', plainLyrics: 'x' }
    const serve = (rows) => app.evaluate((_e, r) => { globalThis.lrclib = r }, rows)
    await call('lyrics:save', songId, null)
    await serve([{ ...row, duration: 60 }])
    assert.equal(await call('lyrics:auto', songId), null, 'outra versão da música não entra sozinha')
    await serve([row])
    assert.equal((await call('lyrics:auto', songId)).hasLyrics, true)
    const asked = await app.evaluate(() => globalThis.asked)
    assert.equal(new URL(asked).search, '?track_name=Can%C3%A7%C3%A3o+de+Teste&artist_name=Artista+Teste', 'só título e artista saem')
    await call('lyrics:save', songId, null)
    await page.reload()
    await nav('Karaokê')
    await page.click('.list .btn')
    await page.click('button:has-text("Adicionar letra")')
    await serve([{ ...row, id: 8, duration: 60 }, row])
    await page.click('dialog button:has-text("Buscar"):not([aria-pressed])')
    await page.waitForSelector('dialog .list li')
    await shot('18-buscar-letra')
    await page.click('dialog .list li >> nth=0 >> button')
    await page.waitForSelector('dialog .timing')
    assert.equal((await call('lyrics:get', songId)).lines.length, 3)
    await page.click('dialog [aria-label="Fechar"]')
    spoken = before
    return `antes: ${before.lines.length} versos`
  })
  await step('repete o trecho sem parar e o som continua com o tom alterado', async () => {
    const line = [[null, 4.4], [57, 2.2], [59, 0.6], [57, 1.8], [62, 5], [57, 10]]
    writeFileSync(songFile('melody.json'), JSON.stringify({ hop: 0.02, midi: line.flatMap(([m, s]) => Array(Math.round(s * 50)).fill(m)) }))
    await call('songs:update', songId, { semitones: 0 })
    await page.reload()
    // Escuta o que vai para a saída, qualquer que seja o caminho do áudio.
    await page.evaluate(() => {
      const connect = AudioNode.prototype.connect
      AudioNode.prototype.connect = function (to, ...rest) {
        if (to instanceof AudioDestinationNode && this.context instanceof AudioContext) {
          window.tap ??= new AnalyserNode(this.context, { fftSize: 32768 })
          connect.call(this, window.tap)
        }
        return connect.call(this, to, ...rest)
      }
    })
    const loud = () => page.evaluate(() => { const x = new Float32Array(32768); window.tap.getFloatTimeDomainData(x); return Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length) })
    const at = () => page.$eval('.deck .scrub', (e) => Number(e.value))
    const seek = (t) => page.$eval('.deck .scrub', (e, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, String(v)); e.dispatchEvent(new Event('input', { bubbles: true })) }, t)
    await nav('Karaokê')
    await page.click('.list .btn')
    await page.waitForSelector('.play:enabled')
    await seek(4.5)
    await page.click('.play')
    await page.waitForTimeout(1500)
    await page.click('[aria-label="Repetir trecho"] button >> nth=0')
    await page.waitForSelector('.loop-info:has-text("Repetindo 0:03–0:09")')
    const watch = async (ms, low, high) => {
      const seen = []
      for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(150)) seen.push(await at())
      assert.ok(seen.every((t) => t > low - 0.35 && t < high + 0.05), `fora do trecho: ${seen.map((t) => t.toFixed(1))}`)
      return seen.filter((t, i) => i && t < seen[i - 1] - 1).length
    }
    assert.equal(await watch(7500, 3.6, 9.3), 1, 'voltou ao começo uma vez')
    await page.waitForSelector('.loop-info:has-text("volta 1")')
    await shot('19-repetindo')
    const plain = await loud()
    // Com Stretch: dois passos de tom, pulo de posição e loop têm de continuar soando.
    await page.click('[aria-label="Aumentar Tom"]')
    await page.click('[aria-label="Aumentar Tom"]')
    await page.waitForTimeout(1500)
    const tuned = await loud()
    await seek(4)
    await page.waitForTimeout(1500)
    const moved = await loud()
    const laps = await watch(6500, 3.6, 9.3)
    const looped = await loud()
    assert.ok(laps >= 1, 'repete com o tom alterado')
    for (const [name, v] of Object.entries({ plain, tuned, moved, looped })) assert.ok(v > 0.01, `${name} mudo: ${v}`)
    await page.click('[aria-label="Parar de repetir"]')
    // Marcação livre.
    await seek(6)
    await page.waitForTimeout(500)
    await page.keyboard.press('[')
    await page.waitForTimeout(1500)
    await page.keyboard.press(']')
    await page.waitForSelector('.loop-info:has-text("Repetindo 0:06–0:0")')
    assert.ok(await watch(4000, 5.8, 8.6) >= 1)
    await page.click('[aria-label="Parar de repetir"]')
    for (let i = 0; i < 2; i++) await page.click('[aria-label="Diminuir Tom"]')
    return [plain, tuned, moved, looped].map((v) => v.toFixed(3)).join(' ')
  })
  await step('nota por verso ao fim da música e na gravação', async () => {
    const seek = (t) => page.$eval('.deck .scrub', (e, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, String(v)); e.dispatchEvent(new Event('input', { bubbles: true })) }, t)
    await seek(4)
    await page.waitForTimeout(6800)
    const pair = await page.$$eval('.pair .readout-note', (n) => n.map((e) => e.textContent))
    await shot('20-notas-do-cantor')
    assert.deepEqual(pair, ['D4', 'A3'], 'cantor e você lado a lado')
    await page.waitForSelector('dialog .phrases', { timeout: 30000 })
    const rows = await page.$$eval('dialog .phrases strong', (e) => e.map((x) => parseInt(x.textContent)))
    await shot('21-nota-por-verso')
    assert.ok(rows.length === 3 && rows[0] > 75 && rows[1] < 25 && rows[2] > 90, rows.join())
    await page.click('dialog .phrases li >> nth=1 >> button')
    await page.waitForSelector('.loop-info:has-text("Repetindo 0:08")')
    await page.click('.record')
    await page.waitForSelector('.recording')
    assert.equal(await page.textContent('.loop-info'), '', 'gravar sai da repetição')
    await page.waitForTimeout(6500)
    await page.click('.record.on')
    await page.waitForSelector('.phrases li')
    await shot('22-gravacao-versos')
    const few = await call('lyrics:get', songId)
    // Música de verdade: dezenas de versos não podem afastar os outros cards.
    await call('lyrics:save', songId, { synced: true, offset: 0, lines: Array.from({ length: 40 }, (_, i) => ({ start: 4 + i * 0.4, end: 4.4 + i * 0.4, text: `verso número ${i + 1} da música` })) })
    await page.reload()
    await nav('Gravações')
    await page.waitForFunction(() => document.querySelectorAll('.phrases li').length > 10)
    await page.waitForTimeout(500)
    await gaps('Gravações')
    await page.$eval('main', (m) => m.scrollTo(0, 480))
    await page.waitForTimeout(200)
    await shot('22b-gravacao-muitos-versos')
    await call('lyrics:save', songId, few)
    await page.reload()
    await nav('Gravações')
    await page.waitForSelector('.phrases li')
    await page.click('.phrases li >> nth=0 >> button')
    await page.waitForSelector('.loop-info:has-text("Repetindo")')
    return `${rows.join('%, ')}%`
  })
  await step('treino guiado: prepara, canta, descansa e resume', async () => {
    await nav('Início')
    await page.click('button:has-text("Treino de 5 minutos")')
    await page.waitForSelector('.countdown')
    await shot('23-treino-preparo')
    await page.waitForSelector('button:has-text("Parar")', { timeout: 10000 })
    await page.waitForTimeout(5000)
    await shot('24-treino-cantando')
    for (let i = 0; i < 4; i++) {
      await page.click('button:has-text("Próximo")')
      await page.click('button:has-text("Começar agora")')
      await page.waitForSelector('button:has-text("Parar")')
    }
    await page.click('button:has-text("Concluir")')
    await page.waitForSelector('h1:has-text("concluído")')
    await shot('25-treino-resumo')
    assert.equal(await page.$$eval('main .list li', (l) => l.length), 5)
    await page.click('text=Todos os exercícios')
    await shot('07-exercicios')
  })
  await step('evolução mostra sessões e compara takes', async () => {
    await nav('Evolução')
    await page.waitForSelector('text=Comparar gravações')
    await page.waitForSelector('.legend')
    await page.waitForTimeout(400)
    await shot('10-evolucao')
    await gaps('Evolução')
    await page.$eval('main', (m) => m.scrollTo(0, 700))
    await page.waitForTimeout(200)
    await shot('11-comparar')
  })
  await step('troca taxa de amostragem e grava em 96 kHz', async () => {
    await nav('Configurações')
    await page.waitForTimeout(500)
    await shot('12-config')
    await gaps('Configurações')
    await page.$eval('main', (m) => m.scrollTo(0, 600))
    await page.waitForTimeout(200)
    await shot('12b-config-fim')
    await page.selectOption('select:has(option[value="96000"])', '96000')
    await page.waitForTimeout(1200)
    await nav('Gravações')
    await page.click('button:has-text("Gravação livre")')
    await page.click('dialog button:has-text("Gravar"):enabled')
    await page.waitForTimeout(2500)
    await page.click('dialog button:has-text("Parar e salvar")')
    await page.waitForSelector('dialog', { state: 'detached' })
    const [r] = await call('recordings:list')
    assert.equal(r.sampleRate, 96000)
    assert.deepEqual([r.lowMidi, r.highMidi], [57, 57])
  })
  await step('encerrar no meio de uma gravação preserva o áudio', async () => {
    await page.click('button:has-text("Gravação livre")')
    await page.click('dialog button:has-text("Gravar"):enabled')
    await page.waitForTimeout(3500)
    app.process().kill('SIGKILL')
    await new Promise((r) => setTimeout(r, 1500))
    ;({ app, page } = await launch())
    const [r] = await call('recordings:list')
    assert.match(r.name, /recuperada/)
    assert.ok(r.duration > 2, `duração ${r.duration}`)
    assert.equal((await call('songs:list'))[0].hasStems, true, 'separação persiste')
    return `${r.duration.toFixed(1)} s recuperados`
  })
  await shot('13-inicio')
  if (process.env.SHOTS) {
    // Captura da documentação e do site: melodia que o microfone simulado (A3) acompanha.
    const line = [[null, 4.4], [57, 1.1], [59, 0.35], [57, 1.2], [null, 0.3], [57, 1.5], [null, 0.15], [57, 0.9], [59, 0.5], [60, 0.7], [62, 1], [60, 0.5], [null, 0.3], [59, 0.6], [57, 9]]
    writeFileSync(songFile('melody.json'), JSON.stringify({ hop: 0.02, midi: line.flatMap(([m, s]) => Array(Math.round(s * 50)).fill(m)) }))
    await call('songs:update', songId, { semitones: 0 })
    await call('lyrics:save', songId, spoken)
    await page.reload()
    await nav('Karaokê')
    await page.click('.list .btn')
    await page.waitForSelector('.play:enabled')
    await page.click('.play')
    await page.waitForFunction(() => Number(document.querySelector('.deck .scrub').value) >= 9.6)
    await shot('17-karaoke-cantando')
    await page.reload()
    await page.waitForSelector('.page-header')
  }
  await step('janela pequena', async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(860, 640))
    await page.waitForTimeout(400)
    for (const [i, n] of ['Início', 'Karaokê', 'Gravações', 'Evolução'].entries()) {
      await nav(n)
      if (n === 'Karaokê') await page.click('.list .btn')
      await page.waitForTimeout(900)
      assert.ok(await page.evaluate(() => document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth), `${n} estoura na horizontal`)
      await shot(`14-pequena-${i}`)
    }
  })
  const errors = readFileSync(join(data, 'vocal-trainer.log'), 'utf8').split('\n').filter((l) => /^\S+ ERROR /.test(l))
  assert.deepEqual(errors, [], 'erros no log')
  console.log('\nTudo certo.')
} catch (e) {
  failed = true
  console.error(e)
  console.log(readFileSync(join(data, 'vocal-trainer.log'), 'utf8').split('\n').slice(-12).join('\n'))
} finally {
  if (existsSync(join(data, 'models'))) cpSync(join(data, 'models'), models, { recursive: true })
  await app.close().catch(() => {})
  rmSync(data, { recursive: true, force: true })
  process.exit(failed ? 1 : 0)
}
