# Como contribuir

Obrigado pelo interesse no Vocal Trainer! Relatos de problemas, ideias, traduções, documentação e código são bem-vindos.

## Antes de começar

- **Problema ou ideia?** Abra uma [issue](https://github.com/raphactn/vocalapp/issues/new/choose) usando um dos modelos. Para perguntas e ideias ainda em aberto, use as [Discussions](https://github.com/raphactn/vocalapp/discussions).
- **Quer programar?** As issues marcadas com `good first issue` são um bom ponto de partida. Para mudanças maiores, comente na issue ou abra uma antes de começar, para alinharmos a abordagem e você não perder trabalho.
- **Falha de segurança?** Não abra issue pública: veja [SECURITY.md](SECURITY.md).

## Ambiente

Requer Node.js 22.13 ou mais novo. Não é preciso Python, FFmpeg nem CUDA.

```bash
git clone https://github.com/raphactn/vocalapp.git
cd vocalapp
npm install
npm run dev
```

A arquitetura, as decisões e as limitações conhecidas estão em [docs/ARQUITETURA.md](docs/ARQUITETURA.md). Vale ler antes de mexer no áudio ou nos workers.

## Testes

```bash
npm run typecheck    # tipos
npm test             # unitários: DSP, letras, pontuação, estatísticas
npm run test:e2e     # app real com microfone simulado; baixa ~200 MB na primeira vez
```

O CI roda `typecheck` e `npm test` em todo PR. Se a sua mudança toca o fluxo de karaokê, gravação ou exercícios, rode também o `test:e2e`.

## Pull requests

1. Faça um fork e crie uma branch a partir da `main` (`git checkout -b corrige-afinador`).
2. Mantenha o PR focado em uma coisa só: PRs pequenos são revisados mais rápido.
3. Siga o estilo do código ao redor: TypeScript estrito, nomes e comentários em português.
4. Inclua ou ajuste testes quando mudar lógica (DSP, pontuação, estatísticas).
5. Se mudar a interface, coloque uma captura de tela no PR.
6. Preencha o modelo do PR e marque o que testou.

Ao enviar um PR, você concorda em licenciar sua contribuição sob a [GPL-3.0-or-later](LICENSE), a mesma licença do projeto.

## Ritmo do projeto

O Vocal Trainer é mantido por uma pessoa, no tempo livre. Issues e PRs são revisados semanalmente; pode levar alguns dias até a primeira resposta. Nem toda sugestão entra no app: o foco é treino vocal simples, local e sem conta.

## Conduta

Ao participar, siga o [Código de Conduta](CODE_OF_CONDUCT.md).
