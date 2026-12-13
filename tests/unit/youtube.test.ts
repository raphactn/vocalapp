import { describe, expect, it } from 'vitest'
import { youtubeError, youtubeUrl } from '../../src/shared/youtube'

describe('link do YouTube', () => {
  const clean = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ'
  it('aceita os formatos comuns e descarta o resto do link', () => {
    for (const link of [
      clean, ' https://youtu.be/aqz-KE-bpKQ?si=abc&t=10 ', 'https://music.youtube.com/watch?v=aqz-KE-bpKQ&list=RD123',
      'https://m.youtube.com/watch?list=PL1&v=aqz-KE-bpKQ', 'https://www.youtube.com/shorts/aqz-KE-bpKQ'
    ]) expect(youtubeUrl(link)).toBe(clean)
  })
  it('recusa outros sites, playlists e opções de linha de comando', () => {
    for (const link of ['', '--exec=rm', 'file:///etc/passwd', 'https://evil.com/watch?v=aqz-KE-bpKQ', 'https://youtube.com.evil.com/watch?v=aqz-KE-bpKQ', 'https://www.youtube.com/playlist?list=PL123', 'https://youtu.be/--exec=abc1'])
      expect(() => youtubeUrl(link)).toThrow()
  })
  it('explica os erros conhecidos', () => {
    expect(youtubeError('ERROR: [youtube] x: Private video. Sign in')).toMatch(/privado/)
    expect(youtubeError("Sign in to confirm you’re not a bot")).toMatch(/robô/)
    expect(youtubeError('qualquer outra coisa')).toMatch(/recusou/)
  })
})
