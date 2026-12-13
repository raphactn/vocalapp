# Segurança

## Versões com suporte

Só a versão mais recente, publicada em [Releases](https://github.com/raphactn/vocalapp/releases/latest), recebe correções de segurança.

## Como relatar uma falha

**Não abra uma issue pública.** Use o relato privado do GitHub: [Security → Report a vulnerability](https://github.com/raphactn/vocalapp/security/advisories/new).

Inclua, se puder:

- o que a falha permite fazer e em quais condições;
- como reproduzir;
- a versão do app e o sistema operacional.

Você deve receber uma resposta em até 7 dias. Depois da correção, a falha é divulgada nas notas da Release, com crédito a quem relatou, se desejar.

## Escopo

O app roda localmente e só acessa a internet para baixar os modelos de IA, para procurar versões novas nas Releases do GitHub (dá para desligar em Configurações → Atualizações), para procurar letras no LRCLIB, enviando só título e artista (dá para desligar a busca ao importar em Configurações), e, quando você cola um link do YouTube, para baixar o áudio com o `yt-dlp`, um executável obtido das Releases oficiais dele e conferido por SHA-256. Interessam especialmente: execução de código a partir de arquivos de áudio, letras ou presets importados; fuga do sandbox do renderer; e acesso a arquivos fora da pasta de dados do app.
