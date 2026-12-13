const HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']

/** Endereço canônico de um vídeo; descarta playlist, tempo e rastreadores do link colado. */
export function youtubeUrl(input: string): string {
  const url = URL.parse(input.trim())
  if (!url || !/^https?:$/.test(url.protocol) || !HOSTS.includes(url.hostname)) throw new Error('Este não é um link do YouTube')
  const video = url.hostname === 'youtu.be' ? url.pathname.slice(1) : (url.searchParams.get('v') ?? url.pathname.split('/').at(-1))
  if (!video || !/^[\w-]{11}$/.test(video)) throw new Error('O link não aponta para um vídeo')
  return `https://www.youtube.com/watch?v=${video}`
}

/** Traduz o erro do yt-dlp para algo que a pessoa consiga resolver. */
export function youtubeError(stderr: string): string {
  const has = (re: RegExp): boolean => re.test(stderr)
  if (has(/not a bot/i)) return 'O YouTube pediu uma confirmação de que você não é um robô. Tente de novo mais tarde.'
  if (has(/private video/i)) return 'Este vídeo é privado.'
  if (has(/confirm your age|age.restricted/i)) return 'Este vídeo tem restrição de idade e não pode ser baixado sem login.'
  if (has(/members.only|join this channel/i)) return 'Este vídeo é só para membros do canal.'
  if (has(/in your country|geo.?restrict/i)) return 'Este vídeo não está disponível no seu país.'
  if (has(/drm/i)) return 'Este vídeo tem proteção contra cópia e não pode ser baixado.'
  if (has(/video unavailable|has been removed|no longer available/i)) return 'Este vídeo não está disponível.'
  if (has(/no space left|errno 28/i)) return 'Não há espaço em disco para baixar a música.'
  if (has(/getaddrinfo|name resolution|timed out|connection|unreachable/i)) return 'Não foi possível acessar o YouTube. Confira sua conexão com a internet.'
  return 'O YouTube recusou o download. Tente de novo mais tarde ou importe o arquivo de áudio.'
}
